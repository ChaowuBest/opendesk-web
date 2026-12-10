import { expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { BaseTaskUpdateSubscriber, TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { createMobileQuitBarrier } from '../../../main/applications/mobileaccess/acp/mobile/hosts/electron-lifecycle.js';

class TestViewSubscriber extends BaseTaskUpdateSubscriber {
    constructor(readonly senderFrame: { processId: number; routingId: number }) {
        super();
    }
}

test('the GUI quit barrier waits for in-flight task saves before allowing exit', async () => {
    const source = readFileSync(new URL('../../../main/main.ts', import.meta.url), 'utf8');
    const parsed = ts.createSourceFile('main.ts', source, ts.ScriptTarget.ES2022, true);
    let barrier: ts.VariableDeclaration | undefined;
    function visit(node: ts.Node) {
        if (ts.isVariableDeclaration(node) && node.name.getText(parsed) === 'deferQuitForPendingWrites') barrier = node;
        ts.forEachChild(node, visit);
    }
    visit(parsed);
    expect(barrier).toBeDefined();
    const flush = Promise.withResolvers<void>();
    const startedFlush = Promise.withResolvers<void>();
    const restartedQuit = Promise.withResolvers<void>();
    const flushAllPendingSaves = jest.fn(() => {
        startedFlush.resolve();
        return flush.promise;
    });
    const deferQuit = runInNewContext(barrier!.initializer!.getText(parsed), {
        createMobileQuitBarrier,
        mobileAccess: { beforeExit: async () => {} },
        pendingTaskDraftUpdates: Promise.resolve(),
        GlobalState: { getInstance: () => ({ taskManagerState: { flushAllPendingSaves } }) },
        TaskView: { flushPendingWrites: async () => {} },
        app: { quit: restartedQuit.resolve },
        logger: { warn: jest.fn() }
    });
    expect(deferQuit()).toBe(true);
    await startedFlush.promise;
    expect(flushAllPendingSaves).toHaveBeenCalledTimes(1);
    expect(deferQuit()).toBe(true);
    flush.resolve();
    await restartedQuit.promise;
    expect(deferQuit()).toBe(false);
});

test('the quit barrier reports a rejected close before retrying quit', async () => {
    const error = new Error('pending task writes');
    const report = jest.fn();
    const quit = Promise.withResolvers<void>();
    const barrier = createMobileQuitBarrier(
        async () => {
            throw error;
        },
        quit.resolve,
        report
    );
    expect(barrier()).toBe(true);
    await quit.promise;
    expect(report).toHaveBeenCalledWith(error);
    expect(barrier()).toBe(false);
});

function registerTaskIpc(manager: TaskManagerState, draftContents?: object, applicationContents?: object) {
    const electronSubSource = readFileSync(
        new URL('../../../main/handlers/electron/task-subscriptions.ts', import.meta.url),
        'utf8'
    );
    const sharedTaskSource = readFileSync(new URL('../../../main/handlers/task-manager.ts', import.meta.url), 'utf8');
    const channels = new Set([
        'taskManager:subscribeTaskUpdate',
        'taskManager:unsubscribeTaskUpdate',
        'taskManager:getFullTask',
        'taskManager:taskViewHeartbeat',
        'taskManager:renewTaskViewMemory',
        'taskManager:exportTaskToHtml',
        'taskManager:triggerTaskReview',
        'taskManager:reconcileTaskDrafts',
        'taskManager:setTaskDraftPresence'
    ]);
    const handlers = new Map<string, (event: object, ...args: any[]) => any>();
    let pendingTaskDraftUpdates = Promise.resolve();
    const context: Record<string, any> = {
        ipcMain: { handle: handlers.set.bind(handlers), on: handlers.set.bind(handlers) },
        register: handlers.set.bind(handlers),
        ElectronTaskUpdateSubscriber: TestViewSubscriber,
        generateTaskHtml: async (task: TaskState) => {
            await task.render();
            return task.task_id;
        },
        globalState: { taskManagerState: manager },
        getFeatureManager: () => ({ isFeatureDisabled: () => false }),
        t: (key: string) => key,
        logger: { warn: jest.fn() },
        options: {
            getMainWindow: () => ({ webContents: draftContents }),
            applicationWindowContents: new WeakSet(applicationContents ? [applicationContents] : []),
            queueDraftUpdate: (update: () => Promise<void>) => {
                const result = pendingTaskDraftUpdates.then(update);
                pendingTaskDraftUpdates = result.catch(() => {});
                return result;
            }
        },
        handlerOptions: {
            renewTaskViewHeartbeat: (
                task: TaskState,
                event: { senderFrame?: { processId: number; routingId: number } },
                subscriptionId: string
            ) => (event?.senderFrame ? context.renewTaskViewHeartbeats(task, event.senderFrame, subscriptionId) : false)
        },
        URL
    };
    const snippets: string[] = [];
    const collectSnippets = (fileName: string, source: string, registrars: string[]) => {
        const parsed = ts.createSourceFile(fileName, source, ts.ScriptTarget.ES2022, true);
        const visit = (node: ts.Node) => {
            if (
                (ts.isFunctionDeclaration(node) &&
                    [
                        'renewTaskViewHeartbeats',
                        'isTaskWindowSender',
                        'isTaskSubscriberFrame',
                        'isTaskDraftSender'
                    ].includes(node.name?.text ?? '')) ||
                (ts.isCallExpression(node) &&
                    registrars.includes(node.expression.getText(parsed)) &&
                    node.arguments.length > 0 &&
                    ts.isStringLiteral(node.arguments[0]) &&
                    channels.has(node.arguments[0].text))
            ) {
                snippets.push(node.getText(parsed));
            }
            ts.forEachChild(node, visit);
        };
        visit(parsed);
    };
    collectSnippets('task-subscriptions.ts', electronSubSource, ['ipcMain.handle', 'ipcMain.on']);
    collectSnippets('task-manager.ts', sharedTaskSource, ['register']);
    runInNewContext(
        ts.transpileModule(snippets.join(';\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText,
        context
    );
    return handlers;
}

test('draft reconciliation accepts the application storage scope only from an OpenDesk frame', async () => {
    const manager = new TaskManagerState();
    const reconcile = jest.spyOn(manager, 'reconcileTaskDrafts').mockResolvedValue();
    const sender = { mainFrame: { url: 'file:///OpenDesk/dist/renderer/index.html' } };
    const standalone = { mainFrame: { url: 'file:///OpenDesk/dist/renderer/application_window.html' } };
    const handler = registerTaskIpc(manager, sender, standalone).get('taskManager:reconcileTaskDrafts')!;
    await handler({ sender, senderFrame: { url: 'file:///other/application.html' } }, [], 'application');
    await handler(
        { sender, senderFrame: { url: 'file:///OpenDesk/dist/renderer/application.html?applicationBundleName=app' } },
        ['task-1'],
        'application'
    );
    await handler(
        { sender: standalone, senderFrame: { url: 'file:///OpenDesk/dist/renderer/application.html' } },
        ['task-2'],
        'application'
    );
    expect(reconcile.mock.calls).toEqual([
        [['task-1'], 'application', undefined],
        [['task-2'], 'application', undefined]
    ]);
});

test('draft presence accepts only the owned frame and its storage scope', async () => {
    const manager = new TaskManagerState();
    const update = jest.spyOn(manager, 'setTaskDraftPresence').mockResolvedValue();
    const sender = { mainFrame: { url: 'file:///OpenDesk/dist/renderer/index.html' } };
    const application = { url: 'file:///OpenDesk/dist/renderer/application.html?bundle=app' };
    const handler = registerTaskIpc(manager, sender).get('taskManager:setTaskDraftPresence')!;
    await handler({ sender: {}, senderFrame: sender.mainFrame }, 'task-1', true, 'main');
    await handler({ sender, senderFrame: sender.mainFrame }, 'task-1', true, 'application');
    await handler({ sender, senderFrame: application }, 'task-1', true, 'main');
    await handler({ sender, senderFrame: application }, 'task-1', true, 'application');
    await handler({ sender, senderFrame: sender.mainFrame }, 'task-2', false, 'main');
    expect(update.mock.calls).toEqual([
        ['task-1', true, 'application'],
        ['task-2', false, 'main']
    ]);
});

test('subscribing before reading history preserves the corrupted-task response', async () => {
    const manager = new TaskManagerState();
    const task = new TaskState(manager);
    task._corrupted = true;
    manager.tasks.push(task);
    const remove = jest.spyOn(manager, 'removeCorruptedTaskEntry');
    const handlers = registerTaskIpc(manager);

    const event = { senderFrame: {} };
    await handlers.get('taskManager:subscribeTaskUpdate')!(event, task.task_id);
    expect(remove).not.toHaveBeenCalled();
    await expect(handlers.get('taskManager:getFullTask')!(event, task.task_id)).resolves.toMatchObject({
        status: 'error',
        code: 'TASK_CORRUPTED'
    });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(manager.peekTask(task.task_id)).toBeUndefined();
});

test('a heartbeat only renews the owning frame’s named view and never loads a cold task', () => {
    const manager = new TaskManagerState();
    const task = new TaskState(manager);
    manager.tasks.push(task);
    const owner = { processId: 1, routingId: 2 };
    const sender = { mainFrame: owner };
    const handlers = registerTaskIpc(manager, sender);
    const heartbeat = handlers.get('taskManager:taskViewHeartbeat')!;
    const view = new TestViewSubscriber(owner);
    const other = new TestViewSubscriber(owner);
    view.keepsTaskMemoryLoaded = other.keepsTaskMemoryLoaded = true;
    task.addSubscriber(view);
    task.addSubscriber(other);
    view.taskViewHeartbeatAt = other.taskViewHeartbeatAt = 0;
    const entries = [[view.subscription_id, task.task_id]];

    heartbeat({ sender, senderFrame: { processId: 2, routingId: 2 } }, entries);
    heartbeat({ sender: {}, senderFrame: owner }, entries);
    expect(view.taskViewHeartbeatAt).toBe(0);
    heartbeat({ sender, senderFrame: { ...owner } }, entries);
    expect(view.taskViewHeartbeatAt).toBeGreaterThan(0);
    expect(other.taskViewHeartbeatAt).toBe(0);

    task._fullyLoaded = false;
    view.taskViewHeartbeatAt = 0;
    const load = jest.spyOn(task, 'ensureLoaded');
    heartbeat({ sender, senderFrame: owner }, entries);
    expect(view.taskViewHeartbeatAt).toBe(0);
    expect(load).not.toHaveBeenCalled();
});

test('opening a cold cached view renews its heartbeat and retains the task during asynchronous snapshot rendering', async () => {
    const manager = new TaskManagerState();
    const task = new TaskState(manager);
    manager.tasks.push(task);
    task.task_status = 'stopped';
    task._fullyLoaded = false;
    task._dirty = false;
    const owner = { processId: 1, routingId: 2 };
    const view = new TestViewSubscriber(owner);
    view.keepsTaskMemoryLoaded = true;
    task.addSubscriber(view);
    view.taskViewHeartbeatAt = 0;
    const load = jest.spyOn(task, 'ensureLoaded').mockImplementation(() => {
        task._fullyLoaded = true;
    });
    jest.spyOn(task, 'pendingImageMigration').mockResolvedValue(0);
    jest.spyOn(task, 'ensureValidModelOrFallback').mockReturnValue('test');
    jest.spyOn(task, 'ensureToolsResolved').mockResolvedValue();
    jest.spyOn(task, 'render').mockImplementation(async () => {
        await Promise.resolve();
        expect(view.taskViewHeartbeatAt).toBeGreaterThan(0);
        view.taskViewHeartbeatAt = 0;
        expect(task.unload()).toBe(false);
    });
    jest.spyOn(task, 'toRenderJSON').mockReturnValue({ task_id: task.task_id });
    const handlers = registerTaskIpc(manager);

    await expect(
        handlers.get('taskManager:getFullTask')!({ senderFrame: owner }, task.task_id, view.subscription_id)
    ).resolves.toEqual({ status: 'ok', data: { task_id: task.task_id } });
    expect(load).toHaveBeenCalledTimes(1);
    expect(task.isTaskMemoryRetained).toBe(false);
});

test('reopening the active view can check and renew a warm task without loading a cold one', () => {
    const manager = new TaskManagerState();
    const task = new TaskState(manager);
    manager.tasks.push(task);
    const owner = { processId: 1, routingId: 2 };
    const subscriber = new TestViewSubscriber(owner);
    subscriber.keepsTaskMemoryLoaded = true;
    task.addSubscriber(subscriber);
    subscriber.taskViewHeartbeatAt = 0;
    const load = jest.spyOn(task, 'ensureLoaded');
    const renew = registerTaskIpc(manager).get('taskManager:renewTaskViewMemory')!;

    expect(renew({ senderFrame: owner }, task.task_id, subscriber.subscription_id)).toBe(true);
    expect(subscriber.taskViewHeartbeatAt).toBeGreaterThan(0);
    expect(renew({ senderFrame: { ...owner, routingId: 3 } }, task.task_id, subscriber.subscription_id)).toBe(false);
    task.removeSubscriber(subscriber.subscription_id);
    expect(renew({ senderFrame: owner }, task.task_id, subscriber.subscription_id)).toBe(false);
    task._fullyLoaded = false;
    expect(renew({ senderFrame: owner }, task.task_id, subscriber.subscription_id)).toBe(false);
    expect(load).not.toHaveBeenCalled();
});

test('HTML export retains the conversation without a live view', async () => {
    const manager = new TaskManagerState();
    const task = new TaskState(manager);
    task._dirty = false;
    task.task_status = 'stopped';
    manager.tasks.push(task);
    jest.spyOn(task, 'pendingImageMigration').mockResolvedValue(0);
    jest.spyOn(task, 'render').mockImplementation(async () => {
        await Promise.resolve();
        expect(manager.requestTaskMemoryRelease(task)).toBe(false);
    });
    const result = await registerTaskIpc(manager).get('taskManager:exportTaskToHtml')!({}, task.task_id);
    expect(result).toEqual({ status: 'ok', data: task.task_id });
    expect(task.isTaskMemoryRetained).toBe(false);
});

test('closing the last task view requests release even outside the shell view cache', async () => {
    const manager = new TaskManagerState();
    const task = new TaskState(manager);
    task._dirty = false;
    task.task_status = 'stopped';
    manager.tasks.push(task);
    const owner = { processId: 1, routingId: 2 };
    const firstView = new TestViewSubscriber(owner);
    const otherView = new TestViewSubscriber(owner);
    firstView.keepsTaskMemoryLoaded = otherView.keepsTaskMemoryLoaded = true;
    task.addSubscriber(firstView);
    task.addSubscriber(otherView);
    const unsubscribe = registerTaskIpc(manager).get('taskManager:unsubscribeTaskUpdate')!;

    await unsubscribe({ senderFrame: owner }, task.task_id, firstView.subscription_id);
    expect(task._fullyLoaded).toBe(true);
    await unsubscribe({ senderFrame: owner }, task.task_id, otherView.subscription_id);
    expect(task._fullyLoaded).toBe(false);
});

test('a manually triggered review retains the source while its hooks are awaiting', async () => {
    const manager = new TaskManagerState();
    const task = new TaskState(manager);
    task.task_status = 'stopped';
    task._dirty = false;
    manager.tasks.push(task);
    jest.spyOn(task, 'pendingImageMigration').mockResolvedValue(0);
    let released: boolean | undefined;
    const hook = jest.fn(async () => {
        await Promise.resolve();
        released = manager.requestTaskMemoryRelease(task);
    });
    task.hooks.onTaskReview(hook);

    const trigger = registerTaskIpc(manager).get('taskManager:triggerTaskReview')!;
    await expect(trigger({}, task.task_id)).resolves.toEqual({ status: 'ok' });
    expect(released).toBe(false);
    expect(hook).toHaveBeenCalledWith({ task, startMessageIndex: 0, force: true });
    expect(task.isTaskMemoryRetained).toBe(false);
});
