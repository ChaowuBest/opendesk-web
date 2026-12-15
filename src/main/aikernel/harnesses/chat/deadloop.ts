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

import { GlobalHooks } from '../../hooks.js';
import type { AssistantMessage, AssistantMessagePart, ToolCall } from '../../messages.js';
import { logger } from '../../../utils/logger.js';
import { RepetitionDetector } from './repetition-detector.js';
import { findRepetitionKeepChars } from './repetition-truncation.js';

/** 单次 LLM 请求中允许的最大工具调用数量 */
const MAX_TOOLCALLS_PER_REQUEST = 10;

let registered = false;

// 每个 part 一份检测状态，用对象身份区分回滚后复用下标的新 part。同一分片可能同时
// 修改 reasoning 与 text，单槽记录会让两者互相覆盖、每次切换都从头重扫整段文本。
const detectorStates = new WeakMap<AssistantMessage, Map<AssistantMessagePart, RepetitionDetector>>();

function detectorFor(message: AssistantMessage, part: AssistantMessagePart): RepetitionDetector {
    let detectors = detectorStates.get(message);
    if (!detectors) {
        detectors = new Map();
        detectorStates.set(message, detectors);
    }
    let detector = detectors.get(part);
    if (!detector) {
        detector = new RepetitionDetector();
        detectors.set(part, detector);
    }
    return detector;
}

export function registerDeadloopHarness(): void {
    if (registered) return;
    registered = true;

    GlobalHooks.beforeToolcallChunkMerge(
        async ({ task, chunkHasNewToolCall, requestToolCalls, confirmedToolCalls }) => {
            // 1. 工具调用数量限制：当前已有 >= MAX 个，且即将追加新工具调用时拒绝
            if (
                chunkHasNewToolCall &&
                requestToolCalls.length + (confirmedToolCalls?.length ?? 1) > MAX_TOOLCALLS_PER_REQUEST
            ) {
                logger.warn(
                    `task ${task.task_id}: tool call limit (${MAX_TOOLCALLS_PER_REQUEST}) reached, ` +
                        `rejecting new tool call from this request`
                );
                return {
                    operation: 'reject',
                    message: `tool call limit (${MAX_TOOLCALLS_PER_REQUEST}) reached`
                };
            }

            // 2. 重复工具调用检测：已解析的工具调用中是否存在 tool_name + args_string 完全相同的
            const calls = confirmedToolCalls ? [...requestToolCalls, ...confirmedToolCalls] : requestToolCalls;
            if (calls.length >= 2) {
                const dupIndex = findDuplicateToolCallIndex(calls);
                if (dupIndex >= 0) {
                    const dup = calls[dupIndex];
                    logger.warn(
                        `task ${task.task_id}: duplicate tool call detected ` +
                            `(tool="${dup.tool_name}", index=${dupIndex})`
                    );
                    return {
                        operation: 'reject',
                        message: `duplicate tool call detected (tool="${dup.tool_name}")`
                    };
                }
            }

            return { operation: 'accept' };
        }
    );

    // 3. 文本重复（退化循环）检测：思考与正文都覆盖
    GlobalHooks.afterAssistantChunkMerge(async ({ task, assistantMessage, firstAffectedPart, final }) => {
        for (let partIndex = firstAffectedPart; partIndex < assistantMessage.content.length; partIndex++) {
            const part = assistantMessage.content[partIndex];
            if (part.type !== 'text' && part.type !== 'reasoning') continue;
            const text = part.type === 'text' ? part.text : part.content;
            const detector = detectorFor(assistantMessage, part);
            // 流结束时补判定末尾不足一个检查区间的文本；平时按 checkInterval 整段推进。
            const verdict = final ? detector.flush(text) : detector.feed(text);
            if (!verdict) continue;

            const keepChars = findRepetitionKeepChars(text, verdict);
            logger.warn(
                `task ${task.task_id}: repetition loop detected (metric=${verdict.metric}, ` +
                    `value=${verdict.value.toFixed(3)}, part=${partIndex}, total=${text.length}, ` +
                    `discarded=${text.length - keepChars})`
            );

            return {
                operation: 'interrupt',
                reason: 'repetition',
                // 给模型的协议文本，不参与本地化；与其它协议反馈一样使用英文。
                message:
                    '<system-reminder>Your previous output fell into a repetition loop (the same content ' +
                    'was generated over and over) and has been truncated automatically. Give the next ' +
                    'conclusion or tool call directly instead of restating what you already said.</system-reminder>',
                rollback: { partIndex, keepChars }
            };
        }
        return { operation: 'accept' };
    });
}

function findDuplicateToolCallIndex(calls: readonly ToolCall[]): number {
    for (let i = 1; i < calls.length; i++) {
        const current = calls[i];
        if (!current.tool_name) continue;
        const currentArgs = current.args_string ?? '';
        for (let j = 0; j < i; j++) {
            if (calls[j].tool_name === current.tool_name && (calls[j].args_string ?? '') === currentArgs) {
                return i;
            }
        }
    }
    return -1;
}
