import { jest } from '@jest/globals';
import type { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { t } from '../../../main/applications/channelmgr/locale/index.js';
import { ChannelMgrApplication } from '../../../main/applications/channelmgr/app.js';
import { ChannelMessageRouter, type ChannelSessionRef } from '../../../main/applications/channelmgr/router.js';
import { ActiveTaskRegistry } from '../../../main/applications/channelmgr/dispatch/registry.js';

function createTask() {
    return {
        task_id: 'retry-task',
        task_status: 'running',
        origin: { type: 'channel', channel: 'test', accountId: 'account', recipientId: 'user-a' },
        addSubscriber: jest.fn(() => 'subscription'),
        removeSubscriber: jest.fn()
    } as unknown as TaskState;
}

const sessionA: ChannelSessionRef = { channel: 'test', accountId: 'account', recipientId: 'user-a' };
const sessionB: ChannelSessionRef = { channel: 'test', accountId: 'account', recipientId: 'user-b' };

/** 仅为直接挂载的单测提供会话绑定；真实生命周期在下方使用 router 验证。 */
function stubRouter(app: ChannelMgrApplication, task?: TaskState): void {
    (app as any).router = { getActiveSessionTaskId: () => task?.task_id };
}

describe('channel retry notifier lifecycle', () => {
    test('多会话绑定同一任务按引用计数卸载：任一会话解绑不影响其余会话的订阅', () => {
        const app = new ChannelMgrApplication();
        const task = createTask();
        stubRouter(app, task);

        app.attachRetryNotifier(task, sessionA);
        app.attachRetryNotifier(task, sessionB);
        expect(task.addSubscriber).toHaveBeenCalledTimes(1);

        app.detachRetryNotifier('retry-task', sessionA);
        expect(task.removeSubscriber).not.toHaveBeenCalled();

        app.detachRetryNotifier('retry-task', sessionB);
        expect(task.removeSubscriber).toHaveBeenCalledTimes(1);
    });

    test('重复挂载/解绑幂等；卸载后重新绑定正常重挂', () => {
        const app = new ChannelMgrApplication();
        const task = createTask();
        stubRouter(app, task);

        app.attachRetryNotifier(task, sessionA);
        app.attachRetryNotifier(task, sessionA);
        expect(task.addSubscriber).toHaveBeenCalledTimes(1);

        app.detachRetryNotifier('retry-task', sessionA);
        app.detachRetryNotifier('retry-task', sessionA);
        expect(task.removeSubscriber).toHaveBeenCalledTimes(1);

        app.attachRetryNotifier(task, sessionA);
        expect(task.addSubscriber).toHaveBeenCalledTimes(2);
    });

    test('旁路删除的任务在下一次对账时回收滞留订阅器', () => {
        const app = new ChannelMgrApplication();
        const task = createTask();
        stubRouter(app, task);
        app.attachRetryNotifier(task, sessionA);

        // 任务已从管理器列表删除：对账通过保存的原对象退订，不向管理器反查。
        (app as any).router = { listChannelTaskBindings: () => [] };
        (app as any).reconcileRetryNotifiers();
        expect(task.removeSubscriber).toHaveBeenCalledTimes(1);

        // 滞留条目已清：重新绑定同一对象会创建新订阅器而非幂等跳过
        stubRouter(app, task);
        app.attachRetryNotifier(task, sessionA);
        expect(task.addSubscriber).toHaveBeenCalledTimes(2);
    });
});

function createRouterHarness() {
    const app = new ChannelMgrApplication();
    const task = createTask();
    const tasks = [task];
    const manager = { tasks, getTask: jest.fn((id: string) => tasks.find((item) => item.task_id === id)) };
    const router = new ChannelMessageRouter(manager as unknown as TaskManagerState, '/workspace');
    jest.spyOn(app as any, 'createActiveTaskStore').mockReturnValue({ load: () => undefined, save: () => {} });
    app.configureRouter(router);
    return { app, router, manager, task, tasks };
}

test('reconciliation never loads task contexts and rebuilds all persisted session references', () => {
    const { app, router, manager, task } = createRouterHarness();
    const registry = new ActiveTaskRegistry({
        load: () => ({
            'test:account:user-a': { taskId: task.task_id, updatedAt: 1 },
            'test:account:user-b': { taskId: task.task_id, updatedAt: 1 }
        }),
        save: () => {}
    });
    router.setActiveTaskRegistry(registry);
    manager.getTask.mockImplementation(() => {
        throw new Error('must not load a task during reconciliation');
    });
    (app as any).reconcileRetryNotifiers();
    expect(manager.getTask).not.toHaveBeenCalled();
    expect(task.addSubscriber).toHaveBeenCalledTimes(1);
    router.unbindActiveTask('test', 'account', 'user-a');
    expect(task.removeSubscriber).not.toHaveBeenCalled();
    router.unbindActiveTask('test', 'account', 'user-b');
    expect(task.removeSubscriber).toHaveBeenCalledTimes(1);
});

test('automatic session task replacement releases the old reference', async () => {
    const { app, router, manager, task, tasks } = createRouterHarness();
    router.bindSessionTask('test', 'account', 'user-a', task.task_id);
    const replacement = { ...createTask(), task_id: 'replacement', setSystemPrompt: jest.fn() } as unknown as TaskState;
    (manager as any).createTask = () => {
        tasks.push(replacement);
        return replacement;
    };
    (router as any).initChannelHarness = async () => {};
    await (router as any).createSessionTask({
        channelId: 'test',
        accountId: 'account',
        senderId: 'user-a',
        chatType: 'direct'
    });
    expect(task.removeSubscriber).toHaveBeenCalledTimes(1);
    expect((app as any).retryNotifiers.has(task.task_id)).toBe(false);
});

test('pruning the last session releases its notifier immediately', () => {
    const { app, router, task } = createRouterHarness();
    router.bindSessionTask('test', 'account', 'user-a', task.task_id);
    for (let i = 0; i < 200; i++) router.bindSessionTask('test', 'account', `new-${i}`, `missing-${i}`);
    expect(router.getActiveSessionTaskId('test', 'account', 'user-a')).toBeUndefined();
    expect(task.removeSubscriber).toHaveBeenCalledTimes(1);
    expect((app as any).retryNotifiers.has(task.task_id)).toBe(false);
});

test('reconciliation removes deleted tasks and no longer referenced tasks', () => {
    const { app, router, task, tasks } = createRouterHarness();
    router.bindSessionTask('test', 'account', 'user-a', task.task_id);
    tasks.length = 0;
    (app as any).reconcileRetryNotifiers();
    expect(task.removeSubscriber).toHaveBeenCalledTimes(1);
    expect((app as any).retryNotifiers.size).toBe(0);
    expect((app as any).retrySessions.size).toBe(0);
});

test('origin must still bind this task even when another session retains the notifier', async () => {
    const { app, router, task } = createRouterHarness();
    router.bindSessionTask('test', 'account', 'user-a', task.task_id);
    router.bindSessionTask('test', 'account', 'user-b', task.task_id);
    router.unbindActiveTask('test', 'account', 'user-a');
    const send = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
    (app as any).plugins = [{ channelPlugin: { id: 'test', outbound: { sendText: send } } }];
    expect(
        await (app as any).sendRetryNotice(task, {
            attempt: 1,
            nextRetryAt: Date.now() + 1000,
            status: 'scheduled',
            errorMessage: 'network'
        })
    ).toBe(false);
    expect(send).not.toHaveBeenCalled();
});

test('restores references from a persisted channel different from the current origin', () => {
    const { app, router, task, manager } = createRouterHarness();
    router.setActiveTaskRegistry(
        new ActiveTaskRegistry({
            listChannelIds: () => ['test', 'other'],
            load: (channel) =>
                channel === 'test'
                    ? {
                          'test:account:user-a': { taskId: task.task_id, updatedAt: 1 }
                      }
                    : {
                          'other:account:user-b': { taskId: task.task_id, updatedAt: 1 }
                      },
            save: () => {}
        })
    );
    manager.getTask.mockImplementation(() => {
        throw new Error('must not load');
    });
    (app as any).reconcileRetryNotifiers();
    expect((app as any).retrySessions.get(task.task_id).size).toBe(2);
    router.unbindActiveTask('test', 'account', 'user-a');
    expect(task.removeSubscriber).not.toHaveBeenCalled();
    router.unbindActiveTask('other', 'account', 'user-b');
    expect(task.removeSubscriber).toHaveBeenCalledTimes(1);
});

test('transport rejection returns false and does not deduplicate the following retry', async () => {
    const { app, router, task } = createRouterHarness();
    (task as any).getTurnGeneration = () => 1;
    router.bindSessionTask('test', 'account', 'user-a', task.task_id);
    const send = jest
        .fn<() => Promise<void>>()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValue(undefined);
    (app as any).plugins = [{ channelPlugin: { id: 'test', outbound: { sendText: send } } }];
    const notifier = (app as any).retryNotifiers.get(task.task_id).notifier;
    const chunk = { type: 'retry', status: 'scheduled', attempt: 1, delay_ms: 1000, error_message: 'network' };
    notifier.send(chunk);
    await new Promise(setImmediate);
    notifier.send(chunk);
    await new Promise(setImmediate);
    expect(send).toHaveBeenCalledTimes(2);
});

test('reconfiguring the router restores existing subscriptions without another inbound message', () => {
    const { app, router, manager, task } = createRouterHarness();
    const data: Record<string, Record<string, { taskId: string; updatedAt: number }>> = {};
    jest.spyOn(app as any, 'createActiveTaskStore').mockReturnValue({
        listChannelIds: () => Object.keys(data),
        load: (channel: string) => data[channel],
        save: (channel: string, entries: Record<string, { taskId: string; updatedAt: number }>) => {
            data[channel] = entries;
        }
    });
    app.configureRouter(router);
    router.bindSessionTask('test', 'account', 'user-a', task.task_id);
    const replacementRouter = new ChannelMessageRouter(manager as unknown as TaskManagerState, '/workspace');
    app.configureRouter(replacementRouter);
    expect(task.removeSubscriber).toHaveBeenCalledTimes(1);
    expect(task.addSubscriber).toHaveBeenCalledTimes(2);
    expect((app as any).retryNotifiers.size).toBe(1);
});

describe('channel retry notice timing', () => {
    afterEach(() => jest.restoreAllMocks());

    test('uses the remaining deadline at delivery, including a five-minute refresh', async () => {
        let now = 1_000_000;
        jest.spyOn(Date, 'now').mockImplementation(() => now);
        const app = new ChannelMgrApplication();
        const task = createTask();
        stubRouter(app, task);
        app.attachRetryNotifier(task, sessionA);
        const send = jest.spyOn(app as any, 'trySendTextToParticipant').mockResolvedValue(true);
        const info = { attempt: 1, nextRetryAt: now + 600_000, status: 'scheduled', errorMessage: 'network' };
        await (app as any).sendRetryNotice(task, info);
        expect(send.mock.calls[0][1]).toBe(
            t('channel.task.retryNotice', { attempt: 1, seconds: 600, summary: 'network' })
        );
        now += 300_000;
        await (app as any).sendRetryNotice(task, info);
        expect(send.mock.calls[1][1]).toBe(
            t('channel.task.retryNotice', { attempt: 1, seconds: 300, summary: 'network' })
        );
    });

    test.each(['retrying', 'scheduled'])(
        'does not promise another full delay when %s is already due',
        async (status) => {
            jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
            const app = new ChannelMgrApplication();
            const task = createTask();
            stubRouter(app, task);
            app.attachRetryNotifier(task, sessionA);
            const send = jest.spyOn(app as any, 'trySendTextToParticipant').mockResolvedValue(true);
            await (app as any).sendRetryNotice(task, {
                attempt: 1,
                nextRetryAt: 999_000,
                status,
                errorMessage: 'network'
            });
            expect(send.mock.calls[0][1]).toBe(t('channel.task.retryingNotice', { attempt: 1, summary: 'network' }));
        }
    );
});
