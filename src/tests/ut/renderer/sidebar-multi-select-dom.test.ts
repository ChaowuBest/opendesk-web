// 侧边栏任务多选 DOM 集成测试：在 linkedom 环境下验证
// 右键菜单入口、多选形态渲染、独立右键菜单与退出逻辑。
import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

const showConfirmModal = jest.fn(async () => true);

describe('sidebar multi-select', () => {
    beforeAll(async () => {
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
                observe() {}
                disconnect() {}
            },
            ResizeObserver: class {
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
        } as any;
        window.taskManagerAPI = {
            getTaskList: async () => [],
            getTaskView: async () => ({ favorited_tasks: [], legacy_favorites_migrated: true }),
            subscribeTaskListUpdate: jest.fn(async () => () => undefined),
            getTaskInfo: async () => ({}),
            removeTask: jest.fn(async (id: string) => [id])
        } as any;
        window.globalControlAPI = {
            openTask: jest.fn(() => undefined),
            openHomePage: () => undefined,
            removeTaskViewCache: jest.fn(),
            clearAllTaskViewCache: () => undefined
        } as any;
        await jest.unstable_mockModule('../../../renderer/components/confirmModal.ts', () => ({
            escapeModalText: (text: string) => text,
            showConfirmModal,
            bindOverlayDismiss: () => undefined,
            MODAL_CSS: '',
            renderIcon: () => '',
            CLOSE_SVG: '',
            detectDarkMode: () => false,
            MODAL_ANIM_DURATION_OUT: 0
        }));
        await import('../../../renderer/components/sidebar.js');
    });

    beforeEach(() => {
        document.body.innerHTML = '';
        document.documentElement.dataset.theme = 'light';
        (window.globalControlAPI.openTask as any).mockClear?.();
        (window.taskManagerAPI.removeTask as any).mockClear?.();
        (window.globalControlAPI.removeTaskViewCache as any).mockClear?.();
    });

    function createSidebar() {
        const sidebar = document.createElement('main-sidebar');
        document.body.appendChild(sidebar);
        return sidebar as any;
    }

    test('常规右键菜单含「选择多个任务」与「删除当前分类全部任务」', () => {
        const sidebar = createSidebar();
        sidebar.taskList = [{ task_id: 'task_1', task_name: 'T1', created_at: Date.now(), updated_at: Date.now() }];
        sidebar._showContextMenu(100, 100, 'task_1');

        const menu = document.querySelector('#task-context-menu') as HTMLElement;
        expect(menu).not.toBeNull();
        const actions = Array.from(menu.querySelectorAll('[data-action]')).map((el) => el.getAttribute('data-action'));
        expect(actions).toContain('multi-select');
        // 删除任务与删除全部任务之间必须存在删除当前分类项
        expect(actions.indexOf('delete-group')).toBeGreaterThan(actions.indexOf('delete'));
        expect(actions.indexOf('delete-group')).toBeLessThan(actions.indexOf('delete-all'));
    });

    test('工作空间任务右键只保留带名称的分类删除入口', () => {
        const sidebar = createSidebar();
        sidebar._taskView = 'workspace';
        sidebar.taskList = [{ task_id: 'a', task_name: 'A', workspace: '/projects/OpenDesk' }];
        sidebar._showContextMenu(10, 10, 'a');
        const menu = sidebar.querySelector('#task-context-menu');
        expect(menu.querySelector('[data-action="delete-group"]').textContent).toContain('删除OpenDesk中的任务');
        expect(menu.querySelector('[data-action="delete-workspace"]')).toBeNull();
    });

    test.each(['time', 'workspace'])('%s 视图从归档标题确认删除，仅删除已归档的根任务树', async (view) => {
        const sidebar = createSidebar();
        await sidebar._pinnedTasksLoadPromise;
        sidebar._taskView = view;
        sidebar.taskList = [
            { task_id: 'a', task_name: 'A' },
            { task_id: 'child', task_name: 'Child', parent_id: 'a' },
            { task_id: 'b', task_name: 'B' },
            { task_id: 'normal', task_name: 'Normal' },
            { task_id: 'pinned', task_name: 'Pinned' }
        ];
        sidebar._archivedTaskIds = new Set(['a', 'b']);
        sidebar._pinnedTaskIds = new Set(['pinned']);
        sidebar.reloadTaskList();
        showConfirmModal.mockClear();
        const deleteGroup = jest.spyOn(sidebar, '_deleteTasksInGroup');
        const clickDelete = async () => {
            sidebar.querySelector('[data-group-id="archived"] .sb-date-title').dispatchEvent(new Event('contextmenu'));
            const button = sidebar.querySelector('#task-group-context-menu [data-action="delete-archived"]');
            expect(button?.textContent).toContain('删除所有已归档任务');
            button.click();
            await deleteGroup.mock.results.at(-1)?.value;
        };
        showConfirmModal.mockResolvedValueOnce(false);
        await clickDelete();
        expect(showConfirmModal).toHaveBeenCalledWith(
            expect.objectContaining({
                title: '删除所有已归档任务',
                message: expect.stringContaining('<b>2</b>'),
                danger: true,
                challenge: expect.any(String)
            })
        );
        expect(window.taskManagerAPI.removeTask).not.toHaveBeenCalled();
        await clickDelete();
        expect(window.taskManagerAPI.removeTask).toHaveBeenCalledTimes(2);
        expect(window.taskManagerAPI.removeTask).toHaveBeenCalledWith('a', true, true);
        expect(window.taskManagerAPI.removeTask).toHaveBeenCalledWith('b', true, true);
    });

    test('确认期间移出归档或新归档的任务都不在本次删除范围内', async () => {
        const sidebar = createSidebar();
        await sidebar._pinnedTasksLoadPromise;
        sidebar.taskList = [
            { task_id: 'a', task_name: 'A' },
            { task_id: 'b', task_name: 'B' },
            { task_id: 'c', task_name: 'C' }
        ];
        sidebar._archivedTaskIds = new Set(['a', 'b']);
        showConfirmModal.mockImplementationOnce(async () => {
            sidebar._archivedTaskIds = new Set(['b', 'c']);
            return true;
        });
        await sidebar._deleteTasksInGroup(sidebar._findTaskGroupById('archived'));
        expect(window.taskManagerAPI.removeTask).toHaveBeenCalledTimes(1);
        expect(window.taskManagerAPI.removeTask).toHaveBeenCalledWith('b', true, true);
    });

    test('取消工作空间归档不写入，确认时重新排除忙碌和置顶任务，不追加新任务', async () => {
        const sidebar = createSidebar();
        await sidebar._pinnedTasksLoadPromise;
        const task = (task_id: string) => ({ task_id, task_name: task_id, workspace: '/ws' });
        sidebar.taskList = ['a', 'b', 'c'].map(task);
        const archive = jest.fn(async (_workspace: string, ids: string[]) => ({
            archived_tasks: ids,
            favorited_tasks: ['b']
        }));
        window.taskManagerAPI.archiveWorkspaceTasks = archive;
        showConfirmModal.mockResolvedValueOnce(false);
        await sidebar._archiveTasksInWorkspace('/ws');
        expect(archive).not.toHaveBeenCalled();
        showConfirmModal.mockImplementationOnce(async () => {
            sidebar._waitingTaskIds.add('a');
            sidebar._pinnedTaskIds.add('b');
            sidebar.taskList.push(task('new'));
            return true;
        });
        await sidebar._archiveTasksInWorkspace('/ws');
        expect(archive).toHaveBeenCalledTimes(1);
        expect(archive).toHaveBeenCalledWith('/ws', ['c']);
        showConfirmModal.mockClear();
        await sidebar._archiveTasksInWorkspace('/empty');
        expect(showConfirmModal).not.toHaveBeenCalled();
    });

    test('工作空间确认期间归档的任务不再删除，其余任务带普通分组保护', async () => {
        const sidebar = createSidebar();
        await sidebar._pinnedTasksLoadPromise;
        sidebar.taskList = ['a', 'b'].map((task_id) => ({ task_id, task_name: task_id, workspace: '/ws' }));
        showConfirmModal.mockImplementationOnce(async () => {
            sidebar._archivedTaskIds.add('a');
            return true;
        });
        await sidebar._deleteTasksInWorkspace('/ws');
        expect(window.taskManagerAPI.removeTask).toHaveBeenCalledTimes(1);
        expect(window.taskManagerAPI.removeTask).toHaveBeenCalledWith('b', true, false);
    });

    test('时间视图下分组删除项文案为「删除更早的任务」这类形式', () => {
        const sidebar = createSidebar();
        // 构造一个活动时间在 3 天前的任务 → earlier 分组
        const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
        sidebar.taskList = [{ task_id: 'task_w', task_name: 'W', created_at: threeDaysAgo, updated_at: threeDaysAgo }];
        sidebar._showContextMenu(100, 100, 'task_w');
        const menu = document.querySelector('#task-context-menu') as HTMLElement;
        const label = menu.querySelector('[data-action="delete-group"] .ctx-label') as HTMLElement;
        expect(label.textContent).toContain('更早');
    });

    test('进入多选后行内状态图标替换为圆形选择框，选中态有 is-checked', () => {
        const sidebar = createSidebar();
        sidebar.taskList = [
            { task_id: 'a', task_name: 'A', task_status: 'success', created_at: Date.now(), updated_at: Date.now() },
            { task_id: 'b', task_name: 'B', task_status: 'failed', created_at: Date.now(), updated_at: Date.now() }
        ];
        sidebar._enterMultiSelect();
        expect(sidebar._multiSelect).toBe(true);

        const rows = sidebar.querySelectorAll('.task-item.sb-task-row');
        expect(rows.length).toBe(2);
        for (const row of rows) {
            expect(row.querySelector('.sb-running-spinner')).toBeNull();
            expect(row.querySelector('.sb-task-result')).toBeNull();
            expect(row.querySelector('.sb-multi-checkbox')).not.toBeNull();
        }
        // 预选 a 后重渲染，a 的圆形选择框带 is-checked
        sidebar._enterMultiSelect(new Set(['a']));
        const rowA = sidebar.querySelector('.task-item[data-task_id="a"]') as HTMLElement;
        expect(rowA.querySelector('.sb-multi-checkbox').classList.contains('is-checked')).toBe(true);
        const rowB = sidebar.querySelector('.task-item[data-task_id="b"]') as HTMLElement;
        expect(rowB.querySelector('.sb-multi-checkbox').classList.contains('is-checked')).toBe(false);
    });

    test('多选态右键菜单显示归档和删除的数量，点击归档后退出多选', async () => {
        const sidebar = createSidebar();
        await sidebar._pinnedTasksLoadPromise;
        const archived: string[] = [];
        window.taskManagerAPI.toggleArchiveTask = async (id: string) => {
            archived.push(id);
            return { favorited_tasks: [], archived_tasks: [...archived] };
        };
        sidebar.taskList = [
            { task_id: 'a', task_name: 'A', created_at: Date.now(), updated_at: Date.now() },
            { task_id: 'b', task_name: 'B', created_at: Date.now(), updated_at: Date.now() }
        ];
        sidebar._enterMultiSelect(new Set(['a', 'b']));
        sidebar._showMultiSelectContextMenu(50, 50);

        const menu = document.querySelector('#task-multi-select-menu') as HTMLElement;
        expect(menu).not.toBeNull();
        const items = Array.from(menu.querySelectorAll('[data-action]'));
        expect(items.map((item) => item.getAttribute('data-action'))).toEqual(['archive-selected', 'delete-selected']);
        expect(items[0].textContent).toContain(
            sidebar._t('renderer.sidebar.archiveSelectedTasksWithCount', { count: 2 })
        );
        expect(items[1].textContent).toContain('2');
        // 常规菜单不应同时出现
        expect(document.querySelector('#task-context-menu')).toBeNull();
        (items[0] as HTMLElement).click();
        await sidebar._pinnedTasksToggleSettled();
        expect(archived).toEqual(['a', 'b']);
        expect(sidebar._multiSelect).toBe(false);
        expect(menu.isConnected).toBe(false);
    });

    test('批量归档共用任务树索引，执行时仍检查最新等待状态', async () => {
        const sidebar = createSidebar();
        await sidebar._pinnedTasksLoadPromise;
        let reads = 0;
        sidebar.taskList = ['a', 'b', 'c'].map((task_id) => ({
            task_id,
            task_name: task_id,
            get parent_id() {
                reads++;
                return undefined;
            }
        }));
        const calls: string[] = [];
        window.taskManagerAPI.toggleArchiveTask = async (id: string) => {
            calls.push(id);
            sidebar._waitingTaskIds.add('c');
            return { favorited_tasks: [], archived_tasks: [...calls] };
        };
        sidebar._enterMultiSelect(new Set(['a', 'b', 'c']));
        reads = 0;
        const pending = sidebar._archiveSelectedTasks();
        const synchronousReads = reads;
        await pending;
        expect(synchronousReads).toBeLessThanOrEqual(sidebar.taskList.length);
        expect(calls).toEqual(['a', 'b']);
    });

    test('批量归档跳过已归档任务以及有运行中子任务的任务', async () => {
        const sidebar = createSidebar();
        await sidebar._pinnedTasksLoadPromise;
        sidebar.taskList = [
            { task_id: 'a' },
            { task_id: 'b' },
            { task_id: 'child', parent_id: 'b', task_status: 'running' },
            { task_id: 'c' }
        ];
        sidebar._archivedTaskIds = new Set(['a']);
        const toggle = jest.fn(async (id: string) => ({ favorited_tasks: [], archived_tasks: ['a', id] }));
        window.taskManagerAPI.toggleArchiveTask = toggle;
        sidebar._enterMultiSelect(new Set(['a', 'b', 'c']));
        sidebar._showMultiSelectContextMenu(50, 50);
        sidebar.querySelector('[data-action="archive-selected"]').click();
        await sidebar._pinnedTasksToggleSettled();
        expect(toggle.mock.calls).toEqual([['c', true]]);
    });

    test('Ctrl 点选 toggle 选中集合，Shift 区间选覆盖锚点到目标', () => {
        const sidebar = createSidebar();
        sidebar.taskList = [
            { task_id: 't1', task_name: '1', created_at: Date.now(), updated_at: Date.now() },
            { task_id: 't2', task_name: '2', created_at: Date.now(), updated_at: Date.now() },
            { task_id: 't3', task_name: '3', created_at: Date.now(), updated_at: Date.now() }
        ];
        sidebar._enterMultiSelect();
        sidebar.reloadTaskList();

        sidebar._handleMultiSelectRowClick({ ctrlKey: true, shiftKey: false, stopPropagation: () => {} }, 't1');
        expect(sidebar._multiSelectIds).toEqual(new Set(['t1']));
        sidebar._handleMultiSelectRowClick({ ctrlKey: true, shiftKey: false, stopPropagation: () => {} }, 't1');
        expect(sidebar._multiSelectIds).toEqual(new Set());

        sidebar._handleMultiSelectRowClick({ ctrlKey: false, shiftKey: false, stopPropagation: () => {} }, 't1');
        sidebar._handleMultiSelectRowClick(
            { ctrlKey: false, metaKey: false, shiftKey: true, stopPropagation: () => {} },
            't3'
        );
        expect(sidebar._multiSelectIds).toEqual(new Set(['t1', 't2', 't3']));
    });

    test('多选态下点击行是 toggle 加选，不清空其它已选行', () => {
        const sidebar = createSidebar();
        sidebar.taskList = [
            { task_id: 'a', task_name: 'A', created_at: Date.now(), updated_at: Date.now() },
            { task_id: 'b', task_name: 'B', created_at: Date.now(), updated_at: Date.now() },
            { task_id: 'c', task_name: 'C', created_at: Date.now(), updated_at: Date.now() }
        ];
        sidebar._enterMultiSelect(new Set(['a']));

        const rowB = sidebar.querySelector('.task-item[data-task_id="b"]') as HTMLElement;
        rowB.dispatchEvent(new (window as any).Event('click', { bubbles: true }));
        expect(sidebar._multiSelectIds).toEqual(new Set(['a', 'b']));

        // 再点一次 b 取消，a 仍在（不能变成「只选 a」或「清空」）
        rowB.dispatchEvent(new (window as any).Event('click', { bubbles: true }));
        expect(sidebar._multiSelectIds).toEqual(new Set(['a']));

        // 点未选中的 c 也是加选，多选形态保持不变
        const rowC = sidebar.querySelector('.task-item[data-task_id="c"]') as HTMLElement;
        rowC.dispatchEvent(new (window as any).Event('click', { bubbles: true }));
        expect(sidebar._multiSelectIds).toEqual(new Set(['a', 'c']));
        expect(sidebar._multiSelect).toBe(true);
    });

    test('触屏轻点列表内的行不退出多选，列表外触摸才退出', () => {
        const sidebar = createSidebar();
        sidebar.taskList = [
            { task_id: 'a', task_name: 'A', created_at: Date.now(), updated_at: Date.now() },
            { task_id: 'b', task_name: 'B', created_at: Date.now(), updated_at: Date.now() }
        ];
        sidebar._enterMultiSelect(new Set(['a']));

        const rowB = sidebar.querySelector('.task-item[data-task_id="b"]') as HTMLElement;
        rowB.dispatchEvent(new (window as any).Event('touchstart', { bubbles: true }));
        expect(sidebar._multiSelect).toBe(true);
        // 轻点照常生成合成 click → toggle 加选
        rowB.dispatchEvent(new (window as any).Event('click', { bubbles: true }));
        expect(sidebar._multiSelectIds).toEqual(new Set(['a', 'b']));
        expect(sidebar._multiSelect).toBe(true);

        // 列表外的触屏（如侧边栏头部）退出多选
        const outside = document.createElement('div');
        document.body.appendChild(outside);
        outside.dispatchEvent(new (window as any).Event('touchstart', { bubbles: true }));
        expect(sidebar._multiSelect).toBe(false);
    });

    test('Esc 退出多选并恢复常规渲染', async () => {
        const sidebar = createSidebar();
        sidebar.taskList = [{ task_id: 'a', task_name: 'A', created_at: Date.now(), updated_at: Date.now() }];
        sidebar._enterMultiSelect(new Set(['a']));
        expect(sidebar._multiSelect).toBe(true);

        const escEvent: any = new (window as any).Event('keydown');
        escEvent.key = 'Escape';
        document.dispatchEvent(escEvent);
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(sidebar._multiSelect).toBe(false);
        // connectedCallback 里 getTaskList 的异步回调会把 taskList 覆盖为 []，重新赋值再验证渲染
        sidebar.taskList = [{ task_id: 'a', task_name: 'A', created_at: Date.now(), updated_at: Date.now() }];
        sidebar.reloadTaskList();
        const row = sidebar.querySelector('.task-item[data-task_id="a"]') as HTMLElement;
        expect(row).not.toBeNull();
        expect(row.querySelector('.sb-multi-checkbox')).toBeNull();
    });

    test('多选态点击当前任务的子任务会打开子任务', () => {
        const sidebar = createSidebar();
        sidebar.taskList = [
            { task_id: 'root', task_name: 'R', task_status: 'running', updated_at: new Date().toISOString() },
            { task_id: 'child', parent_id: 'root', task_name: 'C', task_status: 'running' }
        ];
        sidebar.currentTaskId = 'root';
        sidebar._enterMultiSelect();
        const child = sidebar.querySelector('.sb-history-subtask') as HTMLElement;
        child.dispatchEvent(new (window as any).Event('click', { bubbles: true }));

        expect(sidebar._multiSelectIds.size).toBe(0);
        expect(window.globalControlAPI.openTask).toHaveBeenCalledWith('child');
    });

    test('多选批量删除过滤置顶任务并在全部被滤除时不弹确认', async () => {
        const sidebar = createSidebar();
        sidebar.taskList = [
            { task_id: 'fav', task_name: 'F', created_at: Date.now(), updated_at: Date.now() },
            { task_id: 'plain', task_name: 'P', created_at: Date.now(), updated_at: Date.now() }
        ];
        await sidebar._pinnedTasksLoadPromise;
        sidebar._pinnedTaskIds = new Set(['fav']);
        sidebar._enterMultiSelect(new Set(['fav', 'plain']));
        showConfirmModal.mockClear();

        const confirmed = await sidebar._confirmAndDeleteTasks(['fav', 'plain']);

        expect(confirmed).toBe(true);
        expect(showConfirmModal).toHaveBeenCalledTimes(1);
        // 确认弹窗数量 = 过滤后的待删数，置顶任务不被删除
        const call = showConfirmModal.mock.calls[0][0];
        expect(call.message).toContain('1');
        expect(window.taskManagerAPI.removeTask).not.toHaveBeenCalledWith('fav', true, false);
        expect(window.taskManagerAPI.removeTask).toHaveBeenCalledWith('plain', true, false);
    });

    test('多选删除路径全部命中置顶任务时不弹确认直接跳过', async () => {
        const sidebar = createSidebar();
        sidebar.taskList = [{ task_id: 'fav', task_name: 'F', created_at: Date.now(), updated_at: Date.now() }];
        await sidebar._pinnedTasksLoadPromise;
        sidebar._pinnedTaskIds = new Set(['fav']);
        sidebar._enterMultiSelect(new Set(['fav']));
        showConfirmModal.mockClear();

        const confirmed = await sidebar._confirmAndDeleteTasks(['fav']);

        expect(confirmed).toBe(false);
        expect(showConfirmModal).not.toHaveBeenCalled();
        expect(window.taskManagerAPI.removeTask).not.toHaveBeenCalled();
    });

    test('批量删除包含当前打开任务时先回主页再开始删除（三个批量路径口径一致）', async () => {
        // 多选批量删除
        const sidebar = createSidebar();
        sidebar.taskList = [
            { task_id: 'cur', task_name: 'C', created_at: Date.now(), updated_at: Date.now() },
            { task_id: 'plain', task_name: 'P', created_at: Date.now(), updated_at: Date.now() }
        ];
        sidebar.currentTaskId = 'cur';
        sidebar._updateTaskHighlight = jest.fn();
        sidebar._enterMultiSelect(new Set(['cur', 'plain']));
        showConfirmModal.mockClear();

        await sidebar._confirmAndDeleteTasks(['cur', 'plain']);

        const homeIndex = (window.globalControlAPI.openTask as any).mock.invocationCallOrder[0];
        const removeIndex = (window.taskManagerAPI.removeTask as any).mock.invocationCallOrder[0];
        expect(window.globalControlAPI.openTask).toHaveBeenCalledWith(null);
        // 先回主页，再执行第一个删除
        expect(homeIndex).toBeLessThan(removeIndex);

        // 分组删除同样先回主页（清 mock 后独立断言，避免 invocationCallOrder 跨用例累计错位）
        (window.globalControlAPI.openTask as any).mockClear();
        (window.taskManagerAPI.removeTask as any).mockClear();
        const sidebar2 = createSidebar();
        sidebar2.taskList = [
            { task_id: 'g1', task_name: 'G1', created_at: Date.now(), updated_at: Date.now() },
            { task_id: 'g2', task_name: 'G2', created_at: Date.now(), updated_at: Date.now() }
        ];
        sidebar2.currentTaskId = 'g1';
        sidebar2._updateTaskHighlight = jest.fn();
        const group = sidebar2._findGroupByTaskId('g1');
        await sidebar2._deleteTasksInGroup(group);
        const homeIndex2 = (window.globalControlAPI.openTask as any).mock.invocationCallOrder[0];
        const removeIndex2 = (window.taskManagerAPI.removeTask as any).mock.invocationCallOrder[0];
        expect(homeIndex2).toBeLessThan(removeIndex2);
    });

    test('删除父任务时清理主进程返回的所有缓存，当前打开的后代被删除则返回主页', async () => {
        const sidebar = createSidebar();
        sidebar.taskList = [
            { task_id: 'parent', task_name: 'Parent' },
            { task_id: 'child', task_name: 'Child', parent_id: 'parent' }
        ];
        sidebar.currentTaskId = 'grandchild';
        const remove = jest.mocked(window.taskManagerAPI.removeTask);
        remove.mockResolvedValueOnce(['parent', 'child', 'grandchild']);

        await sidebar._confirmAndDeleteTask('parent');

        expect(remove).toHaveBeenCalledWith('parent', true);
        expect(window.globalControlAPI.removeTaskViewCache).toHaveBeenCalledWith('parent', true);
        expect(window.globalControlAPI.removeTaskViewCache).toHaveBeenCalledWith('child', true);
        expect(window.globalControlAPI.removeTaskViewCache).toHaveBeenCalledWith('grandchild', true);
        expect(window.globalControlAPI.openTask).toHaveBeenCalledWith(null);
        expect(sidebar.currentTaskId).toBeNull();
    });

    test('删除旧任务时不会把正在加载的另一任务切回主页', async () => {
        const sidebar = createSidebar();
        sidebar.taskList = [
            { task_id: 'old', task_name: 'Old' },
            { task_id: 'new', task_name: 'New' }
        ];
        sidebar.currentTaskId = 'old';
        window.globalControlAPI.getActiveTaskId = () => 'new';
        try {
            await sidebar._confirmAndDeleteTask('old');
            expect(window.globalControlAPI.removeTaskViewCache).toHaveBeenCalledWith('old', true);
            expect(window.globalControlAPI.openTask).not.toHaveBeenCalled();
        } finally {
            delete window.globalControlAPI.getActiveTaskId;
        }
    });

    test('切换时间和工作空间视图时退出多选', () => {
        const sidebar = createSidebar();
        sidebar.taskList = [
            { task_id: 'a', task_name: 'A', created_at: Date.now(), updated_at: Date.now() },
            { task_id: 'b', task_name: 'B', workspace: '/ws', created_at: Date.now(), updated_at: Date.now() }
        ];
        sidebar._taskView = 'workspace';
        sidebar.reloadTaskList();
        sidebar._enterMultiSelect(new Set(['a']));
        expect(sidebar._multiSelect).toBe(true);

        (sidebar.querySelector('[data-task-view="time"]') as HTMLElement).click();
        expect(sidebar._multiSelect).toBe(false);
        expect(sidebar._taskView).toBe('time');
        expect(sidebar.querySelector('[data-task-view="time"]').getAttribute('aria-pressed')).toBe('true');
    });

    test('侧边栏断开连接时清理多选菜单的 document dismiss 监听', async () => {
        const sidebar = createSidebar();
        sidebar.taskList = [{ task_id: 'a', task_name: 'A', created_at: Date.now(), updated_at: Date.now() }];
        sidebar._enterMultiSelect(new Set(['a']));
        sidebar._showMultiSelectContextMenu(50, 50);
        expect(sidebar._multiSelectMenuDismissHandler).not.toBeNull();

        sidebar.disconnectedCallback();
        expect(sidebar._multiSelectMenuDismissHandler).toBeNull();

        // 断开后菜单外点击不再触发任何处理器（无异常即通过）
        document.body.dispatchEvent(new (window as any).Event('click', { bubbles: true }));
    });

    test('菜单打开后立即关闭：延迟注册回调不得把 null 监听写进 document', async () => {
        const sidebar = createSidebar();
        sidebar.taskList = [
            { task_id: 'a', task_name: 'A', created_at: Date.now(), updated_at: Date.now() },
            { task_id: 'b', task_name: 'B', created_at: Date.now(), updated_at: Date.now() }
        ];
        sidebar._enterMultiSelect(new Set(['a', 'b']));
        sidebar._showMultiSelectContextMenu(50, 50);
        // 0ms 内关闭菜单，_multiSelectMenuDismissHandler 置 null；
        // 延迟注册回调若不校验会把 null 挂到 document，污染后续所有 click 冒泡
        sidebar._dismissMultiSelectMenu();
        expect(sidebar._multiSelectMenuDismissHandler).toBeNull();

        await new Promise((resolve) => setTimeout(resolve, 10));
        // 冒泡到 document 的 click 不应因坏监听抛错
        expect(() => document.body.dispatchEvent(new (window as any).Event('click', { bubbles: true }))).not.toThrow();
    });

    test('多选菜单与常规右键菜单互斥，不叠加显示', () => {
        const sidebar = createSidebar();
        sidebar.taskList = [
            { task_id: 'a', task_name: 'A', created_at: Date.now(), updated_at: Date.now() },
            { task_id: 'b', task_name: 'B', created_at: Date.now(), updated_at: Date.now() }
        ];
        sidebar._enterMultiSelect(new Set(['a', 'b']));
        sidebar._showMultiSelectContextMenu(50, 50);
        expect(document.querySelector('#task-multi-select-menu')).not.toBeNull();

        // 常规菜单打开时多选菜单应被收起
        sidebar._showContextMenu(60, 60, 'a');
        expect(document.querySelector('#task-multi-select-menu')).toBeNull();
        expect(document.querySelector('#task-context-menu')).not.toBeNull();

        // 反向：多选菜单打开时常规菜单应被收起
        sidebar._showMultiSelectContextMenu(70, 70);
        expect(document.querySelector('#task-context-menu')).toBeNull();
        expect(document.querySelector('#task-multi-select-menu')).not.toBeNull();
    });

    test('外部任务刷新剔除已消失的选中 id，计数不失真', () => {
        const sidebar = createSidebar();
        sidebar.taskList = [
            { task_id: 'a', task_name: 'A', created_at: Date.now(), updated_at: Date.now() },
            { task_id: 'b', task_name: 'B', created_at: Date.now(), updated_at: Date.now() }
        ];
        sidebar._enterMultiSelect(new Set(['a', 'b']));

        // 外部刷新：任务 b 已被其他入口删除（取本用例 sidebar 的订阅回调）
        const calls = (window.taskManagerAPI.subscribeTaskListUpdate as any).mock.calls;
        const subscriber = calls[calls.length - 1][0];
        subscriber([{ task_id: 'a', task_name: 'A', created_at: Date.now(), updated_at: Date.now() }]);

        expect(sidebar._multiSelectIds).toEqual(new Set(['a']));
        expect(window.globalControlAPI.removeTaskViewCache).toHaveBeenCalledWith('b', true);
    });

    test('确认弹窗打开期间 Esc 不退出多选', async () => {
        const sidebar = createSidebar();
        sidebar.taskList = [{ task_id: 'a', task_name: 'A', created_at: Date.now(), updated_at: Date.now() }];
        sidebar._enterMultiSelect(new Set(['a']));

        // 模拟确认弹窗遮罩挂在 body
        const overlay = document.createElement('div');
        overlay.className = 'od-confirm-modal-overlay';
        document.body.appendChild(overlay);

        const escEvent: any = new (window as any).Event('keydown');
        escEvent.key = 'Escape';
        document.dispatchEvent(escEvent);
        expect(sidebar._multiSelect).toBe(true);

        overlay.remove();
        document.dispatchEvent(escEvent);
        expect(sidebar._multiSelect).toBe(false);
    });

    test('原生 modal dialog（任务搜索弹窗）打开期间 Esc 不退出多选', () => {
        const sidebar = createSidebar();
        sidebar.taskList = [{ task_id: 'a', task_name: 'A', created_at: Date.now(), updated_at: Date.now() }];
        sidebar._enterMultiSelect(new Set(['a']));

        // 模拟任务搜索弹窗：原生 <dialog>.showModal()。linkedom 无 showModal 实现，
        // 直接置 open 属性——控制器只需探测「文档里有打开的原生 dialog」
        const dialog = document.createElement('dialog');
        dialog.setAttribute('open', '');
        document.body.appendChild(dialog);

        const escEvent: any = new (window as any).Event('keydown');
        escEvent.key = 'Escape';
        document.dispatchEvent(escEvent);
        // dialog 内部自管 Esc（cancel → hide），多选不应被连带退出
        expect(sidebar._multiSelect).toBe(true);

        dialog.removeAttribute('open');
        dialog.remove();
        document.dispatchEvent(escEvent);
        expect(sidebar._multiSelect).toBe(false);
    });

    test('经右键菜单进入多选保留既有选区（端到端 action 路径）', async () => {
        const sidebar = createSidebar();
        sidebar.taskList = [
            { task_id: 'a', task_name: 'A', created_at: Date.now(), updated_at: Date.now() },
            { task_id: 'b', task_name: 'B', created_at: Date.now(), updated_at: Date.now() }
        ];
        sidebar._enterMultiSelect(new Set(['a']));

        // 模拟运行区卡片在多选态走常规菜单 → 点「选择多个任务」
        sidebar._showContextMenu(60, 60, 'a');
        const menu = document.querySelector('#task-context-menu') as HTMLElement;
        const action = menu.querySelector('[data-action="multi-select"]') as HTMLElement;
        action.dispatchEvent(new (window as any).Event('click', { bubbles: true }));

        expect(sidebar._multiSelect).toBe(true);
        expect(sidebar._multiSelectIds).toEqual(new Set(['a']));
    });

    test('多选态分组删除完成后退出多选', async () => {
        const sidebar = createSidebar();
        sidebar.taskList = [
            { task_id: 'a', task_name: 'A', created_at: Date.now(), updated_at: Date.now() },
            { task_id: 'b', task_name: 'B', created_at: Date.now(), updated_at: Date.now() }
        ];
        sidebar._enterMultiSelect(new Set(['a']));

        const group = sidebar._findGroupByTaskId('a');
        await sidebar._deleteTasksInGroup(group);

        expect(sidebar._multiSelect).toBe(false);
        expect(window.taskManagerAPI.removeTask).toHaveBeenCalledWith('a', true, false);
    });
});
