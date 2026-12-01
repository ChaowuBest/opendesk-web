import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';

/**
 * SVG 预览净化的真实效果验证。
 *
 * 为什么必须用真实浏览器内核测：DOMPurify 的 isSupported 依赖
 * `document.implementation.createHTMLDocument`，而 linkedom 没有这个方法，
 * 所以在 Jest（linkedom）下 sanitize 会**原样返回脏内容**。此时单元测试若不 mock
 * 只能断言「调用发生了」，若 mock 断言的又是假实现——两种都证明不了净化真的生效。
 *
 * 这里直接用 Electron（renderer 本来就跑在它里面）驱动一个隐藏窗口，喂进脏 SVG，
 * 断注入 shadow DOM 后的结果里没有 script / 事件属性 / javascript: 引用。
 *
 * OPENDESK_BROWSER_TESTS=1 node --test \
 *   src/tests/ut/node/renderer/previewer-svg-sanitize.browser.test.js
 */
const SKIP = process.env.OPENDESK_BROWSER_TESTS !== '1';

async function bundlePreviewer() {
    const result = await build({
        stdin: {
            contents:
                "export { enhanceToolPreviewCards, sanitizePreviewSvg } from './src/renderer/components/previewer.ts';",
            resolveDir: process.cwd(),
            loader: 'ts'
        },
        bundle: true,
        format: 'iife',
        globalName: 'Previewer',
        platform: 'browser',
        write: false
    });
    return result.outputFiles[0].text;
}

/** 与 writeFile 行内卡一致的 data 属性结构 */
function previewCard(svg) {
    return {
        lang: 'svg',
        rawCode: Buffer.from(svg, 'utf8').toString('base64')
    };
}

/**
 * 在 Electron 里跑一段页面脚本，返回它的结果。
 * 用临时目录承载 main/renderer 脚本，避免污染仓库。
 */
async function runInElectron(bundleText, cards) {
    const dir = await mkdtemp(path.join(tmpdir(), 'od-svg-sanitize-'));
    const mainFile = path.join(dir, 'main.cjs');
    const pageFile = path.join(dir, 'page.html');
    const bundleFile = path.join(dir, 'bundle.js');

    try {
        await writeFile(bundleFile, bundleText, 'utf8');
        await writeFile(pageFile, '<!doctype html><html><body></body></html>', 'utf8');

        const mainSource = `
const { app, BrowserWindow } = require('electron');
app.disableHardwareAcceleration();
const CARDS = ${JSON.stringify(cards)};
app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false } });
    await win.loadFile(${JSON.stringify(pageFile)});
    const result = await win.webContents.executeJavaScript(\`(async () => {
        await new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = 'bundle.js';
            s.onload = resolve;
            s.onerror = () => reject(new Error('bundle load failed'));
            document.head.appendChild(s);
        });
        const cards = ${JSON.stringify(cards)};
        const hosts = [];
        for (const card of cards) {
            const el = document.createElement('div');
            el.className = 'tool-preview-card';
            el.setAttribute('data-preview-lang', card.lang);
            el.setAttribute('data-raw-code', card.rawCode);
            document.body.appendChild(el);
            hosts.push(el);
        }
        window.Previewer.enhanceToolPreviewCards(document.body);
        // 给潜在的内联脚本留出执行时间
        await new Promise((resolve) => setTimeout(resolve, 100));
        return {
            xssFlag: window.__xss === undefined ? null : window.__xss,
            cards: hosts.map((el) => {
                const shadow = el.firstElementChild && el.firstElementChild.shadowRoot;
                const svg = shadow && shadow.querySelector('svg');
                return {
                    html: shadow ? shadow.innerHTML : '',
                    hasSvg: !!svg,
                    hasCircle: !!(shadow && shadow.querySelector('circle')),
                    circleFill: svg && svg.querySelector('circle') ? svg.querySelector('circle').getAttribute('fill') : null,
                    circleR: svg && svg.querySelector('circle') ? svg.querySelector('circle').getAttribute('r') : null
                };
            })
        };
    })()\`);
    console.log('OD_RESULT ' + JSON.stringify(result));
    app.exit(0);
}).catch((error) => {
    console.error('OD_ERROR ' + (error && error.message));
    app.exit(1);
});
`;
        await writeFile(mainFile, mainSource, 'utf8');

        const electronBinary = requireElectronBinary();
        const stdout = await new Promise((resolve, reject) => {
            execFile(
                electronBinary,
                [mainFile],
                {
                    cwd: dir,
                    timeout: 60_000,
                    windowsHide: true,
                    env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' }
                },
                (error, out, err) => {
                    const combined = `${out}\n${err}`;
                    const errorLine = /OD_ERROR (.+)/.exec(combined);
                    if (errorLine) return reject(new Error(errorLine[1]));
                    if (error) return reject(new Error(`${error.message}\n${combined}`));
                    resolve(combined);
                }
            );
        });

        const match = /OD_RESULT (.+)/.exec(stdout);
        assert.ok(match, `Electron 未返回结果:\n${stdout}`);
        return JSON.parse(match[1]);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

function requireElectronBinary() {
    // electron 包的默认导出就是可执行文件路径；ESM 下需要读 manifest 或走 createRequire
    const bin = process.env.ELECTRON_BINARY || createRequire(import.meta.url)('electron');
    assert.equal(typeof bin, 'string', '未找到 Electron 可执行文件');
    return bin;
}

test('SVG 预览在真实 Chromium 中确实剥离脚本、事件属性与 javascript: 引用', { skip: SKIP }, async () => {
    const dirty =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="alert(1)">' +
        '<script>window.__xss = 1;</script>' +
        '<a href="javascript:alert(3)"><circle cx="5" cy="5" r="4" fill="red"/></a>' +
        '<rect width="3" height="3" onclick="alert(4)"/>' +
        '</svg>';

    const result = await runInElectron(await bundlePreviewer(), [previewCard(dirty)]);
    const card = result.cards[0];

    assert.ok(card.hasSvg, '净化后仍应渲染出 svg 元素');
    assert.ok(card.hasCircle, '图形内容不能被净化清除');
    assert.equal(card.circleFill, 'red', '普通展示属性应保留');
    assert.equal(card.circleR, '4', '几何属性应保留');

    assert.ok(!/<script/i.test(card.html), 'SVG 里的 <script> 必须被剥离');
    assert.ok(!/\sonload/i.test(card.html), '事件属性 onload 必须被剥离');
    assert.ok(!/\sonclick/i.test(card.html), '事件属性 onclick 必须被剥离');
    assert.ok(!/javascript:/i.test(card.html), 'javascript: 引用必须被剥离');

    assert.equal(result.xssFlag, null, '净化后注入的 SVG 不能执行其中携带的脚本');
});

test('正常 SVG 不被净化误伤，仍能完整渲染', { skip: SKIP }, async () => {
    const clean =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">' +
        '<circle cx="10" cy="10" r="8" fill="blue" stroke="black"/>' +
        '</svg>';

    const result = await runInElectron(await bundlePreviewer(), [previewCard(clean)]);
    const card = result.cards[0];

    assert.ok(card.hasSvg, '干净 SVG 必须渲染');
    assert.ok(card.hasCircle, '圆形元素必须保留');
    assert.equal(card.circleFill, 'blue', 'fill 属性不能丢');
    assert.equal(card.circleR, '8', 'r 属性不能丢');
});
