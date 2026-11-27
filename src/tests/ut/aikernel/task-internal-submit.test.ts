import fs from 'fs';
import os from 'os';
import path from 'path';
import { jest } from '@jest/globals';
import { registerDeadloopHarness } from '../../../main/aikernel/harnesses/chat/deadloop.js';
import { UserMessage } from '../../../main/aikernel/messages.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { AbstractPlatform, setPlatform } from '../../../platforms/base.js';
import { setCustomOpendeskDirectory, Setting } from '../../../main/utils/setting.js';

/**
 * GUI"从这里继续对话"用一条内部用户消息接续上一条回复：消息照常进入上下文并驱动新一轮 turn，
 * 但必须带上 internal 标记，否则渲染层会把它当成用户可见消息画成一个"继续对话"气泡，
 * 接续的观感就断了。
 */
class TestPlatform extends AbstractPlatform {
    getName(): string {
        return 'test';
    }

    getEffectiveWorkspace(): string {
        return process.cwd();
    }

    async initPlatformHarness(_task: TaskState): Promise<void> {}

    async fetch(_input: string | URL, _init?: RequestInit): Promise<Response> {
        return new Response('{}', { status: 200 });
    }
}

function configureSetting(): void {
    Setting.updateInstanceData({
        locale: 'zh-CN',
        default_model: 'mock-model',
        providers: [
            {
                name: 'mock-provider',
                provider_type: 'openai',
                base_url: 'https://mock.local/v1',
                api_key: 'test-key',
                no_proxy: true
            }
        ],
        models: [
            {
                alias: 'mock-model',
                provider_name: 'mock-provider',
                model_name: 'mock/model',
                context_length: 8192,
                max_output_tokens: 4096
            }
        ],
        task_config: {
            generate_taskname: false
        }
    });
}

describe('submitUserMessage 的内部提交', () => {
    let tempDir: string;

    beforeEach(() => {
        registerDeadloopHarness();
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-task-internal-submit-'));
        setCustomOpendeskDirectory(tempDir);
        Setting.clearCache();
        setPlatform(new TestPlatform());
    });

    afterEach(() => {
        jest.restoreAllMocks();
        Setting.clearCache();
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    function createTask(): TaskState {
        configureSetting();
        const manager = new TaskManagerState();
        manager.save = jest.fn();
        manager.publishTaskListUpdate = jest.fn();
        manager.moveTaskToEnd = jest.fn();
        const task = new TaskState(manager);
        manager.tasks.push(task);
        jest.spyOn(task, 'buildToolsets').mockResolvedValue([]);
        jest.spyOn(task, 'processTaskTurn').mockResolvedValue(undefined);
        return task;
    }

    function lastUserMessage(task: TaskState): UserMessage {
        const messages = task.chat_context.messages;
        for (let i = messages.length - 1; i >= 0; i--) {
            if (messages[i] instanceof UserMessage) return messages[i] as UserMessage;
        }
        throw new Error('no user message');
    }

    test('internal 提交的那条消息带 internal 标记，并照常驱动新一轮 turn', async () => {
        const task = createTask();

        const result = await task.submitUserMessage('继续对话', { internal: true });

        expect(result).toEqual({ status: 'ok' });
        const message = lastUserMessage(task);
        expect(message.internal).toBe(true);
        expect(message.getPlainText()).toContain('继续对话');
        expect(task.processTaskTurn).toHaveBeenCalledTimes(1);
    });

    test('渲染快照（getFullTask 的数据源）里保留 internal 标记', async () => {
        const task = createTask();

        await task.submitUserMessage('继续对话', { internal: true });

        // 渲染层只按 toRenderJSON 的字段判断是否可见，这里丢了 internal 就会画出用户气泡
        const snapshot = task.toRenderJSON() as { chat_context: { messages: Array<Record<string, unknown>> } };
        const userMessages = snapshot.chat_context.messages.filter((message) => message.role === 'user');
        const continueMessage = userMessages.find((message) => JSON.stringify(message.content).includes('继续对话'));
        expect(continueMessage).toBeDefined();
        expect(continueMessage?.internal).toBe(true);
    });

    test('普通提交不带 internal 标记（仍是用户可见消息）', async () => {
        const task = createTask();

        await task.submitUserMessage('普通消息');

        expect(lastUserMessage(task).internal).toBeUndefined();
    });

    test('internal 提交仍然经过扩展钩子，并把 internal 意图传下去', async () => {
        const task = createTask();
        // ACP 运行时、agentoffice 流程都靠这个钩子驱动整轮，跳过它等于把任务交给错误的分支
        const handleUserMessage = jest.fn(async () => undefined);
        jest.spyOn(task.extensions, 'handleUserMessage').mockImplementation(handleUserMessage);

        const result = await task.submitUserMessage('继续对话', { internal: true });

        expect(handleUserMessage).toHaveBeenCalledWith('继续对话', undefined, { internal: true });
        expect(result).toEqual({ status: 'ok' });
        expect(lastUserMessage(task).internal).toBe(true);
    });

    test('普通提交把 internal=false 传给扩展，扩展按原有逻辑处理', async () => {
        const task = createTask();
        const handleUserMessage = jest.fn(
            async () => ({ status: 'ok' as const, supplementId: 'supplement-1' }) as const
        );
        jest.spyOn(task.extensions, 'handleUserMessage').mockImplementation(handleUserMessage);

        const result = await task.submitUserMessage('普通消息');

        expect(handleUserMessage).toHaveBeenCalledWith('普通消息', undefined, { internal: false });
        // 扩展返回结果时不再进入本地 turn（goal 补充消息等）
        expect(result).toEqual({ status: 'ok', supplementId: 'supplement-1' });
    });

    test('内部接续消息带 origin 元数据，便于追溯来源', async () => {
        const task = createTask();

        await task.submitUserMessage('继续对话', { internal: true });

        expect(lastUserMessage(task).metadata?.origin).toEqual({
            source: 'user',
            reason: 'continue_from_here'
        });
    });

    test('rewind 后重发内部消息，重发出的仍是内部消息', async () => {
        const task = createTask();
        await task.submitUserMessage('继续对话', { internal: true });
        const internalId = lastUserMessage(task).message_id;

        // "重新生成"会回退到最近一条可见用户消息再重发；万一目标是内部消息，
        // 重发后必须保持不可见，否则一次重跑就把隐藏消息变成用户气泡
        await task.rewindToUserMessage(internalId, { resubmit: true });

        expect(lastUserMessage(task).internal).toBe(true);
    });

    test('rewindAfterMessage 保留目标消息并截断其后内容', async () => {
        const task = createTask();
        await task.submitUserMessage('第一问');
        const targetId = lastUserMessage(task).message_id;
        await task.submitUserMessage('第二问');
        const targetIdx = task.chat_context.messages.findIndex((message) => message.message_id === targetId);
        const keptIds = task.chat_context.messages.slice(0, targetIdx + 1).map((message) => message.message_id);
        const before = task.chat_context.messages.length;

        const removed = await task.rewindAfterMessage(targetId, 'gui');

        expect(removed).toBe(before - keptIds.length);
        expect(task.chat_context.messages.map((message) => message.message_id)).toEqual(keptIds);
        expect(task.task_status).toBe('stopped');
    });

    test('rewindAfterMessage 对真正的链尾消息不做任何截断', async () => {
        const task = createTask();
        await task.submitUserMessage('唯一消息');
        const tailId = task.chat_context.messages[task.chat_context.messages.length - 1].message_id;
        const before = task.chat_context.messages.length;

        const removed = await task.rewindAfterMessage(tailId);

        expect(removed).toBe(0);
        expect(task.chat_context.messages).toHaveLength(before);
    });

    test('rewindAfterMessage 对不存在的消息报错', async () => {
        const task = createTask();
        await task.submitUserMessage('消息');

        await expect(task.rewindAfterMessage('missing-id')).rejects.toThrow('not found');
    });
});
