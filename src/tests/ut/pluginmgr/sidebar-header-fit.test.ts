import { beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

type ClipState = { themeHidden: boolean; collapseHidden: boolean; actionsHidden: boolean };

describe('sidebar header width fallback', () => {
    let resizeCallbacks: Array<() => void>;

    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        resizeCallbacks = [];
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            CustomEvent: window.CustomEvent,
            Event: window.Event,
            customElements: window.customElements,
            MutationObserver: class {
                observe() {}
                disconnect() {}
            },
            ResizeObserver: class {
                constructor(callback: () => void) {
                    resizeCallbacks.push(callback);
                }
                observe() {}
                unobserve() {}
                disconnect() {}
            },
            localStorage: {
                getItem: () => null,
                setItem: () => undefined,
                removeItem: () => undefined
            }
        });
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            writable: true,
            value: { language: 'zh-CN', languages: ['zh-CN'] }
        });
        window.applicationRegistryAPI = {
            getApplicationList: async () => [],
            call: async () => undefined,
            callMainWorld: async () => undefined,
            subscribeEvent: async () => () => undefined
        };
        window.taskManagerAPI = {
            getTaskList: async () => [],
            subscribeTaskListUpdate: async () => () => undefined
        };
        await import('../../../renderer/components/sidebar.js');
    });

    beforeEach(() => {
        document.body.innerHTML = '';
        resizeCallbacks = [];
    });

    function createMeasuredSidebar(options: { width: number; scrollWidth: (state: ClipState) => number }) {
        const sidebar = document.createElement('main-sidebar');
        document.body.appendChild(sidebar);
        const header = sidebar.querySelector('.sb-header');
        const banner = sidebar.querySelector('#sidebar-banner');
        const subtitle = sidebar.querySelector('[data-sidebar-subtitle]');
        const themeBtn = sidebar.querySelector('#theme-toggle-btn');
        const collapseBtn = sidebar.querySelector('#collapse-sidebar-btn');
        const actions = sidebar.querySelector('.sb-header-actions');

        let width = options.width;
        const readState = (): ClipState => ({
            themeHidden: themeBtn.hidden,
            collapseHidden: collapseBtn.hidden,
            actionsHidden: actions.hidden
        });
        Object.defineProperty(header, 'clientWidth', { configurable: true, get: () => width });
        for (const el of [banner, subtitle]) {
            Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => 100 });
            Object.defineProperty(el, 'scrollWidth', {
                configurable: true,
                get: () => options.scrollWidth(readState())
            });
        }
        return {
            sidebar,
            header,
            banner,
            subtitle,
            themeBtn,
            collapseBtn,
            actions,
            setWidth(next: number) {
                width = next;
            },
            resize() {
                const callback = resizeCallbacks[resizeCallbacks.length - 1];
                expect(callback).toBeDefined();
                callback?.();
            }
        };
    }

    test('宽度足够时保留全部按钮', () => {
        const el = createMeasuredSidebar({ width: 260, scrollWidth: () => 100 });
        el.sidebar._updateHeaderFit();

        expect(el.themeBtn.hidden).toBe(false);
        expect(el.collapseBtn.hidden).toBe(false);
        expect(el.actions.hidden).toBe(false);
    });

    test('空间不足先隐藏主题切换按钮，折叠按钮保留', () => {
        const el = createMeasuredSidebar({
            width: 200,
            scrollWidth: ({ themeHidden }) => (themeHidden ? 100 : 140)
        });
        el.sidebar._updateHeaderFit();

        expect(el.themeBtn.hidden).toBe(true);
        expect(el.collapseBtn.hidden).toBe(false);
        expect(el.actions.hidden).toBe(false);
    });

    test('隐藏主题切换仍放不下时再隐藏折叠按钮，并收起整块操作区', () => {
        const el = createMeasuredSidebar({
            width: 180,
            scrollWidth: ({ themeHidden, collapseHidden }) => (themeHidden && collapseHidden ? 100 : 140)
        });
        el.sidebar._updateHeaderFit();

        expect(el.themeBtn.hidden).toBe(true);
        expect(el.collapseBtn.hidden).toBe(true);
        expect(el.actions.hidden).toBe(true);
    });

    test('折叠按钮也隐藏后仍放不下时保留截断状态，但按钮不恢复显示', () => {
        const el = createMeasuredSidebar({ width: 120, scrollWidth: () => 140 });
        el.sidebar._updateHeaderFit();

        expect(el.themeBtn.hidden).toBe(true);
        expect(el.collapseBtn.hidden).toBe(true);
        expect(el.actions.hidden).toBe(true);
        // 文案在容器内被省略号截断（scrollWidth 大于 clientWidth）
        expect(el.banner.scrollWidth).toBeGreaterThan(el.banner.clientWidth);
    });

    test('宽度恢复后按钮重新按完整顺序显示（单调决策，不受上次隐藏影响）', () => {
        const el = createMeasuredSidebar({ width: 120, scrollWidth: () => 140 });
        el.sidebar._updateHeaderFit();
        expect(el.actions.hidden).toBe(true);

        el.setWidth(260);
        Object.defineProperty(el.banner, 'scrollWidth', { configurable: true, get: () => 100 });
        Object.defineProperty(el.subtitle, 'scrollWidth', { configurable: true, get: () => 100 });
        el.resize();

        expect(el.themeBtn.hidden).toBe(false);
        expect(el.collapseBtn.hidden).toBe(false);
        expect(el.actions.hidden).toBe(false);
    });

    test('折叠态量不到宽度时不做显隐决策', () => {
        const el = createMeasuredSidebar({ width: 0, scrollWidth: () => 140 });
        el.themeBtn.hidden = false;
        el.collapseBtn.hidden = false;
        el.sidebar._updateHeaderFit();

        expect(el.themeBtn.hidden).toBe(false);
        expect(el.collapseBtn.hidden).toBe(false);
        expect(el.actions.hidden).toBe(false);
    });
});
