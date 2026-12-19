import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { jest } from '@jest/globals';

import { ChatContext, UserMessage } from '../../../main/aikernel/messages.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { deserializeTaskFromIndex, serializeTaskForIndex } from '../../../main/aikernel/task/serializer.js';
import { getTaskDirectory, setCustomOpendeskDirectory } from '../../../main/utils/setting.js';

let dataDir: string | undefined;

beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-lazy-preload-'));
    setCustomOpendeskDirectory(dataDir);
    fs.mkdirSync(path.join(dataDir, 'tasks'), { recursive: true });
});

afterEach(() => {
    jest.restoreAllMocks();
    if (dataDir && fs.existsSync(dataDir)) {
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
    dataDir = undefined;
    setCustomOpendeskDirectory(undefined);
});

function createSavedTask(manager: TaskManagerState, taskId: string, text: string): TaskState {
    const task = new TaskState(manager, null);
    task.task_id = taskId;
    task.task_name = `name-${taskId}`;
    task.task_status = 'stopped';
    task.chat_context = new ChatContext();
    task.chat_context.appendMessage(new UserMessage(text));
    manager.tasks.push(task);
    return task;
}

function taskFilePath(taskId: string): string {
    return path.join(getTaskDirectory(), `${taskId}.json`);
}

/** 把任务改写成懒加载壳，等价于 unload() 后的状态（同时保留原文件内容）。 */
function toLazyShell(manager: TaskManagerState, task: TaskState): TaskState {
    const index = serializeTaskForIndex(task);
    const lazy = deserializeTaskFromIndex(
        index as unknown as Record<string, unknown>,
        taskFilePath(task.task_id),
        manager
    );
    // 壳必须挂进 manager.tasks，unload() 里的 saveSync() 才能看到它并清掉脏标记
    manager.tasks = manager.tasks.map((candidate) => (candidate === task ? lazy : candidate));
    return lazy;
}

function lastMessageText(task: TaskState): string {
    const message = task.chat_context.messages[task.chat_context.messages.length - 1];
    return (message as UserMessage).getPlainText();
}

describe('TaskState.preloadFullData', () => {
    test('preloadFullData 后 ensureLoaded 恢复的数据与同步路径一致', async () => {
        const manager = new TaskManagerState();
        const source = createSavedTask(manager, 'preload-roundtrip', 'hello preload');
        manager.saveSync();

        const lazy = toLazyShell(manager, source);
        expect(lazy._fullyLoaded).toBe(false);

        await lazy.preloadFullData();
        expect(lazy._fullyLoaded).toBe(false);

        lazy.ensureLoaded();
        expect(lazy._fullyLoaded).toBe(true);
        expect(lazy.chat_context.messages).toHaveLength(1);
        expect(lastMessageText(lazy)).toBe('hello preload');
    });

    test('并发 preloadFullData 共用同一次读取，结果只被应用一次', async () => {
        const manager = new TaskManagerState();
        const source = createSavedTask(manager, 'preload-concurrent', 'hello concurrent');
        manager.saveSync();

        const lazy = toLazyShell(manager, source);
        const readFile = fs.promises.readFile.bind(fs.promises);
        const spy = jest
            .spyOn(fs.promises, 'readFile')
            .mockImplementation(
                (async (...args: Parameters<typeof readFile>) => await readFile(...args)) as typeof fs.promises.readFile
            );

        await Promise.all([lazy.preloadFullData(), lazy.preloadFullData(), lazy.preloadFullData()]);

        expect(spy).toHaveBeenCalledTimes(1);
        lazy.ensureLoaded();
        expect(lazy.chat_context.messages).toHaveLength(1);
        expect(lastMessageText(lazy)).toBe('hello concurrent');
    });

    test('预读在途期间任务被重新卸载时，旧解析结果不会覆盖新壳', async () => {
        const manager = new TaskManagerState();
        const source = createSavedTask(manager, 'preload-stale', 'version-1');
        manager.saveSync();

        const lazy = toLazyShell(manager, source);

        const readFile = fs.promises.readFile.bind(fs.promises);
        let releaseGate: () => void = () => {};
        const gate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });
        jest.spyOn(fs.promises, 'readFile').mockImplementation((async (...args: Parameters<typeof readFile>) => {
            // 先读完并关闭句柄，再延迟交付结果：Windows 上句柄未关会让随后的 rename 报 EPERM
            const data = await readFile(...args);
            await gate;
            return data;
        }) as typeof fs.promises.readFile);

        const preload = lazy.preloadFullData();
        await new Promise((resolve) => setTimeout(resolve, 10));

        // 预读尚未交付时：任务被加载、修改、重新卸载（懒加载代次自增）
        lazy.ensureLoaded();
        lazy.chat_context.appendMessage(new UserMessage('version-2'));
        lazy.task_status = 'stopped';
        lazy._dirty = true;
        expect(lazy.unload()).toBe(true);
        expect(lazy._fullyLoaded).toBe(false);

        releaseGate();
        await preload;

        lazy.ensureLoaded();
        const texts = lazy.chat_context.messages.map((message) => (message as UserMessage).getPlainText());
        // 若旧预读结果（仅 version-1）被错误应用，这里会只剩 version-1
        expect(texts).toEqual(['version-1', 'version-2']);
    });

    test('未调用 preloadFullData 时 ensureLoaded 仍走同步加载路径', () => {
        const manager = new TaskManagerState();
        const source = createSavedTask(manager, 'preload-sync-fallback', 'hello sync');
        manager.saveSync();

        const lazy = toLazyShell(manager, source);
        lazy.ensureLoaded();

        expect(lazy._fullyLoaded).toBe(true);
        expect(lazy.chat_context.messages).toHaveLength(1);
        expect(lastMessageText(lazy)).toBe('hello sync');
    });
});
