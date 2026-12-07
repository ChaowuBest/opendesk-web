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

import { AssistantMessage, ChatContext, isCompactBoundaryMessage, UserMessage } from '../../messages.js';
import {
    buildContextProjection,
    buildToolDefinitions,
    resolveAssistantMessageParts,
    resolvePreloadedSkillCallIds,
    type AdapterMessageBuildOptions
} from '../context.js';
import type { DialectModel, OpenAIRequestReplay } from './types.js';

/**
 * OpenAI 兼容协议的请求体构建器。
 *
 * 基类提供通用序列化，也用于压缩流程的预算估算。
 * 传输适配器可以通过方言钩子叠加协议特有字段。
 */
export class OpenAIRequestBuilder {
    constructor(protected readonly model?: DialectModel) {}

    /**
     * 构建 messages 数组。
     *
     * 每次组装请求重新创建回放钩子，用于本次消息投影。
     */
    buildMessages(
        chatContext: ChatContext,
        supportsVision: boolean = true,
        options: AdapterMessageBuildOptions = {}
    ): object[] {
        const projection = buildContextProjection(chatContext, options);
        const messages: object[] = [];
        const replay = this.createRequestReplay();

        if (projection.systemPrompt !== undefined) {
            messages.push(projection.systemPrompt.toOpenAIMessage());
        }

        for (const message of projection.messages) {
            if (isCompactBoundaryMessage(message)) {
                messages.push(message.toOpenAIMessage());
            } else if (message instanceof AssistantMessage) {
                if (message.content.length === 0) {
                    continue;
                }
                const parts = resolveAssistantMessageParts(projection, message);
                const replayed = message.buildOpenAIMessagesFromParts(
                    parts,
                    projection.toolResultOverrides,
                    supportsVision,
                    projection.hydratedToolImages,
                    replay ? (call) => replay.toolCallExtraContent(call, message) : undefined
                );
                if (replay) replay.appendAssistantReplay(messages, replayed, resolvePreloadedSkillCallIds(parts));
                else messages.push(...replayed);
            } else if (message instanceof UserMessage) {
                messages.push(message.toOpenAIMessage(supportsVision));
            } else {
                messages.push((message as any).toOpenAIMessage());
            }
        }

        this.finalizeRequestMessages(messages);
        return messages;
    }

    buildToolOptions(chatContext: ChatContext): object {
        const tools = buildToolDefinitions(chatContext);
        if (tools.length === 0) {
            return {};
        }
        return {
            tool_choice: 'auto',
            tools: tools.map((tool) => ({
                type: 'function',
                function: {
                    name: tool.name,
                    description: tool.description,
                    parameters: tool.parameters
                }
            }))
        };
    }

    /** 方言钩子：消息回放策略。基类不做任何改写。 */
    protected createRequestReplay(): OpenAIRequestReplay | undefined {
        return undefined;
    }

    /** 方言钩子：整份 messages 组装完成后的补全。 */
    protected finalizeRequestMessages(_messages: object[]): void {
        // 基类无需补全。
    }
}
