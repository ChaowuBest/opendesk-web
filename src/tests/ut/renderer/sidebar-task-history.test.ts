import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

const FIXED_NOW = new Date(2026, 6, 29, 12, 0, 0);

function ts(offsetMinutes: number): string {
    return new Date(FIXED_NOW.getTime() - offsetMinutes * 60_000).toISOString();
}

describe('sidebar task history', () => {
    let sidebar: any;
    const storage = new Map<string, string>();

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
                observe() {}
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
            getTaskList: () => new Promise(() => {}),
            subscribeTaskListUpdate: async () => () => undefined,
            getTaskInfo: async () => ({})
        };
        await import('../../../renderer/components/sidebar.js');
    });

    beforeEach(() => {
        (window as any).globalControlAPI = { openTask: jest.fn() };
        jest.setSystemTime(FIXED_NOW);
        storage.clear();
        storage.set('od_favorited_tasks', JSON.stringify(['pinned']));
        document.body.innerHTML = '';
        document.documentElement.dataset.theme = 'light';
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
        sidebar.reloadTaskList();
    }

    test('migrates the saved favorite IDs to the sole pinned group and unpins without opening the task', () => {
        setupHistory();
        const ids = [...sidebar.querySelectorAll('.is-date-group')].map((group: HTMLElement) => group.dataset.groupId);
        expect(ids).toEqual(['pinned', 'today', 'earlier']);
        expect(sidebar.querySelectorAll('.sb-task-row[data-task_id="pinned"]')).toHaveLength(1);
        expect(sidebar.querySelector('[data-group-id="pinned"] [data-pin-task="pinned"]')).not.toBeNull();
        expect(sidebar.querySelector('[data-task_id="automatic"]')).toBeNull();
        expect(sidebar.querySelector('[data-favorites-toggle]')).toBeNull();

        sidebar.querySelector('[data-pin-task="pinned"]').click();
        expect(sidebar.querySelector('[data-group-id="earlier"] [data-task_id="pinned"]')).not.toBeNull();
        expect(JSON.parse(storage.get('od_favorited_tasks')!)).toEqual([]);
        expect(sidebar.currentTaskId).not.toBe('pinned');
        sidebar.querySelector('[data-pin-task="pinned"]').click();
        expect(JSON.parse(storage.get('od_favorited_tasks')!)).toEqual(['pinned']);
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

    test('places pinned tasks above workspaces and moves them back when unpinned', () => {
        setupHistory();
        sidebar.querySelector('[data-task-view="workspace"]').click();
        const groups = () => sidebar.querySelector('.sb-task-groups');
        expect(groups().firstElementChild.dataset.groupId).toBe('pinned');
        expect(sidebar.querySelector('[data-group-id="workspace:/projects/OpenDesk"]').hasAttribute('open')).toBe(true);
        expect(sidebar.querySelectorAll('.sb-task-row[data-task_id="pinned"]')).toHaveLength(1);

        sidebar.querySelector('[data-group-id="pinned"] [data-pin-task="pinned"]').click();
        expect(sidebar.querySelector('[data-group-id="pinned"]')).toBeNull();
        const workspace = sidebar.querySelector('[data-group-id="workspace:/projects/Other"]');
        expect(workspace.hasAttribute('open')).toBe(true);
        workspace.querySelector('[data-pin-task="pinned"]').click();

        sidebar.querySelector('[data-task-view="time"]').click();
        expect(groups().firstElementChild.dataset.groupId).toBe('pinned');
        expect(groups().firstElementChild.querySelector('[data-pin-task="pinned"]')).not.toBeNull();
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
                return [{ finished: new Promise<void>((resolve) => animations.set(this, resolve)) }];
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
        expect(summary.querySelectorAll('svg')).toHaveLength(1);
        expect(summary.querySelector('svg.sb-workspace-icon .sb-folder-closed')).not.toBeNull();
        expect(summary.querySelector('svg.sb-workspace-icon .sb-folder-open')).not.toBeNull();
    });

    test('shows the same activity time or date in both views', () => {
        setupHistory();
        const stamp = (id: string) => sidebar.querySelector(`[data-task_id="${id}"] .sb-task-time`)?.textContent;
        const today = new Date(ts(1)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const earlier = new Date(ts(2_100)).toLocaleDateString([], { month: 'short', day: 'numeric' });

        expect(stamp('root')).toBe(today);
        expect(stamp('older')).toBe(earlier);
        sidebar.querySelector('[data-task-view="workspace"]').click();
        expect(stamp('root')).toBe(today);
        sidebar.querySelector('[data-group-id="workspace:/projects/Other"] summary').click();
        expect(stamp('older')).toBe(earlier);
    });

    test('places the pin before the timestamp on both pinned and regular tasks', () => {
        setupHistory();
        delete sidebar.taskList.find((task: { task_id: string }) => task.task_id === 'older').updated_at;
        sidebar.reloadTaskList();
        for (const id of ['pinned', 'root', 'older']) {
            const row = sidebar.querySelector(`.sb-task-row[data-task_id="${id}"]`);
            const timestamp = row.querySelector('[data-pin-task]').nextElementSibling;
            expect(timestamp?.classList.contains('sb-task-time')).toBe(true);
            if (id === 'older') expect(timestamp.textContent).toBe('');
        }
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

    test('keeps a previously saved subtask accessible by pinning its workspace task', () => {
        storage.set('od_favorited_tasks', JSON.stringify(['child']));
        sidebar.remove();
        sidebar = document.createElement('main-sidebar');
        document.body.appendChild(sidebar);
        setupHistory();

        expect(sidebar.querySelector('[data-group-id="pinned"] [data-task_id="root"]')).not.toBeNull();
        expect(JSON.parse(storage.get('od_favorited_tasks')!)).toEqual(['root']);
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

    test('keeps separately expanded workspaces open across refreshes', () => {
        setupHistory();
        sidebar.querySelector('[data-task-view="workspace"]').click();
        const other = () => sidebar.querySelector('[data-group-id="workspace:/projects/Other"]');
        const desk = () => sidebar.querySelector('[data-group-id="workspace:/projects/OpenDesk"]');
        expect(desk().hasAttribute('open')).toBe(true);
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
});
