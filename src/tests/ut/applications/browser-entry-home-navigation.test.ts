import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { escapeHtml } from '../../../common/utils/escape.js';

interface TestTab {
    id: number;
    url: string;
    webview: any;
    wrapEl: HTMLElement | null;
    ready: boolean;
    internalUrl?: string;
}

type TestWidget = HTMLElement & {
    tabs: TestTab[];
    activeTabId: number;
    openUrl: (url: string) => void;
    navigateTo: (input: string) => void;
    goHome: () => void;
};

function stubWebview(wv: any): void {
    wv.executeJavaScript = () => Promise.resolve();
    wv.getWebContentsId = () => 101;
    wv.setZoomFactor = () => undefined;
    wv.canGoBack = () => false;
    wv.canGoForward = () => false;
    wv.loadURL = jest.fn();
}

/** 主框架真实导航（跳转/刷新）：遮罩的唯一触发来源 */
function mainFrameNav(): Event {
    const event = new window.Event('did-start-navigation');
    (event as any).isMainFrame = true;
    (event as any).isInPlace = false;
    return event;
}

/** 子框架导航（iframe 加载）：不应触发遮罩 */
function subFrameNav(): Event {
    const event = new window.Event('did-start-navigation');
    (event as any).isMainFrame = false;
    (event as any).isInPlace = false;
    return event;
}

/** 同文档导航（pushState/hash）：不应触发遮罩 */
function inPlaceNav(): Event {
    const event = new window.Event('did-start-navigation');
    (event as any).isMainFrame = true;
    (event as any).isInPlace = true;
    return event;
}

describe('browser entry widget navigation', () => {
    let widget: TestWidget;
    const showConfirmModal = jest.fn(async (_options: { message: string }) => false);

    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            Element: window.Element,
            CustomEvent: window.CustomEvent,
            customElements: window.customElements,
            localStorage: {
                getItem: () => null,
                setItem: () => undefined,
                removeItem: () => undefined
            },
            ResizeObserver: class {
                observe() {}
                disconnect() {}
            },
            requestAnimationFrame: (callback: FrameRequestCallback) => {
                callback(0);
                return 0;
            },
            cancelAnimationFrame: () => undefined
        });
        (window.Element.prototype as any).scrollIntoView = () => undefined;

        jest.useFakeTimers();

        await jest.unstable_mockModule('../../../renderer/components/confirmModal.ts', () => ({
            showConfirmModal,
            // entry.ts 也从这个模块取 escapeModalText（真实实现是 escapeHtml + 换行转 <br>）
            escapeModalText: (text: string) => escapeHtml(text)
        }));

        await import('../../../main/applications/browser/renderer/entry.js');
    });

    beforeEach(() => {
        document.body.innerHTML = '';
        widget = document.createElement('browser-entry-widget') as TestWidget;
        document.body.appendChild(widget);
    });

    afterEach(() => {
        delete (window as any).settingAPI;
        delete (window as any).applicationRegistryAPI;
    });

    test('renders the certificate name as text in the deletion result', async () => {
        const name = '<b>Test Certificate</b>';
        (window as any).applicationRegistryAPI = {
            callMainWorld: async (_bundle: string, method: string) =>
                method === 'getBrowserCertificates'
                    ? [{ fingerprint256: 'cert-fingerprint', commonName: name }]
                    : { success: true, message: name }
        };
        showConfirmModal.mockResolvedValueOnce(true);
        const container = document.createElement('div');
        container.innerHTML = '<div id="wb-cert-list"></div>';

        await (widget as any)._loadCertificates(container);
        container.querySelector<HTMLButtonElement>('[data-action="bs-delete-cert"]')!.click();
        await jest.advanceTimersByTimeAsync(0);

        expect(showConfirmModal).toHaveBeenLastCalledWith(expect.objectContaining({ message: escapeHtml(name) }));
    });

    function activeTab(): TestTab {
        return widget.tabs[0];
    }

    test('queues a URL received before asynchronous initialization and opens it when ready', async () => {
        let releaseSetting!: (value: unknown) => void;
        (window as any).settingAPI = {
            loadSettingObject: () =>
                new Promise((resolve) => {
                    releaseSetting = resolve;
                })
        };
        document.body.innerHTML = '';
        widget = document.createElement('browser-entry-widget') as TestWidget;
        document.body.appendChild(widget);

        widget.openUrl('https://example.com/from-card');
        expect(widget.tabs).toHaveLength(0);

        releaseSetting({});
        await Promise.resolve();

        const opened = widget.tabs.find((tab) => tab.url === 'https://example.com/from-card');
        expect(opened?.wrapEl?.querySelector('webview')?.getAttribute('src')).toBe('https://example.com/from-card');
        expect(widget.activeTabId).toBe(opened?.id);
    });

    test('navigating after going home creates a fresh webview instead of reusing the detached one', () => {
        const tab = activeTab();
        expect(tab.internalUrl).toBe('opendesk://homepage/');
        expect(tab.webview).toBeNull();

        // 1. 首次地址栏导航：正常创建 webview 并就绪
        widget.navigateTo('https://example.com');
        expect(tab.webview).not.toBeNull();
        stubWebview(tab.webview);
        tab.webview.dispatchEvent(new CustomEvent('dom-ready'));
        expect(tab.ready).toBe(true);

        // 2. 点击主页：回到内部主页页
        const staleWebview = tab.webview;
        widget.goHome();
        expect(tab.internalUrl).toBe('opendesk://homepage/');
        expect(tab.wrapEl!.querySelector('.wb-hp')).not.toBeNull();

        // 3. 再在地址栏输入网址：必须加载新页面，而不是对已脱离 DOM 的 webview 导航
        widget.navigateTo('https://another.example.org');
        expect(tab.wrapEl!.querySelector('.wb-hp')).toBeNull();
        const wvEl = tab.wrapEl!.querySelector('webview');
        expect(wvEl).not.toBeNull();
        expect(wvEl!.getAttribute('src')).toBe('https://another.example.org');
        expect(tab.webview).not.toBe(staleWebview);
        expect(staleWebview.isConnected).toBe(false);
    });

    test('slow navigation shows a loading bar until loading stops', () => {
        widget.navigateTo('https://example.com');
        const tab = activeTab();
        stubWebview(tab.webview);
        tab.webview.dispatchEvent(new CustomEvent('dom-ready'));

        tab.webview.dispatchEvent(mainFrameNav());
        // 延迟显示，避免快速加载时闪烁
        expect(tab.wrapEl!.querySelector('.wb-loading-bar')).toBeNull();

        jest.advanceTimersByTime(400);
        const bar = tab.wrapEl!.querySelector('.wb-loading-bar');
        expect(bar).not.toBeNull();
        expect(bar!.childElementCount).toBe(0);
        expect(bar!.getAttribute('aria-hidden')).toBe('true');
        expect(tab.wrapEl!.getAttribute('aria-busy')).toBe('true');

        tab.webview.dispatchEvent(new CustomEvent('did-stop-loading'));
        expect(tab.wrapEl!.querySelector('.wb-loading-bar')).toBeNull();
        expect(tab.wrapEl!.getAttribute('aria-busy')).toBeNull();
    });

    test('fast navigation does not flash the loading bar', () => {
        widget.navigateTo('https://example.com');
        const tab = activeTab();
        stubWebview(tab.webview);
        tab.webview.dispatchEvent(new CustomEvent('dom-ready'));

        tab.webview.dispatchEvent(mainFrameNav());
        tab.webview.dispatchEvent(new CustomEvent('did-stop-loading'));
        jest.advanceTimersByTime(400);

        expect(tab.wrapEl!.querySelector('.wb-loading-bar')).toBeNull();
    });

    test('going home drops any pending loading bar work with the destroyed webview', () => {
        widget.navigateTo('https://example.com');
        const tab = activeTab();
        stubWebview(tab.webview);
        tab.webview.dispatchEvent(new CustomEvent('dom-ready'));

        tab.webview.dispatchEvent(mainFrameNav());
        widget.goHome();
        jest.advanceTimersByTime(400);

        expect(tab.wrapEl!.querySelector('.wb-loading-bar')).toBeNull();
        expect(tab.wrapEl!.querySelector('.wb-hp')).not.toBeNull();
    });

    test('bar clears as soon as navigation commits even while the page keeps loading', () => {
        widget.navigateTo('https://example.com');
        const tab = activeTab();
        stubWebview(tab.webview);
        tab.webview.dispatchEvent(new CustomEvent('dom-ready'));

        // 慢服务器：commit 之前 loading 已持续超过延迟阈值，进度条出现
        tab.webview.dispatchEvent(mainFrameNav());
        jest.advanceTimersByTime(400);
        expect(tab.wrapEl!.querySelector('.wb-loading-bar')).not.toBeNull();

        // 页面 commit（did-navigate）：内容已开始渲染，进度条必须立即消失
        const navEvent = new window.Event('did-navigate');
        (navEvent as any).url = 'https://example.com/';
        tab.webview.dispatchEvent(navEvent);
        expect(tab.wrapEl!.querySelector('.wb-loading-bar')).toBeNull();

        // commit 后资源仍在加载（尚未 did-stop-loading），进度条不应再次出现
        jest.advanceTimersByTime(2000);
        expect(tab.wrapEl!.querySelector('.wb-loading-bar')).toBeNull();
    });

    test('in-page navigation clears the bar without waiting for load completion', () => {
        widget.navigateTo('https://example.com');
        const tab = activeTab();
        stubWebview(tab.webview);
        tab.webview.dispatchEvent(new CustomEvent('dom-ready'));

        tab.webview.dispatchEvent(mainFrameNav());
        jest.advanceTimersByTime(400);
        expect(tab.wrapEl!.querySelector('.wb-loading-bar')).not.toBeNull();

        const inPageEvent = new window.Event('did-navigate-in-page');
        (inPageEvent as any).url = 'https://example.com/#section';
        tab.webview.dispatchEvent(inPageEvent);
        expect(tab.wrapEl!.querySelector('.wb-loading-bar')).toBeNull();
    });

    test('failed main-frame load clears the bar', () => {
        widget.navigateTo('https://example.com');
        const tab = activeTab();
        stubWebview(tab.webview);
        tab.webview.dispatchEvent(new CustomEvent('dom-ready'));

        tab.webview.dispatchEvent(mainFrameNav());
        jest.advanceTimersByTime(400);
        expect(tab.wrapEl!.querySelector('.wb-loading-bar')).not.toBeNull();

        const failEvent = new window.Event('did-fail-load');
        (failEvent as any).errorCode = -105;
        (failEvent as any).errorDescription = 'ERR_NAME_NOT_RESOLVED';
        (failEvent as any).validatedURL = 'https://example.com/';
        (failEvent as any).isMainFrame = true;
        tab.webview.dispatchEvent(failEvent);
        expect(tab.wrapEl!.querySelector('.wb-loading-bar')).toBeNull();
    });

    test('subframe navigation does not flash the loading bar', () => {
        widget.navigateTo('https://example.com');
        const tab = activeTab();
        stubWebview(tab.webview);
        tab.webview.dispatchEvent(new CustomEvent('dom-ready'));

        // 已加载完的页面上 iframe 轮换刷新不应让进度条反复闪现
        tab.webview.dispatchEvent(subFrameNav());
        jest.advanceTimersByTime(400);
        expect(tab.wrapEl!.querySelector('.wb-loading-bar')).toBeNull();
    });

    test('same-document navigation does not trigger the loading bar', () => {
        widget.navigateTo('https://example.com');
        const tab = activeTab();
        stubWebview(tab.webview);
        tab.webview.dispatchEvent(new CustomEvent('dom-ready'));

        tab.webview.dispatchEvent(inPlaceNav());
        jest.advanceTimersByTime(400);
        expect(tab.wrapEl!.querySelector('.wb-loading-bar')).toBeNull();
    });
});
