import fs from 'fs';
import os from 'os';
import path from 'path';
import { jest } from '@jest/globals';
import { ChatContext, UserMessage } from '../../../main/aikernel/messages';
import { registerTaskExtension } from '../../../main/aikernel/task-extension';
import { BaseTaskUpdateSubscriber, TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks';
import { setCustomOpendeskDirectory } from '../../../main/utils/setting';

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
