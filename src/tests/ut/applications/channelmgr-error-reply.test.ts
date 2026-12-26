import {
    AssistantMessage,
    ChatContext,
    TextMessagePart,
    ToolCall,
    ToolCallMessagePart,
    UserMessage
} from '../../../main/aikernel/messages.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { buildErrorReply } from '../../../main/applications/channelmgr/router.js';
import { t } from '../../../main/applications/channelmgr/locale/index.js';
import { extractChannelReply } from '../../../main/applications/channelmgr/app.js';

describe('automation result delivery', () => {
    const summary = '{"summary":"brief"}';
    const data = '{"summary":"库存7件","changed":false}';
    test.each([
        [[data], data],
        [['report\n{"opendesk_run_summary":"old"}'], 'report\n{"opendesk_run_summary":"old"}'],
        [['report\n' + data], 'report\n' + data],
        [['answer\n' + summary], 'answer'],
        [['answer', summary], 'answer'],
        [['  first', 'last  ', summary], '  first\nlast  '],
        [['  first', 'last  '], '  first\nlast  '],
        [[summary], 'brief'],
        [['{"summary":"actual data","other":true}'], '{"summary":"actual data","other":true}']
    ] as const)('sends the body of an automation result %j', async (parts, expected) => {
        const task = new TaskState(new TaskManagerState());
        task.origin = { type: 'automation' };
        await task.appendInternalUserMessage('context', { origin: { source: 'scheduler', reason: 'automation_run' } });
        await task.appendInternalUserMessage('locale reminder');
        task.chat_context.appendMessage(new UserMessage('report'));
        const steer = new UserMessage('补充要求');
        steer.metadata = { origin: { source: 'user', reason: 'steer' } };
        task.chat_context.appendMessage(steer);
        await task.appendInternalUserMessage('continue');
        await task.attachFiles(['report.csv']);
        const answer = new AssistantMessage();
        answer.appendText('Reading /private/report.csv');
        const tools = new ToolCallMessagePart();
        tools.push(new ToolCall(0, 'file', 'read', '{}'));
        answer.appendToolCallPart(tools);
        answer.beginCompletionRound(false);
        for (const part of parts) answer.content.push(new TextMessagePart(part));
        task.chat_context.appendMessage(answer);
        expect(extractChannelReply(task)?.text).toBe(expected);

        task.chat_context.appendMessage(new UserMessage('Return JSON'));
        const followUp = new AssistantMessage();
        followUp.appendText(summary);
        task.chat_context.appendMessage(followUp);
        expect(extractChannelReply(task)?.text).toBe(summary);
    });
});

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

describe('channel error classification', () => {
    test.each(['503 model service unavailable', '500 model backend failed', 'Resource not found'])(
        'does not classify a generic failure as model configuration: %s',
        (detail) => {
            expect(buildErrorReply(detail)).toBe(t('channel.errorReply.generic', { detail }));
        }
    );

    test.each(['404 model_not_found', 'The model `example` does not exist', 'Invalid model: example'])(
        'preserves explicit model configuration feedback: %s',
        (detail) => {
            expect(buildErrorReply(detail)).toBe(t('channel.errorReply.modelConfig', { detail }));
        }
    );
});
