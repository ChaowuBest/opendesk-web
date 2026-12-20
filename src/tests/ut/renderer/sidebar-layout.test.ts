import { jest } from '@jest/globals';
import { parseHTML } from 'linkedom';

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
        (window as any).settingAPI = undefined;
    });

    test('automation switches to a compact rail and a dismissible drawer without overwriting the desktop preference', async () => {
        const { initializeSidebarLayout } = await import('../../../renderer/sidebarLayout.js');
        document.body.insertAdjacentHTML('beforeend', '<button id="automation-menu"></button>');
        const splitter = document.querySelector('splitter-widget')!;
        const controller = initializeSidebarLayout();
        Object.assign(window, { innerWidth: 900 });
        window.dispatchEvent(new CustomEvent('od-view-changed', { detail: { appBundle: 'todomgr' } }));
        expect(splitter.hasAttribute('collapsed')).toBe(true);
        Object.assign(window, { innerWidth: 736 });
        window.dispatchEvent(new Event('resize'));
        expect(splitter.hasAttribute('automation-drawer')).toBe(true);
        document.getElementById('automation-menu')!.click();
        expect(splitter.hasAttribute('drawer-open')).toBe(true);
        document.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
        expect(splitter.hasAttribute('drawer-open')).toBe(false);
        window.dispatchEvent(new CustomEvent('od-view-changed', { detail: { view: 'home' } }));
        expect(splitter.hasAttribute('automation-drawer')).toBe(false);
        expect(splitter.hasAttribute('collapsed')).toBe(false);
        expect(setStoredCollapsedState).not.toHaveBeenCalled();
        controller?.destroy();
    });

    test('collapses from the sidebar request and expands from the rail button', async () => {
        jest.useFakeTimers();
        const { initializeSidebarLayout } = await import('../../../renderer/sidebarLayout.js');
        const splitter = document.querySelector('splitter-widget') as HTMLElement & {
            setCollapsed: jest.Mock;
        };
        splitter.setCollapsed = jest.fn();

        const controller = initializeSidebarLayout();
        const appRoot = document.getElementById('app-root')!;
        const sidebar = document.getElementById('main-sidebar')!;
        const expandButton = document.getElementById('expand-sidebar-btn')!;

        document.dispatchEvent(
            new CustomEvent('sidebar-collapse-request', {
                detail: { collapsed: true },
                bubbles: true
            })
        );

        expect(splitter.setCollapsed).toHaveBeenLastCalledWith(true);
        expect(expandButton.hidden).toBe(false);
        // 窄条内容与收起后的 padding 要等宽度过渡跑完才切，否则会在 316px 容器里闪一下
        expect(appRoot.classList.contains('sidebar-collapsed')).toBe(false);
        expect(sidebar.hasAttribute('data-collapsed')).toBe(false);

        jest.advanceTimersByTime(240);
        expect(appRoot.classList.contains('sidebar-collapsed')).toBe(true);
        expect(sidebar.hasAttribute('data-collapsed')).toBe(true);

        expandButton.click();

        // 展开方向立即切回完整侧边栏，避免内容被 50px 容器挤成窄高条
        expect(splitter.setCollapsed).toHaveBeenLastCalledWith(false);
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

    test('supports temporary automatic collapse without overwriting the user preference', async () => {
        const { initializeSidebarLayout } = await import('../../../renderer/sidebarLayout.js');
        const splitter = document.querySelector('splitter-widget') as HTMLElement & {
            setCollapsed: jest.Mock;
        };
        splitter.setCollapsed = jest.fn();
        const controller = initializeSidebarLayout();
        setStoredCollapsedState.mockClear();

        document.dispatchEvent(
            new CustomEvent('sidebar-collapse-request', {
                detail: { collapsed: true, persist: false },
                bubbles: true
            })
        );

        expect(splitter.setCollapsed).toHaveBeenLastCalledWith(true);
        expect(setStoredCollapsedState).not.toHaveBeenCalled();
        controller?.destroy();
    });

    test('keeps the sidebar content at its expanded width while expanding', async () => {
        jest.useFakeTimers();
        const { initializeSidebarLayout } = await import('../../../renderer/sidebarLayout.js');
        const splitter = document.querySelector('splitter-widget') as HTMLElement & {
            setCollapsed: jest.Mock;
            shadowRoot: ShadowRoot | null;
        };
        splitter.setCollapsed = jest.fn();
        // splitter 记录的分栏宽度；#leftPanel 在测试里没有内边距
        const shadow = splitter.attachShadow({ mode: 'open' });
        const slot = document.createElement('div');
        slot.id = 'leftPanel';
        slot.style.width = '376px';
        shadow.appendChild(slot);

        const controller = initializeSidebarLayout();
        const wrapper = document.querySelector('.sb-full-wrapper') as HTMLElement;
        const collapseRequest = (collapsed: boolean) =>
            document.dispatchEvent(new CustomEvent('sidebar-collapse-request', { detail: { collapsed } }));

        collapseRequest(true);
        jest.advanceTimersByTime(240);
        collapseRequest(false);

        // 展开时内容必须按目标宽度排版，否则会被 50px 容器挤成一列窄高条
        expect(wrapper.style.width).toBe('376px');

        jest.advanceTimersByTime(240);
        expect(wrapper.style.width || '').toBe('');
        controller?.destroy();
    });

    test('keeps the collapse transition running when the same state is requested again', async () => {
        jest.useFakeTimers();
        const { initializeSidebarLayout } = await import('../../../renderer/sidebarLayout.js');
        const splitter = document.querySelector('splitter-widget') as HTMLElement & { setCollapsed: jest.Mock };
        splitter.setCollapsed = jest.fn();
        const controller = initializeSidebarLayout();
        const appRoot = document.getElementById('app-root')!;
        const wrapper = document.querySelector('.sb-full-wrapper') as HTMLElement;
        wrapper.getBoundingClientRect = () => ({ width: 316 }) as unknown as DOMRect;
        const collapseRequest = (collapsed: boolean) =>
            document.dispatchEvent(new CustomEvent('sidebar-collapse-request', { detail: { collapsed } }));

        collapseRequest(true);
        // 聚焦布局激活时会再派发一次 collapsed:true（persist:false）。重复请求不能打断
        // 正在进行的收起动画，否则窄条会在 316px 容器里立刻冒出来、闪一下
        collapseRequest(true);

        expect(appRoot.classList.contains('sidebar-collapsed')).toBe(false);
        expect(wrapper.style.width).toBe('316px');

        jest.advanceTimersByTime(240);
        expect(appRoot.classList.contains('sidebar-collapsed')).toBe(true);
        expect(wrapper.style.width || '').toBe('');
        controller?.destroy();
    });

    test('reports the collapsed state while the transition is still running', async () => {
        jest.useFakeTimers();
        const { initializeSidebarLayout, isSidebarCollapsed } = await import('../../../renderer/sidebarLayout.js');
        const splitter = document.querySelector('splitter-widget') as HTMLElement & { setCollapsed: jest.Mock };
        splitter.setCollapsed = jest.fn();
        const controller = initializeSidebarLayout();
        const appRoot = document.getElementById('app-root')!;
        const collapseRequest = (collapsed: boolean) =>
            document.dispatchEvent(new CustomEvent('sidebar-collapse-request', { detail: { collapsed } }));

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

    test('keeps the full sidebar visible when the state flips mid-transition', async () => {
        jest.useFakeTimers();
        const { initializeSidebarLayout } = await import('../../../renderer/sidebarLayout.js');
        const splitter = document.querySelector('splitter-widget') as HTMLElement & { setCollapsed: jest.Mock };
        splitter.setCollapsed = jest.fn();
        const controller = initializeSidebarLayout();
        const sidebar = document.getElementById('main-sidebar')!;
        const collapseRequest = (collapsed: boolean) =>
            document.dispatchEvent(new CustomEvent('sidebar-collapse-request', { detail: { collapsed } }));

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

        const collapse = (detail: Record<string, unknown> = { collapsed: true }): void => {
            document.dispatchEvent(new CustomEvent('sidebar-collapse-request', { detail, bubbles: true }));
        };

        afterEach(() => {
            jest.useRealTimers();
            delete (window as any).matchMedia;
        });

        test('freezes the content width for the duration of the width transition', async () => {
            jest.useFakeTimers();
            const { panel, inner } = prepareRightPanel();
            const { initializeSidebarLayout } = await import('../../../renderer/sidebarLayout.js');
            const splitter = document.querySelector('splitter-widget') as HTMLElement & { setCollapsed: jest.Mock };
            splitter.setCollapsed = jest.fn();
            const controller = initializeSidebarLayout();

            collapse();

            // 精确浮点宽度：取整会与 100% 产生亚像素差异，赋值瞬间就会触发一次全量重排
            expect(inner.style.width).toBe(`${RIGHT_PANEL_WIDTH}px`);
            expect(panel.style.overflowX).toBe('hidden');

            jest.advanceTimersByTime(240);
            expect(inner.style.width).toBe('100%');
            expect(panel.style.overflowX).toBe('');
            controller?.destroy();
        });

        test('keeps the first frozen width when the state toggles rapidly', async () => {
            jest.useFakeTimers();
            const { inner } = prepareRightPanel();
            const { initializeSidebarLayout } = await import('../../../renderer/sidebarLayout.js');
            const splitter = document.querySelector('splitter-widget') as HTMLElement & { setCollapsed: jest.Mock };
            splitter.setCollapsed = jest.fn();
            const controller = initializeSidebarLayout();

            collapse();
            // 动画中途再点一次：不能按当前（过渡中的）可视宽度重新取基准，否则内容会跳宽
            inner.getBoundingClientRect = () => ({ width: 1200 }) as unknown as DOMRect;
            collapse({ collapsed: false });

            expect(inner.style.width).toBe(`${RIGHT_PANEL_WIDTH}px`);
            jest.advanceTimersByTime(240);
            expect(inner.style.width).toBe('100%');
            controller?.destroy();
        });

        test('skips the freeze when the user prefers reduced motion', async () => {
            jest.useFakeTimers();
            const { panel, inner } = prepareRightPanel();
            (window as any).matchMedia = () => ({ matches: true });
            const { initializeSidebarLayout } = await import('../../../renderer/sidebarLayout.js');
            const splitter = document.querySelector('splitter-widget') as HTMLElement & { setCollapsed: jest.Mock };
            splitter.setCollapsed = jest.fn();
            const controller = initializeSidebarLayout();

            collapse();

            expect(inner.style.width).toBe('100%');
            expect(panel.style.overflowX).not.toBe('hidden');
            controller?.destroy();
        });

        test('restores the content width when the controller is destroyed', async () => {
            jest.useFakeTimers();
            const { panel, inner } = prepareRightPanel();
            const { initializeSidebarLayout } = await import('../../../renderer/sidebarLayout.js');
            const splitter = document.querySelector('splitter-widget') as HTMLElement & { setCollapsed: jest.Mock };
            splitter.setCollapsed = jest.fn();
            const controller = initializeSidebarLayout();

            collapse();
            expect(inner.style.width).toBe(`${RIGHT_PANEL_WIDTH}px`);

            controller?.destroy();
            expect(inner.style.width).toBe('100%');
            expect(panel.style.overflowX).toBe('');
        });
    });
});
