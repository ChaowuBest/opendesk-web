import { afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { OPENDESK_OFFICE_PARTITION } from '../../../common/officeWebview.js';
import {
    INSPIRATION_PREVIEW_PARTITION,
    type InspirationCase,
    type InspirationCommunityCaseCard
} from '../../../main/applications/inspiration/common.js';

const launch = jest.fn<(...args: any[]) => Promise<void>>();
jest.unstable_mockModule('../../../main/applications/inspiration/renderer/launch.js', () => ({
    launchInspiration: launch
}));

const localized = (value: string) => ({ 'zh-CN': value, 'en-US': value });
type TestCase = InspirationCase & { installedChannelId?: string };
const makeCase = (id: string, category: string, title: string): TestCase => ({
    schemaVersion: 1,
    id,
    version: 1,
    category,
    // 真实数据经主进程 schema 解析后必带 languages（缺省兜底 zh-CN），工厂模拟同一数据流
    languages: ['zh-CN'],
    title: localized(title),
    description: localized(`Description ${title}`),
    author: { name: 'OpenDesk' },
    previewEntries: [
        {
            type: 'file',
            path: 'assets/preview.html',
            title: localized('Preview'),
            description: localized('Sample preview')
        }
    ],
    recipe: { prompt: localized(`Make ${title}`), skills: [] },
    inputs: [
        { id: 'source', type: 'file', label: localized('Source'), required: true, samplePath: 'assets/sample.csv' }
    ],
    outputs: ['report.html']
});
const makeCommunityEntry = (id: string, title: string, thumbnail?: string): InspirationCommunityCaseCard => ({
    id,
    version: 1,
    title: localized(title),
    description: localized(`Description ${title}`),
    category: 'analysis',
    languages: ['zh-CN'],
    downloadUrl: `https://gitcode.com/openharmony-robot/OpenDesk/releases/download/inspiration/${id}-v1.zip`,
    sha256: 'a'.repeat(64),
    ...(thumbnail ? { thumbnail } : {})
});
const LIVE_PREVIEW = { type: 'html-live', url: 'inspiration-preview://report/assets/preview.html' };
let dom: any;
let page: any;
let store: Map<string, string>;
let resetLanguageFilter: () => void;
const settle = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
};
const click = (selector: string) =>
    page.querySelector(selector).dispatchEvent(new dom.Event('click', { bubbles: true }));

/** 绝大多数用例与语言筛选无关：预设“全部语言”避免默认档位干扰，语言专项用例自行覆盖 */
beforeAll(async () => {
    dom = parseHTML('<!doctype html><html><body></body></html>').window;
    Object.assign(globalThis, {
        window: dom,
        document: dom.document,
        HTMLElement: dom.HTMLElement,
        CustomEvent: dom.CustomEvent,
        Event: dom.Event,
        customElements: dom.customElements
    });
    resetLanguageFilter = (await import('../../../main/applications/inspiration/renderer/page.js'))
        .resetInspirationSessionLanguageFilter;
});

beforeEach(() => {
    resetLanguageFilter();
    store = new Map();
    store.set('opendesk-inspiration-language-filter', 'all');
    Object.assign(globalThis, {
        localStorage: {
            getItem: (key: string) => store.get(key) ?? null,
            setItem: (key: string, value: string) => store.set(key, value)
        }
    });
    dom.settingAPI = { loadSettingObject: async () => ({ locale: 'en-US' }), onSettingChanged: () => () => {} };
    dom.inspirationAPI = {
        listCases: async () => [
            makeCase('report', 'analysis', 'Weekly report'),
            makeCase('meeting', 'productivity', 'Meeting actions')
        ],
        getPreview: async () => LIVE_PREVIEW,
        startWebPreview: async () => ({ url: 'http://127.0.0.1:4173/' }),
        heartbeatWebPreview: async () => undefined,
        runPreviewCommand: async () => undefined,
        markCaseViewed: async () => undefined,
        listTargets: async () => [{ taskId: 'task-1', title: 'Existing task' }]
    };
    launch.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
    page?.remove();
    jest.useRealTimers();
});

async function mount() {
    page = document.createElement('inspiration-page');
    document.body.append(page);
    await settle();
}

test('filters cases by category, search and persisted favorites', async () => {
    await mount();
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(2);
    click('[data-category="analysis"]');
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(1);
    click('[data-favorite="report"]');
    click('[data-category="favorites"]');
    expect(page.querySelector('[data-case-id="report"]')).not.toBeNull();
    expect(JSON.parse(store.get('opendesk-inspiration-favorites')!)).toEqual(['report']);
    const search = page.querySelector('[data-search]');
    search.value = 'unrelated';
    search.dispatchEvent(new dom.Event('input', { bubbles: true }));
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(0);
    expect(page.textContent).toContain('No matching inspirations');
});

test('renders one preview tab per preview entry with the first entry active', async () => {
    const item = makeCase('report', 'analysis', 'Weekly report');
    item.previewEntries = [
        { type: 'file', path: 'assets/preview.html', title: localized('Preview'), description: localized('Sample') },
        { type: 'file', path: 'assets/notes.md', title: localized('Notes'), description: localized('Notes') },
        {
            type: 'web',
            interpreter: 'node',
            args: 'serve.mjs',
            previewUrl: 'http://${HOST}:${PORT}/',
            title: localized('Live site'),
            description: localized('Live')
        },
        {
            type: 'command',
            interpreter: 'node',
            args: 'open.mjs',
            title: localized('Report tool'),
            description: localized('Tool')
        }
    ];
    dom.inspirationAPI.listCases = async () => [item];
    await mount();
    click('[data-open="report"]');
    await settle();
    const tabs = [...page.querySelectorAll('[data-preview]')];
    expect(tabs.map((tab: any) => tab.textContent)).toEqual(['Preview', 'Notes', 'Live site', 'Report tool']);
    expect(tabs[0].getAttribute('aria-pressed')).toBe('true');
    expect(tabs[0].classList.contains('active')).toBe(true);
    expect(tabs.slice(1).every((tab: any) => tab.getAttribute('aria-pressed') === 'false')).toBe(true);
});

test('shows an unsupported notice for preview entry types unknown to this version', async () => {
    const item = makeCase('report', 'analysis', 'Weekly report');
    // 新版本清单里的未知类型：运行态归一为 unsupported，不让整个案例不可用
    item.previewEntries = [
        { type: 'unsupported', originalType: 'vr-scene', title: localized('VR scene'), description: localized('VR') }
    ];
    const previewCalls = { getPreview: jest.fn(), startWebPreview: jest.fn(), runPreviewCommand: jest.fn() };
    Object.assign(dom.inspirationAPI, previewCalls);
    dom.inspirationAPI.listCases = async () => [item];
    await mount();
    click('[data-open="report"]');
    await settle();
    expect(page.textContent).toContain('vr-scene');
    expect(page.querySelector('webview')).toBeNull();
    expect(previewCalls.getPreview).not.toHaveBeenCalled();
    expect(previewCalls.startWebPreview).not.toHaveBeenCalled();
    expect(previewCalls.runPreviewCommand).not.toHaveBeenCalled();
});

test('loads html file previews through the preview protocol into an isolated live webview', async () => {
    const item = makeCase('report', 'analysis', 'Weekly report');
    dom.inspirationAPI.listCases = async () => [item];
    dom.inspirationAPI.getPreview = jest.fn().mockResolvedValue(LIVE_PREVIEW);
    await mount();
    click('[data-open="report"]');
    await settle();
    expect(dom.inspirationAPI.getPreview).toHaveBeenCalledWith('report', 'assets/preview.html');
    const view = page.querySelector('webview');
    expect(view).not.toBeNull();
    expect(view.getAttribute('src')).toBe('inspiration-preview://report/assets/preview.html');
    expect(view.getAttribute('partition')).toBe('persist:opendesk-inspiration-preview');
    expect(view.getAttribute('webpreferences')).toBe('nodeIntegration=no,contextIsolation=yes');
    // 案例 HTML 直接由 webview 经自定义协议加载：不再经由内联沙箱 iframe 与 srcdoc 净化
    expect(page.querySelector('iframe')).toBeNull();
    expect(page.querySelector('[srcdoc]')).toBeNull();
    // 案例统一由主 Agent 执行：详情页不再渲染「使用主 Agent」提示布局
    expect(page.textContent).not.toContain('Main Agent');
    expect(page.textContent).not.toContain('Uses your current model and capabilities.');
    expect(page.textContent).not.toContain('This version uses the main Agent');
});

test('destroys the preview webview when leaving the detail page', async () => {
    await mount();
    click('[data-open="report"]');
    await settle();
    expect(page.querySelector('webview')).not.toBeNull();
    click('[data-back]');
    await settle();
    expect(page.querySelector('webview')).toBeNull();
});

test('renders markdown previews as rich text and text file previews as plain text', async () => {
    const item = makeCase('report', 'analysis', 'Weekly report');
    item.previewEntries = [
        {
            type: 'file',
            path: 'assets/report.html',
            title: localized('Preview'),
            description: localized('Sample report preview')
        },
        {
            type: 'file',
            path: 'assets/report.md',
            title: localized('Summary'),
            description: localized('Summary of the generated report')
        },
        {
            type: 'file',
            path: 'assets/notes.txt',
            title: localized('Notes'),
            description: localized('Sample notes')
        }
    ];
    dom.inspirationAPI.listCases = async () => [item];
    dom.inspirationAPI.getPreview = jest
        .fn()
        .mockImplementation(async (_caseId: string, assetPath: string) =>
            assetPath.endsWith('.md')
                ? { type: 'markdown', content: '# Summary\n\n- item' }
                : assetPath.endsWith('.txt')
                  ? { type: 'text', content: 'Plain text' }
                  : LIVE_PREVIEW
        );
    await mount();
    click('[data-open="report"]');
    await settle();
    click('[data-preview="1"]');
    await settle();
    expect(dom.inspirationAPI.getPreview).toHaveBeenLastCalledWith('report', 'assets/report.md');
    // Markdown 渲染为富文本（标题、列表等结构），不再显示原始文本
    const rich = page.querySelector('[data-preview-stage] .inspiration-markdown');
    expect(rich.querySelector('h1').textContent).toBe('Summary');
    expect(rich.querySelector('li').textContent).toBe('item');
    expect(page.querySelector('[data-preview-stage] > pre')).toBeNull();
    expect(page.querySelector('webview')).toBeNull();
    // 预览区顶部不再挂「在外部浏览器打开」入口
    expect(page.querySelector('[data-preview-external]')).toBeNull();
    click('[data-preview="2"]');
    await settle();
    expect(page.querySelector('[data-preview-stage] > pre').textContent).toBe('Plain text');
    expect(page.querySelector('[data-preview-stage] .inspiration-markdown')).toBeNull();
    expect(page.querySelector('[data-preview="1"]').getAttribute('aria-pressed')).toBe('false');
    expect(page.querySelector('[data-preview="2"]').getAttribute('aria-pressed')).toBe('true');
});

test('CSV uses read-only Sheets with the generated workbook and a localized truncation notice', async () => {
    const item = makeCase('report', 'analysis', 'Report');
    item.previewEntries.push({ type: 'file', path: 'preview/log.csv', title: 'CSV', description: 'Daily data' });
    dom.inspirationAPI.listCases = async () => [item];
    dom.officeHostAPI = { prepare: jest.fn(async () => true), bindOfficeTask: jest.fn() };
    dom.inspirationAPI.getPreview = jest.fn(async (_id: string, path: string) =>
        path.endsWith('.csv')
            ? { type: 'office', kind: 'sheets', filePath: '/tmp/preview.xlsx', csvLimit: { rows: 500, columns: 64 } }
            : LIVE_PREVIEW
    );
    await mount();
    click('[data-open="report"]');
    await settle();
    click('[data-preview="1"]');
    await settle();
    expect(dom.inspirationAPI.getPreview).toHaveBeenLastCalledWith('report', 'preview/log.csv');
    expect(dom.officeHostAPI.prepare).toHaveBeenCalledWith('sheets');
    const view = page.querySelector('[data-preview-stage] webview');
    const url = new URL(view.getAttribute('src'), 'file:///renderer/index.html');
    expect(url.pathname).toBe('/renderer/sheets_editor.html');
    expect(url.searchParams.get('mode')).toBe('preview');
    expect(url.searchParams.get('file')).toBe('/tmp/preview.xlsx');
    expect(view.getAttribute('partition')).toBe(OPENDESK_OFFICE_PARTITION);
    expect(dom.officeHostAPI.bindOfficeTask).not.toHaveBeenCalled();
    const caption = page.querySelector('.inspiration-preview-caption');
    expect(caption.textContent).toMatch(/read-only.*500.*64/i);
    click('[data-preview="0"]');
    await settle();
    expect(view.isConnected).toBe(false);
    expect(page.querySelector('.inspiration-preview-caption').textContent).not.toContain('500');
});

test.each([
    ['pdf', 'pdf'],
    ['pptx', 'slides'],
    ['docx', 'word'],
    ['xlsx', 'sheets']
])('switches from an image to a read-only %s control without binding an editable task', async (ext, kind) => {
    const item = makeCase('report', 'analysis', 'Weekly report');
    item.previewEntries = [
        {
            type: 'file',
            path: 'assets/report.html',
            title: localized('Preview'),
            description: localized('Sample report preview')
        },
        { type: 'file', path: 'assets/chart.png', title: localized('Chart'), description: localized('Revenue chart') },
        { type: 'file', path: `assets/report.${ext}`, title: localized(ext), description: localized('Report') }
    ];
    const filePath = `C:/case A&B/slides #1.${ext}`;
    dom.officeHostAPI = { prepare: jest.fn(async () => true), bindOfficeTask: jest.fn() };
    dom.inspirationAPI.listCases = async () => [item];
    dom.inspirationAPI.getPreview = jest
        .fn()
        .mockImplementation(async (_caseId: string, assetPath: string) =>
            assetPath.endsWith('.png')
                ? { type: 'image', url: 'inspiration-preview://report/assets/chart.png' }
                : assetPath.endsWith(`.${ext}`)
                  ? { type: 'office', kind, filePath }
                  : LIVE_PREVIEW
        );
    await mount();
    click('[data-open="report"]');
    await settle();
    click('[data-preview="1"]');
    await settle();
    // 图片直接内嵌在详情页里，不占用 webview
    const image = page.querySelector('[data-preview-stage] img');
    expect(image.getAttribute('src')).toBe('inspiration-preview://report/assets/chart.png');
    expect(image.alt).toBe('Chart');
    expect(page.querySelector('webview')).toBeNull();
    click('[data-preview="2"]');
    await settle();
    expect(dom.officeHostAPI.prepare).toHaveBeenCalledWith(kind);
    const view = page.querySelector('webview');
    const url = new URL(view.getAttribute('src'), 'file:///renderer/index.html');
    expect(url.pathname).toBe(`/renderer/${kind}_editor.html`);
    expect(url.searchParams.get('mode')).toBe('preview');
    expect(url.searchParams.get('file')).toBe(filePath);
    expect(view.getAttribute('partition')).toBe(OPENDESK_OFFICE_PARTITION);
    expect(page.querySelector('.inspiration-preview-caption').textContent).toMatch(/read-only/i);
    expect(dom.officeHostAPI.bindOfficeTask).not.toHaveBeenCalled();
    expect(page.querySelector('[data-preview-stage] img')).toBeNull();
    click('[data-preview="0"]');
    await settle();
    expect(view.isConnected).toBe(false);
    expect(page.querySelector('.inspiration-preview-caption').textContent).not.toMatch(/read-only/i);
    expect(page.querySelector('webview').getAttribute('partition')).toBe(INSPIRATION_PREVIEW_PARTITION);
});

test('a broken PNG shows a retry, and a late image error cannot replace another tab', async () => {
    const item = makeCase('report', 'analysis', 'Weekly report');
    item.previewEntries.unshift({ type: 'file', path: 'preview/week.png', title: 'Chart', description: 'Chart' });
    dom.inspirationAPI.listCases = async () => [item];
    dom.inspirationAPI.getPreview = jest.fn(async (_caseId: string, assetPath: string) =>
        assetPath.endsWith('.png')
            ? { type: 'image', url: 'inspiration-preview://report/preview/week.png' }
            : LIVE_PREVIEW
    );
    await mount();
    click('[data-open="report"]');
    await settle();
    const first = page.querySelector('[data-preview-stage] img');
    first.dispatchEvent(new dom.Event('error'));
    expect(page.querySelector('[data-preview-stage] img')).toBeNull();
    expect(page.querySelector('[data-preview-stage] [role="alert"]').textContent).toContain('Could not load');
    click('[data-preview-retry]');
    await settle();
    expect(dom.inspirationAPI.getPreview).toHaveBeenCalledTimes(2);
    expect(dom.inspirationAPI.getPreview).toHaveBeenLastCalledWith('report', 'preview/week.png');
    const retry = page.querySelector('[data-preview-stage] img');
    expect(retry).not.toBe(first);
    expect(retry.getAttribute('alt')).toBe('Chart');
    expect(page.querySelector('[data-preview-retry]')).toBeNull();
    click('[data-preview="1"]');
    await settle();
    retry.dispatchEvent(new dom.Event('error'));
    expect(page.querySelector('[data-preview-stage] webview').getAttribute('src')).toBe(LIVE_PREVIEW.url);
    expect(page.querySelector('[data-preview-retry]')).toBeNull();
});

test('failed Office preparation shows a retry instead of opening an editor', async () => {
    const item = makeCase('report', 'analysis', 'Report');
    item.previewEntries = [{ type: 'file', path: 'note.docx', title: 'Word', description: 'Sample' }];
    dom.officeHostAPI = { prepare: async () => false };
    dom.inspirationAPI.listCases = async () => [item];
    dom.inspirationAPI.getPreview = async () => ({ type: 'office', kind: 'word', filePath: '/tmp/note.docx' });
    await mount();
    click('[data-open="report"]');
    await settle();
    expect(page.querySelector('webview')).toBeNull();
    expect(page.querySelector('[data-preview-retry]')).not.toBeNull();
});

test('a slow Office host cannot replace a newer preview tab', async () => {
    const item = makeCase('report', 'analysis', 'Report');
    item.previewEntries.push({ type: 'file', path: 'deck.pptx', title: 'Slides', description: 'Sample' });
    let ready!: (value: boolean) => void;
    dom.officeHostAPI = { prepare: () => new Promise<boolean>((resolve) => (ready = resolve)) };
    dom.inspirationAPI.listCases = async () => [item];
    dom.inspirationAPI.getPreview = async (_id: string, path: string) =>
        path === 'deck.pptx' ? { type: 'office', kind: 'slides', filePath: '/tmp/deck.pptx' } : LIVE_PREVIEW;
    await mount();
    click('[data-open="report"]');
    await settle();
    click(`[data-preview="${item.previewEntries.length - 1}"]`);
    await settle();
    click('[data-preview="0"]');
    await settle();
    ready(true);
    await settle();
    expect(page.querySelector('webview').getAttribute('src')).toBe(LIVE_PREVIEW.url);
});

test('starts the web preview service and keeps it alive with heartbeats until the tab is left', async () => {
    jest.useFakeTimers();
    const item = makeCase('report', 'analysis', 'Weekly report');
    item.previewEntries = [
        {
            type: 'web',
            interpreter: 'python',
            args: 'serve.py --port ${PORT}',
            previewUrl: 'http://127.0.0.1:${PORT}/',
            title: localized('Live site'),
            description: localized('Live site served from the case')
        },
        { type: 'file', path: 'assets/preview.html', title: localized('Preview'), description: localized('Sample') }
    ];
    dom.inspirationAPI.listCases = async () => [item];
    dom.inspirationAPI.startWebPreview = jest.fn().mockResolvedValue({ url: 'http://127.0.0.1:4173/' });
    dom.inspirationAPI.heartbeatWebPreview = jest.fn().mockResolvedValue(undefined);
    await mount();
    click('[data-open="report"]');
    await settle();
    expect(dom.inspirationAPI.startWebPreview).toHaveBeenCalledTimes(1);
    expect(dom.inspirationAPI.startWebPreview).toHaveBeenCalledWith('report', 0);
    const view = page.querySelector('webview');
    expect(view.getAttribute('src')).toBe('http://127.0.0.1:4173/');
    expect(view.getAttribute('partition')).toBe('persist:opendesk-inspiration-preview');
    // 预览区不再提供「在外部浏览器打开」入口
    expect(page.querySelector('[data-preview-external]')).toBeNull();
    expect(dom.inspirationAPI.heartbeatWebPreview).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(15_000);
    expect(dom.inspirationAPI.heartbeatWebPreview).toHaveBeenCalledTimes(1);
    expect(dom.inspirationAPI.heartbeatWebPreview).toHaveBeenCalledWith('report', 0);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(dom.inspirationAPI.heartbeatWebPreview).toHaveBeenCalledTimes(3);

    // 切到其它页签：心跳立即停止，主进程在心跳超时后即可回收预览进程
    click('[data-preview="1"]');
    await settle();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(dom.inspirationAPI.heartbeatWebPreview).toHaveBeenCalledTimes(3);
    expect(dom.inspirationAPI.startWebPreview).toHaveBeenCalledTimes(1);
    expect(page.querySelector('webview').getAttribute('src')).toBe('inspiration-preview://report/assets/preview.html');
});

test('stops the web preview heartbeat as soon as the back button leaves the detail page', async () => {
    jest.useFakeTimers();
    const item = makeCase('report', 'analysis', 'Weekly report');
    item.previewEntries = [
        {
            type: 'web',
            interpreter: 'node',
            args: 'serve.mjs --port ${PORT}',
            previewUrl: 'http://127.0.0.1:${PORT}/',
            title: localized('Live site'),
            description: localized('Live site served from the case')
        }
    ];
    dom.inspirationAPI.listCases = async () => [item];
    dom.inspirationAPI.startWebPreview = jest.fn().mockResolvedValue({ url: 'http://127.0.0.1:4173/' });
    dom.inspirationAPI.heartbeatWebPreview = jest.fn().mockResolvedValue(undefined);
    await mount();
    click('[data-open="report"]');
    await settle();
    expect(dom.inspirationAPI.startWebPreview).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(15_000);
    expect(dom.inspirationAPI.heartbeatWebPreview).toHaveBeenCalledTimes(1);
    // 详情页只有这一个心跳定时器在跑
    expect(jest.getTimerCount()).toBe(1);

    // 返回列表：定时器当场清除，而不是留着等下一次触发时自行退出
    click('[data-back]');
    await settle();
    expect(jest.getTimerCount()).toBe(0);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(dom.inspirationAPI.heartbeatWebPreview).toHaveBeenCalledTimes(1);
    expect(dom.inspirationAPI.startWebPreview).toHaveBeenCalledTimes(1);
});

test('shows a start failure and retries the web preview service', async () => {
    const item = makeCase('report', 'analysis', 'Weekly report');
    item.previewEntries = [
        {
            type: 'web',
            interpreter: 'node',
            args: 'serve.mjs',
            previewUrl: 'http://127.0.0.1:${PORT}/',
            title: localized('Live site'),
            description: localized('Live site served from the case')
        }
    ];
    dom.inspirationAPI.listCases = async () => [item];
    dom.inspirationAPI.startWebPreview = jest
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error('no node'), { code: 'interpreterNotFound' }))
        .mockResolvedValue({ url: 'http://127.0.0.1:4173/' });
    await mount();
    click('[data-open="report"]');
    await settle();
    expect(page.querySelector('[data-preview-stage]').textContent).toContain('Node.js or Python was not found');
    expect(page.querySelector('[data-preview-stage] [role="alert"]')).not.toBeNull();
    expect(page.querySelector('webview')).toBeNull();
    click('[data-preview-retry]');
    await settle();
    expect(dom.inspirationAPI.startWebPreview).toHaveBeenCalledTimes(2);
    expect(page.querySelector('webview').getAttribute('src')).toBe('http://127.0.0.1:4173/');
});

test('runs command previews only after the user clicks the open button', async () => {
    const item = makeCase('report', 'analysis', 'Weekly report');
    item.previewEntries = [
        {
            type: 'command',
            interpreter: 'node',
            args: 'open.mjs --report assets/preview.html',
            title: localized('Report tool'),
            description: localized('Opens the generated report')
        }
    ];
    dom.inspirationAPI.listCases = async () => [item];
    dom.inspirationAPI.runPreviewCommand = jest.fn().mockResolvedValue(undefined);
    dom.inspirationAPI.getPreview = jest.fn();
    await mount();
    click('[data-open="report"]');
    await settle();
    const button = page.querySelector('[data-preview-command]');
    expect(button.textContent).toBe('Open Report tool');
    expect(dom.inspirationAPI.runPreviewCommand).not.toHaveBeenCalled();
    expect(dom.inspirationAPI.getPreview).not.toHaveBeenCalled();
    // command 页签同样没有可外部打开的入口
    expect(page.querySelector('[data-preview-external]')).toBeNull();
    click('[data-preview-command]');
    await settle();
    expect(dom.inspirationAPI.runPreviewCommand).toHaveBeenCalledTimes(1);
    expect(dom.inspirationAPI.runPreviewCommand).toHaveBeenCalledWith('report', 0);
    // 命令只执行一次：没有常驻页面，点击后按钮保留
    expect(page.querySelector('[data-preview-command]')).not.toBeNull();
});

test('shows and dismisses a failed command toast while the preview is expanded', async () => {
    jest.useFakeTimers();
    const item = makeCase('report', 'analysis', 'Weekly report');
    item.previewEntries = [
        {
            type: 'command',
            interpreter: 'python',
            args: 'open.py',
            title: localized('Report tool'),
            description: localized('Opens the generated report')
        }
    ];
    dom.inspirationAPI.listCases = async () => [item];
    dom.inspirationAPI.runPreviewCommand = jest
        .fn()
        .mockRejectedValue(Object.assign(new Error('no python'), { code: 'commandStartFailed' }));
    await mount();
    click('[data-open="report"]');
    await settle();
    click('[data-preview-maximize]');
    click('[data-preview-command]');
    await settle();
    const toast = page.querySelector('.inspiration-preview-column [data-preview-toast]');
    expect(toast.getAttribute('role')).toBe('alert');
    expect(toast.textContent).toContain('The command could not start');
    expect(page.querySelector('[data-status]').textContent).toBe('');
    expect(page.querySelector('[data-preview-command]')).not.toBeNull();
    await jest.advanceTimersByTimeAsync(4000);
    expect(toast.textContent).toBe('');
});

test('lists declared outputs as expected outputs section without preview actions', async () => {
    const item = makeCase('report', 'analysis', 'Weekly report');
    item.outputs = ['report.html', 'notes.md'];
    dom.inspirationAPI.listCases = async () => [item];
    dom.inspirationAPI.getPreview = jest.fn().mockResolvedValue(LIVE_PREVIEW);
    await mount();
    click('[data-open="report"]');
    await settle();
    expect(page.querySelector('[data-output]')).toBeNull();
    const section = page
        .querySelector('.inspiration-recipe-column .inspiration-output-list')!
        .closest('.inspiration-section');
    expect(section.querySelector('h2').textContent).toBe('Expected outputs');
    const outputs = page.querySelectorAll('.inspiration-output-list code');
    expect([...outputs].map((output: any) => output.textContent)).toEqual(['report.html', 'notes.md']);
    expect(page.querySelector('.inspiration-output-list button')).toBeNull();
    // 产物清单只是说明：点击既不会切页签也不会请求预览
    outputs[0].dispatchEvent(new dom.Event('click', { bubbles: true }));
    await settle();
    expect(dom.inspirationAPI.getPreview).toHaveBeenCalledTimes(1);
    expect(page.querySelector('[data-preview="0"]').getAttribute('aria-pressed')).toBe('true');
});

test('shows an external-open error toast inside the fullscreen preview column', async () => {
    dom.inspirationAPI.getPreview = jest
        .fn()
        .mockRejectedValue(Object.assign(new Error('file too large'), { code: 'fileTooLarge' }));
    dom.inspirationAPI.openPreviewExternal = jest.fn().mockRejectedValue(new Error('open failed'));
    await mount();
    click('[data-open="report"]');
    await settle();
    const column = page.querySelector('.inspiration-preview-column');
    Object.defineProperty(dom.document, 'fullscreenElement', { value: column, configurable: true });
    try {
        click('[data-preview-stage] [data-preview-external]');
        await settle();
        expect(dom.inspirationAPI.openPreviewExternal).toHaveBeenCalledWith('report', 'assets/preview.html');
        expect(column.querySelector('[data-preview-toast]').textContent).toContain('Could not open this output');
        expect(page.querySelector('[data-status]').textContent).toBe('');
    } finally {
        Object.defineProperty(dom.document, 'fullscreenElement', { value: null, configurable: true });
    }
});

test('oversized previews explain the preview limit instead of offering a retry', async () => {
    dom.inspirationAPI.getPreview = jest
        .fn()
        .mockRejectedValue(Object.assign(new Error('file too large'), { code: 'fileTooLarge' }));
    dom.inspirationAPI.openPreviewExternal = jest.fn().mockResolvedValue(undefined);
    await mount();
    click('[data-open="report"]');
    await settle();
    expect(page.querySelector('[data-preview-stage]').textContent).toContain('This output is too large');
    expect(page.querySelector('[data-preview-retry]')).toBeNull();
    // 超限产物在内嵌预览之外仍可在系统默认浏览器中打开
    click('[data-preview-stage] [data-preview-external]');
    await settle();
    expect(dom.inspirationAPI.openPreviewExternal).toHaveBeenCalledWith('report', 'assets/preview.html');
});

test('restores the existing detail and edited recipe after reconnecting', async () => {
    await mount();
    click('[data-open="report"]');
    await settle();
    const prompt = page.querySelector('[data-prompt]');
    prompt.value = 'Keep my edit';
    prompt.dispatchEvent(new dom.Event('input', { bubbles: true }));
    page.remove();
    document.body.append(page);
    await settle();
    expect(page.querySelector('[data-prompt]').value).toBe('Keep my edit');
    expect(page.querySelector('[data-back]')).not.toBeNull();
});

test('locks duplicate launches, retries the same request and preserves edited prompts', async () => {
    let reject!: (error: Error) => void;
    launch.mockImplementationOnce(
        () =>
            new Promise((_, fail) => {
                reject = fail;
            })
    );
    await mount();
    click('[data-open="report"]');
    await settle();
    const prompt = page.querySelector('[data-prompt]');
    prompt.value = 'My custom report';
    prompt.dispatchEvent(new dom.Event('input', { bubbles: true }));
    click('[data-launch="task"]');
    click('[data-launch="task"]');
    expect(launch).toHaveBeenCalledTimes(1);
    reject(new Error('Try again'));
    await settle();
    expect(page.textContent).toContain('Try again');
    click('[data-launch="task"]');
    await settle();
    expect(launch).toHaveBeenCalledTimes(2);
    expect(launch.mock.calls[0][0]).toEqual(launch.mock.calls[1][0]);
    expect(launch.mock.calls[1][0]).toMatchObject({
        caseId: 'report',
        prompt: 'My custom report',
        useSampleInputs: true
    });
});

test('does not replace the current preview with an old response', async () => {
    let finishOld!: (value: any) => void;
    dom.inspirationAPI.getPreview = jest
        .fn<any>()
        .mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finishOld = resolve;
                })
        )
        .mockResolvedValue({ type: 'html-live', url: 'inspiration-preview://meeting/assets/preview.html' });
    await mount();
    click('[data-open="report"]');
    click('[data-back]');
    click('[data-open="meeting"]');
    await settle();
    finishOld({ type: 'html-live', url: 'inspiration-preview://report/assets/preview.html' });
    await settle();
    expect(page.querySelector('webview').getAttribute('src')).toBe('inspiration-preview://meeting/assets/preview.html');
});

test('always uses the included sample files and shows them under a Sample files heading', async () => {
    await mount();
    click('[data-open="report"]');
    await settle();
    // 不再提供勾选开关，示例文件一律自动带入
    expect(page.querySelector('[data-use-samples]')).toBeNull();
    expect(page.querySelector('.inspiration-sample-toggle')).toBeNull();
    const section = page.querySelector('.inspiration-input-list')!.closest('.inspiration-section');
    expect(section.querySelector('h2').textContent).toBe('Sample files');
    expect(section.querySelector('[data-input-name="source"]').textContent).toBe('Sample: sample.csv');
    click('[data-launch="task"]');
    await settle();
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ useSampleInputs: true }));
});

test('requires a selected file for inputs without a sample file', async () => {
    const item = makeCase('report', 'analysis', 'Weekly report');
    item.inputs = [{ id: 'source', type: 'file', label: localized('Source'), required: true }];
    dom.inspirationAPI.listCases = async () => [item];
    await mount();
    click('[data-open="report"]');
    await settle();
    expect(page.querySelector('[data-input-name="source"]').textContent).toBe('No file selected');
    click('[data-launch="task"]');
    expect(launch).not.toHaveBeenCalled();
    expect(page.textContent).toContain('Provide “Source”.');
});

test('shows the back label, full title and category capsule in the detail header without repeating the title', async () => {
    await mount();
    click('[data-open="report"]');
    await settle();
    const header = page.querySelector('.inspiration-detail-header');
    const back = header.querySelector('[data-back]');
    expect(back.textContent).toBe('Back');
    expect(back.querySelector('svg')).not.toBeNull();
    expect(back.querySelector('svg').getAttribute('stroke-width')).toBe('2');
    const title = header.querySelector('.inspiration-detail-title');
    expect(title.textContent).toBe('Weekly report');
    expect(title.getAttribute('title')).toBe('Weekly report');
    expect(header.querySelector('.inspiration-category-pill').textContent).toBe('Data analysis');
    // 右侧配方列不再重复标题，也不再有「Recipe / Website template」眉题
    expect(page.querySelectorAll('.inspiration-detail h1')).toHaveLength(1);
    expect(page.querySelector('.inspiration-recipe-column .inspiration-eyebrow')).toBeNull();
    expect(page.textContent).not.toContain('Recipe');
    expect(page.textContent).not.toContain('Website template');
});

test('omits the preview heading row and centers the result preview caption under the stage', async () => {
    await mount();
    click('[data-open="report"]');
    await settle();
    const column = page.querySelector('.inspiration-preview-column');
    expect(column.querySelector('.inspiration-preview-heading')).toBeNull();
    expect(column.querySelector('[data-preview-note]')).toBeNull();
    // 预览区顶部第一块是页签 + 右上角操作按钮的工具栏
    expect(column.firstElementChild.classList.contains('inspiration-preview-header')).toBe(true);
    expect(column.firstElementChild.querySelector('.inspiration-preview-tabs')).not.toBeNull();
    const caption = column.querySelector('.inspiration-preview-caption');
    expect(caption.textContent).toBe('Result preview');
    expect(column.lastElementChild).toBe(caption);
    const css = readFileSync(
        new URL('../../../main/applications/inspiration/renderer/styles.css', import.meta.url),
        'utf8'
    );
    const captionRule = /\.inspiration-preview-caption\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(captionRule).toContain('text-align: center');
});

test('shows maximize and fullscreen buttons at the preview top-right for every preview type', async () => {
    const item = makeCase('report', 'analysis', 'Weekly report');
    item.previewEntries = [
        { type: 'file', path: 'assets/preview.html', title: localized('Preview'), description: localized('Sample') },
        { type: 'file', path: 'assets/report.md', title: localized('Notes'), description: localized('Notes') }
    ];
    dom.inspirationAPI.listCases = async () => [item];
    dom.inspirationAPI.getPreview = jest
        .fn()
        .mockImplementation(async (_caseId: string, assetPath: string) =>
            assetPath.endsWith('.md')
                ? { type: 'markdown', content: '# Notes' }
                : { type: 'html-live', url: 'inspiration-preview://report/assets/preview.html' }
        );
    await mount();
    click('[data-open="report"]');
    await settle();
    const actions = page.querySelector('.inspiration-preview-header .inspiration-preview-actions');
    const maximize = actions.querySelector('[data-preview-maximize]');
    const fullscreen = actions.querySelector('[data-preview-fullscreen]');
    expect(maximize.textContent).toBe('Maximize');
    expect(fullscreen.textContent).toBe('Fullscreen');
    // 两个按钮的图标都在文字左侧，且是侧边栏风格的描边 SVG
    for (const button of [maximize, fullscreen]) {
        const icon = button.firstElementChild;
        expect(icon.tagName.toLowerCase()).toBe('svg');
        expect(icon.getAttribute('stroke')).toBe('currentColor');
        expect(icon.getAttribute('stroke-linecap')).toBe('round');
        expect(icon.getAttribute('stroke-linejoin')).toBe('round');
    }
    // 切到其它预览类型（markdown）后按钮仍在
    click('[data-preview="1"]');
    await settle();
    expect(page.querySelector('.inspiration-preview-actions [data-preview-maximize]')).not.toBeNull();
    expect(page.querySelector('.inspiration-preview-actions [data-preview-fullscreen]')).not.toBeNull();
});

test('maximize button fills the window with the preview and toggles back to restore', async () => {
    await mount();
    click('[data-open="report"]');
    await settle();
    const detail = page.querySelector('.inspiration-detail');
    const button = page.querySelector('[data-preview-maximize]');
    expect(button.textContent).toBe('Maximize');
    expect(button.getAttribute('aria-pressed')).toBe('false');
    // 不调用窗口最大化 API：仅靠页内布局隐藏右侧列与详情头，让预览列占满窗口
    click('[data-preview-maximize]');
    expect(detail.classList.contains('inspiration-detail--preview-expanded')).toBe(true);
    expect(button.textContent).toBe('Restore');
    expect(button.getAttribute('aria-pressed')).toBe('true');
    // 不整体重绘：已加载的 webview 仍在
    expect(page.querySelector('webview')).not.toBeNull();
    click('[data-preview-maximize]');
    expect(detail.classList.contains('inspiration-detail--preview-expanded')).toBe(false);
    expect(button.textContent).toBe('Maximize');
    expect(button.getAttribute('aria-pressed')).toBe('false');
    const css = readFileSync(
        new URL('../../../main/applications/inspiration/renderer/styles.css', import.meta.url),
        'utf8'
    );
    expect(css).toMatch(
        /\.inspiration-detail--preview-expanded \.inspiration-detail-header,\s*\.inspiration-detail--preview-expanded \.inspiration-recipe-column\s*\{[^}]*display: none/
    );
    expect(css).toMatch(
        /\.inspiration-detail--preview-expanded \.inspiration-detail-body\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\)/
    );
});

test('fullscreen button toggles the preview column fullscreen and syncs its label', async () => {
    await mount();
    click('[data-open="report"]');
    await settle();
    const column = page.querySelector('.inspiration-preview-column');
    column.requestFullscreen = jest.fn().mockResolvedValue(undefined);
    const exitFullscreen = jest.fn().mockResolvedValue(undefined);
    dom.document.exitFullscreen = exitFullscreen;
    click('[data-preview-fullscreen]');
    await settle();
    expect(column.requestFullscreen).toHaveBeenCalledTimes(1);
    // 进入全屏（浏览器变更 fullscreenElement 后触发 fullscreenchange）后按钮切到「退出全屏」
    Object.defineProperty(dom.document, 'fullscreenElement', { value: column, configurable: true });
    dom.document.dispatchEvent(new dom.Event('fullscreenchange'));
    const button = page.querySelector('[data-preview-fullscreen]');
    expect(button.textContent).toBe('Exit fullscreen');
    expect(button.getAttribute('aria-pressed')).toBe('true');
    click('[data-preview-fullscreen]');
    await settle();
    expect(exitFullscreen).toHaveBeenCalledTimes(1);
    // 退出全屏（Esc 或点击按钮）后恢复「全屏」文案
    Object.defineProperty(dom.document, 'fullscreenElement', { value: null, configurable: true });
    dom.document.dispatchEvent(new dom.Event('fullscreenchange'));
    expect(page.querySelector('[data-preview-fullscreen]').textContent).toBe('Fullscreen');
    delete dom.document.exitFullscreen;
});

test('injects the slim scrollbar style into the preview webview guest document', async () => {
    await mount();
    click('[data-open="report"]');
    await settle();
    const view = page.querySelector('webview');
    const insertCSS = jest.fn().mockResolvedValue(undefined);
    view.insertCSS = insertCSS;
    view.dispatchEvent(new dom.Event('dom-ready', { bubbles: false }));
    await settle();
    expect(insertCSS).toHaveBeenCalledTimes(1);
    const css: string = insertCSS.mock.calls[0][0];
    // 与任务历史同款细滚动条：4px、透明轨道、圆头滑块，不用会压制自定义样式的 scrollbar-width
    expect(css).toContain('::-webkit-scrollbar');
    expect(css).toContain('width: 4px');
    expect(css).toContain('height: 4px');
    expect(css).toContain('background: transparent');
    expect(css).toContain('border-radius: 999px');
    expect(css).not.toContain('scrollbar-width');
    expect(css).not.toContain('scrollbar-color');
});

test('starts a new preparation request after an invalid receipt', async () => {
    const error = Object.assign(new Error('Receipt is invalid'), { code: 'invalidReceipt' });
    launch.mockRejectedValueOnce(error);
    await mount();
    click('[data-open="report"]');
    await settle();
    click('[data-launch="task"]');
    await settle();
    click('[data-launch="task"]');
    await settle();
    expect(launch).toHaveBeenCalledTimes(2);
    expect(launch.mock.calls[0][0].requestId).not.toBe(launch.mock.calls[1][0].requestId);
});

test('sends required text input values separately from the edited recipe', async () => {
    const item = makeCase('report', 'analysis', 'Weekly report');
    item.inputs = [
        { id: 'brand', type: 'text', label: localized('Brand'), required: true, samplePath: 'assets/brand.txt' }
    ];
    dom.inspirationAPI.listCases = async () => [item];
    await mount();
    click('[data-open="report"]');
    await settle();
    const input = page.querySelector('[data-text-input="brand"]');
    input.value = 'Acme';
    input.dispatchEvent(new dom.Event('input', { bubbles: true }));
    click('[data-launch="task"]');
    expect(launch).toHaveBeenCalledWith(
        expect.objectContaining({ inputValues: { brand: 'Acme' }, prompt: 'Make Weekly report' })
    );
});

test('filters cases by the current-language capsule mode and persists the choice', async () => {
    const chinese = makeCase('chinese', 'analysis', 'Chinese report');
    const bilingual = makeCase('bilingual', 'analysis', 'Bilingual report');
    bilingual.languages = ['zh-CN', 'en-US'];
    const english = makeCase('english', 'analysis', 'English report');
    english.languages = ['en-US'];
    dom.inspirationAPI.listCases = async () => [chinese, bilingual, english];
    // 删掉 beforeEach 预设的档位，用真实默认值（仅当前语言）
    store.delete('opendesk-inspiration-language-filter');
    await mount();
    // 默认“仅当前语言”（界面语言 en-US）：精确语义，仅声明支持 en-US 的案例可见
    expect(page.querySelector('[data-language-mode="current"]').getAttribute('aria-pressed')).toBe('true');
    expect(page.querySelector('[data-language-mode="all"]').getAttribute('aria-pressed')).toBe('false');
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(2);
    expect(page.querySelector('[data-case-id="chinese"]')).toBeNull();
    // 卡片徽标按界面语言显示本地化语言名
    expect(page.querySelector('[data-case-id="bilingual"] .inspiration-language-badge').textContent).toBe(
        'Chinese (Simplified)'
    );
    // 切到“全部语言”：不再按语言过滤
    click('[data-language-mode="all"]');
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(3);
    expect(page.querySelector('[data-language-mode="all"]').getAttribute('aria-pressed')).toBe('true');
    // 元素重建后（localStorage 持久化）用户选择保持，重启浏览器也不丢
    page.remove();
    document.body.append(page);
    await settle();
    expect(page.querySelector('[data-language-mode="all"]').getAttribute('aria-pressed')).toBe('true');
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(3);
    // 切回“仅当前语言”并重建：选择同样保持
    click('[data-language-mode="current"]');
    page.remove();
    document.body.append(page);
    await settle();
    expect(page.querySelector('[data-language-mode="current"]').getAttribute('aria-pressed')).toBe('true');
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(2);
});

test('renders unknown language codes as-is and hides them in current-language mode', async () => {
    const exotic = makeCase('exotic', 'analysis', 'Exotic report');
    exotic.languages = ['th-TH'];
    dom.inspirationAPI.listCases = async () => [exotic];
    // 默认“仅当前语言”：th-TH 不匹配界面语言 en-US，案例隐藏
    store.delete('opendesk-inspiration-language-filter');
    await mount();
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(0);
    // 切到“全部语言”后案例可见，徽标原样展示未收录的语言码
    click('[data-language-mode="all"]');
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(1);
    expect(page.querySelector('.inspiration-language-badge').textContent).toBe('th-TH');
});

test('records the open timestamp only for community-installed cases', async () => {
    const community = makeCase('community-report', 'analysis', 'Community report');
    community.installedChannelId = 'official';
    dom.inspirationAPI.listCases = async () => [makeCase('report', 'analysis', 'Weekly report'), community];
    dom.inspirationAPI.markCaseViewed = jest.fn().mockResolvedValue(undefined);
    await mount();
    click('[data-open="report"]');
    await settle();
    expect(dom.inspirationAPI.markCaseViewed).not.toHaveBeenCalled();
    click('[data-back]');
    click('[data-open="community-report"]');
    await settle();
    expect(dom.inspirationAPI.markCaseViewed).toHaveBeenCalledTimes(1);
    expect(dom.inspirationAPI.markCaseViewed).toHaveBeenCalledWith('community-report');
});

test('records the open timestamp when a finished download switches to the installed detail', async () => {
    let downloadsListener: ((states: any[]) => void) | undefined;
    dom.inspirationAPI.getCommunityCatalog = async () => [makeCommunityEntry('community-weekly', 'Community weekly')];
    dom.inspirationAPI.listCommunityDownloads = async () => [];
    dom.inspirationAPI.downloadCase = jest.fn().mockResolvedValue(undefined);
    dom.inspirationAPI.onDownloadsChanged = (listener: (states: any[]) => void) => {
        downloadsListener = listener;
        return () => undefined;
    };
    const installed = makeCase('community-weekly', 'analysis', 'Community weekly');
    installed.installedChannelId = 'official';
    dom.inspirationAPI.listCases = async () => [makeCase('report', 'analysis', 'Weekly report')];
    dom.inspirationAPI.markCaseViewed = jest.fn().mockResolvedValue(undefined);
    await mount();
    click('[data-community-open="community-weekly"]');
    await settle();
    // 未安装条目没有 openedAt 记录：只有安装落位后的详情才计入
    expect(dom.inspirationAPI.markCaseViewed).not.toHaveBeenCalled();
    dom.inspirationAPI.listCases = async () => [makeCase('report', 'analysis', 'Weekly report'), installed];
    downloadsListener!([{ caseId: 'community-weekly', status: 'done', receivedBytes: 10, totalBytes: 10, error: '' }]);
    await settle();
    expect(page.querySelector('[data-open="community-weekly"]')).toBeNull();
    expect(page.querySelector('[data-prompt]')).not.toBeNull();
    expect(dom.inspirationAPI.markCaseViewed).toHaveBeenCalledTimes(1);
    expect(dom.inspirationAPI.markCaseViewed).toHaveBeenCalledWith('community-weekly');
});

test('community cards show the catalog thumbnail when present and the built-in cover otherwise', async () => {
    const thumbnail = 'data:image/png;base64,iVBORw0KGgo=';
    dom.inspirationAPI.getCommunityCatalog = async () => [
        makeCommunityEntry('with-thumb', 'With thumbnail', thumbnail),
        makeCommunityEntry('without-thumb', 'Without thumbnail')
    ];
    dom.inspirationAPI.listCommunityDownloads = async () => [];
    await mount();
    await settle();
    const withThumbnail = page.querySelector('[data-case-id="with-thumb"]');
    expect(withThumbnail.querySelector('img.inspiration-cover-image').getAttribute('src')).toBe(thumbnail);
    expect(withThumbnail.querySelector('.inspiration-cover-window')).toBeNull();
    // 未声明缩略图（或下载失败时主进程不下发 thumbnail）：显示内置默认封面
    const withoutThumbnail = page.querySelector('[data-case-id="without-thumb"]');
    expect(withoutThumbnail.querySelector('img')).toBeNull();
    expect(withoutThumbnail.querySelector('.inspiration-cover-window')).not.toBeNull();
    expect(page.querySelector('.inspiration-catalog .inspiration-kind')).toBeNull();
});

test('sizes the preview webview to fill the stage instead of a percentage height chain', () => {
    // Electron webview 的 guest 视口尺寸来自宿主元素盒模型；在 flex 滚动容器里 height:100%
    // 的百分比高度链不可靠，guest 会停在初始默认尺寸（300x150），游戏案例表现为渲染区域
    // 不占满预览舞台。内置浏览器应用的做法是舞台 position:relative + webview 绝对定位铺满，
    // 尺寸解析完全不经过百分比高度链，这里按同样约定守卫。
    const css = readFileSync(
        new URL('../../../main/applications/inspiration/renderer/styles.css', import.meta.url),
        'utf8'
    );
    const stageRule = /\.inspiration-preview-stage\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    // 绝对定位的包含块：舞台必须是 position:relative（首个匹配是主样式，媒体查询分支在后）
    expect(stageRule).toContain('position: relative');
    const webviewRule = /\.inspiration-preview-stage webview\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(webviewRule).toContain('position: absolute');
    expect(webviewRule).toMatch(/top:\s*0/);
    expect(webviewRule).toMatch(/left:\s*0/);
    expect(webviewRule).toContain('width: 100%');
    expect(webviewRule).toContain('height: 100%');
});

test('keeps thumbnail images from inheriting the cover category background', () => {
    // 缩略图 img 与分类封面容器共用 inspiration-cover-image 类名；若不限定在封面容器上，
    // img 会继承分类浅色底，在卡片圆角裁剪的抗锯齿边缘漏出亮边（深色模式表现为白边）
    const css = readFileSync(
        new URL('../../../main/applications/inspiration/renderer/styles.css', import.meta.url),
        'utf8'
    );
    expect(css).toMatch(/\.inspiration-cover\.inspiration-cover-image\s*\{/);
    // 精选卡片有缩略图时封面被铺满，封面底色不能再用分类浅色
    const featuredThumbCover =
        /\.inspiration-featured\.has-thumbnail \.inspiration-cover\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(featuredThumbCover).toContain('background: var(--catalog-media)');
});
