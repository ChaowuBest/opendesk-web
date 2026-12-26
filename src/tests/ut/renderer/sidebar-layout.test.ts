import { jest } from '@jest/globals';
import { parseHTML } from 'linkedom';
import {
    initializeSidebarLayout,
    isSidebarCollapsed,
    MAX_SIDEBAR_WIDTH_RATIO
} from '../../../renderer/sidebarLayout.js';

describe('desktop sidebar layout', () => {
    let setStoredCollapsedState: jest.Mock;

    beforeEach(() => {
        const { window, document } = parseHTML(`
            <div id="app-root">
                <splitter-widget></splitter-widget>
                <main-sidebar id="main-sidebar">
                    <div class="sb-full-wrapper"></div>
                    <div class="sb-collapsed-wrapper"></div>
                </main-sidebar>
                <div id="leftPanel"></div>
                <button id="expand-sidebar-btn" class="sidebar-expand-rail" hidden></button>
                <div id="rightPanel" style="overflow: auto">
                    <div id="rightPanelInner" style="position: relative; width: 100%; height: 100%"></div>
                </div>
            </div>
        `);
        const storage = new Map<string, string>();
        setStoredCollapsedState = jest.fn((key: string, value: string) => storage.set(key, value));
        Object.assign(globalThis, {
            window,
            document,
            HTMLElement: window.HTMLElement,
            customElements: window.customElements,
            CustomEvent: window.CustomEvent,
            Event: window.Event,
            localStorage: {
                getItem: (key: string) => storage.get(key) ?? null,
                setItem: setStoredCollapsedState
            },
            navigator: { language: 'zh-CN', languages: ['zh-CN'] }
        });
        Object.assign(window, { settingAPI: undefined, innerWidth: 1024 });
    });

    function resize(innerWidth: number) {
        Object.assign(window, { innerWidth });
        window.dispatchEvent(new Event('resize'));
    }

    function collapseRequest(collapsed: boolean, persist = true) {
        document.dispatchEvent(new CustomEvent('sidebar-collapse-request', { detail: { collapsed, persist } }));
    }

    test('crossing from wide to narrow collapses the sidebar', () => {
        const controller = initializeSidebarLayout()!;
        expect(isSidebarCollapsed()).toBe(false);

        resize(800);
        expect(isSidebarCollapsed()).toBe(true);

        resize(1200);
        expect(isSidebarCollapsed()).toBe(false);
        controller.destroy();
    });

    test('narrow windows auto-collapse only on startup or when crossing from wide to narrow', () => {
        resize(736);
        const controller = initializeSidebarLayout()!;
        expect(isSidebarCollapsed()).toBe(true);
        expect(setStoredCollapsedState).not.toHaveBeenCalled();

        document.getElementById('expand-sidebar-btn')!.click();
        resize(800);
        expect(isSidebarCollapsed()).toBe(false);
        resize(1024);
        resize(736);
        expect(isSidebarCollapsed()).toBe(true);
        resize(1024);
        expect(isSidebarCollapsed()).toBe(false);
        controller.destroy();
    });

    test('closing a preview or widening the window respects the latest manual choice', () => {
        const controller = initializeSidebarLayout()!;
        controller.setCollapsed(true);
        resize(736);
        controller.setCollapsed(false);
        resize(1024);
        expect(isSidebarCollapsed()).toBe(false);

        collapseRequest(true, false);
        controller.setCollapsed(true);
        collapseRequest(false, false);
        expect(isSidebarCollapsed()).toBe(true);
        controller.destroy();
    });

    test('collapses from the sidebar request and expands from the rail button', () => {
        jest.useFakeTimers();
        const controller = initializeSidebarLayout();
        const appRoot = document.getElementById('app-root')!;
        const sidebar = document.getElementById('main-sidebar')!;
        const expandButton = document.getElementById('expand-sidebar-btn')!;

        collapseRequest(true);

        expect(isSidebarCollapsed()).toBe(true);
        expect(expandButton.hidden).toBe(false);
        // 窄条内容与收起后的 padding 要等宽度过渡跑完才切，否则会在 316px 容器里闪一下
        expect(appRoot.classList.contains('sidebar-collapsed')).toBe(false);
        expect(sidebar.hasAttribute('data-collapsed')).toBe(false);

        jest.advanceTimersByTime(240);
        expect(appRoot.classList.contains('sidebar-collapsed')).toBe(true);
        expect(sidebar.hasAttribute('data-collapsed')).toBe(true);

        expandButton.click();

        // 展开方向立即切回完整侧边栏，避免内容被 50px 容器挤成窄高条
        expect(isSidebarCollapsed()).toBe(false);
        expect(appRoot.classList.contains('sidebar-collapsed')).toBe(false);
        expect(sidebar.hasAttribute('data-collapsed')).toBe(false);
        expect(expandButton.hidden).toBe(true);
        controller?.destroy();
        jest.useRealTimers();
    });

    test('splitter keeps its configured width while collapsed', async () => {
        await import('../../../renderer/components/splitter.js');
        const splitter = document.createElement('splitter-widget') as HTMLElement & {
            setCollapsed: (collapsed: boolean) => void;
            isCollapsed: () => boolean;
            _startResize: () => void;
            _stopResize: () => void;
            shadowRoot: ShadowRoot;
        };
        splitter.setAttribute('initial-width', '376');
        document.body.appendChild(splitter);

        splitter.setCollapsed(true);
        expect(splitter.isCollapsed()).toBe(true);
        expect(splitter.getAttribute('aria-expanded')).toBe('false');

        splitter.setCollapsed(false);
        const leftPanel = splitter.shadowRoot.getElementById('leftPanel') as HTMLElement;
        expect(splitter.isCollapsed()).toBe(false);
        expect(leftPanel.style.width).toBe('376px');

        splitter._startResize();
        expect(splitter.hasAttribute('resizing')).toBe(true);
        splitter._stopResize();
        expect(splitter.hasAttribute('resizing')).toBe(false);

        const defaultSplitter = document.createElement('splitter-widget') as HTMLElement & {
            shadowRoot: ShadowRoot;
        };
        document.body.appendChild(defaultSplitter);

        const defaultLeftPanel = defaultSplitter.shadowRoot.getElementById('leftPanel') as HTMLElement;
        expect(defaultLeftPanel.style.width).toBe('316px');
        expect(defaultSplitter.shadowRoot.querySelector('style')?.textContent).toContain(
            'background: var(--od-bg, #f8f8f8);'
        );
    });

    test('preview and narrow window each keep the sidebar collapsed without changing the preference', () => {
        const controller = initializeSidebarLayout()!;
        collapseRequest(true, false);
        expect(isSidebarCollapsed()).toBe(true);
        resize(736);
        collapseRequest(false, false);
        expect(isSidebarCollapsed()).toBe(true);

        collapseRequest(true, false);
        resize(1024);
        expect(isSidebarCollapsed()).toBe(true);
        collapseRequest(false, false);
        expect(isSidebarCollapsed()).toBe(false);
        expect(setStoredCollapsedState).not.toHaveBeenCalled();
        controller.destroy();
    });

    test.each([
        [376, 376],
        [800, 736 * MAX_SIDEBAR_WIDTH_RATIO]
    ])('clamps the expanding sidebar to the available width (%i)', (width, expected) => {
        jest.useFakeTimers();
        const splitter = document.querySelector('splitter-widget')!;
        // splitter 记录的分栏宽度；#leftPanel 在测试里没有内边距
        const shadow = splitter.attachShadow({ mode: 'open' });
        const slot = document.createElement('div');
        slot.id = 'leftPanel';
        Object.defineProperty(splitter, 'clientWidth', { value: 736 });
        slot.style.width = `${width}px`;
        shadow.appendChild(slot);

        const controller = initializeSidebarLayout();
        const wrapper = document.querySelector('.sb-full-wrapper') as HTMLElement;

        collapseRequest(true);
        jest.advanceTimersByTime(240);
        collapseRequest(false);

        // 展开时内容必须按目标宽度排版，否则会被 50px 容器挤成一列窄高条
        expect(wrapper.style.width).toBe(`${expected}px`);
        expect(slot.style.width).toBe(`${width}px`);

        jest.advanceTimersByTime(240);
        expect(wrapper.style.width || '').toBe('');
        controller?.destroy();
    });

    test('keeps the collapse transition running when the same state is requested again', () => {
        jest.useFakeTimers();
        const controller = initializeSidebarLayout();
        const appRoot = document.getElementById('app-root')!;
        const wrapper = document.querySelector('.sb-full-wrapper') as HTMLElement;
        wrapper.getBoundingClientRect = () => ({ width: 316 }) as unknown as DOMRect;

        collapseRequest(true);
        // 聚焦布局激活时会再派发一次 collapsed:true（persist:false）。重复请求不能打断
        // 正在进行的收起动画，否则窄条会在 316px 容器里立刻冒出来、闪一下
        collapseRequest(true, false);

        expect(appRoot.classList.contains('sidebar-collapsed')).toBe(false);
        expect(wrapper.style.width).toBe('316px');

        jest.advanceTimersByTime(240);
        expect(appRoot.classList.contains('sidebar-collapsed')).toBe(true);
        expect(wrapper.style.width || '').toBe('');
        controller?.destroy();
    });

    test('reports the collapsed state while the transition is still running', () => {
        jest.useFakeTimers();
        const controller = initializeSidebarLayout();
        const appRoot = document.getElementById('app-root')!;

        collapseRequest(true);
        // 视觉状态（class）被推迟到过渡结束，过渡中只能以 splitter 的收起属性为准：
        // 聚焦布局激活时若读到旧值，退出聚焦布局会把用户刚收起的侧边栏重新弹开
        expect(appRoot.classList.contains('sidebar-collapsed')).toBe(false);
        expect(isSidebarCollapsed()).toBe(true);

        collapseRequest(false);
        expect(appRoot.classList.contains('sidebar-collapsed')).toBe(false);
        expect(isSidebarCollapsed()).toBe(false);
        controller?.destroy();
    });

    test('keeps the full sidebar visible when the state flips mid-transition', () => {
        jest.useFakeTimers();
        const controller = initializeSidebarLayout();
        const sidebar = document.getElementById('main-sidebar')!;

        collapseRequest(true);
        // 收起还没落定就反向展开：窄条状态不能被应用，否则会先闪成一条再切回完整侧栏
        collapseRequest(false);
        jest.advanceTimersByTime(240);

        expect(sidebar.hasAttribute('data-collapsed')).toBe(false);
        controller?.destroy();
    });

    describe('right panel width freeze during the sidebar transition', () => {
        // 刻意带小数的宽度：取整会与 100% 产生亚像素差异并触发一次全量重排
        const RIGHT_PANEL_WIDTH = 964.3357;

        const prepareRightPanel = (): { panel: HTMLElement; inner: HTMLElement } => {
            const panel = document.getElementById('rightPanel')!;
            const inner = document.getElementById('rightPanelInner')!;
            inner.getBoundingClientRect = () => ({ width: RIGHT_PANEL_WIDTH }) as unknown as DOMRect;
            return { panel, inner };
        };

        afterEach(() => {
            jest.useRealTimers();
            delete (window as any).matchMedia;
        });

        test('freezes the content width for the duration of the width transition', () => {
            jest.useFakeTimers();
            const { panel, inner } = prepareRightPanel();
            const controller = initializeSidebarLayout();

            collapseRequest(true);

            // 精确浮点宽度：取整会与 100% 产生亚像素差异，赋值瞬间就会触发一次全量重排
            expect(inner.style.width).toBe(`${RIGHT_PANEL_WIDTH}px`);
            expect(panel.style.overflowX).toBe('hidden');

            jest.advanceTimersByTime(240);
            expect(inner.style.width).toBe('100%');
            expect(panel.style.overflowX).toBe('');
            controller?.destroy();
        });

        test('keeps the first frozen width when the state toggles rapidly', () => {
            jest.useFakeTimers();
            const { inner } = prepareRightPanel();
            const controller = initializeSidebarLayout();

            collapseRequest(true);
            // 动画中途再点一次：不能按当前（过渡中的）可视宽度重新取基准，否则内容会跳宽
            inner.getBoundingClientRect = () => ({ width: 1200 }) as unknown as DOMRect;
            collapseRequest(false);

            expect(inner.style.width).toBe(`${RIGHT_PANEL_WIDTH}px`);
            jest.advanceTimersByTime(240);
            expect(inner.style.width).toBe('100%');
            controller?.destroy();
        });

        test('skips the freeze when the user prefers reduced motion', () => {
            jest.useFakeTimers();
            const { panel, inner } = prepareRightPanel();
            (window as any).matchMedia = () => ({ matches: true });
            const controller = initializeSidebarLayout();

            collapseRequest(true);

            expect(inner.style.width).toBe('100%');
            expect(panel.style.overflowX).not.toBe('hidden');
            controller?.destroy();
        });

        test('restores the content width when the controller is destroyed', () => {
            jest.useFakeTimers();
            const { panel, inner } = prepareRightPanel();
            const controller = initializeSidebarLayout();

            collapseRequest(true);
            expect(inner.style.width).toBe(`${RIGHT_PANEL_WIDTH}px`);

            controller?.destroy();
            expect(inner.style.width).toBe('100%');
            expect(panel.style.overflowX).toBe('');
        });
    });
});
