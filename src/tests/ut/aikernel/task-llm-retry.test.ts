import fs from 'fs';
import os from 'os';
import path from 'path';
import { jest } from '@jest/globals';
import { OpenAIAdapter } from '../../../main/aikernel/adapters/openai.js';
import { LLM, type LLMRequestOptions } from '../../../main/aikernel/llm.js';
import {
    AssistantMessage,
    AssistantResponse,
    ChatContext,
    ReasoningMessagePart,
    TextMessagePart,
    ToolCall,
    ToolCallMessagePart,
    Usage,
    UserMessage
} from '../../../main/aikernel/messages.js';
import { registerDeadloopHarness } from '../../../main/aikernel/harnesses/chat/deadloop.js';
import { waitForLLMRetryDelayForTask } from '../../../main/aikernel/task/completion.js';
import {
    BaseTaskUpdateSubscriber,
    TaskManagerState,
    TaskState,
    type TaskUpdateChunk,
    type TaskUpdateRetryChunk
} from '../../../main/aikernel/states/tasks.js';
import { Setting, setCustomOpendeskDirectory } from '../../../main/utils/setting.js';
import { ModelRequestError, normalizeModelRequestError } from '../../../main/utils/model-request-error.js';
import { AbstractPlatform, setPlatform } from '../../../platforms/base.js';

test.each(['text', 'reasoning'] as const)('截断 %s 时清除渲染缓存和当前轮回放结束标记', (type) => {
    const previous: TextMessagePart & { responsesRoundEnd?: true } = new TextMessagePart('previous');
    previous.responsesRoundEnd = true;
    const message = new AssistantMessage([previous]);
    message.beginCompletionRound(false);
    const part =
        type === 'text'
            ? new TextMessagePart('keep and discard')
            : new ReasoningMessagePart('keep and discard', 'reasoning_content');
    part.rendered = 'stale';
    if (part.type === 'reasoning') {
        part.responsesReplay = [
            {
                scope: 'test',
                item: { type: 'reasoning', id: 'reasoning', encrypted_content: 'original', summary: [] }
            }
        ];
    }
    message.content.push(part);
    message.recordResponsesOutput({ scope: 'test', items: [{ type: 'message', id: 'original' }] });
    expect(message.content[1].responsesRoundEnd).toBe(true);
    const trailing = new ToolCallMessagePart();
    trailing.push(new ToolCall(0, 'discarded-tool', 'mock-tool', '{}'));
    message.content.push(trailing);

    expect(message.truncateStreamPart(1, 4)).toBe(' and discard'.length);
    expect(message.content).toEqual([previous, part]);
    expect(part.type === 'text' ? part.text : part.content).toBe('keep');
    expect(part.rendered).toBeUndefined();
    if (part.type === 'reasoning') expect(part.responsesReplay).toBeUndefined();
    expect(message.content[1].responsesRoundEnd).toBeUndefined();
    expect(previous.responsesRoundEnd).toBe(true);
});

// 沙箱化运行（dynobox 卷）下 IO 放大 ~5x，本文件的异步用例（重试延迟、流回退等）
// 需要 >5s 真实时间推进；全局放宽到 60s（sandbox framework 下 jest 默认 5s 不够）。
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

class CollectingSubscriber extends BaseTaskUpdateSubscriber {
    constructor(private readonly chunks: TaskUpdateChunk[]) {
        super();
    }

    send(chunkUpdate: TaskUpdateChunk): void {
        this.chunks.push(chunkUpdate);
    }
}

function textResponse(text: string, finishReason: 'stop' | 'tool_calls' | null = null): AssistantResponse {
    const message = new AssistantMessage();
    message.appendText(text);
    const response = new AssistantResponse(message, finishReason);
    response.usage = new Usage(10, text.length, 10 + text.length);
    return response;
}

function toolCallResponse(index: number, prefix = 'request'): AssistantResponse {
    const message = new AssistantMessage();
    const part = new ToolCallMessagePart();
    part.push(new ToolCall(index, `${prefix}-call-${index}`, `${prefix}-tool-${index}`, '{}'));
    message.appendToolCallPart(part);
    return new AssistantResponse(message, 'tool_calls');
}

function configureSetting(autoRetry: boolean, locale: 'zh-CN' | 'en-US' = 'zh-CN'): void {
    Setting.updateInstanceData({
        locale,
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
            },
            {
                alias: 'next-model',
                provider_name: 'mock-provider',
                model_name: 'mock/next',
                context_length: 8192,
                max_output_tokens: 4096
            }
        ],
        task_config: {
            auto_retry: autoRetry
        }
    });
}

function createRunningTask(
    autoRetry: boolean,
    locale: 'zh-CN' | 'en-US' = 'zh-CN'
): { task: TaskState; chunks: TaskUpdateChunk[] } {
    configureSetting(autoRetry, locale);

    const manager = new TaskManagerState();
    manager.save = jest.fn();
    manager.publishTaskListUpdate = jest.fn();

    const task = new TaskState(manager);
    task.task_status = 'running';
    task.model = 'mock-model';
    task.chat_context = new ChatContext();
    task.chat_context.appendMessage(new UserMessage('hello'));
    task.chat_context.appendMessage(new AssistantMessage());

    const chunks: TaskUpdateChunk[] = [];
    task.addSubscriber(new CollectingSubscriber(chunks));
    return { task, chunks };
}

async function waitForCondition(predicate: () => boolean, attempts = 2000): Promise<void> {
    // 注意：本文件启用 jest 假时钟（fake timers）。真实 setTimeout 在假时钟环境里
    // 不按真实时间线触发，混用会挂起；只能靠 advanceTimersByTimeAsync 推进微任务。
    // 沙箱卷 IO 放大下被测 async generator 完成更慢，放宽轮询次数兜底。
    for (let i = 0; i < attempts; i++) {
        if (predicate()) return;
        await jest.advanceTimersByTimeAsync(0);
        await Promise.resolve();
    }
    throw new Error('condition not met');
}

function retryChunks(chunks: TaskUpdateChunk[]): TaskUpdateRetryChunk[] {
    return chunks.filter((chunk): chunk is TaskUpdateRetryChunk => chunk.type === 'retry');
}

describe('task LLM auto retry', () => {
    let tempDir: string;

    beforeEach(() => {
        registerDeadloopHarness();
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-task-llm-retry-'));
        setCustomOpendeskDirectory(tempDir);
        Setting.clearCache();
        setPlatform(new TestPlatform());
        jest.useFakeTimers();
        jest.setSystemTime(new Date('2026-06-10T10:00:00.000Z'));
    });

    afterEach(() => {
        jest.restoreAllMocks();
        jest.useRealTimers();
        Setting.clearCache();
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('retries all LLM request errors with exponential backoff and clears partial output', async () => {
        const { task, chunks } = createRunningTask(true);
        const requestOptionsSeen: Array<LLMRequestOptions | undefined> = [];
        let requestCount = 0;

        jest.spyOn(LLM, 'streamComplete').mockImplementation(
            async function* (_chatContext, _model, _options, requestOptions) {
                requestOptionsSeen.push(requestOptions);
                requestCount++;
                if (requestCount === 1) {
                    throw new Error('network is down');
                }
                if (requestCount === 2) {
                    yield textResponse('partial draft that must be removed');
                    yield AssistantResponse.richError('Stream Completion Failed', 'provider returned 500');
                    return;
                }
                yield textResponse('final answer', 'stop');
            }
        );

        const completion = task.processCompletion();

        await waitForCondition(() =>
            retryChunks(chunks).some((chunk) => chunk.status === 'scheduled' && chunk.attempt === 1)
        );
        expect(retryChunks(chunks).find((chunk) => chunk.attempt === 1)?.delay_ms).toBe(10_000);

        await jest.advanceTimersByTimeAsync(10_000);
        await waitForCondition(() => {
            return retryChunks(chunks).some((chunk) => chunk.status === 'scheduled' && chunk.attempt === 2);
        });
        expect(retryChunks(chunks).find((chunk) => chunk.attempt === 2)?.delay_ms).toBe(20_000);

        await jest.advanceTimersByTimeAsync(20_000);
        await completion;

        expect(requestCount).toBe(3);
        expect(requestOptionsSeen.every((options) => options?.disableInternalRetry === true)).toBe(true);
        expect(retryChunks(chunks).some((chunk) => chunk.status === 'cleared' && chunk.attempt === 2)).toBe(true);
        expect(chunks.some((chunk) => chunk.type === 'assistant_replace' && chunk.parts.length === 0)).toBe(true);

        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        expect(assistant.content.map((part) => (part.type === 'text' ? part.text : '')).join('')).toBe('final answer');
        expect(assistant.content.some((part) => part.type === 'error')).toBe(false);
    });

    test('appends one error when auto retry is disabled', async () => {
        const { task, chunks } = createRunningTask(false);

        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            yield* [] as AssistantResponse[];
            throw new Error('bad gateway');
        });

        await task.processCompletion();

        expect(retryChunks(chunks)).toHaveLength(0);
        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        expect(assistant.content.filter((part) => part.type === 'error')).toHaveLength(1);
        expect(assistant.content.some((part) => part.type === 'error' && part.title === '生成回复失败')).toBe(true);
        expect(chunks.some((chunk) => chunk.type === 'assistant' && chunk.last_part.type === 'error')).toBe(true);
    });

    test('preserves the legacy English fallback error title', async () => {
        const { task } = createRunningTask(false, 'en-US');

        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            yield* [] as AssistantResponse[];
            throw new Error('bad gateway');
        });

        await task.processCompletion();

        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        expect(
            assistant.content.some((part) => part.type === 'error' && part.title === 'Stream Completion Failed')
        ).toBe(true);
    });

    test('uses the model service title for a retryable provider response when auto retry is disabled', async () => {
        const { task } = createRunningTask(false);

        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            const response = AssistantResponse.richError('Stream Completion Failed', 'service unavailable');
            response.request_error = new ModelRequestError({
                provider: 'openai',
                message: 'service unavailable',
                status: 503,
                type: 'service_unavailable_error'
            });
            yield response;
        });

        await task.processCompletion();

        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        expect(assistant.content.some((part) => part.type === 'error' && part.title === '模型服务错误')).toBe(true);
    });

    test('uses the network connection title for a wrapped SDK connection error', async () => {
        const { task } = createRunningTask(false);
        const connectionError = new Error('Connection error.');
        connectionError.name = 'APIConnectionError';

        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            yield* [] as AssistantResponse[];
            throw new ModelRequestError(
                {
                    provider: 'openai',
                    message: 'Connection error.'
                },
                { cause: connectionError }
            );
        });

        await task.processCompletion();

        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        expect(assistant.content.some((part) => part.type === 'error' && part.title === '网络连接错误')).toBe(true);
    });

    test('preserves the localized adapter message for a structured request error', async () => {
        const { task } = createRunningTask(false);
        const timeoutError = new Error('Stream idle timeout: no data received for 5000ms');
        timeoutError.name = 'StreamIdleTimeoutError';

        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            const response = AssistantResponse.richError(
                'Stream Completion Failed',
                '模型流响应空闲超时：5000 毫秒内未收到数据'
            );
            response.request_error = normalizeModelRequestError(
                timeoutError,
                'openai',
                '模型流响应空闲超时：5000 毫秒内未收到数据'
            );
            yield response;
        });

        await task.processCompletion();

        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        expect(
            assistant.content.some(
                (part) =>
                    part.type === 'error' &&
                    part.title === '网络连接错误' &&
                    part.message === '模型流响应空闲超时：5000 毫秒内未收到数据'
            )
        ).toBe(true);
    });

    test.each([
        { name: 'exhausted credit', message: 'credit balance exhausted', code: 'credit_balance_exhausted' },
        { name: 'OpenRouter daily quota', message: 'Rate limit exceeded: free-models-per-day.' }
    ])('does not retry $name when auto retry is enabled', async ({ message, code }) => {
        const { task, chunks } = createRunningTask(true);
        const error = new ModelRequestError({
            provider: 'openai',
            status: 429,
            message,
            code
        });
        let requestCount = 0;

        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            requestCount++;
            if (requestCount === 1) {
                const response = AssistantResponse.richError('Stream Completion Failed', error.message);
                response.request_error = error;
                yield response;
                return;
            }
            yield textResponse('unexpected retry', 'stop');
        });

        let finished = false;
        const completion = task.processCompletion().then(() => {
            finished = true;
        });
        await waitForCondition(() => finished || retryChunks(chunks).length > 0);
        await jest.advanceTimersByTimeAsync(10_000);
        await completion;

        expect(requestCount).toBe(1);
        expect(retryChunks(chunks)).toHaveLength(0);
        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        expect(assistant.content.filter((part) => part.type === 'error')).toEqual([
            expect.objectContaining({ title: '模型服务错误', message: error.message })
        ]);
    });

    test('uses the fallback title when a local error only resembles a non-retryable model error', async () => {
        const { task, chunks } = createRunningTask(true);

        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            yield* [] as AssistantResponse[];
            throw new Error('credit balance exhausted');
        });

        await task.processCompletion();

        expect(retryChunks(chunks)).toHaveLength(0);
        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        expect(assistant.content.some((part) => part.type === 'error' && part.title === '生成回复失败')).toBe(true);
    });

    test('stops and clears retry feedback when a transient failure becomes non-retryable', async () => {
        const { task, chunks } = createRunningTask(true);
        let requestCount = 0;

        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            requestCount++;
            if (requestCount === 1) {
                throw new Error('temporary network failure');
            }
            const response = AssistantResponse.richError('Stream Completion Failed', 'monthly quota exhausted');
            response.request_error = new ModelRequestError({
                provider: 'anthropic',
                message: 'monthly quota exhausted',
                status: 429,
                type: 'rate_limit_error',
                detailsCode: 'enforced_spend_limit_reached'
            });
            yield response;
        });

        const completion = task.processCompletion();
        await waitForCondition(() =>
            retryChunks(chunks).some((chunk) => chunk.status === 'scheduled' && chunk.attempt === 1)
        );
        await jest.advanceTimersByTimeAsync(10_000);
        await completion;

        expect(requestCount).toBe(2);
        expect(retryChunks(chunks).some((chunk) => chunk.status === 'cleared' && chunk.attempt === 1)).toBe(true);
        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        expect(assistant.content.some((part) => part.type === 'error' && part.message.includes('quota'))).toBe(true);
    });

    test('does not retry before the provider Retry-After delay', async () => {
        const { task, chunks } = createRunningTask(true);
        let requestCount = 0;

        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            requestCount++;
            if (requestCount === 1) {
                const response = AssistantResponse.richError('Stream Completion Failed', 'rate limit exceeded');
                response.request_error = new ModelRequestError({
                    provider: 'anthropic',
                    message: 'rate limit exceeded',
                    status: 429,
                    type: 'rate_limit_error',
                    retryAfterMs: 120_000
                });
                yield response;
                return;
            }
            yield textResponse('final answer', 'stop');
        });

        const completion = task.processCompletion();
        await waitForCondition(() =>
            retryChunks(chunks).some((chunk) => chunk.status === 'scheduled' && chunk.attempt === 1)
        );

        expect(retryChunks(chunks).find((chunk) => chunk.attempt === 1)?.delay_ms).toBe(120_000);
        await jest.advanceTimersByTimeAsync(119_999);
        expect(requestCount).toBe(1);
        await jest.advanceTimersByTimeAsync(1);
        await completion;
        expect(requestCount).toBe(2);
    });

    test('does not count tool calls completed before the current completion request', async () => {
        const { task } = createRunningTask(false);
        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        const previousPart = new ToolCallMessagePart();
        for (let index = 0; index < 10; index++) {
            const toolCall = new ToolCall(index, `previous-call-${index}`, `previous-tool-${index}`, '{}');
            toolCall.status = 'success';
            toolCall.result = '{}';
            previousPart.push(toolCall);
        }
        assistant.appendToolCallPart(previousPart);

        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            yield toolCallResponse(0);
        });

        await expect(task.processCompletion()).resolves.toBe(false);

        const toolCalls = assistant.content.flatMap((part) => (part.type === 'tool_call' ? part.toolcalls : []));
        expect(toolCalls).toHaveLength(11);
        expect(toolCalls[10].id).toBe('request-call-0');
        expect(toolCalls[10].status).toBe('pending');
    });

    test('keeps executed tool calls from previous rounds when retry rolls back partial output', async () => {
        const { task, chunks } = createRunningTask(true);
        const assistant = task.chat_context.lastMessage() as AssistantMessage;

        // 模拟上一轮已执行的工具调用（带副作用，如创建子任务/修改文件）
        const executedPart = new ToolCallMessagePart();
        const executedCall = new ToolCall(0, 'executed-call', 'createSubTask', '{"title":"subtask"}');
        executedCall.status = 'success';
        executedCall.result = 'subtask created';
        executedPart.push(executedCall);
        assistant.appendToolCallPart(executedPart);

        let requestCount = 0;
        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            requestCount++;
            if (requestCount === 1) {
                // 本轮生成新的工具调用后流失败
                yield toolCallResponse(1, 'new');
                yield AssistantResponse.richError('Stream Completion Failed', 'provider returned 500');
                return;
            }
            yield toolCallResponse(1, 'new');
        });

        const completion = task.processCompletion();

        await waitForCondition(() =>
            retryChunks(chunks).some((chunk) => chunk.status === 'scheduled' && chunk.attempt === 1)
        );
        await jest.advanceTimersByTimeAsync(10_000);
        await completion;

        const toolCalls = assistant.content.flatMap((part) => (part.type === 'tool_call' ? part.toolcalls : []));
        // 已执行的工具调用必须保留（含结果），重试不能丢失带副作用的操作
        expect(toolCalls.some((tc) => tc.id === 'executed-call' && tc.status === 'success')).toBe(true);
        // 重试生成的新工具调用也在
        expect(toolCalls.some((tc) => tc.id === 'new-call-1')).toBe(true);
    });

    test('skips empty toolcall placeholder chunks and pushes new parts across round boundaries', () => {
        const assistant = new AssistantMessage();

        // 上一轮已执行的工具调用
        const executedPart = new ToolCallMessagePart();
        const executedCall = new ToolCall(0, 'executed-call', 'createSubTask', '{"title":"subtask"}');
        executedCall.status = 'success';
        executedCall.result = 'subtask created';
        executedPart.push(executedCall);
        assistant.appendToolCallPart(executedPart);

        assistant.beginCompletionRound(true);

        // 跨轮到达的空 toolcall 占位 chunk 应被跳过，不能 push 空 part 割裂消息
        assistant.appendToolCallPart(new ToolCallMessagePart());
        expect(assistant.content.length).toBe(1);

        // 跨轮到达的非空 tool_call delta 应 push 新 part，而非并入上一轮已执行的 part
        const delta = new ToolCallMessagePart();
        delta.push(new ToolCall(1, 'new-call-1', 'search', '{"q":"x"}'));
        assistant.appendToolCallPart(delta);
        expect(assistant.content.length).toBe(2);

        const toolCalls = assistant.content.flatMap((part) => (part.type === 'tool_call' ? part.toolcalls : []));
        expect(toolCalls.filter((tc) => tc.id === 'executed-call' && tc.status === 'success')).toHaveLength(1);
        expect(toolCalls.filter((tc) => tc.id === 'new-call-1')).toHaveLength(1);
    });

    test('marks a stream stopped by the per-request tool call cap as an internal hook interruption', async () => {
        const { task } = createRunningTask(false);

        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            for (let index = 0; index < 11; index++) {
                yield toolCallResponse(index);
            }
        });

        await expect(task.processCompletion()).resolves.toEqual({
            operation: 'reject',
            message: 'tool call limit (10) reached'
        });

        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        const toolCalls = assistant.content.flatMap((part) => (part.type === 'tool_call' ? part.toolcalls : []));
        expect(toolCalls).toHaveLength(10);
        expect(toolCalls.every((toolCall) => toolCall.status === 'pending')).toBe(true);
        expect(toolCalls.some((toolCall) => toolCall.id === 'request-call-10')).toBe(false);
    });

    test.each([
        ['request-tool-0 has empty args', 'request-tool-0 has empty args'],
        ['   ', 'The previous tool call was rejected. Check the tool name and arguments before retrying.']
    ])('sends nonempty tool rejection feedback in the retry request (%j)', async (reason, expected) => {
        const { task, chunks } = createRunningTask(false);
        task.parent_id = 'parent-task';
        task.hooks.afterToolcallParse(async () => ({ operation: 'reject', message: reason }));
        const requests: object[][] = [];
        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* (context) {
            requests.push(OpenAIAdapter.buildMessages(context));
            if (requests.length === 1) yield toolCallResponse(0);
            else yield textResponse('done', 'stop');
        });

        const turn = task.processTaskTurn();
        await waitForCondition(() => chunks.some((chunk) => chunk.type === 'assistant_replace' && chunk.finalized));
        await jest.advanceTimersByTimeAsync(5_000);
        await turn;

        expect(requests).toHaveLength(2);
        expect(requests[1]).toContainEqual({ role: 'user', content: expected });
        expect(requests[1]).not.toContainEqual({ role: 'user', content: [] });
    });

    test('sends the tool call cap reason once alongside the accepted tool results', async () => {
        const { task } = createRunningTask(false);
        task.parent_id = 'parent-task';
        const beforeFinish = jest.fn(async () => ({ operation: 'finish' as const }));
        task.hooks.beforeFinishTurn(beforeFinish);
        const execute = jest.spyOn(task, 'processToolCall').mockImplementation(async (call) => {
            call.status = 'success';
            call.result = call.id;
        });
        const requests: object[][] = [];
        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* (context, _model, options) {
            requests.push(OpenAIAdapter.buildMessages(context, true, options));
            if (requests.length === 1) {
                for (let index = 0; index < 11; index++) yield toolCallResponse(index);
            } else if (requests.length === 2) {
                yield toolCallResponse(0, 'next');
            } else {
                yield textResponse('done', 'stop');
            }
        });

        await task.processTaskTurn();

        const acceptedIds = Array.from({ length: 10 }, (_, index) => `request-call-${index}`);
        expect(execute.mock.calls.map(([call]) => call.id)).toEqual([...acceptedIds, 'next-call-0']);
        expect(beforeFinish).toHaveBeenCalledTimes(1);
        expect(requests).toHaveLength(3);
        for (const id of acceptedIds) {
            expect(requests[1]).toContainEqual({ role: 'tool', tool_call_id: id, content: id });
        }
        const reason = 'tool call limit (10) reached';
        expect(requests[1].at(-1)).toEqual({ role: 'user', content: expect.stringContaining(reason) });
        expect(JSON.stringify(requests[2])).not.toContain(reason);
    });

    test('连续复读达到上限时结束任务并保留截断后的回复', async () => {
        const { task, chunks } = createRunningTask(false);
        task.parent_id = 'parent-task';
        const reminders: number[] = [];
        let cancelled = 0;
        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* (context) {
            reminders.push(
                context.messages.filter(
                    (message) => message instanceof UserMessage && message.getPlainText().includes('repetition loop')
                ).length
            );
            if (reminders.length === 13) {
                yield textResponse('结束测试', 'stop');
                return;
            }
            try {
                yield textResponse('保留这条结论。\n\n' + 'Emit.\n\nNow.\n\nOk.\n\n'.repeat(200));
                throw new Error('重复检测没有中断流');
            } finally {
                cancelled++;
            }
        });

        await task.processTaskTurn();

        expect(cancelled).toBe(3);
        expect(reminders).toEqual([0, 1, 2]);
        expect(task.task_status).toBe('failed');
        expect(task.finished_successfully).toBe(false);
        expect(JSON.stringify(chunks)).toContain('保留这条结论。');
        expect(JSON.stringify(chunks)).toContain('连续检测到重复输出');
        expect(JSON.stringify(task.chat_context.toRenderJSON())).not.toContain('Emit.');
    });

    test('流正好停在复读末尾时，收尾检查仍会中断本次请求', async () => {
        const { task, chunks } = createRunningTask(false);
        task.parent_id = 'parent-task';
        let requests = 0;
        let recoveryPrompt = '';
        let finalCalls = 0;
        task.hooks.afterAssistantChunkMerge(({ final }) => {
            if (final) finalCalls++;
            return { operation: 'accept' };
        });
        const unique = (length: number, tag: string) => {
            let out = '';
            for (let i = 0; out.length < length; i++) {
                out += `${tag}${i}: 数值 ${(i * 37) % 101} 与 ${(i * 53) % 97} 无关。\n`;
            }
            return out.slice(0, length);
        };
        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* (context) {
            if (++requests === 1) {
                // 复读尾部落在最后一个检查区间内：分片检查看不到，只有流结束的收尾检查能发现
                yield textResponse(unique(500, '前缀') + unique(260, '复读').repeat(5), 'stop');
                return;
            }
            recoveryPrompt =
                context.messages
                    .filter((message) => message instanceof UserMessage)
                    .at(-1)
                    ?.getPlainText() ?? '';
            yield textResponse('收尾检查后的结论', 'stop');
        });

        await task.processTaskTurn();

        expect(finalCalls).toBe(2);
        expect(requests).toBe(2);
        expect(recoveryPrompt).toContain('repetition loop');
        expect(JSON.stringify(chunks)).toContain('收尾检查后的结论');
    });

    test('完成工具请求后重新计算连续复读次数', async () => {
        const { task } = createRunningTask(false);
        task.parent_id = 'parent-task';
        const execute = jest.spyOn(task, 'processToolCall').mockImplementation(async (call) => {
            call.status = 'success';
            call.result = 'progress';
        });
        let requests = 0;
        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            if (++requests === 3) {
                const part = new ToolCallMessagePart();
                part.push(new ToolCall(0, 'progress-call', 'mock-tool', '{}'));
                const response = new AssistantResponse(new AssistantMessage().appendToolCallPart(part), 'stop');
                response.confirmedToolCalls = true;
                yield response;
            } else if (requests >= 6) {
                yield textResponse('恢复后的结论', 'stop');
            } else {
                yield textResponse('Emit.\n\nNow.\n\nOk.\n\n'.repeat(200));
            }
        });

        await task.processTaskTurn();

        expect(requests).toBe(6);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(task.task_status).toBe('stopped');
        expect(JSON.stringify(task.chat_context.toRenderJSON())).toContain('恢复后的结论');
    });

    test('同一分片里的思考复读在正文进入会话前被中断', async () => {
        const { task, chunks } = createRunningTask(false);
        task.parent_id = 'parent-task';
        const inputs: string[][] = [];
        let recoveryContext = '';
        const prefix = '先核对当前结果。';
        const loop = '（执行）\n\n（内容）\n\n好。\n\n';
        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* (context) {
            inputs.push(
                context.messages
                    .filter((message) => message instanceof UserMessage)
                    .map((message) => message.getPlainText())
            );
            if (inputs.length === 1) {
                yield new AssistantResponse(
                    new AssistantMessage().appendReasoningContent(`${prefix}\n\n${loop.repeat(20)}`)
                );
                const message = new AssistantMessage();
                message.appendReasoningContent(loop.repeat(180));
                message.appendText('同分片的未确认正文');
                yield new AssistantResponse(message, 'stop');
            } else {
                recoveryContext = JSON.stringify(context.messages);
                yield textResponse('恢复后的结论', 'stop');
            }
        });

        await task.processTaskTurn();

        expect(inputs).toHaveLength(2);
        expect(inputs[1].at(-1)).toContain('repetition loop');
        expect(recoveryContext).toContain(prefix);
        expect(recoveryContext).not.toContain('（执行）');
        expect(recoveryContext).not.toContain('同分片的未确认正文');
        expect(JSON.stringify(task.chat_context.toRenderJSON())).toContain('恢复后的结论');
        expect(JSON.stringify(chunks)).not.toContain('同分片的未确认正文');
        expect(chunks).toContainEqual(
            expect.objectContaining({
                type: 'assistant_replace',
                finalized: true,
                task_status: 'running',
                parts: [expect.objectContaining({ type: 'reasoning', content: prefix })]
            })
        );
    });

    test.each([
        ['{}', false, true, false],
        ['{}', true, false, false],
        ['{"value":', false, false, false],
        ['', false, false, false],
        ['  ', false, false, false],
        ['', false, true, true]
    ])(
        '复读中断后只执行参数完整且校验通过的工具调用（%j, reject=%s）',
        async (args, reject, shouldExecute, confirmed) => {
            const { task } = createRunningTask(false);
            task.parent_id = 'parent-task';
            const validate = jest.fn(async () =>
                reject
                    ? { operation: 'reject' as const, message: 'mock tool call rejected' }
                    : { operation: 'finish' as const }
            );
            task.hooks.afterToolcallParse(validate);
            const execute = jest.spyOn(task, 'processToolCall').mockImplementation(async (call) => {
                call.status = 'success';
                call.result = 'mock result';
            });
            let requests = 0;
            let recoveryPrompt = '';
            jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* (context) {
                if (++requests === 1) {
                    const tool = new ToolCallMessagePart();
                    tool.push(new ToolCall(0, 'request-call', 'request-tool', args));
                    const response = new AssistantResponse(new AssistantMessage().appendToolCallPart(tool));
                    if (confirmed) response.confirmedToolCalls = true;
                    yield response;
                    yield new AssistantResponse(
                        new AssistantMessage().appendReasoningContent('Emit.\n\nNow.\n\nOk.\n\n'.repeat(200))
                    );
                    throw new Error('重复检测没有中断流');
                }
                const lastUser = context.messages.filter((message) => message instanceof UserMessage).at(-1);
                recoveryPrompt = lastUser?.getPlainText() ?? '';
                yield textResponse('done', 'stop');
            });

            await task.processTaskTurn();

            expect(requests).toBe(2);
            expect(recoveryPrompt).toContain('repetition loop');
            expect(validate).toHaveBeenCalledTimes(args === '{}' || confirmed ? 1 : 0);
            expect(execute).toHaveBeenCalledTimes(shouldExecute ? 1 : 0);
            if (reject) expect(recoveryPrompt).toContain('mock tool call rejected');
        }
    );

    test('复读和扩展事件同时到达时，发布回滚快照并保留两条提示', async () => {
        const { task, chunks } = createRunningTask(false);
        task.parent_id = 'parent-task';
        const interrupted = task.chat_context.lastMessage() as AssistantMessage;
        let requests = 0;
        let recoveryPrompts: string[] = [];
        const extensionPrompt = '目标已更新，继续核对新目标。';
        task.extensions.attachFactory('test-checkpoint', () => ({
            key: 'test-checkpoint',
            async checkpoint(stage) {
                if (stage !== 'after_completion' || requests !== 1) return false;
                await task.materializeExtensionPromptTurn(extensionPrompt, { origin: { source: 'system' } });
                return true;
            }
        }));
        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* (context) {
            if (++requests === 1) {
                const loop = 'Emit.\n\nNow.\n\nOk.\n\n';
                yield new AssistantResponse(
                    new AssistantMessage().appendReasoningContent(`先核对结果。\n\n${loop.repeat(20)}`)
                );
                yield new AssistantResponse(new AssistantMessage().appendReasoningContent(loop.repeat(180)));
                return;
            }
            recoveryPrompts = context.messages
                .filter((message) => message instanceof UserMessage)
                .map((message) => message.getPlainText());
            yield textResponse('继续处理。', 'stop');
        });

        await task.processTaskTurn();

        expect(requests).toBe(2);
        expect(recoveryPrompts).toContain(extensionPrompt);
        expect(recoveryPrompts.some((prompt) => prompt.includes('repetition loop'))).toBe(true);
        expect(chunks).toContainEqual(
            expect.objectContaining({
                type: 'assistant_replace',
                finalized: true,
                message_id: interrupted.message_id,
                parts: [expect.objectContaining({ type: 'reasoning', content: '先核对结果。' })]
            })
        );
    });

    test.each([false, true])('复读后仍保留已确认的并行调用（扩展更新=%s）', async (extensionUpdate) => {
        const { task } = createRunningTask(false);
        task.parent_id = 'parent-task';
        const sendTool = (index: number, id: string, args: string, confirmed = false) => {
            const part = new ToolCallMessagePart();
            part.push(new ToolCall(index, id, 'mock-tool', args));
            const response = new AssistantResponse(new AssistantMessage().appendToolCallPart(part));
            if (confirmed) response.confirmedToolCalls = true;
            return response;
        };
        const execute = jest.spyOn(task, 'processToolCall').mockImplementation(async (call) => {
            call.status = 'success';
            call.result = 'mock result';
        });
        let requests = 0;
        let originalAtRecovery: { status: ToolCall['status']; result: unknown; interrupted: unknown } | undefined;
        let separatorAtRecovery = false;
        if (extensionUpdate)
            task.extensions.attachFactory('test-checkpoint', () => ({
                key: 'test-checkpoint',
                async checkpoint(stage) {
                    if (stage !== 'after_completion' || requests !== 1) return false;
                    await task.materializeExtensionPromptTurn('Goal update', { origin: { source: 'system' } });
                    return true;
                }
            }));
        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* (context) {
            if (++requests === 1) {
                if (!extensionUpdate) {
                    yield sendTool(0, 'partial-first', '{"item":');
                    yield textResponse('Evidence recorded.');
                }
                yield sendTool(1, 'original-call', '{"item":"sample"}', true);
                yield new AssistantResponse(
                    new AssistantMessage().appendReasoningContent('Emit.\n\nNow.\n\nOk.\n\n'.repeat(200))
                );
                return;
            }
            if (requests === 2) {
                const parts = context.messages.flatMap((message) =>
                    message instanceof AssistantMessage ? message.content : []
                );
                const original = parts
                    .flatMap((part) => (part.type === 'tool_call' ? part.toolcalls : []))
                    .find((call) => call.id === 'original-call');
                separatorAtRecovery = parts.some((part) => part.type === 'text' && part.text === 'Evidence recorded.');
                originalAtRecovery = original && {
                    status: original.status,
                    result: OpenAIAdapter.buildMessages(context).find(
                        (message: any) => message.role === 'tool' && message.tool_call_id === original.id
                    ),
                    interrupted: original.result_object
                };
                if (extensionUpdate) {
                    yield sendTool(0, 'replacement-call', '{"item":"sample"}', true);
                    return;
                }
            }
            yield textResponse('done', 'stop');
        });

        await task.processTaskTurn();

        expect(originalAtRecovery?.status).toBe(extensionUpdate ? 'error' : 'success');
        if (extensionUpdate) {
            expect(originalAtRecovery?.interrupted).toMatchObject({ interrupted: true });
            expect(originalAtRecovery?.result).toMatchObject({
                role: 'tool',
                tool_call_id: 'original-call',
                content: expect.stringMatching(/取消|cancelled/)
            });
        } else expect(separatorAtRecovery).toBe(true);
        expect(execute.mock.calls.map(([call]) => call.id)).toEqual([
            extensionUpdate ? 'replacement-call' : 'original-call'
        ]);
    });

    test.each(['text', 'reasoning'] as const)(
        'steering preserves streamed %s and reaches the next model request',
        async (kind) => {
            const { task } = createRunningTask(false);
            task.parent_id = 'parent-task';
            const inputs: string[][] = [];
            let release!: () => void;
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            let streaming = false;
            const part = (text: string, done = false) =>
                kind === 'text'
                    ? textResponse(text, done ? 'stop' : null)
                    : new AssistantResponse(new AssistantMessage().appendReasoningContent(text), done ? 'stop' : null);
            jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* (context) {
                inputs.push(
                    context.messages
                        .filter((message) => message instanceof UserMessage)
                        .map((message) => message.getPlainText())
                );
                if (inputs.length === 1) {
                    yield part('original prefix ');
                    streaming = true;
                    await gate;
                    yield part('original suffix', true);
                } else {
                    yield textResponse('updated answer', 'stop');
                }
            });
            const run = task.processTaskTurn();
            await waitForCondition(() => streaming);
            expect(
                task.steerUserMessage('new information', {
                    inputId: 'stream-steer',
                    expectedTurnId: task.getSteeringTurnId() ?? 'finished'
                }).status
            ).toBe('ok');
            expect(inputs).toEqual([['hello']]);
            release();
            await run;
            expect(inputs).toEqual([['hello'], ['hello', 'new information']]);
            const firstAssistant = task.chat_context.messages.find(
                (message) => message instanceof AssistantMessage
            ) as AssistantMessage;
            expect(
                firstAssistant.content
                    .filter((part) => part.type === kind)
                    .map((part) => (part.type === 'text' ? part.text : part.type === 'reasoning' ? part.content : ''))
                    .join('')
            ).toBe('original prefix original suffix');
        }
    );

    test('steering during tool drain preserves the completed result and every input exactly once', async () => {
        const { task } = createRunningTask(false);
        task.parent_id = 'parent-task';
        let draining = false;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const requests: Array<{ users: string[]; results: string[] }> = [];
        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* (context) {
            requests.push({
                users: context.messages.filter((m) => m instanceof UserMessage).map((m) => m.getPlainText()),
                results: context.messages
                    .flatMap((m) =>
                        m instanceof AssistantMessage
                            ? m.content.flatMap((p) =>
                                  p.type === 'tool_call' ? p.toolcalls.map((tc) => tc.result ?? '') : []
                              )
                            : []
                    )
                    .filter(Boolean)
            });
            if (requests.length === 1) yield toolCallResponse(0, 'steering');
            else yield textResponse('updated answer', 'stop');
        });
        jest.spyOn(task, 'processToolCalls')
            .mockImplementationOnce(async () => {
                const assistant = task.chat_context.lastMessage() as AssistantMessage;
                const calls = assistant.content.flatMap((p) => (p.type === 'tool_call' ? p.toolcalls : []));
                expect(calls).toHaveLength(1);
                draining = true;
                await gate;
                calls[0].status = 'success';
                calls[0].result = 'completed tool output';
                return true;
            })
            .mockResolvedValue(false);
        const run = task.processTaskTurn();
        await waitForCondition(() => draining);
        const expectedTurnId = task.getSteeringTurnId()!;
        task.steerUserMessage('first update', { expectedTurnId, inputId: 'tool-first' });
        task.steerUserMessage('second update', { expectedTurnId, inputId: 'tool-second' });
        expect(requests).toHaveLength(1);
        release();
        await run;
        expect(requests).toHaveLength(2);
        expect(requests[1]).toEqual({
            users: ['hello', 'first update', 'second update'],
            results: ['completed tool output']
        });
    });

    test('steering received during retry backoff reaches the very next model request', async () => {
        const { task, chunks } = createRunningTask(true);
        task.parent_id = 'parent-task';
        const inputs: string[][] = [];
        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* (context) {
            inputs.push(
                context.messages
                    .filter((message) => message instanceof UserMessage)
                    .map((message) => message.getPlainText())
            );
            if (inputs.length === 1) throw new Error('temporary outage');
            yield textResponse('updated answer', 'stop');
        });
        const run = task.processTaskTurn();
        await waitForCondition(() => retryChunks(chunks).some((chunk) => chunk.status === 'scheduled'));
        task.steerUserMessage('use the additional requirement', {
            inputId: 'retry-steer',
            expectedTurnId: task.getSteeringTurnId() ?? 'finished'
        });
        task.skipRetryDelay();
        await run;
        expect(inputs).toEqual([['hello'], ['hello', 'use the additional requirement']]);
        expect(task.isLLMRetryDelayPending()).toBe(false);
    });

    test('steering received while preparing context is included before sending the model request', async () => {
        const { task } = createRunningTask(false);
        task.parent_id = 'parent-task';
        const inputs: string[][] = [];
        let preparing = false;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        jest.spyOn(task.hooks, 'buildTailcards')
            .mockImplementationOnce(async () => {
                preparing = true;
                await gate;
                return undefined;
            })
            .mockResolvedValue(undefined);
        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* (context) {
            inputs.push(
                context.messages
                    .filter((message) => message instanceof UserMessage)
                    .map((message) => message.getPlainText())
            );
            yield textResponse('updated answer', 'stop');
        });
        const run = task.processTaskTurn();
        await waitForCondition(() => preparing);
        expect(
            task.steerUserMessage('arrived before request', {
                inputId: 'preparation-steer',
                expectedTurnId: task.getSteeringTurnId() ?? 'finished'
            }).status
        ).toBe('ok');
        release();
        await run;
        expect(inputs).toEqual([['hello', 'arrived before request']]);
    });

    test('uses the latest task model when retrying after a model switch', async () => {
        const { task, chunks } = createRunningTask(true);
        const modelsSeen: Array<string | undefined> = [];
        let requestCount = 0;

        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* (_chatContext, model) {
            modelsSeen.push(typeof model === 'string' ? model : undefined);
            requestCount++;
            if (requestCount === 1) {
                throw new Error('temporary outage');
            }
            yield textResponse('answer from switched model', 'stop');
        });

        const completion = task.processCompletion();

        await waitForCondition(() => {
            return retryChunks(chunks).some((chunk) => chunk.status === 'scheduled' && chunk.attempt === 1);
        });

        task.model = 'next-model';
        expect(task.isLLMRetryDelayPending()).toBe(true);
        expect(task.skipRetryDelay()).toBe(true);

        await completion;

        expect(modelsSeen).toEqual(['mock-model', 'next-model']);
        expect(task.isLLMRetryDelayPending()).toBe(false);
        const assistant = task.chat_context.lastMessage() as AssistantMessage;
        expect(assistant.content.map((part) => (part.type === 'text' ? part.text : '')).join('')).toBe(
            'answer from switched model'
        );
    });

    test('caps exponential backoff at ten minutes', async () => {
        const { task, chunks } = createRunningTask(true);
        const expectedDelays = [10_000, 20_000, 40_000, 80_000, 160_000, 320_000, 600_000, 600_000];
        let requestCount = 0;

        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            requestCount++;
            yield* [] as AssistantResponse[];
            throw new Error(`failure ${requestCount}`);
        });

        const completion = task.processCompletion();

        for (let attempt = 1; attempt <= expectedDelays.length; attempt++) {
            await waitForCondition(() =>
                retryChunks(chunks).some((chunk) => chunk.status === 'scheduled' && chunk.attempt === attempt)
            );
            const scheduled = retryChunks(chunks).find(
                (chunk) => chunk.status === 'scheduled' && chunk.attempt === attempt
            );
            expect(scheduled?.delay_ms).toBe(expectedDelays[attempt - 1]);
            if (attempt < expectedDelays.length) {
                await jest.advanceTimersByTimeAsync(expectedDelays[attempt - 1]);
            }
        }

        task.task_status = 'stopped';
        await jest.advanceTimersByTimeAsync(1000);
        await completion;

        expect(requestCount).toBe(expectedDelays.length);
    });

    test('processCompletion stops processing chunks when turn generation changes', async () => {
        // When submitUserMessage increments _turnGeneration (and sets task_status back to 'running'),
        // the old turn's processCompletion should detect the generation mismatch and stop processing
        // LLM chunks, instead of continuing to merge content into the stale assistant message.
        const { task } = createRunningTask(false);
        task.onTextPartComplete = jest.fn();
        task.profiler = {
            beginLLM: jest.fn(),
            endLLM: jest.fn()
        } as any;

        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            yield textResponse('first chunk');
            // Simulate submitUserMessage incrementing generation while task_status is 'running'
            (task as any)._turnGeneration++;
            yield textResponse('second chunk');
        });

        await task.processCompletion();

        const lastMessage = task.chat_context.lastMessage() as AssistantMessage;
        const fullText = lastMessage.content
            .filter((p) => p.type === 'text')
            .map((p) => (p as { text: string }).text)
            .join('');

        expect(fullText).toContain('first chunk');
        expect(fullText).not.toContain('second chunk');
        expect(task.onTextPartComplete).not.toHaveBeenCalled();
        expect(task.profiler.endLLM).not.toHaveBeenCalled();
    });

    test('processCompletion does not merge a chunk when generation changes during an async hook', async () => {
        const { task } = createRunningTask(false);
        task.hooks.beforeToolcallChunkMerge(async () => {
            (task as any)._turnGeneration++;
            return { operation: 'accept' };
        });

        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            yield textResponse('stale chunk');
        });

        await task.processCompletion();

        const lastMessage = task.chat_context.lastMessage() as AssistantMessage;
        const fullText = lastMessage.content
            .filter((part) => part.type === 'text')
            .map((part) => (part as { text: string }).text)
            .join('');

        expect(fullText).toBe('');
    });

    test('deprecated turn leaves retry delay without starting another request', async () => {
        const { task, chunks } = createRunningTask(true);
        let requestCount = 0;
        let finished = false;

        jest.spyOn(LLM, 'streamComplete').mockImplementation(async function* () {
            requestCount++;
            yield* [] as AssistantResponse[];
            throw new Error('temporary failure');
        });

        const completion = task.processCompletion().then(() => {
            finished = true;
        });
        await waitForCondition(() => retryChunks(chunks).some((chunk) => chunk.status === 'scheduled'));

        (task as any)._turnGeneration++;
        await jest.advanceTimersByTimeAsync(1000);
        await completion;

        expect(finished).toBe(true);
        expect(requestCount).toBe(1);
        expect(task._retryDelayPending).toBe(false);
    });

    test('deprecated retry wait does not clear the active turn retry state', async () => {
        const { task } = createRunningTask(true);
        const firstGeneration = task.getTurnGeneration();
        const firstWait = waitForLLMRetryDelayForTask(task, 1, 10_000, new Error('first failure'), firstGeneration);

        (task as any)._turnGeneration++;
        const secondWait = waitForLLMRetryDelayForTask(
            task,
            1,
            10_000,
            new Error('second failure'),
            task.getTurnGeneration()
        );
        await Promise.resolve();
        await expect(firstWait).resolves.toBe(false);

        expect(task._retryDelayPending).toBe(true);
        expect(task.skipRetryDelay()).toBe(true);
        await expect(secondWait).resolves.toBe(true);
        expect(task._retryDelayPending).toBe(false);
    });
});
