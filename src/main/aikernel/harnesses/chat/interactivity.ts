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

import { GlobalHooks, type OnTailcardGenerationCallback } from '../../hooks.js';
import { isAssistantMessage, isUserMessage, type ChatMessage } from '../../messages.js';
import { getLocale, tForLocale } from '../../../../locale/index.js';

/** 自上一次面向用户的 text part 起允许静默执行的工具调用上限；超过即要求先向用户同步进展 */
const TOOL_CALL_CHECKPOINT_THRESHOLD = 10;

/** 进展同步提醒卡的分区 id；同一请求内重复返回由 Hooks 去重（保留首次） */
const CHECKPOINT_CARD_ID = 'chat-interactivity-progress-checkpoint';

/**
 * 统计自最后一次非空 text part 以来累计的工具调用数量。
 *
 * 从上下文尾部向前扫描 assistant 消息：工具调用逐个累加，一旦遇到非空 text part
 * 即视为 agent 已经向用户说过话，停止累加并返回当前计数。reasoning / error /
 * 图片等 part 不算汇报，internal user message 也不重置计数；用户新一轮输入才是
 * 计数边界，上一轮遗留的工具调用不计入本轮。
 */
export function countToolCallsSinceLastText(messages: readonly ChatMessage[]): number {
    let count = 0;
    for (let index = messages.length - 1; index >= 0; index--) {
        const message = messages[index];
        if (isUserMessage(message)) {
            if (message.internal !== true) return count;
            continue;
        }
        if (!isAssistantMessage(message)) continue;
        for (let partIndex = message.content.length - 1; partIndex >= 0; partIndex--) {
            const part = message.content[partIndex];
            if (part.type === 'text') {
                if (part.text.trim().length > 0) return count;
                continue;
            }
            if (part.type === 'tool_call') {
                count += part.toolcalls.length;
            }
        }
    }
    return count;
}

const interactivityCheckpointCallback: OnTailcardGenerationCallback = ({ task, activeContext, chatContext }) => {
    // 子任务与内部任务的结果不回给用户，要求它们"向用户同步进展"只会污染自身输出
    if (task.internal === true || task.parent_id !== null) return undefined;
    // 优先用压缩后的真实视图：边界之前的历史已被 summary 取代，模型看不到，不应继续计入
    const toolCallCount = countToolCallsSinceLastText((activeContext ?? chatContext).messages);
    if (toolCallCount <= TOOL_CALL_CHECKPOINT_THRESHOLD) return undefined;
    const reminder = tForLocale('chat.interactivity.tool_call_checkpoint', task.currentLocale || getLocale(), {
        count: toolCallCount
    });
    return {
        id: CHECKPOINT_CARD_ID,
        priority: 100,
        content: `<system-reminder>${reminder}</system-reminder>`
    };
};

let registered = false;

export function registerInteractivityHarness(): void {
    if (registered) return;
    registered = true;
    GlobalHooks.onTailcardGenerate(interactivityCheckpointCallback);
}
