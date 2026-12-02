import { beforeAll, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

/**
 * SVG 预览净化的「接线」验证。
 *
 * 重要边界：linkedom 缺少 document.implementation.createHTMLDocument，DOMPurify
 * 因此 isSupported=false，sanitize 会**原样返回脏内容**。所以本文件只能证明：
 *   1. 注入 shadow DOM 前确实调用了 sanitizer；
 *   2. 传给 sanitizer 的是解码后的原文与 SVG profile 策略。
 * 它**证明不了净化本身有效**——那需要真实浏览器内核，见
 * src/tests/ut/node/renderer/previewer-svg-sanitize.browser.test.js
 * （OPENDESK_BROWSER_TESTS=1 时用 Electron 驱动）。
 */
type SanitizeCall = { text: string; config: unknown };

const sanitizeCalls: SanitizeCall[] = [];

function fakeSanitize(text: string, config: unknown): string {
    sanitizeCalls.push({ text, config });
    return text.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/\son[a-z]+="[^"]*"/gi, '');
}

const DIRTY_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="alert(1)">' +
    '<script>alert(2)</script><circle cx="5" cy="5" r="4" fill="red"/></svg>';

let previewer: typeof import('../../../renderer/components/previewer.js');

function base64(text: string): string {
    return Buffer.from(text, 'utf8').toString('base64');
}

beforeAll(async () => {
    const { window } = parseHTML('<!doctype html><html><body></body></html>');
    Object.assign(globalThis, {
        window,
        document: window.document,
        HTMLElement: window.HTMLElement,
        Node: window.Node
    });

    await jest.unstable_mockModule('dompurify', () => ({ default: { sanitize: fakeSanitize } }));
    previewer = await import('../../../renderer/components/previewer.js');
});

describe('SVG 预览净化', () => {
    test('注入 shadow DOM 的是净化后的内容，脚本与事件属性被剥离', () => {
        sanitizeCalls.length = 0;

        const container = document.createElement('div');
        const card = document.createElement('div');
        card.className = 'tool-preview-card';
        card.setAttribute('data-preview-lang', 'svg');
        card.setAttribute('data-raw-code', base64(DIRTY_SVG));
        container.appendChild(card);

        previewer.enhanceToolPreviewCards(container);

        const shadowRoot = card.firstElementChild?.shadowRoot;
        expect(shadowRoot).toBeTruthy();
        expect(shadowRoot!.innerHTML).toContain('<svg');
        expect(shadowRoot!.innerHTML).not.toContain('<script');
        expect(shadowRoot!.innerHTML).not.toContain('onload');
        // 图形本身保留，净化不能把整张图弄没
        expect(shadowRoot!.innerHTML).toContain('<circle');
    });

    test('净化策略与 mermaid 图表一致（SVG profile），且输入是解码后的原文', () => {
        sanitizeCalls.length = 0;

        expect(previewer.sanitizePreviewSvg(DIRTY_SVG)).not.toContain('<script');
        expect(sanitizeCalls).toHaveLength(1);
        expect(sanitizeCalls[0].text).toBe(DIRTY_SVG);
        expect(sanitizeCalls[0].config).toEqual({ USE_PROFILES: { svg: true, svgFilters: true } });
    });
});
