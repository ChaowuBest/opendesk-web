import fs from 'fs';
import os from 'os';
import path from 'path';
import { jest } from '@jest/globals';
import { TextMessagePart, UserMessage } from '../../../main/aikernel/messages.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { generateTaskHtml } from '../../../main/utils/export.js';
import { AbstractPlatform, setPlatform } from '../../../platforms/base.js';
import { setCustomOpendeskDirectory, Setting } from '../../../main/utils/setting.js';

/**
 * 导出结果必须与 GUI 一致：用户看不见的内部消息（hook 拒绝恢复、语言切换提醒、
 * "从这里继续对话"注入的提示）不落进导出的 HTML；而 goal 补充消息这类"用户可见的
 * 内部消息"要保留，并按用户原文展示（注入的 prompt 主体不导出）。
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

describe('generateTaskHtml 的内部消息过滤', () => {
    let tempDir: string;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-export-internal-'));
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
        const manager = new TaskManagerState();
        manager.save = jest.fn();
        manager.publishTaskListUpdate = jest.fn();
        manager.moveTaskToEnd = jest.fn();
        return new TaskState(manager);
    }

    function appendUser(task: TaskState, text: string, patch: Partial<UserMessage> = {}): void {
        const message = new UserMessage();
        message.content.push(new TextMessagePart(text));
        Object.assign(message, patch);
        task.chat_context.appendMessage(message);
    }

    test('不可见的内部消息不出现在导出结果里', async () => {
        const task = createTask();
        appendUser(task, '第一问');
        appendUser(task, '接着上一条回复继续往下写，不要重复已经说过的内容。', {
            internal: true,
            metadata: { origin: { source: 'user', reason: 'continue_from_here' } }
        });
        appendUser(task, '<system-reminder>语言已切换</system-reminder>', {
            internal: true,
            metadata: { origin: { source: 'system', reason: 'locale_change' } }
        });

        const html = await generateTaskHtml(task);

        expect(html).toContain('第一问');
        expect(html).not.toContain('接着上一条回复继续往下写');
        expect(html).not.toContain('语言已切换');
        // 旧实现会把内部消息画成"内部消息"徽章，过滤后不应再出现
        expect(html).not.toContain('内部消息');
    });

    test('goal 补充消息按用户原文导出，注入的 prompt 主体不出现', async () => {
        const task = createTask();
        const message = new UserMessage();
        message.content.push(new TextMessagePart('补充：真正的路径是 packages/appsdk。'));
        message.internal = true;
        message.rawText = '真正的路径是 packages/appsdk。';
        message.metadata = { origin: { source: 'user', reason: 'goal_supplement' } };
        task.chat_context.appendMessage(message);

        const html = await generateTaskHtml(task);

        expect(html).toContain('真正的路径是 packages/appsdk。');
        expect(html).not.toContain('补充：真正的路径是');
        expect(html).not.toContain('内部消息');
    });
});
