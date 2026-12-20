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

import type { AssistantMessagePart, ChatMessage } from '../main/aikernel/types/messages.js';
import type { TaskOrigin } from '../main/aikernel/types/participant.js';
import { resolveRootTaskId, taskParentMap } from './utils/taskRoot.js';

// 旧版记忆任务没有记录来源，只能通过内部标记和存档中的固定名称识别。
export const MEMORY_REVIEW_TASK_NAME = '[记忆更新] 长期记忆';

export type TaskListItem = {
    task_id: string;
    parent_id?: string | null;
    task_name?: string | null;
    internal?: boolean;
    origin?: TaskOrigin;
};

/** 普通历史、搜索、清理和后台视图都按整棵任务树隔离。 */
export function automationTaskIds(tasks: readonly TaskListItem[]) {
    const ids = new Set<string>();
    for (const task of tasks) {
        if (task.origin?.type === 'automation' || (task.internal && task.task_name === MEMORY_REVIEW_TASK_NAME)) {
            ids.add(task.task_id);
        }
    }
    if (ids.size) {
        const parents = taskParentMap(tasks);
        for (const task of tasks) {
            if (task.parent_id && ids.has(resolveRootTaskId(task.task_id, parents))) ids.add(task.task_id);
        }
    }
    return ids;
}

export function ordinaryTasks<T extends TaskListItem>(tasks: readonly T[]): T[] {
    const ids = automationTaskIds(tasks);
    return tasks.filter((task) => !ids.has(task.task_id));
}

// 重启、阅读和投递按同一口径判断轮次，同轮引导和独立附件不算新的输入。
export function isAutomationPrompt(message: ChatMessage) {
    return (
        message.role === 'user' &&
        !message.internal &&
        message.metadata?.origin?.reason !== 'steer' &&
        message.content.some((part) => part.type !== 'file')
    );
}

export function isFirstAutomationTurn(messages: ChatMessage[], end = messages.length) {
    let prompts = 0;
    for (let i = 0; i < end; i++) {
        if (isAutomationPrompt(messages[i]) && ++prompts === 2) return false;
    }
    return true;
}

/** 只解析协议约定的末行，保留正文中的普通 JSON。 */
export function extractRunResult(text: string, memoryReview = false): { summary?: string; changed?: boolean } {
    const line = text.trimEnd().split('\n').at(-1);
    if (!line?.trimStart().startsWith('{')) return {};
    try {
        const result = JSON.parse(line);
        const field = memoryReview ? 'summary' : 'opendesk_run_summary';
        const value = result[field];
        if (typeof value !== 'string' || Object.keys(result).some((key) => key !== field && key !== 'changed'))
            return {};
        if ('changed' in result && typeof result.changed !== 'boolean') return {};
        const summary = Array.from(value.replace(/\s+/gu, ' ').trim()).slice(0, 200).join('');
        return summary ? { summary, changed: result.changed } : {};
    } catch {
        return {};
    }
}

/** 协议尾行只用于执行摘要。保留存档原文，避免影响复制、后续轮次和工具调用。 */
export function automationAnswerBody(text: string, memoryReview = false): string {
    const { summary } = extractRunResult(text, memoryReview);
    if (!summary) return text;
    const body = text.trimEnd().replace(/(?:^|\r?\n)[^\n]*$/, '');
    return body.trim() ? body : summary;
}

/** 同一条消息可能包含多轮工具调用，正文和运行摘要只取最后一次调用后的回答。 */
export function finalAnswer(content: AssistantMessagePart[]) {
    const start = content.findLastIndex((p) => p?.type === 'tool_call') + 1;
    const text = content
        .slice(start)
        .filter((p) => p?.type === 'text')
        .map((p) => p.text)
        .join('\n');
    return { start, text };
}
