import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { AssistantMessage, ChatContext, ToolCall, ToolCallMessagePart } from '../../../main/aikernel/messages.js';
import {
    AttemptCompletionSubTaskTool,
    CreateSubTaskTool,
    attachToSubTask,
    waitSubTaskResult
} from '../../../main/aikernel/planning/tools.js';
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

function appendAttemptCompletion(
    task: TaskState,
    message: string,
    existingMessage?: AssistantMessage,
    id: string = crypto.randomUUID()
): ToolCall {
    const toolCall = new ToolCall(0, id, 'planning-attemptCompletion', JSON.stringify({ type: 'success', message }));
    toolCall.args_object = { type: 'success', message };
    toolCall.status = 'success';
    const part = new ToolCallMessagePart();
    part.toolcalls = [toolCall];
    const assistantMessage = existingMessage ?? new AssistantMessage();
    assistantMessage.content.push(part);
    if (!existingMessage) {
        assistantMessage.metadata = { execution: { generation: task.getTurnGeneration() } };
        task.chat_context.appendMessage(assistantMessage);
    }
    return toolCall;
}

describe('waitSubTask 结果新鲜度', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('子任务重启后运行中时不返回上一轮历史结果，先等本轮结束', async () => {
        const { parent, child } = makeTasks();
        appendAttemptCompletion(child, 'turn-1 result');
        jest.spyOn(child, 'getTurnGeneration').mockReturnValue(1);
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
        jest.spyOn(child, 'getTurnGeneration').mockReturnValue(1);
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

    test('本轮在已有助手消息中提交结果时仍能回收', async () => {
        const { parent, child } = makeTasks();
        appendAttemptCompletion(child, 'turn-1 result');
        jest.spyOn(child, 'getTurnGeneration').mockReturnValue(1);
        const currentMessage = new AssistantMessage();
        currentMessage.metadata = { execution: { generation: 1 } };
        child.chat_context.appendMessage(currentMessage);
        child.task_status = 'running';

        const pending = waitSubTaskResult({ subtaskId: child.task_id, parentTask: parent });
        appendAttemptCompletion(child, 'turn-2 result', currentMessage);
        child.stop('system');

        await expect(pending).resolves.toEqual({
            subtask_id: child.task_id,
            success: true,
            result: 'turn-2 result',
            status: 'success'
        });
    });

    test('等待开始时尚在执行的完成调用可在停止前提交结果', async () => {
        const { parent, child } = makeTasks();
        appendAttemptCompletion(child, 'turn-1 result');
        jest.spyOn(child, 'getTurnGeneration').mockReturnValue(1);
        const completion = appendAttemptCompletion(child, 'turn-2 result');
        completion.status = 'pending';
        child.task_status = 'running';
        jest.spyOn(child.chat_context, 'getTool').mockReturnValue(new AttemptCompletionSubTaskTool());

        let releaseHook!: () => void;
        let signalHookEntered!: () => void;
        const hookEntered = new Promise<void>((resolve) => {
            signalHookEntered = resolve;
        });
        child.hooks.beforeToolCall(async () => {
            signalHookEntered();
            await new Promise<void>((resolve) => {
                releaseHook = resolve;
            });
            return { operation: 'allow' };
        });
        const processing = child.processToolCall(completion, true);
        await hookEntered;
        expect(completion.status).toBe('running');

        const pending = waitSubTaskResult({ subtaskId: child.task_id, parentTask: parent });
        releaseHook();
        await expect(pending).resolves.toMatchObject({ success: true, result: 'turn-2 result' });
        await processing;
        expect(completion.status).toBe('success');
    });
});

describe('子任务结果只属于提交它的 turn', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    test.each([false, true])('attach 后本轮无结果时不回收上轮结果（isAsync=%s）', async (isAsync) => {
        const { parent, child } = makeTasks();
        appendAttemptCompletion(child, 'previous result');
        child.task_status = 'stopped';
        const options = { subtaskId: child.task_id, parentTask: parent };
        const generation = jest.spyOn(child, 'getTurnGeneration').mockReturnValue(1);
        let signalStarted!: () => void;
        const started = new Promise<void>((resolve) => {
            signalStarted = resolve;
        });
        jest.spyOn(child, 'submitUserMessage').mockImplementation(async () => {
            generation.mockReturnValue(2);
            child.task_status = 'running';
            signalStarted();
            return { status: 'ok' };
        });

        const attached = attachToSubTask({ ...options, message: 'continue', isAsync });
        await started;
        const waiting = isAsync ? attached.then(() => waitSubTaskResult(options)) : attached;
        child.stop('system');

        await expect(waiting).resolves.toMatchObject({ success: false });
        await expect(waitSubTaskResult(options)).resolves.toMatchObject({ success: false });
    });

    test('用户停止尚未进入执行器的完成调用时返回失败', async () => {
        const { parent, child } = makeTasks();
        child.task_status = 'running';
        const tool = new AttemptCompletionSubTaskTool();
        const execute = jest.spyOn(tool, 'execute');
        jest.spyOn(child.chat_context, 'getTool').mockReturnValue(tool);
        let releaseHook!: () => void;
        let signalHookEntered!: () => void;
        const hookEntered = new Promise<void>((resolve) => {
            signalHookEntered = resolve;
        });
        child.hooks.beforeToolCall(async () => {
            signalHookEntered();
            await new Promise<void>((resolve) => {
                releaseHook = resolve;
            });
            return { operation: 'deny', message: 'test denied execution after stop' };
        });
        const call = appendAttemptCompletion(child, 'unexecuted result');
        call.status = 'pending';
        const processing = child.processToolCall(call, true);
        await hookEntered;
        expect(call.status).toBe('running');

        const waiting = waitSubTaskResult({ subtaskId: child.task_id, parentTask: parent });
        child.stop('user');
        const result = await waiting;
        releaseHook();
        await processing;

        expect(execute).not.toHaveBeenCalled();
        expect(result).toMatchObject({ success: false, status: 'fail' });
    });

    test('异步创建返回 ID 后，等待可跨过首轮准备阶段', async () => {
        const { parent, child } = makeTasks();
        const manager = parent.task_manager_state;
        jest.spyOn(manager, 'createSubTask').mockReturnValue(child);
        jest.spyOn(child, 'rebuildSystemPrompt').mockResolvedValue(undefined);
        const generation = jest.spyOn(child, 'getTurnGeneration').mockReturnValue(0);
        let releaseSubmission!: () => void;
        jest.spyOn(child, 'submitUserMessage').mockImplementation(async () => {
            await new Promise<void>((resolve) => {
                releaseSubmission = resolve;
            });
            generation.mockReturnValue(1);
            child.task_status = 'running';
            appendAttemptCompletion(child, 'first turn result');
            child.stop('system');
            return { status: 'ok' };
        });

        const created = await new CreateSubTaskTool().execute(
            { title: 'child', objective: 'finish after preparation', criteria: 'return a result', isAsync: true },
            undefined,
            parent
        );
        expect(JSON.parse(created.result)).toMatchObject({ subtask_id: child.task_id });
        expect(child.task_status).toBe('waiting');
        const waiting = waitSubTaskResult({ subtaskId: child.task_id, parentTask: parent });
        releaseSubmission();

        await expect(waiting).resolves.toMatchObject({ success: true, result: 'first turn result' });
    });

    test('创建期间已登记的等待者在子任务脱离父任务后仍回收最终结果', async () => {
        const { parent, child } = makeTasks();
        jest.spyOn(parent.task_manager_state, 'createSubTask').mockReturnValue(child);
        jest.spyOn(child, 'rebuildSystemPrompt').mockResolvedValue(undefined);
        jest.spyOn(child, 'submitUserMessage').mockImplementation(async () => {
            child.task_status = 'running';
            return { status: 'ok' };
        });
        let signalDetached!: () => void;
        const detached = new Promise<void>((resolve) => {
            signalDetached = resolve;
        });
        const waitUntilFinished = child.waitUntilFinished.bind(child);
        const wait = jest.spyOn(child, 'waitUntilFinished').mockImplementation((...args) => {
            if (wait.mock.calls.length === 3) signalDetached();
            return waitUntilFinished(...args);
        });
        await new CreateSubTaskTool().execute(
            { title: 'child', objective: 'finish in background', criteria: 'return a result', isAsync: true },
            undefined,
            parent
        );

        const waiting = waitSubTaskResult({ subtaskId: child.task_id, parentTask: parent });
        child.resolveParentInterruptWaiters();
        await detached;
        appendAttemptCompletion(child, 'detached result');
        child.stop('system');

        await expect(waiting).resolves.toMatchObject({ success: true, result: 'detached result' });
    });

    test('恢复历史后，沿用代次并兼容已接受但旧版标记为 error 的结果', async () => {
        const { parent, child } = makeTasks();
        const history = new TaskState(new TaskManagerState());
        const generation = jest.spyOn(history, 'getTurnGeneration').mockReturnValue(3);
        const call = appendAttemptCompletion(history, 'persisted result');
        call.status = 'error';
        call.result = JSON.stringify({ accepted: true, type: 'success' });
        generation.mockRestore();

        child.chat_context = ChatContext.assign(history.chat_context.toJSON());
        child.task_status = 'stopped';
        expect(child.getNextTurnGeneration()).toBe(4);
        await expect(waitSubTaskResult({ subtaskId: child.task_id, parentTask: parent })).resolves.toMatchObject({
            success: true,
            result: 'persisted result'
        });
    });

    test('等待结束前若启动下一轮，仍返回原本所等待的结果', async () => {
        const { parent, child } = makeTasks();
        const generation = jest.spyOn(child, 'getTurnGeneration').mockReturnValue(1);
        child.task_status = 'running';
        const pending = waitSubTaskResult({ subtaskId: child.task_id, parentTask: parent });
        appendAttemptCompletion(child, 'waited turn result');
        child.stop('system');
        generation.mockReturnValue(2);
        child.task_status = 'running';
        appendAttemptCompletion(child, 'following turn result');

        await expect(pending).resolves.toMatchObject({ success: true, result: 'waited turn result' });
    });

    test('保留复用上一轮工具调用 ID 的本轮结果', async () => {
        const { parent, child } = makeTasks();
        appendAttemptCompletion(child, 'previous result', undefined, 'toolu_0');
        jest.spyOn(child, 'getTurnGeneration').mockReturnValue(1);
        child.task_status = 'running';
        const waiting = waitSubTaskResult({ subtaskId: child.task_id, parentTask: parent });
        appendAttemptCompletion(child, 'new result', undefined, 'toolu_0');
        child.stop('system');

        await expect(waiting).resolves.toMatchObject({ success: true, result: 'new result' });
    });
});
