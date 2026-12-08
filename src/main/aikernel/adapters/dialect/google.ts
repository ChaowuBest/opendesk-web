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
import { AssistantMessage, ToolCall, type ToolCallUpdate } from '../../messages.js';
import { OpenAIRequestBuilder } from './request-builder.js';
import { googleDialectPolicy, normalizedGoogleModelName } from './google-policy.js';
import type { DialectModel, OpenAIDialect, OpenAIDialectDecoder, OpenAIRequestReplay } from './types.js';

function asRecord(value: unknown): Record<string, unknown> | undefined {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        return value as Record<string, unknown>;
    }
    return undefined;
}

/** Gemini 3/4 与滚动别名要求首轮 function call 必须带回 thought signature。 */
const GOOGLE_SIGNATURE_REQUIRED = /^gemini-(?:[34](?:[.-]|$)|(?:flash(?:-lite)?|pro)-latest$)/;

const GOOGLE_THOUGHT_END = '</thought>';
const GOOGLE_THOUGHT_START = '<thought>';

/**
 * 签名持久化范围：把端点、路径、查询、凭据与模型名一起哈希。
 * 显示名变化不影响命中，同时不落盘任何凭据原文。
 */
function googleSignatureScope(model: DialectModel, modelName: string): string {
    const endpoint = new URL(model.base_url);
    const path = endpoint.pathname.replace(/\/$/, '');
    return crypto
        .createHash('sha256')
        .update(JSON.stringify([endpoint.origin, path, endpoint.search, model.api_key, modelName]))
        .digest('hex');
}

function readGoogleToolSignature(toolCall: unknown): string | undefined {
    const extraContent = asRecord(asRecord(toolCall)?.extra_content);
    const signature = asRecord(extraContent?.google)?.thought_signature;
    return typeof signature === 'string' && signature.length > 0 ? signature : undefined;
}

function readGoogleReasoningMetadata(signature: string, scope: string): DialectToolCallMetadata {
    return { google: { scope, thoughtSignature: signature } };
}

/** tool_call 上的方言私有元数据；其他方言各自持有自己的键。 */
type DialectToolCallMetadata = Record<string, unknown>;

/**
 * Google 把思维链当成带 `<thought>` 标记的普通 content 下发：
 * 这里把标记内容搬到 reasoning_content，并跨分片维护「标记仍未闭合」的状态。
 */
function separateGoogleThought(message: Record<string, unknown>, state: { open: boolean }): Record<string, unknown> {
    const content = message.content;
    if (typeof content !== 'string' || !content) {
        return message;
    }

    const google = asRecord(asRecord(message.extra_content)?.google);
    if (google?.thought !== true) {
        // Google can put the closing tag at the start of the first unmarked answer delta.
        if (state.open && content.startsWith(GOOGLE_THOUGHT_END)) {
            state.open = false;
            return { ...message, content: content.slice(GOOGLE_THOUGHT_END.length) };
        }
        return message;
    }

    const thought = content.startsWith(GOOGLE_THOUGHT_START) ? content.slice(GOOGLE_THOUGHT_START.length) : content;
    const end = thought.indexOf(GOOGLE_THOUGHT_END);
    state.open = end === -1;
    return {
        ...message,
        reasoning_content: state.open ? thought : thought.slice(0, end),
        content: state.open ? '' : thought.slice(end + GOOGLE_THOUGHT_END.length)
    };
}

interface GoogleCallFragments {
    id?: string;
    hasFunction?: boolean;
    signature?: string;
}

/**
 * Gemini 的 thought signature 与 function call 分片可能分别落在
 * id-only / index-only 的 chunk 上，需要把它们关联到同一个调用上。
 */
class GoogleResponseDecoder implements OpenAIDialectDecoder {
    private readonly thoughtState = { open: false };
    private readonly calls = new Map<number | string, GoogleCallFragments>();
    private readonly scope: string;

    constructor(model: DialectModel) {
        this.scope = googleSignatureScope(model, normalizedGoogleModelName(model));
    }

    parseRawMessage(raw: unknown, earlierCallUpdates?: ToolCallUpdate[]): AssistantMessage {
        const declarations = new Map<GoogleCallFragments, ToolCall>();
        return AssistantMessage.parseOpenAIMessage(
            separateGoogleThought(raw as Record<string, unknown>, this.thoughtState),
            (call) => this.parseCall(call, declarations, earlierCallUpdates)
        );
    }

    private parseCall(
        raw: any,
        declarations: Map<GoogleCallFragments, ToolCall>,
        earlierCallUpdates?: ToolCallUpdate[]
    ): ToolCall | undefined {
        if (!asRecord(raw)) return undefined;
        const id = typeof raw.id === 'string' && raw.id ? raw.id : undefined;
        const index = Number.isInteger(raw.index) ? raw.index : undefined;
        const indexed = index === undefined ? undefined : this.calls.get(index);
        // A reused index with a different ID starts a new call.
        const byId = id ? this.calls.get(id) : undefined;
        const byIndex = id && indexed?.id && indexed.id !== id ? undefined : indexed;
        // A later fragment can link an ID-only declaration to an index-only signature (or vice versa).
        const state: GoogleCallFragments = byIndex?.hasFunction ? byIndex : (byId ?? byIndex ?? {});
        const newId = id && !state.id;
        const hadSignature = !!state.signature;
        if (id) {
            state.id = id;
            this.calls.set(id, state);
        }
        if (index !== undefined) this.calls.set(index, state);
        state.signature ??= readGoogleToolSignature(raw) ?? byId?.signature ?? byIndex?.signature;
        const fn = asRecord(raw.function);
        const metadata = state.signature ? readGoogleReasoningMetadata(state.signature, this.scope) : undefined;
        if (state.hasFunction && (newId || (!hadSignature && metadata))) {
            const declaration = declarations.get(state);
            if (declaration) {
                if (id) declaration.id = id;
                declaration.protocolMetadata ??= metadata;
            } else {
                earlierCallUpdates?.push({ id: state.id, index, protocolMetadata: metadata });
            }
        }
        if (!fn?.name && !fn?.arguments) return undefined;

        const call = ToolCall.fromOpenAI(raw);
        if (state.id) call.id = state.id;
        if (!state.hasFunction) {
            call.protocolMetadata = metadata;
            declarations.set(state, call);
            state.hasFunction = true;
        }
        return call;
    }
}

class GoogleRequestReplay implements OpenAIRequestReplay {
    private readonly scopes: string[];

    constructor(model: DialectModel) {
        const modelName = normalizedGoogleModelName(model);
        // Older tasks fingerprinted the original spelling, commonly including the models/ prefix.
        this.scopes = [...new Set([modelName, model.model_name, 'models/' + modelName])].map((name) =>
            googleSignatureScope(model, name)
        );
    }

    toolCallExtraContent(call: ToolCall, source: AssistantMessage): object | undefined {
        const google = asRecord(call.protocolMetadata?.google);
        if (google) {
            if (
                typeof google.scope === 'string' &&
                this.scopes.includes(google.scope) &&
                typeof google.thoughtSignature === 'string' &&
                google.thoughtSignature
            ) {
                return { google: { thought_signature: google.thoughtSignature } };
            }
            return undefined;
        }
        // Read-only compatibility with older task files that indexed signatures on the assistant message.
        const legacy = (source as AssistantMessage & { googleToolSignatures?: Record<string, unknown> })
            .googleToolSignatures;
        if (legacy) {
            for (const scope of this.scopes) {
                const signature = legacy[JSON.stringify([scope, call.id])];
                if (typeof signature === 'string' && signature) return { google: { thought_signature: signature } };
            }
        }
        return undefined;
    }

    appendAssistantReplay(messages: object[], replay: object[], preloadedSkillCallIds: ReadonlySet<string>): void {
        if (preloadedSkillCallIds.size === 0) {
            messages.push(...replay);
            return;
        }
        const toolResults = new Map<string, string>();
        for (const message of replay) {
            const tool = asRecord(message);
            if (tool?.role === 'tool' && typeof tool.tool_call_id === 'string' && typeof tool.content === 'string') {
                toolResults.set(tool.tool_call_id, tool.content);
            }
        }

        const preloadedCallIds = new Set<string>();
        for (const message of replay) {
            const item = asRecord(message);
            if (
                item?.role === 'tool' &&
                typeof item.tool_call_id === 'string' &&
                preloadedCallIds.has(item.tool_call_id)
            ) {
                continue;
            }
            if (item?.role !== 'assistant' || !Array.isArray(item.tool_calls)) {
                messages.push(message);
                continue;
            }

            const remainingCalls = item.tool_calls.filter((rawCall) => {
                const call = asRecord(rawCall);
                if (typeof call?.id !== 'string') return true;
                const result = toolResults.get(call.id);
                if (preloadedSkillCallIds.has(call.id) && result !== undefined) {
                    preloadedCallIds.add(call.id);
                    const instructions = 'Preloaded skill instructions:\n' + result;
                    // Slash skills load before the model responds. Keep their instructions on the input turn.
                    const user = asRecord(messages.at(-1));
                    if (user?.role === 'user' && typeof user.content === 'string') {
                        user.content += '\n\n' + instructions;
                    } else if (user?.role === 'user' && Array.isArray(user.content)) {
                        user.content.push({ type: 'text', text: instructions });
                    } else {
                        // A compacted projection can start after the original user message.
                        messages.push({ role: 'user', content: instructions });
                    }
                    return false;
                }

                return true;
            });
            if (remainingCalls.length > 0) item.tool_calls = remainingCalls;
            else {
                if (!item.content) continue;
                delete item.tool_calls;
            }
            messages.push(message);
        }
    }
}

/**
 * AI Studio 会校验「最近一条 user 消息之后」的第一步 function call 必须带签名。
 * 原始签名不可得时补上官方文档给出的历史迁移占位签名。
 */
function fillMissingGoogleSignatures(messages: object[]): void {
    for (let i = messages.length - 1; i >= 0; i--) {
        const item = asRecord(messages[i]);
        if (item?.role === 'user') break;
        if (item?.role !== 'assistant' || !Array.isArray(item.tool_calls)) continue;
        const first = asRecord(item.tool_calls[0]);
        if (first && !readGoogleToolSignature(first)) {
            first.extra_content = { google: { thought_signature: 'skip_thought_signature_validator' } };
        }
    }
}

/**
 * Google 自己的请求构建器：在标准序列化之上叠加签名回放与迁移占位补全。
 */
class GoogleRequestBuilder extends OpenAIRequestBuilder {
    protected override createRequestReplay(): OpenAIRequestReplay | undefined {
        const model = this.model;
        // 基线与既有任务文件的 scope 只在模型名可归一化时成立：空名称没有可用的签名作用域。
        if (!model || !normalizedGoogleModelName(model)) return undefined;
        return new GoogleRequestReplay(model);
    }

    protected override finalizeRequestMessages(messages: object[]): void {
        if (!this.model) return;
        const modelName = normalizedGoogleModelName(this.model);
        // 签名补全只在确实走了 Google 回放路径时生效（与基线 signatureScopes 的前提一致）。
        if (modelName && GOOGLE_SIGNATURE_REQUIRED.test(modelName)) {
            fillMissingGoogleSignatures(messages);
        }
    }
}

/** Google AI Studio 的 OpenAI 兼容方言。 */
export const googleDialect: OpenAIDialect<'google'> = {
    policy: googleDialectPolicy,
    createRequestBuilder: (model) => new GoogleRequestBuilder(model),
    createDecoder: (model) => new GoogleResponseDecoder(model)
};
