import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

/**
 * 文件回收站应用入口（filetrash-entry-widget）：
 *  - 默认展开最新的一组任务，其余收起（手风琴）；
 *  - 搜索按文件名/路径片段过滤，没有命中条目的任务整组隐藏；
 *  - 宿主下发的 TRASH_FOCUS_TASK 只展开目标任务（右键任务进入时的定位语义）；
 *  - 展开后的表格列与"文件名 + 完整路径"两级信息符合设计。
 */

const TASK_A = 'task_a';
const TASK_B = 'task_b';

interface EntryFixture {
    uuid: string;
    original_path: string;
    size: number;
    deleted_at: string;
}

function group(taskId: string, taskName: string, entries: EntryFixture[]) {
    return {
        task_id: taskId,
        task_name: taskName,
        entries
    };
}

const GROUPS = [
    group(TASK_A, '整理季度报告', [
        {
            uuid: '11111111-1111-4111-8111-111111111111',
            original_path: '/work/report/q3-draft.md',
            size: 120,
            deleted_at: '2026-11-20T10:00:00.000Z'
        },
        {
            uuid: '22222222-2222-4222-8222-222222222222',
            original_path: '/work/report/archive/q2-final.md',
            size: 80,
            deleted_at: '2026-11-19T10:00:00.000Z'
        }
    ]),
    group(TASK_B, '爬虫清洗', [
        {
            uuid: '33333333-3333-4333-8333-333333333333',
            original_path: '/data/raw/spider.log',
            size: 300,
            deleted_at: '2026-11-18T10:00:00.000Z'
        }
    ])
];

/** 任务上下文（最后一条用户消息）：只有展开的分组才会被按需拉取 */
const TASK_CONTEXTS: Record<string, { task_id: string; task_name: string; last_user_message: string }> = {
    [TASK_A]: {
        task_id: TASK_A,
        task_name: '整理季度报告',
        last_user_message: '把 /work/report/archive 下的旧草稿都清掉'
    },
    [TASK_B]: { task_id: TASK_B, task_name: '爬虫清洗', last_user_message: '' }
};

/** callMainWorld 默认实现：列表返回 GROUPS，任务上下文按 taskId 查表 */
async function defaultCallMainWorld(method: string, ...args: unknown[]): Promise<unknown> {
    if (method === 'listTaskGroups') {
        return GROUPS;
    }
    if (method === 'getTaskContext') {
        return TASK_CONTEXTS[String(args[0])] ?? null;
    }
    return null;
}

/** 弹窗只用于覆盖确认与结果提示：测试里只关心调用参数，不渲染真实 DOM */
const showConfirmModal = jest.fn(async () => true);

describe('filetrash entry widget', () => {
    let callMainWorld: jest.Mock;

    async function flush(): Promise<void> {
        await new Promise((resolve) => setTimeout(resolve, 0));
        await new Promise((resolve) => setTimeout(resolve, 0));
    }

    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            Element: window.Element,
            Event: window.Event,
            CustomEvent: window.CustomEvent,
            customElements: window.customElements,
            localStorage: {
                getItem: () => null,
                setItem: () => undefined,
                removeItem: () => undefined
            },
            requestAnimationFrame: (callback: FrameRequestCallback) => {
                callback(0);
                return 0;
            },
            cancelAnimationFrame: () => undefined
        });
        // 钉住渲染语言为中文：组件文案按 navigator.language 解析，CI（Linux 宿主）为
        // en-US 会让"回收站是空的"等词条断言漂移
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            writable: true,
            value: { language: 'zh-CN', languages: ['zh-CN'] }
        });
        (window.Element.prototype as any).getRootNode = function () {
            return window.document;
        };
        (window.Element.prototype as any).closest ??= function (this: Element, selector: string) {
            return (this as any).parentElement?.closest?.(selector) ?? null;
        };
        (window.Element.prototype as any).scrollIntoView = () => undefined;

        // 与 preload 的真实契约一致：callMainWorld 直接返回数据，失败时抛异常
        // （主进程侧的 { status, data } 包装已在 preload 解包）
        callMainWorld = jest.fn(defaultCallMainWorld);
        (window as any).applicationAPI = { callMainWorld };
        (window as any).settingAPI = {
            loadSettingObject: async () => ({ locale: 'zh-CN' }),
            onSettingChanged: () => () => undefined
        };

        // 弹窗在 entry 加载前替换：覆盖确认/结果提示只需要断言参数，不渲染真实弹窗
        jest.unstable_mockModule('../../../renderer/components/confirmModal.js', () => ({ showConfirmModal }));
        await import('../../../main/applications/filetrash/renderer/entry.js');
    });
    afterAll(() => {
        delete (window as any).applicationAPI;
        delete (window as any).settingAPI;
    });

    beforeEach(() => {
        document.body.innerHTML = '';
        // 重置为默认实现：单个用例用 mockImplementation(Once) 改过返回值后不会泄漏到下一条
        callMainWorld.mockReset();
        callMainWorld.mockImplementation(defaultCallMainWorld);
        showConfirmModal.mockClear();
        showConfirmModal.mockResolvedValue(true);
    });

    async function mount(): Promise<HTMLElement> {
        const el = document.createElement('filetrash-entry-widget') as HTMLElement;
        document.body.appendChild(el);
        await flush();
        return el;
    }

    /** 挂载但不等待首屏加载完成：宿主消息可能在首屏数据回来之前就到达 */
    function mountWithoutFlush(): HTMLElement {
        const el = document.createElement('filetrash-entry-widget') as HTMLElement;
        document.body.appendChild(el);
        return el;
    }

    function postToWidget(data: Record<string, unknown>): void {
        const message = new window.Event('message');
        (message as any).data = data;
        window.dispatchEvent(message);
    }

    /** 用 input 事件驱动搜索（与真实输入同一路径） */
    async function search(host: HTMLElement, keyword: string): Promise<void> {
        const input = host.querySelector('.ft-search-input') as HTMLInputElement;
        input.value = keyword;
        input.dispatchEvent(new window.Event('input'));
        await flush();
    }

    function groupNames(host: HTMLElement): string[] {
        return Array.from(host.querySelectorAll('.ft-group-name')).map((el) => el.textContent?.trim() ?? '');
    }

    function openGroupNames(host: HTMLElement): string[] {
        return Array.from(host.querySelectorAll('.ft-group.is-open .ft-group-name')).map(
            (el) => el.textContent?.trim() ?? ''
        );
    }

    /** 当前展开分组里的文件行名称（搜索态下所有命中分组都会展开） */
    function rowNames(host: HTMLElement): string[] {
        return Array.from(host.querySelectorAll('.ft-row .ft-file-name')).map((el) => el.textContent?.trim() ?? '');
    }

    test('默认只展开最新的一组任务，表格列出文件名/路径/时间与操作列', async () => {
        const host = await mount();

        expect(groupNames(host)).toEqual(['整理季度报告', '爬虫清洗']);
        expect(openGroupNames(host)).toEqual(['整理季度报告']);

        const table = host.querySelector('.ft-group.is-open .ft-table');
        expect(table).not.toBeNull();
        const headers = Array.from(table!.querySelectorAll('th')).map((th) => th.textContent?.trim());
        expect(headers).toEqual(['文件名称', '操作时间', '操作']);

        const rows = table!.querySelectorAll('.ft-row');
        expect(rows).toHaveLength(2);
        const firstRow = rows[0];
        expect(firstRow.querySelector('.ft-file-name')?.textContent).toBe('q3-draft.md');
        expect(firstRow.querySelector('.ft-file-path')?.textContent).toBe('/work/report/q3-draft.md');
        expect(firstRow.querySelector('.ft-file-icon svg')).not.toBeNull();
        expect(
            Array.from(firstRow.querySelectorAll('button[data-action]')).map((b) => b.getAttribute('data-action'))
        ).toEqual(['open', 'restore']);

        // 头部计数覆盖全部可见分组
        expect(host.querySelector('.ft-summary')?.textContent).toBe('2 个任务 · 3 个文件');
    });

    test('展开的分组显示任务上下文（最后一条用户消息），未展开的组不拉取', async () => {
        const host = await mount();

        const contextCalls = callMainWorld.mock.calls.filter(([method]) => method === 'getTaskContext');
        expect(contextCalls).toEqual([['getTaskContext', TASK_A]]);
        expect(host.querySelector('.ft-group.is-open .ft-context-text')?.textContent).toBe(
            '把 /work/report/archive 下的旧草稿都清掉'
        );
        // 收起的组还没有上下文
        expect(host.querySelectorAll('.ft-context')).toHaveLength(1);
    });

    test('任务没有用户消息时上下文行不占位', async () => {
        const host = await mount();

        (host.querySelectorAll('.ft-group-header')[1] as HTMLElement).click();
        await flush();

        const openGroup = host.querySelector(`.ft-group[data-task="${TASK_B}"]`) as HTMLElement;
        expect(openGroup.querySelector('.ft-group-name')?.textContent).toBe('爬虫清洗');
        expect(openGroup.querySelector('.ft-context')).toBeNull();
    });

    test('重新打开应用（TRASH_REFRESH）会刷新任务上下文缓存', async () => {
        const host = await mount();
        expect(host.querySelector('.ft-context-text')?.textContent).toBe('把 /work/report/archive 下的旧草稿都清掉');

        callMainWorld.mockImplementation(async (method: string, ...args: unknown[]) => {
            if (method === 'listTaskGroups') return GROUPS;
            if (method === 'getTaskContext') {
                return { task_id: String(args[0]), task_name: '整理季度报告', last_user_message: '新的最后一条消息' };
            }
            return null;
        });
        postToWidget({ type: 'TRASH_REFRESH' });
        await flush();
        await flush();

        expect(host.querySelector('.ft-context-text')?.textContent).toBe('新的最后一条消息');
    });

    test('点击任务标题行收起/展开该组（手风琴）', async () => {
        const host = await mount();

        const secondHeader = host.querySelectorAll('.ft-group-header')[1] as HTMLElement;
        secondHeader.click();
        await flush();
        expect(openGroupNames(host)).toEqual(['整理季度报告', '爬虫清洗']);

        (host.querySelectorAll('.ft-group-header')[0] as HTMLElement).click();
        await flush();
        expect(openGroupNames(host)).toEqual(['爬虫清洗']);
    });

    describe('任务内分页', () => {
        /** 25 条删除记录：够翻三页，也能覆盖"其他页最后一条不满"的情况 */
        const MANY: EntryFixture[] = Array.from({ length: 25 }, (_, index) => ({
            uuid: `aaaaaaaa-0000-4000-8000-${String(index).padStart(12, '0')}`,
            original_path: `/data/bulk/bulk-${String(index + 1).padStart(2, '0')}.log`,
            size: 10,
            deleted_at: `2026-11-${String(25 - index).padStart(2, '0')}T00:00:00.000Z`
        }));

        async function mountMany(): Promise<HTMLElement> {
            callMainWorld.mockImplementationOnce(async () => [group(TASK_A, '批量删除', MANY)]);
            return await mount();
        }

        function pagerInfo(host: HTMLElement): string {
            return host.querySelector('.ft-pager-info')?.textContent?.trim() ?? '';
        }

        test('默认每页 10 条，并给出页码与总条数', async () => {
            const host = await mountMany();

            expect(rowNames(host)).toHaveLength(10);
            expect(rowNames(host)[0]).toBe('bulk-01.log');
            expect(pagerInfo(host)).toBe('第 1 / 3 页 · 共 25 个文件');
        });

        test('上下页按钮翻页，首末页按钮禁用', async () => {
            const host = await mountMany();
            // 每次翻页都会重绘列表，按钮元素随之重建：每步都重新查询
            const query = (action: string) =>
                host.querySelector(`button[data-action="${action}"]`) as HTMLButtonElement;

            expect(query('page-prev').disabled).toBe(true);
            expect(query('page-next').disabled).toBe(false);

            query('page-next').click();
            await flush();
            expect(pagerInfo(host)).toBe('第 2 / 3 页 · 共 25 个文件');
            expect(rowNames(host)[0]).toBe('bulk-11.log');

            query('page-next').click();
            await flush();
            expect(pagerInfo(host)).toBe('第 3 / 3 页 · 共 25 个文件');
            // 最后一页只剩 5 条
            expect(rowNames(host)).toHaveLength(5);
            expect(query('page-next').disabled).toBe(true);

            query('page-prev').click();
            await flush();
            expect(pagerInfo(host)).toBe('第 2 / 3 页 · 共 25 个文件');
        });

        test('可选每页条数，切换后回到第一页', async () => {
            const host = await mountMany();
            (host.querySelector('button[data-action="page-next"]') as HTMLButtonElement).click();
            await flush();
            expect(pagerInfo(host)).toBe('第 2 / 3 页 · 共 25 个文件');

            const sizeSelect = host.querySelector('select.ft-pager-size') as HTMLSelectElement;
            expect(Array.from(sizeSelect.options).map((option) => option.value)).toEqual(['10', '20', '50', '100']);
            // linkedom 的 select.value 是只读 getter：覆盖实例属性模拟用户选中 20
            Object.defineProperty(sizeSelect, 'value', { value: '20', configurable: true });
            sizeSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
            await flush();

            expect(rowNames(host)).toHaveLength(20);
            expect(pagerInfo(host)).toBe('第 1 / 2 页 · 共 25 个文件');
        });

        test('搜索后按命中结果重新分页并回到第一页', async () => {
            const host = await mountMany();
            (host.querySelector('button[data-action="page-next"]') as HTMLButtonElement).click();
            (host.querySelector('button[data-action="page-next"]') as HTMLButtonElement).click();
            await flush();
            expect(pagerInfo(host)).toBe('第 3 / 3 页 · 共 25 个文件');

            // 命中 bulk-10..bulk-19 共 10 条：一页装得下，分页条不再需要
            await search(host, 'bulk-1');
            expect(rowNames(host)).toHaveLength(10);
            expect(host.querySelector('.ft-pager')).toBeNull();

            // 清空搜索回到 25 条：页码已经回到第一页，而不是停在第三页
            await search(host, '');
            expect(pagerInfo(host)).toBe('第 1 / 3 页 · 共 25 个文件');
        });

        test('条目不超过默认页大小时不显示分页条', async () => {
            const host = await mount();
            // 默认展开的两条记录任务没有分页条
            expect(host.querySelector(`.ft-group[data-task="${TASK_A}"] .ft-pager`)).toBeNull();
            expect(host.querySelectorAll('.ft-row')).toHaveLength(2);
        });

        test('右键定位到任务时该任务回到第一页', async () => {
            const host = await mountMany();
            (host.querySelector('button[data-action="page-next"]') as HTMLButtonElement).click();
            await flush();
            expect(pagerInfo(host)).toBe('第 2 / 3 页 · 共 25 个文件');

            // 定位会重新拉一次列表：保持同一份数据
            callMainWorld.mockImplementation(async (method: string, ...args: unknown[]) => {
                if (method === 'listTaskGroups') return [group(TASK_A, '批量删除', MANY)];
                if (method === 'getTaskContext') return TASK_CONTEXTS[String(args[0])] ?? null;
                return null;
            });
            postToWidget({ type: 'TRASH_FOCUS_TASK', taskId: TASK_A });
            await flush();
            await flush();

            expect(pagerInfo(host)).toBe('第 1 / 3 页 · 共 25 个文件');
        });
    });

    describe('找回交互', () => {
        const TARGET = '/work/report/q3-draft.md';

        function mockRestore(handler: (overwrite: boolean) => unknown): void {
            callMainWorld.mockImplementation(async (method: string, ...args: unknown[]) => {
                if (method === 'listTaskGroups') return [group(TASK_A, '整理季度报告', GROUPS[0].entries)];
                if (method === 'getTaskContext') return TASK_CONTEXTS[TASK_A];
                if (method === 'restoreEntry') return handler(args[2] === true);
                return null;
            });
        }

        async function clickRestore(): Promise<void> {
            (document.querySelector('button[data-action="restore"]') as HTMLElement).click();
            await flush();
            await flush();
        }

        test('目标已存在不同内容：先确认（带现有文件修改时间），确认后带 overwrite 重试', async () => {
            mockRestore((overwrite) =>
                overwrite
                    ? { restored: true, target: TARGET }
                    : {
                          restored: false,
                          exists: true,
                          target: TARGET,
                          target_mtime: Date.parse('2026-11-19T08:00:00.000Z')
                      }
            );
            await mount();
            await clickRestore();

            // 覆盖确认 + 找回成功提示
            expect(showConfirmModal).toHaveBeenCalledTimes(2);
            const confirmOptions = showConfirmModal.mock.calls[0][0] as { confirmText?: string; message?: string };
            expect(confirmOptions.confirmText).toBe('覆盖');
            expect(confirmOptions.message).toContain(TARGET);
            expect(confirmOptions.message).toContain('2026');

            const restoreCalls = callMainWorld.mock.calls.filter(([method]) => method === 'restoreEntry');
            expect(restoreCalls.map((call) => call[3])).toEqual([false, true]);
        });

        test('目标内容一致：提示无需找回，不再重试', async () => {
            mockRestore(() => ({ restored: false, exists: true, identical: true, target: TARGET }));
            await mount();
            await clickRestore();

            expect(showConfirmModal).toHaveBeenCalledTimes(1);
            expect((showConfirmModal.mock.calls[0][0] as { title?: string }).title).toBe('文件内容一致');
            expect(callMainWorld.mock.calls.filter(([method]) => method === 'restoreEntry')).toHaveLength(1);
        });

        test('用户取消覆盖：停在确认弹窗，不发第二次请求', async () => {
            showConfirmModal.mockResolvedValueOnce(false);
            mockRestore(() => ({ restored: false, exists: true, target: TARGET }));
            await mount();
            await clickRestore();

            expect(showConfirmModal).toHaveBeenCalledTimes(1);
            expect(callMainWorld.mock.calls.filter(([method]) => method === 'restoreEntry')).toHaveLength(1);
            // 按钮恢复可点（finally 里重绘过）
            const restoreButton = document.querySelector('button[data-action="restore"]') as HTMLButtonElement;
            expect(restoreButton.disabled).toBe(false);
        });
    });

    test('搜索：命中任务只显示匹配文件，无命中的任务整组隐藏', async () => {
        const host = await mount();

        await search(host, 'report');
        expect(groupNames(host)).toEqual(['整理季度报告']);
        expect(openGroupNames(host)).toEqual(['整理季度报告']);
        expect(host.querySelectorAll('.ft-row')).toHaveLength(2);

        // 文件名本身就是路径末段，按文件名片段同样能命中另一个任务
        await search(host, 'SPIDER');
        expect(groupNames(host)).toEqual(['爬虫清洗']);
        expect(host.querySelectorAll('.ft-row')).toHaveLength(1);
        expect(host.querySelector('.ft-row .ft-file-name')?.textContent).toBe('spider.log');

        // 完全没有命中：整表清空并给出"没有匹配的文件"
        await search(host, 'nothing-here');
        expect(groupNames(host)).toEqual([]);
        expect(host.querySelector('.ft-state-title')?.textContent).toBe('没有匹配的文件');
        // 计数行不清空（否则标题会被顶上去产生跳变）
        expect(host.querySelector('.ft-summary')?.textContent).toBe('0 个任务 · 0 个文件');
    });

    test('清空搜索后回到"只展开最新一组"的默认形态', async () => {
        const host = await mount();

        await search(host, 'spider');
        expect(openGroupNames(host)).toEqual(['爬虫清洗']);

        await search(host, '');
        expect(groupNames(host)).toEqual(['整理季度报告', '爬虫清洗']);
        expect(openGroupNames(host)).toEqual(['整理季度报告']);
    });

    test('搜索支持 * 通配符：* 匹配任意长度的字符序列', async () => {
        const host = await mount();

        // 后缀通配：所有 markdown 文件
        await search(host, '*.md');
        expect(groupNames(host)).toEqual(['整理季度报告']);
        expect(rowNames(host)).toEqual(['q3-draft.md', 'q2-final.md']);

        // 中间通配：只命中 archive 目录下的那一条
        await search(host, '/report/archive/*');
        expect(groupNames(host)).toEqual(['整理季度报告']);
        expect(rowNames(host)).toEqual(['q2-final.md']);

        // 单独一个 * 等价于不过滤
        await search(host, '*');
        expect(groupNames(host)).toEqual(['整理季度报告', '爬虫清洗']);
        expect(rowNames(host)).toEqual(['q3-draft.md', 'q2-final.md', 'spider.log']);
    });

    test('通配符搜索里其余字符按字面量处理，不引入正则元字符语义', async () => {
        const host = await mount();

        // 未闭合的 `[` 在正则里非法：含通配符时也必须按字面量处理，不能抛错
        await search(host, '*.md[');
        expect(groupNames(host)).toEqual([]);
        expect(host.querySelector('.ft-state-title')?.textContent).toBe('没有匹配的文件');

        // `.` 只匹配真正的点，而不是"任意字符"
        await search(host, '*.lo*');
        expect(groupNames(host)).toEqual(['爬虫清洗']);
        expect(rowNames(host)).toEqual(['spider.log']);
    });

    test('TRASH_FOCUS_TASK：只展开目标任务并收起其他任务，并滚到该任务', async () => {
        const host = await mount();
        expect(openGroupNames(host)).toEqual(['整理季度报告']);

        const scrollIntoView = jest.fn();
        (window.Element.prototype as any).scrollIntoView = scrollIntoView;

        const message = new window.Event('message');
        (message as any).data = { type: 'TRASH_FOCUS_TASK', taskId: TASK_B };
        window.dispatchEvent(message);
        await flush();

        expect(openGroupNames(host)).toEqual(['爬虫清洗']);
        expect(scrollIntoView).toHaveBeenCalledTimes(1);
        const scrolled = scrollIntoView.mock.instances[0] as HTMLElement;
        expect(scrolled.getAttribute('data-task')).toBe(TASK_B);
    });

    test('TRASH_FOCUS_TASK 会清掉上一次的搜索条件', async () => {
        const host = await mount();
        await search(host, 'spider');

        const message = new window.Event('message');
        (message as any).data = { type: 'TRASH_FOCUS_TASK', taskId: TASK_A };
        window.dispatchEvent(message);
        await flush();

        expect((host.querySelector('.ft-search-input') as HTMLInputElement).value).toBe('');
        expect(groupNames(host)).toEqual(['整理季度报告', '爬虫清洗']);
        expect(openGroupNames(host)).toEqual(['整理季度报告']);
    });

    test('定位的任务在回收站里没有任何条目时给出可见提示', async () => {
        const host = await mount();

        postToWidget({ type: 'TRASH_FOCUS_TASK', taskId: 'task_without_trash' });
        await flush();

        const notice = host.querySelector('.ft-notice') as HTMLElement;
        expect(notice.hidden).toBe(false);
        expect(notice.textContent).toBe('该任务还没有删除过文件');
        expect(openGroupNames(host)).toEqual([]);
    });

    test('首屏加载完成前到达的定位消息不会丢（宿主在应用就绪后立即下发）', async () => {
        const host = mountWithoutFlush();
        postToWidget({ type: 'TRASH_FOCUS_TASK', taskId: TASK_B });
        await flush();

        expect(openGroupNames(host)).toEqual(['爬虫清洗']);
        // 定位消息与首屏加载合并成一次列表请求，不重复拉取
        const listCalls = callMainWorld.mock.calls.filter(([method]) => method === 'listTaskGroups');
        expect(listCalls).toHaveLength(1);
    });

    test('TRASH_REFRESH 重新拉取列表并保留当前搜索条件', async () => {
        const host = await mount();
        await search(host, 'spider');
        expect(groupNames(host)).toEqual(['爬虫清洗']);

        callMainWorld.mockClear();
        postToWidget({ type: 'TRASH_REFRESH' });
        await flush();

        expect(callMainWorld).toHaveBeenCalledWith('listTaskGroups');
        expect((host.querySelector('.ft-search-input') as HTMLInputElement).value).toBe('spider');
        expect(groupNames(host)).toEqual(['爬虫清洗']);
    });

    test('TRASH_REFRESH 用最新数据重绘（避免应用打开后一直显示陈旧列表）', async () => {
        const host = await mount();
        expect(groupNames(host)).toEqual(['整理季度报告', '爬虫清洗']);

        callMainWorld.mockImplementationOnce(async () => [group(TASK_A, '整理季度报告（更新）', GROUPS[0].entries)]);
        postToWidget({ type: 'TRASH_REFRESH' });
        await flush();

        expect(groupNames(host)).toEqual(['整理季度报告（更新）']);
    });

    test('回收站为空时展示空状态', async () => {
        callMainWorld.mockImplementationOnce(async () => []);
        const host = await mount();

        expect(host.querySelector('.ft-state-title')?.textContent).toBe('回收站是空的');
        expect(host.querySelector('.ft-summary')?.textContent).toBe('0 个任务 · 0 个文件');
    });

    test('计数行为空的状态下仍占位，避免标题上下跳', async () => {
        await mount();
        // 样式注入在 document.head（不是组件内部）
        const css = document.getElementById('filetrash-custom-css')?.textContent ?? '';
        // 加载中/失败时计数行为空：靠固定行高与最小高度保留占位
        expect(css).toMatch(/\.ft-summary\s*\{[^}]*min-height:\s*16px/);
        expect(css).toMatch(/\.ft-summary\s*\{[^}]*line-height:\s*16px/);
    });

    test('加载失败时展示失败态、技术原因与重试按钮', async () => {
        // 组件对失败会 console.error 记录原因，失败路径正是本用例要验证的行为，静默即可
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
            callMainWorld.mockImplementationOnce(async () => {
                throw new Error('application filetrash not found');
            });
            const host = await mount();

            expect(host.querySelector('.ft-state-title')?.textContent).toBe('加载回收站失败');
            expect(host.querySelector('.ft-state-hint')?.textContent).toBe('application filetrash not found');
            expect(host.querySelector('.ft-retry-btn')).not.toBeNull();

            // 重试按钮走同一个加载路径，成功后恢复列表
            (host.querySelector('.ft-retry-btn') as HTMLElement).click();
            await flush();
            expect(groupNames(host)).toEqual(['整理季度报告', '爬虫清洗']);
        } finally {
            errorSpy.mockRestore();
        }
    });
});
