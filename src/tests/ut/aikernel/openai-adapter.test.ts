import { jest } from '@jest/globals';
import { OpenAIAdapter } from '../../../main/aikernel/adapters/openai';
import { chunkIntroducesNewToolCall } from '../../../main/aikernel/task/tool-resolver.js';
import { buildRequestChatContext } from '../../../main/aikernel/adapters/context.js';
import {
    AssistantMessage,
    ChatContext,
    ReasoningMessagePart,
    ToolCall,
    ToolCallMessagePart,
    UserMessage
} from '../../../main/aikernel/messages.js';
import { getContextTokensFromUsage } from '../../../main/aikernel/compaction/token-estimation.js';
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

describe('OpenAIAdapter terminal stream frames', () => {
    test.each([
        ['https://api.openai.com/v1', { delta: null }],
        ['https://api.openai.com/v1', {}],
        ['https://generativelanguage.googleapis.com/v1beta/openai/', { delta: null }],
        ['https://generativelanguage.googleapis.com/v1beta/openai/', {}]
    ])('preserves finish reason and usage when %s omits the terminal delta (%j)', async (baseUrl, frame) => {
        const stream = (async function* () {
            yield { choices: [{ delta: { content: '42' } }] };
            yield {
                choices: [{ ...frame, finish_reason: 'stop' }],
                usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 }
            };
        })();
        const adapter = createAdapterWithModelInstance(stream, new ModelInstance('gemini-3.6-flash', baseUrl, 'test'));
        const chunks = [];
        for await (const chunk of adapter.streamComplete(createChatContext(), false)) chunks.push(chunk);

        expect(chunks[0].content.content).toMatchObject([{ type: 'text', text: '42' }]);
        expect(chunks.at(-1)).toMatchObject({ finish_reason: 'stop', usage: { total_tokens: 6 } });
    });

    test('rejects a choice with neither a message nor a finish reason', () => {
        expect(() => OpenAIAdapter.parseResponse({ choices: [{ delta: null }] })).toThrow('invalid openai response');
    });
});

describe('OpenAIAdapter Gemini tool-call signatures', () => {
    const migrationSignature = { google: { thought_signature: 'skip_thought_signature_validator' } };
    test('sends a slash skill preload with the triggering user message on the first Gemini request', () => {
        const context = new ChatContext();
        context.appendMessage(new UserMessage('/use-browser 打开百度'));
        const skill = new ToolCall(0, 'preload_browser', 'skill-manager-LoadSkill', '{"skillName":"use-browser"}');
        skill.status = 'success';
        skill.result = 'Browser instructions.';
        const calls = new ToolCallMessagePart();
        calls.push(skill);
        context.appendMessage(
            new AssistantMessage([
                new ReasoningMessagePart('User requested skill "use-browser", loading it now.', 'reasoning_content'),
                calls
            ])
        );
        const model = new ModelInstance(
            'gemini-3.6-flash',
            'https://generativelanguage.googleapis.com/v1beta/openai/',
            'test-key',
            true
        );

        expect(OpenAIAdapter.buildMessages(context, false, {}, model)).toEqual([
            { role: 'user', content: '/use-browser 打开百度\n\nPreloaded skill instructions:\nBrowser instructions.' }
        ]);
    });

    test('replays only locally preloaded skills as context for Google', async () => {
        const context = createChatContext();
        const calls = new ToolCallMessagePart();
        const skill = new ToolCall(0, 'preload_fixture', 'skill-manager-LoadSkill', '{"skillName":"fixture"}');
        skill.status = 'success';
        skill.result = 'Use the fixture instructions.';
        calls.push(skill);
        const requestedSkill = new ToolCall(1, 'call_skill', skill.tool_name, skill.args_string);
        requestedSkill.status = 'success';
        requestedSkill.result = 'Instructions requested by the model.';
        calls.push(requestedSkill);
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
                isGoogle ? ['user', 'assistant', 'tool'] : ['user', 'assistant', 'tool', 'tool']
            );
            expect(request.messages[1].tool_calls.map((call: { id: string }) => call.id)).toEqual(
                isGoogle ? ['call_skill'] : ['preload_fixture', 'call_skill']
            );
            expect(request.messages[isGoogle ? 0 : 2].content).toContain(skill.result);
            expect(request.messages.at(-1).content).toBe(requestedSkill.result);
        }
        expect(calls.toolcalls[0]).toBe(skill);
    });

    test('persists a non-streamed tool call signature and replays older task files', async () => {
        const model = new ModelInstance(
            'gemini-3.5-flash-lite',
            'https://generativelanguage.googleapis.com/v1beta/openai/',
            'test-key',
            true
        );
        const signature = { google: { thought_signature: 'non-streamed-signature' } };
        const toolCall = {
            id: 'call_1',
            type: 'function',
            function: { name: 'lookup', arguments: '{}' },
            extra_content: signature
        };
        const adapter = createAdapterWithModelInstance(
            { choices: [{ message: { tool_calls: [toolCall] }, finish_reason: 'tool_calls' }] },
            model
        );
        const context = createChatContext();
        const response = await adapter.complete(context, false);
        context.appendMessage(response.content);
        const restored = ChatContext.assign(JSON.parse(JSON.stringify(context)));

        const messages = OpenAIAdapter.buildMessages(restored, false, {}, model);
        expect(messages[1]).toMatchObject({ role: 'assistant', tool_calls: [toolCall] });

        const legacy = JSON.parse(JSON.stringify(context));
        const message = legacy.messages[1];
        const call = message.content[0].toolcalls[0];
        message.googleToolSignatures = {
            [JSON.stringify([call.protocolMetadata.google.scope, call.id])]: signature.google.thought_signature
        };
        delete call.protocolMetadata;
        expect(OpenAIAdapter.buildMessages(ChatContext.assign(legacy), false, {}, model)[1]).toMatchObject({
            tool_calls: [toolCall]
        });
    });

    test('restores the actual signature before the next request is built', async () => {
        const model = new ModelInstance(
            'gemini-3.5-flash-lite',
            'https://generativelanguage.googleapis.com/v1beta/openai/',
            'test-key',
            true
        );
        const signature = { google: { thought_signature: 'session-signature' } };
        const toolCall = {
            index: 0,
            id: 'call_1',
            function: { name: 'lookup', arguments: '{}' },
            extra_content: signature
        };
        const stream = (async function* () {
            yield { choices: [{ delta: { tool_calls: [toolCall] }, finish_reason: 'tool_calls' }] };
        })();
        const context = createChatContext();
        const assistant = new AssistantMessage();
        const adapter = createAdapterWithModelInstance(stream, model);

        for await (const chunk of adapter.streamComplete(context, false)) {
            expect(chunk.finish_reason).toBe('tool_calls');
            assistant.mergeChunk(chunk.content);
        }
        context.appendMessage(assistant);
        const restored = ChatContext.assign(JSON.parse(JSON.stringify(context)));
        const followup = createAdapterWithModelInstance(plainCompletionResponse, model);

        await followup.complete(restored, false);
        await followup.complete(context, false);
        const [[restoredRequest], [request]] = (followup as any).client.chat.completions.create.mock.calls;
        expect(restoredRequest.messages[1].tool_calls[0].extra_content).toEqual(signature);
        expect(request.messages[1].tool_calls[0].extra_content).toEqual(signature);
        expect(JSON.stringify(context)).toContain('session-signature');
    });

    test('matches early and late signature fragments without creating calls across text parts', async () => {
        const model = new ModelInstance(
            'gemini-3-flash-preview',
            'https://generativelanguage.googleapis.com/v1beta/openai/',
            'key',
            true
        );
        const stream = (async function* () {
            const signature = (value: string) => ({ google: { thought_signature: value } });
            for (const delta of [
                { tool_calls: [{ index: 1, extra_content: signature('early') }] },
                {
                    tool_calls: [0, 1].map((index) => ({
                        index: index === 1 ? undefined : index,
                        id: index === 1 ? 'c1' : undefined,
                        function: { name: 'lookup', arguments: '{}' }
                    }))
                },
                { tool_calls: [{ index: 1, id: 'c1' }] },
                { content: 'working' },
                { tool_calls: [{ index: 0, id: 'c0', function: {}, extra_content: signature('late') }] }
            ])
                yield { choices: [{ delta }] };
        })();
        const adapter = createAdapterWithModelInstance(stream, model);
        const assistant = new AssistantMessage();
        for await (const chunk of adapter.streamComplete(createChatContext(), false)) {
            if (assistant.content.at(-1)?.type === 'text') {
                expect(chunkIntroducesNewToolCall(chunk.content, assistant)).toBe(false);
                expect(chunk.content.content).toEqual([]);
            }
            assistant.mergeChunk(chunk.content);
        }
        expect(assistant.content.map((p) => p.type)).toEqual(['tool_call', 'text']);
        const calls = assistant.content.flatMap((p) => (p.type === 'tool_call' ? p.toolcalls : []));
        expect(calls.map((c) => [c.id, c.protocolMetadata?.google.thoughtSignature])).toEqual([
            ['c0', 'late'],
            ['c1', 'early']
        ]);
    });

    test('a failed round drops its signature and a retry can reuse the call id', async () => {
        const model = new ModelInstance(
            'gemini-3-flash-preview',
            'https://generativelanguage.googleapis.com/v1beta/openai/',
            'key',
            true
        );
        const context = createChatContext();
        const assistant = new AssistantMessage();
        context.appendMessage(assistant);
        for (const token of ['keep', 'discard', 'retry']) {
            const id = 'reused';
            assistant.beginCompletionRound(false);
            const stream = (async function* () {
                yield {
                    choices: [
                        {
                            delta: {
                                tool_calls: [
                                    {
                                        index: 0,
                                        id,
                                        function: { name: 'lookup', arguments: '{}' },
                                        extra_content: { google: { thought_signature: token } }
                                    }
                                ]
                            }
                        }
                    ]
                };
                if (token === 'discard') throw new Error('stream interrupted');
            })();
            const adapter = createAdapterWithModelInstance(stream, model);
            for await (const chunk of adapter.streamComplete(context, false)) {
                if (chunk.finish_reason === 'error') assistant.rollbackToRoundStart();
                else assistant.mergeChunk(chunk.content);
            }
        }
        const saved = JSON.stringify(context);
        expect(saved).not.toContain('"discard"');
        const restored = ChatContext.assign(JSON.parse(saved));
        const calls = OpenAIAdapter.buildMessages(restored, false, {}, model).flatMap(
            (message: any) => message.tool_calls ?? []
        );
        expect(calls.map((c) => [c.id, c.extra_content.google.thought_signature])).toEqual([
            ['reused', 'keep'],
            ['reused', 'retry']
        ]);
    });

    test('fills only the first missing signature in each parallel batch after the last user message', () => {
        const model = new ModelInstance(
            'gemini-flash-latest',
            'https://generativelanguage.googleapis.com/v1beta/openai/',
            'key',
            true
        );
        const context = createChatContext();
        const addBatch = (id: string) => {
            const calls = new ToolCallMessagePart();
            for (const index of [0, 1]) {
                const call = new ToolCall(index, id + index, 'lookup', '{}');
                call.status = 'success';
                call.result = 'ok';
                calls.push(call);
            }
            context.appendMessage(new AssistantMessage([calls]));
        };
        addBatch('past');
        context.appendMessage(new UserMessage('continue'));
        addBatch('step1');
        addBatch('step2');
        const messages = OpenAIAdapter.buildMessages(context, false, {}, model) as Array<{
            tool_calls?: Array<{ extra_content?: unknown }>;
        }>;
        expect(messages.filter((m) => m.tool_calls).map((m) => m.tool_calls!.map((c) => c.extra_content))).toEqual([
            [undefined, undefined],
            [migrationSignature, undefined],
            [migrationSignature, undefined]
        ]);
        expect(JSON.stringify(context)).not.toContain('skip_thought_signature_validator');
    });

    test('replays an unsigned tool result from a failed saved Gemini task using the configured model path', async () => {
        const model = new ModelInstance(
            'models/gemini-3.5-flash',
            'https://generativelanguage.googleapis.com/v1beta/openai/',
            'test-key',
            true
        );
        const context = createChatContext();
        const call = new ToolCall(0, 'function-call-1', 'todomgr-getCurrentTime', '{}');
        call.status = 'success';
        call.result = '12:00 UTC';
        const calls = new ToolCallMessagePart();
        calls.push(call);
        context.appendMessage(
            new AssistantMessage([calls]).appendError('Stream Completion Failed', 'Missing thought_signature')
        );
        const restored = ChatContext.assign(JSON.parse(JSON.stringify(context)));
        const adapter = createAdapterWithModelInstance(plainCompletionResponse, model);

        await adapter.complete(buildRequestChatContext(restored), false);

        const [request] = (adapter as any).client.chat.completions.create.mock.calls[0];
        expect(request.model).toBe('models/gemini-3.5-flash');
        expect(request.messages.slice(1, 3)).toMatchObject([
            { role: 'assistant', tool_calls: [{ id: call.id, extra_content: migrationSignature }] },
            { role: 'tool', tool_call_id: call.id, content: call.result }
        ]);
        expect(JSON.stringify(restored)).not.toContain('skip_thought_signature_validator');
    });

    test('retains the signature of an accepted call when a task hook closes the stream', async () => {
        const model = new ModelInstance(
            'gemini-3-flash-preview',
            'https://generativelanguage.googleapis.com/v1beta/openai/',
            'test-key',
            true
        );
        const signature = { google: { thought_signature: 'first-signature' } };
        const stream = (async function* () {
            yield {
                choices: [
                    {
                        delta: {
                            tool_calls: [
                                {
                                    index: 0,
                                    id: 'call_1',
                                    function: { name: 'lookup', arguments: '{}' },
                                    type: 'function'
                                }
                            ]
                        }
                    }
                ]
            };
            yield {
                choices: [
                    {
                        delta: {
                            tool_calls: [
                                { index: 0, function: { arguments: ' ' } },
                                { index: 0, extra_content: signature },
                                { index: 1, id: 'call_2', function: { name: 'other', arguments: '{}' } }
                            ]
                        },
                        finish_reason: 'tool_calls'
                    }
                ]
            };
        })();
        const context = createChatContext();
        const assistant = new AssistantMessage();
        const adapter = createAdapterWithModelInstance(stream, model);
        for await (const chunk of adapter.streamComplete(context, false)) {
            if (assistant.content.length && chunkIntroducesNewToolCall(chunk.content, assistant)) break;
            assistant.mergeChunk(chunk.content);
        }
        context.appendMessage(assistant);
        expect(OpenAIAdapter.buildMessages(context, false, {}, model)[1]).toMatchObject({
            tool_calls: [{ id: 'call_1', extra_content: signature }]
        });
    });

    test('replays a streamed signature after restoring the task and renaming its provider', async () => {
        const model = new ModelInstance(
            'models/gemini-3.5-flash-lite',
            'https://generativelanguage.googleapis.com/v1beta/openai/',
            'test-key',
            true
        );
        model.provider_name = 'Google';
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
        expect(JSON.stringify(tools?.toolcalls[0])).toContain('opaque-test-signature');
        expect(JSON.stringify(tools?.toolcalls[1])).not.toContain('opaque-test-signature');
        expect(assistant).not.toHaveProperty('googleToolSignatures');
        for (const call of tools?.toolcalls ?? []) {
            call.status = 'success';
            call.result = 'blue';
        }
        context.appendMessage(assistant);

        const saved = JSON.stringify(context);
        expect(saved).toContain('opaque-test-signature');
        expect(saved).not.toContain(model.api_key);
        expect(JSON.stringify(context.toRenderJSON())).not.toContain('opaque-test-signature');
        const restored = buildRequestChatContext(ChatContext.assign(JSON.parse(saved)));
        const followupStream = (async function* () {
            yield { choices: [{ delta: { content: 'blue' }, finish_reason: 'stop' }] };
        })();
        const renamed = new ModelInstance('gemini-3.5-flash-lite', model.base_url, model.api_key, true);
        renamed.provider_name = 'Gemini';
        const followup = createAdapterWithModelInstance(followupStream, renamed);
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

        const differentGoogleModel = new ModelInstance('gemini-3.6-flash', model.base_url, 'test-key', true);
        differentGoogleModel.provider_name = model.provider_name;
        const differentGoogle = createAdapterWithModelInstance(plainCompletionResponse, differentGoogleModel);
        await differentGoogle.complete(restored, false);
        const [differentRequest] = (differentGoogle as any).client.chat.completions.create.mock.calls[0];
        expect(differentRequest.messages[1].tool_calls[0].extra_content).toEqual(migrationSignature);

        const differentCredential = new ModelInstance(model.model_name, model.base_url, 'different-test-key', true);
        differentCredential.provider_name = model.provider_name;
        const otherCredentialAdapter = createAdapterWithModelInstance(plainCompletionResponse, differentCredential);
        await otherCredentialAdapter.complete(restored, false);
        const [differentCredentialRequest] = (otherCredentialAdapter as any).client.chat.completions.create.mock
            .calls[0];
        expect(differentCredentialRequest.messages[1].tool_calls[0].extra_content).toEqual(migrationSignature);
    });
});

describe('OpenAIAdapter Google direct reasoning parameters', () => {
    const googleEndpoint = 'https://generativelanguage.googleapis.com/v1beta/openai/';

    test.each<{ model: string; effort: ReasoningEffort; expected?: string }>([
        { model: 'models/gemini-3.5-flash-lite', effort: 'none' },
        { model: 'gemini-3.5-flash-lite', effort: 'low', expected: 'low' },
        { model: 'models/gemini-flash-latest', effort: 'low', expected: 'low' },
        { model: 'gemini-2.5-flash-lite', effort: 'none', expected: 'none' },
        { model: 'gemini-2.5-flash', effort: 'none' },
        { model: 'gemini-2.5-pro', effort: 'none' },
        { model: 'gemini-4-neon', effort: 'max', expected: 'xhigh' },
        { model: 'gemini-4-argon', effort: 'max' },
        { model: 'gemini-3.8-flash-tts', effort: 'high' }
    ])('serializes $model with $effort', async ({ model, effort, expected }) => {
        const modelInstance = new ModelInstance(model, googleEndpoint, 'test-key', true, false, effort);
        const adapter = createAdapterWithModelInstance(plainCompletionResponse, modelInstance);

        await adapter.completeText(createChatContext(), false);

        const [request] = (adapter as any).client.chat.completions.create.mock.calls[0];
        expect(request).not.toHaveProperty('thinking');
        if (expected === undefined) {
            expect(request).not.toHaveProperty('reasoning_effort');
        } else {
            expect(request.reasoning_effort).toBe(expected);
        }
    });

    test('uses the per-request override in the streaming path', async () => {
        const model = new ModelInstance('gemini-3.5-flash-lite', googleEndpoint, 'test-key', true, false, 'none');
        const stream = (async function* () {
            yield {
                choices: [{ delta: { content: '<thought>Checking', extra_content: { google: { thought: true } } } }]
            };
            yield { choices: [{ delta: { content: ' multiples', extra_content: { google: { thought: true } } } }] };
            yield { choices: [{ delta: { content: '</thought>233' }, finish_reason: 'stop' }] };
        })();
        const adapter = createAdapterWithModelInstance(stream, model);
        const parts = [];

        for await (const chunk of adapter.streamComplete(createChatContext(), false, {}, { reasoningEffort: 'low' })) {
            parts.push(...chunk.content.content);
        }

        const [request] = (adapter as any).client.chat.completions.create.mock.calls[0];
        expect(request).toMatchObject({
            stream: true,
            extra_body: { google: { thinking_config: { thinking_level: 'low', include_thoughts: true } } }
        });
        expect(request).not.toHaveProperty('reasoning_effort');
        expect(request).not.toHaveProperty('thinking');
        expect(parts).toMatchObject([
            { type: 'reasoning', content: 'Checking' },
            { type: 'reasoning', content: ' multiples' },
            { type: 'text', text: '233' }
        ]);
    });

    test('splits a Google non-streaming summary from the answer', async () => {
        const model = new ModelInstance('models/gemini-3.5-flash-lite', googleEndpoint, 'test-key', true);
        const adapter = createAdapterWithModelInstance(
            {
                choices: [
                    {
                        message: {
                            content: '<thought>Checking multiples</thought>233',
                            extra_content: { google: { thought: true, thought_signature: 'opaque' } }
                        },
                        finish_reason: 'stop'
                    }
                ]
            },
            model
        );

        const response = await adapter.complete(createChatContext(), false);

        const [request] = (adapter as any).client.chat.completions.create.mock.calls[0];
        expect(request.extra_body).toEqual({ google: { thinking_config: { include_thoughts: true } } });
        expect(request).not.toHaveProperty('reasoning_effort');
        expect(response.content.content).toMatchObject([
            { type: 'reasoning', content: 'Checking multiples' },
            { type: 'text', text: '233' }
        ]);
    });

    test.each<{
        model: string;
        effort: ReasoningEffort;
        config?: { thinking_budget: number } | { thinking_level: string };
        reasoningEffort?: ReasoningEffort;
    }>([
        { model: 'models/gemini-2.5-flash-lite', effort: 'medium', config: { thinking_budget: 8192 } },
        { model: 'gemini-2.5-flash-preview-04-17', effort: 'low', config: { thinking_budget: 1024 } },
        { model: 'gemini-2.5-flash-lite-001', effort: 'high', config: { thinking_budget: 24576 } },
        { model: 'gemini-2.5-flash', effort: 'low', config: { thinking_level: 'low' } },
        { model: 'gemini-4-neon', effort: 'max', config: { thinking_level: 'xhigh' } },
        { model: 'gemini-2.5-flash-lite', effort: 'none', reasoningEffort: 'none' },
        { model: 'gemini-3.5-flash-lite', effort: 'none' },
        { model: 'gemini-3.8-flash-tts', effort: 'high' }
    ])(
        'requests Google chat summaries for $model with $effort when supported',
        async ({ model, effort, config, reasoningEffort }) => {
            const modelInstance = new ModelInstance(model, googleEndpoint, 'test-key', true, false, effort);
            const adapter = createAdapterWithModelInstance(plainCompletionResponse, modelInstance);

            await adapter.complete(createChatContext(), false);

            const [request] = (adapter as any).client.chat.completions.create.mock.calls[0];
            expect(request.reasoning_effort).toBe(reasoningEffort);
            expect(request.extra_body).toEqual(
                config && {
                    google: { thinking_config: { ...config, include_thoughts: true } }
                }
            );
        }
    );

    test('preserves third-party request fields for the same model name', async () => {
        const model = new ModelInstance('gemini-3.5-flash-lite', 'https://gateway.example/v1', 'test-key', true);
        const adapter = createAdapterWithModelInstance(plainCompletionResponse, model);

        await adapter.complete(createChatContext(), false, {}, { reasoningEffort: 'low' });

        const [request] = (adapter as any).client.chat.completions.create.mock.calls[0];
        expect(request).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'low' });
        expect(request).not.toHaveProperty('extra_body');
    });
});

describe('Chat Completions request transport', () => {
    test.each(['complete', 'completeText', 'completeTextWithMetadata', 'streamComplete'] as const)(
        '%s forwards cancellation and disables SDK retries when requested',
        async (method) => {
            const adapter = createAdapterWithCompletionResponse(plainCompletionResponse);
            const create = (adapter as any).client.chat.completions.create;
            const signal = new AbortController().signal;
            const options = { signal, disableInternalRetry: true };
            if (method === 'streamComplete') {
                create.mockResolvedValueOnce(
                    (async function* () {
                        yield plainCompletionResponse;
                    })()
                );
                for await (const _chunk of adapter.streamComplete(createChatContext(), false, {}, options)) {
                    // Consume the stream so the SDK request starts.
                }
            } else {
                await adapter[method](createChatContext(), false, {}, options);
            }
            expect(create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ signal, maxRetries: 0 }));
        }
    );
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

describe('Chat Completions reasoning fields', () => {
    // adapter 只做 OpenDesk 档位 → 协议字段的映射，不自行判断模型能力；
    // 「某模型支持哪些档位」的唯一事实来源是 model-context 的 resolveModelReasoningEfforts。
    test.each([
        ['openai/GPT-5.2-2026-01-01', 'max', { reasoning_effort: 'max' }],
        ['gpt-6-sol', 'none', { reasoning_effort: 'none' }],
        ['o3', 'low', { reasoning_effort: 'low' }],
        // gpt-5-nano 表里只有 medium/high，low 不受支持 → 不下发
        ['gpt-5-nano', 'low', {}],
        // gpt-4o 表里没有任何推理档位 → 不下发
        ['gpt-4o', 'max', {}]
    ] as const)('%s sends only supported fields for %s', async (name, reasoningEffort, expected) => {
        const model = new ModelInstance(name, 'https://api.openai.com/v1', 'test-key', true);
        const adapter = createAdapterWithModelInstance(plainCompletionResponse, model);
        await adapter.completeText(createChatContext(), false, {}, { reasoningEffort });
        const body = (adapter as any).client.chat.completions.create.mock.calls[0][0];
        expect(
            Object.fromEntries(Object.entries(body).filter(([key]) => ['reasoning_effort', 'thinking'].includes(key)))
        ).toEqual(expected);
    });

    test.each([
        ['none', { thinking: { type: 'disabled' } }],
        ['max', { reasoning_effort: 'max', thinking: { type: 'enabled' } }]
    ] as const)(
        'preserves gateway reasoning fields for a GPT model with effort %s',
        async (reasoningEffort, expected) => {
            const model = new ModelInstance(
                'openai/gpt-5.2',
                'https://api.openai.com.gateway.test/v1',
                'test-key',
                true
            );
            const adapter = createAdapterWithModelInstance(plainCompletionResponse, model);
            await adapter.completeText(createChatContext(), false, {}, { reasoningEffort });
            expect((adapter as any).client.chat.completions.create.mock.calls[0][0]).toMatchObject(expected);
        }
    );

    test('Chat Completions 端点保留 max 档位', async () => {
        for (const baseURL of ['https://api.openai.com/v1', 'https://gateway.test/v1']) {
            const model = new ModelInstance('gpt-6-sol', baseURL, 'test-key', true);
            const adapter = createAdapterWithModelInstance(plainCompletionResponse, model);
            await adapter.completeText(createChatContext(), false, {}, { reasoningEffort: 'max' });
            expect((adapter as any).client.chat.completions.create.mock.calls[0][0].reasoning_effort).toBe('max');
        }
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

        expect(usage?.cache_read_input_tokens).toBeUndefined();
        expect(usage?.input_tokens).toBe(300);
    });

    test('只返回总用量时保留上下文估算', () => {
        expect(getContextTokensFromUsage(OpenAIAdapter.parseUsage({ total_tokens: 120 }))).toBe(120);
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
