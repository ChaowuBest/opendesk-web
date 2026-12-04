import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { enUs } from '../../../locale/en-us.js';
import { zhCn } from '../../../locale/zh-cn.js';
import type { FSEntry } from '../../../renderer/components/fileSelector.js';

// 锁定 en-US locale，使测试不依赖运行环境的 navigator.language
jest.unstable_mockModule('../../../renderer/locale.js', () => {
    const translate = (key: string, params?: Record<string, string | number>): string => {
        let text: string = enUs[key] ?? key;
        if (params) {
            for (const [k, v] of Object.entries(params)) {
                text = text.replace(new RegExp(`\\$\\{${k}\\}`, 'g'), String(v));
            }
        }
        return text;
    };
    return {
        createRendererTranslator: () => translate,
        resolveRendererLocale: () => 'en-US'
    };
});

type FileSelectorModule = typeof import('../../../renderer/components/fileSelector.js');

// 模拟目录树：键为目录路径，值为其下的子目录名
const TREE: Record<string, string[]> = {
    '/a': ['b', 'e'],
    '/a/b': ['c', 'd', 'empty'],
    '/a/e': ['f'],
    '/a/b/c': ['x'],
    '/a/b/d': ['y'],
    '/a/b/empty': [],
    '/a/b/c/x': ['deep'],
    '/a/b/c/x/deep': []
};

function listDirectory(dirPath: string): Promise<FSEntry[]> {
    const names = TREE[dirPath] ?? [];
    return Promise.resolve(
        names.map((name) => ({
            name,
            path: `${dirPath}/${name}`,
            isDirectory: true
        }))
    );
}

// 不依赖具体语言：noSubdir 文案在 en / zh 两种语言下都应命中
const NO_SUBDIR_TEXTS = [enUs['renderer.fileSelector.noSubdir'], zhCn['renderer.fileSelector.noSubdir']];

describe('FileSelector column animation', () => {
    let FileSelector: FileSelectorModule['FileSelector'];

    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><head></head><body></body></html>');
        // linkedom 不实现这些 API，FileSelector 的渲染/滚动逻辑依赖它们
        (window.HTMLElement.prototype as any).getBoundingClientRect = () => ({
            top: 0,
            bottom: 0,
            left: 0,
            right: 0,
            width: 0,
            height: 0
        });
        (globalThis as any).requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0);
        (globalThis as any).cancelAnimationFrame = (id: unknown) => clearTimeout(id as any);
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            customElements: window.customElements
        });

        ({ FileSelector } = await import('../../../renderer/components/fileSelector.js'));
    });

    beforeEach(() => {
        document.body.innerHTML = '';
    });

    // 横向滚动条相关用例按平台门控，用例间不共享 platform 状态
    afterEach(() => {
        delete (window as any).systemInfo;
    });

    function createSelector(): FileSelectorModule['FileSelector'] {
        return new FileSelector({
            listDirectory: (dirPath) => listDirectory(dirPath),
            directoryOnly: true
        });
    }

    test('/a/b/c 切到同层 /a/b/d 时深度不变，不播放列动画（无抖动）', async () => {
        const selector = createSelector();
        document.body.appendChild(selector.element);
        await selector.navigateToPath('/a/b/c', '/a');

        // 点击同级目录 /a/b/d（位于第 1 列的条目）
        await (selector as any)._onItemClick(1, '/a/b/d');

        const cols = selector.element.querySelectorAll('.od-fscol');
        // 深度未变：列数仍为 3
        expect(cols.length).toBe(3);

        // 第 1 列当前选中项应为 /a/b/d
        const col1Selected = cols[1].querySelector('.od-fsitem.selected') as HTMLElement;
        expect(col1Selected?.dataset.path).toBe('/a/b/d');

        // 最后一列应为 /a/b/d 的子项，而非 /a/b/c 的
        const lastCol = cols[cols.length - 1];
        expect(lastCol.querySelector('.od-fsitem[data-path="/a/b/d/y"]')).not.toBeNull();
        expect(lastCol.querySelector('.od-fsitem[data-path="/a/b/c/x"]')).toBeNull();

        // 关键回归点：深度未变时不得播放入场动画，避免“收起再展开”的抖动
        expect(lastCol.classList.contains('od-fscol-enter')).toBe(false);
        // 同样不应残留退场动画类
        expect(selector.element.querySelector('.od-fscol-exit')).toBeNull();
    });

    test('真实深度增加（drill-down）时仍播放入场动画', async () => {
        const selector = createSelector();
        document.body.appendChild(selector.element);
        await selector.navigateToPath('/a/b', '/a');

        // 从 /a/b 进入 /a/b/c：列数 2 -> 3，应播放入场动画
        await (selector as any)._onItemClick(1, '/a/b/c');

        const cols = selector.element.querySelectorAll('.od-fscol');
        expect(cols.length).toBe(3);
        // 新增的最后一列应带有入场动画类
        expect(cols[cols.length - 1].classList.contains('od-fscol-enter')).toBe(true);
    });

    test('选中无子目录的同级目录时仍展示右侧列并显示“(无子目录)”', async () => {
        const selector = createSelector();
        document.body.appendChild(selector.element);
        await selector.navigateToPath('/a/b/c', '/a');

        // 点击同级空目录 /a/b/empty（位于第 1 列）
        await (selector as any)._onItemClick(1, '/a/b/empty');

        const cols = selector.element.querySelectorAll('.od-fscol');
        // 深度未变：列数仍为 3，右侧列必须存在
        expect(cols.length).toBe(3);

        const lastCol = cols[cols.length - 1];
        const emptyEl = lastCol.querySelector('.od-fscol-empty') as HTMLElement;
        expect(emptyEl).not.toBeNull();
        expect(NO_SUBDIR_TEXTS).toContain(emptyEl.textContent);

        // 无子目录列不得播放入场动画（深度未变，避免抖动）
        expect(lastCol.classList.contains('od-fscol-enter')).toBe(false);
    });

    test('drill-down 进入无子目录的目录时，新列展示“(无子目录)”', async () => {
        const selector = createSelector();
        document.body.appendChild(selector.element);
        await selector.navigateToPath('/a/b/c/x', '/a');

        // 进入 /a/b/c/x/deep（第 3 列），其下无任何子目录
        await (selector as any)._onItemClick(3, '/a/b/c/x/deep');

        const cols = selector.element.querySelectorAll('.od-fscol');
        expect(cols.length).toBe(5);
        const lastCol = cols[cols.length - 1];
        const emptyEl = lastCol.querySelector('.od-fscol-empty') as HTMLElement;
        expect(emptyEl).not.toBeNull();
        expect(NO_SUBDIR_TEXTS).toContain(emptyEl.textContent);
        // 真实深度增加：新列带入场动画
        expect(lastCol.classList.contains('od-fscol-enter')).toBe(true);
    });

    test('navigateToPath 导航到无子目录的目录时，末尾展示“(无子目录)”列', async () => {
        const selector = createSelector();
        document.body.appendChild(selector.element);
        await selector.navigateToPath('/a/b/empty', '/a');

        const cols = selector.element.querySelectorAll('.od-fscol');
        expect(cols.length).toBe(3);
        const lastCol = cols[cols.length - 1];
        const emptyEl = lastCol.querySelector('.od-fscol-empty') as HTMLElement;
        expect(emptyEl).not.toBeNull();
        expect(NO_SUBDIR_TEXTS).toContain(emptyEl.textContent);
    });

    describe('横向滚动条', () => {
        /** 与 .od-fsel::-webkit-scrollbar 的 height 一致：classic 滚动条占布局，落在内容区之下 */
        const SCROLLBAR_H = 6;
        const BORDER = 1;
        const CONTENT_H = 300;

        /**
         * 构造一个「有横向溢出」的 selector 并暴露可控的滚动几何量。
         *
         * 几何关系按真实 Windows 布局复原：设置 ::-webkit-scrollbar 后滚动条变为
         * classic 并占布局，clientHeight(=CONTENT_H) 不含它，因此
         * rect.bottom = top + clientTop + clientHeight + SCROLLBAR_H + border。
         */
        function createScrollableSelector(
            opts: { scrollWidth?: number; clientWidth?: number; isWindows?: boolean } = {}
        ) {
            const selector = createSelector();
            const el = selector.element;
            const scrollWidth = opts.scrollWidth ?? 1000;
            const clientWidth = opts.clientWidth ?? 400;
            const top = 0;
            const clientTop = BORDER;
            const contentBottom = top + clientTop + CONTENT_H;
            const bottom = contentBottom + SCROLLBAR_H + BORDER;
            let scrollLeft = 0;
            (window as any).systemInfo = { isWindows: opts.isWindows ?? true };
            Object.defineProperty(el, 'scrollWidth', { configurable: true, get: () => scrollWidth });
            Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => clientWidth });
            Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => CONTENT_H });
            Object.defineProperty(el, 'clientTop', { configurable: true, get: () => clientTop });
            Object.defineProperty(el, 'scrollLeft', {
                configurable: true,
                get: () => scrollLeft,
                set: (v: number) => {
                    scrollLeft = Math.max(0, Math.min(scrollWidth - clientWidth, v));
                }
            });
            (el as any).getBoundingClientRect = () => ({
                top,
                bottom,
                left: 0,
                right: clientWidth,
                width: clientWidth,
                height: bottom - top
            });
            document.body.appendChild(el);
            return { selector, el, contentBottom, scrollbarY: contentBottom + 3 };
        }

        /** 构造并派发一个 wheel 事件；clientY 用于命中判定，deltaY/deltaX 为滚动量 */
        function dispatchWheel(target: EventTarget, init: { clientY: number; deltaX?: number; deltaY?: number }) {
            const ev = new window.Event('wheel', { bubbles: true, cancelable: true }) as any;
            Object.defineProperty(ev, 'clientY', { value: init.clientY });
            Object.defineProperty(ev, 'deltaX', { value: init.deltaX ?? 0 });
            Object.defineProperty(ev, 'deltaY', { value: init.deltaY ?? 0 });
            Object.defineProperty(ev, 'deltaMode', { value: 0 });
            target.dispatchEvent(ev);
            return ev as { defaultPrevented: boolean };
        }

        test('不挂 scroll-behavior: smooth（拖拽滚动条会因平滑动画而抖动/粘滞）', () => {
            createSelector();
            const css = (document.querySelector('#od-fsel-style')?.textContent ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
            expect(css).not.toMatch(/\.od-fsel\s*\{[^}]*scroll-behavior:\s*smooth/);
        });

        test('滚轮落在底部滚动条条带上时转为横向滚动', () => {
            const { el, scrollbarY } = createScrollableSelector();
            // scrollbarY = 0 + 1(clientTop) + 300(clientHeight) + 3 = 304，落在滚动条 6px 条带内
            const ev = dispatchWheel(el, { clientY: scrollbarY, deltaY: 120 });
            expect(el.scrollLeft).toBe(120);
            expect(ev.defaultPrevented).toBe(true);
        });

        test('滚轮落在内容区时保持原生纵向行为，不拦截', () => {
            const { el } = createScrollableSelector();
            const child = document.createElement('div');
            el.appendChild(child);
            const ev = dispatchWheel(child, { clientY: 150, deltaY: 120 });
            expect(el.scrollLeft).toBe(0);
            expect(ev.defaultPrevented).toBe(false);
        });

        test('滚轮落在列内条目（含底部滚动条同高度的区域）时不抢走该列的纵向滚动', () => {
            const { el, contentBottom, scrollbarY } = createScrollableSelector();
            const col = document.createElement('div');
            col.className = 'od-fscol';
            const item = document.createElement('button');
            item.className = 'od-fsitem';
            col.appendChild(item);
            el.appendChild(col);

            // 列铺满内容区：鼠标停在滚动条条带内，事件目标仍是列内条目
            const ev = dispatchWheel(item, { clientY: scrollbarY, deltaY: 120 });
            expect(el.scrollLeft).toBe(0);
            expect(ev.defaultPrevented).toBe(false);

            // 内容区最底部（紧邻滚动条之上）的列空白区同样放行
            const ev2 = dispatchWheel(col, { clientY: contentBottom - 1, deltaY: 120 });
            expect(el.scrollLeft).toBe(0);
            expect(ev2.defaultPrevented).toBe(false);
        });

        test('容器内空白处（未命中滚动条条带）不拦截', () => {
            const { el } = createScrollableSelector();
            const ev = dispatchWheel(el, { clientY: 150, deltaY: 120 });
            expect(el.scrollLeft).toBe(0);
            expect(ev.defaultPrevented).toBe(false);
        });

        test('非 Windows 平台不启用滚轮横向滚动', () => {
            const { el, scrollbarY } = createScrollableSelector({ isWindows: false });
            const originalPlatform = navigator.platform;
            Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'MacIntel' });
            try {
                const ev = dispatchWheel(el, { clientY: scrollbarY, deltaY: 120 });
                expect(el.scrollLeft).toBe(0);
                expect(ev.defaultPrevented).toBe(false);
            } finally {
                Object.defineProperty(navigator, 'platform', { configurable: true, get: () => originalPlatform });
            }
        });

        test('应用 iframe 中 window.systemInfo 缺失时，按 navigator.platform 兜底仍启用', () => {
            // 应用渲染页运行在 application.html 的 iframe 中，preload 不注入 systemInfo
            const { el, scrollbarY } = createScrollableSelector({ isWindows: false });
            delete (window as any).systemInfo;
            const originalPlatform = navigator.platform;
            Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'Win32' });
            try {
                const ev = dispatchWheel(el, { clientY: scrollbarY, deltaY: 120 });
                expect(el.scrollLeft).toBe(120);
                expect(ev.defaultPrevented).toBe(true);
            } finally {
                Object.defineProperty(navigator, 'platform', { configurable: true, get: () => originalPlatform });
            }
        });

        test('systemInfo 缺失且非 Windows 时不启用', () => {
            const { el, scrollbarY } = createScrollableSelector({ isWindows: false });
            delete (window as any).systemInfo;
            const originalPlatform = navigator.platform;
            Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'Linux x86_64' });
            try {
                const ev = dispatchWheel(el, { clientY: scrollbarY, deltaY: 120 });
                expect(el.scrollLeft).toBe(0);
                expect(ev.defaultPrevented).toBe(false);
            } finally {
                Object.defineProperty(navigator, 'platform', { configurable: true, get: () => originalPlatform });
            }
        });

        test('滚动条区域内的触控板横向手势不拦截', () => {
            const { el, scrollbarY } = createScrollableSelector();
            const ev = dispatchWheel(el, { clientY: scrollbarY, deltaX: 100, deltaY: 10 });
            expect(el.scrollLeft).toBe(0);
            expect(ev.defaultPrevented).toBe(false);
        });

        test('无横向溢出时不拦截滚轮', () => {
            const { el, scrollbarY } = createScrollableSelector({ scrollWidth: 400, clientWidth: 400 });
            const ev = dispatchWheel(el, { clientY: scrollbarY, deltaY: 120 });
            expect(el.scrollLeft).toBe(0);
            expect(ev.defaultPrevented).toBe(false);
        });

        test('连续滚动受最大滚动距离约束，不会越过内容边界', () => {
            const { el, scrollbarY } = createScrollableSelector();
            for (let i = 0; i < 10; i++) dispatchWheel(el, { clientY: scrollbarY, deltaY: 100 });
            expect(el.scrollLeft).toBe(600); // scrollWidth - clientWidth
        });

        test('destroy 后不再拦截滚轮', () => {
            const { selector, el, scrollbarY } = createScrollableSelector();
            selector.destroy();
            const ev = dispatchWheel(el, { clientY: scrollbarY, deltaY: 120 });
            expect(el.scrollLeft).toBe(0);
            expect(ev.defaultPrevented).toBe(false);
        });
    });

    describe('new folder scroll reveal（新建文件夹后自动滚动到可见区域）', () => {
        const ITEM_H = 30;
        const COL_H = 200;

        beforeAll(() => {
            const origRect = (window.HTMLElement.prototype as any).getBoundingClientRect;
            const origScrollTopDesc = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, 'scrollTop');
            (globalThis as any).__origFsRect = origRect;
            (globalThis as any).__origFsScrollTop = origScrollTopDesc;
            // linkedom 不实现滚动语义，这里模拟：条目按索引排布，列可视高度 COL_H，
            // 条目视口坐标 = 文档坐标 - 列 scrollTop
            Object.defineProperty(window.HTMLElement.prototype, 'scrollTop', {
                configurable: true,
                get(this: HTMLElement) {
                    return (this as any).__scrollTop || 0;
                },
                set(this: HTMLElement, v: number) {
                    (this as any).__scrollTop = v;
                }
            });
            (window.HTMLElement.prototype as any).getBoundingClientRect = function (this: HTMLElement) {
                if (this.classList.contains('od-fscol')) {
                    return { top: 0, bottom: COL_H, left: 0, right: 200, width: 200, height: COL_H };
                }
                if (this.classList.contains('od-fsitem')) {
                    const col = this.parentElement as HTMLElement;
                    const items = Array.from(col.children).filter((c) =>
                        (c as HTMLElement).classList.contains('od-fsitem')
                    );
                    const idx = items.indexOf(this);
                    const top = idx * ITEM_H - ((col as any).scrollTop || 0);
                    return { top, bottom: top + ITEM_H, left: 0, right: 200, width: 200, height: ITEM_H };
                }
                return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
            };
            (window.HTMLElement.prototype as any).scrollIntoView = () => {};
        });

        afterAll(() => {
            (window.HTMLElement.prototype as any).getBoundingClientRect = (globalThis as any).__origFsRect;
            const origScrollTopDesc = (globalThis as any).__origFsScrollTop;
            if (origScrollTopDesc) {
                Object.defineProperty(window.HTMLElement.prototype, 'scrollTop', origScrollTopDesc);
            } else {
                delete (window.HTMLElement.prototype as any).scrollTop;
            }
        });

        function createTreeSelector(createDirectory: (parent: string, name: string) => Promise<string>) {
            const tree: Record<string, string[]> = {
                '/root': Array.from({ length: 20 }, (_, i) => `dir${String(i + 1).padStart(2, '0')}`),
                '/root/x': Array.from({ length: 10 }, (_, i) => `sub${String(i + 1).padStart(2, '0')}`)
            };
            const selector = new FileSelector({
                listDirectory: (dirPath) =>
                    Promise.resolve(
                        (tree[dirPath] ?? []).map((name) => ({
                            name,
                            path: `${dirPath}/${name}`,
                            isDirectory: true
                        }))
                    ),
                createDirectory,
                directoryOnly: true
            });
            document.body.appendChild(selector.element);
            return selector;
        }

        /** 触发新建文件夹输入框的提交（blur）并等待 commit + _render 完成 */
        async function commitNewFolder(
            selector: FileSelectorModule['FileSelector'],
            input: HTMLInputElement
        ): Promise<void> {
            input.dispatchEvent(new window.Event('blur'));
            await new Promise((r) => setTimeout(r, 0));
            await new Promise((r) => setTimeout(r, 0));
        }

        test('同级新建的目录排序在末尾（视野外）时，自动向下滚动到可见', async () => {
            const createDirectory = jest.fn(async (_parent: string, name: string) => `/root/${name}`);
            const selector = createTreeSelector(createDirectory);
            await (selector as any).setRoot('/root');

            const colEl = selector.element.querySelector('.od-fscol') as HTMLElement;
            colEl.scrollTop = 0;

            await (selector as any)._startNewFolder(0, '/root');
            await new Promise((r) => setTimeout(r, 0));

            const input = colEl.querySelector('.od-fsitem-edit') as HTMLInputElement;
            expect(input).not.toBeNull();
            input.value = 'zz';
            await commitNewFolder(selector, input);

            // 新目录已加入（_render 会重建 DOM，需重新查询列）
            const newColEl = selector.element.querySelector('.od-fscol') as HTMLElement;
            expect(newColEl.querySelector('.od-fsitem[data-path="/root/zz"]')).not.toBeNull();
            // zz 排序在 20 个 dir* 之后（index 20），bottom=630 > 列底 200 → 向下滚动 430
            expect(newColEl.scrollTop).toBe(430);
        });

        test('新建的目录排序在最前而当前滚动位置在下方时，自动向上滚动到可见', async () => {
            const createDirectory = jest.fn(async (_parent: string, name: string) => `/root/${name}`);
            const selector = createTreeSelector(createDirectory);
            await (selector as any).setRoot('/root');

            const colEl = selector.element.querySelector('.od-fscol') as HTMLElement;
            colEl.scrollTop = 600;

            await (selector as any)._startNewFolder(0, '/root');
            await new Promise((r) => setTimeout(r, 0));

            const input = colEl.querySelector('.od-fsitem-edit') as HTMLInputElement;
            input.value = 'a0';
            await commitNewFolder(selector, input);

            const newColEl = selector.element.querySelector('.od-fscol') as HTMLElement;
            // a0 排序在最前（index 0），top=-600 < 列顶 0 → 向上滚动 600
            expect(newColEl.scrollTop).toBe(0);
        });

        test('新建的目录排序后已在视野内时不额外滚动', async () => {
            const createDirectory = jest.fn(async (_parent: string, name: string) => `/root/${name}`);
            const selector = createTreeSelector(createDirectory);
            await (selector as any).setRoot('/root');

            const colEl = selector.element.querySelector('.od-fscol') as HTMLElement;
            colEl.scrollTop = 300;

            await (selector as any)._startNewFolder(0, '/root');
            await new Promise((r) => setTimeout(r, 0));

            const input = colEl.querySelector('.od-fsitem-edit') as HTMLInputElement;
            input.value = 'dir15b'; // 排序后位于 dir15 与 dir16 之间（index 15）
            await commitNewFolder(selector, input);

            const newColEl = selector.element.querySelector('.od-fscol') as HTMLElement;
            // index 15：top=150、bottom=180，均在 [0,200] 视野内，不滚动
            expect(newColEl.scrollTop).toBe(300);
        });

        test('在子目录内新建（newFolderInside 路径）同样滚动到可见', async () => {
            const createDirectory = jest.fn(async (parent: string, name: string) => `${parent}/${name}`);
            const selector = createTreeSelector(createDirectory);
            await (selector as any).setRoot('/root');

            // 右键 /root/x → 新建文件夹（在 x 内），展开后在第 1 列输入
            await (selector as any)._startNewFolder(0, '/root/x');
            await new Promise((r) => setTimeout(r, 0));

            const colEls = selector.element.querySelectorAll('.od-fscol');
            expect(colEls.length).toBe(2);
            const col1 = colEls[1] as HTMLElement;
            col1.scrollTop = 0;

            const input = col1.querySelector('.od-fsitem-edit') as HTMLInputElement;
            expect(input).not.toBeNull();
            input.value = 'zz';
            await commitNewFolder(selector, input);

            const newCol1 = selector.element.querySelectorAll('.od-fscol')[1] as HTMLElement;
            expect(newCol1.querySelector('.od-fsitem[data-path="/root/x/zz"]')).not.toBeNull();
            // zz 在 10 个 sub* 之后（index 10），bottom=330 > 200 → 向下滚动 130
            expect(newCol1.scrollTop).toBe(130);
        });
    });
});
