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

import type { ModelInstance } from '../../../utils/setting.js';
import type { AssistantMessage, ToolCall, ToolCallUpdate } from '../../messages.js';
import type { OpenAIRequestBuilder } from './request-builder.js';
import type { OpenAIDialectPolicy } from './policy.js';

/** 方言只依赖模型的端点与凭据信息，不感知任务上下文。 */
export type DialectModel = Pick<ModelInstance, 'base_url' | 'provider_type' | 'api_key' | 'model_name'>;

/**
 * 单个请求的消息回放钩子。
 *
 * 每次构建请求体时创建一次，随投影顺序被逐个 assistant 消息调用，
 * 因而可以携带跨消息状态（如「已并回 input turn 的预加载技能」）。
 */
export interface OpenAIRequestReplay {
    /** 为一条 tool_call 生成 history 回放所需的额外字段（写入 `tool_calls[].extra_content`）。 */
    toolCallExtraContent(call: ToolCall, source: AssistantMessage): object | undefined;
    /** 把该 assistant 消息序列化后的消息数组并入最终请求体。 */
    appendAssistantReplay(messages: object[], replay: object[], preloadedSkillCallIds: ReadonlySet<string>): void;
}

/** 流式/非流式响应的单次请求解码器。 */
export interface OpenAIDialectDecoder {
    /** 把原始 delta/message 解析成 AssistantMessage，可补充先前已声明的工具调用。 */
    parseRawMessage(raw: unknown, earlierCallUpdates?: ToolCallUpdate[]): AssistantMessage;
}

/**
 * OpenAI 兼容协议的方言实现：由方言创建自己的请求构建器与响应解码器。
 *
 * 适配器只解析一次方言，并在整个生命周期内使用同一组请求和响应实现。
 */
export interface OpenAIDialect<Id extends string = string> {
    readonly policy: OpenAIDialectPolicy<Id>;
    /** 请求侧：方言决定用哪个构建器（可返回子类以覆盖序列化行为）。 */
    createRequestBuilder(model?: DialectModel): OpenAIRequestBuilder;
    /** 每次请求新建解码器，默认方言使用标准消息解析。 */
    createDecoder(model: DialectModel): OpenAIDialectDecoder | undefined;
}
