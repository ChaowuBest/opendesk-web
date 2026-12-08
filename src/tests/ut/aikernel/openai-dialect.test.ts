import { jest } from '@jest/globals';
import {
    googleDialect,
    googleDialectPolicy,
    isGoogleOpenAIEndpoint,
    resolveModelReasoningEfforts,
    resolveOpenAIDialect,
    resolveOpenAIDialectPolicy
} from '../../../main/aikernel/adapters/dialect/index';
import { OpenAIAdapter } from '../../../main/aikernel/adapters/openai.js';
import { OpenAIResponseAdapter } from '../../../main/aikernel/adapters/openai-response.js';
import { LLM } from '../../../main/aikernel/llm.js';
import {
    AssistantMessage,
    ChatContext,
    ToolCall,
    ToolCallMessagePart,
    UserMessage
} from '../../../main/aikernel/messages';
import { buildRequestChatContext } from '../../../main/aikernel/adapters/context';
import { ModelInstance, Setting } from '../../../main/utils/setting';

const GOOGLE_BASE = 'https://generativelanguage.googleapis.com/v1beta/openai/';

function googleModel(name: string, base: string = GOOGLE_BASE): ModelInstance {
    return new ModelInstance(name, base, 'test-key', true);
}

describe('OpenAI dialect 端点判定', () => {
    test('只有直连 AI Studio 的 OpenAI 兼容路径命中 Google 方言', () => {
        expect(isGoogleOpenAIEndpoint({ base_url: GOOGLE_BASE })).toBe(true);
        expect(isGoogleOpenAIEndpoint({ base_url: 'https://generativelanguage.googleapis.com/v1beta/openai' })).toBe(
            true
        );
        // Vertex AI 与第三方网关走各自的契约
        expect(
            isGoogleOpenAIEndpoint({
                base_url: 'https://us-central1-aiplatform.googleapis.com/v1beta/openai/'
            })
        ).toBe(false);
        expect(isGoogleOpenAIEndpoint({ base_url: 'https://gateway.example/v1' })).toBe(false);
        expect(isGoogleOpenAIEndpoint({ base_url: GOOGLE_BASE, provider_type: 'anthropic' })).toBe(false);
        expect(isGoogleOpenAIEndpoint({ base_url: 'not-a-url' })).toBe(false);
        expect(isGoogleOpenAIEndpoint(undefined)).toBe(false);
    });

    test('注册表按端点解析方言声明，未命中回落到 default', () => {
        expect(resolveOpenAIDialectPolicy({ model_name: 'gemini-3.6-flash', base_url: GOOGLE_BASE }).id).toBe('google');
        expect(resolveOpenAIDialectPolicy({ model_name: 'gpt-4o', base_url: 'https://api.openai.com/v1' }).id).toBe(
            'default'
        );
    });

    test('方言实现与 policy 通过 id 对齐，未命中回落到 default', () => {
        expect(resolveOpenAIDialect(googleModel('gemini-3.6-flash'))).toBe(googleDialect);
        expect(resolveOpenAIDialect(googleModel('gpt-4o', 'https://api.openai.com/v1')).policy.id).toBe('default');
    });

    test('方言自己创建构建器：Google 用子类，default 用基类', () => {
        const gemini = googleModel('gemini-3.6-flash');
        const openai = googleModel('gpt-4o', 'https://api.openai.com/v1');
        const googleBuilder = resolveOpenAIDialect(gemini).createRequestBuilder(gemini);
        const plainBuilder = resolveOpenAIDialect(openai).createRequestBuilder(openai);

        expect(googleBuilder.constructor.name).toBe('GoogleRequestBuilder');
        expect(plainBuilder.constructor.name).toBe('OpenAIRequestBuilder');
    });
});

describe('OpenAI dialect 推理档位与参数', () => {
    test('Gemini 家族档位声明', () => {
        const effortsOf = (name: string) => googleDialectPolicy.reasoningEfforts!(googleModel(name));
        expect(effortsOf('gemini-pro-latest')).toEqual(['low', 'high']);
        expect(effortsOf('gemini-flash-latest')).toEqual(['low', 'medium', 'high']);
        expect(effortsOf('gemini-2.5-flash-lite')).toEqual(['none', 'low', 'medium', 'high']);
        expect(effortsOf('gemini-3-pro')).toEqual(['low', 'high']);
        expect(effortsOf('gemini-4-argon')).toEqual(['low', 'medium', 'high']);
        expect(effortsOf('gemini-4-hydrogen')).toEqual(['low', 'medium', 'high', 'max']);
        // 家族匹配会剥掉日期后缀，带模态的变体名不被误判
        expect(effortsOf('gemini-3-flash-preview-09-2025')).toEqual(['low', 'medium', 'high']);
        expect(effortsOf('gemini-3-flash-image')).toEqual([]);
    });

    test('档位列表由 model-context 统一裁剪，Google 声明优先于内置表', () => {
        expect(resolveModelReasoningEfforts(googleModel('gemini-pro-latest'))).toEqual(['', 'low', 'high']);
        expect(resolveModelReasoningEfforts(googleModel('gemini-3-flash-image'))).toEqual(['']);
    });

    test('固定版本 2.5 用 thinking_budget，其余用 thinking_level', () => {
        const params = (name: string, effort: 'low' | 'medium' | 'high' | 'max' | 'none' | undefined) =>
            googleDialectPolicy.reasoningParams!(googleModel(name), effort, { includeThoughts: true });

        expect(params('gemini-2.5-flash-001', 'low')).toEqual({
            extra_body: { google: { thinking_config: { include_thoughts: true, thinking_budget: 1024 } } }
        });
        expect(params('gemini-2.5-pro-002', 'high')).toEqual({
            extra_body: { google: { thinking_config: { include_thoughts: true, thinking_budget: 24576 } } }
        });
        // 裸 2.5 别名会被重定向到新模型，改用 thinking_level
        expect(params('gemini-2.5-flash', 'medium')).toEqual({
            extra_body: { google: { thinking_config: { include_thoughts: true, thinking_level: 'medium' } } }
        });
        // max 映射为 xhigh，只有 thinking_level 支持
        expect(params('gemini-4-hydrogen', 'max')).toEqual({
            extra_body: { google: { thinking_config: { include_thoughts: true, thinking_level: 'xhigh' } } }
        });
    });

    test('关闭推理或不要求思维链时回退到 reasoning_effort', () => {
        expect(
            googleDialectPolicy.reasoningParams!(googleModel('gemini-3-pro'), 'high', { includeThoughts: false })
        ).toEqual({ reasoning_effort: 'high' });
        // Google 拒绝 reasoning_effort 与 thinking_config 同时出现
        expect(
            googleDialectPolicy.reasoningParams!(googleModel('gemini-3-pro'), 'none', { includeThoughts: true })
        ).toEqual({});
        // 模型不声明档位时也不构造 thinking_config
        expect(
            googleDialectPolicy.reasoningParams!(googleModel('gemini-3-flash-image'), 'high', {
                includeThoughts: true
            })
        ).toEqual({});
        // 未指定档位：保留 thinking_config 让服务端用默认档位
        expect(
            googleDialectPolicy.reasoningParams!(googleModel('gemini-3-pro'), undefined, { includeThoughts: true })
        ).toEqual({ extra_body: { google: { thinking_config: { include_thoughts: true } } } });
    });
});

describe('OpenAI dialect 流式解码', () => {
    function decoderFor(name: string = 'gemini-3.6-flash') {
        const model = googleModel(name);
        return resolveOpenAIDialect(model).createDecoder(model)!;
    }

    test('把 <thought> 标记内容搬到 reasoning_content', () => {
        const decoder = decoderFor();
        const first = decoder.parseRawMessage({
            content: '<thought>先想一想',
            extra_content: { google: { thought: true } }
        });
        expect(first.content).toContainEqual(expect.objectContaining({ type: 'reasoning', content: '先想一想' }));
        expect(first.content.some((part) => part.type === 'text')).toBe(false);
    });

    test('思维链闭合后的正文按 text 输出', () => {
        const decoder = decoderFor();
        const message = decoder.parseRawMessage({
            content: '<thought>思考</thought>答案',
            extra_content: { google: { thought: true } }
        });
        expect(message.content).toContainEqual(expect.objectContaining({ type: 'reasoning', content: '思考' }));
        expect(message.content).toContainEqual(expect.objectContaining({ type: 'text', text: '答案' }));
    });

    test('thought_signature 落到 tool_call 的方言元数据上，并按 scope 特定格式持久化', () => {
        const decoder = decoderFor();
        const message = decoder.parseRawMessage({
            tool_calls: [
                {
                    index: 0,
                    id: 'call_1',
                    function: { name: 'get_weather', arguments: '{}' },
                    extra_content: { google: { thought_signature: 'sig-abc' } }
                }
            ]
        });
        const part = message.content.find((item) => item.type === 'tool_call') as ToolCallMessagePart;
        const google = part.toolcalls[0].protocolMetadata?.google as
            { scope: string; thoughtSignature: string } | undefined;
        expect(google?.thoughtSignature).toBe('sig-abc');
        expect(typeof google?.scope).toBe('string');
        expect(google?.scope).toHaveLength(64);
    });
});

describe('OpenAI dialect 请求体构建', () => {
    function contextWithToolRound(): ChatContext {
        const context = new ChatContext();
        context.appendMessage(new UserMessage('查一下天气'));
        const call = new ToolCall(0, 'call_1', 'get_weather', '{"city":"杭州"}');
        call.status = 'success';
        call.result = '晴，26 度';
        const part = new ToolCallMessagePart();
        part.push(call);
        context.appendMessage(new AssistantMessage([part]));
        return context;
    }

    test('Gemini 请求回放缺少原始签名的工具调用时补迁移签名', async () => {
        const instance = googleModel('gemini-3.6-flash');
        const context = contextWithToolRound();
        const adapter = new OpenAIAdapter(instance);
        const create = jest.fn(async () => ({
            choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
        }));
        (adapter as any).client = { chat: { completions: { create } } };
        await adapter.complete(buildRequestChatContext(context), true);

        expect(create).toHaveBeenCalledWith(
            expect.objectContaining({
                messages: [
                    { role: 'user', content: '查一下天气' },
                    {
                        role: 'assistant',
                        content: null,
                        tool_calls: [
                            {
                                type: 'function',
                                id: 'call_1',
                                function: { name: 'get_weather', arguments: '{"city":"杭州"}' },
                                extra_content: { google: { thought_signature: 'skip_thought_signature_validator' } }
                            }
                        ]
                    },
                    { role: 'tool', tool_call_id: 'call_1', content: '晴，26 度' }
                ]
            }),
            undefined
        );
    });

    test('不同连接作用域的适配器独立回放各自的 thought signature', async () => {
        const a = new ModelInstance('gemini-3.6-flash', GOOGLE_BASE + '?x=a', 'b::c');
        const b = new ModelInstance('gemini-3.6-flash', GOOGLE_BASE + '?x=a::b', 'c');
        const first = new OpenAIAdapter(a);
        const second = new OpenAIAdapter(b);
        const create = jest.fn(async () => ({
            choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }]
        }));
        (second as any).client = { chat: { completions: { create } } };
        const context = contextWithToolRound();
        const assistant = context.messages[1] as AssistantMessage;
        const part = assistant.content[0] as ToolCallMessagePart;
        const decoded = resolveOpenAIDialect(b)
            .createDecoder(b)!
            .parseRawMessage({
                tool_calls: [
                    {
                        id: 'call_1',
                        index: 0,
                        function: { name: 'get_weather', arguments: '{}' },
                        extra_content: { google: { thought_signature: 'second-connection-signature' } }
                    }
                ]
            });
        part.toolcalls[0].protocolMetadata = (decoded.content[0] as ToolCallMessagePart).toolcalls[0].protocolMetadata;
        expect(first).toBeInstanceOf(OpenAIAdapter);
        await second.complete(context);
        expect(JSON.stringify(create.mock.calls)).toContain('second-connection-signature');
    });
});

describe('OpenAI dialect 行为回归护栏', () => {
    // 以下断言固化了重构前的既有行为：改动方言实现时若偏离，这些用例会直接失败。
    test('推理参数按家族/档位/思维链开关的完整矩阵', () => {
        const params = (name: string, effort: any, includeThoughts: boolean) =>
            googleDialectPolicy.reasoningParams!(googleModel(name), effort, { includeThoughts });

        // 固定版本 2.5 用 budget，裸别名用 level
        expect(params('gemini-2.5-flash-001', 'low', true)).toEqual({
            extra_body: { google: { thinking_config: { include_thoughts: true, thinking_budget: 1024 } } }
        });
        expect(params('gemini-2.5-flash', 'low', true)).toEqual({
            extra_body: { google: { thinking_config: { include_thoughts: true, thinking_level: 'low' } } }
        });
        // 不支持的档位被丢弃，但仍下发 thinking_config
        expect(params('gemini-3-pro', 'medium', true)).toEqual({
            extra_body: { google: { thinking_config: { include_thoughts: true } } }
        });
        // none 走普通字段
        expect(params('gemini-3-pro', 'none', true)).toEqual({});
        // 不要求思维链时只发 reasoning_effort
        expect(params('gemini-3-pro', 'high', false)).toEqual({ reasoning_effort: 'high' });
        // 未知 Gemini 家族不下发任何档位
        expect(params('gemini-1.5-pro', 'high', true)).toEqual({});
    });

    test('Baseline 端点判定：仅直连 AI Studio 的 openai 路径', () => {
        expect(isGoogleOpenAIEndpoint({ base_url: GOOGLE_BASE })).toBe(true);
        expect(isGoogleOpenAIEndpoint({ base_url: 'https://generativelanguage.googleapis.com/v1beta/openai' })).toBe(
            true
        );
        expect(isGoogleOpenAIEndpoint({ base_url: 'https://generativelanguage.googleapis.com/v1beta/' })).toBe(false);
        expect(
            isGoogleOpenAIEndpoint({ base_url: 'https://us-central1-aiplatform.googleapis.com/v1beta/openai/' })
        ).toBe(false);
        expect(isGoogleOpenAIEndpoint({ base_url: GOOGLE_BASE, provider_type: 'anthropic' })).toBe(false);
        expect(isGoogleOpenAIEndpoint({ base_url: 'not-a-url' })).toBe(false);
        expect(isGoogleOpenAIEndpoint({})).toBe(false);
        expect(isGoogleOpenAIEndpoint(undefined)).toBe(false);
    });

    test('档位合成的优先级：方言声明 > 内置 OpenAI 型号 > 内置表', () => {
        // 方言优先：gemini-3-pro 在 Google 端点只有 low/high
        expect(resolveModelReasoningEfforts({ model_name: 'gemini-3-pro', base_url: GOOGLE_BASE })).toEqual([
            '',
            'low',
            'high'
        ]);
        // 同一模型在非 Google 端点不套用方言：内置表未声明档位，回退到全部档位
        expect(
            resolveModelReasoningEfforts({ model_name: 'gemini-3-pro', base_url: 'https://api.openai.com/v1' })
        ).toEqual(['', 'none', 'low', 'medium', 'high', 'max']);
        // 内置 OpenAI 型号精确匹配
        expect(resolveModelReasoningEfforts({ model_name: 'gpt-5' })).toEqual(['', 'low', 'medium', 'high']);
        expect(resolveModelReasoningEfforts({ model_name: 'gpt-4o' })).toEqual(['']);
    });
});

describe('OpenAI dialect default 兜底', () => {
    test('default 方言承载标准 OpenAI 兼容的推理参数三段退化', async () => {
        const paramsOf = async (base: string, name: string, effort: any) => {
            const instance = new ModelInstance(
                name,
                base,
                'test-key',
                true,
                false,
                '',
                undefined,
                undefined,
                undefined,
                false,
                undefined,
                'openai' as never
            );
            return (new OpenAIAdapter(instance) as any).requestReasonOptions(
                effort ? { reasoningEffort: effort } : undefined,
                true
            );
        };

        // 原生 OpenAI 端点只认 reasoning_effort
        expect(await paramsOf('https://api.openai.com/v1', 'gpt-5', 'high')).toEqual({ reasoning_effort: 'high' });
        // 兼容网关关闭推理用 thinking.type=disabled（gpt-5.2 的内置档位含 none）
        expect(await paramsOf('https://gw.example/v1', 'gpt-5.2', 'none')).toEqual({
            thinking: { type: 'disabled' }
        });
        // 兼容网关开启推理同时下发两者
        expect(await paramsOf('https://gw.example/v1', 'gpt-5', 'high')).toEqual({
            thinking: { type: 'enabled' },
            reasoning_effort: 'high'
        });
        // 模型不支持的档位不下发（gpt-4o 不声明任何推理档位）
        expect(await paramsOf('https://gw.example/v1', 'gpt-4o', 'high')).toEqual({});
        // gpt-5 不支持 none，同样被过滤
        expect(await paramsOf('https://gw.example/v1', 'gpt-5', 'none')).toEqual({});
        // 未指定档位不下发
        expect(await paramsOf('https://gw.example/v1', 'gpt-5', undefined)).toEqual({});
    });

    test.each([undefined, 'explicit-gemini'])('使用实际模型选择预算校验适配器，别名 %s', async (alias) => {
        const instance = googleModel('gemini-3.6-flash');
        const chat = jest.spyOn(OpenAIAdapter.prototype, 'streamComplete').mockImplementation(async function* () {});
        const responses = jest
            .spyOn(OpenAIResponseAdapter.prototype, 'streamComplete')
            .mockImplementation(async function* () {});
        const resolveDefault = jest.spyOn(Setting.prototype, 'getDefaultModelInstance').mockReturnValue(instance);
        const resolveAlias = jest.spyOn(Setting.prototype, 'getModelInstance').mockReturnValue(instance);
        const contextBudget = { window: 4096 };
        try {
            for await (const _ of LLM.streamComplete(new ChatContext(), alias, {}, { contextBudget })) {
                throw new Error('Unexpected mock response');
            }
            expect(chat).toHaveBeenCalledWith(
                expect.any(ChatContext),
                expect.any(Boolean),
                {},
                expect.objectContaining({ contextBudget })
            );
            expect(responses).not.toHaveBeenCalled();
            expect(alias ? resolveAlias : resolveDefault).toHaveBeenCalledTimes(1);

            // 切换协议时沿用同一端点，Responses 预算走自己的序列化路径。
            chat.mockClear();
            const responseModel = Object.assign(googleModel('gemini-3.6-flash'), {
                provider_type: 'openai-response' as const
            });
            expect(resolveOpenAIDialect(responseModel).policy.id).toBe('default');
            resolveDefault.mockReturnValue(responseModel);
            resolveAlias.mockReturnValue(responseModel);
            for await (const _ of LLM.streamComplete(new ChatContext(), alias, {}, { contextBudget })) {
                throw new Error('Unexpected mock response');
            }
            expect(responses).toHaveBeenCalledWith(
                expect.any(ChatContext),
                expect.any(Boolean),
                {},
                expect.objectContaining({ contextBudget })
            );
            expect(chat).not.toHaveBeenCalled();
        } finally {
            jest.restoreAllMocks();
        }
    });
});
