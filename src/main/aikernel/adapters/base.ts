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

import crypto from 'crypto';
import iconv from 'iconv-lite';
import { AssistantResponse, ChatContext, Usage } from '../messages.js';
import { ModelInstance, ReasoningEffort } from '../../utils/setting.js';
import { logger } from '../../utils/logger.js';
import { lookupKnownMaxOutputTokens } from '../../utils/model-context.js';
import { resolveModelReasoningEfforts } from './model-reasoning.js';
import { RateLimitDetector, withRateLimitRetry } from '../../utils/rate-limit-retry.js';
import { StreamIdleTimeoutError } from '../../utils/stream-timeout.js';
import {
    classifyModelRequestError,
    normalizeModelRequestError,
    parseModelErrorResponse,
    type ModelProviderProtocol
} from '../../utils/model-request-error.js';
import { t } from '../../../locale/index.js';
import { type TextCompletionResult } from '../compaction/compact-error.js';
import { type AdapterMessageBuildOptions } from './context.js';
import { extractErrorMessage } from './http-error.js';

export type AdapterRequestType = 'completeText' | 'complete' | 'streamComplete';

/**
 * 聊天协议适配器统一接口。
 * OpenAIAdapter / OpenAIResponseAdapter / AnthropicAdapter 都实现该契约，
 * 上层（LLM）只依赖此接口做协议分发。
 */
export interface ChatAdapter {
    completeText(
        chatContext: ChatContext,
        supportsVision?: boolean,
        options?: AdapterMessageBuildOptions,
        requestOptions?: BaseAdapterRequestOptions
    ): Promise<string>;
    completeTextWithMetadata(
        chatContext: ChatContext,
        supportsVision?: boolean,
        options?: AdapterMessageBuildOptions,
        requestOptions?: BaseAdapterRequestOptions
    ): Promise<TextCompletionResult>;
    complete(
        chatContext: ChatContext,
        supportsVision?: boolean,
        options?: AdapterMessageBuildOptions,
        requestOptions?: BaseAdapterRequestOptions
    ): Promise<AssistantResponse>;
    streamComplete(
        chatContext: ChatContext,
        supportsVision?: boolean,
        options?: AdapterMessageBuildOptions,
        requestOptions?: BaseAdapterRequestOptions
    ): AsyncIterable<AssistantResponse>;
    verify(extraHeaders?: Record<string, string>): Promise<void>;
}

/**
 * 各协议 adapter 请求选项的公共部分。
 * 具体 adapter 的选项类型在结构上兼容本接口，可直接传给基类的工具方法。
 */
export interface BaseAdapterRequestOptions {
    contextBudget?: { window: number; inputEstimate?: number; requireBelowTrigger?: boolean };
    onBudgetValidated?: () => void;
    signal?: AbortSignal;
    reasoningEffort?: ReasoningEffort;
    maxCompletionTokens?: number;
    extraHeaders?: Record<string, string>;
    onRetry?: (attempt: number, delayMs: number, err: unknown) => void;
    onUsage?: (
        usage: Usage,
        context: { requestType: AdapterRequestType; model?: string; provider?: string }
    ) => void | Promise<void>;
    disableInternalRetry?: boolean;
}

export function normalizeMaxCompletionTokens(value: number | undefined): number | undefined {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        return undefined;
    }
    return Math.floor(value);
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        return value as Record<string, unknown>;
    }
    return undefined;
}

export function readTokenCount(candidate: Record<string, unknown>, key: string): number | undefined {
    const value = candidate[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        return undefined;
    }
    return Math.floor(value);
}

export function normalizedTotal(
    promptTokens?: number,
    completionTokens?: number,
    totalTokens?: number
): number | undefined {
    if (totalTokens !== undefined) {
        return totalTokens;
    }
    if (promptTokens === undefined || completionTokens === undefined) {
        return undefined;
    }
    return promptTokens + completionTokens;
}

/** 把运行期附加请求头编码为 latin1，并补齐 span_id。 */
export function buildRuntimeExtraHeaders(extraHeaders?: Record<string, string>): Record<string, string> {
    if (!extraHeaders) {
        return {};
    }
    return {
        ...Object.fromEntries(
            Object.entries(extraHeaders).map(([k, v]) => [k, iconv.encode(v, 'latin1').toString('latin1')])
        ),
        span_id: extraHeaders.span_id ?? crypto.randomBytes(8).toString('hex')
    };
}

/**
 * 把非 2xx 的错误 body 换成 `{ error: { message } }` 再交回 OpenAI SDK。
 *
 * SDK 处理原本平铺的 `{ code, message }` 时会丢成 "403 status code (no body)"。
 * Chat Completions 与 Responses 两条协议共用同一套错误归一化。
 */
export async function normalizeOpenAIErrorResponse(
    response: Response,
    provider: ModelProviderProtocol = 'openai'
): Promise<Response> {
    const rawText = await response.text().catch(() => '');
    const message = extractErrorMessage(response.status, response.statusText, rawText);
    let errorBody: Record<string, unknown> = { message };
    try {
        const parsed = JSON.parse(rawText) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const record = parsed as Record<string, unknown>;
            const nested = record.error;
            errorBody =
                nested && typeof nested === 'object' && !Array.isArray(nested)
                    ? { ...(nested as Record<string, unknown>), message }
                    : { ...record, message };
        }
    } catch {
        // 非 JSON 错误仍包装为 OpenAI SDK 可识别的 error.message。
    }

    const headers = new Headers(response.headers);
    const requestError = parseModelErrorResponse({
        provider,
        status: response.status,
        statusText: response.statusText,
        headers,
        rawText
    });
    if (classifyModelRequestError(requestError) === 'non_retryable') {
        headers.set('x-should-retry', 'false');
    }

    return new Response(JSON.stringify({ error: errorBody }), {
        status: response.status,
        statusText: response.statusText,
        headers
    });
}

/**
 * 各协议 adapter 的公共基类：承担与协议无关的横切逻辑，
 * 包括输出 token 预算解析、限流重试、用量回调、自定义请求头与流式错误收口。
 */
export abstract class BaseChatAdapter {
    protected readonly modelInstance: ModelInstance;

    constructor(modelInstance: ModelInstance) {
        this.modelInstance = modelInstance;
    }

    /** 输出 token 上限：请求显式值 > 模型配置 > 已知模型表 > 兜底 16384 */
    protected requestMaxCompletionTokens(requestOptions?: BaseAdapterRequestOptions): number {
        return (
            normalizeMaxCompletionTokens(requestOptions?.maxCompletionTokens) ??
            this.modelInstance.max_output_tokens ??
            (lookupKnownMaxOutputTokens(this.modelInstance.model_name) || 16384)
        );
    }

    /**
     * 过滤模型不支持的 OpenDesk 推理档位。
     *
     * 上层（设置页、待办、测评、任务轮次）只感知 OpenDesk 档位体系，永远不接触协议细节；
     * 某个协议如何表达这些档位（字段名、可用值、是否可关闭推理）由各 adapter 自行决定。
     * 返回 undefined 表示本次请求不下发档位参数，交由服务端使用默认档位。
     *
     * 「模型支持哪些档位」的唯一事实来源是 model-context 的 resolveModelReasoningEfforts；
     * 通过校验的档位默认同名透传，由各适配器按协议转换。
     */
    resolveReasoningEffort(effort: ReasoningEffort | undefined): string | undefined {
        if (!effort) {
            return undefined;
        }
        if (!resolveModelReasoningEfforts(this.modelInstance).includes(effort)) {
            return undefined;
        }
        return effort;
    }

    /** 把自定义请求头（模型配置）编码为 latin1，避免非 ASCII 头导致请求失败。 */
    protected sanitizedCustomHeaders(): Record<string, string> {
        if (!this.modelInstance.custom_headers) {
            return {};
        }
        return Object.fromEntries(
            Object.entries(this.modelInstance.custom_headers).map(([k, v]) => [
                k,
                iconv.encode(v, 'latin1').toString('latin1')
            ])
        );
    }

    protected requestHeaders(requestOptions?: BaseAdapterRequestOptions): Record<string, string> | undefined {
        const headers: Record<string, string> = buildRuntimeExtraHeaders(requestOptions?.extraHeaders);
        return Object.keys(headers).length > 0 ? headers : undefined;
    }

    protected async runRequest<T>(fn: () => Promise<T>, requestOptions?: BaseAdapterRequestOptions): Promise<T> {
        if (requestOptions?.disableInternalRetry) {
            return await fn();
        }
        return await withRateLimitRetry(fn, { onRetry: requestOptions?.onRetry });
    }

    protected async notifyUsage(
        requestOptions: BaseAdapterRequestOptions | undefined,
        usage: Usage | undefined,
        requestType: AdapterRequestType
    ): Promise<void> {
        if (!usage || !requestOptions?.onUsage) {
            return;
        }
        try {
            await requestOptions.onUsage(usage, {
                requestType,
                model: this.modelInstance.model_name,
                provider: this.modelInstance.getProviderName()
            });
        } catch (error) {
            logger.warn(`Adapter usage callback failed: ${error instanceof Error ? error.message : error}`);
        }
    }

    /**
     * 流式请求失败时的统一收口：记录限流日志，构造可展示的错误响应，
     * 并附带归一化后的 request_error 供上层判断可重试性。
     *
     * @param provider 协议标识，用于错误分类（'openai' / 'anthropic' / 'openai-response'）
     * @param requestBody 出错请求体，仅在调试模式下附加到错误信息
     */
    protected streamErrorResponse(
        err: unknown,
        requestBody: unknown,
        provider: ModelProviderProtocol,
        logScope: string
    ): AssistantResponse {
        if (RateLimitDetector.isRateLimitError(err)) {
            logger.warn(
                `Rate limit error during ${logScope} stream reading, will be caught by outer retry logic`,
                String(err)
            );
        }
        const errorMessage =
            err instanceof StreamIdleTimeoutError
                ? t('error.model.stream_idle_timeout', { timeoutMs: err.timeoutMs })
                : String(err);
        const response = AssistantResponse.richError(
            'Stream Completion Failed',
            errorMessage,
            JSON.stringify(requestBody, undefined, 2)
        );
        const displayMessage = response.content.content.find((part) => part.type === 'error')?.message ?? errorMessage;
        response.request_error = normalizeModelRequestError(err, provider, displayMessage);
        return response;
    }
}
