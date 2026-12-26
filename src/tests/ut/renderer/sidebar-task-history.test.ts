import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { notifyRendererSettingChanged } from '../../../renderer/locale.js';

const FIXED_NOW = new Date(2026, 6, 29, 12, 0, 0);

function ts(offsetMinutes: number): string {
    return new Date(FIXED_NOW.getTime() - offsetMinutes * 60_000).toISOString();
}

/**
 * document.createElement 的原始实现，beforeAll 里首次捕获。
 *
 * 不能在模块顶层取：套件 setup 阶段还没有 document（DOM 由 beforeAll 里的 linkedom 建立）。
 * beforeEach 用它兜底复位，避免某个用例漏恢复后污染后续用例。
 */
let nativeCreateElement: typeof document.createElement | undefined;

/**
 * 让时间列测量探针返回固定宽度，模拟真实布局。
 *
 * 直接替换被测元素上的 getBoundingClientRect：实现里探针是用 `className = 'sb-task-time'`
 * 标记的（赋值语法，不经过 classList.add），所以不能靠 hook classList 来识别探针。
 *
 * 不叠加在既有 spy 上：`jest.spyOn` 嵌套时内层会捕获已被外层包装过的 createElement，
 * 两个 stub 交替使用就会互相穿透、计数串味（表现为「换了 locale 却没重新测量」）。
 * 这里直接替换属性并保存原值，恢复时原样写回。返回恢复函数。
 */
function stubTimeProbe(width: () => number): () => void {
    const original = nativeCreateElement ?? document.createElement;
    const stub = ((tagName: string) => {
        const element = original.call(document, tagName);
        element.getBoundingClientRect = () => ({ width: width() }) as DOMRect;
        return element;
    }) as typeof document.createElement;
    (document as unknown as { createElement: typeof document.createElement }).createElement = stub;
    return () => {
        (document as unknown as { createElement: typeof document.createElement }).createElement = original;
    };
}

describe('sidebar task history', () => {
    let sidebar: any;
    let notifyFontPresetChanged: MutationCallback | undefined;
    const storage = new Map<string, string>();
    /**
     * 主进程置顶状态的替身。
     *
     * 置顶已从渲染进程 localStorage 迁到主进程 task_view.json，侧栏启动时通过
     * taskManagerAPI.getTaskView / migrateLegacyFavorites 拉取。这里用一个内存版
     * 复刻 TaskView 的语义（含子任务归一化、一次性迁移闸门），使断言落在"用户实际
     * 观测到的持久化状态"上，而不是某个存储实现细节。
     */
    const mainProcessView = {
        favorited_tasks: [] as string[],
        legacy_favorites_migrated: false,
        /**
         * 工作空间视图里被收起的分组替身。
         *
         * undefined 复刻 TaskView 的"字段缺失＝还没有记录"，空数组是用户明确展开全部分组的记录，
         * 侧栏靠这个区别决定是否套用"只展开第一个"的默认策略。
         */
        collapsed_workspace_groups: undefined as string[] | undefined,
        /** 时间视图"置顶"分组的收起态替身；今天/更早不落盘，所以这里只有这一个布尔 */
        collapsed_pinned: false,
        /** "已归档"分组的收起态替身；缺省（undefined）复刻"还没写过"，侧栏按收起处理 */
        collapsed_archived: undefined as boolean | undefined,
        /** 归档任务 id 替身，与置顶同源 */
        archived_tasks: [] as string[],
        /** 用户上次选的分组口径；undefined 复刻"还没有记录"，侧栏按时间视图启动 */
        default_view: undefined as 'time' | 'workspace' | undefined,
        /**
         * 主进程侧的任务树（id -> parent_id）。主进程启动时任务表已完整，
         * 迁移不依赖渲染进程是否已收到任务列表，所以这里与 sidebar.taskList 分开维护。
         */
        parentById: new Map<string, string | undefined>(),
        reset(initial: string[] = []) {
            this.favorited_tasks = [...initial];
            this.legacy_favorites_migrated = false;
            this.collapsed_workspace_groups = undefined;
            this.collapsed_pinned = false;
            this.collapsed_archived = undefined;
            this.archived_tasks = [];
            this.default_view = undefined;
            this.parentById = new Map();
        }
    };

    function resolveRoot(taskId: string): string {
        let current = taskId;
        while (mainProcessView.parentById.get(current)) {
            const parentId = mainProcessView.parentById.get(current)!;
            if (!mainProcessView.parentById.has(parentId)) break;
            current = parentId;
        }
        return current;
    }

    beforeAll(async () => {
        jest.useFakeTimers({ now: FIXED_NOW, doNotFake: ['nextTick', 'queueMicrotask'] });
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            Element: window.Element,
            CustomEvent: window.CustomEvent,
            Event: window.Event,
            customElements: window.customElements,
            requestAnimationFrame: (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0),
            MutationObserver: class {
                constructor(private readonly callback: MutationCallback) {}
                observe(_target: Node, options?: MutationObserverInit) {
                    if (options?.attributeFilter?.includes('data-font-preset')) notifyFontPresetChanged = this.callback;
                }
                disconnect() {}
            },
            ResizeObserver: class {
                observe() {}
                unobserve() {}
                disconnect() {}
            },
            localStorage: {
                getItem: (key: string) => storage.get(key) ?? null,
                setItem: (key: string, value: string) => storage.set(key, value),
                removeItem: (key: string) => storage.delete(key)
            }
        });
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            writable: true,
            value: { language: 'zh-CN', languages: ['zh-CN'] }
        });
        (window as any).matchMedia = () => ({ matches: true });
        (window as any).applicationRegistryAPI = {
            getApplicationList: async () => [],
            call: async () => undefined,
            callMainWorld: async () => undefined,
            subscribeEvent: async () => () => undefined
        };
        (window as any).taskManagerAPI = {
            subscribeTaskMembership: jest.fn(() => jest.fn()),
            getTaskList: () => new Promise(() => {}),
            subscribeTaskListUpdate: async () => () => undefined,
            getTaskInfo: async () => ({}),
            getTaskView: async () => ({
                favorited_tasks: [...mainProcessView.favorited_tasks],
                legacy_favorites_migrated: mainProcessView.legacy_favorites_migrated,
                collapsed_workspace_groups: mainProcessView.collapsed_workspace_groups
                    ? [...mainProcessView.collapsed_workspace_groups]
                    : undefined,
                collapsed_pinned: mainProcessView.collapsed_pinned,
                archived_tasks: [...mainProcessView.archived_tasks],
                collapsed_archived: mainProcessView.collapsed_archived,
                default_view: mainProcessView.default_view
            }),
            saveDefaultView: async (view: 'time' | 'workspace') => {
                mainProcessView.default_view = view;
            },
            saveCollapsedGroups: async (
                collapsedWorkspaceGroups: string[] | undefined,
                collapsedPinned: boolean,
                collapsedArchived?: boolean
            ) => {
                // undefined 表示还没有工作空间折叠记录，替身同样保持字段缺失
                mainProcessView.collapsed_workspace_groups = collapsedWorkspaceGroups
                    ? [...collapsedWorkspaceGroups]
                    : undefined;
                mainProcessView.collapsed_pinned = collapsedPinned;
                if (collapsedArchived !== undefined) mainProcessView.collapsed_archived = collapsedArchived;
            },
            toggleFavoriteTask: async (taskId: string, desired?: boolean) => {
                const id = resolveRoot(taskId);
                const index = mainProcessView.favorited_tasks.indexOf(id);
                if (index < 0 && desired !== false) mainProcessView.favorited_tasks.push(id);
                else if (index >= 0 && desired !== true) mainProcessView.favorited_tasks.splice(index, 1);
                // 与 TaskView 一致：置顶即取消归档
                if (index < 0 && desired !== false) {
                    mainProcessView.archived_tasks = mainProcessView.archived_tasks.filter(
                        (archived) => archived !== id
                    );
                }
                return {
                    favorited_tasks: [...mainProcessView.favorited_tasks],
                    archived_tasks: [...mainProcessView.archived_tasks]
                };
            },
            toggleArchiveTask: async (taskId: string, desired?: boolean) => {
                const id = resolveRoot(taskId);
                const index = mainProcessView.archived_tasks.indexOf(id);
                if (index < 0 && desired !== false) {
                    mainProcessView.archived_tasks.push(id);
                    // 与 TaskView 一致：归档即取消置顶
                    mainProcessView.favorited_tasks = mainProcessView.favorited_tasks.filter((pinned) => pinned !== id);
                } else if (index >= 0 && desired !== true) {
                    mainProcessView.archived_tasks.splice(index, 1);
                }
                return {
                    archived_tasks: [...mainProcessView.archived_tasks],
                    favorited_tasks: [...mainProcessView.favorited_tasks]
                };
            },
            migrateLegacyFavorites: async (taskIds: string[]) => {
                if (!mainProcessView.legacy_favorites_migrated) {
                    for (const id of taskIds) {
                        // 主进程会按任务树把子任务 id 收敛到根任务
                        const resolved = resolveRoot(id);
                        if (!mainProcessView.favorited_tasks.includes(resolved)) {
                            mainProcessView.favorited_tasks.push(resolved);
                        }
                    }
                    mainProcessView.legacy_favorites_migrated = true;
                }
                return {
                    favorited_tasks: [...mainProcessView.favorited_tasks],
                    legacy_favorites_migrated: mainProcessView.legacy_favorites_migrated
                };
            }
        };
        // 在 linkedom 装好 document 之后再捕获原始 createElement
        nativeCreateElement ??= document.createElement;
        await import('../../../renderer/components/sidebar.js');
    });

    beforeEach(() => {
        // 兜底复位：某个用例若异常退出、没走到 restore()，残留的 stub 会让后续用例
        // 静默拿到别的宽度（表现为「换了 locale 却没重新测量」）
        if (nativeCreateElement) {
            (document as unknown as { createElement: typeof document.createElement }).createElement =
                nativeCreateElement;
        }
        (window as any).globalControlAPI = { openTask: jest.fn() };
        notifyRendererSettingChanged({ locale: 'zh-CN' });
        jest.setSystemTime(FIXED_NOW);
        storage.clear();
        mainProcessView.reset();
        storage.set('od_favorited_tasks', JSON.stringify(['pinned']));
        document.body.innerHTML = '';
        document.documentElement.dataset.theme = 'light';
        document.documentElement.removeAttribute('data-font-preset');
        notifyFontPresetChanged = undefined;
        sidebar = document.createElement('main-sidebar');
        document.body.appendChild(sidebar);
    });

    function setupHistory() {
        sidebar.taskList = [
            {
                task_id: 'root',
                task_name: 'Current',
                workspace: '/projects/OpenDesk',
                task_status: 'completed',
                updated_at: ts(1)
            },
            { task_id: 'child', task_name: 'Child', parent_id: 'root', task_status: 'completed', updated_at: ts(0) },
            { task_id: 'pinned', task_name: 'Pinned project', workspace: '/projects/Other', updated_at: ts(2_000) },
            { task_id: 'older', task_name: 'Older', workspace: '/projects/Other', updated_at: ts(2_100) },
            { task_id: 'automatic', task_name: 'Automatic', internal: true, updated_at: ts(0) }
        ];
        mainProcessView.parentById = new Map(sidebar.taskList.map((task: any) => [task.task_id, task.parent_id]));
        sidebar.reloadTaskList();
    }

    /** 当前生效的工作空间收起集合：读回的基线叠加本次会话的折叠操作。 */
    function collapsedWorkspaceGroups(): Set<string> {
        return sidebar._collapsedWorkspaceGroupsFor(sidebar._getTaskHistoryGroups('workspace'));
    }

    test('migrates the saved favorite IDs to the sole pinned group and unpins without opening the task', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        const ids = [...sidebar.querySelectorAll('.is-date-group')].map((group: HTMLElement) => group.dataset.groupId);
        expect(ids).toEqual(['pinned', 'today', 'earlier']);
        expect(sidebar.querySelectorAll('.sb-task-row[data-task_id="pinned"]')).toHaveLength(1);
        expect(sidebar.querySelector('[data-group-id="pinned"] [data-pin-task="pinned"]')).not.toBeNull();
        expect(sidebar.querySelector('[data-task_id="automatic"]')).toBeNull();
        expect(sidebar.querySelector('[data-favorites-toggle]')).toBeNull();
        // 旧 localStorage 置顶已迁到主进程，并清掉旧键
        expect(mainProcessView.favorited_tasks).toEqual(['pinned']);
        expect(storage.get('od_favorited_tasks')).toBeUndefined();

        sidebar.querySelector('[data-pin-task="pinned"]').click();
        await sidebar._pinnedTasksToggleSettled();
        expect(sidebar.querySelector('[data-group-id="earlier"] [data-task_id="pinned"]')).not.toBeNull();
        expect(mainProcessView.favorited_tasks).toEqual([]);
        expect(sidebar.currentTaskId).not.toBe('pinned');
        sidebar.querySelector('[data-pin-task="pinned"]').click();
        await sidebar._pinnedTasksToggleSettled();
        expect(mainProcessView.favorited_tasks).toEqual(['pinned']);
    });

    test('waits for the pinned preferences before toggling a pin', async () => {
        setupHistory();
        const toggle = jest.spyOn(window.taskManagerAPI, 'toggleFavoriteTask');
        try {
            const pending = sidebar._togglePinnedTask('pinned');
            expect(toggle).not.toHaveBeenCalled();
            await pending;
            expect(toggle).toHaveBeenCalledWith('pinned', false);
            expect(sidebar.querySelector('[data-group-id="pinned"] [data-task_id="pinned"]')).toBeNull();
        } finally {
            toggle.mockRestore();
        }
    });

    test('其他窗口的归档广播优先于启动时的旧快照，断开侧栏解除订阅', async () => {
        setupHistory();
        const subscription = (window.taskManagerAPI.subscribeTaskMembership as any).mock;
        subscription.calls.at(-1)[0]({ favorited_tasks: ['pinned'], archived_tasks: ['root'] });
        await sidebar._pinnedTasksLoadPromise;
        expect(sidebar._findGroupByTaskId('root').id).toBe('archived');
        sidebar.remove();
        expect(subscription.results.at(-1).value).toHaveBeenCalledTimes(1);
    });

    test('父任务不可见时，子任务的分组、置顶按钮和归档操作保持一致', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        sidebar.taskList[0].task_name = null;
        await sidebar._toggleArchivedTask('child');
        expect(sidebar._findGroupByTaskId('child').id).toBe('archived');
        expect(sidebar._getRecentTasks(10).map((task: any) => task.task_id)).not.toContain('child');
        await sidebar._togglePinnedTask('child');
        expect(sidebar.querySelector('[data-pin-task="child"]').getAttribute('aria-pressed')).toBe('true');
    });

    test('另一窗口在菜单打开期间归档了任务，点击原归档菜单不会反向取消归档', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        sidebar._showContextMenu(10, 10, 'older');
        mainProcessView.archived_tasks = ['older'];
        sidebar.querySelector('[data-action="archive"]').click();
        await sidebar._pinnedTasksToggleSettled();
        expect(mainProcessView.archived_tasks).toEqual(['older']);
    });

    test('归档后置顶再取消置顶，任务回到普通分组和最近任务', async () => {
        setupHistory();
        await sidebar._toggleArchivedTask('older');
        await sidebar._togglePinnedTask('older');
        expect(sidebar._getRecentTasks(10).map((task: any) => task.task_id)).toContain('older');
        await sidebar._togglePinnedTask('older');
        expect(sidebar.querySelector('[data-group-id="earlier"] [data-task_id="older"]')).not.toBeNull();
    });

    test('连续置顶、取消置顶、归档按点击顺序执行', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        await Promise.all([
            sidebar._togglePinnedTask('older'),
            sidebar._togglePinnedTask('older'),
            sidebar._toggleArchivedTask('older')
        ]);
        expect(mainProcessView.archived_tasks).toEqual(['older']);
        expect(mainProcessView.favorited_tasks).not.toContain('older');
    });

    test('归档任务后移入末尾的已归档分组，且默认收起', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;

        await sidebar._toggleArchivedTask('root');

        expect(mainProcessView.archived_tasks).toEqual(['root']);
        // FIXED_NOW 下没有"今天"的任务，空分组会被 reloadTaskList 过滤掉
        const groupIds = [...sidebar.querySelectorAll('.is-date-group')].map(
            (group: HTMLElement) => group.dataset.groupId
        );
        expect(groupIds).toEqual(['pinned', 'earlier', 'archived']);
        const archivedGroup = sidebar.querySelector('[data-group-id="archived"]');
        expect(archivedGroup.hasAttribute('data-collapsed')).toBe(true);
        // 归档任务不再留在「更早」里
        expect(sidebar.querySelector('[data-group-id="earlier"] [data-task_id="root"]')).toBeNull();
    });

    test('启动时忽略旧的已归档展开记录', async () => {
        await sidebar._pinnedTasksLoadPromise;
        mainProcessView.archived_tasks = ['older'];
        mainProcessView.collapsed_archived = false;
        sidebar.remove();
        sidebar = document.createElement('main-sidebar');
        document.body.appendChild(sidebar);
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        expect(sidebar.querySelector('[data-group-id="archived"]').hasAttribute('data-collapsed')).toBe(true);
    });

    test.each(['root', 'child'])('切换视图时定位当前任务 %s 不会重新展开已归档', async (id) => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        sidebar._updateTaskHighlight(id);
        await sidebar._toggleArchivedTask('root');
        const archived = () => sidebar.querySelector('[data-group-id="archived"]');
        archived().querySelector('.sb-date-title').click();
        archived().querySelector('.sb-date-title').click();
        expect(archived().hasAttribute('data-collapsed')).toBe(true);
        sidebar.querySelector('[data-task-view="workspace"]').click();
        expect(archived().hasAttribute('data-collapsed')).toBe(true);
        archived().querySelector('.sb-date-title').click();
        sidebar.reloadTaskList();
        expect(archived().hasAttribute('data-collapsed')).toBe(false);
        sidebar.querySelector('[data-task-view="time"]').click();
        expect(archived().hasAttribute('data-collapsed')).toBe(true);
    });

    test('重新打开侧栏时已归档恢复收起，其他分组保存时也不记录归档状态', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        await sidebar._toggleArchivedTask('older');
        sidebar.querySelector('[data-group-id="archived"] .sb-date-title').click();
        sidebar.querySelector('[data-group-id="pinned"] .sb-date-title').click();
        await sidebar._collapsedGroupsSavePromise;
        expect(mainProcessView.collapsed_pinned).toBe(true);
        expect(mainProcessView.collapsed_archived).toBeUndefined();
        sidebar.setAttribute('data-collapsed', '');
        sidebar.removeAttribute('data-collapsed');
        expect(sidebar.querySelector('[data-group-id="archived"]').hasAttribute('data-collapsed')).toBe(true);
    });

    test('展开已归档分组仅对当前视图生效，取消归档后回到原分组', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        await sidebar._toggleArchivedTask('older');

        sidebar.querySelector('[data-group-id="archived"] .sb-date-title').click();
        await sidebar._collapsedGroupsSavePromise;
        expect(mainProcessView.collapsed_archived).toBeUndefined();
        expect(sidebar.querySelector('[data-group-id="archived"]').hasAttribute('data-collapsed')).toBe(false);

        await sidebar._toggleArchivedTask('older');
        expect(mainProcessView.archived_tasks).toEqual([]);
        expect(sidebar.querySelector('[data-group-id="archived"]')).toBeNull();
        expect(sidebar.querySelector('[data-group-id="earlier"] [data-task_id="older"]')).not.toBeNull();
    });

    test('归档已置顶的任务会顺带取消置顶，两个分组不会同时出现同一任务', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        expect(mainProcessView.favorited_tasks).toEqual(['pinned']);

        const archive = sidebar.querySelector('[data-archive-task="pinned"]');
        expect(archive.getAttribute('aria-label')).toBe('归档任务');
        expect(archive.getAttribute('aria-pressed')).toBe('false');
        archive.click();
        await sidebar._pinnedTasksToggleSettled();

        expect(mainProcessView.archived_tasks).toEqual(['pinned']);
        expect(mainProcessView.favorited_tasks).toEqual([]);
        expect(sidebar.querySelector('[data-group-id="pinned"] [data-task_id="pinned"]')).toBeNull();
        const archivedGroup = sidebar.querySelector('[data-group-id="archived"]');
        archivedGroup.querySelector('.sb-date-title').click();
        const restore = sidebar.querySelector('[data-group-id="archived"] [data-archive-task="pinned"]');
        expect(restore.getAttribute('aria-label')).toBe('取消归档');
        expect(restore.getAttribute('aria-pressed')).toBe('true');
        expect(restore.querySelector('svg').innerHTML).not.toBe(archive.querySelector('svg').innerHTML);
        restore.click();
        await sidebar._pinnedTasksToggleSettled();
        expect(mainProcessView.archived_tasks).toEqual([]);
    });

    test('右键菜单在置顶下方提供归档项，归档任务显示取消归档', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        mainProcessView.archived_tasks = ['older'];
        sidebar._archivedTaskIds = new Set(['older']);
        sidebar.reloadTaskList();

        sidebar._showContextMenu(0, 0, 'older');
        const archiveItem = sidebar.querySelector('#task-context-menu [data-action="archive"]');
        expect(archiveItem.textContent).toContain('取消归档');
        sidebar._dismissContextMenu();

        sidebar._showContextMenu(0, 0, 'root');
        const items = [...sidebar.querySelectorAll('#task-context-menu .ctx-item')].map(
            (item: HTMLElement) => item.dataset.action
        );
        expect(items.slice(0, 2)).toEqual(['pin', 'archive']);
        expect(sidebar.querySelector('#task-context-menu [data-action="archive"]').textContent).toContain('归档任务');
        sidebar._dismissContextMenu();
    });

    test('运行中的任务不给归档入口，避免归档后连转圈都看不见', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        sidebar.taskList.push({
            task_id: 'busy',
            task_name: 'Busy',
            workspace: '/projects/Other',
            task_status: 'running',
            updated_at: ts(3_000)
        });
        sidebar.reloadTaskList();

        const archiveButton = sidebar.querySelector('[data-archive-task="busy"]');
        expect(archiveButton.disabled).toBe(true);
        // 禁用原因必须同时进 title 和 aria-label：只写 title 时读屏只会念「归档任务，不可用」，
        // 用户无从知道为什么点不了（右键菜单那条路径已同时给出 aria-disabled + hint）。
        // 行内按钮自身是原生 <button disabled>，禁用语义已由元素承载，不重复写 aria-disabled。
        expect(archiveButton.getAttribute('title')).toBe('任务运行中，结束后才能归档。');
        expect(archiveButton.getAttribute('aria-label')).toBe('归档任务，任务运行中，结束后才能归档。');
        sidebar._showContextMenu(0, 0, 'busy');
        const archiveItem = sidebar.querySelector('#task-context-menu [data-action="archive"]');
        expect(archiveItem.hasAttribute('disabled')).toBe(true);
        expect(archiveItem.getAttribute('aria-disabled')).toBe('true');
        expect(archiveItem.getAttribute('title')).toBe('任务运行中，结束后才能归档。');
        sidebar._dismissContextMenu();
    });

    test.each([
        ['root', 'child'],
        ['child', 'root']
    ])('任务 %s 运行时从 %s 菜单也不能归档整棵任务树', async (busyId, menuId) => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        sidebar.taskList.find((task: any) => task.task_id === busyId).task_status = 'running';
        sidebar._showContextMenu(0, 0, menuId);
        expect(sidebar.querySelector('[data-action="archive"]').hasAttribute('disabled')).toBe(true);
        sidebar._dismissContextMenu();
    });

    test('打开菜单后子任务开始等待确认，点击归档不会隐藏该任务树', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        sidebar._showContextMenu(0, 0, 'root');
        sidebar._waitingTaskIds.add('child');
        sidebar.querySelector('[data-action="archive"]').click();
        await sidebar._pinnedTasksToggleSettled();
        expect(mainProcessView.archived_tasks).toEqual([]);
    });

    test('工作空间菜单一次归档所有分页中符合条件的任务，保留置顶、等待及其他空间任务', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        sidebar._taskView = 'workspace';
        const ids = Array.from({ length: 35 }, (_, i) => 'item-' + i);
        sidebar.taskList.push(
            ...ids.map((task_id) => ({ task_id, task_name: task_id, workspace: '/projects/Other/' })),
            { task_id: 'auto', task_name: 'Auto', internal: true, workspace: '/projects/Other' },
            { task_id: 'busy', task_name: 'Busy', task_status: 'running', workspace: '/projects/Other' },
            { task_id: 'waiting', task_name: 'Waiting', parent_id: 'older' }
        );
        sidebar._waitingTaskIds.add('waiting');
        const archive = jest.fn(async (_workspace: string, taskIds: string[]) => ({
            favorited_tasks: ['pinned'],
            archived_tasks: taskIds
        }));
        Object.assign(window.taskManagerAPI, { archiveWorkspaceTasks: archive });
        sidebar.reloadTaskList();
        dispatchContextMenu(sidebar.querySelector('[data-group-id="workspace:/projects/Other"] > summary'));
        const button = sidebar.querySelector('#workspace-context-menu [data-action="archive-workspace-tasks"]');
        expect(button?.textContent).toContain('归档工作空间中所有任务');
        expect(button.classList.contains('danger')).toBe(false);
        button.click();
        await jest.advanceTimersByTimeAsync(1);
        const modal = document.querySelector('.od-confirm-modal-card')!;
        expect(modal.querySelector('.od-confirm-modal-body')?.textContent).toContain('35');
        expect(archive).not.toHaveBeenCalled();
        expect(modal.querySelector('[data-action="challenge-input"]')).toBeNull();
        const confirm = modal.querySelector<HTMLButtonElement>('[data-action="confirm"]')!;
        expect(confirm.textContent).toBe('确认归档');
        expect(confirm.disabled).toBe(false);
        confirm.click();
        await jest.advanceTimersByTimeAsync(500);
        await sidebar._pinnedTasksToggleSettled();
        expect(archive).toHaveBeenCalledTimes(1);
        expect(archive).toHaveBeenCalledWith('/projects/Other', ids);
        expect(sidebar._findTaskGroupById('archived').items).toHaveLength(35);
        expect(sidebar._findGroupByTaskId('pinned').id).toBe('pinned');
        expect(sidebar.querySelector('#workspace-context-menu')).toBeNull();
    });

    test('按工作空间批量删除时跳过已归档及置顶任务', async () => {
        setupHistory();
        await sidebar._toggleArchivedTask('older');
        sidebar.taskList.push({ task_id: 'normal', task_name: 'Normal', workspace: '/projects/Other' });
        expect(sidebar._workspaceBulkTasks('/projects/Other').map((task: any) => task.task_id)).toEqual(['normal']);
    });

    test('已归档任务的行菜单不提供「删除本分类全部任务」', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        mainProcessView.archived_tasks = ['older'];
        sidebar._archivedTaskIds = new Set(['older']);
        sidebar.reloadTaskList();

        sidebar._showContextMenu(0, 0, 'older');

        expect(sidebar.querySelector('#task-context-menu [data-action="delete-group"]')).toBeNull();
        sidebar._dismissContextMenu();
    });

    test('归档任务不进入收起态最近任务菜单和对话角标', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        sidebar.taskList.push({
            task_id: 'archived-running',
            task_name: 'Archived running',
            workspace: '/projects/Other',
            task_status: 'running',
            updated_at: ts(3_000)
        });
        mainProcessView.archived_tasks = ['archived-running'];
        sidebar._archivedTaskIds = new Set(['archived-running']);
        sidebar.reloadTaskList();

        expect(sidebar._getRecentTasks(10).map((task: any) => task.task_id)).not.toContain('archived-running');

        // 收起态角标与「最近任务」菜单都不该给出用户点进去找不到的入口
        expect(sidebar._updateChatBadge()).toBeUndefined();
        sidebar._showRecentTasksMenu(sidebar.querySelector('#sb-collapsed-chat'));
        expect(sidebar.querySelector('#recent-tasks-menu [data-task-id="archived-running"]')).toBeNull();
        sidebar._dismissRecentTasksMenu();
    });

    test('preserves the user’s new focus when a pin change finishes', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        const focus = jest.spyOn(HTMLElement.prototype, 'focus');
        const activeElement = Object.getOwnPropertyDescriptor(document, 'activeElement');
        try {
            sidebar.querySelector('[data-pin-task="pinned"]').click();
            const viewButton = sidebar.querySelector('[data-task-view="workspace"]');
            Object.defineProperty(document, 'activeElement', { configurable: true, value: viewButton });
            await sidebar._pinnedTasksToggleSettled();
            jest.advanceTimersByTime(1);

            expect(focus.mock.contexts.at(-1)).toBe(sidebar.querySelector('[data-task-view="workspace"]'));
        } finally {
            if (activeElement) Object.defineProperty(document, 'activeElement', activeElement);
            else Reflect.deleteProperty(document, 'activeElement');
            focus.mockRestore();
        }
    });

    test('does not include a saved pin in bulk deletion while preferences load', async () => {
        setupHistory();
        const notificationAPI = window.notificationAPI;
        window.notificationAPI = { sendNotification: jest.fn() } as unknown as typeof notificationAPI;
        try {
            const deletion = sidebar._confirmAndDeleteTasks(['pinned']);
            await expect(deletion).resolves.toBe(false);
            expect(window.notificationAPI.sendNotification).toHaveBeenCalledWith(
                'info',
                expect.any(String),
                sidebar._t('renderer.sidebar.deleteSelectedTasksAllPinned'),
                ''
            );
        } finally {
            window.notificationAPI = notificationAPI;
        }
    });

    test('blocks bulk deletion when the main process cannot read pinned preferences', async () => {
        const getTaskView = jest.spyOn(window.taskManagerAPI, 'getTaskView');
        getTaskView.mockRejectedValueOnce(new Error('task view unavailable'));
        const originalNotificationAPI = window.notificationAPI;
        window.notificationAPI = { sendNotification: jest.fn() } as unknown as typeof originalNotificationAPI;
        try {
            sidebar.remove();
            sidebar = document.createElement('main-sidebar');
            document.body.appendChild(sidebar);
            setupHistory();

            await expect(sidebar._confirmAndDeleteTasks(['older'])).resolves.toBe(false);
            expect(window.notificationAPI.sendNotification).toHaveBeenCalledWith(
                'error',
                sidebar._t('common.delete'),
                sidebar._t('renderer.sidebar.pinTaskLoadFailed'),
                ''
            );
        } finally {
            getTaskView.mockRestore();
            window.notificationAPI = originalNotificationAPI;
        }
    });

    test('保留读取失败期间的折叠操作，恢复读取后与已保存偏好合并', async () => {
        await sidebar._pinnedTasksLoadPromise;
        const getTaskView = jest.spyOn(window.taskManagerAPI, 'getTaskView');
        const saveCollapsedGroups = jest.spyOn(window.taskManagerAPI, 'saveCollapsedGroups');
        getTaskView
            .mockRejectedValueOnce(new Error('task view unavailable'))
            .mockRejectedValueOnce(new Error('task view still unavailable'));
        mainProcessView.collapsed_workspace_groups = ['workspace:/projects/OpenDesk'];
        mainProcessView.collapsed_pinned = true;
        try {
            sidebar.remove();
            sidebar = document.createElement('main-sidebar');
            document.body.appendChild(sidebar);
            sidebar._taskView = 'workspace';
            setupHistory();
            await sidebar._pinnedTasksLoadPromise;

            const otherSummary = '[data-group-id="workspace:/projects/Other"] summary';
            sidebar.querySelector(otherSummary).click();
            await sidebar._pinnedTasksLoadPromise;
            await sidebar._collapsedGroupsSavePromise;
            expect(saveCollapsedGroups).not.toHaveBeenCalled();
            expect(mainProcessView.collapsed_workspace_groups).toEqual(['workspace:/projects/OpenDesk']);
            expect(mainProcessView.collapsed_pinned).toBe(true);

            sidebar.querySelector(otherSummary).click();
            await sidebar._pinnedTasksLoadPromise;
            await sidebar._collapsedGroupsSavePromise;
            expect(saveCollapsedGroups).toHaveBeenCalledTimes(1);
            expect(mainProcessView.collapsed_workspace_groups).toEqual([
                'workspace:/projects/OpenDesk',
                'workspace:/projects/Other'
            ]);
            expect(mainProcessView.collapsed_pinned).toBe(true);
        } finally {
            getTaskView.mockRestore();
            saveCollapsedGroups.mockRestore();
        }
    });

    test('旧置顶迁移回包失败时仍使用已读回的折叠偏好', async () => {
        await sidebar._pinnedTasksLoadPromise;
        mainProcessView.reset();
        storage.set('od_favorited_tasks', JSON.stringify(['pinned']));
        const migrate = jest.spyOn(window.taskManagerAPI, 'migrateLegacyFavorites');
        migrate.mockRejectedValueOnce(new Error('migration response unavailable'));
        mainProcessView.collapsed_workspace_groups = ['workspace:/projects/OpenDesk'];
        mainProcessView.collapsed_pinned = true;
        try {
            sidebar.remove();
            sidebar = document.createElement('main-sidebar');
            document.body.appendChild(sidebar);
            sidebar._taskView = 'workspace';
            setupHistory();
            await sidebar._pinnedTasksLoadPromise;

            expect(sidebar.querySelector('[data-group-id="workspace:/projects/Other"]').hasAttribute('open')).toBe(
                true
            );
            sidebar.querySelector('[data-group-id="workspace:/projects/Other"] summary').click();
            await sidebar._collapsedGroupsSavePromise;
            expect(mainProcessView.collapsed_workspace_groups).toEqual([
                'workspace:/projects/OpenDesk',
                'workspace:/projects/Other'
            ]);
            expect(mainProcessView.collapsed_pinned).toBe(true);
            expect(storage.has('od_favorited_tasks')).toBe(true);
        } finally {
            migrate.mockRestore();
        }
    });

    test('appends the visible task count after the history heading and drops it when empty', () => {
        setupHistory();
        const count = () => sidebar.querySelector('.sb-history-heading .sb-history-count')?.textContent;
        // setupHistory 有 3 个可见根任务（root/pinned/older）；child 挂在 root 分支、automatic 是 internal
        expect(count()).toBe('(3)');
        expect(sidebar.querySelector('.sb-history-heading .sb-history-title')?.textContent).toBe('任务历史');

        // 子任务不单独计数：删掉唯一的子任务后数量不变
        sidebar.taskList = sidebar.taskList.filter((task: any) => task.task_id !== 'child');
        sidebar.reloadTaskList();
        expect(count()).toBe('(3)');

        // 删除一个根任务后数量随之减少
        sidebar.taskList = sidebar.taskList.filter((task: any) => task.task_id !== 'older');
        sidebar.reloadTaskList();
        expect(count()).toBe('(2)');

        // 清空后不渲染 (0)，与「暂无任务」空态并存
        sidebar.taskList = [];
        sidebar.reloadTaskList();
        expect(count()).toBeUndefined();
        expect(sidebar.querySelector('.sb-history-empty')).not.toBeNull();
    });

    test('count follows the active grouping and the same visibility filter as the list', () => {
        setupHistory();
        const count = () => sidebar.querySelector('.sb-history-heading .sb-history-count')?.textContent;
        const timeCount = count();
        sidebar.querySelector('[data-task-view="workspace"]').click();
        // 两种视图只是分组方式不同，任务口径一致
        expect(count()).toBe(timeCount);

        // 没有任务名也没有 name_pending 的任务不渲染行，因此也不计入数量
        sidebar.taskList = [...sidebar.taskList, { task_id: 'anonymous', task_status: 'running', updated_at: ts(0) }];
        sidebar.reloadTaskList();
        expect(sidebar.querySelector('[data-task_id="anonymous"]')).toBeNull();
        expect(count()).toBe(timeCount);
    });

    test('shows completed subtasks only on the selected branch and retains them on view changes', () => {
        setupHistory();
        expect(sidebar.querySelector('.sb-history-subtask')).toBeNull();
        sidebar._updateTaskHighlight('root');
        const subtask = sidebar.querySelector('.sb-history-card.is-current-branch .sb-history-subtask');
        expect(subtask.getAttribute('data-subtask-status')).toBe('success');
        expect(subtask.getAttribute('data-task_id')).toBe('child');

        sidebar.querySelector('[data-task-view="workspace"]').click();
        expect(sidebar.querySelector('[data-group-id="workspace:/projects/OpenDesk"]').hasAttribute('open')).toBe(true);
        expect(sidebar.querySelector('.sb-history-subtask')).not.toBeNull();
        sidebar._updateTaskHighlight('child');
        expect(sidebar.querySelector('.sb-history-subtask[aria-current="true"]')).not.toBeNull();
        sidebar._updateTaskHighlight('older');
        expect(sidebar.querySelector('.sb-history-subtask')).toBeNull();
    });

    test('shows the branch chevron only on the opened task, never as a hint before opening', () => {
        setupHistory();
        const row = (taskId: string) => sidebar.querySelector(`.sb-task-row[data-task_id="${taskId}"]`);

        // 未打开任何任务：即便 root 有子任务，也不渲染箭头（点击它实际只是打开任务）
        expect(row('root').querySelector('.sb-task-name[aria-expanded]')).toBeNull();
        expect(row('root').querySelector('.sb-history-branch-chevron')).toBeNull();

        sidebar._updateTaskHighlight('root');
        const disclosure = row('root').querySelector('.sb-task-name[aria-expanded]');
        expect(disclosure).not.toBeNull();
        expect(disclosure!.querySelector('.sb-history-branch-chevron')).not.toBeNull();
        // 其它带子任务的根任务共 0 个，这里顺带确认没有子任务的行永远不会长出箭头
        expect(row('older').querySelector('.sb-history-branch-chevron')).toBeNull();

        // 切到子任务：分支仍属于 root，箭头保留；切到无关任务后箭头消失
        sidebar._updateTaskHighlight('child');
        expect(row('root').querySelector('.sb-history-branch-chevron')).not.toBeNull();
        sidebar._updateTaskHighlight('older');
        expect(row('root').querySelector('.sb-history-branch-chevron')).toBeNull();
    });

    test('toggling the current branch keeps the existing rows instead of rebuilding the list', () => {
        // 就地切换的核心收益：点击不再触发整树 innerHTML 重建。
        // 若走重建，行节点会被替换成新对象；这里用节点身份守住这个契约。
        setupHistory();
        sidebar._updateTaskHighlight('root');
        const rowBefore = sidebar.querySelector('.sb-task-row[data-task_id="older"]');
        const parentBefore = sidebar.querySelector('.sb-task-row[data-task_id="root"] .sb-task-name');
        const timeBefore = sidebar.querySelector('.sb-task-row[data-task_id="older"] .sb-task-time');

        parentBefore.click();
        expect(sidebar.querySelector('.sb-task-row[data-task_id="older"]')).toBe(rowBefore);
        expect(sidebar.querySelector('.sb-task-row[data-task_id="root"] .sb-task-name')).toBe(parentBefore);
        expect(sidebar.querySelector('.sb-task-row[data-task_id="older"] .sb-task-time')).toBe(timeBefore);

        sidebar.querySelector('.sb-task-row[data-task_id="root"] .sb-task-name').click();
        expect(sidebar.querySelector('.sb-task-row[data-task_id="older"]')).toBe(rowBefore);
    });

    test('opens subtasks and expands the remaining rows after reopening a branch', () => {
        setupHistory();
        sidebar.taskList.push(
            ...Array.from({ length: 12 }, (_, index) => ({
                task_id: `extra-${index}`,
                task_name: `Extra ${index}`,
                parent_id: 'root',
                updated_at: ts(20 + index)
            }))
        );
        sidebar._updateTaskHighlight('root');
        const parent = sidebar.querySelector('[data-task_id="root"] .sb-task-name');
        parent.click();
        parent.click();
        const previewCount = sidebar.querySelectorAll('.sb-history-subtask').length;

        sidebar.querySelector('[data-expand-history-subtasks]').click();
        expect(sidebar.querySelectorAll('.sb-history-subtask').length).toBeGreaterThan(previewCount);
        sidebar.querySelector('.sb-history-subtask[data-task_id="child"]').click();
        expect(window.globalControlAPI.openTask).toHaveBeenCalledWith('child');
    });

    test('removes the disclosure when switching away from a collapsed branch', () => {
        setupHistory();
        sidebar._updateTaskHighlight('root');
        sidebar.querySelector('[data-task_id="root"] .sb-task-name').click();
        expect(sidebar.querySelector('[data-task_id="root"] .sb-task-name').getAttribute('aria-expanded')).toBe(
            'false'
        );

        sidebar._updateTaskHighlight('older');
        expect(sidebar.querySelector('[data-task_id="root"] .sb-task-name').hasAttribute('aria-expanded')).toBe(false);
    });

    test('animates the branch height from the current height instead of swapping it in', () => {
        // 与工作空间分组同一条时序契约：起播前先把高度写成起点值。
        // 走整树重建的实现拿不到「0px 起点 + is-animating 中间态」。
        const prototype = HTMLElement.prototype;
        const originalGetAnimations = Object.getOwnPropertyDescriptor(prototype, 'getAnimations');
        const originalRect = prototype.getBoundingClientRect;
        const seen: { height: string; animating: boolean }[] = [];
        prototype.getBoundingClientRect = function () {
            seen.push({ height: this.style.height, animating: this.classList.contains('is-animating') });
            return originalRect.call(this);
        };
        Object.defineProperty(prototype, 'getAnimations', {
            configurable: true,
            value: function () {
                return [{ playState: 'running', finished: new Promise<void>(() => {}) }];
            }
        });
        try {
            setupHistory();
            sidebar._updateTaskHighlight('root');
            // 先收掉初始展开，再测展开时序
            sidebar.querySelector('.sb-task-row[data-task_id="root"] .sb-task-name').click();
            seen.length = 0;
            sidebar.querySelector('.sb-task-row[data-task_id="root"] .sb-task-name').click();
            expect(seen.some((entry) => entry.height === '0px')).toBe(true);
            const branch = sidebar.querySelector('.sb-history-branch');
            expect(branch.classList.contains('is-animating')).toBe(true);
        } finally {
            prototype.getBoundingClientRect = originalRect;
            if (originalGetAnimations) Object.defineProperty(prototype, 'getAnimations', originalGetAnimations);
            else Reflect.deleteProperty(prototype, 'getAnimations');
        }
    });

    test('clicking the selected parent toggles subtasks without reopening its conversation', () => {
        setupHistory();
        const parent = () => sidebar.querySelector('.sb-task-row[data-task_id="root"] .sb-task-name');
        const branch = () => sidebar.querySelector('.sb-history-branch:not([inert])');

        // 箭头只在当前打开的任务上出现，所以先打开 root 才能拿到可切换的分支控件
        sidebar._updateTaskHighlight('root');
        expect(parent().getAttribute('aria-expanded')).toBe('true');
        expect(branch()).not.toBeNull();

        parent().click();
        expect(parent().getAttribute('aria-expanded')).toBe('false');
        expect(branch()).toBeNull();
        expect(parent().closest('.sb-task-row').getAttribute('aria-current')).toBe('true');

        parent().click();
        expect(parent().getAttribute('aria-expanded')).toBe('true');
        expect(branch()).not.toBeNull();

        sidebar.reloadTaskList();
        sidebar.querySelector('[data-task-view="workspace"]').click();
        expect(branch()).not.toBeNull();

        parent().click();
        expect(parent().getAttribute('aria-expanded')).toBe('false');
        expect(branch()).toBeNull();
        expect(window.globalControlAPI.openTask).not.toHaveBeenCalled();
    });

    test('clicking the parent from a child opens the parent and folds the branch until the child is revealed again', () => {
        setupHistory();
        sidebar._updateTaskHighlight('child', { revealCurrentTask: true });
        const child = () => sidebar.querySelector('.sb-history-subtask:not([inert] *)');
        expect(child()?.getAttribute('aria-current')).toBe('true');

        sidebar.querySelector('.sb-task-row[data-task_id="root"] .sb-task-name').click();
        expect(window.globalControlAPI.openTask).toHaveBeenCalledWith('root');
        expect(child()).toBeNull();
        expect(sidebar.querySelector('.sb-task-row[aria-current="true"]').dataset.task_id).toBe('root');

        expect(sidebar._updateTaskHighlight('child', { revealCurrentTask: true })).toBe(true);
        expect(child()?.getAttribute('aria-current')).toBe('true');
    });

    test('places pinned tasks above workspaces and moves them back when unpinned', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        sidebar.querySelector('[data-task-view="workspace"]').click();
        const groups = () => sidebar.querySelector('.sb-task-groups');
        expect(groups().firstElementChild.dataset.groupId).toBe('pinned');
        expect(sidebar.querySelector('[data-group-id="workspace:/projects/OpenDesk"]').hasAttribute('open')).toBe(true);
        expect(sidebar.querySelectorAll('.sb-task-row[data-task_id="pinned"]')).toHaveLength(1);

        sidebar.querySelector('[data-group-id="pinned"] [data-pin-task="pinned"]').click();
        await sidebar._pinnedTasksToggleSettled();
        expect(sidebar.querySelector('[data-group-id="pinned"]')).toBeNull();
        const workspace = sidebar.querySelector('[data-group-id="workspace:/projects/Other"]');
        expect(workspace.hasAttribute('open')).toBe(true);
        workspace.querySelector('[data-pin-task="pinned"]').click();
        await sidebar._pinnedTasksToggleSettled();

        sidebar.querySelector('[data-task-view="time"]').click();
        expect(groups().firstElementChild.dataset.groupId).toBe('pinned');
        expect(groups().firstElementChild.querySelector('[data-pin-task="pinned"]')).not.toBeNull();
    });

    test('opens the first remaining workspace after loading pins', async () => {
        await sidebar._pinnedTasksLoadPromise;
        mainProcessView.favorited_tasks = ['root'];
        sidebar.remove();
        sidebar = document.createElement('main-sidebar');
        document.body.appendChild(sidebar);
        setupHistory();
        sidebar.querySelector('[data-task-view="workspace"]').click();
        await sidebar._pinnedTasksLoadPromise;

        expect(sidebar.querySelector('[data-group-id="workspace:/projects/OpenDesk"]')).toBeNull();
        expect(sidebar.querySelector('[data-group-id="workspace:/projects/Other"]').hasAttribute('open')).toBe(true);
    });

    test('previews three subtasks, expands the rest, and resets the preview after leaving the branch', () => {
        setupHistory();
        sidebar.taskList.push(
            ...['child-2', 'child-3', 'child-4', 'child-5'].map((task_id) => ({
                task_id,
                task_name: task_id,
                parent_id: 'root',
                task_status: 'completed'
            }))
        );
        const subtasks = () => sidebar.querySelectorAll('.sb-history-subtask');
        const more = () => sidebar.querySelector('[data-expand-history-subtasks]');
        sidebar._updateTaskHighlight('root');
        expect(subtasks()).toHaveLength(3);
        expect(more()?.textContent.trim()).toBe('展开其他的 2 个子任务');

        more().click();
        expect(subtasks()).toHaveLength(5);
        expect(more()).toBeNull();
        sidebar.reloadTaskList();
        expect(subtasks()).toHaveLength(5);

        sidebar._updateTaskHighlight('older');
        sidebar._updateTaskHighlight('root');
        expect(subtasks()).toHaveLength(3);
        sidebar._updateTaskHighlight('child', { revealCurrentTask: true });
        expect(subtasks()).toHaveLength(5);
        expect(sidebar.querySelector('.sb-history-subtask[aria-current="true"]').dataset.task_id).toBe('child');
    });

    test('keeps a closing branch inert until its transition ends and reopens it from its current height', async () => {
        const prototype = HTMLElement.prototype;
        const originalRect = prototype.getBoundingClientRect;
        const animations = new Map<Element, () => void>();
        const measuredHeights = new Map<Element, string>();
        prototype.getBoundingClientRect = function () {
            measuredHeights.set(this, this.style.height);
            return { height: this.classList.contains('is-animating') ? 18 : 48 } as DOMRect;
        };
        Object.defineProperty(prototype, 'getAnimations', {
            configurable: true,
            value: function (this: HTMLElement) {
                return [
                    { playState: 'running', finished: new Promise<void>((resolve) => animations.set(this, resolve)) }
                ];
            }
        });
        try {
            setupHistory();
            sidebar._updateTaskHighlight('root');
            const opening = sidebar.querySelector('.sb-history-branch');
            expect(measuredHeights.get(opening)).toBe('0px');

            sidebar._updateTaskHighlight('older');
            const closing = sidebar.querySelector('.sb-history-branch');
            expect(closing.hasAttribute('inert')).toBe(true);
            expect(closing.getAttribute('aria-hidden')).toBe('true');
            expect(closing.style.height).toBe('0px');

            sidebar._updateTaskHighlight('child');
            const reopened = sidebar.querySelector('.sb-history-branch');
            expect(reopened.hasAttribute('inert')).toBe(false);
            expect(measuredHeights.get(reopened)).toBe('18px');
            expect(reopened.querySelector('[aria-current="true"]').dataset.task_id).toBe('child');

            sidebar._updateTaskHighlight('older');
            const finalClosing = sidebar.querySelector('.sb-history-branch');
            for (const finish of animations.values()) finish();
            await Promise.resolve();
            await Promise.resolve();
            expect(finalClosing.isConnected).toBe(false);
            expect(sidebar.querySelector('.sb-history-branch')).toBeNull();
        } finally {
            prototype.getBoundingClientRect = originalRect;
            Reflect.deleteProperty(prototype, 'getAnimations');
        }
    });

    test('draws the history icons as decorative SVG without changing the pin control state', () => {
        setupHistory();
        sidebar._updateTaskHighlight('root');

        const pin = sidebar.querySelector('[data-pin-task="pinned"]');
        expect(pin.getAttribute('aria-pressed')).toBe('true');
        expect(pin.querySelector('svg').getAttribute('aria-hidden')).toBe('true');
        expect(sidebar.querySelector('.sb-task-row[aria-current="true"] svg.sb-history-task-icon')).not.toBeNull();
        expect(sidebar.querySelector('.sb-task-row[data-task_id="older"] svg.sb-history-task-icon')).not.toBeNull();
        expect(sidebar.querySelector('.sb-history-subtask svg.sb-history-icon')).not.toBeNull();

        sidebar.querySelector('[data-task-view="workspace"]').click();
        const summary = sidebar.querySelector('.sb-task-group.is-workspace > summary');
        expect(summary.querySelectorAll('svg')).toHaveLength(2);
        expect(summary.querySelector('svg.sb-workspace-icon .sb-folder-closed')).not.toBeNull();
        expect(summary.querySelector('svg.sb-workspace-icon .sb-folder-open')).not.toBeNull();
        // 展开/收起箭头与日期分组标题同源
        expect(summary.querySelector('.sb-workspace-chevron svg')).not.toBeNull();
    });

    test('shows the same activity time or date in both views', () => {
        setupHistory();
        const stamp = (id: string) => sidebar.querySelector(`[data-task_id="${id}"] .sb-task-time`)?.textContent;
        const today = new Date(ts(1)).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
        const earlier = new Date(ts(2_100)).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });

        expect(stamp('root')).toBe(today);
        expect(stamp('older')).toBe(earlier);
        sidebar.querySelector('[data-task-view="workspace"]').click();
        expect(stamp('root')).toBe(today);
        // 没折叠记录时只默认展开第一个工作空间（这个用例里是 OpenDesk），其余靠点击展开
        sidebar.querySelector('[data-group-id="workspace:/projects/Other"] summary').click();
        expect(stamp('older')).toBe(earlier);
    });

    test('places the pin before the timestamp on both pinned and regular tasks', () => {
        setupHistory();
        delete sidebar.taskList.find((task: { task_id: string }) => task.task_id === 'older').updated_at;
        sidebar.reloadTaskList();
        for (const id of ['pinned', 'root', 'older']) {
            const row = sidebar.querySelector(`.sb-task-row[data-task_id="${id}"]`);
            const meta = row.querySelector('.sb-task-meta');
            // 时间必须是 meta 区的最后一个元素：它靠 --sb-task-time-column 定宽右对齐，
            // 后面再挂任何东西都会把时间挤出右边缘、各行时间不再共线。
            const timestamp = meta.lastElementChild;
            expect(timestamp?.classList.contains('sb-task-time')).toBe(true);
            // 钉子仍排在三点的前面（中间的归档按钮见下方用例）
            const pin = row.querySelector('[data-pin-task]');
            const more = row.querySelector('[data-task-menu]');
            expect([...meta.children].indexOf(pin)).toBeLessThan([...meta.children].indexOf(more));
            if (id === 'older') expect(timestamp.textContent).toBe('');
        }
    });

    test('groups the browser indicator with the pin and timestamp so it uses the tighter meta gap', () => {
        setupHistory();
        sidebar._browserActiveTaskIds.add('root');
        sidebar.reloadTaskList();
        const row = sidebar.querySelector('.sb-task-row[data-task_id="root"]');
        const meta = row.querySelector('.sb-task-meta');
        const globe = meta.querySelector('.sidebar-browser-icon');
        expect(globe).not.toBeNull();
        // 留在 .sb-task-row-main 里就会吃到行内 9px gap，图标之间显得空旷
        expect(globe.parentElement).toBe(meta);
        // 多选态下 showActions 为 false、置顶按钮整个不渲染，直接 previousElementSibling 会 null 解引用
        const pin = meta.querySelector('[data-pin-task]');
        expect(pin).not.toBeNull();
        expect(pin.previousElementSibling).toBe(globe);
    });

    test('renders a more-actions button right after the archive button that opens the same menu as right-click', () => {
        setupHistory();
        const row = sidebar.querySelector('.sb-task-row[data-task_id="root"]');
        const meta = row.querySelector('.sb-task-meta');
        const pin = meta.querySelector('[data-pin-task]');
        const more = row.querySelector('[data-task-menu]');

        // 需求：归档位于钉子和三点之间，且都在 meta 区里（与时间同一行、同一套 gap）
        expect(more).not.toBeNull();
        expect(more.parentElement).toBe(meta);
        const archive = meta.querySelector('[data-archive-task="root"]');
        expect(pin.nextElementSibling).toBe(archive);
        expect(archive.nextElementSibling).toBe(more);
        // 入口要能被读屏和键盘识别：这是该行唯一不依赖右键的菜单入口
        expect(more.getAttribute('aria-haspopup')).toBe('menu');
        expect(more.getAttribute('aria-label')).toBeTruthy();

        // 点它必须弹出与右键同一份菜单（同一 id、同样的条目）
        more.click();
        const menu = document.querySelector('#task-context-menu');
        expect(menu).not.toBeNull();
        const labels = [...menu.querySelectorAll('.ctx-item')].map((n) => n.textContent.trim());
        expect(labels).toContain('置顶任务');
        expect(labels).toContain('重命名');
    });

    test('keeps completion unread until opened, persists the read state, and shows a new completion as unread', () => {
        setupHistory();
        const taskList = sidebar.taskList;
        const root = taskList[0];
        root.task_status = 'stopped';
        root.completion_status = null;
        root.stop_requested_by_user = false;
        root.finished_successfully = true;
        root.finished_at = ts(1);
        sidebar.reloadTaskList();
        const row = () => sidebar.querySelector('.sb-task-row[data-task_id="root"]');
        expect(row().querySelector('.sb-history-task-icon')).not.toBeNull();

        root.finished_at = ts(-1);
        sidebar.reloadTaskList();
        expect(row().querySelector('.is-unread')).not.toBeNull();
        sidebar._updateTaskHighlight('root', { openedAt: Date.parse(root.finished_at) + 1 });
        expect(row().querySelector('.sb-history-task-icon')).not.toBeNull();

        sidebar.remove();
        sidebar = document.createElement('main-sidebar');
        document.body.appendChild(sidebar);
        sidebar.taskList = taskList;
        sidebar.reloadTaskList();
        expect(row().querySelector('.sb-history-task-icon')).not.toBeNull();

        root.finished_at = ts(-2);
        sidebar.reloadTaskList();
        expect(row().querySelector('.is-unread')).not.toBeNull();

        jest.setSystemTime(new Date(ts(-3)));
        sidebar.remove();
        sidebar = document.createElement('main-sidebar');
        document.body.appendChild(sidebar);
        sidebar.taskList = taskList;
        sidebar.reloadTaskList();
        expect(row().querySelector('.is-unread')).not.toBeNull();
    });

    test('keeps a completion unread when the task is already open until the user opens it again', () => {
        setupHistory();
        const root = sidebar.taskList[0];
        root.task_status = 'running';
        sidebar._updateTaskHighlight('root');
        root.task_status = 'completed';
        root.finished_at = ts(-1);
        sidebar.reloadTaskList();
        const row = () => sidebar.querySelector('.sb-task-row[data-task_id="root"]');
        expect(row().querySelector('.is-unread')).not.toBeNull();
        sidebar._updateTaskHighlight();
        expect(row().querySelector('.is-unread')).not.toBeNull();
        sidebar._updateTaskHighlight('root', { openedAt: Date.parse(root.finished_at) + 1 });
        expect(row().querySelector('.sb-history-task-icon')).not.toBeNull();
    });

    test('keeps a background reply unread until a foreground open, even while its task view is cached', () => {
        setupHistory();
        const cachedView = document.createElement('task-view');
        cachedView.setAttribute('task_id', 'root');
        cachedView.setAttribute('data-task-view-cached', '1');
        document.body.appendChild(cachedView);
        const root = sidebar.taskList[0];
        root.task_status = 'running';
        sidebar._updateTaskHighlight('root', { openedAt: Date.now() });
        cachedView.style.display = 'none';
        sidebar._updateTaskHighlight('older');

        root.task_status = 'stopped';
        root.finished_successfully = true;
        root.finished_at = ts(-1);
        jest.setSystemTime(new Date(ts(-2)));
        sidebar.reloadTaskList();
        const row = () => sidebar.querySelector('.sb-task-row[data-task_id="root"]');
        expect(cachedView.isConnected).toBe(true);
        expect(row().querySelector('.is-unread')).not.toBeNull();
        row().click();
        expect(window.globalControlAPI.openTask).toHaveBeenCalledWith('root');
        expect(row().querySelector('.is-unread')).not.toBeNull();

        cachedView.style.display = '';
        sidebar._updateTaskHighlight('root', { openedAt: Date.now() });
        expect(row().querySelector('.sb-history-task-icon')).not.toBeNull();
    });

    test('a delayed highlight from an earlier open cannot mark a newer background completion as read', () => {
        setupHistory();
        const root = sidebar.taskList[0];
        root.task_status = 'running';
        const openedAt = Date.now();
        sidebar._updateTaskHighlight('root');
        sidebar._updateTaskHighlight('older');

        root.task_status = 'stopped';
        root.completion_status = null;
        root.finished_successfully = true;
        root.finished_at = ts(-1);
        sidebar.reloadTaskList();
        const row = () => sidebar.querySelector('.sb-task-row[data-task_id="root"]');
        expect(row().querySelector('.is-unread')).not.toBeNull();
        sidebar._updateTaskHighlight('root', { revealCurrentTask: true, openedAt });
        expect(row().querySelector('.is-unread')).not.toBeNull();

        sidebar._updateTaskHighlight('root', { revealCurrentTask: true, openedAt: Date.parse(root.finished_at) + 1 });
        expect(row().querySelector('.sb-history-task-icon')).not.toBeNull();
    });

    test('shows an unread question until the user opens it and shows a new question as unread', () => {
        setupHistory();
        const taskList = sidebar.taskList;
        const root = taskList[0];
        root.task_status = 'stopped';
        root.waiting_for_reply = true;
        root.finished_successfully = false;
        root.finished_at = ts(-1);
        sidebar.reloadTaskList();
        const row = () => sidebar.querySelector('.sb-task-row[data-task_id="root"]');
        const question = () => row().querySelector('.sb-task-result.is-question');
        expect(question()?.getAttribute('aria-label')).toBe('需补充信息');
        expect(row().querySelector('.is-unread, .is-failed')).toBeNull();

        sidebar._updateTaskHighlight('root', { openedAt: Date.now() });
        expect(question()).not.toBeNull();
        jest.setSystemTime(new Date(ts(-2)));
        sidebar._updateTaskHighlight('root', { openedAt: Date.now() });
        expect(question()).toBeNull();
        expect(row().querySelector('.sb-history-task-icon')).not.toBeNull();

        sidebar.remove();
        sidebar = document.createElement('main-sidebar');
        document.body.appendChild(sidebar);
        sidebar.taskList = taskList;
        sidebar.reloadTaskList();
        expect(question()).toBeNull();

        root.finished_at = ts(-3);
        sidebar.reloadTaskList();
        expect(question()).not.toBeNull();
    });

    test('keeps manual stops, unfinished tasks, and failed tasks distinct from unread completions', () => {
        setupHistory();
        const root = sidebar.taskList[0];
        const icon = (selector: string) => sidebar.querySelector(`.sb-task-row[data-task_id="root"] ${selector}`);
        root.task_status = 'stopped';
        root.completion_status = null;
        sidebar.reloadTaskList();
        expect(icon('.is-unread')).toBeNull();

        root.finished_at = ts(-1);
        root.completion_status = 'success';
        root.finished_successfully = false;
        root.stop_requested_by_user = true;
        sidebar.reloadTaskList();
        expect(icon('.is-unread')).toBeNull();

        root.stop_requested_by_user = false;
        sidebar.reloadTaskList();
        expect(icon('.is-unread')).toBeNull();
        root.task_status = 'failed';
        sidebar.reloadTaskList();
        expect(icon('.is-failed')).not.toBeNull();
        expect(icon('.is-unread')).toBeNull();
    });

    test('keeps a previously saved subtask accessible by pinning its workspace task', async () => {
        // 主进程启动时任务表已完整，迁移时即可把子任务收敛到根任务。
        // 重置替身状态：beforeEach 里创建的首个 sidebar 已跑过一次迁移。
        mainProcessView.reset();
        mainProcessView.parentById = new Map([
            ['root', undefined],
            ['child', 'root']
        ]);
        storage.set('od_favorited_tasks', JSON.stringify(['child']));
        sidebar.remove();
        sidebar = document.createElement('main-sidebar');
        document.body.appendChild(sidebar);
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;

        expect(sidebar.querySelector('[data-group-id="pinned"] [data-task_id="root"]')).not.toBeNull();
        // 旧数据里的子任务 id 已收敛为根任务，且旧键被清除
        expect(mainProcessView.favorited_tasks).toEqual(['root']);
        expect(storage.get('od_favorited_tasks')).toBeUndefined();
        sidebar._updateTaskHighlight('root');
        expect(sidebar.querySelector('[data-task_id="child"].sb-history-subtask')).not.toBeNull();
    });

    test('shows and clears the tool confirmation status on a subtask row', () => {
        setupHistory();
        sidebar.taskList.find((task: any) => task.task_id === 'child').task_status = 'running';
        sidebar._updateTaskHighlight('root');
        const childRow = () => sidebar.querySelector('.sb-history-subtask[data-task_id="child"]');
        const publishWaiting = (waiting: boolean) =>
            document.dispatchEvent(new CustomEvent('task-waiting-state', { detail: { taskId: 'child', waiting } }));

        publishWaiting(true);
        expect(childRow().textContent).toContain('等待确认');
        publishWaiting(false);
        expect(childRow().textContent).not.toContain('等待确认');
        expect(childRow().textContent).toContain('运行中');
    });

    test('opens a root task from an independent native button beside the pin control', () => {
        setupHistory();
        const row = sidebar.querySelector('.sb-task-row[data-task_id="root"]');
        const open = row.querySelector('button.sb-task-name');
        const pin = row.querySelector('button[data-pin-task]');
        expect(open.type).toBe('button');
        expect(open.hasAttribute('tabindex')).toBe(false);
        open.click();
        expect((window as any).globalControlAPI.openTask).toHaveBeenCalledWith('root');
        pin.click();
        expect((window as any).globalControlAPI.openTask).toHaveBeenCalledTimes(1);
    });

    test('clears the selected task when navigation opens a built-in non-task page', () => {
        setupHistory();
        sidebar._updateTaskHighlight('root');
        window.dispatchEvent(new CustomEvent('od-view-changed', { detail: { view: 'setting' } }));
        expect(sidebar.currentTaskId).toBeNull();
        expect(sidebar.querySelector('.sb-task-row[aria-current]')).toBeNull();
    });

    test('does not reopen a task deleted while the recent menu was open', () => {
        setupHistory();
        sidebar.querySelector('#sb-collapsed-chat').click();
        const item = sidebar.querySelector('#recent-tasks-menu [data-task-id="root"]');
        expect(item).not.toBeNull();
        sidebar.taskList = sidebar.taskList.filter((task: any) => task.task_id !== 'root' && task.parent_id !== 'root');
        sidebar.reloadTaskList();
        item.click();
        expect((window as any).globalControlAPI.openTask).not.toHaveBeenCalled();
    });

    test('shows the reply and stop states consistently in the collapsed menu and badge', () => {
        sidebar.taskList = [
            {
                task_id: 'question',
                task_name: 'Need clarification',
                task_status: 'stopped',
                waiting_for_reply: true,
                finished_successfully: false,
                finished_at: ts(1)
            },
            {
                task_id: 'stopped',
                task_name: 'Stopped',
                task_status: 'stopped',
                stop_requested_by_user: true,
                completion_status: 'success',
                finished_at: ts(0)
            }
        ];
        // 把「已读到」的水位线推到这两个任务完成之前，两个任务都算未读结果
        sidebar._trackCompletionsSince = Date.parse(ts(2));
        sidebar.reloadTaskList();
        const chat = sidebar.querySelector('#sb-collapsed-chat');
        expect(chat.querySelector('.sb-chat-badge').textContent).toBe('?');
        chat.click();
        const menu = sidebar.querySelector('#recent-tasks-menu');
        expect(menu.querySelector('[data-task-id="question"] [aria-label="需补充信息"]')).not.toBeNull();
        // 已停止在任务历史里回落普通气泡图标，菜单保持同一套视觉语言
        expect(menu.querySelector('[data-task-id="stopped"] .sb-history-icon.sb-history-task-icon')).not.toBeNull();
        expect(menu.querySelector('[data-task-id="stopped"] [aria-label]')).toBeNull();
    });

    test('drops the question badge once the user has read the reply', () => {
        sidebar.taskList = [
            {
                task_id: 'question',
                task_name: 'Need clarification',
                task_status: 'stopped',
                waiting_for_reply: true,
                finished_successfully: false,
                finished_at: ts(1)
            }
        ];
        // 水位线推到完成之前：这条提问算未读结果
        sidebar._trackCompletionsSince = Date.parse(ts(2));
        sidebar.reloadTaskList();
        const badge = () => sidebar.querySelector('#sb-collapsed-chat .sb-chat-badge');
        expect(badge().classList.contains('sb-chat-badge-show')).toBe(true);
        expect(badge().textContent).toBe('?');

        // 点开后行图标回落成普通气泡，同一口径下角标不能再挂着问号
        sidebar._updateTaskHighlight('question', { openedAt: Date.parse(ts(1)) + 1 });
        expect(sidebar.querySelector('.sb-task-row[data-task_id="question"] .is-question')).toBeNull();
        expect(badge().classList.contains('sb-chat-badge-show')).toBe(false);
    });

    test('collapsed menu renders the same status icon as the task history row', () => {
        sidebar.taskList = [
            { task_id: 'running', task_name: 'Running', task_status: 'running', finished_at: ts(1) },
            {
                task_id: 'question',
                task_name: 'Question',
                task_status: 'stopped',
                waiting_for_reply: true,
                finished_successfully: false,
                finished_at: ts(2)
            },
            { task_id: 'failed', task_name: 'Failed', task_status: 'failed', finished_at: ts(3) },
            { task_id: 'done', task_name: 'Done', completion_status: 'success', finished_at: ts(4) }
        ];
        sidebar._trackCompletionsSince = Date.parse(ts(5));
        sidebar.reloadTaskList();
        sidebar.querySelector('#sb-collapsed-chat').click();
        const menu = sidebar.querySelector('#recent-tasks-menu');
        const iconOf = (container: any, id: string) =>
            container.querySelector(
                `[data-task_id="${id}"] .sb-task-result, [data-task_id="${id}"] .sb-running-spinner`
            );
        const menuIconOf = (root: any, id: string) =>
            root.querySelector(`[data-task-id="${id}"] .sb-task-result, [data-task-id="${id}"] .sb-running-spinner`);

        for (const id of ['running', 'question', 'failed', 'done']) {
            const rowIcon = iconOf(sidebar, id);
            const menuIcon = menuIconOf(menu, id);
            expect(rowIcon).not.toBeNull();
            expect(menuIcon).not.toBeNull();
            // 同一个状态在两个入口使用相同图标：同一元素类型 + 同一组状态类
            expect(menuIcon.tagName).toBe(rowIcon.tagName);
            expect(menuIcon.classList.contains('sb-running-spinner')).toBe(
                rowIcon.classList.contains('sb-running-spinner')
            );
            for (const stateClass of ['is-question', 'is-failed', 'is-unread']) {
                expect(menuIcon.classList.contains(stateClass)).toBe(rowIcon.classList.contains(stateClass));
            }
        }
        // 运行中只画一个圆环：不再嵌一层 SVG 圆圈
        expect(menu.querySelector('[data-task-id="running"] .sb-running-spinner svg')).toBeNull();
        expect(sidebar.querySelector('.sb-task-row[data-task_id="running"] .sb-running-spinner svg')).toBeNull();
    });

    test('the task history header no longer shows the running-count badge', () => {
        sidebar.taskList = [{ task_id: 'running', task_name: 'Running', task_status: 'running', finished_at: ts(1) }];
        sidebar.reloadTaskList();
        expect(sidebar.querySelector('.sb-task-list-header .sb-running-spinner')).toBeNull();
        expect(sidebar.querySelector('[data-running-task-shortcut]')).toBeNull();
        expect(sidebar.querySelector('.sb-running-task-shortcut')).toBeNull();
    });

    test('keeps the current branch rendered when it crosses a pagination boundary on refresh', () => {
        sidebar.taskList = Array.from({ length: 100 }, (_, i) => ({
            task_id: 'item-' + i,
            task_name: 'Task ' + i,
            updated_at: ts(i)
        }));
        sidebar.taskList.push({ task_id: 'child', task_name: 'Child', parent_id: 'item-89' });
        const currentRow = () => sidebar.querySelector('.sb-history-subtask[data-task_id="child"]');

        sidebar._updateTaskHighlight('child', { revealCurrentTask: true });
        expect(currentRow()).not.toBeNull();
        sidebar.taskList.unshift({ task_id: 'new', task_name: 'New task', updated_at: ts(-1) });
        sidebar.reloadTaskList();
        expect(currentRow()?.getAttribute('aria-current')).toBe('true');
    });

    test('restores the newest tasks after leaving a task that was revealed on a deep page', () => {
        sidebar.taskList = Array.from({ length: 100 }, (_, i) => ({
            task_id: 'item-' + i,
            task_name: 'Task ' + i,
            updated_at: ts(i)
        }));
        const row = (id: string) => sidebar.querySelector(`.sb-task-row[data-task_id="${id}"]`);

        sidebar._updateTaskHighlight('item-95', { revealCurrentTask: true });
        expect(row('item-95')).not.toBeNull();
        expect(sidebar.querySelector('.sb-load-previous').textContent).toContain('加载更新的任务');

        sidebar.taskList.unshift({ task_id: 'new', task_name: 'New task', updated_at: ts(-1) });
        sidebar._updateTaskHighlight(null);
        expect(row('new')).not.toBeNull();
        expect(row('item-0')).not.toBeNull();
        expect(sidebar.querySelector('.sb-load-previous')).toBeNull();
    });

    test('toggles a workspace group in place with a height transition without rebuilding the list', () => {
        setupHistory();
        sidebar.querySelector('[data-task-view="workspace"]').click();
        const group = () => sidebar.querySelector('[data-group-id="workspace:/projects/Other"]');
        // 没有折叠记录时只默认展开第一个工作空间，这个分组是收起的
        expect(group().hasAttribute('open')).toBe(false);
        const summary = group().querySelector('summary');
        // 记录点击前的节点身份：就地动画不能替换 summary 节点（整树重渲染会换掉它）
        const originalSummary = summary;

        summary.click();
        expect(group().hasAttribute('open')).toBe(true);
        expect(group().querySelector('summary')).toBe(originalSummary);
        const body = group().querySelector('.sb-task-group-body');
        expect(body).not.toBeNull();
        expect(group().querySelectorAll('.sb-task-row')).toHaveLength(1);
        // 展开/收起都走 _playHeightTransition：动画结束（无 transition 时同步收尾）
        // 后 is-animating 与内联高度都必须被清掉，不能留下悬空的固定高度。
        // 这里断言内联 style 属性里没有 height，而不是比 style.height：读取未声明属性
        // 的结果取决于 DOM 实现（linkedom 返回 ''，另一些实现返回 undefined），
        // 与文件里其余三处「不残留内联高度」的检查保持同一种写法
        expect(body.classList.contains('is-animating')).toBe(false);
        expect(body.getAttribute('style') ?? '').not.toContain('height');

        group().querySelector('summary').click();
        expect(group().hasAttribute('open')).toBe(false);
        // 收起后 body 不保留在 DOM 上（工作空间可能有几十行，不常驻）
        expect(group().querySelector('.sb-task-group-body')).toBeNull();
        expect(collapsedWorkspaceGroups().has('workspace:/projects/Other')).toBe(true);
    });

    test('workspace expansion animates its body instead of swapping it in instantly', () => {
        // 动画本体依赖真实浏览器的 getAnimations/getBoundingClientRect，
        // 这里用替身确认「先从 0 高度起播」这条时序真的执行了：
        // 若像以前那样直接重建 DOM，就根本不会有 height 起点与 is-animating 中间态。
        const prototype = HTMLElement.prototype;
        const originalGetAnimations = Object.getOwnPropertyDescriptor(prototype, 'getAnimations');
        const seen: { height: string; animating: boolean }[] = [];
        const originalRect = prototype.getBoundingClientRect;
        prototype.getBoundingClientRect = function () {
            seen.push({ height: this.style.height, animating: this.classList.contains('is-animating') });
            return originalRect.call(this);
        };
        Object.defineProperty(prototype, 'getAnimations', {
            configurable: true,
            value: function () {
                return [{ playState: 'running', finished: new Promise<void>(() => {}) }];
            }
        });
        try {
            setupHistory();
            sidebar.querySelector('[data-task-view="workspace"]').click();
            seen.length = 0;
            sidebar.querySelector('[data-group-id="workspace:/projects/Other"] summary').click();
            // 起播前必须先把高度写成 0px（否则会从 auto 直接跳到目标高度，没有过渡）
            expect(seen.some((entry) => entry.height === '0px')).toBe(true);
            const body = sidebar.querySelector('[data-group-id="workspace:/projects/Other"] .sb-task-group-body');
            expect(body.classList.contains('is-animating')).toBe(true);
        } finally {
            prototype.getBoundingClientRect = originalRect;
            if (originalGetAnimations) Object.defineProperty(prototype, 'getAnimations', originalGetAnimations);
            else Reflect.deleteProperty(prototype, 'getAnimations');
        }
    });

    test('binds load-more inside a workspace body inserted by in-place expansion', () => {
        setupHistory();
        sidebar.taskList.push(
            ...Array.from({ length: 65 }, (_, i) => ({
                task_id: `other-${i}`,
                task_name: `Other ${i}`,
                workspace: '/projects/Other',
                updated_at: ts(10 + i)
            }))
        );
        sidebar.reloadTaskList();
        sidebar.querySelector('[data-task-view="workspace"]').click();
        const group = () => sidebar.querySelector('[data-group-id="workspace:/projects/Other"]');
        expect(group().querySelector('.sb-task-group-body')).toBeNull();
        group().querySelector('summary').click();
        // 就地插入的 body 必须补绑分页哨兵，否则「加载更多」点了没反应
        group().querySelector('.sb-load-more').click();
        expect(group().querySelectorAll('.sb-task-row')).toHaveLength(60);
    });

    test('can pin a task in a newly opened workspace without opening the task', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        sidebar.querySelector('[data-task-view="workspace"]').click();
        sidebar.querySelector('[data-group-id="workspace:/projects/Other"] summary').click();
        sidebar.querySelector('[data-pin-task="older"]').click();
        await sidebar._pinnedTasksToggleSettled();

        expect(window.globalControlAPI.openTask).not.toHaveBeenCalled();
        expect(mainProcessView.favorited_tasks).toContain('older');
    });

    test('reopening a workspace during its collapse keeps its body interactive', async () => {
        setupHistory();
        sidebar.querySelector('[data-task-view="workspace"]').click();
        const group = sidebar.querySelector('[data-group-id="workspace:/projects/OpenDesk"]');
        const summary = group.querySelector('summary');
        const body = group.querySelector('.sb-task-group-body');
        let finishCollapse!: () => void;
        const finished = new Promise<void>((resolve) => {
            finishCollapse = resolve;
        });
        body.getAnimations = () => [{ playState: 'running', finished }];

        summary.click();
        expect(body.hasAttribute('inert')).toBe(true);
        body.getAnimations = () => [];
        summary.click();
        finishCollapse();
        await finished;

        expect(group.hasAttribute('open')).toBe(true);
        expect(group.querySelector('.sb-task-group-body')).toBe(body);
        expect(body.hasAttribute('inert')).toBe(false);
    });

    test('disconnects pagination observers when their workspace body is removed', () => {
        setupHistory();
        sidebar.taskList.push(
            ...Array.from({ length: 40 }, (_, index) => ({
                task_id: `extra-${index}`,
                task_name: `Extra ${index}`,
                workspace: '/projects/Other',
                updated_at: ts(2_200 + index)
            }))
        );
        const originalObserver = window.IntersectionObserver;
        const disconnect = jest.fn();
        window.IntersectionObserver = class {
            observe() {}
            disconnect = disconnect;
        } as unknown as typeof IntersectionObserver;
        try {
            sidebar.querySelector('[data-task-view="workspace"]').click();
            const summary = sidebar.querySelector('[data-group-id="workspace:/projects/Other"] summary');
            summary.click();
            expect(disconnect).not.toHaveBeenCalled();
            summary.click();
            expect(disconnect).toHaveBeenCalledTimes(1);
        } finally {
            window.IntersectionObserver = originalObserver;
        }
    });

    test('keeps separately expanded workspaces open across refreshes', () => {
        setupHistory();
        sidebar.querySelector('[data-task-view="workspace"]').click();
        const other = () => sidebar.querySelector('[data-group-id="workspace:/projects/Other"]');
        const desk = () => sidebar.querySelector('[data-group-id="workspace:/projects/OpenDesk"]');
        // 没折叠记录时默认只展开第一个工作空间
        expect(desk().hasAttribute('open')).toBe(true);
        expect(other().hasAttribute('open')).toBe(false);
        other().querySelector('summary').click();
        sidebar.reloadTaskList();
        expect(desk().hasAttribute('open')).toBe(true);
        expect(other().hasAttribute('open')).toBe(true);
        desk().querySelector('summary').click();
        sidebar.reloadTaskList();
        expect(desk().hasAttribute('open')).toBe(false);
        expect(other().hasAttribute('open')).toBe(true);
    });

    test('renders workspace rows only on expansion and retains the loaded page after reopening', () => {
        setupHistory();
        sidebar.taskList.push(
            ...Array.from({ length: 65 }, (_, i) => ({
                task_id: `other-${i}`,
                task_name: `Other ${i}`,
                workspace: '/projects/Other',
                updated_at: ts(10 + i)
            }))
        );
        sidebar.reloadTaskList();
        sidebar.querySelector('[data-task-view="workspace"]').click();
        const group = () => sidebar.querySelector('[data-group-id="workspace:/projects/Other"]');
        expect(group().querySelector('.sb-task-group-body')).toBeNull();
        group().querySelector('summary').click();
        expect(group().querySelectorAll('.sb-task-row')).toHaveLength(30);
        const more = group().querySelector('.sb-load-more');
        const focus = jest.spyOn(HTMLElement.prototype, 'focus');
        try {
            more.click();
            expect(group().querySelectorAll('.sb-task-row')).toHaveLength(60);
            const focusedRow = group().querySelectorAll('.sb-task-row')[30];
            expect(focus.mock.contexts.at(-1)).toBe(focusedRow);
            const originalActiveElement = Object.getOwnPropertyDescriptor(document, 'activeElement');
            Object.defineProperty(document, 'activeElement', { configurable: true, value: focusedRow });
            try {
                sidebar.reloadTaskList();
                expect(focus.mock.contexts.at(-1)).toBe(group().querySelectorAll('.sb-task-row')[30]);
                expect(focus.mock.contexts.at(-1)).not.toBe(focusedRow);
            } finally {
                if (originalActiveElement) Object.defineProperty(document, 'activeElement', originalActiveElement);
                else Reflect.deleteProperty(document, 'activeElement');
            }
        } finally {
            focus.mockRestore();
        }
        group().querySelector('summary').click();
        expect(group().querySelector('.sb-task-group-body')).toBeNull();
        group().querySelector('summary').click();
        expect(group().querySelectorAll('.sb-task-row')).toHaveLength(60);
    });

    test('collapsed menu still reaches ordinary running tasks outside the loaded history page', () => {
        setupHistory();
        sidebar.taskList.push(
            ...Array.from({ length: 36 }, (_, i) => ({
                task_id: `recent-${i}`,
                task_name: `Recent ${i}`,
                updated_at: ts(2_200 + i)
            })),
            { task_id: 'running', task_name: 'Running', task_status: 'running', updated_at: ts(3_000) }
        );
        sidebar.reloadTaskList();
        expect(sidebar.querySelector('.sb-task-row[data-task_id="running"]')).toBeNull();
        sidebar.querySelector('#sb-collapsed-chat').click();
        const running = sidebar.querySelector('#recent-tasks-menu [data-task-id="running"]');
        expect(running).not.toBeNull();
        running.click();
        expect(sidebar.currentTaskId).toBe('running');
    });

    test('collapsed menu lists every running task without truncating, then fills up to ten', () => {
        setupHistory();
        sidebar.taskList.push(
            ...Array.from({ length: 12 }, (_, i) => ({
                task_id: `running-${i}`,
                task_name: `Running ${i}`,
                task_status: 'running',
                updated_at: ts(2_200 + i)
            }))
        );
        sidebar.reloadTaskList();
        sidebar.querySelector('#sb-collapsed-chat').click();
        const rows = [...sidebar.querySelectorAll('#recent-tasks-menu [data-task-id]')];
        // 运行中任务多于菜单上限时全部列出，不按 10 条截断
        expect(rows).toHaveLength(12);
        expect(rows.every((row) => row.getAttribute('data-task-id')!.startsWith('running-'))).toBe(true);

        // 运行中任务不足上限时，用最近任务补足到 10 条且不重复
        sidebar._dismissRecentTasksMenu();
        sidebar.taskList = sidebar.taskList.filter(
            (task: any) => task.task_status === 'running' && task.task_id === 'running-0'
        );
        sidebar.taskList.push(
            ...Array.from({ length: 20 }, (_, i) => ({
                task_id: `recent-${i}`,
                task_name: `Recent ${i}`,
                updated_at: ts(1_000 + i)
            }))
        );
        sidebar.reloadTaskList();
        sidebar.querySelector('#sb-collapsed-chat').click();
        const filled = [...sidebar.querySelectorAll('#recent-tasks-menu [data-task-id]')];
        expect(filled).toHaveLength(10);
        expect(filled[0].getAttribute('data-task-id')).toBe('running-0');
        expect(new Set(filled.map((row) => row.getAttribute('data-task-id'))).size).toBe(10);
    });

    test('collapsed menu refills from further history when recent tasks are themselves running', () => {
        // 运行中任务恰好是最新的 2 条：按 10-2=8 条去取最近任务时，前 2 条正是这两个
        // 运行中任务、被过滤后只剩 6 条普通任务。补位必须多取，才能凑满 10 条。
        sidebar.taskList = [
            { task_id: 'running-new', task_name: 'New', task_status: 'running', updated_at: ts(0) },
            { task_id: 'running-old', task_name: 'Old', task_status: 'running', updated_at: ts(1) },
            ...Array.from({ length: 20 }, (_, i) => ({
                task_id: `older-${i}`,
                task_name: `Older ${i}`,
                updated_at: ts(100 + i)
            }))
        ];
        sidebar.reloadTaskList();
        sidebar.querySelector('#sb-collapsed-chat').click();
        const rows = [...sidebar.querySelectorAll('#recent-tasks-menu [data-task-id]')];
        // 2 条运行中 + 8 条补位，凑满上限
        expect(rows).toHaveLength(10);
        expect(rows.slice(0, 2).map((row) => row.getAttribute('data-task-id'))).toEqual(['running-new', 'running-old']);
        expect(rows.filter((row) => row.getAttribute('data-task-id')!.startsWith('older-'))).toHaveLength(8);
    });

    test('subtask rows keep their own settled status icon instead of falling back to the bubble', () => {
        sidebar.taskList = [
            { task_id: 'root', task_name: 'Root', task_status: 'running', updated_at: ts(0) },
            { task_id: 'done', parent_id: 'root', task_name: 'Done', completion_status: 'success' },
            { task_id: 'halted', parent_id: 'root', task_name: 'Halted', task_status: 'stopped' },
            { task_id: 'pending', parent_id: 'root', task_name: 'Pending' }
        ];
        sidebar.currentTaskId = 'root';
        sidebar._trackCompletionsSince = Date.parse(ts(5));
        sidebar.reloadTaskList();
        const iconOf = (id: string) =>
            sidebar.querySelector(`.sb-history-subtask[data-task_id="${id}"] > svg.sb-history-icon`)!;
        // 子任务右侧已有状态文案，图标始终表达当前状态：完成对勾 / 停止方块 / 未开始空心圆
        for (const id of ['done', 'halted', 'pending']) {
            expect(iconOf(id)).not.toBeNull();
            expect(iconOf(id).classList.contains('sb-history-task-icon')).toBe(false);
        }
        expect(iconOf('done').querySelector('path[d="m5.5 12.5 4.2 4.2 8.8-9.4"]')).not.toBeNull();
        expect(iconOf('halted').querySelector('rect')).not.toBeNull();
        expect(iconOf('pending').querySelector('circle')).not.toBeNull();
    });

    test('selecting a task keeps the running spinners mounted so their animation never restarts', () => {
        sidebar.taskList = [
            { task_id: 'a', task_name: 'A', updated_at: ts(0) },
            { task_id: 'b', task_name: 'B', updated_at: ts(1) },
            { task_id: 'run', task_name: 'Run', task_status: 'running', updated_at: ts(2) }
        ];
        sidebar.reloadTaskList();
        const spinnerOf = () => sidebar.querySelector('.sb-task-row[data-task_id="run"] .sb-running-spinner');
        const before = spinnerOf();
        expect(before).not.toBeNull();

        sidebar._updateTaskHighlight('a');
        // 整树重建会换掉圆环节点，CSS 动画随之从头开始；就地同步必须复用同一节点
        expect(spinnerOf()).toBe(before);
        expect(sidebar.querySelector('.sb-task-row[data-task_id="a"]').classList.contains('is-current')).toBe(true);
        expect(sidebar.querySelector('.sb-task-row[data-task_id="a"]').getAttribute('aria-current')).toBe('true');
        expect(sidebar.querySelector('.sb-task-row[data-task_id="run"]').classList.contains('is-current')).toBe(false);
        expect(sidebar.querySelector('.sb-task-row[data-task_id="run"]').hasAttribute('aria-current')).toBe(false);

        // 再点第三个任务，仍复用同一个圆环节点
        sidebar._updateTaskHighlight('b');
        expect(spinnerOf()).toBe(before);
        expect(sidebar.querySelector('.sb-task-row[data-task_id="b"]').classList.contains('is-current')).toBe(true);
        expect(sidebar.querySelectorAll('.sb-history-card.is-current-branch')).toHaveLength(1);
        expect(
            sidebar
                .querySelector('.sb-task-row[data-task_id="b"]')
                .closest('.sb-history-card')
                .classList.contains('is-current-branch')
        ).toBe(true);
    });

    test('falls back to a full render when the selected task needs a new subtask branch', () => {
        sidebar.taskList = [
            { task_id: 'plain', task_name: 'Plain', updated_at: ts(0) },
            { task_id: 'parent', task_name: 'Parent', updated_at: ts(1) },
            { task_id: 'child', parent_id: 'parent', task_name: 'Child', completion_status: 'success' }
        ];
        sidebar.reloadTaskList();
        expect(sidebar.querySelector('.sb-history-subtask')).toBeNull();

        // 选中带子任务的根任务必须展开分支，此时不能走就地同步
        sidebar._updateTaskHighlight('parent');
        expect(sidebar.querySelector('.sb-history-subtask[data-task_id="child"]')).not.toBeNull();
        expect(sidebar.querySelector('.sb-task-row[data-task_id="parent"]').classList.contains('is-current')).toBe(
            true
        );
    });

    test('keeps page state consistent when the highlight is synced in place', () => {
        // 100 条任务：先定位到第 90 条，让它落到第 4 页
        sidebar.taskList = Array.from({ length: 100 }, (_, i) => ({
            task_id: 'item-' + i,
            task_name: 'Task ' + i,
            updated_at: ts(i)
        }));
        sidebar.taskList.push({ task_id: 'running', task_name: 'Running', task_status: 'running', updated_at: ts(-1) });
        sidebar._updateTaskHighlight('item-90', { revealCurrentTask: true });
        const pageBefore = sidebar._groupPages.get('earlier') ?? sidebar._groupPages.get('today');
        expect(pageBefore.start).toBeGreaterThan(0);
        expect(sidebar.querySelector('.sb-task-row[data-task_id="item-90"]')).not.toBeNull();

        // 就地同步选中另一条已渲染的任务：DOM 不重建，分页状态必须保持
        const spinnerBefore = sidebar.querySelector('.sb-task-row[data-task_id="running"] .sb-running-spinner');
        sidebar._updateTaskHighlight('item-95');
        expect(sidebar.querySelector('.sb-task-row[data-task_id="running"] .sb-running-spinner')).toBe(spinnerBefore);
        const pageAfter = sidebar._groupPages.get('earlier') ?? sidebar._groupPages.get('today');
        expect(pageAfter.start).toBe(pageBefore.start);
        expect(sidebar.querySelector('.sb-task-row[data-task_id="item-95"]').classList.contains('is-current')).toBe(
            true
        );
    });

    test('任务历史的滚动容器是 #task-list-container 内的 .sb-task-groups', () => {
        // 滚动条规则写的是 `#task-list-container .sb-task-groups::-webkit-scrollbar`（见 custom.css
        // 「窄滚动条」块）。.sb-task-groups 是 reloadTaskList 动态生成的，一旦被移到容器外或改 class，
        // 规则就静默失效、滚动条回退成系统默认粗样式（带上下箭头），而纯 CSS 文本断言抓不到这种漂移。
        setupHistory();
        const container = sidebar.querySelector('#task-list-container');
        expect(container).not.toBeNull();

        const scoped = sidebar.querySelectorAll('#task-list-container .sb-task-groups');
        expect(scoped).toHaveLength(1);
        // 容器自身不滚动，滚动交给 .sb-task-groups；全页面也不该出现容器外的第二个 .sb-task-groups
        expect(container.querySelectorAll('.sb-task-groups')).toHaveLength(1);
        expect(sidebar.querySelectorAll('.sb-task-groups')).toHaveLength(1);
        // 标题栏与滚动区是同级兄弟：滚动条只挂在滚动区上，标题区不该跟着出现滚动条
        expect(container.querySelector('.sb-task-list-header')?.parentElement).toBe(container);
        expect(scoped[0].parentElement).toBe(container);
    });

    test('冷启动即折叠时缓存为空，展开后必须补测出列宽', () => {
        // 折叠状态持久化在 localStorage 里，若关掉 App 时侧边栏是收起的，重启后
        // 首次渲染就发生在 display:none 的容器里，测量恒为 0、缓存始终为空。
        // 展开时若不补测，就会一直用兜底 2.8em，置顶按钮不再共线（Electron 实测
        // pin 左边缘散成 174.37/180.23/192）。
        setupHistory();
        const container = sidebar.querySelector('#task-list-container');

        // 冷启动折叠：量不出宽度，缓存保持为空、变量也不写
        const restoreCollapsed = stubTimeProbe(() => 0);
        try {
            sidebar.setAttribute('data-collapsed', '');
            sidebar.reloadTaskList();
            expect(sidebar._timeColumnCache).toBeNull();
            // 部分 LinkeDOM 版本对未设置的 CSS 属性返回 undefined。
            expect(container.style.getPropertyValue('--sb-task-time-column') ?? '').toBe('');
        } finally {
            restoreCollapsed();
        }

        // 展开：attributeChangedCallback 必须补测一次
        const restoreExpanded = stubTimeProbe(() => 46.2);
        try {
            sidebar.removeAttribute('data-collapsed');
            expect(container.style.getPropertyValue('--sb-task-time-column')).toBe('50px');
            expect(sidebar._timeColumnCache).toEqual({ locale: sidebar._timeLocale, width: 50 });
        } finally {
            restoreExpanded();
        }
    });

    test.each([
        ['zh-CN', 'en-US'],
        ['en-US', 'zh-CN']
    ])('renders and measures app locale %s with an Intl default of %s', (appLocale, systemLocale) => {
        const nativeFormat = Date.prototype.toLocaleTimeString;
        const format = jest.spyOn(Date.prototype, 'toLocaleTimeString').mockImplementation(function (
            this: Date,
            locales,
            options
        ) {
            const locale = !locales || (Array.isArray(locales) && !locales.length) ? systemLocale : locales;
            return nativeFormat.call(this, locale, options);
        });
        const restore = stubTimeProbe(() => 46.2);
        try {
            notifyRendererSettingChanged({ locale: appLocale });
            setupHistory();

            const date = new Date(ts(1));
            const options = { hour: '2-digit', minute: '2-digit' } as const;
            const today = sidebar.querySelector('[data-task_id="root"] .sb-task-time').textContent;
            expect(today).toBe(date.toLocaleTimeString(appLocale, options));
            expect(today).not.toBe(date.toLocaleTimeString(undefined, options));
            expect(sidebar._timeColumnCache?.locale).toBe(appLocale);
        } finally {
            restore();
            format.mockRestore();
        }
    });

    test('uses the loaded sidebar language before the shared setting is initialized', async () => {
        notifyRendererSettingChanged({});
        const setting = Promise.resolve({ locale: 'en-US', resolved_locale: 'en-US' });
        (window as any).settingAPI = { loadSettingObject: () => setting };
        const restore = stubTimeProbe(() => 46.2);
        try {
            sidebar = document.createElement('main-sidebar');
            document.body.replaceChildren(sidebar);
            setupHistory();
            await setting;

            expect(sidebar.querySelector('.sb-history-heading .sb-history-title').textContent).toBe('Task history');
            expect(sidebar.querySelector('[data-task_id="root"] .sb-task-time').textContent).toBe(
                new Date(ts(1)).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
            );
            expect(sidebar._timeColumnCache?.locale).toBe('en-US');
        } finally {
            delete (window as any).settingAPI;
            restore();
        }
    });

    test('keeps historical dates numeric when a language pack requests a named-month calendar', () => {
        const locale = 'en-US-u-ca-hebrew';
        (window as any).localeAPI = {
            getLocalePacks: () => ({ availableLocales: [locale], incrementsByTag: {}, fallbackByTag: {} })
        };
        try {
            notifyRendererSettingChanged({ locale });
            setupHistory();

            expect(sidebar.querySelector('[data-task_id="older"] .sb-task-time').textContent).toBe(
                new Date(ts(2_100)).toLocaleDateString(locale, {
                    calendar: 'gregory',
                    month: 'numeric',
                    day: 'numeric'
                })
            );
        } finally {
            delete (window as any).localeAPI;
        }
    });

    test('measures the Intl fallback when the sidebar starts with an unsupported pack locale', () => {
        const locale = 'xx-YY';
        (window as any).localeAPI = {
            getLocalePacks: () => ({ availableLocales: [locale], incrementsByTag: {}, fallbackByTag: {} })
        };
        const restore = stubTimeProbe(() => 42.3);
        try {
            notifyRendererSettingChanged({ locale });
            setupHistory();

            expect(sidebar.querySelector('[data-task_id="root"] .sb-task-time').textContent).toBe(
                new Date(ts(1)).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
            );
            expect(sidebar.querySelector('#task-list-container').style.getPropertyValue('--sb-task-time-column')).toBe(
                '46px'
            );
        } finally {
            delete (window as any).localeAPI;
            restore();
        }
    });

    test('reloads the effective locale after pack changes and unsubscribes when removed', async () => {
        let availableLocales = ['zh-CN', 'en-US', 'en-GB'];
        let resolvedLocale = 'zh-CN';
        const listeners = new Set<() => void>();
        const unsubscribe = jest.fn((callback: () => void) => listeners.delete(callback));
        const loadSettingObject = jest.fn(async () => ({ locale: 'auto', resolved_locale: resolvedLocale }));
        let notifySettingChanged: (setting: { locale: string }) => void = () => undefined;
        (window as any).settingAPI = {
            loadSettingObject,
            onSettingChanged: (callback: typeof notifySettingChanged) => {
                notifySettingChanged = callback;
                return () => undefined;
            }
        };
        (window as any).localeAPI = {
            getLocalePacks: () => ({ availableLocales, incrementsByTag: {}, fallbackByTag: {} }),
            onLocalePacksChanged: (callback: () => void) => {
                listeners.add(callback);
                return () => unsubscribe(callback);
            }
        };
        const restore = stubTimeProbe(() => 42.3);
        try {
            sidebar = document.createElement('main-sidebar');
            document.body.replaceChildren(sidebar);
            setupHistory();
            await Promise.resolve();
            // 只取标题片段：数量是本地化的独立节点，与本用例验证的语言切换无关
            const heading = () => sidebar.querySelector('.sb-history-heading .sb-history-title').textContent;
            expect(heading()).toBe('任务历史');

            resolvedLocale = 'en-GB';
            for (const listener of listeners) listener();
            await Promise.resolve();
            expect(heading()).toBe('Task history');
            expect(sidebar._timeColumnCache?.locale).toBe('en-GB');

            availableLocales = ['zh-CN', 'en-US'];
            resolvedLocale = 'zh-CN';
            for (const listener of listeners) listener();
            await Promise.resolve();
            expect(heading()).toBe('任务历史');
            expect(sidebar._timeColumnCache?.locale).toBe('zh-CN');

            for (const listener of listeners) listener();
            notifySettingChanged({ locale: 'en-US' });
            await Promise.resolve();
            expect(heading()).toBe('Task history');
            expect(sidebar._timeColumnCache?.locale).toBe('en-US');

            sidebar.remove();
            expect(unsubscribe).toHaveBeenCalledTimes(1);
            expect(listeners.size).toBe(0);
        } finally {
            delete (window as any).settingAPI;
            delete (window as any).localeAPI;
            restore();
        }
    });

    test('remeasures after a font preset change and after the new font finishes loading', async () => {
        const fonts = Object.assign(document.createElement('div'), { ready: Promise.resolve() });
        Object.defineProperty(document, 'fonts', { value: fonts, configurable: true });
        let width = 44;
        const restore = stubTimeProbe(() => width);
        try {
            sidebar = document.createElement('main-sidebar');
            document.body.replaceChildren(sidebar);
            setupHistory();
            await fonts.ready;
            const column = () =>
                sidebar.querySelector('#task-list-container').style.getPropertyValue('--sb-task-time-column');
            expect(column()).toBe('47px');

            width = 45;
            document.documentElement.setAttribute('data-font-preset', 'lxgwwenkai');
            notifyFontPresetChanged?.([], {} as MutationObserver);
            expect(column()).toBe('48px');

            width = 47;
            fonts.dispatchEvent(new Event('loadingdone'));
            expect(column()).toBe('50px');

            width = 49;
            sidebar.remove();
            fonts.dispatchEvent(new Event('loadingdone'));
            expect(column()).toBe('50px');
        } finally {
            Reflect.deleteProperty(document, 'fonts');
            restore();
        }
    });

    test('时间列宽写在被测的 #task-list-container 上', () => {
        // CSS 用 min-inline-size: var(--sb-task-time-column, 2.8em) 消费该变量，
        // 写到别的节点上规则就读不到、静默退回兜底宽度
        setupHistory();
        const container = sidebar.querySelector('#task-list-container');
        const restore = stubTimeProbe(() => 46.2);
        try {
            sidebar.reloadTaskList();
            expect(container.style.getPropertyValue('--sb-task-time-column')).toBe('50px');
        } finally {
            restore();
        }
    });

    test('折叠态量不出宽度时保留上一次的有效值，展开后置顶按钮仍共线', () => {
        // 侧边栏折叠后 .sb-full-wrapper 是 display:none，子元素 rect 恒为 0（Electron 实测）。
        // 若把 0 当成有效结果清掉变量，展开后会退回兜底 2.8em：en-US/ko-KR 下各行时间宽度
        // 不一，置顶按钮左边缘从统一值散成 175/180/192 三种（实测）
        setupHistory();
        const container = sidebar.querySelector('#task-list-container');

        const restore = stubTimeProbe(() => 46.2);
        try {
            sidebar.reloadTaskList();
            expect(container.style.getPropertyValue('--sb-task-time-column')).toBe('50px');
        } finally {
            restore();
        }

        // 模拟折叠：探针 rect 恒为 0；换 locale 让缓存失效以确保真的走了测量分支
        const restoreCollapsed = stubTimeProbe(() => 0);
        try {
            // 换 locale：reloadTaskList 每次都会重新解析生效 locale 并在变化时写回，
            // 这里直接验证「locale 变了 → 缓存失效 → 重算」这条链路
            // 内置语言只有 zh-CN / en-US，未安装语言包时其他 tag 会被判定不可用、
            // 解析回 navigator 探测的 zh-CN，因此这里用内置的 en-US 来触发 locale 变化
            notifyRendererSettingChanged({ locale: 'en-US', resolved_locale: 'en-US' });
            sidebar.reloadTaskList();
            // 关键断言：不能被清成空串，否则展开后会退回兜底宽度
            expect(container.style.getPropertyValue('--sb-task-time-column')).toBe('50px');
        } finally {
            restoreCollapsed();
        }
    });

    test('列宽按 locale 缓存，任务列表频繁刷新时不重复强制布局', () => {
        // reloadTaskList 由任务列表更新订阅驱动，触发频繁；getBoundingClientRect 会强制
        // 同步布局，若不缓存就会在每次刷新时重复测量（10 次数字 + 3 次模板）
        setupHistory();
        const container = sidebar.querySelector('#task-list-container');
        let rectCalls = 0;
        const restore = stubTimeProbe(() => {
            rectCalls += 1;
            return 46.2;
        });
        try {
            sidebar.reloadTaskList();
            const afterFirst = rectCalls;
            expect(afterFirst).toBeGreaterThan(0);
            expect(container.style.getPropertyValue('--sb-task-time-column')).toBe('50px');

            // 同一 locale 连续刷新：走缓存，不再测量，但变量仍然写到容器上
            sidebar.reloadTaskList();
            sidebar.reloadTaskList();
            expect(rectCalls).toBe(afterFirst);
            expect(container.style.getPropertyValue('--sb-task-time-column')).toBe('50px');

            // 切换到另一种内置语言，验证缓存失效并重算。
            const beforeSwitch = rectCalls;
            notifyRendererSettingChanged({ locale: 'en-US' });
            sidebar.reloadTaskList();
            expect(sidebar._timeLocale).toBe('en-US');
            // 只比较本次切换的增量：绝对值受其他用例留下的调用次数影响
            expect(rectCalls - beforeSwitch).toBe(afterFirst);
        } finally {
            restore();
        }
    });

    test('日期分组标题左侧带分类图标，文字之后才是右向箭头', () => {
        // 分类图标在文字前（与工作空间文件夹图标同级），箭头在文字后（紧跟分类名）
        setupHistory();
        const chevrons = sidebar.querySelectorAll('.sb-date-title .sb-date-chevron');
        expect(chevrons).toHaveLength(3);
        for (const chevron of chevrons) {
            const label = chevron.previousElementSibling;
            expect(label?.classList.contains('sb-date-group-name')).toBe(true);
            expect(label?.textContent?.trim()).not.toBe('');
            expect(chevron.querySelector('svg')).not.toBeNull();

            // 图标是标题行的第一个子节点，分类名紧跟其后
            const icon = chevron.closest('.sb-date-title')!.firstElementChild!;
            expect(icon.getAttribute('class')).toBe('sb-history-icon sb-date-group-icon');
            expect(icon.nextElementSibling).toBe(label);
        }
    });

    test('分类图标按分类语义区分：置顶用图钉，今天/更早用日历', () => {
        setupHistory();
        expect(
            sidebar.querySelector('[data-group-id="pinned"] .sb-date-group-icon .sb-history-pin-head')
        ).not.toBeNull();
        for (const id of ['today', 'earlier']) {
            expect(
                sidebar.querySelector(`[data-group-id="${id}"] .sb-date-group-icon .sb-calendar-frame`)
            ).not.toBeNull();
        }
    });

    test('分类名后有运行中任务时显示「(N 运行中)」，无运行任务时不显示', () => {
        sidebar.taskList = [
            {
                task_id: 'running-a',
                task_name: 'A',
                workspace: '/projects/OpenDesk',
                task_status: 'running',
                updated_at: ts(1)
            },
            {
                task_id: 'running-child',
                task_name: 'A child',
                parent_id: 'running-a',
                task_status: 'running',
                updated_at: ts(0)
            },
            { task_id: 'idle', task_name: 'Idle', workspace: '/projects/OpenDesk', updated_at: ts(2) },
            {
                task_id: 'older-running',
                task_name: 'Old',
                workspace: '/projects/Other',
                task_status: 'running',
                updated_at: ts(2_000)
            },
            {
                task_id: 'pinned-running',
                task_name: 'Pinned',
                workspace: '/projects/Third',
                task_status: 'running',
                updated_at: ts(3_000)
            }
        ];
        mainProcessView.parentById = new Map(sidebar.taskList.map((task: any) => [task.task_id, task.parent_id]));
        mainProcessView.favorited_tasks = ['pinned-running'];
        sidebar._pinnedTaskIds = new Set(['pinned-running']);
        sidebar.reloadTaskList();

        // 今天：running-a 与它的运行中子任务共 2 个；更早与置顶各自 1 个
        expect(sidebar.querySelector('[data-group-id="today"] .sb-group-badge').textContent).toBe('(2 运行中)');
        expect(sidebar.querySelector('[data-group-id="earlier"] .sb-group-badge').textContent).toBe('(1 运行中)');
        expect(sidebar.querySelector('[data-group-id="pinned"] .sb-group-badge').textContent).toBe('(1 运行中)');

        // 标记挂在分类名之后、箭头之前，且属于标题行的直接子节点；
        // 顺序为 分类图标 → 分类名 → 标记 → 箭头
        const title = sidebar.querySelector('[data-group-id="today"] .sb-date-title');
        const children = [...title.children];
        // SVG 节点的 className 是 SVGAnimatedString，统一取 class 属性
        expect(children.map((node: Element) => node.getAttribute('class'))).toEqual([
            'sb-history-icon sb-date-group-icon',
            'sb-date-group-name',
            'sb-group-badge',
            'sb-date-chevron'
        ]);
    });

    test('分类内既没有运行中也没有未读任务时标题不渲染标记', () => {
        setupHistory();
        expect(sidebar.querySelectorAll('.sb-group-badge')).toHaveLength(0);
    });

    test('分类内有未读结果时标题显示「(N 未读)」，与运行中合并进同一个括号', () => {
        // 启动基准放到三天前，这样「更早」分组里也能有未读结果；
        // 今天分组里再留一条「已完成但已经点开过」的任务，验证它不计入未读
        sidebar._trackCompletionsSince = Date.parse(ts(3_000));
        sidebar._readCompletions.set('read-c', ts(5));
        sidebar.taskList = [
            {
                task_id: 'unread-a',
                task_name: 'A',
                workspace: '/projects/OpenDesk',
                task_status: 'completed',
                finished_at: ts(-1),
                updated_at: ts(1)
            },
            {
                task_id: 'unread-b',
                task_name: 'B',
                workspace: '/projects/OpenDesk',
                task_status: 'completed',
                finished_at: ts(-2),
                updated_at: ts(2)
            },
            {
                task_id: 'read-c',
                task_name: 'C',
                workspace: '/projects/OpenDesk',
                task_status: 'completed',
                finished_at: ts(5),
                updated_at: ts(3)
            },
            {
                // 子任务即使有未读结果也不计入：子任务行不画未读标记
                task_id: 'unread-child',
                task_name: 'C child',
                parent_id: 'read-c',
                task_status: 'completed',
                finished_at: ts(-4),
                updated_at: ts(0)
            },
            {
                task_id: 'running-d',
                task_name: 'D',
                workspace: '/projects/OpenDesk',
                task_status: 'running',
                updated_at: ts(0)
            },
            {
                task_id: 'unread-older',
                task_name: 'Old',
                workspace: '/projects/Other',
                task_status: 'completed',
                finished_at: ts(2_010),
                updated_at: ts(2_000)
            }
        ];
        mainProcessView.parentById = new Map(sidebar.taskList.map((task: any) => [task.task_id, task.parent_id]));
        sidebar.reloadTaskList();

        // 今天同时有运行中（running-d）与未读（unread-a / unread-b）：一个括号里说完
        expect(sidebar.querySelector('[data-group-id="today"] .sb-group-badge').textContent).toBe(
            '(1 运行中 · 2 未读)'
        );
        expect(sidebar.querySelector('[data-group-id="earlier"] .sb-group-badge').textContent).toBe('(1 未读)');
        // 置顶分组没有任务，不渲染标记
        expect(sidebar.querySelector('[data-group-id="pinned"] .sb-group-badge')).toBeNull();

        // 标题数字与列表里的绿色对勾同源：未读的根任务行正好是这三条
        // （read-c 已点开过，unread-child 是子任务行、不画未读标记）
        const unreadRows = [...sidebar.querySelectorAll('.sb-task-row .sb-task-result.is-unread')].map(
            (icon) => (icon.closest('.task-item') as HTMLElement).dataset.task_id
        );
        expect(unreadRows.sort()).toEqual(['unread-a', 'unread-b', 'unread-older']);

        // 运行中与未读共用同一段文字、同一个 span，整体在折叠箭头之前
        const title = sidebar.querySelector('[data-group-id="today"] .sb-date-title');
        const children = [...title.children];
        expect(children.map((node: Element) => node.getAttribute('class'))).toEqual([
            'sb-history-icon sb-date-group-icon',
            'sb-date-group-name',
            'sb-group-badge',
            'sb-date-chevron'
        ]);
    });

    test('读过的任务不再计入未读数量', () => {
        sidebar.taskList = [
            {
                task_id: 'read-done',
                task_name: 'A',
                workspace: '/projects/OpenDesk',
                task_status: 'completed',
                finished_at: ts(-1),
                updated_at: ts(1)
            }
        ];
        mainProcessView.parentById = new Map(sidebar.taskList.map((task: any) => [task.task_id, task.parent_id]));
        sidebar.reloadTaskList();
        expect(sidebar.querySelector('[data-group-id="today"] .sb-group-badge').textContent).toBe('(1 未读)');

        // 点开任务后未读状态落库并重建列表，标题数字随之消失
        expect(sidebar._markResultRead('read-done', Date.parse(ts(-1)) + 1)).toBe(true);
        sidebar.reloadTaskList();
        expect(sidebar.querySelector('.sb-group-badge')).toBeNull();
    });

    /** 在指定元素上派发一次右键（linkedom 的 Event 不支持构造参数里的坐标，单独补） */
    function dispatchContextMenu(target: Element) {
        const event = new Event('contextmenu', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'clientX', { value: 40 });
        Object.defineProperty(event, 'clientY', { value: 60 });
        target.dispatchEvent(event);
        return event;
    }

    function dispatchMenuKey(target: Element, key: string, shiftKey = false) {
        const event = new Event('keydown', { bubbles: true, cancelable: true });
        Object.defineProperties(event, { key: { value: key }, shiftKey: { value: shiftKey } });
        target.dispatchEvent(event);
        return event;
    }

    /** 两个未读结果（今天分组）+ 一条已读，供右键菜单用例共用 */
    function setupUnreadGroup() {
        sidebar.taskList = [
            {
                task_id: 'unread-newest',
                task_name: 'Newest',
                workspace: '/projects/OpenDesk',
                task_status: 'completed',
                finished_at: ts(-3),
                updated_at: ts(2)
            },
            {
                task_id: 'unread-older',
                task_name: 'Older',
                workspace: '/projects/OpenDesk',
                task_status: 'completed',
                finished_at: ts(-1),
                updated_at: ts(0)
            },
            {
                task_id: 'already-read',
                task_name: 'Read',
                workspace: '/projects/OpenDesk',
                task_status: 'completed',
                finished_at: ts(5),
                updated_at: ts(3)
            }
        ];
        mainProcessView.parentById = new Map(sidebar.taskList.map((task: any) => [task.task_id, task.parent_id]));
        sidebar.reloadTaskList();
    }

    test('日期分组右键菜单在阅读动作后提供收起操作', () => {
        setupUnreadGroup();
        dispatchContextMenu(sidebar.querySelector('[data-group-id="today"] .sb-date-title'));

        const menu = sidebar.querySelector('#task-group-context-menu');
        expect(menu).not.toBeNull();
        expect(menu.classList.contains('ctx-menu')).toBe(true);
        expect([...menu.querySelectorAll('.ctx-item')].map((item) => item.dataset.action)).toEqual([
            'goto-unread',
            'mark-group-read',
            'collapse-group',
            'collapse-all-groups'
        ]);
        expect(menu.querySelector('[data-action="goto-unread"] .ctx-label').textContent).toBe(
            sidebar._t('renderer.sidebar.gotoUnreadTask')
        );
        expect(menu.querySelector('[data-action="mark-group-read"] .ctx-label').textContent).toBe(
            sidebar._t('renderer.sidebar.markGroupRead')
        );
        // 图标槽位与任务行菜单同一套 .ctx-icon-sm
        expect(menu.querySelector('[data-action="goto-unread"] .ctx-icon-sm i')).not.toBeNull();
    });

    test('无未读也能收起单个分类，重复收起不会展开或影响其他分类', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        for (let i = 0; i < 2; i++) {
            dispatchContextMenu(sidebar.querySelector('[data-group-id="today"] .sb-date-title'));
            sidebar.querySelector('[data-action="collapse-group"]').click();
            expect(sidebar.querySelector('[data-group-id="today"]').hasAttribute('data-collapsed')).toBe(true);
            expect(sidebar.querySelector('[data-group-id="earlier"]').hasAttribute('data-collapsed')).toBe(false);
        }
    });

    test('右键切换到无未读的分组时只显示收起操作', () => {
        setupUnreadGroup();
        sidebar.taskList.push({ task_id: 'earlier-task', task_name: 'Earlier', updated_at: ts(2_000) });
        sidebar.reloadTaskList();

        dispatchContextMenu(sidebar.querySelector('[data-group-id="today"] .sb-date-title'));
        expect(sidebar.querySelector('#task-group-context-menu')).not.toBeNull();
        dispatchContextMenu(sidebar.querySelector('[data-group-id="earlier"] .sb-date-title'));
        const menu = sidebar.querySelector('#task-group-context-menu');
        expect([...menu.querySelectorAll('.ctx-item')].map((item) => item.textContent.trim())).toEqual([
            '收起分类',
            '收起所有分类'
        ]);
    });

    test.each(['time', 'workspace'])('%s 视图收起所有分类，包括置顶和已归档', async (view) => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        await sidebar._toggleArchivedTask('older');
        sidebar.querySelector(`[data-task-view="${view}"]`).click();
        sidebar.querySelector('[data-group-id="archived"] .sb-date-title').click();
        const title = view === 'time' ? '[data-group-id="pinned"] .sb-date-title' : '.is-workspace > summary';
        dispatchContextMenu(sidebar.querySelector(title));
        sidebar.querySelector('[data-action="collapse-all-groups"]').click();
        await sidebar._collapsedGroupsSavePromise;
        sidebar.reloadTaskList();
        expect(sidebar.querySelector('.sb-task-group.is-date-group:not([data-collapsed])')).toBeNull();
        expect(sidebar.querySelector('.sb-task-group.is-workspace[open]')).toBeNull();
        expect(mainProcessView.collapsed_pinned).toBe(true);
        expect(mainProcessView.collapsed_archived).toBeUndefined();
        if (view === 'workspace') {
            expect(mainProcessView.collapsed_workspace_groups).toContain('workspace:/projects/OpenDesk');
        } else {
            // 唯一的旧任务已归档，空的「更早」分类不应被提前收起。
            expect(sidebar._collapsedDateGroupsFor().has('earlier')).toBe(false);
        }
    });

    test.each(['time', 'workspace'])('键盘打开 %s 分组菜单后可直接操作并将焦点交还标题', (view) => {
        setupUnreadGroup();
        sidebar._taskView = view;
        sidebar.reloadTaskList();
        const titleSelector = view === 'time' ? '.sb-date-title' : '.sb-task-group > summary';
        const title = sidebar.querySelector(titleSelector);
        const focus = jest.spyOn(HTMLElement.prototype, 'focus');
        try {
            expect(dispatchMenuKey(title, 'F10', true).defaultPrevented).toBe(true);
            const firstItem = sidebar.querySelector('[data-action="goto-unread"]');
            expect(firstItem).not.toBeNull();
            expect(focus.mock.contexts.at(-1)).toBe(firstItem);

            sidebar.reloadTaskList();
            const replacement = sidebar.querySelector(titleSelector);
            expect(replacement).not.toBe(title);
            expect(dispatchMenuKey(firstItem, 'Escape').defaultPrevented).toBe(true);
            expect(firstItem.isConnected).toBe(false);
            expect(focus.mock.contexts.at(-1)).toBe(replacement);

            expect(dispatchMenuKey(replacement, 'ContextMenu').defaultPrevented).toBe(true);
            const activeElement = Object.getOwnPropertyDescriptor(document, 'activeElement');
            try {
                focus.mockImplementation(function (this: HTMLElement) {
                    Object.defineProperty(document, 'activeElement', { configurable: true, value: this });
                });
                sidebar.querySelector('[data-action="mark-group-read"]').click();
                expect(sidebar.querySelector('.sb-group-badge')).toBeNull();
                expect(document.activeElement).toBe(sidebar.querySelector(titleSelector));
            } finally {
                if (activeElement) Object.defineProperty(document, 'activeElement', activeElement);
                else Reflect.deleteProperty(document, 'activeElement');
            }
        } finally {
            focus.mockRestore();
        }
    });

    test('分组菜单和应用菜单连续打开时互相替换', () => {
        setupUnreadGroup();
        const title = sidebar.querySelector('[data-group-id="today"] .sb-date-title');
        sidebar._showAppContextMenu(40, 60, 'browser', 'builtin');
        expect(sidebar.querySelector('#app-context-menu')).not.toBeNull();

        dispatchContextMenu(title);
        expect(sidebar.querySelector('#app-context-menu')).toBeNull();
        expect(sidebar.querySelector('#task-group-context-menu')).not.toBeNull();

        sidebar._showAppContextMenu(40, 60, 'browser', 'builtin');
        expect(sidebar.querySelector('#task-group-context-menu')).toBeNull();
        expect(sidebar.querySelector('#app-context-menu')).not.toBeNull();
    });

    test('应用菜单仅为可在独立窗口挂载的应用提供新窗口动作', () => {
        const registry = window.applicationRegistryAPI;
        const openInNewWindow = jest.fn();
        window.applicationRegistryAPI = { ...registry, openInNewWindow } as typeof registry;
        try {
            sidebar._showAppContextMenu(40, 60, 'browser', 'builtin');
            expect(sidebar.querySelector('#app-context-menu [data-action="open"]')).not.toBeNull();
            expect(sidebar.querySelector('#app-context-menu [data-action="new-window"]')).toBeNull();

            sidebar._showAppContextMenu(40, 60, 'appmgr', 'builtin');
            sidebar.querySelector('#app-context-menu [data-action="new-window"]').click();
            expect(openInNewWindow).toHaveBeenCalledWith('appmgr');
            expect(sidebar.querySelector('#app-context-menu')).toBeNull();
        } finally {
            window.applicationRegistryAPI = registry;
        }
    });

    test('替换菜单时在新菜单注册前移除旧菜单的文档监听', () => {
        setupUnreadGroup();
        const addListener = jest.spyOn(document, 'addEventListener');
        const removeListener = jest.spyOn(document, 'removeEventListener');
        try {
            dispatchContextMenu(sidebar.querySelector('[data-task_id="unread-newest"]'));
            jest.advanceTimersByTime(1);
            const oldListener = addListener.mock.calls.find(
                ([type, , options]) => type === 'click' && options === true
            );
            expect(oldListener).toBeDefined();

            dispatchContextMenu(sidebar.querySelector('[data-group-id="today"] .sb-date-title'));
            expect(removeListener).toHaveBeenCalledWith(...oldListener!);
            const newMenu = sidebar.querySelector('#task-group-context-menu');
            expect(newMenu).not.toBeNull();
            newMenu.querySelector('[data-action="goto-unread"]').click();
            expect(window.globalControlAPI.openTask).toHaveBeenCalledWith('unread-newest');
        } finally {
            addListener.mockRestore();
            removeListener.mockRestore();
        }
    });

    test('菜单被替换或侧栏卸载后不会延迟注册已关闭菜单的监听', () => {
        setupUnreadGroup();
        const addListener = jest.spyOn(document, 'addEventListener');
        const removeListener = jest.spyOn(document, 'removeEventListener');
        try {
            const title = sidebar.querySelector('[data-group-id="today"] .sb-date-title');
            dispatchContextMenu(title);
            dispatchContextMenu(title);
            jest.advanceTimersByTime(1);

            const listeners = addListener.mock.calls.filter(
                ([type, , options]) => type === 'click' && options === true
            );
            expect(listeners).toHaveLength(1);
            sidebar.remove();
            expect(removeListener).toHaveBeenCalledWith(...listeners[0]);
        } finally {
            addListener.mockRestore();
            removeListener.mockRestore();
        }
    });

    test('右键「跳转到未读任务」打开该分组里最新的未读任务', () => {
        setupUnreadGroup();
        dispatchContextMenu(sidebar.querySelector('[data-group-id="today"] .sb-date-title'));
        sidebar.querySelector('#task-group-context-menu [data-action="goto-unread"]').click();

        expect(window.globalControlAPI.openTask).toHaveBeenCalledWith('unread-newest');
        expect(sidebar.querySelector('#task-group-context-menu')).toBeNull();
    });

    test('右键「全部标为已读」清空该分组的未读并持久化', () => {
        setupUnreadGroup();
        dispatchContextMenu(sidebar.querySelector('[data-group-id="today"] .sb-date-title'));
        sidebar.querySelector('#task-group-context-menu [data-action="mark-group-read"]').click();

        expect(sidebar.querySelector('.sb-group-badge')).toBeNull();
        expect(sidebar.querySelectorAll('.sb-task-result.is-unread')).toHaveLength(0);
        const persisted = JSON.parse(storage.get('opendesk-sidebar-read-completions') || '{}');
        expect(Object.keys(persisted).sort()).toEqual(['unread-newest', 'unread-older']);
        // 重建列表后依然是已读
        sidebar.reloadTaskList();
        expect(sidebar.querySelector('.sb-group-badge')).toBeNull();
    });

    test('工作空间分组的右键菜单在原有条目之外并入这两个阅读动作', () => {
        setupUnreadGroup();
        sidebar._pinnedTaskIds = new Set();
        sidebar._taskView = 'workspace';
        try {
            sidebar.reloadTaskList();
            dispatchContextMenu(sidebar.querySelector('.sb-task-group.is-workspace > summary'));

            const menu = sidebar.querySelector('#workspace-context-menu');
            const actions = [...menu.querySelectorAll('.ctx-item')].map((item) => item.dataset.action);
            expect(actions).toEqual([
                'goto-unread',
                'mark-group-read',
                'create-task',
                'open-workspace',
                'collapse-group',
                'collapse-all-groups',
                'archive-workspace-tasks',
                'delete-workspace-tasks'
            ]);

            menu.querySelector('[data-action="mark-group-read"]').click();
            expect(sidebar.querySelector('.sb-group-badge')).toBeNull();
        } finally {
            sidebar._taskView = 'time';
        }
    });

    test('工作空间分组的未读标记紧跟文件夹名，与时间视图同一套文案', () => {
        sidebar.taskList = [
            {
                task_id: 'folder-unread',
                task_name: 'Task',
                workspace: '/projects/OpenDesk',
                task_status: 'completed',
                finished_at: ts(-1),
                updated_at: ts(1)
            }
        ];
        mainProcessView.parentById = new Map(sidebar.taskList.map((task: any) => [task.task_id, task.parent_id]));
        sidebar._pinnedTaskIds = new Set();
        sidebar._taskView = 'workspace';
        try {
            sidebar.reloadTaskList();
            const summary = sidebar.querySelector('.sb-task-group.is-workspace > summary');
            expect(summary.querySelector('.sb-group-badge').textContent).toBe('(1 未读)');
            const inline = [...summary.children].map((node: Element) => node.getAttribute('class'));
            expect(inline.slice(0, 3)).toEqual([
                'sb-history-icon sb-workspace-icon',
                'sb-workspace-name',
                'sb-group-badge'
            ]);
        } finally {
            sidebar._taskView = 'time';
        }
    });

    test('工作空间分组的运行中标记紧跟文件夹名，与时间视图同一套文案', () => {
        sidebar.taskList = [
            {
                task_id: 'folder-running',
                task_name: 'Task',
                workspace: '/projects/OpenDesk',
                task_status: 'running',
                updated_at: ts(1)
            }
        ];
        mainProcessView.parentById = new Map(sidebar.taskList.map((task: any) => [task.task_id, task.parent_id]));
        mainProcessView.favorited_tasks = [];
        sidebar._pinnedTaskIds = new Set();
        sidebar._taskView = 'workspace';
        try {
            sidebar.reloadTaskList();
            const summary = sidebar.querySelector('.sb-task-group.is-workspace > summary');
            expect(summary.querySelector('.sb-group-badge').textContent).toBe('(1 运行中)');
            // 名字 → 标记 → 箭头，顺序与日期分组一致（SVG 节点的 className 是 SVGAnimatedString，取 class 属性）
            const inline = [...summary.children].map((node: Element) => node.getAttribute('class'));
            expect(inline.slice(0, 3)).toEqual([
                'sb-history-icon sb-workspace-icon',
                'sb-workspace-name',
                'sb-group-badge'
            ]);
            expect(inline[3]).toBe('sb-workspace-chevron');
        } finally {
            sidebar._taskView = 'time';
        }
    });

    test('日期分组默认展开，点击标题收起后重渲染仍保持收起', () => {
        setupHistory();
        const group = sidebar.querySelector('[data-group-id="today"]');
        expect(group.hasAttribute('data-collapsed')).toBe(false);
        group.querySelector('.sb-date-title').click();
        expect(group.hasAttribute('data-collapsed')).toBe(true);
        expect(sidebar._collapsedDateGroupsFor().has('today')).toBe(true);

        // 收起状态存内存集合：任务列表更新驱动整树重渲染后必须保持
        sidebar.reloadTaskList();
        const rerendered = sidebar.querySelector('[data-group-id="today"]');
        expect(rerendered.hasAttribute('data-collapsed')).toBe(true);
        // 其他分组不受影响
        expect(sidebar.querySelector('[data-group-id="pinned"]').hasAttribute('data-collapsed')).toBe(false);
    });

    test('收起的日期分组重渲染后仍收起，点击标题重新展开', () => {
        setupHistory();
        sidebar._collapsedDateGroupIds = new Set(['today']);
        sidebar.reloadTaskList();
        const group = sidebar.querySelector('[data-group-id="today"]');
        expect(group.hasAttribute('data-collapsed')).toBe(true);

        group.querySelector('.sb-date-title').click();
        expect(group.hasAttribute('data-collapsed')).toBe(false);
        expect(sidebar._collapsedDateGroupsFor().has('today')).toBe(false);
        expect(group.querySelector('.sb-task-row[data-task_id="root"]')).not.toBeNull();
    });

    test('今天/更早的收起态只在本次会话内保持，不落盘', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;

        sidebar.querySelector('[data-group-id="today"] .sb-date-title').click();
        expect(sidebar._collapsedDateGroupsFor().has('today')).toBe(true);
        // 这两个分组按相对时间划分（今天的任务明天落到"更早"），记住它们会让新任务
        // 静默不可见；置顶分组是绝对集合，收起态走 collapsed_pinned 单独落盘
        expect(mainProcessView.collapsed_workspace_groups).toBeUndefined();
        expect(mainProcessView.collapsed_pinned).toBe(false);
    });

    test('置顶分组收起重启后仍收起', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        const group = () => sidebar.querySelector('[data-group-id="pinned"]');
        expect(group().hasAttribute('data-collapsed')).toBe(false);

        group().querySelector('.sb-date-title').click();
        await sidebar._collapsedGroupsSavePromise;
        expect(mainProcessView.collapsed_pinned).toBe(true);

        // 重启：记录来自 task_view.json，置顶分组不能被默认展开策略顶掉
        sidebar.remove();
        sidebar = document.createElement('main-sidebar');
        document.body.appendChild(sidebar);
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        expect(sidebar.querySelector('[data-group-id="pinned"]').hasAttribute('data-collapsed')).toBe(true);
    });

    test('重新展开置顶分组后落盘为展开', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        const title = () => sidebar.querySelector('[data-group-id="pinned"] .sb-date-title');

        title().click();
        await sidebar._collapsedGroupsSavePromise;
        expect(mainProcessView.collapsed_pinned).toBe(true);

        title().click();
        await sidebar._collapsedGroupsSavePromise;
        expect(mainProcessView.collapsed_pinned).toBe(false);
    });

    test('打开任务导致工作空间分组自动展开时同步写回折叠状态', async () => {
        sidebar._taskView = 'workspace';
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        // 没有折叠记录时第二个分组默认收起
        expect(sidebar.querySelector('[data-group-id="workspace:/projects/Other"]').hasAttribute('open')).toBe(false);

        // 收起的分组里点开任务会把分组展开，这条隐式展开同样要落盘，否则重启后又缩回去
        // （用 'older' 而不是置顶的 'pinned'：置顶任务会先落到 pinned 分组里）
        sidebar.currentTaskId = 'older';
        expect(sidebar._ensureTaskRowRendered('older')).toBe(true);
        await sidebar._collapsedGroupsSavePromise;
        expect(mainProcessView.collapsed_workspace_groups).toEqual([]);
    });

    test('没有折叠记录时只默认展开第一个工作空间', async () => {
        sidebar._taskView = 'workspace';
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        const open = [...sidebar.querySelectorAll('.sb-task-group.is-workspace[open]')].map(
            (group: HTMLElement) => group.dataset.groupId
        );
        expect(open).toEqual(['workspace:/projects/OpenDesk']);
    });

    test('默认展开策略只是渲染结论，不写进折叠集合也不落盘', async () => {
        sidebar._taskView = 'workspace';
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        sidebar.reloadTaskList();

        // 集合保持 null（没有记录）才不会被下一次落盘当成用户偏好写死
        expect(sidebar._collapsedWorkspaceGroupIds).toBeNull();
        expect(mainProcessView.collapsed_workspace_groups).toBeUndefined();
    });

    test('有折叠记录时按记录来：其余分组全部展开', async () => {
        // 记录的正是那个"默认会展开"的分组：默认策略不再生效，另一个分组因此展开
        mainProcessView.collapsed_workspace_groups = ['workspace:/projects/OpenDesk'];
        sidebar.remove();
        sidebar = document.createElement('main-sidebar');
        document.body.appendChild(sidebar);
        sidebar._taskView = 'workspace';
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;

        const open = [...sidebar.querySelectorAll('.sb-task-group.is-workspace[open]')].map(
            (group: HTMLElement) => group.dataset.groupId
        );
        expect(open).toEqual(['workspace:/projects/Other']);
    });

    test('用户手动展开全部分组后，本次会话内不会被默认策略重新收起', async () => {
        sidebar._taskView = 'workspace';
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        expect(sidebar.querySelectorAll('.sb-task-group.is-workspace[open]')).toHaveLength(1);

        // 展开第二个分组后，集合已从"没有记录"物化成显式记录，再次渲染不能退回"只展开第一个"
        sidebar.querySelector('[data-group-id="workspace:/projects/Other"] summary').click();
        expect(sidebar.querySelectorAll('.sb-task-group.is-workspace[open]')).toHaveLength(2);
        sidebar.reloadTaskList();
        expect(sidebar.querySelectorAll('.sb-task-group.is-workspace[open]')).toHaveLength(2);
    });

    test('用户把全部分组都展开后，重启仍全部展开', async () => {
        sidebar._taskView = 'workspace';
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;

        sidebar.querySelector('[data-group-id="workspace:/projects/Other"] summary').click();
        await sidebar._collapsedGroupsSavePromise;
        expect(mainProcessView.collapsed_workspace_groups).toEqual([]);

        // 空数组记的是"全部展开"，不是"没有记录"：重启不能退回只展开第一个
        sidebar.remove();
        sidebar = document.createElement('main-sidebar');
        document.body.appendChild(sidebar);
        sidebar._taskView = 'workspace';
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        const open = [...sidebar.querySelectorAll('.sb-task-group.is-workspace[open]')].map(
            (group: HTMLElement) => group.dataset.groupId
        );
        expect(open.sort()).toEqual(['workspace:/projects/OpenDesk', 'workspace:/projects/Other']);
    });

    test('连续折叠操作立即送到主进程落盘队列', async () => {
        sidebar._taskView = 'workspace';
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;

        let finishFirstSave: () => void = () => {};
        const saveCollapsedGroups = jest.spyOn(window.taskManagerAPI, 'saveCollapsedGroups');
        saveCollapsedGroups.mockImplementationOnce(() => new Promise((resolve) => (finishFirstSave = resolve)));
        try {
            const summary = sidebar.querySelector('[data-group-id="workspace:/projects/Other"] summary');
            summary.click();
            await Promise.resolve();
            summary.click();
            await Promise.resolve();

            // 已归档分组的展开状态不随工作空间偏好保存。
            expect(saveCollapsedGroups).toHaveBeenNthCalledWith(1, [], false);
            expect(saveCollapsedGroups).toHaveBeenNthCalledWith(2, ['workspace:/projects/Other'], false);
        } finally {
            finishFirstSave();
            await sidebar._collapsedGroupsSavePromise;
            saveCollapsedGroups.mockRestore();
        }
    });

    test('启动时按主进程记录恢复分组口径，并同步首帧镜像', async () => {
        mainProcessView.default_view = 'workspace';
        sidebar.remove();
        sidebar = document.createElement('main-sidebar');
        document.body.appendChild(sidebar);
        // 首帧镜像还没有值（本次会话首次启动），先按历史默认渲染
        expect(storage.get('opendesk-sidebar-task-view')).toBeUndefined();
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        expect(sidebar._taskView).toBe('workspace');
        expect(storage.get('opendesk-sidebar-task-view')).toBe('workspace');
        expect(sidebar.querySelector('.sb-task-group.is-workspace')).toBeTruthy();
    });

    test('首帧镜像过期时以主进程记录为准', async () => {
        // 镜像停在旧值（例如上次写盘失败，或另一个窗口改过口径）
        storage.set('opendesk-sidebar-task-view', 'workspace');
        mainProcessView.default_view = 'time';
        sidebar.remove();
        sidebar = document.createElement('main-sidebar');
        document.body.appendChild(sidebar);
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        expect(sidebar._taskView).toBe('time');
        expect(storage.get('opendesk-sidebar-task-view')).toBe('time');
    });

    test('切换分组口径后写回主进程并更新首帧镜像', async () => {
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        expect(sidebar._taskView).toBe('time');

        sidebar.querySelector('[data-task-view="workspace"]').click();
        await sidebar._taskViewSavePromise;

        expect(sidebar._taskView).toBe('workspace');
        expect(mainProcessView.default_view).toBe('workspace');
        expect(storage.get('opendesk-sidebar-task-view')).toBe('workspace');
    });

    test('读取口径失败时保留首帧镜像，且不覆盖主进程', async () => {
        storage.set('opendesk-sidebar-task-view', 'workspace');
        const getTaskView = jest.spyOn(window.taskManagerAPI, 'getTaskView');
        const saveDefaultView = jest.spyOn(window.taskManagerAPI, 'saveDefaultView');
        getTaskView.mockRejectedValueOnce(new Error('task view unavailable'));
        try {
            sidebar.remove();
            sidebar = document.createElement('main-sidebar');
            document.body.appendChild(sidebar);
            await sidebar._pinnedTasksLoadPromise;
            expect(sidebar._taskView).toBe('workspace');
            expect(saveDefaultView).not.toHaveBeenCalled();
        } finally {
            getTaskView.mockRestore();
            saveDefaultView.mockRestore();
        }
    });

    test('工作空间排序变化后保留首次保存的折叠状态', async () => {
        sidebar._taskView = 'workspace';
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;

        sidebar.querySelector('[data-group-id="workspace:/projects/Other"] summary').click();
        await sidebar._collapsedGroupsSavePromise;
        expect(mainProcessView.collapsed_workspace_groups).toEqual([]);

        sidebar.taskList.find((task: { task_id: string }) => task.task_id === 'older').updated_at = ts(0);
        sidebar.reloadTaskList();
        expect(sidebar.querySelector('.sb-task-group.is-workspace').dataset.groupId).toBe('workspace:/projects/Other');
        expect(sidebar.querySelectorAll('.sb-task-group.is-workspace[open]')).toHaveLength(2);

        sidebar.querySelector('[data-group-id="pinned"] .sb-date-title').click();
        await sidebar._collapsedGroupsSavePromise;
        expect(mainProcessView.collapsed_workspace_groups).toEqual([]);
    });

    test('收起/展开工作空间分组后把折叠状态写回主进程', async () => {
        sidebar._taskView = 'workspace';
        setupHistory();
        await sidebar._pinnedTasksLoadPromise;
        const group = [...sidebar.querySelectorAll('.sb-task-group.is-workspace')].find(
            (candidate: HTMLElement) => candidate.dataset.groupId === 'workspace:/projects/Other'
        );
        expect(group).toBeTruthy();
        // 默认收起的第二个分组
        expect(group.hasAttribute('open')).toBe(false);

        group.querySelector('summary').click();
        await sidebar._collapsedGroupsSavePromise;
        expect(mainProcessView.collapsed_workspace_groups).toEqual([]);

        group.querySelector('summary').click();
        await sidebar._collapsedGroupsSavePromise;
        expect(mainProcessView.collapsed_workspace_groups).toContain('workspace:/projects/Other');
    });

    test('折叠记录读回前不落盘，读回后补发用户操作', async () => {
        // 让 getTaskView 挂起，卡住启动时的 IPC 窗口
        let releaseView: ((value: unknown) => void) | undefined;
        const getTaskView = jest.spyOn(window.taskManagerAPI, 'getTaskView');
        getTaskView.mockImplementationOnce(
            () => new Promise((resolve) => (releaseView = resolve)) as unknown as Promise<any>
        );
        try {
            sidebar.remove();
            sidebar = document.createElement('main-sidebar');
            document.body.appendChild(sidebar);
            sidebar._taskView = 'workspace';
            setupHistory();
            // 上次会话：两个工作空间分组都收起
            mainProcessView.collapsed_workspace_groups = ['workspace:/projects/OpenDesk', 'workspace:/projects/Other'];

            // 记录还没回来，用户先把第二个分组展开
            sidebar.querySelector('[data-group-id="workspace:/projects/Other"] summary').click();
            await sidebar._collapsedGroupsSavePromise;
            // 此刻还没有基线，落盘会把上次的记录写成"全部展开"
            expect(mainProcessView.collapsed_workspace_groups).toEqual([
                'workspace:/projects/OpenDesk',
                'workspace:/projects/Other'
            ]);

            releaseView?.({
                favorited_tasks: [],
                legacy_favorites_migrated: false,
                collapsed_workspace_groups: ['workspace:/projects/OpenDesk', 'workspace:/projects/Other']
            });
            await sidebar._pinnedTasksLoadPromise;
            await sidebar._collapsedGroupsSavePromise;
            // 用户在记录到达前动过分组：读回的记录必须留下，只叠加用户那次展开
            expect(mainProcessView.collapsed_workspace_groups).toEqual(['workspace:/projects/OpenDesk']);
        } finally {
            getTaskView.mockRestore();
        }
    });

    test('等待首次读取折叠记录时，工作空间重排仍保留点击时的默认展开状态', async () => {
        let releaseView: () => void = () => {};
        const getTaskView = jest.spyOn(window.taskManagerAPI, 'getTaskView');
        getTaskView.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    releaseView = () => resolve({ favorited_tasks: ['pinned'], legacy_favorites_migrated: true });
                })
        );
        try {
            sidebar.remove();
            sidebar = document.createElement('main-sidebar');
            document.body.appendChild(sidebar);
            sidebar._taskView = 'workspace';
            setupHistory();

            sidebar.querySelector('[data-group-id="workspace:/projects/Other"] summary').click();
            sidebar.taskList.find((task: { task_id: string }) => task.task_id === 'older').updated_at = ts(0);
            sidebar.reloadTaskList();
            releaseView();
            await sidebar._pinnedTasksLoadPromise;
            await sidebar._collapsedGroupsSavePromise;

            expect(mainProcessView.collapsed_workspace_groups).toEqual([]);
            expect(sidebar.querySelectorAll('.sb-task-group.is-workspace[open]')).toHaveLength(2);
        } finally {
            releaseView();
            getTaskView.mockRestore();
        }
    });

    test('记录读回前折叠日期分组，不会冲掉已存的工作空间与置顶记录', async () => {
        let releaseView: ((value: unknown) => void) | undefined;
        const getTaskView = jest.spyOn(window.taskManagerAPI, 'getTaskView');
        getTaskView.mockImplementationOnce(
            () => new Promise((resolve) => (releaseView = resolve)) as unknown as Promise<any>
        );
        try {
            sidebar.remove();
            sidebar = document.createElement('main-sidebar');
            document.body.appendChild(sidebar);
            setupHistory();
            // 上次会话留下：第二个工作空间收起、置顶分组收起
            mainProcessView.collapsed_workspace_groups = ['workspace:/projects/Other'];
            mainProcessView.collapsed_pinned = true;

            // 记录还没回来，用户在时间视图折叠"今天"
            sidebar.querySelector('[data-group-id="today"] .sb-date-title').click();
            await sidebar._collapsedGroupsSavePromise;
            expect(mainProcessView.collapsed_workspace_groups).toEqual(['workspace:/projects/Other']);
            expect(mainProcessView.collapsed_pinned).toBe(true);

            releaseView?.({
                favorited_tasks: [],
                legacy_favorites_migrated: false,
                collapsed_workspace_groups: ['workspace:/projects/Other'],
                collapsed_pinned: true
            });
            await sidebar._pinnedTasksLoadPromise;
            await sidebar._collapsedGroupsSavePromise;
            // 折叠"今天"不落盘，读回的两份记录都不能被这次操作冲掉
            expect(mainProcessView.collapsed_workspace_groups).toEqual(['workspace:/projects/Other']);
            expect(mainProcessView.collapsed_pinned).toBe(true);
        } finally {
            getTaskView.mockRestore();
        }
    });

    test('收起的日期分组任务行保留在 DOM 上且带 inert，隐藏交给 CSS', () => {
        // display:none 直接由 data-collapsed 属性驱动，不写内联样式：
        // 展开动画需要面板先以目标高度参与布局再过渡
        setupHistory();
        sidebar._collapsedDateGroupIds = new Set(['today']);
        sidebar.reloadTaskList();
        const group = sidebar.querySelector('[data-group-id="today"]');
        const body = group.querySelector('.sb-task-group-body');
        expect(body.hasAttribute('inert')).toBe(true);
        expect(group.querySelector('.sb-task-row[data-task_id="root"]')).not.toBeNull();
        expect(body.getAttribute('style') ?? '').not.toContain('display');
        // inert 必须在 body 模板源头输出，不靠事后字符串 replace 注入：
        // replace 依赖模板字面量，模板一改就静默丢 inert（隐藏行对键盘/AT 可达）
        expect(sidebar._buildTaskGroupBody({ id: 'today', items: [] }, 'today', true)).toContain(
            '<div class="sb-task-group-body" inert>'
        );
    });

    test('点击收起的分组标题重新展开并触发高度过渡动画', async () => {
        // 用 observe 劫持 style.height 的写入：高度过渡是先提交起始高度再过渡到目标高度
        setupHistory();
        sidebar._collapsedDateGroupIds = new Set(['today']);
        sidebar.reloadTaskList();
        const group = sidebar.querySelector('[data-group-id="today"]');
        const body = group.querySelector('.sb-task-group-body');
        const heights: string[] = [];
        const observer = new Proxy(body.style, {
            set(target, property, value) {
                if (property === 'height') heights.push(String(value));
                return Reflect.set(target, property, value);
            }
        });
        Object.defineProperty(body, 'style', { configurable: true, value: observer });
        // linkedom 没有布局：探针 rect 直接给目标高度，让起始/目标高度可断言
        body.getBoundingClientRect = () => ({ height: 29 }) as DOMRect;
        // linkedom 没有 Web Animations：stub 一个 running 状态的 finished 让过渡中间态可断言；
        // 前置一条 finished 动画，守卫实现按 running 过滤而不是取 [0]
        // （finished 动画的 finished 是已 resolve 的 promise，reject 会变成未处理拒绝）
        let resolveFinished: (() => void) | undefined;
        (body as any).getAnimations = () => [
            { playState: 'finished', finished: Promise.resolve() },
            { playState: 'running', finished: new Promise<void>((resolve) => (resolveFinished = resolve)) }
        ];

        group.querySelector('.sb-date-title').click();
        expect(group.hasAttribute('data-collapsed')).toBe(false);
        expect(heights).toEqual(['0px', '29px']);
        expect(body.classList.contains('is-animating')).toBe(true);
        expect(body.hasAttribute('inert')).toBe(false);

        resolveFinished?.();
        await Promise.resolve();
        expect(body.classList.contains('is-animating')).toBe(false);
        expect(body.getAttribute('style') ?? '').not.toContain('height');
    });
    test('点击展开的分组标题收起并触发高度过渡动画', async () => {
        setupHistory();
        const group = sidebar.querySelector('[data-group-id="today"]');
        const body = group.querySelector('.sb-task-group-body');
        const heights: string[] = [];
        const observer = new Proxy(body.style, {
            set(target, property, value) {
                if (property === 'height') heights.push(String(value));
                return Reflect.set(target, property, value);
            }
        });
        Object.defineProperty(body, 'style', { configurable: true, value: observer });
        body.getBoundingClientRect = () => ({ height: 29 }) as DOMRect;
        let resolveFinished: (() => void) | undefined;
        (body as any).getAnimations = () => [
            { playState: 'finished', finished: Promise.resolve() },
            { playState: 'running', finished: new Promise<void>((resolve) => (resolveFinished = resolve)) }
        ];

        group.querySelector('.sb-date-title').click();
        // 状态立即提交（重渲染不会打断动画），高度过渡在 body 本体上播完
        expect(group.hasAttribute('data-collapsed')).toBe(true);
        expect(heights).toEqual(['29px', '0px']);
        expect(body.classList.contains('is-animating')).toBe(true);
        expect(body.hasAttribute('inert')).toBe(true);

        resolveFinished?.();
        await Promise.resolve();
        // 动画结束清理过渡态；body 留在 DOM 上（CSS display:none 隐藏），再展开无需重建
        expect(body.classList.contains('is-animating')).toBe(false);
        expect(body.getAttribute('style') ?? '').not.toContain('height');
    });

    test('打开收起分组内的任务自动展开该分组', () => {
        setupHistory();
        sidebar._collapsedDateGroupIds = new Set(['today']);
        sidebar.reloadTaskList();
        // 行虽然保留在 DOM，但 inert 的分支对键盘/AT 不可达，currentTaskId 也未指向它
        expect(sidebar.querySelector('[data-task_id="root"]').closest('[inert]')).not.toBeNull();
        expect(sidebar.currentTaskId).toBeNull();

        sidebar.currentTaskId = 'root';
        expect(sidebar._ensureTaskRowRendered('root')).toBe(true);
        expect(sidebar._collapsedDateGroupsFor().has('today')).toBe(false);
        expect(sidebar.querySelector('[data-group-id="today"] [data-task_id="root"]')).not.toBeNull();
        expect(sidebar.querySelector('[data-task_id="root"]').closest('[inert]')).toBeNull();
    });

    test('打开收起分组内的子任务自动展开该分组', () => {
        // reveal 链路对子任务命中同一分组（children 匹配），分组必须一并展开
        setupHistory();
        sidebar._collapsedDateGroupIds = new Set(['today']);
        sidebar.reloadTaskList();

        sidebar.currentTaskId = 'child';
        expect(sidebar._ensureTaskRowRendered('child')).toBe(true);
        expect(sidebar._collapsedDateGroupsFor().has('today')).toBe(false);
        expect(sidebar.querySelector('[data-group-id="today"] [data-task_id="child"]')).not.toBeNull();
    });

    test('动画中快速反向点击，旧动画的取消回调不清理新过渡', async () => {
        // 同一 body 节点上反向点击会取消上一条 height 过渡：finished 的 reject 分支
        // 在 microtask 里晚于新过渡启动执行，无代际守卫时会把新过渡的
        // is-animating/height 剥掉，表现为动画直接跳变
        setupHistory();
        const group = sidebar.querySelector('[data-group-id="today"]');
        const body = group.querySelector('.sb-task-group-body');
        body.getBoundingClientRect = () => ({ height: 29 }) as DOMRect;
        let rejectFirst: ((reason?: unknown) => void) | undefined;
        let resolveSecond: (() => void) | undefined;
        const first = {
            playState: 'running',
            finished: new Promise<void>((_, reject) => (rejectFirst = reject))
        };
        const second = {
            playState: 'running',
            finished: new Promise<void>((resolve) => (resolveSecond = resolve))
        };
        let phase = 1;
        (body as any).getAnimations = () => [phase === 1 ? first : second];

        group.querySelector('.sb-date-title').click();
        expect(group.hasAttribute('data-collapsed')).toBe(true);
        phase = 2;
        group.querySelector('.sb-date-title').click();
        expect(group.hasAttribute('data-collapsed')).toBe(false);
        // 模拟浏览器取消旧过渡时 reject 其 finished；回调不得清理新过渡
        rejectFirst?.(new Error('cancelled'));
        await Promise.resolve();
        await Promise.resolve();
        expect(body.classList.contains('is-animating')).toBe(true);
        expect(body.style.height).toBe('29px');
        // 新过渡正常播完才清理
        resolveSecond?.();
        await Promise.resolve();
        expect(body.classList.contains('is-animating')).toBe(false);
        expect(body.getAttribute('style') ?? '').not.toContain('height');
    });

    test('焦点停在分组标题上时，重渲染后按分组恢复焦点', () => {
        // 标题是可聚焦按钮，运行中任务的状态更新会频繁触发整树重渲染；
        // 焦点恢复若不认标题，键盘用户的焦点会被甩回 body
        setupHistory();
        const activeElement = Object.getOwnPropertyDescriptor(document, 'activeElement');
        const focus = jest.spyOn(HTMLElement.prototype, 'focus');
        try {
            const title = sidebar.querySelector('[data-group-id="today"] > .sb-date-title');
            Object.defineProperty(document, 'activeElement', { configurable: true, value: title });
            sidebar.reloadTaskList();
            // linkedom 的 focus 不更新 activeElement，按既有范式断言 focus 的接收者
            expect(focus.mock.contexts.at(-1)).toBe(sidebar.querySelector('[data-group-id="today"] > .sb-date-title'));
        } finally {
            if (activeElement) Object.defineProperty(document, 'activeElement', activeElement);
            else Reflect.deleteProperty(document, 'activeElement');
            focus.mockRestore();
        }
    });

    test('多选可见行与区间选跳过收起分组里的行', () => {
        // Shift 区间选以渲染顺序取连续区间：收起分组若不排除，锚点/target 落在
        // 隐藏行上时区间会被隐藏行撑爆
        setupHistory();
        sidebar._collapsedDateGroupIds = new Set(['pinned']);
        sidebar.reloadTaskList();

        const visible = sidebar._visibleRowTaskIds();
        expect(visible).not.toContain('pinned');
        expect(visible).toContain('root');
        const row = sidebar.querySelector('.sb-task-row[data-task_id="pinned"]');
        expect(row.closest('[inert]')).not.toBeNull();
        expect(row.closest('.sb-task-group[data-collapsed]')).not.toBeNull();
    });
});
