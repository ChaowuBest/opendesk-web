import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { AnthropicAdapter } from '../../../main/aikernel/adapters/anthropic.js';
import { OpenAIAdapter } from '../../../main/aikernel/adapters/openai.js';
import { OpenAIResponseAdapter } from '../../../main/aikernel/adapters/openai-response.js';
import { ChatContext, UserMessage } from '../../../main/aikernel/messages.js';
import { estimateRequestPayloadTokens } from '../../../main/aikernel/compaction/request-budget.js';
import { ModelInstance } from '../../../main/utils/setting.js';

afterEach(() => jest.restoreAllMocks());

describe.each(['openai', 'anthropic'] as const)('%s final output budget', (provider) => {
    test('sends an unknown-window request using the output fallback without a budget assertion', async () => {
        const model = new ModelInstance('unknown-local-model', 'https://example.invalid', 'test-key', true);
        const context = new ChatContext();
        context.appendMessage(new UserMessage('hello'));
        const adapter = provider === 'openai' ? new OpenAIAdapter(model) : new AnthropicAdapter(model);
        const send = jest.fn(async function* (_body: object) {});
        if (adapter instanceof OpenAIAdapter) {
            (adapter as any).client = { chat: { completions: { create: send } } };
        } else {
            jest.spyOn(adapter as any, 'streamMessages').mockImplementation(send);
        }

        for await (const _chunk of adapter.streamComplete(context, false)) {
            // The mocked transport produces no response chunks.
        }

        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0]).toMatchObject(
            provider === 'openai' ? { max_completion_tokens: 16384 } : { max_tokens: 16384 }
        );
    });

    function createRequest(inputEstimate: number, outputLimit?: number, tailText?: string) {
        const model = new ModelInstance('budget-test-model', 'https://example.com', 'test-key', true);
        model.max_output_tokens = 384000;
        const context = new ChatContext();
        context.appendMessage(new UserMessage('hello'));
        const adapter = provider === 'openai' ? new OpenAIAdapter(model) : new AnthropicAdapter(model);
        const send = jest.fn(async function* (_body: object) {});
        if (adapter instanceof OpenAIAdapter) {
            (adapter as any).client = { chat: { completions: { create: send } } };
        } else {
            jest.spyOn(adapter as any, 'streamMessages').mockImplementation(send);
        }
        const options = { requestTailText: tailText };
        const payload =
            provider === 'openai'
                ? {
                      messages: OpenAIAdapter.buildMessages(context, false, options),
                      ...OpenAIAdapter.buildToolOptions(context)
                  }
                : {
                      ...AnthropicAdapter.buildMessages(context, false, options),
                      ...AnthropicAdapter.buildToolOptions(context)
                  };
        const stream = adapter.streamComplete(context, false, options, {
            ...(outputLimit === undefined ? {} : { maxCompletionTokens: outputLimit }),
            contextBudget: { window: 512000, inputEstimate }
        });
        return { stream, send, payload };
    }

    test.each([undefined, 384000])('fits a large output limit %s to the remaining window', async (outputLimit) => {
        const { stream, send } = createRequest(300000, outputLimit);
        for await (const _chunk of stream) {
            // The mocked transport produces no response chunks.
        }
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0]).toMatchObject(
            provider === 'openai' ? { max_completion_tokens: 202000 } : { max_tokens: 202000 }
        );
    });

    test.each([undefined, 4096])('preserves an output limit %s that already fits', async (outputLimit) => {
        const { stream, send } = createRequest(20000, outputLimit);
        for await (const _chunk of stream) {
            // The mocked transport produces no response chunks.
        }
        expect(send).toHaveBeenCalledTimes(1);
        const output = outputLimit ?? 384000;
        expect(send.mock.calls[0][0]).toMatchObject(
            provider === 'openai' ? { max_completion_tokens: output } : { max_tokens: output }
        );
    });

    test('uses the final payload when tail text exceeds the earlier input estimate', async () => {
        const { stream, send, payload } = createRequest(300000, 384000, 'x'.repeat(1400000));
        const finalInput = estimateRequestPayloadTokens(payload);
        expect(finalInput).toBeGreaterThan(300000);
        for await (const _chunk of stream) {
            // The mocked transport produces no response chunks.
        }
        expect(send).toHaveBeenCalledTimes(1);
        const body = send.mock.calls[0][0] as Record<string, number>;
        const output = provider === 'openai' ? body.max_completion_tokens : body.max_tokens;
        expect(finalInput + output + 10000).toBe(512000);
    });

    test('rejects an input that leaves no room for even one output token', async () => {
        const { stream, send } = createRequest(502000);
        await expect(stream[Symbol.asyncIterator]().next()).rejects.toMatchObject({ code: 'context_limit' });
        expect(send).not.toHaveBeenCalled();
    });
});

describe('Responses 请求预算', () => {
    const model = () => new ModelInstance('budget-test-model', 'https://example.invalid', 'key', true);

    test('超窗时不发送请求，也不触发校验成功回调', async () => {
        const adapter = new OpenAIResponseAdapter(model());
        const create = jest.fn();
        (adapter as any).client = { responses: { create } };
        const onBudgetValidated = jest.fn();
        const options = { contextBudget: { window: 1000, inputEstimate: 960 }, onBudgetValidated };
        await expect(
            adapter.streamComplete(new ChatContext(), false, {}, options)[Symbol.asyncIterator]().next()
        ).rejects.toMatchObject({ code: 'context_limit' });
        await expect(adapter.completeTextWithMetadata(new ChatContext(), false, {}, options)).rejects.toMatchObject({
            code: 'context_limit'
        });
        expect(create).not.toHaveBeenCalled();
        expect(onBudgetValidated).not.toHaveBeenCalled();
    });

    test('按剩余窗口裁剪输出额度，并传递取消信号与禁用重试设置', async () => {
        const adapter = new OpenAIResponseAdapter(model());
        const create = jest.fn(async function* () {
            yield { type: 'response.completed', response: { status: 'completed' } };
        });
        (adapter as any).client = { responses: { create } };
        const signal = new AbortController().signal;
        for await (const _ of adapter.streamComplete(
            new ChatContext(),
            false,
            {},
            {
                contextBudget: { window: 1000, inputEstimate: 600 },
                signal,
                disableInternalRetry: true
            }
        )) {
            /* 消耗完整事件流。 */
        }
        expect(create).toHaveBeenCalledWith(
            expect.objectContaining({ max_output_tokens: 350 }),
            expect.objectContaining({ signal, maxRetries: 0 })
        );
    });

    test('按图片而不是 base64 文本估算 Responses 图片输入', () => {
        const image = 'data:image/png;base64,' + 'A'.repeat(100000);
        expect(estimateRequestPayloadTokens({ type: 'input_image', image_url: image })).toBe(
            estimateRequestPayloadTokens({ type: 'image_url', image_url: { url: image } })
        );
    });

    test('does not count Responses ciphertext as prompt text', async () => {
        const adapter = new OpenAIResponseAdapter(model());
        const body = {
            status: 'completed',
            output: [
                {
                    type: 'reasoning',
                    id: 'rs_1',
                    encrypted_content: 'x'.repeat(110000),
                    summary: [{ type: 'summary_text', text: 'summary' }]
                }
            ]
        };
        const create = jest.fn(async function* () {
            yield { type: 'response.completed', response: { status: 'completed' } };
        });
        (adapter as any).client = { responses: { create } };
        const context = new ChatContext();
        const scope = (adapter as any).replayScope();
        context.appendMessage(OpenAIResponseAdapter.parseResponseBody(body, scope).content);
        const stream = adapter.streamComplete(
            context,
            false,
            {},
            {
                maxCompletionTokens: 4096,
                contextBudget: { window: 32000, inputEstimate: 1500, requireBelowTrigger: true }
            }
        );
        for await (const _ of stream) {
            /* drain */
        }
        expect(create).toHaveBeenCalledWith(
            expect.objectContaining({
                max_output_tokens: 4096,
                input: [expect.objectContaining({ encrypted_content: body.output[0].encrypted_content })]
            }),
            undefined
        );
    });
});
