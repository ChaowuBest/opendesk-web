import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from '@jest/globals';
import { AssistantMessage, ToolCall, ToolCallMessagePart, UserMessage } from '../../../main/aikernel/messages.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { deserializeTaskFromIndex } from '../../../main/aikernel/task/serializer.js';
import { createTaskInfoToolset } from '../../../main/aikernel/task/tools.js';
import { setCustomOpendeskDirectory } from '../../../main/utils/setting.js';
import { t } from '../../../locale/index.js';

let dir: string;
let manager: TaskManagerState;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-recent-'));
    setCustomOpendeskDirectory(dir);
    manager = new TaskManagerState();
});

afterEach(() => {
    setCustomOpendeskDirectory(undefined);
    fs.rmSync(dir, { recursive: true, force: true });
});

function createTask(id: string) {
    const task = new TaskState(manager, null);
    task.task_id = id;
    task.task_status = 'stopped';
    task.started_at = new Date(2026, 10, 24, 12);
    return task;
}

function addFromIndex(task: TaskState) {
    const file = path.join(dir, task.task_id + '.json');
    fs.writeFileSync(file, JSON.stringify(task.toJSON()));
    const lazy = deserializeTaskFromIndex({ ...task.toSimplifiedJSON() }, file, manager);
    manager.tasks.push(lazy);
    return lazy;
}

async function list() {
    const tool = createTaskInfoToolset(manager).getTool('listRecentTasks')!;
    const result = await tool.execute({ startDate: '2026-11-24', endDate: '2026-11-24' });
    expect(result.status).toBe('success');
    return result.result;
}

test('summarizes saved histories without loading them into the manager and keeps live messages', async () => {
    const task = createTask('saved');
    for (let i = 0; i < 11; i++) {
        // 把超长正文放在首条（会进摘要），尾部标记必须被截掉
        task.chat_context.appendMessage(
            new UserMessage(i === 0 ? 'long-body-' + 'x'.repeat(100000) + 'TAIL-MARKER' : 'message-' + i)
        );
    }
    const lazy = addFromIndex(task);
    const file = lazy._lazyFilePath;
    const live = createTask('live');
    live.chat_context.appendMessage(new UserMessage('unsaved'));
    manager.tasks.push(live);
    const result = await list();
    expect(result).toContain('message-1');
    expect(result).toContain('message-10');
    expect(result).toContain('long-body-');
    expect(result).not.toContain('TAIL-MARKER');
    expect(result).toContain('unsaved');
    expect(lazy._fullyLoaded).toBe(false);
    expect(lazy._lazyFilePath).toBe(file);
    expect(live._fullyLoaded).toBe(true);
});

test('skips mismatched history without corrupting the index or hiding other tasks', async () => {
    const lazy = addFromIndex(createTask('bad'));
    fs.writeFileSync(lazy._lazyFilePath!, JSON.stringify(createTask('wrong').toJSON()));
    addFromIndex(createTask('good'));
    const result = await list();
    expect(result).toContain('bad');
    expect(result).toContain('good');
    expect(lazy._corrupted).toBe(false);
    expect(lazy._fullyLoaded).toBe(false);
});

test('bounds nested tool arguments and the combined list', async () => {
    const part = new ToolCallMessagePart();
    const call = new ToolCall(0, 'id', 'sampleTool', '{}');
    call.args_object = { nested: { payload: 'x'.repeat(50000) + 'ARG-TAIL-MARKER' } };
    part.toolcalls.push(call);
    const task = createTask('large');
    task.chat_context.appendMessage(new AssistantMessage([part]));
    addFromIndex(task);
    const single = await list();
    expect(single).toContain('sampleTool');
    expect(single).not.toContain('ARG-TAIL-MARKER');
    expect(single.length).toBeLessThan(1500);
    for (let i = 0; i < 100; i++) {
        const live = createTask('task-' + i);
        live.chat_context.appendMessage(new UserMessage('y'.repeat(200)));
        manager.tasks.push(live);
    }
    const result = await list();
    expect(result.length).toBeLessThanOrEqual(32000);
    expect(result).toContain('task-0');
    expect(result).not.toContain('task-99');
    expect(result).toContain(t('tools.listRecentTasks.truncated'));
});

test('truncated summaries never split a surrogate pair', async () => {
    const task = createTask('emoji');
    // 第 200 个 UTF-16 码元正好落在 emoji 的高代理上：普通 slice 会把它切成半个
    task.chat_context.appendMessage(new UserMessage('a'.repeat(199) + '\u{1F600}' + 'tail'));
    // 完全落在截断区间内的 emoji 必须原样保留
    task.chat_context.appendMessage(new UserMessage('b'.repeat(100) + '\u{1F600}' + 'c'.repeat(50)));
    addFromIndex(task);

    const result = await list();

    for (let i = 0; i < result.length; i++) {
        const code = result.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
            const next = result.charCodeAt(i + 1);
            expect(next >= 0xdc00 && next <= 0xdfff).toBe(true);
        }
    }
    expect(result).toContain('b'.repeat(100) + '\u{1F600}');
    expect(result).not.toContain('\uFFFD');
});
