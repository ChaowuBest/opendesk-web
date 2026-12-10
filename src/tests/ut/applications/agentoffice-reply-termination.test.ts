import { describe, expect, jest, test } from '@jest/globals';
import { createFlowReplyHandler } from '../../../main/applications/agentoffice/app.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { shouldSkipTerminationRecovery } from '../../../main/aikernel/planning/harness.js';

function makeTask(): TaskState {
    const manager = new TaskManagerState();
    manager.save = jest.fn() as never;
    manager.publishTaskListUpdate = jest.fn() as never;
    manager.moveTaskToEnd = jest.fn() as never;
    return new TaskState(manager);
}

describe('工具型可见回复跳过终止恢复', () => {
    test('TaskState 记录可见回复后 beforeFinishTurn 不再强制续跑', () => {
        const task = makeTask();
        expect(shouldSkipTerminationRecovery(task)).toBe(false);

        task.markUserVisibleReply();

        expect(task.userVisibleReplySent).toBe(true);
        expect(shouldSkipTerminationRecovery(task)).toBe(true);
    });

    test('Flow sendReply 成功后标记本轮已向用户发送可见回复', async () => {
        const task = makeTask();
        const markUserVisibleReply = jest.spyOn(task, 'markUserVisibleReply');
        const markReplied = jest.fn();
        const handler = createFlowReplyHandler({
            flowId: 'flow-1',
            staffId: 'staff-1',
            task,
            expectedGeneration: task.getTurnGeneration(),
            isInvalidated: () => false,
            recordReply: async () => 'message-1',
            markReplied
        });

        await handler('hello', [], task);

        expect(markReplied).toHaveBeenCalledWith(`${task.task_id}:${task.getTurnGeneration()}`, 'message-1');
        expect(markUserVisibleReply).toHaveBeenCalledTimes(1);
    });
});
