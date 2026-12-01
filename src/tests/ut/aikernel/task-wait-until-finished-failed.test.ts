/**
 * waitUntilFinished 终态释放回归测试：turn 以错误 part 收尾时，结算阶段三元赋值
 * （lastAssistantMessageEndsWithError ? 'failed' : 'stopped'）会把 task_status 置为
 * 'failed'，结算广播携带该终态，等待者必须被唤醒 resolve，而非永久挂起。
 *
 * 故障背景：settle 条件原先只认 task_status==='stopped'，channelmgr 的
 * routeInboundMessage await task.waitUntilFinished() 在每个模型错误终态轮次上
 * 都会泄漏一条永久挂起的 promise 链和 waiter 订阅者；正常结束与迭代崩溃路径
 * 置 'stopped'，因此只有 'failed' 路径挂起。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { jest } from '@jest/globals';
import { GlobalHooks } from '../../../main/aikernel/hooks.js';
import { LLM } from '../../../main/aikernel/llm.js';
import { AssistantMessage, AssistantResponse, ChatContext, UserMessage } from '../../../main/aikernel/messages.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { Setting, setCustomOpendeskDirectory } from '../../../main/utils/setting.js';
import { ModelRequestError } from '../../../main/utils/model-request-error.js';
import { AbstractPlatform, setPlatform } from '../../../platforms/base.js';

jest.setTimeout(60_000);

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
            auto_retry: true
        }
    });
}

function createTask(): TaskState {
    configureSetting();
    const manager = new TaskManagerState();
    manager.save = jest.fn();
    manager.publishTaskListUpdate = jest.fn();
    const task = new TaskState(manager);
    task.task_name = 'wait-until-finished-failed-test';
    task.model = 'mock-model';
    jest.spyOn(task, 'ensureValidModelOrFallback').mockReturnValue('mock-model');
    manager.tasks.push(task);
    return task;
}

function stubTurnInfrastructure(task: TaskState): void {
    jest.spyOn(task, 'buildToolsets').mockResolvedValue([]);
    jest.spyOn(task.hooks, 'noticeBeforeTurnStart').mockResolvedValue(undefined);
    jest.spyOn(task.hooks, 'noticeAfterFinishTurn').mockResolvedValue(undefined);
    jest.spyOn(task.hooks, 'checkBeforeFinishTurn').mockResolvedValue({ operation: 'finish' });
    jest.spyOn(task as any, 'scheduleSessionMemoryUpdateAfterCompletion').mockResolvedValue(undefined);
}

function modelServiceErrorResponse(status: number, message: string): AssistantResponse {
    const response = AssistantResponse.richError('Stream Completion Failed', message);
    response.request_error = new ModelRequestError({
        provider: 'openai',
        message,
        status
    });
    return response;
}

describe('waitUntilFinished resolves on the failed terminal chunk', () => {
    let tempDir: string;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-wait-failed-'));
        setCustomOpendeskDirectory(tempDir);
        Setting.clearCache();
        setPlatform(new TestPlatform());
        // planning/harness 模块加载时会注册 termination 全局钩子，测试中重置隔离
        GlobalHooks.beforeFinishTurnHooks = [];
        GlobalHooks.afterFinishTurnHooks = [];
        GlobalHooks.beforeTaskStartHooks = [];
        GlobalHooks.onTaskReviewHooks = [];
        GlobalHooks.onTaskRevertHooks = [];
        GlobalHooks.afterToolcallParseHooks = [];
        GlobalHooks.beforeToolCallHooks = [];
        GlobalHooks.beforeTurnStartHooks = [];
        // 未命名任务会异步触发 LLM 自动命名，统一 mock 掉真实请求
        jest.spyOn(LLM, 'ask').mockResolvedValue('<taskname>test</taskname>');
    });

    afterEach(() => {
        jest.restoreAllMocks();
        Setting.clearCache();
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('error-ended turn settles as failed and wakes up waitUntilFinished waiters', async () => {
        const task = createTask();
        stubTurnInfrastructure(task);

        // 模拟 403 模型服务错误：非重试错误终止 turn，结算置 'failed'
        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            yield modelServiceErrorResponse(403, 'Error: 403 No active subscription found for this group');
        });

        // waitUntilFinished 仅在 running/waiting 时挂起等待，先构造运行中任务再注册等待者
        task.task_status = 'running';
        task.chat_context = new ChatContext();
        task.chat_context.appendMessage(new UserMessage('do work'));
        task.chat_context.appendMessage(new AssistantMessage());

        let settled = false;
        const waitPromise = task.waitUntilFinished().then(() => {
            settled = true;
        });

        await task.processTaskTurn();

        // 错误收尾：结算阶段三元赋值把 task_status 置为 'failed'
        expect(task.task_status).toBe('failed');
        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        expect(assistant.content.some((part) => part.type === 'error')).toBe(true);
        // 修复点：结算广播携带 task_status='failed'，等待者必须已被唤醒；
        // 若 settle 条件未扩展，settled 保持 false 且 waitPromise 永久挂起
        expect(settled).toBe(true);
        await waitPromise;
    });
});
