import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { AssistantMessage, ToolCall, ToolCallMessagePart } from '../../../main/aikernel/messages.js';
import { waitSubTaskResult } from '../../../main/aikernel/planning/tools.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';

function makeTasks(): { parent: TaskState; child: TaskState } {
    const manager = new TaskManagerState();
    manager.save = jest.fn() as any;
    manager.publishTaskListUpdate = jest.fn() as any;
    manager.moveTaskToEnd = jest.fn() as any;
    const parent = new TaskState(manager);
    parent.task_status = 'running';
    const child = new TaskState(manager);
    child.parent_id = parent.task_id;
    manager.tasks.push(parent, child);
    return { parent, child };
}

function appendAttemptCompletion(task: TaskState, message: string): ToolCall {
    const toolCall = new ToolCall(
        0,
        `call_${Math.random()}`,
        'planning-attemptCompletion',
        JSON.stringify({ type: 'success', message })
    );
    toolCall.args_object = { type: 'success', message };
    toolCall.status = 'success';
    const part = new ToolCallMessagePart();
    part.toolcalls = [toolCall];
    const assistantMessage = new AssistantMessage();
    assistantMessage.content = [part];
    task.chat_context.messages.push(assistantMessage);
    return toolCall;
}

describe('waitSubTask 结果新鲜度', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('子任务重启后运行中时不返回上一轮历史结果，先等本轮结束', async () => {
        const { parent, child } = makeTasks();
        appendAttemptCompletion(child, 'turn-1 result');
        child.task_status = 'running';

        let release!: () => void;
        jest.spyOn(child, 'waitUntilFinished').mockImplementation(
            () =>
                new Promise<void>((resolve) => {
                    release = resolve;
                })
        );

        const pending = waitSubTaskResult({ subtaskId: child.task_id, parentTask: parent });
        let settled = false;
        void pending.then(() => {
            settled = true;
        });
        await Promise.resolve();
        expect(settled).toBe(false);

        release();
        const result = await pending;

        // 本轮没有产生新的 attemptCompletion：不能把上一轮结果当成本轮结果
        expect(result.success).toBe(false);
        expect(result.result).not.toContain('turn-1 result');
    });

    test('重启后的新一轮产生结果时返回新结果', async () => {
        const { parent, child } = makeTasks();
        appendAttemptCompletion(child, 'turn-1 result');
        child.task_status = 'running';

        jest.spyOn(child, 'waitUntilFinished').mockImplementation(async () => {
            appendAttemptCompletion(child, 'turn-2 result');
            child.task_status = 'stopped';
        });

        const result = await waitSubTaskResult({ subtaskId: child.task_id, parentTask: parent });

        expect(result.success).toBe(true);
        expect(result.result).toBe('turn-2 result');
    });

    test('已结束的子任务仍返回其历史结果（不引入回归）', async () => {
        const { parent, child } = makeTasks();
        appendAttemptCompletion(child, 'finished result');
        child.task_status = 'stopped';

        const result = await waitSubTaskResult({ subtaskId: child.task_id, parentTask: parent });

        expect(result.success).toBe(true);
        expect(result.result).toBe('finished result');
    });
});
