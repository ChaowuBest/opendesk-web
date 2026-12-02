// 回归：运行区在每次任务列表刷新时整段重建 innerHTML，子任务列表的 <details open>
// 原本只由「有 running 子任务」推导。用户手动收起后，任意一次刷新都会把它重新展开
// （spinner 动画也随之从 0% 重播），看起来就像 UI 在反复自己动。
// 修复方式：记录用户对该任务子任务列表的折叠意图，渲染时优先采用。
//
// 但折叠意图不能永久压住自动展开：用户收起后父任务下仍有子任务开工时，
// 新子任务必须重新把列表顶开，否则「有新活动」这件事就完全无提示了。
// 因此意图带一个子任务集合签名，集合变化即失效、退回按 running 推导。
import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

const FIXED_NOW = new Date(2026, 6, 29, 12, 0, 0);

function ts(offsetMinutes: number): string {
    return new Date(FIXED_NOW.getTime() - offsetMinutes * 60_000).toISOString();
}

describe('sidebar running zone keeps user-collapsed subtasks collapsed', () => {
    let sidebar: any;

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
        document.body.innerHTML = '';
        document.documentElement.dataset.theme = 'light';
        sidebar = document.createElement('main-sidebar');
        document.body.appendChild(sidebar);
    });

    /** 一个运行中的父任务 + 一个运行中的子任务（子任务 running 时默认展开子任务列表） */
    function runningTaskList(): any[] {
        return [
            {
                task_id: 'parent',
                task_name: '父任务',
                task_status: 'running',
                updated_at: ts(1)
            },
            {
                task_id: 'child',
                task_name: '子任务',
                task_status: 'running',
                parent_id: 'parent',
                updated_at: ts(0)
            }
        ];
    }

    function subtasksDetails(): any {
        return sidebar.querySelector('.sb-running-subtasks');
    }

    test('默认按 running 子任务推导为展开', () => {
        sidebar.taskList = runningTaskList();
        sidebar.reloadTaskList();

        const details = subtasksDetails();
        expect(details).not.toBeNull();
        expect(details.hasAttribute('open')).toBe(true);
        // linkedom 不反射 <details open> 到 .open，手工同步以便点击逻辑读取
        details.open = true;
    });

    test('用户收起后，再次刷新不会把它重新展开', () => {
        sidebar.taskList = runningTaskList();
        sidebar.reloadTaskList();
        const first = subtasksDetails();
        first.open = true;

        // 用户点击 summary 收起（点击时 details.open 仍是旧的 true）
        first.querySelector('summary').dispatchEvent(new window.Event('click', { bubbles: true }));
        expect(sidebar._runningSubtasksUserState.get('parent').open).toBe(false);

        // 任意一次刷新（任务列表更新、设置变更等）都会重建这段 DOM
        sidebar.reloadTaskList();

        const second = subtasksDetails();
        expect(second).not.toBe(first);
        expect(second.hasAttribute('open')).toBe(false);
    });

    test('用户手动展开后，即使没有 running 子任务也保持展开', () => {
        sidebar.taskList = [
            {
                task_id: 'parent2',
                task_name: '父任务2',
                task_status: 'running',
                updated_at: ts(1)
            },
            {
                task_id: 'child2',
                task_name: '已完成的子任务',
                task_status: 'completed',
                parent_id: 'parent2',
                updated_at: ts(0)
            }
        ];
        sidebar.reloadTaskList();
        const first = subtasksDetails();
        // 没有 running 子任务，默认收起
        expect(first.hasAttribute('open')).toBe(false);
        first.open = false;

        first.querySelector('summary').dispatchEvent(new window.Event('click', { bubbles: true }));
        expect(sidebar._runningSubtasksUserState.get('parent2').open).toBe(true);

        sidebar.reloadTaskList();
        expect(subtasksDetails().hasAttribute('open')).toBe(true);
    });

    test('用户收起后子任务集合变了（新增子任务），仍要自动展开提醒', () => {
        sidebar.taskList = runningTaskList();
        sidebar.reloadTaskList();
        const first = subtasksDetails();
        first.open = true;

        // 用户收起
        first.querySelector('summary').dispatchEvent(new window.Event('click', { bubbles: true }));
        sidebar.reloadTaskList();
        expect(subtasksDetails().hasAttribute('open')).toBe(false);

        // 父任务下新增一个正在运行的子任务：这是「有新活动」信号，
        // 上一次的收起意图不能把它压住，列表必须重新展开
        sidebar.taskList = [
            ...runningTaskList(),
            {
                task_id: 'child-new',
                task_name: '新子任务',
                task_status: 'running',
                parent_id: 'parent',
                updated_at: ts(0)
            }
        ];
        sidebar.reloadTaskList();

        expect(subtasksDetails().hasAttribute('open')).toBe(true);
    });

    test('用户收起后子任务完成（集合不变，仅状态变化），仍保持收起', () => {
        sidebar.taskList = runningTaskList();
        sidebar.reloadTaskList();
        const first = subtasksDetails();
        first.open = true;

        first.querySelector('summary').dispatchEvent(new window.Event('click', { bubbles: true }));
        sidebar.reloadTaskList();
        expect(subtasksDetails().hasAttribute('open')).toBe(false);

        // 子任务从 running 变成 completed：集合没变，只是纯进度刷新，
        // 不能因为这次刷新把用户收起的列表重新顶开（这正是原先的 bug）
        sidebar.taskList = [
            {
                task_id: 'parent',
                task_name: '父任务',
                task_status: 'running',
                updated_at: ts(1)
            },
            {
                task_id: 'child',
                task_name: '子任务',
                task_status: 'completed',
                parent_id: 'parent',
                updated_at: ts(0)
            }
        ];
        sidebar.reloadTaskList();

        expect(subtasksDetails().hasAttribute('open')).toBe(false);
    });

    test('任务离开运行区后丢弃其折叠记录', () => {
        sidebar.taskList = runningTaskList();
        sidebar.reloadTaskList();
        subtasksDetails()
            .querySelector('summary')
            .dispatchEvent(new window.Event('click', { bubbles: true }));
        expect(sidebar._runningSubtasksUserState.has('parent')).toBe(true);

        // 父任务结束后不再出现在运行区
        sidebar.taskList = [
            {
                task_id: 'other',
                task_name: '另一个运行中任务',
                task_status: 'running',
                updated_at: ts(1)
            }
        ];
        sidebar.reloadTaskList();

        expect(sidebar._runningSubtasksUserState.has('parent')).toBe(false);
    });

    test('运行区被清空时同样丢弃全部折叠记录', () => {
        sidebar.taskList = runningTaskList();
        sidebar.reloadTaskList();
        subtasksDetails()
            .querySelector('summary')
            .dispatchEvent(new window.Event('click', { bubbles: true }));
        expect(sidebar._runningSubtasksUserState.size).toBe(1);

        // 所有任务结束：运行区没有内容可渲染，走的是另一条早返回分支。
        // 清理必须在那条分支之前完成，否则这些记录会一直留到下次有任务运行才被顺带清理。
        sidebar.taskList = [
            { task_id: 'parent', task_name: '父任务', task_status: 'completed', updated_at: ts(1) },
            { task_id: 'child', task_name: '子任务', task_status: 'completed', parent_id: 'parent', updated_at: ts(0) }
        ];
        sidebar.reloadTaskList();

        expect(sidebar._runningSubtasksUserState.size).toBe(0);
    });
});
