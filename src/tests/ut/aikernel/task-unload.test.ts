import fs from 'fs';
import lockFs from 'graceful-fs';
import os from 'os';
import path from 'path';
import { jest } from '@jest/globals';
import { pauseTaskFileWrite } from '../../pause-task-file-write.js';
import { AgentRegistry } from '../../../main/aikernel/agents/registry.js';
import { ChatContext, UserMessage } from '../../../main/aikernel/messages';
import { GlobalState } from '../../../main/aikernel/states/global.js';
import { registerTaskExtension } from '../../../main/aikernel/task-extension';
import { BaseTaskUpdateSubscriber, TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks';
import { FileTrashApplication } from '../../../main/applications/filetrash/app.js';
import { getTaskArtifactDirectory, setCustomOpendeskDirectory } from '../../../main/utils/setting';

let tempRootDir: string | undefined;

function createTempTaskDirectory(): void {
    tempRootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-task-unload-'));
    setCustomOpendeskDirectory(tempRootDir);
    fs.mkdirSync(path.join(tempRootDir, 'tasks'), { recursive: true });
}

function cleanupTempTaskDirectory(): void {
    if (tempRootDir && fs.existsSync(tempRootDir)) {
        fs.rmSync(tempRootDir, { recursive: true, force: true });
    }
    tempRootDir = undefined;
}

function createTask(manager: TaskManagerState, taskId: string): TaskState {
    const task = new TaskState(manager, null);
    task.task_id = taskId;
    task.task_name = `name-${taskId}`;
    task.task_status = 'stopped';
    task.chat_context = new ChatContext();
    task.chat_context.appendMessage(new UserMessage('hello unload'));
    manager.tasks.push(task);
    return task;
}

function taskFilePath(taskId: string): string {
    return path.join(tempRootDir as string, 'tasks', `${taskId}.json`);
}

/** 观察定时器实际触发的清理 Promise；推进假时钟并不会等待真实读盘。 */
function observeIdlePrune(manager: TaskManagerState): () => Promise<void> {
    const prune = jest.spyOn(
        manager as unknown as { pruneIdleWaitingTasks(tasks: TaskState[], now: number): Promise<void> },
        'pruneIdleWaitingTasks'
    );
    return async () => {
        expect(prune).toHaveBeenCalled();
        await Promise.all(prune.mock.results.map(({ value }) => value));
        prune.mockClear();
    };
}

/** 直接读取私有重字段，避免触发 chat_context / extensions getter 的惰性回读。 */
function rawMessages(task: TaskState): unknown[] {
    return (task as unknown as { _chat_context: ChatContext })._chat_context.messages;
}

function rawExtensions(task: TaskState): { restoredRaw?: unknown } {
    return (task as unknown as { _extensions: { restoredRaw?: unknown } })._extensions;
}

describe('background task memory release', () => {
    const releaseDelay = 10 * 60_000;
    const retryDelay = 60_000;
    let manager: TaskManagerState;

    beforeEach(() => {
        createTempTaskDirectory();
        jest.useFakeTimers();
        manager = new TaskManagerState();
        jest.spyOn(manager, 'save').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
        cleanupTempTaskDirectory();
    });

    test('unloads a completed background task after ten minutes and keeps its saved history', () => {
        const background = manager.createTask(undefined, { background: true });
        const ordinary = manager.createTask();
        background.stop('system', true);
        ordinary.task_status = 'stopped';
        background.chat_context.appendMessage(new UserMessage('scheduled result'));
        manager.saveSync();

        jest.advanceTimersByTime(releaseDelay - 1);
        expect(background._fullyLoaded).toBe(true);
        jest.advanceTimersByTime(1);
        expect(background._fullyLoaded).toBe(false);
        expect(ordinary._fullyLoaded).toBe(true);
        expect(manager.getTaskStatus(background.task_id)).toBe('stopped');
        expect(background._fullyLoaded).toBe(false);
        background.ensureLoaded();
        expect(background.chat_context.messages).toHaveLength(1);
    });

    test('keeps a long-running background task for ten minutes after it finishes', () => {
        const task = manager.createTask(undefined, { background: true });
        task.task_status = 'running';
        manager.saveSync();

        jest.advanceTimersByTime(3 * releaseDelay);
        expect(task._fullyLoaded).toBe(true);

        task.stop('system', true);
        manager.saveSync();
        jest.advanceTimersByTime(releaseDelay - 1);
        expect(task._fullyLoaded).toBe(true);
        jest.advanceTimersByTime(1);
        expect(task._fullyLoaded).toBe(false);
    });

    test('starts a new ten-minute period after a background task runs again', () => {
        const task = manager.createTask(undefined, { background: true });
        task.stop('system', true);
        manager.saveSync();

        jest.advanceTimersByTime(releaseDelay - retryDelay);
        task.task_status = 'running';
        task.finished_at = undefined;
        task.stop('system', true);
        manager.saveSync();

        jest.advanceTimersByTime(releaseDelay - 1);
        expect(task._fullyLoaded).toBe(true);
        jest.advanceTimersByTime(1);
        expect(task._fullyLoaded).toBe(false);
    });

    test('retries once the finished task changes have been saved', () => {
        const task = manager.createTask(undefined, { background: true });
        task.task_status = 'running';
        manager.saveSync();

        jest.advanceTimersByTime(releaseDelay);
        expect(task._fullyLoaded).toBe(true);

        task.stop('system', true);
        jest.advanceTimersByTime(releaseDelay);
        expect(task._fullyLoaded).toBe(true);
        expect(task._dirty).toBe(true);

        manager.saveSync();
        jest.advanceTimersByTime(retryDelay);
        expect(task._fullyLoaded).toBe(false);
    });

    test('stops the background timer when a task view takes over', () => {
        const task = manager.createTask(undefined, { background: true });
        task.task_status = 'stopped';
        manager.saveSync();

        manager.cancelBackgroundTaskMemoryRelease(task);
        jest.advanceTimersByTime(releaseDelay + retryDelay);
        expect(task._fullyLoaded).toBe(true);
    });

    test('retries eviction after turn settlement and protects a view reopened before the retry', () => {
        const task = manager.createTask(undefined, { background: true });
        task.task_status = 'stopped';
        manager.saveSync();
        manager.cancelBackgroundTaskMemoryRelease(task);
        const runtime = task as unknown as { _turnRunning: boolean };
        runtime._turnRunning = true;

        expect(manager.requestTaskMemoryRelease(task)).toBe(false);
        runtime._turnRunning = false;
        const view = new BaseTaskUpdateSubscriber();
        view.keepsTaskMemoryLoaded = true;
        const viewId = task.addSubscriber(view);
        jest.advanceTimersByTime(retryDelay);
        expect(task._fullyLoaded).toBe(true);

        task.removeSubscriber(viewId);
        jest.advanceTimersByTime(retryDelay);
        expect(task._fullyLoaded).toBe(false);
    });

    test('reclaims a finished child and reclaims it again after the parent reads its result', async () => {
        const parent = manager.createTask();
        const child = manager.createSubTask(parent.task_id);
        child.stop('system', true);
        child.chat_context.appendMessage(new UserMessage('child result'));
        manager.saveSync();

        await jest.advanceTimersByTimeAsync(releaseDelay);
        expect(child._fullyLoaded).toBe(false);
        expect(parent._fullyLoaded).toBe(true);
        expect(manager.getTask(child.task_id)?.chat_context.messages).toHaveLength(1);
        await jest.advanceTimersByTimeAsync(releaseDelay);
        expect(child._fullyLoaded).toBe(false);
    });

    test('lets the task review run before releasing its source task', async () => {
        const task = manager.createTask(undefined, { background: true });
        task.stop('system', true);
        const onReview = jest.fn(() => rawMessages(task).length);
        task.hooks.onTaskReview(onReview);
        jest.advanceTimersByTime(retryDelay);
        task.recordTaskInteraction();
        task.chat_context.appendMessage(new UserMessage('review input'));
        manager.saveSync();

        await jest.advanceTimersByTimeAsync(releaseDelay - retryDelay);
        expect(onReview).not.toHaveBeenCalled();
        expect(task._fullyLoaded).toBe(true);
        await jest.advanceTimersByTimeAsync(2 * retryDelay);
        expect(onReview).toHaveBeenCalledTimes(1);
        expect(onReview).toHaveReturnedWith(1);
        expect(task._fullyLoaded).toBe(false);
    });
});

describe('desktop task memory sweep', () => {
    const minute = 60_000;
    const sweepInterval = 10 * minute;
    let manager: TaskManagerState;
    const stopSweeps: (() => void)[] = [];

    beforeEach(() => {
        createTempTaskDirectory();
        jest.useFakeTimers();
        manager = new TaskManagerState();
        jest.spyOn(manager, 'save').mockImplementation(() => {});
    });

    afterEach(() => {
        stopSweeps.splice(0).forEach((stop) => stop());
        jest.useRealTimers();
        jest.restoreAllMocks();
        cleanupTempTaskDirectory();
    });

    function finish(task: TaskState): TaskState {
        task.stop('system', true);
        task.chat_context.appendMessage(new UserMessage('saved prompt'));
        manager.saveSync();
        return task;
    }

    function attachView(task: TaskState): BaseTaskUpdateSubscriber {
        const view = new BaseTaskUpdateSubscriber();
        view.keepsTaskMemoryLoaded = true;
        task.addSubscriber(view);
        manager.cancelBackgroundTaskMemoryRelease(task);
        return view;
    }

    test.each([true, false])(
        'releases a task without teardown IPC when the frame remains available: %s',
        (available) => {
            const task = finish(manager.createTask(undefined, { background: true }));
            const view = attachView(task);
            view.isAvailable = () => available;
            const backgroundSubscriber = new BaseTaskUpdateSubscriber();
            task.addSubscriber(backgroundSubscriber);
            stopSweeps.push(manager.startTaskMemorySweep());

            jest.advanceTimersByTime(sweepInterval - 1);
            expect(task._fullyLoaded).toBe(true);
            jest.advanceTimersByTime(1);
            expect(task._fullyLoaded).toBe(false);
            expect(task.subscribers).toEqual([backgroundSubscriber]);
            expect(manager.getTaskLoadResult(task.task_id).task?.chat_context.lastUserMessage()?.getPlainText()).toBe(
                'saved prompt'
            );
        }
    );

    test('keeps the task if any view has a recent heartbeat and expires the lease at five minutes', () => {
        const task = finish(manager.createTask());
        attachView(task);
        const otherView = attachView(task);
        stopSweeps.push(manager.startTaskMemorySweep());

        jest.advanceTimersByTime(6 * minute);
        task.recordTaskViewHeartbeat(otherView);
        jest.advanceTimersByTime(4 * minute);
        expect(task._fullyLoaded).toBe(true);
        expect(task.hasTaskViewSubscriber).toBe(true);
        jest.advanceTimersByTime(minute);
        expect(task.hasTaskViewSubscriber).toBe(false);
        jest.advanceTimersByTime(9 * minute);
        expect(task._fullyLoaded).toBe(false);
    });

    test('a lookup of an already loaded task does not prolong a missing view lease', async () => {
        const task = finish(manager.createTask());
        stopSweeps.push(manager.startTaskMemorySweep());

        await jest.advanceTimersByTimeAsync(sweepInterval - minute);
        expect(manager.getTask(task.task_id)).toBe(task);
        await jest.advanceTimersByTimeAsync(minute);
        expect(task._fullyLoaded).toBe(false);
    });

    test('a pending write protects its own task without blocking unrelated eviction', async () => {
        const writing = finish(manager.createTask());
        const idle = finish(manager.createTask());
        const rename = pauseTaskFileWrite(taskFilePath(writing.task_id));
        writing.persistLater();
        const flushing = manager.flushAllPendingSaves();
        await rename.reached;
        try {
            expect(manager.requestTaskMemoryRelease(writing)).toBe(false);
            expect(manager.requestTaskMemoryRelease(idle)).toBe(true);
        } finally {
            rename.resume();
            await flushing;
            rename.restore();
        }
        expect(manager.requestTaskMemoryRelease(writing)).toBe(true);
    });

    test('view release and queued retry notify the same host cache cleanup', () => {
        const first = finish(manager.createTask());
        const second = finish(manager.createTask());
        const onReleased = jest.fn();
        stopSweeps.push(manager.startTaskMemorySweep(onReleased));
        const view = attachView(second);

        expect(manager.requestTaskMemoryRelease(first)).toBe(true);
        expect(manager.requestTaskMemoryRelease(second)).toBe(false);
        expect(onReleased.mock.calls).toEqual([[first.task_id]]);
        second.removeSubscriber(view.subscription_id);
        jest.advanceTimersByTime(minute);
        expect(onReleased.mock.calls).toEqual([[first.task_id], [second.task_id]]);
    });

    test('prunes empty waiting tasks on the idle sweep and after their last view disconnects', async () => {
        const waitForIdlePrune = observeIdlePrune(manager);
        const idle = manager.createTask();
        const closed = manager.createTask(undefined, { background: true });
        const named = manager.createTask();
        const withInput = manager.createTask();
        withInput.message_queue.push('queued message');
        const withHistory = manager.createTask();
        withHistory.chat_context.appendMessage(new UserMessage('existing conversation'));
        attachView(named);
        const liveView = named.subscribers[0];
        manager.saveSync();
        expect(manager.requestTaskMemoryRelease(closed)).toBe(false);
        stopSweeps.push(manager.startTaskMemorySweep());

        await jest.advanceTimersByTimeAsync(sweepInterval - 1);
        named.recordTaskViewHeartbeat(liveView);
        expect(manager.peekTask(idle.task_id)).toBe(idle);
        await jest.advanceTimersByTimeAsync(1);
        await waitForIdlePrune();

        expect(manager.getTaskList().map((task) => task.task_id)).toEqual(
            [named, withInput, withHistory].map((task) => task.task_id)
        );
        expect(fs.existsSync(taskFilePath(idle.task_id))).toBe(false);
        expect(fs.existsSync(taskFilePath(closed.task_id))).toBe(false);
    });

    test('a task reopened while its idle prune is reading is not deleted', async () => {
        const waitForIdlePrune = observeIdlePrune(manager);
        const task = manager.createTask();
        manager.saveSync();
        const file = taskFilePath(task.task_id);
        const readFile = fs.promises.readFile.bind(fs.promises);
        let releaseRead: () => void = () => {};
        const gate = new Promise<void>((resolve) => {
            releaseRead = resolve;
        });
        const readStarted = Promise.withResolvers<void>();
        jest.spyOn(fs.promises, 'readFile').mockImplementation((async (target: unknown, options: unknown) => {
            const result = await readFile(target as Parameters<typeof readFile>[0], options as never);
            if (target === file) {
                readStarted.resolve();
                await gate;
            }
            return result;
        }) as typeof fs.promises.readFile);

        stopSweeps.push(manager.startTaskMemorySweep());
        await jest.advanceTimersByTimeAsync(sweepInterval);
        await readStarted.promise;

        // 清理已判定「可删」并在读盘途中：此时用户重新打开了这个任务
        try {
            attachView(task);
        } finally {
            releaseRead();
            await waitForIdlePrune();
        }

        expect(manager.peekTask(task.task_id)).toBe(task);
        expect(fs.existsSync(file)).toBe(true);
    });

    test('keeps a locked waiting task visible with its artifacts until idle pruning can retry', async () => {
        const waitForIdlePrune = observeIdlePrune(manager);
        const task = manager.createTask();
        manager.saveSync();
        const taskFile = taskFilePath(task.task_id);
        const artifact = path.join(getTaskArtifactDirectory(task.task_id), 'draft.txt');
        fs.writeFileSync(artifact, 'draft artifact');
        stopSweeps.push(manager.startTaskMemorySweep());
        const unlink = fs.unlinkSync.bind(fs);
        const busy = jest.spyOn(fs, 'unlinkSync').mockImplementation((file) => {
            if (file === taskFile) throw Object.assign(new Error('task file is locked'), { code: 'EPERM' });
            unlink(file);
        });
        try {
            await jest.advanceTimersByTimeAsync(sweepInterval);
            await waitForIdlePrune();
            expect(busy).toHaveBeenCalledWith(taskFile);
            expect(manager.getTaskList().map((entry) => entry.task_id)).toContain(task.task_id);
            expect(fs.readFileSync(artifact, 'utf8')).toBe('draft artifact');
        } finally {
            busy.mockRestore();
        }

        await jest.advanceTimersByTimeAsync(sweepInterval);
        await waitForIdlePrune();
        expect(manager.peekTask(task.task_id)).toBeUndefined();
        expect(fs.existsSync(taskFile)).toBe(false);
        expect(fs.existsSync(artifact)).toBe(false);
    });

    test('a host-selected task stays loaded until the host switches to a different task', () => {
        const first = finish(manager.createTask());
        const second = finish(manager.createTask(undefined, { background: true }));
        let activeId = first.task_id;
        stopSweeps.push(manager.startTaskMemorySweep(undefined, (taskId) => taskId === activeId));
        activeId = second.task_id;

        jest.advanceTimersByTime(sweepInterval);
        expect(first._fullyLoaded).toBe(false);
        expect(second._fullyLoaded).toBe(true);
        expect(manager.getTask(first.task_id)?.chat_context.messages).toHaveLength(1);
    });

    test('removes view markers on unsubscribe without resurrecting queued heartbeats', async () => {
        const task = manager.createTask();
        const view = attachView(task);
        const folder = path.join(tempRootDir!, 'tasks', '.waiting-task-input', `${task.task_id}.json`);
        const marker = path.join(folder, `view-${view.subscription_id}`);
        expect(fs.existsSync(marker)).toBe(true);
        const indexLock = `${taskFilePath('task_list')}.lock`;
        fs.mkdirSync(indexLock);
        try {
            task.recordTaskViewHeartbeat(view);
            expect(task.removeSubscriber(view.subscription_id)).toBe(true);
        } finally {
            fs.rmdirSync(indexLock);
        }
        await jest.advanceTimersByTimeAsync(50);
        expect(fs.existsSync(marker)).toBe(false);
    });

    test('publishes snapshots without reading the deletion marker directory synchronously', () => {
        const task = finish(manager.createTask());
        const readdir = jest.spyOn(fs, 'readdirSync');
        expect(manager.getTaskList()).toEqual([expect.objectContaining({ task_id: task.task_id })]);
        expect(readdir).not.toHaveBeenCalled();
    });

    test('refreshes deletion markers from another process outside the broadcast path', async () => {
        const task = finish(manager.createTask());
        stopSweeps.push(manager.startTaskMemorySweep());
        const folder = path.join(tempRootDir!, 'tasks', '.deleted-tasks');
        fs.mkdirSync(folder);
        fs.writeFileSync(path.join(folder, task.task_id), '');
        expect(manager.getTaskList()).toHaveLength(1);
        const published = Promise.withResolvers<void>();
        jest.spyOn(manager, 'publishTaskListUpdate').mockImplementation(published.resolve);
        await jest.advanceTimersByTimeAsync(2000);
        await published.promise;
        expect(manager.getTaskList()).toEqual([]);
    });

    test('flush rejects when its final attempt leaves dirty tasks', async () => {
        const task = finish(manager.createTask());
        task.rename('pending');
        const writer = manager as unknown as { _writeAll: () => Promise<void> };
        const write = jest.spyOn(writer, '_writeAll').mockResolvedValue();
        await expect(manager.flushAllPendingSaves()).rejects.toThrow();
        expect(write).toHaveBeenCalledTimes(5);
        expect(task._dirty).toBe(true);
    });

    test('idle cleanup keeps a waiting task whose history was updated in another process', () => {
        const waiting = manager.createTask();
        manager.saveSync();
        const other = TaskManagerState.load()!;
        jest.spyOn(other, 'save').mockImplementation(() => {});
        const updated = other.getTask(waiting.task_id)!;
        updated.chat_context.appendMessage(new UserMessage('newly saved history'));
        updated.persistLater();
        other.saveSync();
        stopSweeps.push(manager.startTaskMemorySweep());

        jest.advanceTimersByTime(sweepInterval);

        expect(manager.peekTask(waiting.task_id)).toBe(waiting);
        expect(TaskManagerState.load()?.getTask(waiting.task_id)?.chat_context.messages).toHaveLength(1);
    });

    test('reads pruning candidates outside the lock and skips a changed file', async () => {
        const waitForIdlePrune = observeIdlePrune(manager);
        const task = manager.createTask();
        manager.saveSync();
        const file = taskFilePath(task.task_id);
        const lock = `${taskFilePath('task_list')}.lock`;
        const readFile = fs.promises.readFile.bind(fs.promises);
        const readDuringLock: boolean[] = [];
        jest.spyOn(fs.promises, 'readFile').mockImplementation((async (target: unknown, options: unknown) => {
            const result = await readFile(target as Parameters<typeof readFile>[0], options as never);
            if (target === file) {
                readDuringLock.push(fs.existsSync(lock));
                fs.appendFileSync(file, '\n');
            }
            return result;
        }) as typeof fs.promises.readFile);

        stopSweeps.push(manager.startTaskMemorySweep());
        await jest.advanceTimersByTimeAsync(sweepInterval);
        await waitForIdlePrune();
        expect(readDuringLock).toEqual([false]);
        expect(manager.peekTask(task.task_id)).toBe(task);
        expect(fs.existsSync(file)).toBe(true);
    });

    test('a saved draft in another host keeps an empty task reopenable without pinning its memory', async () => {
        const waitForIdlePrune = observeIdlePrune(manager);
        const waiting = manager.createTask();
        manager.saveSync();
        const other = TaskManagerState.load()!;
        await other.setTaskDraftPresence(waiting.task_id, true);
        stopSweeps.push(manager.startTaskMemorySweep());
        await jest.advanceTimersByTimeAsync(sweepInterval);
        await waitForIdlePrune();

        expect(manager.peekTask(waiting.task_id)).toBe(waiting);
        expect(waiting._fullyLoaded).toBe(false);
        expect(TaskManagerState.load()?.getTask(waiting.task_id)?.task_status).toBe('waiting');

        stopSweeps.pop()?.();
        const restarted = TaskManagerState.load()!;
        const waitForRestartedIdlePrune = observeIdlePrune(restarted);
        stopSweeps.push(restarted.startTaskMemorySweep());
        await other.setTaskDraftPresence(waiting.task_id, true, 'application');
        await other.reconcileTaskDrafts([]);
        await jest.advanceTimersByTimeAsync(sweepInterval);
        await waitForRestartedIdlePrune();
        expect(restarted.peekTask(waiting.task_id)?._fullyLoaded).toBe(false);

        await other.reconcileTaskDrafts([], 'application');
        await jest.advanceTimersByTimeAsync(sweepInterval);
        await waitForRestartedIdlePrune();
        expect(restarted.peekTask(waiting.task_id)).toBeDefined();
        expect(fs.existsSync(taskFilePath(waiting.task_id))).toBe(true);
    });

    test('keeps a queued input when another process is writing the index', async () => {
        const task = manager.createTask();
        manager.saveSync();
        const lock = `${taskFilePath('task_list')}.lock`;
        fs.mkdirSync(lock);
        try {
            expect(() => {
                task.message_queue = ['keep this input'];
            }).not.toThrow();
            expect(task.message_queue).toEqual(['keep this input']);
            await jest.advanceTimersByTimeAsync(50);
        } finally {
            fs.rmdirSync(lock);
        }
        await jest.advanceTimersByTimeAsync(50);
        task.message_queue = [];
        await jest.advanceTimersByTimeAsync(50);
    });

    test('nested waiting submissions share a single disk protection', async () => {
        const task = manager.createTask();
        const protect = jest.spyOn(manager, 'protectWaitingTaskSubmission');
        await task.withTaskInputRetained(() => task.withTaskInputRetained(async () => {}));
        expect(protect).toHaveBeenCalledTimes(1);
    });

    test('idle pruning updates the index without synchronously writing another dirty task', async () => {
        const waitForIdlePrune = observeIdlePrune(manager);
        const empty = manager.createTask();
        const unrelated = finish(manager.createTask());
        unrelated.rename('still dirty');
        const snapshot = jest.spyOn(unrelated, 'toJSON');
        stopSweeps.push(manager.startTaskMemorySweep());
        await jest.advanceTimersByTimeAsync(sweepInterval);
        await waitForIdlePrune();
        expect(manager.peekTask(empty.task_id)).toBeUndefined();
        expect(snapshot).not.toHaveBeenCalled();
        expect(unrelated._dirty).toBe(true);
    });

    test('idle pruning skips a contended index lock without blocking the event loop', async () => {
        const waitForIdlePrune = observeIdlePrune(manager);
        const empty = manager.createTask();
        manager.saveSync();
        const lock = path.join(tempRootDir!, 'tasks', 'task_list.json.lock');
        const wait = jest.spyOn(Atomics, 'wait');
        stopSweeps.push(manager.startTaskMemorySweep());
        await jest.advanceTimersByTimeAsync(sweepInterval - 1);
        fs.mkdirSync(lock);
        fs.utimesSync(lock, new Date(), new Date());
        try {
            await jest.advanceTimersByTimeAsync(1);
            await waitForIdlePrune();
            expect(wait).not.toHaveBeenCalled();
            expect(manager.peekTask(empty.task_id)).toBe(empty);
        } finally {
            if (fs.existsSync(lock)) fs.rmdirSync(lock);
        }
        await jest.advanceTimersByTimeAsync(sweepInterval);
        await waitForIdlePrune();
        expect(manager.peekTask(empty.task_id)).toBeUndefined();
    });

    test('draft registration waits asynchronously for the index lock', async () => {
        const task = finish(manager.createTask());
        task.task_status = 'waiting';
        const lock = path.join(tempRootDir!, 'tasks', 'task_list.json.lock');
        fs.mkdirSync(lock);
        try {
            const saved = manager.setTaskDraftPresence(task.task_id, true);
            expect(saved).toBeInstanceOf(Promise);
            let settled = false;
            void saved.then(() => (settled = true));
            await jest.advanceTimersByTimeAsync(25);
            expect(settled).toBe(false);
            fs.rmdirSync(lock);
            await jest.advanceTimersByTimeAsync(25);
            await saved;
            expect(settled).toBe(true);
        } finally {
            if (fs.existsSync(lock)) fs.rmdirSync(lock);
        }
    });

    test('idle cleanup honors another host’s pending first submission and its local queue', async () => {
        const waiting = manager.createTask();
        manager.saveSync();
        const other = TaskManagerState.load()!;
        jest.spyOn(other, 'save').mockImplementation(() => {});
        const active = other.getTask(waiting.task_id)!;
        active.message_queue = ['local input'];
        stopSweeps.push(manager.startTaskMemorySweep());
        await jest.advanceTimersByTimeAsync(sweepInterval);
        expect(manager.peekTask(waiting.task_id)).toBe(waiting);

        const entered = Promise.withResolvers<void>();
        const proceed = Promise.withResolvers<void>();
        const submission = active.withTaskInputRetained(async () => {
            entered.resolve();
            await proceed.promise;
            active.chat_context.appendMessage(new UserMessage('first submission'));
            active.task_status = 'stopped';
            active.persistLater();
        });
        await entered.promise;
        active.message_queue = [];
        expect(manager.getTask(waiting.task_id)).toBe(waiting);
        try {
            jest.advanceTimersByTime(sweepInterval);
            expect(manager.peekTask(waiting.task_id)).toBe(waiting);
        } finally {
            proceed.resolve();
            await submission;
        }
        expect(manager.getTask(waiting.task_id)).toBe(waiting);
        jest.advanceTimersByTime(sweepInterval);
        expect(manager.peekTask(waiting.task_id)).toBe(waiting);
        await other.flushAllPendingSaves();
        expect(TaskManagerState.load()?.getTask(waiting.task_id)?.chat_context.messages).toHaveLength(1);
    });

    test('overlapping saves of one task cannot commit an older snapshot last', async () => {
        const task = finish(manager.createTask());
        const rename = pauseTaskFileWrite(taskFilePath(task.task_id));
        const snapshots = jest.spyOn(task, 'toJSON');
        task.rename('older snapshot');
        const first = manager.flushAllPendingSaves();
        await rename.reached;
        task.rename('latest snapshot');
        let second: Promise<void> | undefined;
        try {
            manager.saveSync();
            expect(task._dirty).toBe(true);
            second = manager.flushAllPendingSaves();
            await Promise.resolve();
            await Promise.resolve();
            expect(snapshots).toHaveBeenCalledTimes(1);
        } finally {
            rename.resume();
            await Promise.all([first, second]);
            rename.restore();
        }

        expect(manager.requestTaskMemoryRelease(task)).toBe(true);
        expect(manager.getTask(task.task_id)?.task_name).toBe('latest snapshot');
    });

    test('a second flush waits for a direct flush even after its dirty flag was cleared', async () => {
        const task = finish(manager.createTask());
        const rename = pauseTaskFileWrite(taskFilePath(task.task_id));
        task.rename('pending write');
        const firstFlush = manager.flushAllPendingSaves();
        await rename.reached;
        let finished = false;
        const secondFlush = manager.flushAllPendingSaves().then(() => {
            finished = true;
        });
        try {
            await Promise.resolve();
            await Promise.resolve();
            expect(finished).toBe(false);
        } finally {
            rename.resume();
            await Promise.all([firstFlush, secondFlush]);
            rename.restore();
        }
    });

    test.each(['removeTask', 'clearAllTasks'] as const)(
        '%s keeps an in-flight save from reviving deleted history',
        async (method) => {
            const task = finish(manager.createTask());
            const rename = pauseTaskFileWrite(taskFilePath(task.task_id));
            task.rename('pending write');
            const save = manager.flushAllPendingSaves();
            await rename.reached;
            try {
                const removed = method === 'removeTask' ? manager.removeTask(task.task_id) : manager.clearAllTasks();
                expect(removed).toContain(task.task_id);
            } finally {
                rename.resume();
                await save;
                rename.restore();
            }
            expect(fs.existsSync(taskFilePath(task.task_id))).toBe(false);
            expect(TaskManagerState.load()).toBeNull();
        }
    );

    test.each(['removeTask', 'clearAllTasks'] as const)(
        '%s prevents another manager’s in-flight save from reviving deleted history',
        async (method) => {
            const task = finish(manager.createTask());
            const writer = TaskManagerState.load()!;
            jest.spyOn(writer, 'save').mockImplementation(() => {});
            const staleTask = writer.getTask(task.task_id)!;
            const rename = pauseTaskFileWrite(taskFilePath(task.task_id));
            staleTask.rename('snapshot from another manager');
            const save = writer.flushAllPendingSaves();
            await rename.reached;
            try {
                const removed = method === 'removeTask' ? manager.removeTask(task.task_id) : manager.clearAllTasks();
                expect(removed).toContain(task.task_id);
            } finally {
                rename.resume();
                await save;
                rename.restore();
            }

            expect(fs.existsSync(taskFilePath(task.task_id))).toBe(false);
            expect(fs.readdirSync(path.join(tempRootDir!, 'tasks')).filter((file) => file.endsWith('.tmp'))).toEqual(
                []
            );
            const indexPath = path.join(tempRootDir!, 'tasks', 'task_list.json');
            expect(JSON.parse(fs.readFileSync(indexPath, 'utf8'))).toEqual([]);
        }
    );

    test('a stale manager cannot recreate a deleted task in a subsequent synchronous save', () => {
        const task = finish(manager.createTask());
        const writer = TaskManagerState.load()!;
        jest.spyOn(writer, 'save').mockImplementation(() => {});
        const staleTask = writer.getTask(task.task_id)!;
        expect(manager.removeTask(task.task_id)).toContain(task.task_id);
        staleTask.rename('edit after deletion');
        writer.saveSync();

        expect(fs.existsSync(taskFilePath(task.task_id))).toBe(false);
        const indexPath = path.join(tempRootDir!, 'tasks', 'task_list.json');
        expect(JSON.parse(fs.readFileSync(indexPath, 'utf8'))).toEqual([]);
    });

    test('rejects input to an ended task that another manager deleted', async () => {
        const task = finish(manager.createTask());
        const other = TaskManagerState.load()!;
        const staleTask = other.getTask(task.task_id)!;
        expect(manager.removeTask(task.task_id)).toContain(task.task_id);
        const submit = jest
            .spyOn(other, 'refreshLazyTaskSystemPrompt')
            .mockRejectedValue(new Error('unexpected submission'));

        await expect(staleTask.submitUserMessage('keep this draft')).resolves.toEqual({
            status: 'error',
            messageKey: 'chat.submit.taskUnavailable'
        });
        expect(submit).not.toHaveBeenCalled();
    });

    test('rejects input when a task is deleted while preparing to send', async () => {
        const task = finish(manager.createTask());
        const other = TaskManagerState.load()!;
        const staleTask = other.getTask(task.task_id)!;
        jest.spyOn(other, 'refreshLazyTaskSystemPrompt').mockImplementation(async () => {
            manager.removeTask(task.task_id);
        });
        const handleUserMessage = jest.spyOn(staleTask.extensions, 'handleUserMessage');

        await expect(staleTask.submitUserMessage('keep this draft')).resolves.toEqual({
            status: 'error',
            messageKey: 'chat.submit.taskUnavailable'
        });
        expect(handleUserMessage).not.toHaveBeenCalled();
        expect(staleTask.chat_context.messages).toHaveLength(1);
    });

    test('reschedules a task file save even if the index lock clears before saving the index', async () => {
        const task = finish(manager.createTask());
        jest.mocked(manager.save).mockRestore();
        const lockPath = `${taskFilePath('task_list')}.lock`;
        const mkdir = lockFs.mkdirSync.bind(lockFs);
        const lockContended = Promise.withResolvers<void>();
        let contestedAttempts = 0;
        const contend = jest.spyOn(lockFs, 'mkdirSync').mockImplementation((directory, options) => {
            if (directory === lockPath && contestedAttempts++ < 41) {
                lockContended.resolve();
                throw Object.assign(new Error('another process owns the index lock'), { code: 'EEXIST' });
            }
            return mkdir(directory, options);
        });
        const stat = lockFs.statSync.bind(lockFs);
        jest.spyOn(lockFs, 'statSync').mockImplementation((file, options) => {
            if (file === lockPath && contestedAttempts <= 41) return { mtime: new Date() } as fs.Stats;
            return stat(file, options);
        });
        const write = pauseTaskFileWrite(taskFilePath(task.task_id));
        const saves = manager as unknown as { waitForPendingWrites(reportFailure: boolean): Promise<void> };
        try {
            task.rename('unsaved name');
            await jest.advanceTimersByTimeAsync(2000);
            await write.reached;
            write.resume();
            await lockContended.promise;
            await jest.advanceTimersByTimeAsync(1000);
            await saves.waitForPendingWrites(false);
            expect(task._dirty).toBe(true);
            expect(JSON.parse(fs.readFileSync(taskFilePath('task_list'), 'utf8'))[0].task_name).not.toBe(
                'unsaved name'
            );
            contend.mockRestore();
            await jest.advanceTimersByTimeAsync(2000);
            await saves.waitForPendingWrites(false);
            expect(JSON.parse(fs.readFileSync(taskFilePath(task.task_id), 'utf8')).task_name).toBe('unsaved name');
        } finally {
            write.resume();
            write.restore();
        }
    });

    test('a synchronous save defers index contention to the asynchronous writer', async () => {
        const task = finish(manager.createTask());
        task.rename('saved after contention');
        const lock = `${taskFilePath('task_list')}.lock`;
        const wait = jest.spyOn(Atomics, 'wait');
        fs.mkdirSync(lock);
        try {
            expect(() => manager.saveSync()).not.toThrow();
            expect(task._dirty).toBe(true);
            expect(wait).not.toHaveBeenCalled();
        } finally {
            fs.rmdirSync(lock);
        }
        await manager.flushAllPendingSaves();
        expect(JSON.parse(fs.readFileSync(taskFilePath(task.task_id), 'utf8')).task_name).toBe(
            'saved after contention'
        );
    });

    test.each(['removeTask', 'clearAllTasks'] as const)(
        '%s keeps a task hidden from a concurrent writer and recovery when unlink returns EPERM',
        async (method) => {
            const task = finish(manager.createTask());
            const taskFile = taskFilePath(task.task_id);
            const indexPath = path.join(tempRootDir!, 'tasks', 'task_list.json');
            const originalIndex = fs.readFileSync(indexPath, 'utf8');
            const originalBody = fs.readFileSync(taskFile, 'utf8');
            const artifact = path.join(getTaskArtifactDirectory(task.task_id), 'history.txt');
            fs.writeFileSync(artifact, 'externalized history');
            const writer = TaskManagerState.load()!;
            jest.spyOn(writer, 'save').mockImplementation(() => {});
            const staleTask = writer.getTask(task.task_id)!;
            const write = pauseTaskFileWrite(taskFile);
            staleTask.rename('in-flight write');
            const pending = writer.flushAllPendingSaves();
            await write.reached;
            const unlink = fs.unlinkSync.bind(fs);
            const failure = jest.spyOn(fs, 'unlinkSync').mockImplementation((file) => {
                if (file === taskFile) {
                    throw Object.assign(new Error('task file is locked'), { code: 'EPERM' });
                }
                unlink(file);
            });
            try {
                const removed = method === 'removeTask' ? manager.removeTask(task.task_id) : manager.clearAllTasks();
                expect(removed).toContain(task.task_id);
            } finally {
                failure.mockRestore();
                write.resume();
                try {
                    await pending;
                } finally {
                    write.restore();
                }
            }
            expect(JSON.parse(fs.readFileSync(indexPath, 'utf8'))).toEqual([]);
            expect(fs.readFileSync(taskFile, 'utf8')).toBe(originalBody);
            expect(fs.readFileSync(artifact, 'utf8')).toBe('externalized history');
            expect(writer.getTaskList()).toEqual([]);

            staleTask.rename('later synchronous save');
            writer.saveSync();
            expect(JSON.parse(fs.readFileSync(indexPath, 'utf8'))).toEqual([]);
            expect(fs.readFileSync(taskFile, 'utf8')).toBe(originalBody);
            fs.writeFileSync(indexPath, originalIndex);
            expect(TaskManagerState.load()).toBeNull();
            fs.writeFileSync(indexPath, originalIndex);
            new TaskManagerState().saveSync();
            expect(JSON.parse(fs.readFileSync(indexPath, 'utf8'))).toEqual([]);
            fs.unlinkSync(indexPath);
            expect(TaskManagerState.load()).toBeNull();
            expect(TaskManagerState.rebuildTaskListFromDirectory()).toBeNull();
            const recovered = TaskManagerState.rebuildTaskListFromDirectory({ includeDeletionMarked: true });
            expect(recovered?.peekTask(task.task_id)?.chat_context.lastUserMessage()?.getPlainText()).toBe(
                'saved prompt'
            );
            expect(fs.existsSync(path.join(tempRootDir!, 'tasks', '.deleted-tasks', task.task_id))).toBe(false);
            expect(TaskManagerState.load()?.peekTask(task.task_id)).toBeDefined();
        }
    );

    test.each(['legacy entry', 'missing entry'])(
        'keeps a written task when its snapshot is stale and the index has a %s',
        async (entry) => {
            const task = finish(manager.createTask());
            const file = taskFilePath(task.task_id);
            const index = taskFilePath('task_list');
            const writer = manager as unknown as {
                _writeTaskList: (directory: string, index: string) => Promise<void>;
            };
            const write = writer._writeTaskList.bind(writer);
            jest.spyOn(writer, '_writeTaskList').mockImplementationOnce(async (directory, indexPath) => {
                fs.appendFileSync(file, '\n');
                fs.writeFileSync(index, JSON.stringify(entry === 'legacy entry' ? [{ task_id: task.task_id }] : []));
                await write(directory, indexPath);
            });

            task.rename('updated');
            await manager.flushAllPendingSaves();
            expect(JSON.parse(fs.readFileSync(index, 'utf8'))).toEqual([
                expect.objectContaining({ task_id: task.task_id })
            ]);
        }
    );

    test('subscription feedback does not reload history for a passive subscriber after eviction', async () => {
        const task = finish(manager.createTask());
        task.addSubscriber(new BaseTaskUpdateSubscriber());
        expect(manager.requestTaskMemoryRelease(task)).toBe(true);
        await task.sendSubscriptionFeedback();
        expect(task._fullyLoaded).toBe(false);
    });

    test('stages a regular index asynchronously and discards it when another manager deletes a task', async () => {
        const task = finish(manager.createTask());
        const writer = TaskManagerState.load()!;
        jest.spyOn(writer, 'save').mockImplementation(() => {});
        const index = taskFilePath('task_list');
        const write = pauseTaskFileWrite(index);
        const syncWrite = jest.spyOn(fs, 'writeFileSync');
        writer.getTask(task.task_id)!.rename('staged index');
        const saved = writer.flushAllPendingSaves();
        try {
            expect(await Promise.race([write.reached.then(() => 'staged'), saved.then(() => 'finished')])).toBe(
                'staged'
            );
            expect(fs.existsSync(`${index}.lock`)).toBe(false);
            syncWrite.mockClear();
            expect(manager.removeTask(task.task_id)).toEqual([task.task_id]);
            syncWrite.mockClear();
            write.resume();
            await saved;
            expect(syncWrite.mock.calls.some(([file]) => String(file).startsWith(`${index}.`))).toBe(false);
            expect(JSON.parse(fs.readFileSync(index, 'utf8'))).toEqual([]);
        } finally {
            write.resume();
            await saved;
            write.restore();
            syncWrite.mockRestore();
        }
    });

    test('keeps the on-disk index intact when a writer cannot read it', async () => {
        const task = finish(manager.createTask());
        const index = taskFilePath('task_list');
        const original = fs.readFileSync(index, 'utf8');
        const other = new TaskManagerState();
        jest.spyOn(other, 'save').mockImplementation(() => {});
        other.createTask();
        const read = fs.promises.readFile.bind(fs.promises);
        const denied = Object.assign(new Error('task index cannot be read'), { code: 'EACCES' });
        const busy = jest
            .spyOn(fs.promises, 'readFile')
            .mockImplementation((file, options) => (file === index ? Promise.reject(denied) : read(file, options)));
        try {
            await expect(other.flushAllPendingSaves()).rejects.toBe(denied);
            expect(fs.readFileSync(index, 'utf8')).toBe(original);
        } finally {
            busy.mockRestore();
        }
        await other.flushAllPendingSaves();
        expect(TaskManagerState.load()?.peekTask(task.task_id)).toBeDefined();
    });

    test('keeps a legacy entry lazy-loadable when the staged task metadata becomes stale', async () => {
        const task = finish(manager.createTask());
        const file = taskFilePath(task.task_id);
        const index = taskFilePath('task_list');
        fs.writeFileSync(index, JSON.stringify([{ task_id: task.task_id }]));
        const write = pauseTaskFileWrite(index);
        task.rename('stale task metadata');
        const flushing = manager.flushAllPendingSaves();
        try {
            await write.reached;
            const replacement = JSON.parse(fs.readFileSync(file, 'utf8'));
            replacement.task_name = 'new task file without a published index';
            fs.writeFileSync(file, JSON.stringify(replacement));
            write.resume();
            await flushing;
            expect(JSON.parse(fs.readFileSync(index, 'utf8'))).toEqual([{ task_id: task.task_id }]);
            const other = finish(manager.createTask());
            expect(JSON.parse(fs.readFileSync(index, 'utf8'))[0]).toEqual({ task_id: task.task_id });
            expect(TaskManagerState.load()?.peekTask(other.task_id)).toBeDefined();
            expect(TaskManagerState.load()?.peekTask(task.task_id)?.task_name).toBe(replacement.task_name);
        } finally {
            write.resume();
            await flushing;
            write.restore();
        }
    });

    test('a staged task snapshot cannot overwrite history adopted from disk by recovery', async () => {
        const task = finish(manager.createTask());
        const file = taskFilePath(task.task_id);
        const before = fs.readFileSync(file, 'utf8');
        const write = pauseTaskFileWrite(file);
        task.rename('old task snapshot');
        const saving = manager.flushAllPendingSaves();
        try {
            await write.reached;
            manager.adoptRecoveredTasks(TaskManagerState.rebuildTaskListFromDirectory()!.tasks);
            expect(manager.peekTask(task.task_id)).not.toBe(task);
            write.resume();
            await saving;
            expect(fs.readFileSync(file, 'utf8')).toBe(before);
        } finally {
            write.resume();
            await saving;
            write.restore();
        }
    });

    test('flush waits for an index replacement started by the idle sweep', async () => {
        const task = manager.createTask();
        manager.saveSync();
        stopSweeps.push(manager.startTaskMemorySweep());
        const write = pauseTaskFileWrite(taskFilePath('task_list'));
        const writer = manager as unknown as { _writeAll: () => Promise<void> };
        const save = jest.spyOn(writer, '_writeAll');
        let flush: Promise<void> | undefined;
        try {
            jest.advanceTimersByTime(sweepInterval);
            await write.reached;
            expect(manager.peekTask(task.task_id)).toBeUndefined();
            flush = manager.flushAllPendingSaves();
            await jest.advanceTimersByTimeAsync(0);
            expect(save).not.toHaveBeenCalled();
        } finally {
            write.resume();
            await flush;
            write.restore();
        }
    });

    test('recovering the task list stops running tasks whose in-memory state is replaced', () => {
        const task = manager.createTask();
        task.task_status = 'running';
        manager.saveSync();
        const recovered = TaskManagerState.rebuildTaskListFromDirectory()!.tasks;

        manager.adoptRecoveredTasks(recovered);

        expect(task.task_status).toBe('stopped');
        expect(manager.peekTask(task.task_id)).toBe(recovered[0]);
    });

    test('idle pruning keeps the index entry of a task recreated while the index was staging', async () => {
        const task = manager.createTask();
        manager.saveSync();
        stopSweeps.push(manager.startTaskMemorySweep());
        const write = pauseTaskFileWrite(taskFilePath('task_list'));
        let flush: Promise<void> | undefined;
        try {
            jest.advanceTimersByTime(sweepInterval);
            await write.reached;
            const other = new TaskManagerState();
            jest.spyOn(other, 'save').mockImplementation(() => {});
            createTask(other, task.task_id)._dirty = true;
            other.saveSync();
            flush = manager.flushAllPendingSaves();
            write.resume();
            await flush;
            expect(JSON.parse(fs.readFileSync(taskFilePath('task_list'), 'utf8'))[0].task_id).toBe(task.task_id);
            expect(TaskManagerState.load()?.peekTask(task.task_id)?.task_name).toBe(`name-${task.task_id}`);
        } finally {
            write.resume();
            await (flush ?? manager.flushAllPendingSaves());
            write.restore();
        }
    });

    test('an index update does not publish a task removed after its file had already committed', async () => {
        const task = finish(manager.createTask());
        const writer = TaskManagerState.load()!;
        jest.spyOn(writer, 'save').mockImplementation(() => {});
        const staleTask = writer.getTask(task.task_id)!;
        const indexWriter = writer as unknown as {
            _writeTaskList: (directory: string, index: string) => Promise<void>;
        };
        const writeIndex = indexWriter._writeTaskList.bind(writer);
        jest.spyOn(indexWriter, '_writeTaskList').mockImplementation(async (directory, index) => {
            expect(manager.removeTask(task.task_id)).toContain(task.task_id);
            await writeIndex(directory, index);
        });
        staleTask.rename('saved just before deletion');
        await writer.flushAllPendingSaves();

        const indexPath = path.join(tempRootDir!, 'tasks', 'task_list.json');
        expect(JSON.parse(fs.readFileSync(indexPath, 'utf8'))).toEqual([]);
    });

    test('keeps the index metadata from the last writer of the task file', async () => {
        const task = finish(manager.createTask());
        const otherManager = TaskManagerState.load()!;
        jest.spyOn(otherManager, 'save').mockImplementation(() => {});
        const otherTask = otherManager.getTask(task.task_id)!;
        const indexWriter = manager as unknown as {
            _writeTaskList: (directory: string, index: string) => Promise<void>;
        };
        const writeIndex = indexWriter._writeTaskList.bind(manager);
        jest.spyOn(indexWriter, '_writeTaskList').mockImplementationOnce(async (directory, index) => {
            otherTask.rename('second writer');
            await otherManager.flushAllPendingSaves();
            await writeIndex(directory, index);
        });

        task.rename('first writer');
        await manager.flushAllPendingSaves();

        expect(JSON.parse(fs.readFileSync(taskFilePath(task.task_id), 'utf8')).task_name).toBe('second writer');
        expect(TaskManagerState.load()?.peekTask(task.task_id)?.task_name).toBe('second writer');
    });

    test('rescans files committed while reading task history without holding the index lock', () => {
        const task = finish(manager.createTask());
        const otherManager = new TaskManagerState();
        jest.spyOn(otherManager, 'save').mockImplementation(() => {});
        const otherTask = otherManager.createTask();
        otherTask.rename('saved during recovery');
        const indexPath = path.join(tempRootDir!, 'tasks', 'task_list.json');
        const loadTask = TaskState.load.bind(TaskState);
        let sawLock: boolean | undefined;
        jest.spyOn(TaskState, 'load').mockImplementationOnce((file, owner) => {
            const loaded = loadTask(file, owner);
            sawLock = fs.existsSync(`${indexPath}.lock`);
            if (!sawLock) otherManager.saveSync();
            return loaded;
        });

        const recovered = TaskManagerState.rebuildTaskListFromDirectory();

        expect(sawLock).toBe(false);
        const ids = [task.task_id, otherTask.task_id].sort();
        expect(recovered?.tasks.map((entry) => entry.task_id).sort()).toEqual(ids);
        const entries: Array<{ task_id: string }> = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
        expect(entries.map((entry) => entry.task_id).sort()).toEqual(ids);
    });

    test('rebuild rechecks the revision of files replaced under the same name', () => {
        const task = finish(manager.createTask());
        const loadTask = TaskState.load.bind(TaskState);
        jest.spyOn(TaskState, 'load').mockImplementationOnce((file, owner) => {
            const loaded = loadTask(file, owner);
            task.rename('updated during recovery');
            manager.saveSync();
            return loaded;
        });

        expect(TaskManagerState.rebuildTaskListFromDirectory()?.peekTask(task.task_id)?.task_name).toBe(
            'updated during recovery'
        );
        expect(TaskManagerState.load()?.peekTask(task.task_id)?.task_name).toBe('updated during recovery');
    });

    test('waits for another index writer before reading the index for an ordinary save', async () => {
        const task = finish(manager.createTask());
        task.rename('pending index');
        const indexPath = path.join(tempRootDir!, 'tasks', 'task_list.json');
        const lockedIndex = `${indexPath}.lock`;
        const rename = pauseTaskFileWrite(taskFilePath(task.task_id));
        fs.mkdirSync(lockedIndex);
        const save = manager.flushAllPendingSaves();
        await rename.reached;
        rename.resume();
        let finished = false;
        void save.then(
            () => (finished = true),
            () => {}
        );
        try {
            // The competing process owns the lock when it publishes this task and its index entry.
            await jest.advanceTimersByTimeAsync(40);
            const other = new TaskState(new TaskManagerState());
            fs.writeFileSync(taskFilePath(other.task_id), JSON.stringify(other.toJSON()));
            fs.writeFileSync(indexPath, JSON.stringify([other.toIndexJSON()]));
            const wroteWhileLocked = finished;
            fs.rmdirSync(lockedIndex);
            await jest.advanceTimersByTimeAsync(100);
            await save;

            expect(wroteWhileLocked).toBe(false);
            const entries: Array<{ task_id: string }> = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
            expect(entries.map((entry) => entry.task_id).sort()).toEqual([task.task_id, other.task_id].sort());
        } finally {
            if (fs.existsSync(lockedIndex)) fs.rmdirSync(lockedIndex);
            await jest.advanceTimersByTimeAsync(100);
            await save;
            rename.restore();
        }
    });

    test('does not overwrite another manager’s changes to a task it has not modified', async () => {
        const renamed = finish(manager.createTask());
        renamed.rename('original name');
        const removed = finish(manager.createTask());
        manager.saveSync();
        const otherManager = TaskManagerState.load()!;
        jest.spyOn(otherManager, 'save').mockImplementation(() => {});

        renamed.rename('updated elsewhere');
        manager.removeTask(removed.task_id);
        await manager.flushAllPendingSaves();
        const created = otherManager.createTask();
        await otherManager.flushAllPendingSaves();

        const indexPath = path.join(tempRootDir!, 'tasks', 'task_list.json');
        const entries: Array<{ task_id: string; task_name: string }> = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
        expect(entries.map((entry) => entry.task_id)).toEqual([renamed.task_id, created.task_id]);
        expect(entries[0].task_name).toBe('updated elsewhere');
    });

    test.each(['{}', 'null', '[null]'])('recovers saved history from a malformed but valid JSON index %s', (json) => {
        const task = finish(manager.createTask());
        fs.writeFileSync(taskFilePath('task_list'), json);
        const recovered = TaskManagerState.load()?.getTask(task.task_id);
        expect(recovered?.chat_context.lastUserMessage()?.getPlainText()).toBe('saved prompt');
    });

    test('loads saved history when the missing index is locked by another process', () => {
        const task = finish(manager.createTask());
        const indexPath = path.join(tempRootDir!, 'tasks', 'task_list.json');
        fs.unlinkSync(indexPath);
        fs.mkdirSync(`${indexPath}.lock`);
        try {
            const reopened = TaskManagerState.load();
            expect(reopened?.peekTask(task.task_id)).toBeDefined();
            expect(fs.existsSync(indexPath)).toBe(false);
        } finally {
            fs.rmdirSync(`${indexPath}.lock`);
        }
    });

    test('merges fresh entries after another manager saves during a pending save and deletion', async () => {
        const removed = finish(manager.createTask());
        const otherManager = new TaskManagerState();
        jest.spyOn(otherManager, 'save').mockImplementation(() => {});
        const beforeDelete = otherManager.createTask();
        beforeDelete.rename('original name');
        otherManager.saveSync();
        const duringWrite = otherManager.createTask();
        const laterManager = new TaskManagerState();
        jest.spyOn(laterManager, 'save').mockImplementation(() => {});
        const afterRename = laterManager.createTask();
        const indexPath = path.join(tempRootDir!, 'tasks', 'task_list.json');
        const rename = pauseTaskFileWrite(taskFilePath(removed.task_id));
        removed.rename('pending index');
        const save = manager.flushAllPendingSaves();
        await rename.reached;
        try {
            beforeDelete.rename('updated name');
            otherManager.saveSync();
            expect(manager.removeTask(removed.task_id)).toContain(removed.task_id);
            laterManager.saveSync();
        } finally {
            rename.resume();
            try {
                await save;
            } finally {
                rename.restore();
            }
        }

        const entries: Array<{ task_id: string; task_name: string }> = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
        expect(entries.map((entry) => entry.task_id).sort()).toEqual(
            [beforeDelete.task_id, duringWrite.task_id, afterRename.task_id].sort()
        );
        expect(entries.find((entry) => entry.task_id === beforeDelete.task_id)?.task_name).toBe('updated name');
    });

    test('preserves multiple synchronous index removals when the underlying task files remain', async () => {
        const first = finish(manager.createTask());
        const second = finish(manager.createTask());
        const indexPath = path.join(tempRootDir!, 'tasks', 'task_list.json');
        const rename = pauseTaskFileWrite(taskFilePath(first.task_id));
        first.rename('pending index');
        const save = manager.flushAllPendingSaves();
        await rename.reached;
        try {
            first._corrupted = true;
            second._corrupted = true;
            expect(manager.removeCorruptedTaskEntry(first.task_id)).toBe(true);
            expect(manager.removeCorruptedTaskEntry(second.task_id)).toBe(true);
        } finally {
            rename.resume();
            try {
                await save;
            } finally {
                rename.restore();
            }
        }
        expect(JSON.parse(fs.readFileSync(indexPath, 'utf8'))).toEqual([]);
        expect(fs.existsSync(taskFilePath(first.task_id))).toBe(true);
        expect(fs.existsSync(taskFilePath(second.task_id))).toBe(true);
    });

    test('returns no corrupted task during contention and removes its index entry after retry', async () => {
        const task = finish(manager.createTask());
        task._corrupted = true;
        const lock = `${taskFilePath('task_list')}.lock`;
        fs.mkdirSync(lock);
        try {
            expect(manager.getTask(task.task_id)).toBeUndefined();
            expect(manager.peekTask(task.task_id)).toBe(task);
        } finally {
            fs.rmdirSync(lock);
        }
        await jest.advanceTimersByTimeAsync(50);
        expect(manager.peekTask(task.task_id)).toBeUndefined();
        expect(fs.existsSync(taskFilePath(task.task_id))).toBe(true);
        expect(JSON.parse(fs.readFileSync(taskFilePath('task_list'), 'utf8'))).toEqual([]);
    });

    test('an unrelated save in a stale manager does not reindex a removed corrupt task', () => {
        const corrupt = finish(manager.createTask());
        const other = TaskManagerState.load()!;
        const unrelated = other.createTask();
        corrupt._corrupted = true;
        expect(manager.removeCorruptedTaskEntry(corrupt.task_id)).toBe(true);
        other.saveSync();

        const index = JSON.parse(fs.readFileSync(taskFilePath('task_list'), 'utf8'));
        expect(index.map(({ task_id }: { task_id: string }) => task_id)).toEqual([unrelated.task_id]);
        expect(fs.existsSync(taskFilePath(corrupt.task_id))).toBe(true);
    });

    test('recursive deletion holds the index lock until all children and the index are deleted', () => {
        const parent = finish(manager.createTask());
        const first = finish(manager.createSubTask(parent.task_id));
        const second = finish(manager.createSubTask(parent.task_id));
        const unrelated = finish(manager.createTask());
        const indexPath = taskFilePath('task_list');
        const lockPath = `${indexPath}.lock`;
        const removeDirectory = lockFs.rmdirSync.bind(lockFs);
        const release = jest.spyOn(lockFs, 'rmdirSync').mockImplementation((directory, options) => {
            removeDirectory(directory, options);
            if (directory !== lockPath || fs.existsSync(taskFilePath(first.task_id))) return;
            // A competing process takes the lock if deletion released it before updating the index.
            const entries: Array<{ task_id: string }> = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
            if (entries.some(({ task_id }) => task_id === parent.task_id)) fs.mkdirSync(lockPath);
        });

        try {
            expect(manager.removeTask(parent.task_id)).toEqual([first.task_id, second.task_id, parent.task_id]);
            expect(manager.getTaskList().map(({ task_id }) => task_id)).toEqual([unrelated.task_id]);
            const entries: Array<{ task_id: string }> = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
            expect(entries.map(({ task_id }) => task_id)).toEqual([unrelated.task_id]);
            for (const task of [first, second, parent]) expect(fs.existsSync(taskFilePath(task.task_id))).toBe(false);
            expect(fs.existsSync(taskFilePath(unrelated.task_id))).toBe(true);
        } finally {
            release.mockRestore();
            if (fs.existsSync(lockPath)) fs.rmdirSync(lockPath);
        }
    });

    test('recursive deletion fails fast before changing tasks if another process owns the index lock', () => {
        const parent = finish(manager.createTask());
        const child = finish(manager.createSubTask(parent.task_id));
        const indexPath = taskFilePath('task_list');
        const before = fs.readFileSync(indexPath, 'utf8');
        const lockPath = `${indexPath}.lock`;
        const wait = jest.spyOn(Atomics, 'wait');
        fs.mkdirSync(lockPath);
        try {
            expect(() => manager.removeTask(parent.task_id)).toThrow(expect.objectContaining({ code: 'ELOCKED' }));
            expect(wait).not.toHaveBeenCalled();
            expect(parent._dirty).toBe(false);
            expect(child._dirty).toBe(false);
            expect(manager.getTaskList().map(({ task_id }) => task_id)).toEqual([parent.task_id, child.task_id]);
            expect(fs.readFileSync(indexPath, 'utf8')).toBe(before);
            expect(fs.existsSync(taskFilePath(parent.task_id))).toBe(true);
            expect(fs.existsSync(taskFilePath(child.task_id))).toBe(true);
        } finally {
            fs.rmdirSync(lockPath);
        }
        expect(manager.removeTask(parent.task_id)).toEqual([child.task_id, parent.task_id]);
    });

    test('deleting a task leaves unrelated history to the asynchronous writer', async () => {
        const deleted = finish(manager.createTask());
        const unrelated = finish(manager.createTask());
        unrelated.rename('new name');
        const serialize = jest.spyOn(unrelated, 'toJSON');
        jest.mocked(manager.save).mockClear();

        expect(manager.removeTask(deleted.task_id)).toEqual([deleted.task_id]);
        expect(serialize).not.toHaveBeenCalled();
        expect(unrelated._dirty).toBe(true);
        expect(manager.save).toHaveBeenCalled();

        await manager.flushAllPendingSaves();
        expect(JSON.parse(fs.readFileSync(taskFilePath(unrelated.task_id), 'utf8')).task_name).toBe('new name');
    });

    test.each(['removeTask', 'clearAllTasks'] as const)(
        '%s preserves the in-flight save when deletion aborts before committing',
        async (method) => {
            const task = finish(manager.createTask());
            const rename = pauseTaskFileWrite(taskFilePath(task.task_id));
            task.rename('keep this task');
            const save = manager.flushAllPendingSaves();
            await rename.reached;
            const lockPath = `${taskFilePath('task_list')}.lock`;
            fs.mkdirSync(lockPath);
            try {
                expect(() =>
                    method === 'removeTask' ? manager.removeTask(task.task_id) : manager.clearAllTasks()
                ).toThrow(expect.objectContaining({ code: 'ELOCKED' }));
            } finally {
                fs.rmdirSync(lockPath);
                rename.resume();
                await save;
                rename.restore();
            }
            expect(manager.peekTask(task.task_id)).toBe(task);
            expect(JSON.parse(fs.readFileSync(taskFilePath(task.task_id), 'utf8')).task_name).toBe('keep this task');
        }
    );

    test('reclaims background history read after restart without a parent or channel', async () => {
        const original = finish(manager.createTask(undefined, { background: true }));
        const restarted = TaskManagerState.load()!;
        stopSweeps.push(restarted.startTaskMemorySweep());
        const task = restarted.getTask(original.task_id)!;
        expect(task.chat_context.lastUserMessage()?.getPlainText()).toBe('saved prompt');
        await jest.advanceTimersByTimeAsync(sweepInterval);
        expect(task._fullyLoaded).toBe(false);
    });

    test('reclaims a regular task loaded by file trash without a view', async () => {
        const original = finish(manager.createTask());
        const restarted = TaskManagerState.load()!;
        stopSweeps.push(restarted.startTaskMemorySweep());
        jest.spyOn(GlobalState, 'getInstance').mockReturnValue({ taskManagerState: restarted } as GlobalState);

        expect((await FileTrashApplication.prototype.getTaskContext(original.task_id))?.last_user_message).toBe(
            'saved prompt'
        );
        await jest.advanceTimersByTimeAsync(sweepInterval);
        expect(restarted.peekTask(original.task_id)?._fullyLoaded).toBe(false);
    });

    test('reclaims tasks fully loaded during index recovery', () => {
        const original = finish(manager.createTask());
        fs.unlinkSync(path.join(tempRootDir!, 'tasks', 'task_list.json'));
        const recovered = TaskManagerState.load()!;
        stopSweeps.push(recovered.startTaskMemorySweep());

        jest.advanceTimersByTime(sweepInterval);
        expect(recovered.peekTask(original.task_id)?._fullyLoaded).toBe(false);
    });

    test('reclaims a child reloaded directly by its chat context getter', async () => {
        const parent = manager.createTask();
        const child = finish(manager.createSubTask(parent.task_id));
        stopSweeps.push(manager.startTaskMemorySweep());

        await jest.advanceTimersByTimeAsync(sweepInterval);
        expect(child._fullyLoaded).toBe(false);
        expect(child.chat_context.lastUserMessage()?.getPlainText()).toBe('saved prompt');
        await jest.advanceTimersByTimeAsync(sweepInterval);
        expect(child._fullyLoaded).toBe(false);
        expect(parent._fullyLoaded).toBe(true);
    });

    test('protects an unfinished read of a reopened task through a sweep', async () => {
        const task = finish(manager.createTask());
        stopSweeps.push(manager.startTaskMemorySweep());
        jest.advanceTimersByTime(sweepInterval);
        expect(task._fullyLoaded).toBe(false);
        const read = task.withTaskMemoryRetained(async () => {
            task.ensureLoaded();
            await new Promise((resolve) => setTimeout(resolve, 2 * sweepInterval));
            return task.chat_context.lastUserMessage()?.getPlainText();
        });

        await jest.advanceTimersByTimeAsync(sweepInterval);
        expect(task._fullyLoaded).toBe(true);
        await jest.advanceTimersByTimeAsync(sweepInterval);
        await expect(read).resolves.toBe('saved prompt');
        await jest.advanceTimersByTimeAsync(sweepInterval);
        expect(task._fullyLoaded).toBe(false);
    });

    test('keeps a task loaded during an interrupt handoff after its status becomes stopped', async () => {
        const task = finish(manager.createTask());
        task.task_status = 'running';
        let finishHandoff!: (settled: Set<never>) => void;
        jest.spyOn(task as any, 'detachRunningToolsToBackground').mockReturnValue(
            new Promise<Set<never>>((resolve) => {
                finishHandoff = resolve;
            })
        );
        const interrupted = task.interruptForNewMessage();
        try {
            expect(task.task_status).toBe('stopped');
            expect(manager.requestTaskMemoryRelease(task)).toBe(false);
        } finally {
            finishHandoff(new Set());
            await interrupted;
        }
        manager.saveSync();
        expect(manager.requestTaskMemoryRelease(task)).toBe(true);
    });

    test('keeps a task loaded while compaction is still determining its budget', () => {
        const task = finish(manager.createTask());
        const state = task as unknown as { _compactPromise?: Promise<{ compacted: boolean }> };
        state._compactPromise = new Promise(() => {});
        expect(task.compactProgress).toBeUndefined();
        expect(manager.requestTaskMemoryRelease(task)).toBe(false);
        state._compactPromise = undefined;
        expect(manager.requestTaskMemoryRelease(task)).toBe(true);
    });

    test.each(['refreshBaseToolsets', 'refreshToolsets'] as const)(
        '%s retains the task while rebuilding tools',
        async (method) => {
            const task = finish(manager.createTask());
            let finishBuild!: (toolsets: []) => void;
            jest.spyOn(task, 'buildToolsets').mockReturnValue(
                new Promise((resolve) => {
                    finishBuild = resolve;
                })
            );
            jest.spyOn(task, 'rebuildSystemPrompt').mockResolvedValue();
            const refresh = task[method]();
            try {
                expect(manager.requestTaskMemoryRelease(task)).toBe(false);
            } finally {
                finishBuild([]);
                await refresh;
            }
            expect(manager.requestTaskMemoryRelease(task)).toBe(true);
        }
    );

    test('an existing conversation remains loaded while preparing a new turn', async () => {
        const task = finish(manager.createTask());
        const failure = new Error('fixture ends before executing the turn');
        let finishPreparation!: () => void;
        let notifyPreparing!: () => void;
        const preparing = new Promise<void>((resolve) => {
            notifyPreparing = resolve;
        });
        jest.spyOn(manager, 'refreshLazyTaskSystemPrompt').mockImplementation(async () => {
            await new Promise<void>((resolve) => {
                finishPreparation = resolve;
                notifyPreparing();
            });
            throw failure;
        });
        const submission = task.submitUserMessage('continue');
        await preparing;
        try {
            expect(task.task_status).toBe('stopped');
            expect(manager.requestTaskMemoryRelease(task)).toBe(false);
        } finally {
            finishPreparation();
            await expect(submission).rejects.toBe(failure);
        }
        expect(task.isTaskMemoryRetained).toBe(false);
    });

    test('a background dispatch that fails before submitting can still be swapped out', async () => {
        const failure = new Error('preparation failed');
        jest.spyOn(manager, 'initHarness').mockRejectedValue(failure);
        await expect(
            manager.dispatchPromptToAgent(AgentRegistry.getMainAgent(), undefined, 'start', {
                workspace: tempRootDir
            })
        ).rejects.toBe(failure);
        const [task] = manager.tasks;
        manager.saveSync();
        jest.advanceTimersByTime(sweepInterval);
        expect(task._fullyLoaded).toBe(false);
    });
});

describe('TaskState.unload', () => {
    afterEach(() => {
        cleanupTempTaskDirectory();
    });

    test('卸载后释放重字段并切回懒加载壳状态', () => {
        createTempTaskDirectory();
        const manager = new TaskManagerState();
        const task = createTask(manager, 'task-unload-basic');

        expect(task._fullyLoaded).toBe(true);
        expect(rawMessages(task)).toHaveLength(1);

        const released = task.unload();

        expect(released).toBe(true);
        expect(task._fullyLoaded).toBe(false);
        expect(rawMessages(task)).toHaveLength(0);
        expect(task._lazyFilePath).toBe(taskFilePath('task-unload-basic'));
        expect(task._lazySimplifiedJSON).toBeDefined();
    });

    test('卸载后 toSimplifiedJSON 返回缓存元数据', () => {
        createTempTaskDirectory();
        const manager = new TaskManagerState();
        const task = createTask(manager, 'task-unload-simplified');

        task.unload();

        const simplified = task.toSimplifiedJSON() as Record<string, unknown>;
        expect(simplified.task_id).toBe('task-unload-simplified');
        expect(simplified.task_name).toBe('name-task-unload-simplified');
        // 仍处于懒加载壳状态，说明没有因访问简化元数据而回读磁盘
        expect(task._fullyLoaded).toBe(false);
    });

    test('卸载后重新加载可完整恢复消息历史（往返一致）', () => {
        createTempTaskDirectory();
        const manager = new TaskManagerState();
        const task = createTask(manager, 'task-unload-roundtrip');
        task._dirty = true;

        task.unload();
        expect(rawMessages(task)).toHaveLength(0);
        expect(fs.existsSync(taskFilePath('task-unload-roundtrip'))).toBe(true);

        task.ensureLoaded();

        expect(task._fullyLoaded).toBe(true);
        expect(task.chat_context.messages).toHaveLength(1);
        expect(JSON.stringify((task.chat_context.messages[0] as UserMessage).content)).toContain('hello unload');
    });

    test('卸载后访问 chat_context 会自动重新加载（惰性恢复）', () => {
        createTempTaskDirectory();
        const manager = new TaskManagerState();
        const task = createTask(manager, 'task-unload-lazy-reload');
        task._dirty = true;

        task.unload();
        expect(task._fullyLoaded).toBe(false);

        // getter 在未加载时触发 ensureLoaded()，从磁盘恢复完整数据
        expect(task.chat_context.messages).toHaveLength(1);
        expect(task._fullyLoaded).toBe(true);
    });

    test('未落盘的修改会在卸载前写回磁盘', () => {
        createTempTaskDirectory();
        const manager = new TaskManagerState();
        const task = createTask(manager, 'task-unload-dirty');
        task.task_name = 'renamed-before-unload';
        task._dirty = true;

        task.unload();

        const onDisk = JSON.parse(fs.readFileSync(taskFilePath('task-unload-dirty'), 'utf8'));
        expect(onDisk.task_name).toBe('renamed-before-unload');
        expect(task._dirty).toBe(false);
    });

    test('运行中的任务不卸载', () => {
        createTempTaskDirectory();
        const manager = new TaskManagerState();
        const task = createTask(manager, 'task-unload-running');
        task.task_status = 'running';

        expect(task.unload()).toBe(false);
        expect(task._fullyLoaded).toBe(true);
        expect(rawMessages(task)).toHaveLength(1);
    });

    test('waiting 状态的任务不卸载', () => {
        createTempTaskDirectory();
        const manager = new TaskManagerState();
        const task = createTask(manager, 'task-unload-waiting');
        task.task_status = 'waiting';

        expect(task.unload()).toBe(false);
        expect(task._fullyLoaded).toBe(true);
        expect(rawMessages(task)).toHaveLength(1);
    });

    test('failed 状态的任务可卸载（崩溃恢复的 running → failed 路径）', () => {
        createTempTaskDirectory();
        const manager = new TaskManagerState();
        const task = createTask(manager, 'task-unload-failed');
        // 模拟应用退出时任务仍在运行：落盘 running，重新加载后反序列化改写为 failed
        task.task_status = 'running';
        task._dirty = true;
        manager.saveSync(); // 同步落盘（save() 有 2s 节流，测试内等不到文件写出）

        const reloaded = TaskState.load(taskFilePath('task-unload-failed'), manager);
        expect(reloaded.task_status).toBe('failed');

        expect(reloaded.unload()).toBe(true);
        expect(reloaded._fullyLoaded).toBe(false);
    });

    test('会话记忆后台抽取进行中不卸载', () => {
        createTempTaskDirectory();
        const manager = new TaskManagerState();
        const task = createTask(manager, 'task-unload-session-memory');
        (task as unknown as { _sessionMemoryUpdatePromise: Promise<unknown> })._sessionMemoryUpdatePromise =
            Promise.resolve({} as never);

        expect(task.unload()).toBe(false);
        expect(task._fullyLoaded).toBe(true);
    });

    test('turn 收尾期间不卸载（stopped 后收尾写回尚未完成）', () => {
        createTempTaskDirectory();
        const manager = new TaskManagerState();
        const task = createTask(manager, 'task-unload-turn-settling');
        (task as unknown as { _turnRunning: boolean })._turnRunning = true;

        expect(task.unload()).toBe(false);
        expect(task._fullyLoaded).toBe(true);
        expect(rawMessages(task)).toHaveLength(1);
    });

    test('手动压缩进行中不卸载', () => {
        createTempTaskDirectory();
        const manager = new TaskManagerState();
        const task = createTask(manager, 'task-unload-compacting');
        task.compactProgress = {
            type: 'compact',
            task_id: task.task_id,
            task_status: 'stopped',
            phase: 'start',
            trigger: 'manual'
        };

        expect(task.unload()).toBe(false);
        expect(task._fullyLoaded).toBe(true);
    });

    test('消息队列非空的任务不卸载', () => {
        createTempTaskDirectory();
        const manager = new TaskManagerState();
        const task = createTask(manager, 'task-unload-queued');
        task.message_queue.push('pending message');

        expect(task.unload()).toBe(false);
        expect(task._fullyLoaded).toBe(true);
    });

    test('重复卸载幂等：已是懒加载壳时返回 false', () => {
        createTempTaskDirectory();
        const manager = new TaskManagerState();
        const task = createTask(manager, 'task-unload-idempotent');

        expect(task.unload()).toBe(true);
        expect(task.unload()).toBe(false);
    });

    test('卸载后任务列表仍可正常读取（不触发全量加载）', () => {
        createTempTaskDirectory();
        const manager = new TaskManagerState();
        const task = createTask(manager, 'task-unload-list');

        task.unload();

        const entry = (manager.getTaskList() as Array<Record<string, unknown>>).find(
            (item) => item.task_id === 'task-unload-list'
        );
        expect(entry).toBeDefined();
        expect(task._fullyLoaded).toBe(false);
    });
});

describe('TaskState.unload 扩展状态清理', () => {
    afterEach(() => {
        cleanupTempTaskDirectory();
    });

    test('清空扩展持有的整份任务 JSON 副本（restoredRaw）', () => {
        createTempTaskDirectory();
        const manager = new TaskManagerState();
        const task = createTask(manager, 'task-unload-restored-raw');
        rawExtensions(task).restoredRaw = {
            task_id: 'task-unload-restored-raw',
            chat_context: { messages: [{ role: 'user', content: 'x' }] }
        };

        task.unload();

        expect(rawExtensions(task).restoredRaw).toBeUndefined();
    });

    test('调用扩展自定义的 unload hook', () => {
        const unloadedTaskIds: string[] = [];
        registerTaskExtension('unload-test-ext', (t) => ({
            key: 'unload-test-ext',
            unload() {
                unloadedTaskIds.push(t.task_id);
            }
        }));

        createTempTaskDirectory();
        const manager = new TaskManagerState();
        const task = createTask(manager, 'task-unload-ext-hook');

        task.unload();

        expect(unloadedTaskIds).toEqual(['task-unload-ext-hook']);
    });
});
