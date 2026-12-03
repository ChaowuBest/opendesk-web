import { jest } from '@jest/globals';
import { OpenAIAdapter } from '../../../main/aikernel/adapters/openai';
import { buildRequestChatContext } from '../../../main/aikernel/adapters/context.js';
import {
    AssistantMessage,
    ChatContext,
    ToolCall,
    ToolCallMessagePart,
    UserMessage
} from '../../../main/aikernel/messages.js';
import { ModelInstance } from '../../../main/utils/setting';
import type { ReasoningEffort } from '../../../main/aikernel/types/reasoning.js';

function createChatContext(): ChatContext {
    const chatContext = new ChatContext();
    chatContext.appendMessage(new UserMessage('hello'));
    return chatContext;
}

function createAdapterWithCompletionResponse(response: unknown): OpenAIAdapter {
    const adapter = new OpenAIAdapter(new ModelInstance('demo-model', 'http://127.0.0.1/v1', 'test-key', true));
    (adapter as any).client = {
        chat: {
            completions: {
                create: jest.fn(async () => response)
            }
        }
    };
    return adapter;
}

function createAdapterWithModelInstance(response: unknown, modelInstance: ModelInstance): OpenAIAdapter {
    const adapter = new OpenAIAdapter(modelInstance);
    (adapter as any).client = {
        chat: {
            completions: {
                create: jest.fn(async () => response)
            }
        }
    };
    return adapter;
}

const plainCompletionResponse = {
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
};

describe('OpenAIAdapter Gemini tool-call signatures', () => {
    test('replays client-preloaded skills as context for Google and as tool results for a gateway', async () => {
        const context = createChatContext();
        const calls = new ToolCallMessagePart();
        const skill = new ToolCall(0, 'preload_fixture', 'skill-manager-LoadSkill', '{"skillName":"fixture"}');
        skill.status = 'success';
        skill.result = 'Use the fixture instructions.';
        calls.push(skill);
        context.appendMessage(new AssistantMessage([calls]));

        for (const [endpoint, isGoogle] of [
            ['https://generativelanguage.googleapis.com/v1beta/openai/', true],
            ['https://gateway.example/v1', false]
        ] as const) {
            const adapter = createAdapterWithModelInstance(
                plainCompletionResponse,
                new ModelInstance('gemini-3.6-flash', endpoint, 'test-key', true)
            );
            await adapter.complete(buildRequestChatContext(context), false);
            const [request] = (adapter as any).client.chat.completions.create.mock.calls[0];
            expect(request.messages.map((message: { role: string }) => message.role)).toEqual(
                isGoogle ? ['user', 'assistant'] : ['user', 'assistant', 'tool']
            );
            expect(request.messages.at(-1).content).toContain(skill.result);
        }
        expect(calls.toolcalls[0]).toBe(skill);
    });

    test('uses explicit skill preload origin without depending on the call id', () => {
        const context = createChatContext();
        const calls = new ToolCallMessagePart();
        const skill = new ToolCall(0, 'local-load', 'skill-manager-LoadSkill', '{"skillName":"fixture"}');
        skill.origin = 'skill_preload';
        skill.status = 'success';
        skill.result = 'Use the fixture instructions.';
        calls.push(skill);
        context.appendMessage(new AssistantMessage([calls]));

        const restored = buildRequestChatContext(context);
        const model = new ModelInstance(
            'gemini-3.6-flash',
            'https://generativelanguage.googleapis.com/v1beta/openai/',
            'test-key',
            true
        );
        const { messages } = OpenAIAdapter.buildBudgetPayload(restored, model);
        expect(messages).toHaveLength(2);
        expect(messages.at(-1)).toEqual({
            role: 'assistant',
            content: 'Preloaded skill instructions:\n' + skill.result
        });
    });

    test('replays the original signature after merging stream fragments and restoring chat history', async () => {
        const model = new ModelInstance(
            'models/gemini-3.5-flash-lite',
            'https://generativelanguage.googleapis.com/v1beta/openai/',
            'test-key',
            true
        );
        const signature = { google: { thought_signature: 'opaque-test-signature' } };
        const initialStream = (async function* () {
            yield {
                choices: [
                    {
                        delta: {
                            tool_calls: [
                                { index: 0, id: 'call_1', function: { name: 'lookup', arguments: '{}' } },
                                { index: 1, id: 'call_2', function: { name: 'lookup', arguments: '{}' } }
                            ]
                        }
                    }
                ]
            };
            yield {
                choices: [
                    {
                        delta: { tool_calls: [{ index: 0, extra_content: signature }] },
                        finish_reason: 'tool_calls'
                    }
                ]
            };
        })();
        const adapter = createAdapterWithModelInstance(initialStream, model);
        const context = createChatContext();
        const assistant = new AssistantMessage();
        for await (const chunk of adapter.streamComplete(context, false)) {
            expect(chunk.finish_reason).not.toBe('error');
            assistant.mergeChunk(chunk.content);
        }
        const tools = assistant.content.find((part) => part.type === 'tool_call');
        expect(tools?.toolcalls).toHaveLength(2);
        for (const call of tools?.toolcalls ?? []) {
            call.status = 'success';
            call.result = 'blue';
        }
        context.appendMessage(assistant);

        const restored = buildRequestChatContext(context);
        const followupStream = (async function* () {
            yield { choices: [{ delta: { content: 'blue' }, finish_reason: 'stop' }] };
        })();
        const followup = createAdapterWithModelInstance(followupStream, model);
        for await (const chunk of followup.streamComplete(restored, false)) {
            expect(chunk.finish_reason).toBe('stop');
        }

        const [request] = (followup as any).client.chat.completions.create.mock.calls[0];
        expect(request.messages.map((message: { role: string }) => message.role)).toEqual([
            'user',
            'assistant',
            'tool',
            'tool'
        ]);
        expect(request.messages[1].tool_calls).toEqual([
            {
                id: 'call_1',
                type: 'function',
                function: { name: 'lookup', arguments: '{}' },
                extra_content: signature
            },
            { id: 'call_2', type: 'function', function: { name: 'lookup', arguments: '{}' } }
        ]);

        const otherModel = new ModelInstance(model.model_name, 'https://gateway.example/v1', 'test-key', true);
        const gateway = createAdapterWithModelInstance(plainCompletionResponse, otherModel);
        await gateway.complete(restored, false);
        const [gatewayRequest] = (gateway as any).client.chat.completions.create.mock.calls[0];
        expect(gatewayRequest.messages[1].tool_calls[0]).not.toHaveProperty('extra_content');
    });
});

describe('OpenAIAdapter Google direct reasoning parameters', () => {
    test.each<{ model: string; effort: ReasoningEffort; expected?: string }>([
        { model: 'models/gemini-3.5-flash-lite', effort: 'low', expected: 'low' },
        { model: 'models/gemini-flash-latest', effort: 'low', expected: 'low' },
        { model: 'gemini-3.5-flash-lite', effort: 'none' },
        { model: 'gemini-2.5-flash-lite', effort: 'none', expected: 'none' },
        { model: 'gemini-4-neon', effort: 'max', expected: 'xhigh' },
        { model: 'gemini-3.8-flash-tts', effort: 'high' }
    ])('sends supported effort for $model with $effort', async ({ model, effort, expected }) => {
        const instance = new ModelInstance(
            model,
            'https://generativelanguage.googleapis.com/v1beta/openai/',
            'test-key',
            true
        );
        const stream = (async function* () {
            yield { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] };
        })();
        const adapter = createAdapterWithModelInstance(stream, instance);

        for await (const chunk of adapter.streamComplete(createChatContext(), false, {}, { reasoningEffort: effort })) {
            expect(chunk.finish_reason).toBe('stop');
        }

        const [request] = (adapter as any).client.chat.completions.create.mock.calls[0];
        expect(request).not.toHaveProperty('thinking');
        if (expected === undefined) {
            expect(request).not.toHaveProperty('reasoning_effort');
        } else {
            expect(request.reasoning_effort).toBe(expected);
        }
    });

    test('preserves the reasoning fields for the same model on a third-party gateway', async () => {
        const model = new ModelInstance('gemini-3.5-flash-lite', 'https://gateway.example/v1', 'test-key', true);
        const adapter = createAdapterWithModelInstance(plainCompletionResponse, model);

        await adapter.completeText(createChatContext(), false, {}, { reasoningEffort: 'low' });

        const [request] = (adapter as any).client.chat.completions.create.mock.calls[0];
        expect(request).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'low' });
    });
});

describe('OpenAIAdapter.completeText', () => {
    test('兼容非流式请求返回 SSE data 帧的网关响应', async () => {
        const adapter = createAdapterWithCompletionResponse(
            'data:{"choices":[{"index":0,"delta":{"content":""},"finish_reason":null}]}\n\n' +
                'data:{"choices":[{"index":0,"message":{"role":"assistant","content":"问候任务"},"finish_reason":"stop"}]}\n\n' +
                'data:[DONE]\n\n'
        );

        await expect(adapter.completeText(createChatContext(), false)).resolves.toBe('问候任务');
    });

    test('透出 SSE data 帧中的网关业务错误', async () => {
        const adapter = createAdapterWithCompletionResponse(
            'data:{"answer":"trace_id|span_id|model_code入参异常","status":"ERROR_PARAMETER"}\n\n'
        );

        await expect(adapter.completeText(createChatContext(), false)).rejects.toThrow(
            'ERROR_PARAMETER: trace_id|span_id|model_code入参异常'
        );
    });
});

describe('OpenAIAdapter max_completion_tokens 优先级', () => {
    test('未传 maxCompletionTokens 时使用 ModelInstance.max_output_tokens', async () => {
        const modelInstance = new ModelInstance('demo-model', 'http://127.0.0.1/v1', 'test-key', true);
        modelInstance.max_output_tokens = 65536;
        const adapter = createAdapterWithModelInstance(plainCompletionResponse, modelInstance);

        await adapter.completeText(createChatContext(), false);

        const createFn = (adapter as any).client.chat.completions.create;
        expect(createFn).toHaveBeenCalledTimes(1);
        expect(createFn.mock.calls[0][0].max_completion_tokens).toBe(65536);
    });

    test('显式传入 maxCompletionTokens 时覆盖 ModelInstance.max_output_tokens', async () => {
        const modelInstance = new ModelInstance('demo-model', 'http://127.0.0.1/v1', 'test-key', true);
        modelInstance.max_output_tokens = 65536;
        const adapter = createAdapterWithModelInstance(plainCompletionResponse, modelInstance);

        await adapter.completeText(createChatContext(), false, {}, { maxCompletionTokens: 8192 });

        const createFn = (adapter as any).client.chat.completions.create;
        expect(createFn).toHaveBeenCalledTimes(1);
        expect(createFn.mock.calls[0][0].max_completion_tokens).toBe(8192);
    });

    test('未配置 max_output_tokens 且未传 maxCompletionTokens 时回退到默认值 16384', async () => {
        const adapter = createAdapterWithCompletionResponse(plainCompletionResponse);

        await adapter.completeText(createChatContext(), false);

        const createFn = (adapter as any).client.chat.completions.create;
        expect(createFn).toHaveBeenCalledTimes(1);
        expect(createFn.mock.calls[0][0].max_completion_tokens).toBe(16384);
    });
});

describe('summary metadata and final context budget', () => {
    test('empty choices does not trigger an implicit streaming fallback', async () => {
        const adapter = createAdapterWithCompletionResponse({
            choices: [],
            usage: { prompt_tokens: 10, completion_tokens: 0 }
        });
        const result = await adapter.completeTextWithMetadata(
            createChatContext(),
            false,
            {},
            {
                reasoningEffort: 'none',
                maxCompletionTokens: 10500,
                contextBudget: { window: 70000 }
            }
        );
        expect(result.choicesCount).toBe(0);
        const create = (adapter as any).client.chat.completions.create;
        expect(create).toHaveBeenCalledTimes(1);
        expect(create.mock.calls[0][0]).toMatchObject({ max_completion_tokens: 10500, thinking: { type: 'disabled' } });
        expect(create.mock.calls[0][1]).toMatchObject({ maxRetries: 0 });
    });

    test('keeps reasoning length, termination and usage without treating reasoning as text', async () => {
        const adapter = createAdapterWithCompletionResponse({
            choices: [{ message: { content: null, reasoning_content: 'thinking' }, finish_reason: 'length' }],
            usage: { prompt_tokens: 30, completion_tokens: 10 }
        });
        const result = await adapter.completeTextWithMetadata(createChatContext(), false);
        expect(result).toMatchObject({ text: '', reasoningLength: 8, finishReason: 'length' });
        expect(result.usage?.completion_tokens).toBe(10);
    });

    test('incomplete SSE cannot masquerade as a successful summary', async () => {
        const adapter = createAdapterWithCompletionResponse('data: {"choices":[{"delta":{"content":"partial"}}]}\n');
        expect((await adapter.completeTextWithMetadata(createChatContext(), false)).protocolError).toBe(
            'incomplete_stream'
        );
    });

    test('final tail text exceeding the budget prevents the HTTP request', async () => {
        const adapter = createAdapterWithCompletionResponse({ choices: [] });
        const stream = adapter.streamComplete(
            createChatContext(),
            false,
            { requestTailText: 'large tail '.repeat(1000) },
            {
                maxCompletionTokens: 100,
                contextBudget: { window: 1000 }
            }
        );
        await expect(stream[Symbol.asyncIterator]().next()).rejects.toThrow('context_limit');
        expect((adapter as any).client.chat.completions.create).not.toHaveBeenCalled();
    });
});

describe('OpenAIAdapter extraHeaders 透传', () => {
    test('extraHeaders 透传到请求选项', async () => {
        const adapter = createAdapterWithCompletionResponse(plainCompletionResponse);
        const createFn = (adapter as any).client.chat.completions.create;

        await adapter.completeText(createChatContext(), false, {}, { extraHeaders: { 'x-session': 'ses_abc' } });

        expect(createFn).toHaveBeenCalledTimes(1);
        const options = createFn.mock.calls[0][1];
        expect(options.headers['x-session']).toBe('ses_abc');
    });
});

describe('OpenAIAdapter.parseUsage 缓存用量', () => {
    test('解析 OpenAI 风格 prompt_tokens_details.cached_tokens', () => {
        const usage = OpenAIAdapter.parseUsage({
            prompt_tokens: 1000,
            completion_tokens: 20,
            total_tokens: 1020,
            prompt_tokens_details: { cached_tokens: 768 }
        });

        expect(usage?.prompt_tokens).toBe(1000);
        expect(usage?.cache_read_input_tokens).toBe(768);
        expect(usage?.input_tokens).toBe(232);
    });

    test('解析 DeepSeek 风格 prompt_cache_hit_tokens', () => {
        const usage = OpenAIAdapter.parseUsage({
            prompt_tokens: 1000,
            completion_tokens: 20,
            total_tokens: 1020,
            prompt_cache_hit_tokens: 512,
            prompt_cache_miss_tokens: 488
        });

        expect(usage?.cache_read_input_tokens).toBe(512);
        expect(usage?.input_tokens).toBe(488);
    });

    test('无缓存字段时保持输入为完整 prompt tokens', () => {
        const usage = OpenAIAdapter.parseUsage({
            prompt_tokens: 300,
            completion_tokens: 10,
            total_tokens: 310
        });

        expect(usage?.cache_read_input_tokens).toBe(0);
        expect(usage?.input_tokens).toBe(300);
    });

    test('显式提供 input_tokens 时不重复扣除缓存', () => {
        const usage = OpenAIAdapter.parseUsage({
            prompt_tokens: 1000,
            completion_tokens: 20,
            total_tokens: 1020,
            input_tokens: 200,
            prompt_tokens_details: { cached_tokens: 768 }
        });

        expect(usage?.cache_read_input_tokens).toBe(768);
        expect(usage?.input_tokens).toBe(200);
    });
});
