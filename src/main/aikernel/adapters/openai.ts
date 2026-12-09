/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import { assertRequestBudget, fitRequestOutputTokens } from '../compaction/request-budget.js';
import { type TextCompletionResult } from '../compaction/compact-error.js';
import { OpenAI } from 'openai';
import iconv from 'iconv-lite';
import {
    AssistantMessage,
    AssistantResponse,
    ChatContext,
    ToolCallUpdateChunk,
    type ToolCallUpdate,
    Usage
} from '../messages.js';
import { ModelInstance } from '../../utils/setting.js';
import { logger } from '../../utils/logger.js';
import { fetchModelUrl } from '../../utils/model-network.js';
import { extractErrorMessage } from './http-error.js';
import { withHydratedToolImages } from '../task/image-externalization.js';
import { resolveStreamIdleTimeoutMs, withStreamIdleTimeout } from '../../utils/stream-timeout.js';
import {
    classifyModelRequestError,
    parseModelErrorResponse,
    readModelErrorEnvelope
} from '../../utils/model-request-error.js';
import { type AdapterMessageBuildOptions } from './context.js';
import {
    BaseChatAdapter,
    asRecord,
    normalizedTotal,
    readTokenCount,
    type BaseAdapterRequestOptions,
    type ChatAdapter
} from './base.js';
import {
    resolveOpenAIDialect,
    OpenAIRequestBuilder,
    type DialectModel,
    type OpenAIDialect,
    type OpenAIDialectDecoder
} from './dialect/index.js';

export type OpenAIAdapterRequestOptions = BaseAdapterRequestOptions;

/**
 * 读取命中缓存的输入 tokens。
 * DeepSeek 原生接口返回 prompt_cache_hit_tokens，OpenAI 兼容接口返回 prompt_tokens_details.cached_tokens。
 */
function readCacheReadInputTokens(rawUsage: Record<string, unknown>): number | undefined {
    const details = asRecord(rawUsage['prompt_tokens_details']);
    return (
        readTokenCount(rawUsage, 'prompt_cache_hit_tokens') ??
        (details ? readTokenCount(details, 'cached_tokens') : undefined)
    );
}

function tryParseJson(value: string): unknown | undefined {
    try {
        return JSON.parse(value);
    } catch {
        return undefined;
    }
}

function extractJsonStringField(value: string, fieldName: string): string | undefined {
    const match = new RegExp(`"${fieldName}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`).exec(value);
    if (!match) {
        return undefined;
    }

    const parsed = tryParseJson(`"${match[1]}"`);
    return typeof parsed === 'string' ? parsed : undefined;
}

function extractCompletionErrorMessage(value: unknown): string | undefined {
    if (!value || typeof value !== 'object') {
        return undefined;
    }

    const record = value as Record<string, unknown>;
    if (typeof record.answer === 'string' && typeof record.status === 'string' && record.status !== 'SUCCESS') {
        return `${record.status}: ${record.answer}`;
    }

    if (record.error && typeof record.error === 'object') {
        const error = record.error as Record<string, unknown>;
        if (typeof error.message === 'string') {
            return error.message;
        }
    }

    return undefined;
}

function parseSseCompletionText(response: unknown): string | undefined {
    if (typeof response !== 'string' || !response.includes('data:')) {
        return undefined;
    }

    let content = '';
    let sawFrame = false;
    let sawContent = false;

    for (const line of response.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) {
            continue;
        }

        sawFrame = true;
        const payload = trimmed.slice('data:'.length).trim();
        if (!payload || payload === '[DONE]') {
            continue;
        }

        const parsed = tryParseJson(payload);
        if (parsed !== undefined) {
            const errorMessage = extractCompletionErrorMessage(parsed);
            if (errorMessage) {
                throw new Error(errorMessage);
            }

            const choice = Array.isArray((parsed as any).choices) ? (parsed as any).choices[0] : undefined;
            const messageContent = choice?.message?.content;
            if (typeof messageContent === 'string') {
                sawContent = true;
                content += messageContent;
                continue;
            }

            const deltaContent = choice?.delta?.content;
            if (typeof deltaContent === 'string') {
                sawContent = true;
                content += deltaContent;
            }
            continue;
        }

        const status = extractJsonStringField(payload, 'status');
        const answer = extractJsonStringField(payload, 'answer');
        if (status && status !== 'SUCCESS' && answer) {
            throw new Error(`${status}: ${answer}`);
        }

        const fallbackContent = extractJsonStringField(payload, 'content');
        if (fallbackContent !== undefined) {
            sawContent = true;
            content += fallbackContent;
        }
    }

    return sawFrame && sawContent ? content : undefined;
}

/**
 * 把非 2xx 的错误 body 换成 `{ error: { message } }` 再交回 SDK。
 *
 * SDK 处理原本平铺的 `{ code, message }` 时会丢成 "403 status code (no body)"。
 */
async function normalizeErrorResponse(response: Response): Promise<Response> {
    const rawText = await response.text().catch(() => '');
    const envelope = readModelErrorEnvelope(rawText);
    const message = extractErrorMessage(response.status, response.statusText, rawText, envelope);
    const errorBody = { ...envelope.body, message };

    const headers = new Headers(response.headers);
    const requestError = parseModelErrorResponse(
        {
            provider: 'openai',
            status: response.status,
            statusText: response.statusText,
            headers,
            rawText
        },
        envelope
    );
    if (classifyModelRequestError(requestError) === 'non_retryable') {
        headers.set('x-should-retry', 'false');
    }

    headers.delete('content-length');
    headers.delete('content-encoding');
    return new Response(
        JSON.stringify({ ...(envelope.root !== envelope.body ? envelope.root : {}), error: errorBody }),
        {
            status: response.status,
            statusText: response.statusText,
            headers
        }
    );
}

/**
 * OpenAI-compatible chat/embedding protocol adapter.
 *
 * 厂商方言（如 Google AI Studio 的 thought signature / thinking_config）全部由
 * adapters/dialect 的 wire dialect 承担：本类只做请求编排，不再出现端点分支。
 */
export class OpenAIAdapter extends BaseChatAdapter implements ChatAdapter {
    private readonly client: OpenAI;
    private readonly dialect: OpenAIDialect;
    private readonly builder: OpenAIRequestBuilder;

    constructor(modelInstance: ModelInstance) {
        super(modelInstance);
        this.dialect = resolveOpenAIDialect(modelInstance);
        this.builder = this.dialect.createRequestBuilder(modelInstance);
        this.client = new OpenAI({
            apiKey: modelInstance.api_key,
            baseURL: modelInstance.base_url,
            defaultHeaders: modelInstance.custom_headers
                ? Object.fromEntries(
                      Object.entries(modelInstance.custom_headers).map(([k, v]) => [
                          k,
                          iconv.encode(v, 'latin1').toString('latin1')
                      ])
                  )
                : undefined,
            fetch: async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
                const response = await fetchModelUrl(modelInstance, url, init);
                return response.ok ? response : await normalizeErrorResponse(response);
            }
        });
    }

    /**
     * 推理相关请求参数完全由方言产出：default 方言承担标准 OpenAI 兼容行为，
     * adapter 不再持有任何厂商分支。
     */
    private requestReasonOptions(
        requestOptions?: OpenAIAdapterRequestOptions,
        includeThoughts = false
    ): Record<string, unknown> {
        const reasoningEffort = requestOptions?.reasoningEffort ?? this.modelInstance.reasoning_effort;
        const policy = this.dialect.policy;
        return policy.reasoningParams?.(this.modelInstance, reasoningEffort, { includeThoughts }) ?? {};
    }

    private requestTransportOptions(requestOptions?: OpenAIAdapterRequestOptions): OpenAI.RequestOptions | undefined {
        const headers = this.requestHeaders(requestOptions);
        if (!headers && !requestOptions?.signal && !requestOptions?.disableInternalRetry) return undefined;
        return {
            headers,
            signal: requestOptions?.signal,
            ...(requestOptions?.disableInternalRetry && { maxRetries: 0 })
        };
    }

    /**
     * 解析用量。
     * 统一语义：input_tokens 只统计未命中缓存的输入，命中与写入缓存分别通过 cache_* 字段表达。
     */
    static parseUsage(rawUsage: unknown): Usage | undefined {
        const usage = Usage.fromRaw(rawUsage);
        if (!usage) {
            return undefined;
        }

        const candidate = asRecord(rawUsage);
        const cacheReadInputTokens =
            (candidate ? readCacheReadInputTokens(candidate) : undefined) ?? usage.cache_read_input_tokens;
        const cacheCreationInputTokens = usage.cache_creation_input_tokens;

        // 兼容接口通常不返回 input_tokens，此处在缺少该字段时从 prompt_tokens 中扣除缓存部分。
        const inputTokens =
            usage.input_tokens ??
            (usage.prompt_tokens !== undefined
                ? Math.max(0, usage.prompt_tokens - (cacheReadInputTokens ?? 0) - (cacheCreationInputTokens ?? 0))
                : undefined);

        return new Usage(
            usage.prompt_tokens,
            usage.completion_tokens,
            normalizedTotal(usage.prompt_tokens, usage.completion_tokens, usage.total_tokens),
            {
                input_tokens: inputTokens,
                // 兼容接口通常只返回 completion_tokens；与 Anthropic 一致地回填 output_tokens，
                // 使上下文估算的 input + cache + output 求和口径在三条协议下完全相同。
                output_tokens: usage.output_tokens ?? usage.completion_tokens,
                cache_creation_input_tokens: cacheCreationInputTokens,
                cache_read_input_tokens: cacheReadInputTokens
            }
        );
    }

    /**
     * 构建请求消息。
     *
     * @param model 决定方言判定；省略时按标准 OpenAI 兼容行为序列化。
     */
    static buildMessages(
        chatContext: ChatContext,
        supportsVision: boolean = true,
        options: AdapterMessageBuildOptions = {},
        model?: DialectModel
    ): object[] {
        return resolveOpenAIDialect(model)
            .createRequestBuilder(model)
            .buildMessages(chatContext, supportsVision, options);
    }

    static buildToolOptions(chatContext: ChatContext): object {
        return new OpenAIRequestBuilder().buildToolOptions(chatContext);
    }

    static parseResponse(
        openaiResponse: any,
        decoder?: OpenAIDialectDecoder,
        earlierCallUpdates?: ToolCallUpdate[]
    ): AssistantResponse {
        const choices = openaiResponse['choices'];
        const choice = choices && choices.length > 0 ? choices[0] : undefined;
        const raw = choice?.delta ?? choice?.message;
        let response: AssistantResponse;

        if (choice === undefined) {
            response = new AssistantResponse(new AssistantMessage(), null);
        } else if (raw != null) {
            const message =
                decoder?.parseRawMessage(raw, earlierCallUpdates) ?? AssistantMessage.parseOpenAIMessage(raw);
            response = new AssistantResponse(message, choice.finish_reason ?? null);
        } else if (typeof choice?.finish_reason === 'string' && choice.finish_reason.length > 0) {
            response = new AssistantResponse(new AssistantMessage(), choice.finish_reason);
        } else {
            logger.error('invalid openai response', choice);
            throw new Error('invalid openai response');
        }

        const usage = OpenAIAdapter.parseUsage(openaiResponse['usage']);
        if (usage) {
            response.usage = usage;
        }
        return response;
    }

    private createDecoder() {
        return this.dialect.createDecoder(this.modelInstance);
    }

    private async buildRequestMessages(
        chatContext: ChatContext,
        supportsVision: boolean,
        options: AdapterMessageBuildOptions
    ): Promise<object[]> {
        return this.builder.buildMessages(
            chatContext,
            supportsVision,
            await withHydratedToolImages(chatContext, supportsVision, options)
        );
    }

    async completeTextWithMetadata(
        chatContext: ChatContext,
        supportsVision = true,
        options: AdapterMessageBuildOptions = {},
        requestOptions?: OpenAIAdapterRequestOptions
    ): Promise<TextCompletionResult> {
        const messages = await this.buildRequestMessages(chatContext, supportsVision, options);
        const output = this.requestMaxCompletionTokens(requestOptions);
        if (requestOptions?.contextBudget) assertRequestBudget(messages, output, requestOptions.contextBudget.window);
        const response: any = await this.client.chat.completions.create(
            {
                model: this.modelInstance.model_name,
                messages: messages as OpenAI.ChatCompletionMessageParam[],
                max_completion_tokens: output,
                ...this.requestReasonOptions(requestOptions)
            },
            { ...this.requestTransportOptions(requestOptions), maxRetries: 0 }
        );
        // Some compatible providers return SSE even for a non-streaming request.
        if (typeof response === 'string' && response.includes('data:')) {
            const merged: TextCompletionResult = { text: '', reasoningLength: 0 };
            try {
                for (const line of response.split(/\r?\n/)) {
                    if (!line.startsWith('data:')) continue;
                    const data = line.slice(5).trim();
                    if (!data || data === '[DONE]') continue;
                    const chunk = JSON.parse(data);
                    if (chunk.error) {
                        merged.protocolError = 'api_error';
                        break;
                    }
                    const choice = chunk.choices?.[0];
                    const part = choice?.delta ?? choice?.message;
                    if (part?.content != null && typeof part.content !== 'string') merged.protocolError = 'content';
                    else merged.text += part?.content ?? '';
                    merged.reasoningLength +=
                        typeof part?.reasoning_content === 'string' ? part.reasoning_content.length : 0;
                    merged.finishReason = choice?.finish_reason ?? merged.finishReason;
                    merged.usage = OpenAIAdapter.parseUsage(chunk.usage) ?? merged.usage;
                }
                if (!merged.finishReason) merged.protocolError = 'incomplete_stream';
            } catch {
                merged.protocolError = 'invalid_sse';
            }
            await this.notifyUsage(requestOptions, merged.usage, 'completeText');
            return merged;
        }
        const choice = response?.choices?.[0];
        const content = choice?.message?.content;
        const usage = OpenAIAdapter.parseUsage(response?.usage);
        await this.notifyUsage(requestOptions, usage, 'completeText');
        return {
            text: typeof content === 'string' ? content : '',
            reasoningLength:
                typeof choice?.message?.reasoning_content === 'string' ? choice.message.reasoning_content.length : 0,
            finishReason: choice?.finish_reason,
            choicesCount: Array.isArray(response?.choices) ? response.choices.length : undefined,
            usage,
            protocolError:
                response?.error ||
                !Array.isArray(response?.choices) ||
                (response.choices.length > 0 && (!choice?.message || (content != null && typeof content !== 'string')))
                    ? 'invalid_response'
                    : undefined
        };
    }

    async completeText(
        chatContext: ChatContext,
        supportsVision: boolean = true,
        options: AdapterMessageBuildOptions = {},
        requestOptions?: OpenAIAdapterRequestOptions
    ): Promise<string> {
        const messages = await this.buildRequestMessages(chatContext, supportsVision, options);
        const maxCompletionTokens = this.requestMaxCompletionTokens(requestOptions);
        const response = await this.runRequest(
            () =>
                this.client.chat.completions.create(
                    {
                        model: this.modelInstance.model_name,
                        messages: messages as OpenAI.ChatCompletionMessageParam[],
                        max_completion_tokens: maxCompletionTokens,
                        ...this.requestReasonOptions(requestOptions)
                    },
                    this.requestTransportOptions(requestOptions)
                ),
            requestOptions
        );

        const sseText = parseSseCompletionText(response);
        if (sseText !== undefined) {
            return sseText;
        }

        const completionErrorMessage = extractCompletionErrorMessage(response);
        if (completionErrorMessage) {
            throw new Error(completionErrorMessage);
        }

        if (!Array.isArray(response.choices)) {
            logger.error('unsupported openai response: ' + JSON.stringify(response, undefined, 2));
            throw new Error('unsupported openai response type');
        }

        if (response.choices.length === 0) {
            logger.warn(
                `openai returned empty choices for model ${this.modelInstance.model_name}, ` +
                    `attempting streaming fallback`
            );
            try {
                const streamedText = await this.collectStreamText(chatContext, supportsVision, options, requestOptions);
                if (streamedText) {
                    logger.info(`streaming fallback succeeded for model ${this.modelInstance.model_name}`);
                    return streamedText;
                }
            } catch (streamErr) {
                logger.warn(`streaming fallback also failed for model ${this.modelInstance.model_name}: ${streamErr}`);
            }
            logger.warn(
                `openai returned empty choices for model ${this.modelInstance.model_name}, ` +
                    `returning empty string as fallback`
            );
            return '';
        }

        if (response.choices.length > 1) {
            logger.warn(
                `openai returned ${response.choices.length} choices for non-streaming request, using first choice`
            );
        }

        await this.notifyUsage(requestOptions, OpenAIAdapter.parseUsage((response as any).usage), 'completeText');
        return response.choices[0].message.content ?? '';
    }

    /**
     * 通过流式请求收集完整文本，作为非流式请求返回空时的兜底方案。
     * 某些 provider（如 minimax）的非流式 API 存在 bug 会返回空 choices，
     * 但流式模式工作正常。
     */
    private async collectStreamText(
        chatContext: ChatContext,
        supportsVision: boolean,
        options: AdapterMessageBuildOptions,
        requestOptions?: OpenAIAdapterRequestOptions
    ): Promise<string> {
        let text = '';
        for await (const chunk of this.streamComplete(chatContext, supportsVision, options, requestOptions)) {
            for (const part of chunk.content.content) {
                if (part.type === 'text') {
                    text += part.text;
                } else if (part.type === 'error') {
                    throw new Error(part.message || part.title || 'streaming fallback failed');
                }
            }
        }
        return text;
    }

    async complete(
        chatContext: ChatContext,
        supportsVision: boolean = true,
        options: AdapterMessageBuildOptions = {},
        requestOptions?: OpenAIAdapterRequestOptions
    ): Promise<AssistantResponse> {
        const messages = await this.buildRequestMessages(chatContext, supportsVision, options);
        const toolOptions = this.builder.buildToolOptions(chatContext);
        const maxCompletionTokens = this.requestMaxCompletionTokens(requestOptions);
        const response = await this.runRequest(
            () =>
                this.client.chat.completions.create(
                    {
                        model: this.modelInstance.model_name,
                        messages: messages as OpenAI.ChatCompletionMessageParam[],
                        max_completion_tokens: maxCompletionTokens,
                        ...toolOptions,
                        ...this.requestReasonOptions(requestOptions, true)
                    },
                    this.requestTransportOptions(requestOptions)
                ),
            requestOptions
        );
        const parsed = OpenAIAdapter.parseResponse(response, this.createDecoder());
        await this.notifyUsage(requestOptions, parsed.usage, 'complete');
        return parsed;
    }

    async *streamComplete(
        chatContext: ChatContext,
        supportsVision: boolean = true,
        options: AdapterMessageBuildOptions = {},
        requestOptions?: OpenAIAdapterRequestOptions
    ): AsyncIterable<AssistantResponse> {
        const messages = await this.buildRequestMessages(chatContext, supportsVision, options);
        const toolOptions = this.builder.buildToolOptions(chatContext);
        let maxCompletionTokens = this.requestMaxCompletionTokens(requestOptions);
        if (requestOptions?.contextBudget)
            maxCompletionTokens = fitRequestOutputTokens(
                { messages, ...toolOptions },
                maxCompletionTokens,
                requestOptions.contextBudget.window,
                requestOptions.contextBudget.inputEstimate,
                requestOptions.contextBudget.requireBelowTrigger
            );
        if (logger) {
            const hasImages = messages.some(
                (message: any) =>
                    Array.isArray(message.content) && message.content.some((part: any) => part.type === 'image_url')
            );
            if (hasImages) {
                logger.info(
                    `streamComplete: sending ${messages.length} messages with inline images (visionSupported=${supportsVision})`
                );
            }
        }

        requestOptions?.onBudgetValidated?.();
        try {
            let finalUsage: Usage | undefined;
            const decoder = this.createDecoder();
            const stream = await this.runRequest(
                () =>
                    this.client.chat.completions.create(
                        {
                            model: this.modelInstance.model_name,
                            messages: messages as OpenAI.ChatCompletionMessageParam[],
                            max_completion_tokens: maxCompletionTokens,
                            stream: true,
                            stream_options: { include_usage: true },
                            ...toolOptions,
                            ...this.requestReasonOptions(requestOptions, true)
                        },
                        this.requestTransportOptions(requestOptions)
                    ),
                requestOptions
            );

            // 首个分块前按模型整体超时等待（可能在思考），开始输出后中途静默超过空闲间隔就断开重试
            const totalTimeoutMs = this.modelInstance.getTimeoutMs();
            for await (const chunk of withStreamIdleTimeout(
                stream,
                resolveStreamIdleTimeoutMs(totalTimeoutMs),
                () => stream.controller?.abort(),
                { firstValueTimeoutMs: totalTimeoutMs }
            )) {
                const earlierCallUpdates: ToolCallUpdate[] = [];
                const parsed = OpenAIAdapter.parseResponse(chunk, decoder, earlierCallUpdates);
                if (earlierCallUpdates.length) {
                    const update = new ToolCallUpdateChunk(earlierCallUpdates);
                    // A hook can stop at a new declaration in the same SSE event. Deliver updates to accepted calls first.
                    if (parsed.content.content.length) yield new AssistantResponse(update);
                    else parsed.content = update;
                }
                if (parsed.usage) {
                    finalUsage = parsed.usage;
                }
                yield parsed;
            }
            await this.notifyUsage(requestOptions, finalUsage, 'streamComplete');
        } catch (err) {
            yield this.streamErrorResponse(err, messages, 'openai', 'OpenAI');
        }
    }

    async verify(extraHeaders?: Record<string, string>): Promise<void> {
        const { data, response }: any = await this.runRequest(() =>
            this.client.chat.completions
                .create(
                    {
                        model: this.modelInstance.model_name,
                        messages: [{ role: 'user', content: 'Hi' }],
                        max_completion_tokens: 8
                    },
                    extraHeaders && Object.keys(extraHeaders).length > 0 ? { headers: extraHeaders } : undefined
                )
                .withResponse()
        );
        // 部分 OpenAI 兼容服务对非流式请求也返回 text/event-stream 响应头；SDK 按
        // content-type 解析非 JSON 头时走 text() 分支，会把 JSON body 作为字符串
        // 返回。仅对该响应头自行解析字符串后再校验 choices，其他非 JSON 头的
        // 字符串响应维持失败。
        const mediaType = (response.headers.get('content-type') ?? '').split(';')[0]?.trim();
        const parsed = typeof data === 'string' && mediaType === 'text/event-stream' ? tryParseJson(data) : data;
        if (!parsed?.choices?.[0]) {
            throw new Error('模型返回结果异常');
        }
    }

    async embed(text: string): Promise<number[]> {
        const response = await this.client.embeddings.create({
            model: this.modelInstance.model_name,
            input: text
        });
        return response.data[0].embedding;
    }

    async batchEmbed(texts: string[], batchSize: number = 64): Promise<number[][]> {
        const embeddings: number[][] = [];
        for (let i = 0; i < texts.length; i += batchSize) {
            logger.info(`progress ${i} / ${texts.length}`);
            const batch = texts.slice(i, i + batchSize);
            const response = await this.client.embeddings.create({
                model: this.modelInstance.model_name,
                input: batch
            });
            if (!Array.isArray(response.data)) {
                const err = new Error('Invalid embedding response: expected data array') as Error & { status?: number };
                err.status = 502;
                throw err;
            }
            embeddings.push(...response.data.sort((a, b) => a.index - b.index).map((data) => data.embedding));
        }
        return embeddings;
    }
}
