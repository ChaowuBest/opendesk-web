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

import type { TaskState } from '../states/tasks.js';
import type { SubTaskResult } from './common.js';
import type { TextMessagePart } from '../messages.js';
import { AssistantMessage, UserMessage, ToolCall, ToolCallMessagePart, ErrorMessagePart } from '../messages.js';
import { GlobalHooks } from '../hooks.js';
import { getTaskTodosForDisplay } from '../todos/task-todos.js';
import { checkTermination } from '../termination.js';
import { logger } from '../../utils/logger.js';
import { Setting } from '../../utils/setting.js';

// ─── Constants ────────────────────────────────────────────────────────────────

const MAIN_TASK_INCOMPLETE_TODOS_REMINDER = `你的待办列表中还有未完成的事项，请先完成所有待办事项（或将不再需要的待办标记为 completed）。`;

const SUBTASK_ENFORCE_ATTEMPT_COMPLETION_MESSAGE = `
请使用 planning-attemptCompletion 工具来结束当前对话回合。
无论任务成功、失败还是因缺少信息无法继续，都必须调用 planning-attemptCompletion 结束任务。
`.trim();

export const ATTEMPT_COMPLETION_TOOL_NAME = 'planning-attemptCompletion';

// ─── Helper Functions ─────────────────────────────────────────────────────────

/**
 * 从任务的消息历史中提取最后 N 条内容项（文本/工具调用摘要），
 * 用于在子任务被用户手动停止时向父任务提供上下文。
 */
function extractLastMessages(task: TaskState, count: number): string {
    const items: string[] = [];
    const messages = task.chat_context.messages;

    for (const msg of messages) {
        if (msg instanceof UserMessage) {
            for (const part of msg.content) {
                if (part.type === 'text') {
                    const text = (part as TextMessagePart).text;
                    items.push(`[用户] ${text.length > 200 ? text.slice(0, 200) + '...' : text}`);
                }
            }
        } else if (msg instanceof AssistantMessage) {
            for (const part of msg.content) {
                if (part.type === 'text') {
                    const text = (part as TextMessagePart).text;
                    items.push(`[助手] ${text.length > 200 ? text.slice(0, 200) + '...' : text}`);
                } else if (part.type === 'tool_call') {
                    for (const tc of (part as ToolCallMessagePart).toolcalls) {
                        const resultSnippet = tc.result ? `: ${tc.result.substring(0, 100)}` : '';
                        items.push(`[工具] ${tc.tool_name}(${tc.status})${resultSnippet}`);
                    }
                }
            }
        }
    }
    return items.slice(-count).join('\n');
}

/**
 * 为被用户手动停止的子任务追加一条合成的 attemptCompletion 工具调用，
 * 使子任务的结束方式在架构上与正常完成保持一致——始终通过 extractAttemptCompletionResult 提取结果。
 */
export async function appendSubTaskStopCompletion(subTask: TaskState): Promise<void> {
    if (extractAttemptCompletionResult(subTask)) return;
    const lastMessages = extractLastMessages(subTask, 5);
    const errorResult = `子任务被用户手动停止。\n\n子任务最后的消息记录:\n${lastMessages}`;

    const lastMessage = getCompletionAssistantMessage(subTask);

    const toolCall = new ToolCall(
        0,
        `stop_${crypto.randomUUID()}`,
        ATTEMPT_COMPLETION_TOOL_NAME,
        JSON.stringify({ type: 'fail', message: errorResult })
    );
    toolCall.args_object = { type: 'fail', message: errorResult };
    toolCall.status = 'success';
    toolCall.result = JSON.stringify({ accepted: true, type: 'fail' });

    const tool = subTask.chat_context.getTool(ATTEMPT_COMPLETION_TOOL_NAME);
    if (tool) toolCall.setTool(tool);

    const toolCallPart = new ToolCallMessagePart();
    toolCallPart.push(toolCall);
    lastMessage.content.push(toolCallPart);

    if (subTask.needsHtmlRender) {
        await toolCall.freezeRenderResult();
    }

    logger.info(`[subtask] appended synthetic stop attemptCompletion for subtask=${subTask.task_id}`);
}

// ─── Extract attemptCompletion Result ──────────────────────────────────────────

function getCompletionAssistantMessage(task: TaskState): AssistantMessage {
    const generation = task.getTurnGeneration();
    const lastMessage = task.chat_context.lastMessage();
    if (lastMessage instanceof AssistantMessage && (lastMessage.metadata?.execution?.generation ?? 0) === generation) {
        return lastMessage;
    }
    const message = new AssistantMessage();
    message.metadata = { execution: { generation } };
    task.chat_context.appendMessage(message);
    return message;
}

/**
 * 从当前 turn 的消息中读取已接受的完成结果。
 * 旧版执行器先 stop 再回写结果，已接受的调用可能保留 error 状态。
 */
export function extractAttemptCompletionResult(
    task: TaskState,
    generation = task.getTurnGeneration()
): Omit<SubTaskResult, 'subtask_id'> | null {
    const messages = task.chat_context.messages;
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (!(message instanceof AssistantMessage) || (message.metadata?.execution?.generation ?? 0) !== generation) {
            continue;
        }
        for (let j = message.content.length - 1; j >= 0; j--) {
            const part = message.content[j];
            if (part.type !== 'tool_call') continue;
            for (let k = part.toolcalls.length - 1; k >= 0; k--) {
                const call = part.toolcalls[k];
                if (call.tool_name !== ATTEMPT_COMPLETION_TOOL_NAME || !call.args_object) continue;
                const args = call.args_object;
                const accepted =
                    call.status === 'success' || call.result === JSON.stringify({ accepted: true, type: args.type });
                if (!accepted) continue;
                if ('type' in args) {
                    return { success: args.type === 'success', result: args.message || '', status: args.type };
                }
                return { success: args.success === true, result: args.result || '' };
            }
        }
    }
    return generation === task.getTurnGeneration() ? (task.extensions.getSubTaskCompletionResult() ?? null) : null;
}

/**
 * 检查任务的待办事项是否都已完成
 * 返回 null 表示没有待办事项或全部完成，否则返回未完成数量
 */
function getIncompleteTodoCount(task: TaskState): number | null {
    const todos = getTaskTodosForDisplay(task.task_id);
    if (todos.length === 0) return null;
    const incomplete = todos.filter((t) => t.status !== 'completed').length;
    return incomplete > 0 ? incomplete : null;
}

// ─── Error Part Detection & Synthetic Completion ──────────────────────────────

/**
 * 检查任务最后一条 AssistantMessage 中是否包含 ErrorMessagePart
 */
function getLastMessageErrorPart(task: TaskState, generation?: number): ErrorMessagePart | null {
    const messages = task.chat_context.messages;
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (!(message instanceof AssistantMessage)) continue;
        if (generation !== undefined && (message.metadata?.execution?.generation ?? 0) !== generation) continue;
        for (const part of message.content) {
            if (part.type === 'error') return part as ErrorMessagePart;
        }
        return null;
    }
    return null;
}

/**
 * 当检测到错误 part 时，自动追加一个合成的 fail 类型 attemptCompletion 工具调用，
 * 避免钩子反复要求 LLM 输出 attemptCompletion 导致死循环。
 */
async function appendSyntheticErrorAttemptCompletion(task: TaskState, errorPart: ErrorMessagePart): Promise<void> {
    const lastMessage = getCompletionAssistantMessage(task);

    const errorMessage = `${errorPart.title}: ${errorPart.message}`;
    const toolCall = new ToolCall(
        0,
        `err_${crypto.randomUUID()}`,
        ATTEMPT_COMPLETION_TOOL_NAME,
        JSON.stringify({ type: 'fail', message: errorMessage })
    );
    toolCall.args_object = { type: 'fail', message: errorMessage };
    toolCall.status = 'success';
    toolCall.result = JSON.stringify({ accepted: true, type: 'fail' });

    const tool = task.chat_context.getTool(ATTEMPT_COMPLETION_TOOL_NAME);
    if (tool) toolCall.setTool(tool);

    if (task.needsHtmlRender) {
        await toolCall.freezeRenderResult();
    }

    const toolCallPart = new ToolCallMessagePart();
    toolCallPart.push(toolCall);
    lastMessage.content.push(toolCallPart);

    logger.warn(`task ${task.task_id}: appended synthetic error attemptCompletion for error "${errorPart.title}"`);
}

// ─── Hook Registration ────────────────────────────────────────────────────────

/**
 * 为子任务注册 attemptCompletion 检查钩子（任务级钩子）
 * 在 turn 结束前检查是否已调用 attemptCompletion，如果没有则拒绝结束并提示
 */
export function registerSubTaskAttemptCompletionHook(subTask: TaskState): void {
    subTask.hooks.beforeFinishTurn(async ({ task }) => {
        if (extractAttemptCompletionResult(task)) {
            return { operation: 'finish' };
        }
        if (task.stop_requested_by_user) {
            return { operation: 'finish' };
        }
        const errorPart = getLastMessageErrorPart(task, task.getTurnGeneration());
        if (errorPart) {
            await appendSyntheticErrorAttemptCompletion(task, errorPart);
            return { operation: 'finish' };
        }
        return { operation: 'reject', message: SUBTASK_ENFORCE_ATTEMPT_COMPLETION_MESSAGE };
    });

    subTask.hooks.afterFinishTurn(async ({ task }) => {
        if (task.stop_requested_by_user) {
            await appendSubTaskStopCompletion(task);
        }
    });
}

/**
 * 本轮是否已通过工具向用户发出可见回复（如 agentoffice-sendReply）。
 *
 * 工具型回复的文本在 tool args 里、assistant 消息末尾没有普通文本；若仍按
 * 「trailing response is empty」判为 interrupted 并强制续跑，会形成重复回复循环。
 */
export function shouldSkipTerminationRecovery(task: Pick<TaskState, 'userVisibleReplySent'>): boolean {
    return task.userVisibleReplySent === true;
}

/**
 * 注册主任务的 beforeFinishTurn 全局钩子
 * - 通过 checkTermination 判断对话是否异常中断
 * - 检查待办事项是否都已完成
 */
export function registerMainTaskTerminationHook(): void {
    GlobalHooks.beforeFinishTurn(async ({ task, modelRequestOptions }) => {
        // 只处理主任务（没有 parent_id）
        if (task.parent_id !== null) {
            return { operation: 'finish' };
        }
        if (task.stop_requested_by_user) {
            return { operation: 'finish' };
        }

        // 检查最后一条消息是否包含错误 part，如果有则直接结束
        const errorPart = getLastMessageErrorPart(task);
        if (errorPart) {
            return { operation: 'finish' };
        }

        // 已通过工具向用户发出可见回复：本轮目的已达成，不再强制续跑
        if (shouldSkipTerminationRecovery(task)) {
            task.lastTerminationState = 'finished';
            return { operation: 'finish' };
        }

        // 先通过 LLM 判断对话终止状态：interrupted / question / finished
        // - interrupted → 强制继续
        // - question → 停下来等待用户回复
        // - finished → 进一步检查 TodoWrite 计划是否完成
        let terminationState: string = 'finished';
        const taskConfig = Setting.getInstance().getData().task_config;
        if (taskConfig?.termination_check !== false) {
            try {
                terminationState = await checkTermination(task, modelRequestOptions);
            } catch (err) {
                logger.warn(`checkTermination failed: ${err instanceof Error ? err.message : err}`);
            }
        }
        // 记录终止状态到 task，供 afterFinishTurn 回调判断会话是否真正结束
        task.lastTerminationState = terminationState as 'finished' | 'interrupted' | 'question';

        if (terminationState === 'interrupted') {
            return {
                operation: 'reject',
                message: '<system-reminder>当前对话异常中断，你需要继续对话</system-reminder>'
            };
        }

        if (terminationState === 'question') {
            // 模型在向用户提问，应当停下来等待用户回复
            return { operation: 'finish' };
        }

        // terminationState === 'finished'：检查待办事项是否都已完成
        const incompleteTodos = getIncompleteTodoCount(task);
        if (incompleteTodos !== null) {
            return { operation: 'reject', message: MAIN_TASK_INCOMPLETE_TODOS_REMINDER };
        }

        return { operation: 'finish' };
    });
}

// ─── 注册全局钩子 ─────────────────────────────────────────────────────────────

registerMainTaskTerminationHook();
