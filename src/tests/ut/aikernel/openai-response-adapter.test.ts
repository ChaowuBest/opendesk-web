import { afterEach, describe, expect, test } from '@jest/globals';
import { z } from 'zod';
import { ModelInstance } from '../../../main/utils/setting.js';
import { AssistantMessage, ChatContext, SystemMessage, UserMessage } from '../../../main/aikernel/messages.js';
import { validateCompactSummary } from '../../../main/aikernel/compaction/compact-error.js';
import { BaseTool, BaseToolset } from '../../../main/aikernel/tool.js';
import { GlobalHooks } from '../../../main/aikernel/hooks.js';
import { registerDeadloopHarness } from '../../../main/aikernel/harnesses/chat/deadloop.js';
import { collectToolCalls } from '../../../main/aikernel/task/tool-resolver.js';
import { OpenAIResponseAdapter } from '../../../main/aikernel/adapters/openai-response.js';
import { OpenAIAdapter } from '../../../main/aikernel/adapters/openai.js';
import { getContextTokensFromUsage } from '../../../main/aikernel/compaction/token-estimation.js';
import { resolveModelReasoningEfforts } from '../../../main/aikernel/adapters/model-reasoning.js';
import { AbstractPlatform, setPlatform, type PlatformFetchOptions } from '../../../platforms/base.js';

class FixedResponsePlatform extends AbstractPlatform {
    constructor(
        private readonly responseFactory: () => Response,
        readonly requests: Array<{ url: string; body: any }> = []
    ) {
        super();
    }

    getName(): string {
        return 'fixed-response-openai-response-test';
    }

    getEffectiveWorkspace(): string {
        return process.cwd();
    }

    async initPlatformHarness(): Promise<void> {}

    async fetch(input: string | URL, init?: RequestInit, options?: PlatformFetchOptions): Promise<Response> {
        const url = input instanceof URL ? input.href : input;
        this.requests.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        void options;
        return this.responseFactory();
    }
}

class WeatherTool extends BaseTool<z.ZodObject<{ city: z.ZodString }>> {
    constructor() {
        super('get_weather', 'Get weather for a city', z.object({ city: z.string() }));
    }
}

function model(name = 'gpt-6-sol', effort: '' | 'low' | 'medium' | 'high' | 'max' | 'none' = ''): ModelInstance {
    return new ModelInstance(name, 'http://127.0.0.1:9/v1', 'test-key', true, false, effort);
}

function contextWithTool(): ChatContext {
    const ctx = new ChatContext();
    ctx.appendMessage(new UserMessage('weather in Paris?'));
    const toolset = new BaseToolset('demo');
    toolset.addTool(new WeatherTool());
    ctx.toolsets.set('demo', toolset);
    return ctx;
}

function contextWithoutTool(): ChatContext {
    const ctx = new ChatContext();
    ctx.appendMessage(new UserMessage('hello'));
    return ctx;
}

function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

function sseResponse(events: unknown[]): Response {
    const payload = events.map((event) => `event: ${(event as any).type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
    return new Response(payload, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

afterEach(() => {
    setPlatform(undefined as never);
});

describe('resolveResponsesReasoningEffort', () => {
    const adapter = new OpenAIResponseAdapter(model('gpt-6-sol'));

    test('保留模型支持的 OpenDesk 档位，空档位不下发', () => {
        expect(adapter.resolveReasoningEffort('max')).toBe('max');
        expect(adapter.resolveReasoningEffort('')).toBeUndefined();
        expect(adapter.resolveReasoningEffort('high')).toBe('high');
    });

    test('两个适配器使用同一份 OpenDesk 档位能力表', () => {
        const chat = new OpenAIAdapter(model('gpt-6-sol'));
        for (const effort of ['none', 'low', 'medium', 'high', 'max'] as const) {
            expect(adapter.resolveReasoningEffort(effort)).toBe(chat.resolveReasoningEffort(effort));
        }
    });

    test('模型是否支持某档位由 model-context 决定，不支持的档位不会出现在可选列表中', () => {
        // gpt-6-astra 不支持一键关闭推理：选择器不会提供 none，因此 adapter 无需二次判断
        expect(resolveModelReasoningEfforts({ model_name: 'gpt-6-astra' })).not.toContain('none');
        expect(resolveModelReasoningEfforts({ model_name: 'gpt-6-sol' })).toContain('none');
    });
});

describe('OpenAIResponseAdapter 请求体构建', () => {
    test('图片携带详情档位，未指定时使用 auto', () => {
        const context = new ChatContext();
        const user = new UserMessage()
            .appendImageURL('https://example.com/a.png')
            .appendImageURL('https://example.com/b.png');
        const first = user.content[0];
        if (first.type === 'image_url') first.image_url.detail = 'high';
        context.appendMessage(user);
        const { input } = OpenAIResponseAdapter.buildInput(context, true, {});
        expect(input).toEqual([
            {
                role: 'user',
                content: [
                    { type: 'input_image', image_url: 'https://example.com/a.png', detail: 'high' },
                    { type: 'input_image', image_url: 'https://example.com/b.png', detail: 'auto' }
                ]
            }
        ]);
    });

    test('system 提示转为 instructions，工具定义使用平铺结构', async () => {
        const platform = new FixedResponsePlatform(() =>
            jsonResponse({
                status: 'completed',
                output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }]
            })
        );
        setPlatform(platform);

        const ctx = contextWithTool();
        const adapter = new OpenAIResponseAdapter(model('gpt-6-sol', 'max'));
        await adapter.complete(ctx, false);

        const body = platform.requests[0].body;
        expect(platform.requests[0].url).toContain('/responses');
        // 工具定义平铺：type/name/parameters，而非 chat completions 的 function 嵌套
        expect(body.tools[0]).toMatchObject({ type: 'function', name: 'demo-get_weather' });
        expect(body.tools[0].function).toBeUndefined();
        expect(body.reasoning).toEqual({ effort: 'xhigh', summary: 'auto' });
        // store=false 保证不依赖服务端会话状态
        expect(body.store).toBe(false);
        expect(body.max_output_tokens).toBeGreaterThan(0);
    });

    test('无工具时不下发 tools 字段', async () => {
        const platform = new FixedResponsePlatform(() =>
            jsonResponse({
                status: 'completed',
                output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }]
            })
        );
        setPlatform(platform);

        await new OpenAIResponseAdapter(model('gpt-4o')).completeText(contextWithoutTool(), false);

        expect(platform.requests[0].body.tools).toBeUndefined();
        expect(platform.requests[0].body.reasoning).toBeUndefined();
    });

    test.each([
        ['gpt-6-sol', '', { summary: 'auto' }],
        ['gpt-6-sol', 'none', { effort: 'none' }],
        ['gpt-6-astra', 'none', { summary: 'auto' }],
        ['unknown-model', '', undefined]
    ] as const)('请求摘要时保留模型 %s 的推理档位 %s', async (name, effort, reasoning) => {
        const platform = new FixedResponsePlatform(() =>
            sseResponse([{ type: 'response.completed', response: { status: 'completed', output: [] } }])
        );
        setPlatform(platform);
        for await (const _ of new OpenAIResponseAdapter(model(name, effort)).streamComplete(
            contextWithoutTool(),
            false
        )) {
            // 消费请求，检查实际发送的参数。
        }
        expect(platform.requests[0].body.reasoning).toEqual(reasoning);
    });

    test('服务端拒绝摘要参数时移除该参数并保留推理档位', async () => {
        const platform = new FixedResponsePlatform(() => {
            if (platform.requests.length === 1) {
                return new Response(
                    JSON.stringify({ error: { message: 'Summary unavailable', param: 'reasoning.summary' } }),
                    {
                        status: 400,
                        headers: { 'content-type': 'application/json' }
                    }
                );
            }
            return sseResponse([{ type: 'response.completed', response: { status: 'completed', output: [] } }]);
        });
        setPlatform(platform);
        const reasons = [];
        for await (const chunk of new OpenAIResponseAdapter(model('gpt-6-sol', 'high')).streamComplete(
            contextWithoutTool(),
            false
        )) {
            reasons.push(chunk.finish_reason);
        }
        expect(reasons).toEqual(['stop']);
        expect(platform.requests.map(({ body }) => body.reasoning)).toEqual([
            { effort: 'high', summary: 'auto' },
            { effort: 'high' }
        ]);
    });
});

describe('OpenAIResponseAdapter 响应解析', () => {
    test('完整响应把 output_text 与 function_call 还原成助理消息', () => {
        const parsed = OpenAIResponseAdapter.parseResponseBody({
            status: 'completed',
            usage: {
                input_tokens: 11,
                output_tokens: 7,
                total_tokens: 18,
                input_tokens_details: { cached_tokens: 3 }
            },
            output: [
                { type: 'reasoning', summary: [{ type: 'summary_text', text: 'thinking hard' }] },
                { type: 'message', content: [{ type: 'output_text', text: 'hello' }] },
                { type: 'function_call', call_id: 'call_1', name: 'demo-get_weather', arguments: '{"city":"Paris"}' }
            ]
        });

        expect(parsed.finish_reason).toBe('tool_calls');
        const parts = parsed.content.content;
        expect(parts.find((part) => part.type === 'reasoning')).toMatchObject({ content: 'thinking hard' });
        expect(parts.find((part) => part.type === 'text')).toMatchObject({ text: 'hello' });
        const toolPart: any = parts.find((part) => part.type === 'tool_call');
        expect(toolPart.toolcalls[0]).toMatchObject({
            id: 'call_1',
            tool_name: 'demo-get_weather',
            args_string: '{"city":"Paris"}'
        });
        expect(parsed.usage?.prompt_tokens).toBe(11);
        expect(parsed.usage?.cache_read_input_tokens).toBe(3);
    });

    test('usage 优先使用 input/output tokens，同时保留 total', () => {
        const usage = OpenAIResponseAdapter.parseUsage({
            input_tokens: 100,
            output_tokens: 20,
            total_tokens: 120,
            input_tokens_details: { cached_tokens: 40 }
        });
        expect(usage?.prompt_tokens).toBe(100);
        expect(usage?.completion_tokens).toBe(20);
        expect(usage?.total_tokens).toBe(120);
        expect(usage?.cache_read_input_tokens).toBe(40);
        // input_tokens 语义为「未命中缓存的输入」，与 Anthropic / Chat Completions 对齐
        expect(usage?.input_tokens).toBe(60);
    });

    test('上下文估算与 Chat Completions 对齐：缓存命中不会被重复计入', () => {
        // 同一次调用：全量输入 800k，其中 700k 命中缓存、10k 写入缓存
        const responsesUsage = OpenAIResponseAdapter.parseUsage({
            input_tokens: 800000,
            output_tokens: 1000,
            total_tokens: 801000,
            input_tokens_details: { cached_tokens: 700000, cache_write_tokens: 10000 }
        });
        const chatUsage = OpenAIAdapter.parseUsage({
            prompt_tokens: 800000,
            completion_tokens: 1000,
            total_tokens: 801000,
            prompt_tokens_details: { cached_tokens: 700000 }
        });

        expect(chatUsage?.input_tokens).toBe(100000);
        expect(responsesUsage?.input_tokens).toBe(90000);
        // 两条协议估算出的上下文必须一致且等于真实值
        expect(getContextTokensFromUsage(responsesUsage)).toBe(801000);
        expect(getContextTokensFromUsage(chatUsage)).toBe(801000); // 面向用户展示的全量输入仍包含缓存
        expect(responsesUsage?.prompt_tokens).toBe(800000);
        expect(responsesUsage?.cache_read_input_tokens).toBe(700000);
        expect(responsesUsage?.cache_creation_input_tokens).toBe(10000);
    });

    test('缓存字段缺失时不产生负数输入', () => {
        const usage = OpenAIResponseAdapter.parseUsage({
            input_tokens: 100,
            output_tokens: 20,
            input_tokens_details: { cached_tokens: 500 }
        });
        expect(usage?.input_tokens).toBe(0);
    });

    test('无法识别的 usage 返回 undefined 而不是伪造 0', () => {
        expect(OpenAIResponseAdapter.parseUsage({})).toBeUndefined();
        expect(OpenAIResponseAdapter.parseUsage(null)).toBeUndefined();
    });

    // 兼容网关常省略 status；只要没有 error 且带了可解析 output，就应按成功处理，
    // 否则内容完整的一次响应会被误判成协议错误。
    test('省略 status 的兼容网关响应按成功处理', () => {
        const parsed = OpenAIResponseAdapter.parseResponseBody({
            output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hello' }] }],
            usage: { input_tokens: 10, output_tokens: 2 }
        });
        expect(parsed.finish_reason).toBe('stop');
        expect(parsed.content.content.map((part) => part.type)).toEqual(['text']);
        expect(parsed.content.content.find((part) => part.type === 'text')).toMatchObject({ text: 'hello' });
    });

    test('省略 status 时仍记录加密推理回放', () => {
        const parsed = OpenAIResponseAdapter.parseResponseBody(
            {
                output: [
                    { type: 'reasoning', id: 'rs_1', encrypted_content: 'opaque', summary: [] },
                    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hi' }] }
                ]
            },
            'scope-1'
        );
        expect(parsed.content.content[0].responsesRound).toMatchObject({ scope: 'scope-1' });
    });

    test('输出被 max_output_tokens 截断时 finishReason 对齐 Chat Completions 的 length', () => {
        // incomplete 在助理消息层面仍视为正常结束，截断细节走 completionFinishReason
        expect(OpenAIResponseAdapter.finishReason({ status: 'incomplete' }, false)).toBe('error');
        expect(
            OpenAIResponseAdapter.completionFinishReason({
                status: 'incomplete',
                incomplete_details: { reason: 'max_output_tokens' }
            })
        ).toBe('length');
        expect(OpenAIResponseAdapter.completionFinishReason({ status: 'completed' })).toBe('completed');
        // failed 走错误分支
        expect(OpenAIResponseAdapter.finishReason({ status: 'failed' }, false)).toBe('error');
    });
});

describe('OpenAIResponseAdapter 流式解析', () => {
    test('网关未返回最终 output 时仍拼接文本、思考摘要与工具参数增量', async () => {
        const platform = new FixedResponsePlatform(() =>
            sseResponse([
                { type: 'response.reasoning_summary_text.delta', delta: 'let me think' },
                { type: 'response.output_text.delta', delta: 'Hello' },
                {
                    type: 'response.output_item.added',
                    item: { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'demo-get_weather' }
                },
                { type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '{"city":' },
                { type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '"Paris"}' },
                { type: 'response.function_call_arguments.done', item_id: 'fc_1', arguments: '{"city":"Paris"}' },
                {
                    type: 'response.completed',
                    response: {
                        status: 'completed',
                        usage: { input_tokens: 9, output_tokens: 5, total_tokens: 14 }
                    }
                }
            ])
        );
        setPlatform(platform);

        const merged = new AssistantMessage([]);
        let finishReason: string | null = null;
        let usage: any;
        for await (const chunk of new OpenAIResponseAdapter(model('gpt-6-sol', 'medium')).streamComplete(
            contextWithTool(),
            false
        )) {
            merged.mergeChunk(chunk.content);
            if (chunk.finish_reason) finishReason = chunk.finish_reason;
            if (chunk.usage) usage = chunk.usage;
        }

        expect(merged.content.find((part) => part.type === 'reasoning')).toMatchObject({ content: 'let me think' });
        expect(merged.content.find((part) => part.type === 'text')).toMatchObject({ text: 'Hello' });
        const toolPart: any = merged.content.find((part) => part.type === 'tool_call');
        expect(toolPart.toolcalls).toHaveLength(1);
        expect(toolPart.toolcalls[0]).toMatchObject({
            id: 'call_1',
            tool_name: 'demo-get_weather',
            args_string: '{"city":"Paris"}'
        });
        expect(finishReason).toBe('tool_calls');
        expect(usage?.prompt_tokens).toBe(9);

        // 请求体同时带 tools 与 reasoning，这是 Chat Completions 在 GPT-5.6+ 上做不到的
        expect(platform.requests[0].body.tools).toBeDefined();
        expect(platform.requests[0].body.reasoning).toEqual({ effort: 'medium', summary: 'auto' });
    });

    test('response.failed 事件转为可展示的流式错误', async () => {
        const platform = new FixedResponsePlatform(() =>
            sseResponse([{ type: 'response.failed', response: { status: 'failed', error: { message: 'boom' } } }])
        );
        setPlatform(platform);

        const chunks: any[] = [];
        for await (const chunk of new OpenAIResponseAdapter(model()).streamComplete(contextWithoutTool(), false)) {
            chunks.push(chunk);
        }
        const errorPart = chunks.flatMap((chunk) => chunk.content.content).find((part) => part.type === 'error');
        expect(errorPart?.message).toContain('boom');
    });

    test('preserves structured Responses errors from terminal stream events', async () => {
        setPlatform(
            new FixedResponsePlatform(() =>
                sseResponse([
                    {
                        type: 'response.failed',
                        response: { status: 'failed', error: { code: 'rate_limit_exceeded', message: 'Limit' } }
                    }
                ])
            )
        );
        const stream = new OpenAIResponseAdapter(model()).streamComplete(contextWithoutTool());
        const response = await stream[Symbol.asyncIterator]().next();
        expect(response.value?.request_error?.metadata).toMatchObject({
            provider: 'openai-response',
            code: 'rate_limit_exceeded',
            message: 'Limit'
        });
    });
});

const call = (id: string, args = '{}') => ({
    type: 'function_call',
    id: `fc_${id}`,
    call_id: `call_${id}`,
    name: `tool_${id}`,
    arguments: args
});

async function readStream(events: unknown[]) {
    setPlatform(new FixedResponsePlatform(() => sseResponse(events)));
    const chunks = [];
    for await (const chunk of new OpenAIResponseAdapter(model()).streamComplete(contextWithoutTool(), false)) {
        chunks.push(chunk);
    }
    return { parts: chunks.flatMap((chunk) => chunk.content.content), finish: chunks.at(-1)?.finish_reason };
}

describe('Responses 协议边界', () => {
    test('流式摘要从 done 和终态补齐，已显示的增量不会重复', async () => {
        const item = { type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: '完整摘要' }] };
        const finalOnly = { type: 'reasoning', id: 'rs_2', summary: [{ type: 'summary_text', text: '终态摘要' }] };
        const { parts, finish } = await readStream([
            { type: 'response.reasoning_summary_text.delta', item_id: 'rs_1', summary_index: 0, delta: '完整' },
            { type: 'response.reasoning_summary_text.done', item_id: 'rs_1', summary_index: 0, text: '完整摘要' },
            { type: 'response.output_item.done', item },
            { type: 'response.completed', response: { status: 'completed', output: [item, finalOnly] } }
        ]);
        expect(finish).toBe('stop');
        expect(parts.flatMap((part) => (part.type === 'reasoning' ? [part.content] : []))).toEqual([
            '完整',
            '摘要',
            '终态摘要'
        ]);
    });

    test('无状态回放不伪造 reasoning item，保留 assistant 文本及调用关联', () => {
        const context = new ChatContext();
        context.system_prompt = new SystemMessage('sys');
        const { content: message } = OpenAIResponseAdapter.parseResponseBody({
            status: 'completed',
            output: [
                { type: 'reasoning', summary: [{ type: 'summary_text', text: 'summary' }] },
                { type: 'message', content: [{ type: 'output_text', text: 'answer' }] },
                { type: 'function_call', call_id: 'c', name: 't', arguments: '{}' }
            ]
        });
        const callPart = message.content.find((part) => part.type === 'tool_call')!;
        callPart.toolcalls[0].result = 'ok';
        callPart.toolcalls[0].status = 'success';
        context.appendMessage(message);
        expect(OpenAIResponseAdapter.buildInput(context, false, {})).toEqual({
            instructions: 'sys',
            input: [
                { role: 'assistant', content: '<think>summary</think>answer' },
                { type: 'function_call', call_id: 'c', name: 't', arguments: '{}' },
                { type: 'function_call_output', call_id: 'c', output: 'ok' }
            ]
        });
    });

    test('普通响应及流均展示 refusal', async () => {
        setPlatform(
            new FixedResponsePlatform(() =>
                jsonResponse({
                    status: 'completed',
                    output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }]
                })
            )
        );
        expect(await new OpenAIResponseAdapter(model()).completeText(contextWithoutTool())).toBe('no');
        expect(
            (
                await readStream([
                    { type: 'response.refusal.delta', delta: 'no' },
                    { type: 'response.completed', response: { status: 'completed' } }
                ])
            ).parts
        ).toContainEqual(expect.objectContaining({ text: 'no' }));
    });

    test('交错调用按 item 匹配，done 快照只补一次完整参数', async () => {
        const { parts, finish } = await readStream([
            ...['a', 'b'].map((id, output_index) => ({
                type: 'response.output_item.added',
                output_index,
                item: call(id, '')
            })),
            { type: 'response.function_call_arguments.delta', item_id: 'fc_b', delta: '{' },
            ...['b', 'a'].map((id) => ({
                type: 'response.function_call_arguments.done',
                item_id: `fc_${id}`,
                arguments: `{"${id}":1}`
            })),
            { type: 'response.completed', response: { status: 'completed' } }
        ]);
        expect(finish).toBe('tool_calls');
        expect(parts.flatMap((p) => (p.type === 'tool_call' ? p.toolcalls : []))).toMatchObject([
            { id: 'call_a', index: 0, args_string: '{"a":1}' },
            { id: 'call_b', index: 1, args_string: '{"b":1}' }
        ]);
    });

    test('最终 output 决定流式工具调用集合和顺序', async () => {
        const { parts, finish } = await readStream([
            { type: 'response.output_item.added', output_index: 0, item: call('discarded', '') },
            { type: 'response.output_item.added', output_index: 1, item: call('b', '') },
            { type: 'response.completed', response: { status: 'completed', output: [call('a'), call('b')] } }
        ]);
        expect(finish).toBe('tool_calls');
        expect(parts.flatMap((p) => (p.type === 'tool_call' ? p.toolcalls : []))).toMatchObject([
            { id: 'call_a', index: 0 },
            { id: 'call_b', index: 1 }
        ]);
    });

    // 与 Chat Completions 对齐：兼容网关的终态快照不可靠时，不能静默丢掉已收到的调用，
    // 否则会出现「模型以为调用了、实际没执行」。
    test('终态 output 为空数组时保留增量阶段已完成的工具调用', async () => {
        const { parts, finish } = await readStream([
            { type: 'response.output_item.added', output_index: 0, item: call('a') },
            { type: 'response.function_call_arguments.delta', item_id: 'fc_a', delta: '{"city":' },
            { type: 'response.function_call_arguments.delta', item_id: 'fc_a', delta: '"Paris"}' },
            { type: 'response.function_call_arguments.done', item_id: 'fc_a', arguments: '{"city":"Paris"}' },
            { type: 'response.completed', response: { status: 'completed', output: [] } }
        ]);
        expect(finish).toBe('tool_calls');
        expect(parts.flatMap((p) => (p.type === 'tool_call' ? p.toolcalls : []))).toMatchObject([
            { id: 'call_a', tool_name: 'tool_a', args_string: '{"city":"Paris"}' }
        ]);
    });

    test('终态快照省略 id 时沿用增量阶段已建立的调用', async () => {
        const { parts, finish } = await readStream([
            { type: 'response.output_item.added', output_index: 0, item: call('a') },
            { type: 'response.function_call_arguments.delta', item_id: 'fc_a', delta: '{"n":1}' },
            {
                type: 'response.completed',
                response: {
                    status: 'completed',
                    output: [{ type: 'function_call', call_id: 'call_a', name: 'tool_a', arguments: '{"n":1}' }]
                }
            }
        ]);
        expect(finish).toBe('tool_calls');
        expect(parts.flatMap((p) => (p.type === 'tool_call' ? p.toolcalls : []))).toMatchObject([
            { id: 'call_a', tool_name: 'tool_a', args_string: '{"n":1}' }
        ]);
    });

    test('参数增量先于 output_item.added 到达时仍能收口', async () => {
        const { parts, finish } = await readStream([
            { type: 'response.function_call_arguments.delta', item_id: 'fc_a', delta: '{"n":2}' },
            { type: 'response.output_item.added', output_index: 0, item: call('a') },
            { type: 'response.completed', response: { status: 'completed', output: [call('a', '{"n":2}')] } }
        ]);
        expect(finish).toBe('tool_calls');
        expect(parts.flatMap((p) => (p.type === 'tool_call' ? p.toolcalls : []))).toMatchObject([
            { id: 'call_a', tool_name: 'tool_a', args_string: '{"n":2}' }
        ]);
    });

    test.each(['incomplete', 'EOF'])('终态 %s 不提交待执行工具', async (status) => {
        const { parts, finish } = await readStream([
            { type: 'response.output_item.added', item: call('a') },
            ...(status === 'EOF' ? [] : [{ type: 'response.incomplete', response: { status } }])
        ]);
        expect(finish).toBe('error');
        expect(parts.some((p) => p.type === 'tool_call')).toBe(false);
    });

    test('非流式截断也不暴露调用', () => {
        const result = OpenAIResponseAdapter.parseResponseBody({ status: 'incomplete', output: [call('a')] });
        expect(result.finish_reason).toBe('error');
        expect(result.content.content.some((p) => p.type === 'tool_call')).toBe(false);
    });

    test('HTTP 200 中的 failed 不能通过 verify 或文本补全', async () => {
        setPlatform(
            new FixedResponsePlatform(() => jsonResponse({ status: 'failed', error: { message: 'boom' }, output: [] }))
        );
        const adapter = new OpenAIResponseAdapter(model());
        await expect(adapter.verify()).rejects.toThrow('boom');
        await expect(adapter.completeText(contextWithoutTool())).rejects.toThrow('boom');
    });
});

test.each([false, true])('加密推理可在工具结果前续轮，不泄漏到聊天投影或其他模型 (stream=%s)', async (stream) => {
    const reasoning = { type: 'reasoning', id: 'rs_a', summary: [], encrypted_content: 'opaque-test' };
    const body = { status: 'completed', output: [reasoning, call('a')] };
    const platform: FixedResponsePlatform = new FixedResponsePlatform(() =>
        stream && platform.requests.length === 1
            ? sseResponse([{ type: 'response.completed', response: body }])
            : jsonResponse(body)
    );
    setPlatform(platform);
    const adapter = new OpenAIResponseAdapter(model());
    const ctx = contextWithTool();
    const message = new AssistantMessage([]);
    if (stream) {
        for await (const chunk of adapter.streamComplete(ctx, false)) message.mergeChunk(chunk.content);
    } else message.mergeChunk((await adapter.complete(ctx, false)).content);
    ctx.appendMessage(message);
    await adapter.complete(ctx, false);
    expect(platform.requests[0].body.include).toContain('reasoning.encrypted_content');
    expect(platform.requests[1].body.input.slice(-3)).toEqual([
        reasoning,
        expect.objectContaining({ type: 'function_call' }),
        expect.objectContaining({ type: 'function_call_output' })
    ]);
    expect(JSON.stringify(message.toOpenAIMessages())).not.toContain('opaque-test');
    expect(JSON.stringify(message.toRenderJSON())).not.toContain('opaque-test');
    await new OpenAIResponseAdapter(model('different')).complete(ctx, false);
    expect(JSON.stringify(platform.requests[2].body.input)).not.toContain('opaque-test');
});

const commentary = {
    type: 'message',
    role: 'assistant',
    id: 'msg_1',
    status: 'completed',
    phase: 'commentary',
    content: [{ type: 'output_text', text: 'Checking.', annotations: [] }]
};
const finalAnswer = {
    ...commentary,
    id: 'msg_2',
    phase: 'final_answer',
    content: [{ type: 'output_text', text: 'Done.', annotations: [] }]
};
const opaqueReasoning = { type: 'reasoning', id: 'rs_1', encrypted_content: 'opaque', summary: [] };

// TailCard 只属于产生它的那一次请求：后续请求只带当前这一份，历史里的旧 TailCard 不再回放。
test('previous request tail is not replayed, only the current one is sent', async () => {
    const platform = new FixedResponsePlatform(() => jsonResponse({ status: 'completed', output: [opaqueReasoning] }));
    setPlatform(platform);
    const adapter = new OpenAIResponseAdapter(model());
    const context = contextWithoutTool();
    context.appendMessage((await adapter.complete(context, false, { requestTailText: 'old tail' })).content);
    await adapter.complete(context, false, { requestTailText: 'new tail' });
    const sent = JSON.stringify(platform.requests[1].body.input);
    expect(sent).not.toContain('old tail');
    expect(sent).toContain('new tail');
    // 历史只回放原生 output（加密推理），不插入旧 tail；当前 tail 作为最后一条 user 消息
    expect(platform.requests[1].body.input.slice(-2)).toEqual([
        opaqueReasoning,
        { role: 'user', content: [{ type: 'input_text', text: 'new tail' }] }
    ]);
});

test.each([false, true])('GPT-6.2 keeps TailCards outside the replay prefix (stream=%s)', async (stream) => {
    const output = [opaqueReasoning, finalAnswer];
    const response = { status: 'completed', output };
    const platform = new FixedResponsePlatform(() =>
        stream && platform.requests.length === 1
            ? sseResponse([{ type: 'response.completed', response }])
            : jsonResponse(response)
    );
    setPlatform(platform);
    const adapter = new OpenAIResponseAdapter(model('gpt-6.2-sol'));
    const context = contextWithoutTool();
    context.system_prompt = new SystemMessage('stable system prompt');
    const round = new AssistantMessage();
    if (stream) {
        for await (const chunk of adapter.streamComplete(context, false, { requestTailText: 'old tail' })) {
            round.mergeChunk(chunk.content);
        }
    } else round.mergeChunk((await adapter.complete(context, false, { requestTailText: 'old tail' })).content);
    context.appendMessage(AssistantMessage.assign(JSON.parse(JSON.stringify(round))));
    await adapter.complete(context, false, { requestTailText: 'new tail' });

    const [first, second] = platform.requests.map(({ body }) => body);
    expect(first.input[0]).toEqual({ role: 'developer', content: 'stable system prompt' });
    expect(first.instructions).toBe('old tail');
    expect(second.instructions).toBe('new tail');
    expect(second.input).toEqual([...first.input, ...output]);
    expect(JSON.stringify(second)).not.toContain('old tail');
});

test('replays encrypted history only under the original credentials', async () => {
    const platform = new FixedResponsePlatform(() => jsonResponse({ status: 'completed', output: [opaqueReasoning] }));
    setPlatform(platform);
    const context = contextWithoutTool();
    const first = model();
    const second = model();
    second.api_key = 'other-account-key';
    const round = (await new OpenAIResponseAdapter(first).complete(context, false)).content;
    const saved = JSON.stringify(round);
    expect(saved).not.toContain(first.api_key);
    context.appendMessage(AssistantMessage.assign(JSON.parse(saved)));
    await new OpenAIResponseAdapter(second).complete(context, false);
    expect(platform.requests[1].body.input).not.toContainEqual(opaqueReasoning);
    await new OpenAIResponseAdapter(first).complete(context, false);
    expect(platform.requests[2].body.input).toContainEqual(opaqueReasoning);
});

test('scopes replay to the request account without depending on tracing identifiers', async () => {
    const platform = new FixedResponsePlatform(() => jsonResponse({ status: 'completed', output: [opaqueReasoning] }));
    setPlatform(platform);
    const context = contextWithoutTool();
    const adapter = new OpenAIResponseAdapter(model());
    const options = (organization: string, span_id: string) => ({
        extraHeaders: { 'OpenAI-Organization': organization, span_id }
    });
    context.appendMessage((await adapter.complete(context, false, {}, options('first', '1'))).content);
    await adapter.complete(context, false, {}, options('second', '1'));
    await adapter.complete(context, false, {}, options('first', '2'));
    expect(platform.requests[1].body.input).not.toContainEqual(opaqueReasoning);
    expect(platform.requests[2].body.input).toContainEqual(opaqueReasoning);
});

// 换模型/换 key 后密文不可用，但可见思考摘要仍要回放，否则模型会丢失此前推理依据。
// 这里直接构造带 summary 的历史，避免依赖真实服务端是否返回摘要。
test('keeps the visible reasoning summary when the replay scope changes', async () => {
    const reasoningWithSummary = {
        type: 'reasoning',
        id: 'rs_sum',
        encrypted_content: 'opaque-sum',
        summary: [{ type: 'summary_text', text: '先算 17 减 8' }]
    };
    const platform = new FixedResponsePlatform(() =>
        jsonResponse({ status: 'completed', output: [reasoningWithSummary] })
    );
    setPlatform(platform);
    const context = contextWithoutTool();
    const first = model();
    const second = model();
    second.api_key = 'other-account-key';
    const round = (await new OpenAIResponseAdapter(first).complete(context, false)).content;
    context.appendMessage(AssistantMessage.assign(JSON.parse(JSON.stringify(round))));
    await new OpenAIResponseAdapter(second).complete(context, false);

    const sent = JSON.stringify(platform.requests[1].body.input);
    // 密文不跨 scope 回放
    expect(sent).not.toContain('opaque-sum');
    // 但可见摘要以文本形式保留下来
    expect(sent).toContain('先算 17 减 8');
});

test.each(['max_output_tokens', 'content_filter'])('reports an empty incomplete response for %s', async (reason) => {
    const body = { status: 'incomplete', incomplete_details: { reason }, output: [] };
    const result = await readStream([{ type: 'response.incomplete', response: body }]);
    expect(result.finish).toBe('error');
    expect(result.parts).toContainEqual(expect.objectContaining({ type: 'error' }));
    setPlatform(new FixedResponsePlatform(() => jsonResponse(body)));
    await expect(new OpenAIResponseAdapter(model()).completeText(contextWithoutTool())).rejects.toThrow();
});

test.each([false, true])('enforces ordinary tool guards on confirmed calls (duplicate=%s)', async (duplicate) => {
    registerDeadloopHarness();
    const calls = Array.from({ length: 12 }, (_, index) => ({
        ...call(String(index), JSON.stringify({ city: duplicate ? 'same' : index })),
        name: 'demo-get_weather'
    }));
    setPlatform(
        new FixedResponsePlatform(() =>
            sseResponse([
                {
                    type: 'response.completed',
                    response: { status: 'completed', output: calls }
                }
            ])
        )
    );
    const assistantMessage = new AssistantMessage();
    for await (const chunk of new OpenAIResponseAdapter(model()).streamComplete(contextWithTool(), false)) {
        const incoming = collectToolCalls(chunk.content);
        const feedback = await GlobalHooks.checkBeforeToolcallChunkMerge({
            task: { task_id: 'responses-review' } as never,
            assistantMessage,
            chunkHasNewToolCall: incoming.length > 0,
            requestToolCalls: collectToolCalls(assistantMessage),
            confirmedToolCalls: chunk.confirmedToolCalls ? incoming : undefined
        });
        if (feedback.operation === 'reject') break;
        assistantMessage.mergeChunk(chunk.content);
    }
    expect(collectToolCalls(assistantMessage)).toHaveLength(duplicate ? 1 : 10);
});

test('basic Responses and Chat Completions preserve the same reply, tool call, and tool result', async () => {
    const tool = call('parity', '{"city":"Paris"}');
    const responsesBody = {
        status: 'completed',
        output: [
            {
                type: 'message',
                role: 'assistant',
                id: 'msg_parity',
                status: 'completed',
                content: [{ type: 'output_text', text: 'Checking.', annotations: [] }]
            },
            tool
        ]
    };
    const chatBody = {
        choices: [
            {
                finish_reason: 'tool_calls',
                message: {
                    role: 'assistant',
                    content: 'Checking.',
                    tool_calls: [
                        { id: tool.call_id, type: 'function', function: { name: tool.name, arguments: tool.arguments } }
                    ]
                }
            }
        ]
    };
    const platform: FixedResponsePlatform = new FixedResponsePlatform(() =>
        jsonResponse(platform.requests.at(-1)?.url.endsWith('/responses') ? responsesBody : chatBody)
    );
    setPlatform(platform);
    const ctx = contextWithTool();
    ctx.system_prompt = new SystemMessage('Use the supplied tool');
    ctx.appendMessage(new UserMessage('See this').appendImageURL('https://example.test/photo.png'));
    const responses = new OpenAIResponseAdapter(model('gpt-4o'));
    const chat = new OpenAIAdapter(model('gpt-4o'));
    const a = await chat.complete(ctx);
    const b = await responses.complete(ctx, true, { requestTailText: 'current hint' }, { reasoningEffort: 'none' });
    expect(b.finish_reason).toBe(a.finish_reason);
    const toolFields = ({ id, tool_name, args_string, status }: ReturnType<typeof collectToolCalls>[number]) => ({
        id,
        tool_name,
        args_string,
        status
    });
    expect(collectToolCalls(b.content).map(toolFields)).toEqual(collectToolCalls(a.content).map(toolFields));
    expect(b.content.content.find((part) => part.type === 'text')).toMatchObject({ text: 'Checking.' });
    expect(platform.requests[1].body).not.toHaveProperty('reasoning');
    expect(platform.requests[1].body).not.toHaveProperty('include');
    expect(platform.requests[1].body.input).toContainEqual(
        expect.objectContaining({
            content: expect.arrayContaining([
                { type: 'input_image', image_url: 'https://example.test/photo.png', detail: 'auto' }
            ])
        })
    );
    const callResult = collectToolCalls(b.content)[0];
    callResult.status = 'success';
    callResult.result = 'Sunny';
    ctx.appendMessage(b.content);
    await responses.complete(ctx, true, { requestTailText: 'new hint' });
    expect(JSON.stringify(platform.requests[2].body.input)).not.toContain('current hint');
    expect(platform.requests[2].body.input).toContainEqual({
        type: 'function_call_output',
        call_id: tool.call_id,
        output: 'Sunny'
    });
});

test('streams literal text and legacy think tags through the same merge path', async () => {
    const deltas = ['<thi', 'nk>hidden', '</think>', 'visible'];
    setPlatform(
        new FixedResponsePlatform(() =>
            sseResponse([
                ...deltas.map((delta) => ({ type: 'response.output_text.delta', delta })),
                { type: 'response.completed', response: { status: 'completed' } }
            ])
        )
    );
    const expected = new AssistantMessage();
    for (const content of deltas) {
        expected.mergeChunk(OpenAIAdapter.parseResponse({ choices: [{ delta: { content } }] }).content);
    }
    const actual = new AssistantMessage();
    for await (const chunk of new OpenAIResponseAdapter(model('gpt-4o')).streamComplete(contextWithoutTool(), false)) {
        actual.mergeChunk(chunk.content);
    }
    const visibleParts = (message: AssistantMessage) =>
        message.content.map((part) => ({
            type: part.type,
            text: part.type === 'text' ? part.text : part.type === 'reasoning' ? part.content : undefined
        }));
    expect(visibleParts(actual)).toEqual(visibleParts(expected));
});

test.each([false, true])('preserves ordered native items across persistence and rounds (stream=%s)', async (stream) => {
    const output = [commentary, opaqueReasoning, finalAnswer];
    const body = { status: 'completed', output };
    const platform: FixedResponsePlatform = new FixedResponsePlatform(() =>
        stream && platform.requests.length === 1
            ? sseResponse([
                  { type: 'response.output_text.delta', delta: 'Checking.' },
                  { type: 'response.output_text.delta', delta: 'Done.' },
                  { type: 'response.completed', response: body }
              ])
            : jsonResponse(body)
    );
    setPlatform(platform);
    const adapter = new OpenAIResponseAdapter(model());
    const ctx = contextWithoutTool();
    const assistant = new AssistantMessage();
    assistant.appendText('earlier round');
    assistant.beginCompletionRound(false);
    if (stream) {
        for await (const chunk of adapter.streamComplete(ctx)) assistant.mergeChunk(chunk.content);
    } else assistant.mergeChunk((await adapter.complete(ctx)).content);
    const restored = AssistantMessage.assign(JSON.parse(JSON.stringify(assistant)));
    ctx.appendMessage(restored);
    await adapter.complete(ctx);
    expect(platform.requests[1].body.input.slice(-3)).toEqual(output);
    expect(restored.content.filter((part) => part.type === 'reasoning')).toHaveLength(0);
    expect(JSON.stringify(restored.toRenderJSON())).not.toContain('opaque');
});

test('replays a completed reasoning-only turn without a summary', async () => {
    const platform = new FixedResponsePlatform(() => jsonResponse({ status: 'completed', output: [opaqueReasoning] }));
    setPlatform(platform);
    const adapter = new OpenAIResponseAdapter(model());
    const ctx = contextWithoutTool();
    ctx.appendMessage((await adapter.complete(ctx)).content);
    await adapter.complete(ctx);
    expect(platform.requests[1].body.input.at(-1)).toEqual(opaqueReasoning);
});

test('keeps native tool items ordered and attaches results only after the round', () => {
    const tool = call('a');
    const output = [commentary, tool, opaqueReasoning];
    const scope = 'scope';
    const { content: message } = OpenAIResponseAdapter.parseResponseBody({ status: 'completed', output }, scope);
    const part = message.content.find((entry) => entry.type === 'tool_call')!;
    part.toolcalls[0].result = 'tool result';
    part.toolcalls[0].status = 'success';
    const ctx = contextWithoutTool();
    ctx.appendMessage(message);
    expect(OpenAIResponseAdapter.buildInput(ctx, false, {}, scope).input.slice(1)).toEqual([
        ...output,
        { type: 'function_call_output', call_id: tool.call_id, output: 'tool result' }
    ]);

    const startPartIndex = message.content.indexOf(part);
    const options = { assistantReplayByMessageId: new Map([[message.message_id, { startPartIndex }]]) };
    expect(OpenAIResponseAdapter.buildInput(ctx, false, options, scope).input.slice(1)).toEqual([
        { type: 'function_call', call_id: tool.call_id, name: tool.name, arguments: tool.arguments },
        { type: 'function_call_output', call_id: tool.call_id, output: 'tool result' }
    ]);

    message.content.splice(startPartIndex, 1);
    message.beginCompletionRound(false);
    message.appendText('retry text');
    expect(OpenAIResponseAdapter.buildInput(ctx, false, {}, scope).input.slice(1)).toEqual([
        { role: 'assistant', content: 'Checking.retry text' }
    ]);
});

test.each([
    {
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'Cannot summarize.' }] }]
    },
    { status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: [finalAnswer] }
])('rejects refusal and filtered partial output as compaction summaries', async (body) => {
    setPlatform(new FixedResponsePlatform(() => jsonResponse(body)));
    const result = await new OpenAIResponseAdapter(model()).completeTextWithMetadata(contextWithoutTool());
    expect(() => validateCompactSummary(result)).toThrow('protocol_error');
});
test('terminal partial tool snapshot retains id, name and arguments from the stream', async () => {
    const { parts, finish } = await readStream([
        { type: 'response.output_item.added', output_index: 0, item: call('a') },
        { type: 'response.function_call_arguments.done', item_id: 'fc_a', arguments: '{"n":1}' },
        {
            type: 'response.completed',
            response: { status: 'completed', output: [{ type: 'function_call', id: 'fc_a' }] }
        }
    ]);
    expect(finish).toBe('tool_calls');
    expect(parts.flatMap((p) => (p.type === 'tool_call' ? p.toolcalls : []))).toMatchObject([
        { id: 'call_a', tool_name: 'tool_a', args_string: '{"n":1}' }
    ]);
});

test('terminal call without arguments retains the confirmed arguments', async () => {
    const { arguments: _args, ...partial } = call('a');
    const { parts } = await readStream([
        { type: 'response.output_item.added', output_index: 0, item: call('a') },
        { type: 'response.function_call_arguments.done', item_id: 'fc_a', arguments: '{"n":1}' },
        { type: 'response.completed', response: { status: 'completed', output: [partial] } }
    ]);
    expect(parts.flatMap((p) => (p.type === 'tool_call' ? p.toolcalls : []))).toMatchObject([
        { args_string: '{"n":1}' }
    ]);
});

test('an incomplete terminal event without payload status never dispatches tools', async () => {
    const { parts, finish } = await readStream([
        {
            type: 'response.incomplete',
            response: { incomplete_details: { reason: 'max_output_tokens' }, output: [call('a')] }
        }
    ]);
    expect({ finish, calls: parts.filter((p) => p.type === 'tool_call').length }).toEqual({
        finish: 'error',
        calls: 0
    });
});

test('total-only usage preserves the context token estimate', () => {
    expect(getContextTokensFromUsage(OpenAIResponseAdapter.parseUsage({ total_tokens: 120 }))).toBe(120);
});

test('summary-only gateway history survives an account switch', async () => {
    const reasoning = {
        type: 'reasoning',
        id: 'rs_summary_only',
        summary: [{ type: 'summary_text', text: 'visible-but-unencrypted' }]
    };
    const platform = new FixedResponsePlatform(() =>
        jsonResponse({ status: 'completed', output: [reasoning, finalAnswer] })
    );
    setPlatform(platform);
    const context = contextWithoutTool();
    context.appendMessage((await new OpenAIResponseAdapter(model()).complete(context, false)).content);
    const second = model();
    second.api_key = 'other-account-key';
    await new OpenAIResponseAdapter(second).complete(context, false);
    expect(JSON.stringify(platform.requests[1].body.input)).toContain('visible-but-unencrypted');
});

test('empty snapshot does not confirm a tool seen only in output_item.added', async () => {
    const { parts } = await readStream([
        { type: 'response.output_item.added', output_index: 0, item: call('a') },
        { type: 'response.completed', response: { status: 'completed', output: [] } }
    ]);
    expect(parts.filter((p) => p.type === 'tool_call')).toHaveLength(0);
});

test('missing call_id is never copied from another item with the same tool name', async () => {
    const { parts } = await readStream([
        { type: 'response.output_item.done', output_index: 0, item: call('a') },
        {
            type: 'response.output_item.done',
            output_index: 1,
            item: { type: 'function_call', id: 'fc_b', name: 'tool_a', arguments: '{"n":2}' }
        },
        { type: 'response.completed', response: { status: 'completed', output: [] } }
    ]);
    const calls = parts.flatMap((p) => (p.type === 'tool_call' ? p.toolcalls : []));
    expect(calls.map((c) => c.id)).toEqual(['call_a']);
});

test('stream events can join a call by output_index when its item ID was omitted', async () => {
    const { id: _id, ...added } = call('a');
    const { parts, finish } = await readStream([
        { type: 'response.output_item.added', output_index: 0, item: added },
        { type: 'response.function_call_arguments.done', output_index: 0, item_id: 'fc_a', arguments: '{"n":1}' },
        { type: 'response.completed', response: { output: [] } }
    ]);
    expect(finish).toBe('tool_calls');
    expect(parts.flatMap((p) => (p.type === 'tool_call' ? p.toolcalls : []))).toMatchObject([
        { id: 'call_a', args_string: '{"n":1}' }
    ]);
});

test('a terminal snapshot explicitly marking a tool incomplete overrides argument completion', async () => {
    const { parts } = await readStream([
        { type: 'response.output_item.added', output_index: 0, item: call('a') },
        { type: 'response.function_call_arguments.done', item_id: 'fc_a', arguments: '{}' },
        { type: 'response.completed', response: { output: [{ ...call('a'), status: 'incomplete' }] } }
    ]);
    expect(parts.some((p) => p.type === 'tool_call')).toBe(false);
});

test('a non-streaming response with an incomplete tool identity is a protocol error', () => {
    const response = OpenAIResponseAdapter.parseResponseBody({
        output: [{ type: 'function_call', name: 'tool_a', arguments: '{}' }]
    });
    expect(response.finish_reason).toBe('error');
    expect(response.content.content.some((part) => part.type === 'tool_call')).toBe(false);
});

test('a terminal reasoning item inherits encryption from the matching completed item', async () => {
    const { encrypted_content: _encrypted, ...partial } = opaqueReasoning;
    const { parts } = await readStream([
        { type: 'response.output_item.done', output_index: 0, item: opaqueReasoning },
        { type: 'response.completed', response: { output: [partial, finalAnswer] } }
    ]);
    expect(parts.find((part) => part.responsesRound)?.responsesRound?.items).toContainEqual(opaqueReasoning);
});

test('a terminal snapshot joins fields previously reported under separate stable IDs', async () => {
    const { parts, finish } = await readStream([
        { type: 'response.function_call_arguments.done', item_id: 'fc_a', arguments: '{"n":1}' },
        { type: 'response.output_item.added', item: { type: 'function_call', call_id: 'call_a', name: 'tool_a' } },
        {
            type: 'response.completed',
            response: { output: [{ type: 'function_call', id: 'fc_a', call_id: 'call_a' }] }
        }
    ]);
    expect(finish).toBe('tool_calls');
    expect(parts.flatMap((p) => (p.type === 'tool_call' ? p.toolcalls : []))).toMatchObject([
        { id: 'call_a', tool_name: 'tool_a', args_string: '{"n":1}' }
    ]);
});
