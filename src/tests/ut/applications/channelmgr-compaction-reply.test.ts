import fs from 'fs';
import os from 'os';
import path from 'path';
import { jest } from '@jest/globals';
import { AssistantMessage, UserMessage, ToolCall, ToolCallMessagePart } from '../../../main/aikernel/messages.js';
import { ApplicationRegistry } from '../../../main/applications/registry.js';
import { GlobalHooks } from '../../../main/aikernel/hooks.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { ChannelMgrApplication } from '../../../main/applications/channelmgr/app.js';
import type { Participant } from '../../../main/aikernel/types/index.js';
import { ChannelMessageRouter, type ChannelReply } from '../../../main/applications/channelmgr/router.js';
import type { ChannelPlugin, InboundChannelMessage } from '../../../main/applications/channelmgr/types.js';
import { SEND_FILE_TOOL_NAME } from '../../../main/applications/channelmgr/tools.js';
import { setCustomOpendeskDirectory } from '../../../main/utils/setting.js';

let tempDir: string;
beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'channel-compaction-reply-'));
    setCustomOpendeskDirectory(tempDir);
});
afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
});

async function createHarness() {
    const manager = new TaskManagerState();
    manager.save = jest.fn();
    manager.publishTaskListUpdate = jest.fn();
    const task = new TaskState(manager);
    task.task_name = 'fixture';
    task.origin = { type: 'channel', channel: 'test', accountId: 'account', recipientId: 'user' };
    jest.spyOn(task, 'buildToolsets').mockResolvedValue([]);
    jest.spyOn(task, 'rebuildSystemPrompt').mockResolvedValue(undefined);
    jest.spyOn(task, 'persistLater').mockImplementation(() => {});
    const router = new ChannelMessageRouter(manager, '/workspace');
    jest.spyOn(router as any, 'resolveSessionTask').mockResolvedValue(task);
    const app = new ChannelMgrApplication();
    (app as any).router = router;
    const send = jest
        .fn<(participant: Participant, reply: ChannelReply) => Promise<void>>()
        .mockResolvedValue(undefined);
    (app as any).sendChannelReply = send;
    jest.spyOn(app, 'sendTextToParticipant').mockResolvedValue(undefined);
    jest.spyOn(app as any, 'loadNativeChannels').mockImplementation(() => {});
    jest.spyOn(app as any, 'subscribePluginChangedBridge').mockImplementation(() => {});
    const lookup = ApplicationRegistry.getApplication.bind(ApplicationRegistry);
    jest.spyOn(ApplicationRegistry, 'getApplication').mockImplementation((id) =>
        id === 'channelmgr' ? app : lookup(id)
    );
    let startHook = async () => {};
    jest.spyOn(GlobalHooks, 'beforeTurnStart').mockImplementation((callback) => {
        startHook = async () => {
            await callback({ task });
        };
    });
    let finishHook!: () => Promise<void>;
    jest.spyOn(GlobalHooks, 'afterFinishTurn').mockImplementation((callback) => {
        finishHook = async () => {
            await callback({ task });
        };
    });
    await app.ensureLoaded();
    expect(finishHook).toBeDefined();
    const message: InboundChannelMessage = {
        channelId: 'test',
        accountId: 'account',
        senderId: 'user',
        text: 'question',
        chatType: 'direct'
    };
    const receive = () => (app as any).handleInboundMessage({ id: 'test' } as ChannelPlugin, 'account', message);
    return { task, send, receive, finishHook, startHook, router, app };
}

// Exercise the real stopped feedback and waiter, followed by the actual inbound delivery branch.
test.each([false, true])('compaction pause delivers error and preserves partial output = %s', async (partial) => {
    const { task, send, receive } = await createHarness();
    jest.spyOn(task, 'processTaskTurn').mockImplementation(async () => {
        // Yield so submitAndWaitForReply has installed its real waiter.
        await Promise.resolve();
        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        if (partial) {
            assistant.appendText('partial answer');
            const files = new ToolCallMessagePart();
            const sent = new ToolCall(0, 'file', SEND_FILE_TOOL_NAME, '{}');
            sent.status = 'success';
            sent.args_object = { filePath: '/tmp/report.pdf' };
            files.push(sent);
            assistant.appendToolCallPart(files);
        }
        await task.pauseForContextCompaction(new Error('context_length_exceeded'));
    });
    await receive();
    expect(task.task_status).toBe('stopped');
    expect(send).toHaveBeenCalledTimes(1);
    const reply = send.mock.calls[0][1];
    expect(reply.error).toBe(true);
    expect(reply.mediaUrls).toEqual(partial ? ['/tmp/report.pdf'] : []);
    expect(reply.text.includes('partial answer')).toBe(partial);
    const assistant = task.chat_context.lastMessage() as AssistantMessage;
    const error = assistant.content.at(-1)!;
    expect(error.type).toBe('error');
    if (error.type === 'error') expect(reply.text).toContain(error.message);
});

test.each(['before', 'after'])('stopped error is delivered once when finish hook runs %s waiter', async (order) => {
    const { task, send, receive, finishHook } = await createHarness();
    jest.spyOn(task, 'processTaskTurn').mockImplementation(async () => {
        await Promise.resolve();
        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        assistant.appendError('Model error', '403 Forbidden');
        task.task_status = 'stopped';
        if (order === 'before') await finishHook();
        await task.sendSubscriptionFeedback();
    });
    await receive();
    if (order === 'after') await finishHook();
    expect(send).toHaveBeenCalledTimes(1);
});

test.each(['failed', 'success', 'stopped'])('does not add direct delivery for %s turn', async (outcome) => {
    const { task, send, receive, finishHook } = await createHarness();
    jest.spyOn(task, 'processTaskTurn').mockImplementation(async () => {
        await Promise.resolve();
        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        if (outcome === 'failed') assistant.appendError('Model error', '403 Forbidden');
        else assistant.appendText('answer');
        task.task_status = outcome === 'failed' ? 'failed' : 'stopped';
        // Normal finish hooks own failed and successful replies; user stop has no error.
        if (outcome !== 'stopped') await finishHook();
        await task.sendSubscriptionFeedback();
    });
    await receive();
    expect(send).toHaveBeenCalledTimes(outcome === 'stopped' ? 0 : 1);
});

test('same error in a new turn is not suppressed by previous delivery', async () => {
    const { task, send, receive } = await createHarness();
    jest.spyOn(task, 'processTaskTurn').mockImplementation(async () => {
        await Promise.resolve();
        await task.pauseForContextCompaction(new Error('context_length_exceeded'));
    });
    await receive();
    await receive();
    expect(send).toHaveBeenCalledTimes(2);
});

test('automation delivers before binding and keeps subsequent desktop turns private', async () => {
    const { task, send, finishHook, startHook, router, app } = await createHarness();
    const recipient = task.origin as Participant;
    task.origin = { type: 'automation', delivery: recipient };
    task.chat_context.appendMessage(new UserMessage('scheduled prompt'));
    app.markSkipUserEcho(task);
    await startHook();
    const answer = new AssistantMessage();
    answer.appendText('report');
    task.chat_context.appendMessage(answer);
    await finishHook();
    expect(send).toHaveBeenCalledWith(recipient, expect.objectContaining({ text: 'report' }));
    expect(app.sendTextToParticipant).not.toHaveBeenCalled();

    const manager = task.task_manager_state;
    manager.tasks.push(task);
    manager.initHarness = async () => {};
    const target = { channel: 'test', accountId: 'account', recipientId: 'next' };
    await router['adoptChannelOrigin'](task, target);
    expect(task.origin).toEqual({ type: 'automation', delivery: { type: 'channel', ...target } });
    router.restoreSessionBindings();
    expect(router.getActiveSessionTaskId('test', 'account', 'next')).toBe(task.task_id);
    task.chat_context.appendMessage(new UserMessage('follow-up'));
    await startHook();
    await finishHook();
    expect(app.sendTextToParticipant).not.toHaveBeenCalled();
});

test('switch preserves an outstanding channel reply and silences subsequent desktop turns on the old task', async () => {
    const { task, send, receive, finishHook, startHook, router, app } = await createHarness();
    const bind = (id: string) => router.bindSessionTask('test', 'account', 'user', id);
    const origin = task.origin;
    bind(task.task_id);
    jest.spyOn(task, 'processTaskTurn').mockImplementation(async () => {
        await startHook();
        bind('third-task');
        (task.chat_context.lastMessage() as AssistantMessage).appendText('channel answer');
        await finishHook();
        task.task_status = 'stopped';
        await task.sendSubscriptionFeedback();
    });
    await receive();
    expect(send).toHaveBeenCalledWith(origin, expect.objectContaining({ text: 'channel answer' }));
    expect(app.sendTextToParticipant).not.toHaveBeenCalled();

    async function desktopTurn() {
        task.chat_context.appendMessage(new UserMessage('desktop question'));
        const answer = new AssistantMessage();
        task.chat_context.appendMessage(answer);
        await startHook();
        answer.appendText('desktop answer');
        await finishHook();
    }
    await desktopTurn();
    expect(send).toHaveBeenCalledTimes(1);
    expect(app.sendTextToParticipant).not.toHaveBeenCalled();
    bind(task.task_id);
    await desktopTurn();
    expect(send).toHaveBeenCalledTimes(2);
    expect(app.sendTextToParticipant).toHaveBeenCalledWith(origin, '[用户] desktop question');
});

test('switch during a pending desktop echo keeps the original reply and attachments', async () => {
    const { task, send, finishHook, startHook, router, app } = await createHarness();
    const bind = (id: string) => router.bindSessionTask('test', 'account', 'user', id);
    async function desktopTurn(name: string) {
        task.chat_context.appendMessage(new UserMessage(name));
        const answer = new AssistantMessage();
        task.chat_context.appendMessage(answer);
        await startHook();
        answer.appendText(name + ' answer');
        const files = new ToolCallMessagePart();
        const sent = new ToolCall(0, 'file', SEND_FILE_TOOL_NAME, '{}');
        sent.status = 'success';
        sent.args_object = { filePath: '/tmp/' + name + '.pdf' };
        files.push(sent);
        answer.appendToolCallPart(files);
        await finishHook();
    }

    bind(task.task_id);
    jest.mocked(app.sendTextToParticipant).mockImplementationOnce(async () => {
        bind('other-task');
        await desktopTurn('second');
    });
    await desktopTurn('first');

    expect(app.sendTextToParticipant).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(task.origin, { text: 'first answer', mediaUrls: ['/tmp/first.pdf'] });
});
