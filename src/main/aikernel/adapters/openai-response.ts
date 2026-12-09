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

import { t } from '../../../locale/index.js';
import { createHash } from 'node:crypto';
import { OpenAI } from 'openai';
import {
    AssistantMessage,
    AssistantResponse,
    ChatContext,
    TextMessagePart,
    ToolCall,
    ToolCallMessagePart,
    Usage,
    UserMessage,
    type AssistantMessagePart,
    type ResponsesReasoningReplay
} from '../messages.js';
import { ModelInstance } from '../../utils/setting.js';
import { logger } from '../../utils/logger.js';
import { fetchModelUrl } from '../../utils/model-network.js';
import { ModelRequestError, normalizeModelRequestError } from '../../utils/model-request-error.js';
import { lookupKnownReasoningEfforts } from '../../utils/model-context.js';
import { resolveStreamIdleTimeoutMs, withStreamIdleTimeout } from '../../utils/stream-timeout.js';
import {
    BaseChatAdapter,
    asRecord,
    normalizeOpenAIErrorResponse,
    readTokenCount,
    type BaseAdapterRequestOptions,
    type ChatAdapter
} from './base.js';
import { type TextCompletionResult } from '../compaction/compact-error.js';
import { assertRequestBudget, fitRequestOutputTokens } from '../compaction/request-budget.js';
import {
    buildContextProjection,
    buildToolDefinitions,
    buildToolResultContent,
    resolveAssistantMessageParts,
    type AdapterContextProjection,
    type AdapterMessageBuildOptions
} from './context.js';
import { withHydratedToolImages } from '../task/image-externalization.js';

export type OpenAIResponseAdapterRequestOptions = BaseAdapterRequestOptions;

/** OpenAI Responses API 的 input item，语义等价于 chat completions 的 messages。 */
type ResponsesInputItem = Record<string, unknown>;

interface StreamToolCall {
    itemId?: string;
    callId?: string;
    name?: string;
    args?: string;
    index?: number;
    done: boolean;
}

/**
 * OpenAI Responses API (`/v1/responses`) 协议适配器。
 *
 * 与 Chat Completions 的关键差异：
 * - 工具调用与 reasoning 可以共存（GPT-5.6 起 chat/completions 已禁止二者并存）；
 * - 消息用 `input` items 表达，按原顺序回放 assistant 输出，工具结果单独附加；
 * - 工具定义是平铺的 `{ type, name, parameters }`；
 * - 文本与工具参数通过独立的 SSE 事件下发；
 * - 推理档位字段为 `reasoning.effort`，取值与 OpenDesk 档位同名（仅 max → xhigh）。
 */
export class OpenAIResponseAdapter extends BaseChatAdapter implements ChatAdapter {
    private readonly client: OpenAI;

    constructor(modelInstance: ModelInstance) {
        super(modelInstance);
        this.client = new OpenAI({
            apiKey: modelInstance.api_key,
            baseURL: modelInstance.base_url,
            defaultHeaders: modelInstance.custom_headers ? this.sanitizedCustomHeaders() : undefined,
            fetch: async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
                const response = await fetchModelUrl(modelInstance, url, init);
                return response.ok ? response : await normalizeOpenAIErrorResponse(response, 'openai-response');
            }
        });
    }

    private replayScope(requestOptions?: OpenAIResponseAdapterRequestOptions): string {
        const headers = new Map<string, string>();
        for (const [name, value] of [
            ...Object.entries(this.modelInstance.custom_headers ?? {}),
            ...Object.entries(requestOptions?.extraHeaders ?? {})
        ]) {
            const key = name.toLowerCase();
            if (!/^(?:span_id|trace_id|traceparent|tracestate|request-id|x-request-id)$/.test(key))
                headers.set(key, value);
        }
        return createHash('sha256')
            .update(
                JSON.stringify([
                    this.client.baseURL,
                    this.modelInstance.model_name,
                    this.client.apiKey,
                    this.client.organization,
                    this.client.project,
                    [...headers].sort(([a], [b]) => a.localeCompare(b)),
                    // Earlier history put the system prompt and TailCard in different fields.
                    ...(this.usesTurnInstructions() ? ['turn-instructions'] : [])
                ])
            )
            .digest('hex');
    }

    private usesTurnInstructions(): boolean {
        return /(?:^|\/)gpt-6[._-]2(?:$|[._-])/i.test(this.modelInstance.model_name);
    }

    static buildInput(
        chatContext: ChatContext,
        supportsVision: boolean,
        options: AdapterMessageBuildOptions,
        replayScope?: string
    ): { instructions?: string; input: ResponsesInputItem[] } {
        const projection = buildContextProjection(chatContext, options);
        const input: ResponsesInputItem[] = [];
        for (const message of projection.messages) {
            if (message instanceof AssistantMessage) {
                OpenAIResponseAdapter.appendAssistantItems(
                    input,
                    resolveAssistantMessageParts(projection, message),
                    projection,
                    supportsVision,
                    replayScope
                );
            } else {
                const content =
                    message instanceof UserMessage
                        ? message.content.flatMap((part) => {
                              if (part.type === 'image_url' && !part.file_path) {
                                  return supportsVision && part.image_url.url
                                      ? [inputImage(part.image_url.url, part.image_url.detail)]
                                      : [];
                              }
                              const text = part.type === 'text' ? part.text : part.toModelText();
                              return [inputText(text)];
                          })
                        : [inputText(message.toModelText())];
                input.push({ role: 'user', content });
            }
        }
        return { instructions: projection.systemPrompt?.content, input };
    }

    private static appendAssistantItems(
        input: ResponsesInputItem[],
        parts: ReadonlyArray<AssistantMessagePart>,
        projection: AdapterContextProjection,
        supportsVision: boolean,
        scope?: string
    ): void {
        let text = '';
        const flushText = () => {
            if (text.trim()) input.push({ role: 'assistant', content: text.trim() });
            text = '';
        };
        for (let index = 0; index < parts.length; index++) {
            const part = parts[index];
            const replay = part.responsesRound;
            if (replay) {
                let end = index;
                while (!parts[end].responsesRoundEnd && parts[end + 1] && !parts[end + 1].responsesRound) end++;
                const round = parts.slice(index, end + 1);
                if (replay.scope === scope && parts[end].responsesRoundEnd) {
                    flushText();
                    const calls = round.flatMap((entry) => (entry.type === 'tool_call' ? entry.toolcalls : []));
                    OpenAIResponseAdapter.appendToolRound(input, calls, projection, supportsVision, replay.items);
                    index = end;
                    continue;
                }
                // Older saved rounds only identify the visible summary inside the native replay.
                if (
                    parts[end].responsesRoundEnd &&
                    !round.some(
                        (entry) => entry.type === 'reasoning' && entry.source === 'responses_summary' && entry.content
                    )
                ) {
                    for (const item of replay.items) {
                        const summary = summaryTextOf(item);
                        if (summary) text += `<think>${summary}</think>`;
                    }
                }
            }
            if (part.type === 'text') {
                text += part.text;
            } else if (part.type === 'error') {
                text += `[错误] ${part.title}: ${part.message}`;
            } else if (part.type === 'tool_call') {
                if (!part.toolcalls.length) continue;
                flushText();
                OpenAIResponseAdapter.appendToolRound(input, part.toolcalls, projection, supportsVision);
            } else {
                const legacy = part.responsesReplay ?? [];
                const matchingItems = legacy.filter((entry) => entry.scope === scope);
                if (matchingItems.length) {
                    flushText();
                    input.push(...matchingItems.map(({ item }) => item));
                } else if (part.source === 'think_tag' || (part.source === 'responses_summary' && part.content)) {
                    text += `<think>${part.content}</think>`;
                } else if (part.source !== 'responses_summary') {
                    for (const { item } of legacy) {
                        const summary = summaryTextOf(item);
                        if (summary) text += `<think>${summary}</think>`;
                    }
                }
            }
        }
        flushText();
    }

    private static appendToolRound(
        input: ResponsesInputItem[],
        toolCalls: ToolCall[],
        projection: AdapterContextProjection,
        supportsVision: boolean,
        items: ResponsesInputItem[] = []
    ): void {
        const calls = new Map(
            toolCalls.flatMap((call) => {
                const args = call.getReplayArguments();
                return args === undefined ? [] : [[call.id, { call, args }] as const];
            })
        );
        const remaining = new Map(calls);
        for (const item of items) {
            if (item.type !== 'function_call') {
                input.push(item);
                continue;
            }
            if (typeof item.call_id !== 'string') continue;
            const entry = remaining.get(item.call_id);
            if (!entry) continue;
            input.push({ ...item, name: entry.call.tool_name, arguments: entry.args });
            remaining.delete(item.call_id);
        }
        for (const [callId, { call, args }] of remaining) {
            input.push({ type: 'function_call', call_id: callId, name: call.tool_name, arguments: args });
        }
        const images: ResponsesInputItem[] = [];
        for (const [callId, { call }] of calls) {
            input.push({
                type: 'function_call_output',
                call_id: callId,
                output: buildToolResultContent(call, projection.toolResultOverrides)
            });
            if (supportsVision) {
                for (const image of projection.hydratedToolImages?.get(callId) ?? call.getResultImages()) {
                    images.push(
                        inputText(`Image returned by ${call.tool_name} (${callId}).`),
                        inputImage(image.image_url)
                    );
                }
            }
        }
        if (images.length) input.push({ role: 'user', content: images });
    }

    private requestOptions(requestOptions?: OpenAIResponseAdapterRequestOptions): OpenAI.RequestOptions | undefined {
        const headers = this.requestHeaders(requestOptions);
        if (!headers && !requestOptions?.signal && !requestOptions?.disableInternalRetry) return undefined;
        return {
            headers,
            signal: requestOptions?.signal,
            ...(requestOptions?.disableInternalRetry && { maxRetries: 0 })
        };
    }

    private buildRequest(
        chatContext: ChatContext,
        supportsVision: boolean,
        options: AdapterMessageBuildOptions,
        maxOutputTokens: number,
        requestOptions?: OpenAIResponseAdapterRequestOptions,
        enableTools = false
    ) {
        const turnInstructions = this.usesTurnInstructions();
        const { instructions: systemPrompt, input } = OpenAIResponseAdapter.buildInput(
            chatContext,
            supportsVision,
            turnInstructions ? { ...options, requestTailText: undefined } : options,
            this.replayScope(requestOptions)
        );
        // GPT-6.2 applies top-level instructions to this turn after the replayed input.
        if (turnInstructions && systemPrompt) input.unshift({ role: 'developer', content: systemPrompt });
        const instructions = turnInstructions ? options.requestTailText?.trim() : systemPrompt;
        const supportedEffort = this.resolveReasoningEffort(
            requestOptions?.reasoningEffort ?? this.modelInstance.reasoning_effort
        );
        const effort = supportedEffort === 'max' ? 'xhigh' : supportedEffort;
        // 只有能真正产出 reasoning 的模型才追加 summary/include，避免对非推理模型发无效字段。
        const supportsReasoning = lookupKnownReasoningEfforts(this.modelInstance.model_name)?.some(
            (level) => level !== 'none'
        );
        const requestSummary = effort !== 'none' && (effort !== undefined || supportsReasoning);
        const reasoning = requestSummary ? { effort, summary: 'auto' } : effort ? { effort } : undefined;
        const tools = enableTools ? OpenAIResponseAdapter.buildToolOptions(chatContext) : undefined;
        return {
            model: this.modelInstance.model_name,
            input,
            max_output_tokens: maxOutputTokens,
            // 不依赖服务端会话状态：每次请求都回放完整上下文
            store: false,
            ...(requestSummary && { include: ['reasoning.encrypted_content'] }),
            ...(instructions && { instructions }),
            ...(reasoning && { reasoning }),
            ...(tools && { tools })
        };
    }

    private async requestWithOptionalSummary<T>(
        body: ReturnType<OpenAIResponseAdapter['buildRequest']>,
        send: (payload: ReturnType<OpenAIResponseAdapter['buildRequest']>) => Promise<T>
    ): Promise<T> {
        try {
            return await send(body);
        } catch (error) {
            if (
                !body.reasoning?.summary ||
                !(error instanceof OpenAI.APIError) ||
                error.status !== 400 ||
                error.param !== 'reasoning.summary'
            ) {
                throw error;
            }
            const { effort } = body.reasoning;
            return await send({ ...body, reasoning: effort ? { effort } : undefined });
        }
    }

    /** Responses 的工具定义是平铺结构，而非 chat completions 的 function 嵌套。 */
    static buildToolOptions(chatContext: ChatContext): object[] | undefined {
        // Responses 默认会收紧工具 schema；保持 OpenDesk 工具参数的可选语义。
        const tools = buildToolDefinitions(chatContext).map((tool) => ({ type: 'function', ...tool, strict: false }));
        return tools.length > 0 ? tools : undefined;
    }

    /**
     * Responses 的 `input_tokens` 与 Chat Completions 的 `prompt_tokens` 同为「含缓存的全量输入」，
     * 而 `input_tokens_details.cached_tokens` / `cache_write_tokens` 是它的子集。
     *
     * OpenDesk 的 `input_tokens` 语义是「未命中缓存的输入」，与 Anthropic 一致，
     * 下游上下文估算按 input + cache_creation + cache_read 求和，因此这里必须扣除，
     * 否则同一次请求的上下文会被重复计入缓存部分。
     */
    static parseUsage(rawUsage: unknown): Usage | undefined {
        const candidate = asRecord(rawUsage);
        if (!candidate) {
            return undefined;
        }
        const promptTokens = readTokenCount(candidate, 'input_tokens');
        const completionTokens = readTokenCount(candidate, 'output_tokens');
        const totalTokens = readTokenCount(candidate, 'total_tokens');
        if (promptTokens === undefined && completionTokens === undefined && totalTokens === undefined) {
            return undefined;
        }
        const details = asRecord(candidate['input_tokens_details']);
        const cacheReadInputTokens = details && readTokenCount(details, 'cached_tokens');
        const cacheCreationInputTokens = details && readTokenCount(details, 'cache_write_tokens');
        const inputTokens =
            promptTokens === undefined
                ? undefined
                : Math.max(0, promptTokens - (cacheReadInputTokens ?? 0) - (cacheCreationInputTokens ?? 0));
        return new Usage(promptTokens, completionTokens, totalTokens, {
            input_tokens: inputTokens,
            output_tokens: completionTokens,
            cache_read_input_tokens: cacheReadInputTokens,
            cache_creation_input_tokens: cacheCreationInputTokens
        });
    }

    /** 把一次完整的响应对象解析成一条助理消息。 */
    static parseResponseBody(body: Record<string, any>, scope?: string): AssistantResponse {
        const message = new AssistantMessage();
        const output = Array.isArray(body?.output) ? body.output : [];
        const toolCalls = output.filter((item: ResponsesInputItem) => item?.type === 'function_call');
        const invalidToolCall = toolCalls.some(
            (item: ResponsesInputItem) =>
                !isCompletedToolItem(item) ||
                typeof item.call_id !== 'string' ||
                !item.call_id ||
                typeof item.name !== 'string' ||
                !item.name ||
                typeof item.arguments !== 'string'
        );
        const visibleText = output
            .filter((item: Record<string, unknown>) => item?.type === 'message')
            .map(responseMessageText)
            .join('');
        const finishReason = invalidToolCall
            ? 'error'
            : OpenAIResponseAdapter.finishReason(body, toolCalls.length > 0, visibleText);
        let callIndex = 0;

        for (const item of output as Record<string, any>[]) {
            if (item?.type === 'message') {
                const text = responseMessageText(item);
                if (text) message.content.push(new TextMessagePart(text));
            } else if (item?.type === 'reasoning') {
                const summaryText = summaryTextOf(item);
                if (summaryText) message.appendReasoningContent(summaryText, 'responses_summary');
            } else if (item?.type === 'function_call' && finishReason === 'tool_calls') {
                const part = new ToolCallMessagePart();
                part.push(
                    new ToolCall(
                        callIndex++,
                        item.call_id,
                        item.name,
                        ToolCall.normalizeOpenAIArguments(item.arguments)
                    )
                );
                message.appendToolCallPart(part);
            }
        }

        // 只有正常完成的响应才值得记录回放；status 可能被兼容网关省略，此时按完成处理。
        if (scope && (body?.status === 'completed' || body?.status == null) && finishReason !== 'error') {
            recordReplay(message, output, scope);
        }

        if (finishReason === 'error') {
            message.appendError(
                'Responses',
                responseProblem(body) ??
                    (invalidToolCall && body?.status !== 'incomplete'
                        ? t('compact.reason.protocol_error')
                        : incompleteResponseMessage(body))
            );
        }
        const response = new AssistantResponse(message, finishReason);
        if (finishReason === 'error' && body?.status === 'incomplete') {
            response.request_error = incompleteResponseError(body);
        }
        const usage = OpenAIResponseAdapter.parseUsage(body?.usage);
        if (usage) {
            response.usage = usage;
        }
        return response;
    }

    /**
     * 把 Responses 的 status 映射成 Chat Completions 的结束语义。
     *
     * 保留可见的截断文本，并对无正文或尚有工具调用的截断返回错误。
     */
    static finishReason(
        body: Record<string, any>,
        hasToolCall: boolean,
        visibleText = ''
    ): AssistantResponse['finish_reason'] {
        if (responseProblem(body)) return 'error';
        if (body.status === 'incomplete') {
            const reason = OpenAIResponseAdapter.completionFinishReason(body);
            return !hasToolCall && visibleText.trim() && (reason === 'length' || reason === 'content_filter')
                ? reason
                : 'error';
        }
        if (hasToolCall) {
            return 'tool_calls';
        }
        return 'stop';
    }

    /**
     * 一次性补全的 finishReason 字符串，对齐 Chat Completions 的取值：
     * 输出因 token 上限被截断时返回 `length`，供上层判定 output_truncated。
     */
    static completionFinishReason(body: Record<string, any>): string | undefined {
        if (body?.status === 'incomplete') {
            const reason = body.incomplete_details?.reason;
            if (reason === 'max_output_tokens') return 'length';
            return reason === 'content_filter' ? 'content_filter' : 'incomplete';
        }
        if (
            Array.isArray(body?.output) &&
            body.output.some(
                (item: Record<string, any>) =>
                    item?.type === 'message' &&
                    Array.isArray(item.content) &&
                    item.content.some((part: Record<string, unknown>) => part?.type === 'refusal')
            )
        )
            return 'refusal';
        if (
            Array.isArray(body?.output) &&
            body.output.some((item: Record<string, unknown>) => item?.type === 'function_call')
        )
            return 'tool_calls';
        return typeof body?.status === 'string' ? body.status : undefined;
    }

    async completeTextWithMetadata(
        chatContext: ChatContext,
        supportsVision = true,
        options: AdapterMessageBuildOptions = {},
        requestOptions?: OpenAIResponseAdapterRequestOptions
    ): Promise<TextCompletionResult> {
        const body = this.buildRequest(
            chatContext,
            supportsVision,
            await withHydratedToolImages(chatContext, supportsVision, options),
            this.requestMaxCompletionTokens(requestOptions),
            requestOptions
        );
        const budget = requestOptions?.contextBudget;
        if (budget) {
            assertRequestBudget(
                budgetPayload(body),
                body.max_output_tokens,
                budget.window,
                budget.inputEstimate,
                budget.requireBelowTrigger
            );
        }
        const response: any = await this.requestWithOptionalSummary(body, (payload) =>
            this.client.responses.create(payload as never, {
                ...this.requestOptions(requestOptions),
                maxRetries: 0,
                signal: requestOptions?.signal
            })
        );
        const usage = OpenAIResponseAdapter.parseUsage(response?.usage);
        await this.notifyUsage(requestOptions, usage, 'completeText');
        const parsed = OpenAIResponseAdapter.parseResponseBody(response);
        const text = parsed.content.content
            .filter((part) => part.type === 'text')
            .map((part) => (part as { text: string }).text)
            .join('');
        const reasoningLength = parsed.content.content
            .filter((part) => part.type === 'reasoning')
            .reduce((total, part) => total + ((part as { content: string }).content?.length ?? 0), 0);
        const finishReason = OpenAIResponseAdapter.completionFinishReason(response);
        return {
            text,
            usage,
            reasoningLength,
            finishReason,
            protocolError:
                responseProblem(response) || !Array.isArray(response?.output) || finishReason === 'incomplete'
                    ? 'invalid_response'
                    : undefined
        };
    }

    async completeText(
        chatContext: ChatContext,
        supportsVision = true,
        options: AdapterMessageBuildOptions = {},
        requestOptions?: OpenAIResponseAdapterRequestOptions
    ): Promise<string> {
        const body = this.buildRequest(
            chatContext,
            supportsVision,
            await withHydratedToolImages(chatContext, supportsVision, options),
            this.requestMaxCompletionTokens(requestOptions),
            requestOptions
        );
        const response: any = await this.runRequest(
            () =>
                this.requestWithOptionalSummary(body, (payload) =>
                    this.client.responses.create(payload as never, this.requestOptions(requestOptions))
                ),
            requestOptions
        );
        const problem = responseProblem(response);
        if (problem) throw new Error(problem);
        if (!Array.isArray(response?.output)) {
            logger.error('unsupported openai responses output: ' + JSON.stringify(response, undefined, 2));
            throw new Error(t('compact.reason.protocol_error'));
        }
        await this.notifyUsage(requestOptions, OpenAIResponseAdapter.parseUsage(response?.usage), 'completeText');
        const parsed = OpenAIResponseAdapter.parseResponseBody(response);
        if (parsed.request_error) throw parsed.request_error;
        return parsed.content.content
            .filter((part) => part.type === 'text')
            .map((part) => (part as { text: string }).text)
            .join('');
    }

    async complete(
        chatContext: ChatContext,
        supportsVision = true,
        options: AdapterMessageBuildOptions = {},
        requestOptions?: OpenAIResponseAdapterRequestOptions
    ): Promise<AssistantResponse> {
        const body = this.buildRequest(
            chatContext,
            supportsVision,
            await withHydratedToolImages(chatContext, supportsVision, options),
            this.requestMaxCompletionTokens(requestOptions),
            requestOptions,
            true
        );
        const response: any = await this.runRequest(
            () =>
                this.requestWithOptionalSummary(body, (payload) =>
                    this.client.responses.create(payload as never, this.requestOptions(requestOptions))
                ),
            requestOptions
        );
        if (!Array.isArray(response?.output))
            throw new Error(responseProblem(response) ?? t('compact.reason.protocol_error'));
        const parsed = OpenAIResponseAdapter.parseResponseBody(response, this.replayScope(requestOptions));
        await this.notifyUsage(requestOptions, parsed.usage, 'complete');
        return parsed;
    }

    async *streamComplete(
        chatContext: ChatContext,
        supportsVision = true,
        options: AdapterMessageBuildOptions = {},
        requestOptions?: OpenAIResponseAdapterRequestOptions
    ): AsyncIterable<AssistantResponse> {
        const body = this.buildRequest(
            chatContext,
            supportsVision,
            await withHydratedToolImages(chatContext, supportsVision, options),
            this.requestMaxCompletionTokens(requestOptions),
            requestOptions,
            true
        );
        const budget = requestOptions?.contextBudget;
        if (budget) {
            body.max_output_tokens = fitRequestOutputTokens(
                budgetPayload(body),
                body.max_output_tokens,
                budget.window,
                budget.inputEstimate,
                budget.requireBelowTrigger
            );
        }
        requestOptions?.onBudgetValidated?.();
        try {
            let finalUsage: Usage | undefined;
            let terminalResponse: Record<string, any> | undefined;
            const stream = await this.runRequest(
                () =>
                    this.requestWithOptionalSummary(body, (payload) =>
                        this.client.responses.create(
                            { ...payload, stream: true } as never,
                            this.requestOptions(requestOptions)
                        )
                    ),
                requestOptions
            );

            // SSE 事件是按 item 拆分的：文本/思考走独立的 delta 事件，
            // 工具参数增量只带 item_id（fc_...），不含 call_id（call_...），
            // 因此先用 output_item.added 建立 item_id → {call_id, name} 映射，再逐段拼接参数。
            const snapshots = new Map<number, Record<string, any>>();
            let finalOutput: Record<string, any>[] = [];
            let displayedText = '';
            const pendingCalls: StreamToolCall[] = [];
            let terminalCalls: StreamToolCall[] = [];
            const displayedSummaries = new Map<string, string>();
            const summaryChunk = (itemId: string, index: number, text: unknown, snapshot = false) => {
                if (typeof text !== 'string' || !text) return;
                const key = JSON.stringify([itemId, index]);
                const displayed = displayedSummaries.get(key) ?? '';
                // 已发给界面的增量保留，只补完成事件中尚未显示的后缀。
                if (snapshot && !text.startsWith(displayed)) return;
                const suffix = snapshot ? text.slice(displayed.length) : text;
                if (!suffix) return;
                displayedSummaries.set(key, displayed + suffix);
                const message = new AssistantMessage();
                message.appendReasoningContent(suffix, 'responses_summary');
                return new AssistantResponse(message, null);
            };
            const replayScope = this.replayScope(requestOptions);
            function* readReasoningItem(item: Record<string, any>): Iterable<AssistantResponse> {
                if (!Array.isArray(item.summary)) return;
                for (const [index, part] of item.summary.entries()) {
                    const chunk = summaryChunk(item.id, index, part?.text, true);
                    if (chunk) yield chunk;
                }
            }
            const mergeCall = (
                item: ResponsesInputItem,
                index: number | undefined,
                done?: boolean,
                terminal = false
            ): StreamToolCall => {
                const itemId = typeof item.id === 'string' && item.id ? item.id : undefined;
                const callId = typeof item.call_id === 'string' && item.call_id ? item.call_id : undefined;
                const compatible = pendingCalls.filter(
                    (call) =>
                        (!itemId || !call.itemId || itemId === call.itemId) &&
                        (!callId || !call.callId || callId === call.callId)
                );
                const byItem = itemId ? compatible.find((call) => call.itemId === itemId) : undefined;
                const byCall = callId ? compatible.find((call) => call.callId === callId) : undefined;
                const existing =
                    byItem ??
                    byCall ??
                    (!terminal && index !== undefined ? compatible.find((call) => call.index === index) : undefined);
                // One event can link arguments received under item_id to a call seen only under call_id.
                const companion = byItem && byCall !== byItem ? byCall : undefined;
                const merged: StreamToolCall = {
                    itemId: itemId ?? existing?.itemId,
                    callId: callId ?? existing?.callId,
                    name: typeof item.name === 'string' && item.name ? item.name : (existing?.name ?? companion?.name),
                    args:
                        done && typeof item.arguments === 'string'
                            ? item.arguments
                            : (existing?.args ?? companion?.args),
                    index: index ?? existing?.index ?? companion?.index,
                    done: done ?? (existing?.done === true || companion?.done === true)
                };
                if (companion) pendingCalls.splice(pendingCalls.indexOf(companion), 1);
                if (existing) return Object.assign(existing, merged);
                pendingCalls.push(merged);
                return merged;
            };
            const streamController = (stream as any).controller;
            // 首个事件按模型整体超时等待（思考可能很久）；开始输出后静默超过空闲阈值即断开重试
            const totalTimeoutMs = this.modelInstance.getTimeoutMs();

            for await (const event of withStreamIdleTimeout(
                stream as never,
                resolveStreamIdleTimeoutMs(totalTimeoutMs),
                () => streamController?.abort(),
                { firstValueTimeoutMs: totalTimeoutMs }
            ) as unknown as AsyncIterable<Record<string, any>>) {
                const type = event?.type;
                if (type === 'response.output_text.delta' || type === 'response.refusal.delta') {
                    const delta = event.delta ?? '';
                    displayedText += delta;
                    yield new AssistantResponse(new AssistantMessage([new TextMessagePart(delta)]), null);
                    continue;
                }
                if (
                    type === 'response.reasoning_summary_text.delta' ||
                    type === 'response.reasoning_summary_text.done'
                ) {
                    const done = type === 'response.reasoning_summary_text.done';
                    const chunk = summaryChunk(
                        event.item_id,
                        event.summary_index ?? 0,
                        done ? event.text : event.delta,
                        done
                    );
                    if (chunk) yield chunk;
                    continue;
                }
                if (type === 'response.output_item.done' && event.item) {
                    snapshots.set(event.output_index ?? snapshots.size, event.item);
                    if (event.item.type === 'reasoning') yield* readReasoningItem(event.item);
                }
                if (
                    (type === 'response.output_item.added' || type === 'response.output_item.done') &&
                    event.item?.type === 'function_call'
                ) {
                    mergeCall(
                        event.item,
                        event.output_index,
                        type === 'response.output_item.done' ? isCompletedToolItem(event.item) : undefined
                    );
                    continue;
                }
                if (
                    type === 'response.function_call_arguments.delta' ||
                    type === 'response.function_call_arguments.done'
                ) {
                    if (typeof event.item_id !== 'string' || !event.item_id) continue;
                    const done = type === 'response.function_call_arguments.done';
                    const call = mergeCall(
                        { id: event.item_id, arguments: event.arguments },
                        event.output_index,
                        done ? true : undefined
                    );
                    if (!call.done && typeof event.delta === 'string') {
                        call.args = (call.args ?? '') + event.delta;
                    }
                    continue;
                }
                if (type === 'response.completed' || type === 'response.incomplete') {
                    if (!asRecord(event.response)) throw new Error(t('compact.reason.protocol_error'));
                    terminalResponse = {
                        ...event.response,
                        status: type === 'response.incomplete' ? 'incomplete' : (event.response.status ?? 'completed')
                    };
                    const output = event.response.output;
                    if (Array.isArray(output) && output.length > 0) {
                        // The terminal snapshot determines membership and order. Stable IDs let partial items reuse stream fields.
                        for (const [index, item] of output.entries()) {
                            if (item?.type === 'reasoning') {
                                yield* readReasoningItem(item);
                                const completed =
                                    item.id &&
                                    [...snapshots.values()].find(
                                        (snapshot) => snapshot.type === 'reasoning' && snapshot.id === item.id
                                    );
                                finalOutput.push(
                                    !item.encrypted_content && completed?.encrypted_content
                                        ? { ...item, encrypted_content: completed.encrypted_content }
                                        : item
                                );
                                continue;
                            }
                            if (item?.type !== 'function_call') {
                                finalOutput.push(item);
                                continue;
                            }
                            const call = mergeCall(item, index, isCompletedToolItem(item), true);
                            terminalCalls.push(call);
                            finalOutput.push({ ...item, call_id: call.callId, name: call.name, arguments: call.args });
                        }
                    } else {
                        finalOutput = [...snapshots.entries()].sort(([a], [b]) => a - b).map(([, item]) => item);
                        // Some gateways omit the snapshot. A done event is required before a provisional call can run.
                        terminalCalls = [...pendingCalls].sort((a, b) => (a.index ?? Infinity) - (b.index ?? Infinity));
                    }
                    finalUsage = OpenAIResponseAdapter.parseUsage(event.response.usage);
                    break;
                }
                if (type === 'response.failed') {
                    throw responseEventError(event.response?.error);
                }
                if (type === 'error') {
                    throw responseEventError(event);
                }
            }
            await this.notifyUsage(requestOptions, finalUsage, 'streamComplete');
            if (!terminalResponse) throw new Error(t('compact.reason.protocol_error'));
            const snapshotText = finalOutput
                .filter((item) => item?.type === 'message')
                .map(responseMessageText)
                .join('');
            const callsById = new Map<string, ToolCall>();
            for (const call of terminalCalls) {
                if (call.done && call.callId && call.name && call.args !== undefined && !callsById.has(call.callId)) {
                    callsById.set(
                        call.callId,
                        new ToolCall(
                            callsById.size,
                            call.callId,
                            call.name,
                            ToolCall.normalizeOpenAIArguments(call.args)
                        )
                    );
                }
            }
            const finishReason = OpenAIResponseAdapter.finishReason(
                terminalResponse,
                callsById.size > 0 || (terminalResponse.status === 'incomplete' && terminalCalls.length > 0),
                snapshotText.trim() ? snapshotText : displayedText
            );
            if (
                finishReason !== 'error' &&
                snapshotText.startsWith(displayedText) &&
                snapshotText.length > displayedText.length
            ) {
                const text = new TextMessagePart(snapshotText.slice(displayedText.length));
                yield new AssistantResponse(new AssistantMessage([text]), null);
            }
            const message = new AssistantMessage();
            if (finishReason === 'error') {
                message.appendError(
                    'Responses',
                    responseProblem(terminalResponse) ?? incompleteResponseMessage(terminalResponse)
                );
            }
            if (finishReason === 'tool_calls') {
                // 按调用分别交付终态结果，使任务层能像 Chat Completions 一样逐个检查。
                for (const call of callsById.values()) {
                    const part = new ToolCallMessagePart();
                    part.push(call);
                    const content = new AssistantMessage([part]);
                    const chunk = new AssistantResponse(content);
                    chunk.confirmedToolCalls = true;
                    if (call.index === 0) chunk.usage = finalUsage;
                    yield chunk;
                }
            }
            if (terminalResponse.status === 'completed' && finishReason !== 'error') {
                if (snapshotText.startsWith(displayedText)) {
                    recordReplay(message, finalOutput, replayScope);
                } else {
                    // Some gateways omit message snapshots while delivering text deltas.
                    const replay = finalOutput.flatMap((item) => {
                        const record = encryptedReasoning(item, replayScope);
                        return record ? [record] : [];
                    });
                    if (replay.length) message.appendReasoningContent('', 'responses_summary', replay);
                }
            }
            const tail = new AssistantResponse(message, finishReason);
            if (finishReason === 'error' && terminalResponse.status === 'incomplete') {
                tail.request_error = incompleteResponseError(terminalResponse);
            }
            if (finalUsage) {
                tail.usage = finalUsage;
            }
            yield tail;
        } catch (err) {
            yield this.streamErrorResponse(err, body, 'openai-response', 'OpenAI Responses');
        }
    }

    async verify(extraHeaders?: Record<string, string>): Promise<void> {
        const response: any = await this.client.responses.create(
            {
                model: this.modelInstance.model_name,
                input: [{ role: 'user', content: [{ type: 'input_text', text: 'Hi' }] }],
                max_output_tokens: 16,
                store: false
            } as never,
            extraHeaders && Object.keys(extraHeaders).length > 0 ? { headers: extraHeaders } : undefined
        );
        const problem = responseProblem(response);
        if (problem) throw new Error(problem);
        if (!Array.isArray(response?.output) || (!response.output.length && response.status !== 'incomplete')) {
            throw new Error(t('compact.reason.protocol_error'));
        }
    }
}

function encryptedReasoning(item: Record<string, any>, scope?: string): ResponsesReasoningReplay | undefined {
    if (
        !scope ||
        item?.type !== 'reasoning' ||
        typeof item.id !== 'string' ||
        !item.encrypted_content ||
        typeof item.encrypted_content !== 'string'
    )
        return undefined;
    return {
        scope,
        item: {
            type: 'reasoning',
            id: item.id,
            encrypted_content: item.encrypted_content,
            summary: Array.isArray(item.summary)
                ? item.summary.filter(
                      (p: Record<string, unknown>) => p?.type === 'summary_text' && typeof p.text === 'string'
                  )
                : []
        }
    };
}

function isCompletedToolItem(item: ResponsesInputItem): boolean {
    return item.status == null || item.status === 'completed';
}

/**
 * 判断响应是否存在终止性问题。
 *
 * 兼容网关经常省略 `status`（有时连 `object` 都不返回），只要没有 error、
 * status 不是明确失败，且带了可解析的 output，就应当按成功处理，
 * 否则内容完整的一次响应会被误判成协议错误。
 */
function responseProblem(body: Record<string, any>): string | undefined {
    if (body?.error) {
        return [t('compact.reason.protocol_error'), body.error.message].filter(Boolean).join(': ');
    }
    const status = body?.status;
    if (status === undefined || status === null) {
        return Array.isArray(body?.output) ? undefined : t('compact.reason.protocol_error');
    }
    if (status === 'completed' || status === 'incomplete') {
        return undefined;
    }
    return [t('compact.reason.protocol_error'), typeof status === 'string' ? status : undefined]
        .filter(Boolean)
        .join(': ');
}

function incompleteResponseMessage(body: Record<string, any>): string {
    const reason = body.incomplete_details?.reason;
    if (reason === 'max_output_tokens') return t('error.model.output_token_limit');
    if (reason === 'content_filter') return t('error.model.output_content_filtered');
    return t('compact.reason.protocol_error');
}

function incompleteResponseError(body: Record<string, any>): ModelRequestError {
    return new ModelRequestError({
        provider: 'openai-response',
        message: incompleteResponseMessage(body),
        shouldRetry: false
    });
}

function responseEventError(payload: unknown): Error {
    const error = asRecord(payload);
    const message = typeof error?.message === 'string' ? error.message : t('compact.reason.protocol_error');
    return normalizeModelRequestError(Object.assign(new Error(message), { error }), 'openai-response');
}

function inputText(text: string): ResponsesInputItem {
    return { type: 'input_text', text };
}

function inputImage(image_url: string, detail = 'auto'): ResponsesInputItem {
    return { type: 'input_image', image_url, detail };
}

function responseMessageText(item: Record<string, unknown>): string {
    if (!Array.isArray(item.content)) return '';
    return item.content
        .map((part) => {
            const text = part?.type === 'refusal' ? part.refusal : part?.text;
            return typeof text === 'string' ? text : '';
        })
        .join('');
}

function replayableOutput(output: Record<string, unknown>[]): ResponsesInputItem[] {
    return output.flatMap((item): ResponsesInputItem[] => {
        if (item?.type === 'reasoning')
            return item.encrypted_content && typeof item.encrypted_content === 'string' ? [item] : [];
        if (item?.type === 'function_call') return [item];
        if (item?.type !== 'message') return [];
        if (item.role === 'assistant') return [item];
        const content = responseMessageText(item);
        return content ? [{ role: 'assistant', content }] : [];
    });
}

/** 从 reasoning item 的 summary 里取出可见思考文本（加密推理换 scope 后仍可回放的唯一部分）。 */
function summaryTextOf(item: ResponsesInputItem): string {
    if (item?.type !== 'reasoning' || !Array.isArray(item.summary)) return '';
    return (item.summary as Record<string, unknown>[])
        .map((part) => (typeof part?.text === 'string' ? part.text : ''))
        .filter((text) => text.length > 0)
        .join('\n');
}

function recordReplay(message: AssistantMessage, output: ResponsesInputItem[], scope: string): void {
    const items = replayableOutput(output);
    const hasEncryptedReasoning = items.some((item) => item.type === 'reasoning');
    if (!hasEncryptedReasoning && !items.some((item) => item.phase === 'commentary' || item.phase === 'final_answer'))
        return;
    message.recordResponsesOutput({ scope, items });
}

function budgetPayload<T extends { input: ResponsesInputItem[] }>(body: T): T {
    return {
        ...body,
        input: body.input.map((item) => {
            if (item.type !== 'reasoning' || !item.encrypted_content) return item;
            // The transport encoding is opaque. The budget still uses the server-reported input estimate as a floor.
            const { encrypted_content: _ciphertext, ...visible } = item;
            return visible;
        })
    };
}
