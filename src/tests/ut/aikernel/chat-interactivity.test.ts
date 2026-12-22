import { buildActiveContextView } from '../../../main/aikernel/compaction/context-view.js';
import type { ActiveContextView } from '../../../main/aikernel/compaction/types.js';
import {
    countToolCallsSinceLastText,
    registerInteractivityHarness
} from '../../../main/aikernel/harnesses/chat/interactivity.js';
import {
    AssistantMessage,
    ChatContext,
    CompactSeparatorMessage,
    ReasoningMessagePart,
    TextMessagePart,
    ToolCall,
    ToolCallMessagePart,
    UserMessage
} from '../../../main/aikernel/messages.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { Setting } from '../../../main/utils/setting.js';

const CHECKPOINT_CARD_ID = 'chat-interactivity-progress-checkpoint';

function toolCallPart(count: number, startIndex: number): ToolCallMessagePart {
    const part = new ToolCallMessagePart();
    for (let i = 0; i < count; i++) {
        part.push(new ToolCall(startIndex + i, `tool-call-${startIndex + i}`, 'mock-tool', '{}'));
    }
    return part;
}

function assistantToolCalls(count: number, startIndex = 0): AssistantMessage {
    return new AssistantMessage([toolCallPart(count, startIndex)]);
}

function assistantText(text: string): AssistantMessage {
    return new AssistantMessage([new TextMessagePart(text)]);
}

function assistantReasoning(text: string): AssistantMessage {
    return new AssistantMessage([new ReasoningMessagePart(text, 'reasoning_content')]);
}

function chatWith(...messages: Array<AssistantMessage | UserMessage>): ChatContext {
    const chat = new ChatContext();
    for (const message of messages) chat.appendMessage(message);
    return chat;
}

describe('countToolCallsSinceLastText', () => {
    test('counts zero for an empty context', () => {
        expect(countToolCallsSinceLastText(chatWith().messages)).toBe(0);
    });

    test('counts tool calls with no text part at all', () => {
        const chat = chatWith(assistantToolCalls(4), assistantToolCalls(3));
        expect(countToolCallsSinceLastText(chat.messages)).toBe(7);
    });

    test('resets at the latest non-empty text part', () => {
        const chat = chatWith(assistantToolCalls(5), assistantText('已完成前半部分'), assistantToolCalls(11));
        expect(countToolCallsSinceLastText(chat.messages)).toBe(11);
    });

    test('returns zero when the latest assistant part is text', () => {
        const chat = chatWith(assistantToolCalls(6), assistantText('当前状态同步'));
        expect(countToolCallsSinceLastText(chat.messages)).toBe(0);
    });

    test('ignores blank text parts and reasoning parts as report markers', () => {
        const chat = chatWith(
            assistantToolCalls(3),
            assistantText('   '),
            assistantReasoning('still thinking'),
            assistantToolCalls(2)
        );
        expect(countToolCallsSinceLastText(chat.messages)).toBe(5);
    });

    test('counts every tool call inside a single tool_call part', () => {
        const chat = chatWith(assistantToolCalls(3, 100));
        expect(countToolCallsSinceLastText(chat.messages)).toBe(3);
    });

    test('does not reset on internal user messages', () => {
        const chat = chatWith();
        const internalUserMessage = new UserMessage('继续');
        internalUserMessage.internal = true;
        chat.appendMessage(internalUserMessage);
        chat.appendMessage(assistantToolCalls(12));
        expect(countToolCallsSinceLastText(chat.messages)).toBe(12);
    });

    test('restarts counting at the user turn boundary', () => {
        const chat = chatWith(assistantToolCalls(9), assistantText('上一轮收尾'));
        chat.appendMessage(new UserMessage('再看一下另一个文件'));
        chat.appendMessage(assistantToolCalls(2, 20));
        expect(countToolCallsSinceLastText(chat.messages)).toBe(2);
    });
});

describe('registerInteractivityHarness', () => {
    beforeEach(() => {
        Setting.updateInstanceData({
            locale: 'zh-CN',
            task_config: {
                auto_retry: true,
                generate_taskname: true,
                termination_check: true,
                evidence_card: false
            }
        });
        registerInteractivityHarness();
    });

    afterEach(() => {
        Setting.clearCache();
    });

    async function buildTail(
        chat: ChatContext,
        options: { locale?: string; activeContext?: ActiveContextView; parentId?: string; internal?: boolean } = {}
    ): Promise<string | undefined> {
        const task = new TaskState(new TaskManagerState(), options.parentId ?? null);
        task.currentLocale = options.locale;
        if (options.internal === true) task.internal = true;
        return task.hooks.buildTailcards({
            task,
            activeContext: options.activeContext,
            chatContext: chat,
            model: 'mock-model',
            requestType: 'streamComplete'
        });
    }

    test('injects a checkpoint card once tool calls exceed the threshold', async () => {
        const tail = await buildTail(chatWith(assistantToolCalls(11)));

        expect(tail).toBeDefined();
        expect(tail).toContain(`## Section: ${CHECKPOINT_CARD_ID}`);
        expect(tail).toContain('11 次工具调用');
    });

    test('stays silent at or below the threshold', async () => {
        const tail = await buildTail(chatWith(assistantToolCalls(10)));

        expect(tail).toBeUndefined();
    });

    test('stays silent once the assistant reported to the user', async () => {
        const chat = chatWith(assistantToolCalls(20), assistantText('给你同步一下当前进展'));
        expect(await buildTail(chat)).toBeUndefined();
    });

    test('follows the task conversation locale', async () => {
        const tail = await buildTail(chatWith(assistantToolCalls(12)), { locale: 'en-US' });

        expect(tail).toContain('12 tool calls');
    });

    test('stays silent for subtasks and internal tasks', async () => {
        const chat = chatWith(assistantToolCalls(20));

        expect(await buildTail(chat, { parentId: 'parent-task' })).toBeUndefined();
        expect(await buildTail(chat, { internal: true })).toBeUndefined();
    });

    test('ignores tool calls that a compact boundary has already summarized away', async () => {
        const chat = chatWith(assistantToolCalls(20));
        chat.appendMessage(new CompactSeparatorMessage('summary of the earlier work'));
        chat.appendMessage(assistantToolCalls(3, 50));

        const activeContext = buildActiveContextView(chat);
        expect(countToolCallsSinceLastText(activeContext.messages)).toBe(3);
        expect(await buildTail(chat, { activeContext })).toBeUndefined();
    });

    test('does not inherit silent tool calls from the previous user turn', async () => {
        const chat = chatWith(assistantToolCalls(20), assistantText('上一轮收尾'));
        chat.appendMessage(new UserMessage('接着处理下一个问题'));
        chat.appendMessage(assistantToolCalls(3, 50));

        expect(await buildTail(chat)).toBeUndefined();
    });
});
