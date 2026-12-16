import { afterAll, beforeAll, beforeEach, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { INSPIRATION_PREVIEW_PARTITION } from '../../../main/applications/inspiration/common.js';
import {
    INSPIRATION_PREVIEW_SCHEME,
    inspirationPreviewHandler,
    inspirationPreviewUrl,
    setInspirationPreviewCases
} from '../../../main/applications/inspiration/preview-protocol.js';

let root: string;

beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'opendesk-inspiration-protocol-'));
    await mkdir(path.join(root, 'case', 'assets'), { recursive: true });
    await writeFile(path.join(root, 'case', 'assets', 'index.html'), '<!doctype html><title>Game</title>');
    await writeFile(path.join(root, 'case', 'assets', 'engine.js'), 'console.log(1);');
    await writeFile(path.join(root, 'case', 'assets', 'manual.pdf'), '%PDF-1.4');
    await writeFile(path.join(root, 'case', 'assets', 'logo.bmp'), 'BM');
    await writeFile(path.join(root, 'case', 'root.txt'), 'case-root');
});

afterAll(async () => {
    await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
    setInspirationPreviewCases([]);
});

test('builds URLs rooted at the case id', () => {
    expect(INSPIRATION_PREVIEW_SCHEME).toBe('inspiration-preview');
    expect(inspirationPreviewUrl('mini-game', 'assets/index.html')).toBe(
        'inspiration-preview://mini-game/assets/index.html'
    );
    expect(inspirationPreviewUrl('mini-game', 'assets/level one.html')).toBe(
        'inspiration-preview://mini-game/assets/level%20one.html'
    );
});

test('serves case files with mime types from the protocol handler', async () => {
    setInspirationPreviewCases([{ id: 'case', directory: path.join(root, 'case') }]);
    const html = await inspirationPreviewHandler({ url: inspirationPreviewUrl('case', 'assets/index.html') });
    expect(html.status).toBe(200);
    expect(html.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(await html.text()).toContain('<title>Game</title>');
    const js = await inspirationPreviewHandler({ url: inspirationPreviewUrl('case', 'assets/engine.js') });
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    // 内嵌预览的 PDF 与图片依赖正确的 MIME 类型才会交给内置查看器 / 图片解码器显示
    const pdf = await inspirationPreviewHandler({ url: inspirationPreviewUrl('case', 'assets/manual.pdf') });
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    const bitmap = await inspirationPreviewHandler({ url: inspirationPreviewUrl('case', 'assets/logo.bmp') });
    expect(bitmap.headers.get('content-type')).toBe('image/bmp');
});

test('rejects unknown cases and missing files with 404', async () => {
    setInspirationPreviewCases([{ id: 'case', directory: path.join(root, 'case') }]);
    const unknown = await inspirationPreviewHandler({ url: inspirationPreviewUrl('ghost', 'assets/index.html') });
    expect(unknown.status).toBe(404);
    const missing = await inspirationPreviewHandler({ url: inspirationPreviewUrl('case', 'assets/missing.png') });
    expect(missing.status).toBe(404);
});

test('keeps traversal attempts inside the case directory', async () => {
    setInspirationPreviewCases([{ id: 'case', directory: path.join(root, 'case') }]);
    // WHATWG URL 解析在 path state 就把 %2e%2e 折叠为双点段：请求落回案例目录内部，不会越界
    const collapsed = await inspirationPreviewHandler({ url: 'inspiration-preview://case/assets/%2e%2e/root.txt' });
    expect(collapsed.status).toBe(200);
    expect(await collapsed.text()).toBe('case-root');
    // 非特殊 scheme 下反斜杠不会被当作路径分隔符，含 \ 的段在 handler 层直接拒绝
    const slashed = await inspirationPreviewHandler({
        url: 'inspiration-preview://case/assets%5c..%5c..%5csecret.txt'
    });
    expect(slashed.status).toBe(400);
});

test('replaces the registry when the catalog changes', async () => {
    setInspirationPreviewCases([{ id: 'case', directory: path.join(root, 'case') }]);
    const before = await inspirationPreviewHandler({ url: inspirationPreviewUrl('case', 'assets/index.html') });
    expect(before.status).toBe(200);
    setInspirationPreviewCases([]);
    const after = await inspirationPreviewHandler({ url: inspirationPreviewUrl('case', 'assets/index.html') });
    expect(after.status).toBe(404);
});

test('preview partition is persistent and shared between renderer and main process', () => {
    // persist: 前缀让预览 webview 的站点数据与其它 session 隔离且跨重启保留
    expect(INSPIRATION_PREVIEW_PARTITION).toBe('persist:opendesk-inspiration-preview');
    // 渲染层（webview partition 属性）必须复用主进程共享的常量而非各自维护字面量：
    // 一旦漂移，handler 会注册到与 webview 不同的 session，协议解析退化为系统外部协议弹窗
    const pageSource = readFileSync(
        new URL('../../../main/applications/inspiration/renderer/page.ts', import.meta.url),
        'utf8'
    );
    expect(pageSource).toContain('INSPIRATION_PREVIEW_PARTITION');
    expect(pageSource).not.toContain("'persist:opendesk-inspiration-preview'");
});

test('registers the default session image protocol once before the first main window loads', () => {
    const main = readFileSync(new URL('../../../main/main.ts', import.meta.url), 'utf8');
    const startup = main.slice(main.indexOf('async function startApplication'));
    const ready = startup.indexOf('app.whenReady().then(');
    const registration = startup.indexOf('registerInspirationImageProtocol();');
    expect(ready).toBeGreaterThanOrEqual(0);
    expect(registration).toBeGreaterThan(ready);
    expect(registration).toBeLessThan(startup.indexOf('createWindow();'));
    expect(startup.match(/registerInspirationImageProtocol\(\);/g)).toHaveLength(1);

    const registry = readFileSync(new URL('../../../main/applications/registry_electron.ts', import.meta.url), 'utf8');
    expect(registry).toMatch(
        /export function registerInspirationImageProtocol\b[^{]*\{\s*protocol\.handle\(INSPIRATION_PREVIEW_SCHEME,\s*inspirationPreviewHandler/
    );
    // webview 的独立 session 另行注册，默认 session 不应在后续初始化时重复注册。
    expect(registry.match(/^\s*protocol\.handle\(INSPIRATION_PREVIEW_SCHEME,/gm)).toHaveLength(1);
});

test('registers the preview protocol on the webview partition session', () => {
    // 全局 protocol.handle 只作用于默认 session；预览 webview 使用独立 partition（独立 session），
    // 不在其上注册的话 inspiration-preview:// 会被当作外部协议抛给操作系统（系统弹“选择打开方式”）
    const registrySource = readFileSync(
        new URL('../../../main/applications/registry_electron.ts', import.meta.url),
        'utf8'
    );
    const handlersSource = registrySource.slice(registrySource.indexOf('export function initializeProtocolHandlers'));
    // prettier 会把链式调用折成多行，断言 .fromPartition 与链式 .protocol.handle 即可
    expect(handlersSource).toContain('.fromPartition(INSPIRATION_PREVIEW_PARTITION)');
    // fromPartition 之后必须链式调用 session 级 protocol.handle（而非仅全局注册）
    expect(handlersSource).toMatch(
        /fromPartition\(INSPIRATION_PREVIEW_PARTITION\)[\s\S]*?\.protocol\.handle\(INSPIRATION_PREVIEW_SCHEME/
    );
});

test('denies pointerLock on the preview session only on OpenHarmony', () => {
    // pointer lock 权限拒绝是 OHOS PC 适配层重入风暴的规避手段：重入风暴只在 openharmony 上存在，
    // 其他平台走标准 Chromium 路径，保持 Electron 默认（不注册 permission handler 即全部放行）
    // 才能让游戏正常锁定鼠标，避免视角控制在全平台退化
    const registrySource = readFileSync(
        new URL('../../../main/applications/registry_electron.ts', import.meta.url),
        'utf8'
    );
    const handlersSource = registrySource.slice(registrySource.indexOf('export function initializeProtocolHandlers'));
    const guardIndex = handlersSource.indexOf("process.platform as string) === 'openharmony'");
    const handlerIndex = handlersSource.indexOf('setPermissionRequestHandler');
    // handler 必须出现在 openharmony 判断之后，即只在鸿蒙平台注册
    expect(guardIndex).toBeGreaterThanOrEqual(0);
    expect(handlerIndex).toBeGreaterThan(guardIndex);
    // 白名单本身不得包含 pointerLock（OHOS 上必须拒绝才能绕过重入风暴）
    expect(handlersSource.slice(handlerIndex)).not.toContain("'pointerLock'");
});
