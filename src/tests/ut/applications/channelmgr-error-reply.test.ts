import { AssistantMessage, ChatContext, UserMessage } from '../../../main/aikernel/messages.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { extractChannelReply } from '../../../main/applications/channelmgr/app.js';

describe('channel terminal error replies', () => {
    test.each([false, true])('failure preserves partial output = %s', (hasText) => {
        const task = new TaskState(new TaskManagerState());
        task.chat_context = new ChatContext();
        task.chat_context.appendMessage(new UserMessage('test'));
        const assistant = new AssistantMessage();
        if (hasText) assistant.appendText('partial answer');
        assistant.appendError('Model error', '403 Forbidden');
        task.chat_context.appendMessage(assistant);
        task.task_status = 'failed';
        const reply = extractChannelReply(task);
        expect(reply?.text).toContain('403 Forbidden');
        expect(reply?.text.includes('partial answer')).toBe(hasText);
        expect(reply?.error).toBeUndefined();
    });

    test('truncates oversized error details in the composed reply', () => {
        const task = new TaskState(new TaskManagerState());
        task.chat_context = new ChatContext();
        task.chat_context.appendMessage(new UserMessage('test'));
        const assistant = new AssistantMessage();
        assistant.appendError('Model error', 'x'.repeat(2000));
        task.chat_context.appendMessage(assistant);
        task.task_status = 'failed';
        const reply = extractChannelReply(task);
        expect(reply?.text).toContain('…');
        expect(reply?.text.includes('x'.repeat(501))).toBe(false);
    });
});
