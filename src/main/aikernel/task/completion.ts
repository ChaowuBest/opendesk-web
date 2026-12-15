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

import { OpenAIAdapter } from '../adapters/openai.js';
import { ContextPreparationBlockedError, isContextLimitError } from '../compaction/compact-error.js';
import { resolveContextWindow, estimateAutoCompactContextTokens } from '../compaction/auto-compact.js';
import { ModelContextBudgets } from '../compaction/model-context-budget.js';
import {
    calculateCompactionBudget,
    checkRequestBudget,
    estimateRequestPayloadTokens
} from '../compaction/request-budget.js';
import { prepareContextForModel } from '../compaction/pipeline.js';
import { estimateTextTokens } from '../../../utils/token-estimation.js';
import { type UsageCompactRecovery, MAX_COMPACT_RECOVERY_ATTEMPTS } from '../compaction/full-compact.js';
import { buildActiveContextView } from '../compaction/context-view.js';
import {
    describeActiveContextVariant,
    describeCompactPlanVariant,
    logCompactInfo
} from '../compaction/compact-trace.js';
import { LLM, type LLMRequestOptions } from '../llm.js';
import { Setting, type ModelInstance } from '../../utils/setting.js';
import { logger } from '../../utils/logger.js';
import {
    getEvidenceCardPreviewOptions,
    getEvidenceCardSettings,
    recordEvidenceCardLLMUsage
} from '../../utils/evidencecard.js';
import { AssistantMessage, AssistantMessagePart, ToolCall, AssistantResponse } from '../messages.js';
import { buildRequestChatContext } from '../adapters/context.js';
import type { ActiveContextView } from '../compaction/types.js';
import {
    collectToolCalls,
    hasRequestToolCall,
    chunkIntroducesNewToolCall,
    finalizeToolCallArgs,
    removeToolCallsFrom,
    resolveStreamingToolCallsForTask
} from '../task/tool-resolver.js';
import { migrateInlineToolResultImages } from '../task/image-externalization.js';
import type { AssistantChunkRollback, ToolcallHookRejection } from '../hooks.js';
import type { TaskState } from '../states/tasks.js';
import type { TaskStatus } from './types.js';
import {
    getLLMRetryDelayMs,
    errorToMessage,
    type TaskUpdateRetryChunk,
    type TaskModelRequestOptions
} from './types.js';
import type { ReasoningEffort } from '../types/reasoning.js';
import { AgentExecutionInstrumentationRegistry } from '../../telemetry/agent-execution.js';
import {
    classifyModelRequestError,
    getModelRequestRetryAfterMs,
    isModelServiceResponseError,
    isNetworkConnectionError
} from '../../utils/model-request-error.js';
import { t } from '../../../locale/index.js';

/**
 * 读取任务的当前状态。await 间隙中任务可能被 stop / 新 turn 并发改变状态，
 * 直接读 task.task_status 会受 TS 此前控制流窄化的影响而误报"比较无重叠"，
 * 经由本函数取值以还原完整的 TaskStatus 联合。
 */
function currentTaskStatus(task: TaskState): TaskStatus {
    return task.task_status;
}

function getAssistantResponseError(response: AssistantResponse): Error | undefined {
    if (response.finish_reason !== 'error') {
        return undefined;
    }

    if (response.request_error) {
        return response.request_error;
    }

    const errorPart = response.content.content.find((part) => part.type === 'error');
    if (errorPart?.type === 'error') {
        return new Error(errorPart.message || errorPart.title || 'LLM request failed');
    }
    return new Error('LLM request failed');
}

/**
 * 当前任务是否正处在 LLM 自动重试的等待窗口内。
 */
export function isLLMRetryDelayPendingForTask(task: TaskState): boolean {
    return task._retryDelayPending && task.task_status === 'running';
}

/**
 * 跳过 LLM 重试的等待时间，立即发起下一次重试。
 * 从 GUI "立即重试" 按钮或 TUI /retry 命令触发。
 */
export function skipRetryDelayForTask(task: TaskState): boolean {
    if (task._retryNowResolver) {
        logger.info(`task ${task.task_id}: user requested immediate retry`);
        task._retryNowResolver();
        task._retryNowResolver = null;
        return true;
    }
    return false;
}

export function findRebasedPartIndex(
    beforeTypes: Array<AssistantMessagePart['type']>,
    afterParts: AssistantMessagePart[]
): number {
    const length = Math.min(beforeTypes.length, afterParts.length);
    for (let i = 0; i < length; i++) {
        if (beforeTypes[i] !== afterParts[i].type) {
            return i;
        }
    }
    return -1;
}

export async function sendRetryFeedbackForTask(
    task: TaskState,
    update: Omit<TaskUpdateRetryChunk, 'type' | 'task_id' | 'task_status'>
) {
    task.retainAvailableTaskUpdateSubscribers('retry feedback');
    if (task.subscribers.length === 0) return;

    const chunkUpdate: TaskUpdateRetryChunk = {
        type: 'retry',
        task_id: task.task_id,
        task_status: task.task_status,
        ...update
    };

    task.publishTaskUpdate(chunkUpdate, 'retry feedback');
}

export async function waitForLLMRetryDelayForTask(
    task: TaskState,
    attempt: number,
    delayMs: number,
    error: unknown,
    expectedGeneration: number = task.getTurnGeneration()
): Promise<boolean> {
    const nextRetryAt = Date.now() + delayMs;
    const errorMessage = errorToMessage(error);
    task._retryDelayPending = true;
    const emitScheduled = () =>
        sendRetryFeedbackForTask(task, {
            attempt,
            delay_ms: delayMs,
            next_retry_at: nextRetryAt,
            error_message: errorMessage,
            status: 'scheduled'
        });

    let cancelWait = () => {};
    const waitPromise = new Promise<boolean>((resolve) => {
        let settled = false;
        let interval: ReturnType<typeof setInterval> = undefined as any;
        let timeout: ReturnType<typeof setTimeout> = undefined as any;
        let lastScheduledEmitAt = Date.now();
        const retryNowResolver = () => settle(true);
        const cleanup = () => {
            clearInterval(interval);
            clearTimeout(timeout);
            if (task._retryNowResolver === retryNowResolver) {
                task._retryDelayPending = false;
                task._retryNowResolver = null;
            }
        };
        const settle = (value: boolean) => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(value);
        };
        cancelWait = () => settle(false);
        task._retryNowResolver = retryNowResolver;
        const tick = () => {
            if (task._retryNowResolver !== retryNowResolver) {
                settle(false);
                return;
            }
            if (
                task.task_status === 'stopped' ||
                task.getTurnGeneration() !== expectedGeneration ||
                !task._retryDelayPending
            ) {
                void clearLLMRetryFeedbackForTask(task, attempt, delayMs, nextRetryAt, errorMessage).finally(() =>
                    settle(false)
                );
                return;
            }
            // Keep polling every second so a stopped or superseded turn can cancel
            // promptly, but refresh the countdown no more than once every 10 seconds.
            if (Date.now() - lastScheduledEmitAt >= 10_000) {
                lastScheduledEmitAt = Date.now();
                void emitScheduled();
            }
        };
        interval = setInterval(tick, 1000);
        timeout = setTimeout(
            () =>
                settle(
                    task.task_status !== 'stopped' &&
                        task.getTurnGeneration() === expectedGeneration &&
                        task._retryNowResolver === retryNowResolver
                ),
            delayMs
        );
    });

    await emitScheduled();
    if (task.getTurnGeneration() !== expectedGeneration) {
        cancelWait();
    }
    return await waitPromise;
}

export async function clearLLMRetryFeedbackForTask(
    task: TaskState,
    attempt: number,
    delayMs: number,
    nextRetryAt: number,
    errorMessage: string
): Promise<void> {
    await sendRetryFeedbackForTask(task, {
        attempt,
        delay_ms: delayMs,
        next_retry_at: nextRetryAt,
        error_message: errorMessage,
        status: 'cleared'
    });
}

/**
 * 一次请求结束后的中断反馈：
 * - `reject`：工具调用被钩子拒绝（原有语义）；
 * - `degeneration`：正文/思考内容被判定为重复循环，已截断并主动打断本次请求。
 */
export type TurnInterruptFeedback =
    | ToolcallHookRejection
    | {
          operation: 'degeneration';
          /** 给模型的协议文本，作为下一轮请求的提示 */
          message: string;
          /** 被丢弃的字符数，用于日志与诊断 */
          discardedChars: number;
      };

/**
 * 把复读中断反馈落到 assistant 消息上：按 rollback 截断文本，返回中断反馈。
 *
 * @param retainParts 至少保留的 part 数；合并前已存在的 part（已收口的工具调用）不能丢
 */
function degenerationFeedback(
    message: string,
    assistantMessage: AssistantMessage,
    rollback: AssistantChunkRollback | undefined,
    retainParts: number
): TurnInterruptFeedback {
    const discarded = rollback
        ? assistantMessage.truncateStreamPart(rollback.partIndex, rollback.keepChars, retainParts)
        : 0;
    return { operation: 'degeneration', message, discardedChars: discarded };
}

/**
 * @returns 工具调用钩子的拒绝反馈或文本重复的中断反馈；未被中断时返回 false
 */
export async function processTaskCompletion(
    task: TaskState,
    modelRequestOptions?: TaskModelRequestOptions
): Promise<TurnInterruptFeedback | false> {
    const assistant_message = task.chat_context.lastMessage();
    if (assistant_message === undefined || !(assistant_message instanceof AssistantMessage)) {
        return false;
    }

    // 捕获当前 turn 代数，用于在流式过程中检测是否被新 turn 取代。
    // submitUserMessage 会递增 _turnGeneration 并将 task_status 改回 'running'，
    // 仅靠 task_status 检查无法阻止旧 turn 的 processCompletion 继续处理 LLM 响应。
    const myGeneration = task.getTurnGeneration();
    const isCurrentTurn = () => task.getTurnGeneration() === myGeneration;

    const model = task.ensureValidModelOrFallback();
    const usageRecovery: UsageCompactRecovery = { attempts: 0 };
    let streamOptions:
        | {
              toolResultOverrides?: Map<string, string>;
              activeContext?: ActiveContextView;
          }
        | undefined = undefined;
    let requestActiveContext: ActiveContextView | undefined;
    let requestTailText: string | undefined = undefined;
    let preparedContextTokens = 0;
    const evidenceCardEnabled = task.refreshEvidenceCardFeatureState();
    const evidenceCardSettings = getEvidenceCardSettings(evidenceCardEnabled);
    try {
        const contextWindow = await resolveContextWindow(model);
        const budget = contextWindow > 0 ? calculateCompactionBudget(contextWindow) : undefined;
        const preparation = await prepareContextForModel(task.chat_context, model, {
            resolvedContextWindow: contextWindow,
            forceCompact:
                budget !== undefined &&
                !checkRequestBudget({
                    budget,
                    requestedOutputTokens: budget.summaryOutputTokens,
                    estimatedInputTokens: estimateAutoCompactContextTokens(task.chat_context, model)
                        .estimatedContextTokens
                }).allowed,
            compactStateManaged: true,
            executeCompact: async (toolResultOverrides) =>
                (
                    await task.compactTaskContext({
                        trigger: 'auto',
                        model,
                        modelRequestOptions,
                        usageRecovery,
                        toolResultOverrides
                    })
                ).compacted,
            beforeCompact: () => {
                logCompactInfo(task.task_id, {
                    source: 'tasks',
                    event: 'auto_compacting_context',
                    message: `Auto-compacting context for task ${task.task_id}`
                });
            },
            enableToolResultBudget: true,
            enableMicrocompact: false,
            enableSessionMemoryCompact: true,
            taskId: task.task_id,
            toolResultReplacementState: task.tool_result_replacement_state,
            autoCompactState: task.auto_compact_state,
            microcompactState: task.microcompact_state,
            microcompactRequestKind: 'task_turn',
            microcompactTaskRole: task.getMicrocompactTaskRole(),
            sessionMemoryState: task.session_memory_state,
            ...(evidenceCardEnabled
                ? {
                      toolResultBudgetChars: evidenceCardSettings.toolResultBudgetChars,
                      toolResultBudgetPreviewOptions: getEvidenceCardPreviewOptions(evidenceCardSettings)
                  }
                : {}),
            requestOptions: modelRequestOptions
        });
        if (!isCurrentTurn()) return false;

        if (preparation.toolResultReplacementState) {
            task.tool_result_replacement_state = preparation.toolResultReplacementState;
        }

        if (preparation.autoCompactState) {
            task.setAutoCompactState(preparation.autoCompactState);
        }

        if (preparation.microcompactState) {
            task.setMicrocompactState(preparation.microcompactState);
        }

        if (preparation.sessionMemoryState) {
            task.setSessionMemoryState(preparation.sessionMemoryState);
        }

        if (preparation.compacted) {
            task.clearFileReadStateAfterContextCompaction(
                preparation.sessionMemoryCompacted ? 'session_memory_compact' : 'full_compact'
            );
        }

        // 请求准备（budget/microcompact/compact）可能刚把条目压缩接管：被压缩条目的
        // 内联大图此时补外置落盘（幂等，函数内部在外置成功后自行标记脏任务落盘）。
        // 未压缩条目保持内联，活跃窗口内的图片随请求直接发送，不产生请求构建期的回灌读盘。
        try {
            await migrateInlineToolResultImages(task);
        } catch (externalizeError) {
            logger.warn(`compressed image externalization skipped for task ${task.task_id}: ${externalizeError}`);
        }

        if (preparation.sessionMemoryCompactResult) {
            const compactVariant = preparation.sessionMemoryCompactResult.plan
                ? describeCompactPlanVariant(preparation.sessionMemoryCompactResult.plan)
                : undefined;
            logCompactInfo(task.task_id, {
                source: 'tasks',
                event: 'session_memory_compact_result',
                message:
                    `[Compact Step9] session memory compact result: compacted=${preparation.sessionMemoryCompacted}, ` +
                    (compactVariant ? `variant=${compactVariant.compactVariant}, ` : '') +
                    `reason=${preparation.sessionMemoryCompactResult.noopReason ?? 'applied'}, ` +
                    `postTokens=${preparation.sessionMemoryCompactResult.postCompactTokens ?? 'unknown'}`,
                data: {
                    compacted: preparation.sessionMemoryCompacted,
                    reason: preparation.sessionMemoryCompactResult.noopReason ?? 'applied',
                    postTokens: preparation.sessionMemoryCompactResult.postCompactTokens ?? 'unknown',
                    ...(compactVariant ?? {})
                }
            });
        }

        const activeContextVariant = describeActiveContextVariant(preparation.activeContext);
        logCompactInfo(task.task_id, {
            source: 'tasks',
            event: 'active_context_compact_variant',
            message:
                `[Compact Step9] active context compact variant=${activeContextVariant.compactVariant}, ` +
                `recentUserPreserved=${activeContextVariant.recentUserPreserved}, ` +
                `startsInsideAssistant=${activeContextVariant.startsInsideAssistant}` +
                (activeContextVariant.startsInsideAssistant
                    ? `, messageId=${activeContextVariant.keepAnchorMessageId}, ` +
                      `roundIndex=${activeContextVariant.kept_anchor_round_index}, ` +
                      `startPartIndex=${activeContextVariant.kept_anchor_start_part_index}`
                    : ''),
            data: {
                ...activeContextVariant
            }
        });

        if (preparation.budgetApplied && preparation.toolResultBudgetStats) {
            const stats = preparation.toolResultBudgetStats;
            logCompactInfo(task.task_id, {
                source: 'tasks',
                event: 'tool_result_budget',
                message:
                    `[Compact Step4] query-time tool result budget: groups=${stats.groupCount}, ` +
                    `overrides=${stats.overrideCount}, reapplied=${stats.reappliedCount}, ` +
                    `newlySelected=${stats.newlySelectedCount}, newlySeen=${stats.newlySeenCount}, ` +
                    `overBudgetGroups=${stats.overBudgetGroupCount}`,
                data: {
                    groupCount: stats.groupCount,
                    overrideCount: stats.overrideCount,
                    reappliedCount: stats.reappliedCount,
                    newlySelectedCount: stats.newlySelectedCount,
                    newlySeenCount: stats.newlySeenCount,
                    overBudgetGroupCount: stats.overBudgetGroupCount
                }
            });
        }

        if (preparation.microcompactStats) {
            const stats = preparation.microcompactStats;
            const skippedSummary = Object.entries(stats.skippedByReason)
                .sort(([leftReason], [rightReason]) => leftReason.localeCompare(rightReason))
                .map(([reason, count]) => `${reason}=${count}`)
                .join(', ');
            logCompactInfo(task.task_id, {
                source: 'tasks',
                event: 'microcompact_analysis_detail',
                message:
                    `[Compact Step5A] microcompact analysis: scanned=${stats.scannedToolCallCount}, ` +
                    `candidates=${stats.candidateCount}, skipped=${stats.skippedCount}, ` +
                    `tailProtected=${stats.tailProtectedCount}, totalCandidateChars=${stats.totalCandidateChars}, ` +
                    `tailAssistantMessages=${stats.tailAssistantMessages}` +
                    (skippedSummary.length > 0 ? `, skippedByReason={${skippedSummary}}` : ''),
                data: {
                    scannedToolCallCount: stats.scannedToolCallCount,
                    candidateCount: stats.candidateCount,
                    skippedCount: stats.skippedCount,
                    tailProtectedCount: stats.tailProtectedCount,
                    totalCandidateChars: stats.totalCandidateChars,
                    tailAssistantMessages: stats.tailAssistantMessages,
                    skippedByReason: stats.skippedByReason
                }
            });

            const topCandidates = [...(preparation.microcompactAnalysis?.candidates ?? [])]
                .sort((left, right) => right.sizeChars - left.sizeChars)
                .slice(0, 3);
            for (const candidate of topCandidates) {
                logCompactInfo(task.task_id, {
                    source: 'tasks',
                    event: 'microcompact_candidate_detail',
                    message:
                        `[Compact Step5A] candidate tool=${candidate.toolName}, chars=${candidate.sizeChars}, ` +
                        `lines=${candidate.sizeLines}, chatIndex=${candidate.chatContextMessageIndex}, ` +
                        `part=${candidate.toolCallPartIndex}, call=${candidate.toolCallIndex}, ` +
                        `resultId=${candidate.resultId}, hasStorage=${candidate.hasResultStorage}`,
                    data: {
                        toolName: candidate.toolName,
                        sizeChars: candidate.sizeChars,
                        sizeLines: candidate.sizeLines,
                        chatContextMessageIndex: candidate.chatContextMessageIndex,
                        toolCallPartIndex: candidate.toolCallPartIndex,
                        toolCallIndex: candidate.toolCallIndex,
                        resultId: candidate.resultId,
                        hasResultStorage: candidate.hasResultStorage
                    }
                });
            }
            if (preparation.microcompactDecision) {
                const decision = preparation.microcompactDecision;
                logCompactInfo(task.task_id, {
                    source: 'tasks',
                    event: 'microcompact_decision_detail',
                    message:
                        `[Compact Step5B] microcompact decision: mode=${decision.mode}, ` +
                        `reason=${decision.reason}, selected=${decision.selectedResultIds.length}, ` +
                        `keptRecent=${decision.keptRecentResultIds.length}, ` +
                        `idleGapMinutes=${decision.idleGapMinutes ?? 'n/a'}, ` +
                        `estimatedCharsBefore=${decision.estimatedCharsBefore}, ` +
                        `estimatedCharsAfter=${decision.estimatedCharsAfter}, ` +
                        `estimatedCharsSaved=${decision.estimatedCharsSaved}`,
                    data: {
                        mode: decision.mode,
                        reason: decision.reason,
                        selectedCount: decision.selectedResultIds.length,
                        selectedResultIds: decision.selectedResultIds,
                        keptRecentCount: decision.keptRecentResultIds.length,
                        keptRecentResultIds: decision.keptRecentResultIds,
                        idleGapMinutes: decision.idleGapMinutes,
                        estimatedCharsBefore: decision.estimatedCharsBefore,
                        estimatedCharsAfter: decision.estimatedCharsAfter,
                        estimatedCharsSaved: decision.estimatedCharsSaved
                    }
                });
            }
            logCompactInfo(task.task_id, {
                source: 'tasks',
                event: 'microcompact_execution_detail',
                message:
                    `[Compact Step5C] microcompact execution: mode=${preparation.microcompactDecision?.mode ?? 'noop'}, ` +
                    `applied=${stats.appliedCount}, ` +
                    `skippedByOverride=${stats.skippedByOverrideCount}, ` +
                    `unshrinkable=${stats.unshrinkableCount}, ` +
                    `charsBefore=${stats.totalCharsBefore}, charsAfter=${stats.totalCharsAfter}`,
                data: {
                    mode: preparation.microcompactDecision?.mode ?? 'noop',
                    appliedCount: stats.appliedCount,
                    skippedByOverrideCount: stats.skippedByOverrideCount,
                    unshrinkableCount: stats.unshrinkableCount,
                    totalCharsBefore: stats.totalCharsBefore,
                    totalCharsAfter: stats.totalCharsAfter
                }
            });

            for (const candidate of preparation.microcompactAppliedCandidates.slice(0, 3)) {
                logCompactInfo(task.task_id, {
                    source: 'tasks',
                    event: 'microcompact_applied_candidate_detail',
                    message:
                        `[Compact Step5C] applied tool=${candidate.toolName}, chars=${candidate.sizeChars}, ` +
                        `lines=${candidate.sizeLines}, chatIndex=${candidate.chatContextMessageIndex}, ` +
                        `part=${candidate.toolCallPartIndex}, call=${candidate.toolCallIndex}, ` +
                        `resultId=${candidate.resultId}`,
                    data: {
                        toolName: candidate.toolName,
                        sizeChars: candidate.sizeChars,
                        sizeLines: candidate.sizeLines,
                        chatContextMessageIndex: candidate.chatContextMessageIndex,
                        toolCallPartIndex: candidate.toolCallPartIndex,
                        toolCallIndex: candidate.toolCallIndex,
                        resultId: candidate.resultId
                    }
                });
            }
        }

        if (
            preparation.compacted ||
            preparation.toolResultStateChanged ||
            preparation.microcompactStateChanged ||
            preparation.autoCompactStateChanged ||
            preparation.sessionMemoryStateChanged
        ) {
            task.persistLater();
        }

        streamOptions = {
            activeContext: preparation.activeContext,
            toolResultOverrides: preparation.toolResultOverrides
        };
        requestActiveContext = preparation.activeContext;
        preparedContextTokens = preparation.contextTokenEstimate?.estimatedContextTokens ?? 0;
    } catch (err: unknown) {
        logger.warn(`Prepare context before completion failed: ${err instanceof Error ? err.message : err}`);
        if (isCurrentTurn()) await task.pauseForContextCompaction(err);
        return false;
    }

    if (!isCurrentTurn()) return false;

    // TailCards use the prepared active view; preparation failures pause before reaching this point.
    requestTailText = await task.hooks.buildTailcards({
        task,
        activeContext: streamOptions?.activeContext,
        chatContext: task.chat_context,
        model,
        requestType: 'streamComplete'
    });

    if (!isCurrentTurn()) return false;

    task.profiler?.beginLLM(task._currentTurn);
    const benchmarkRequest = task.ensureBenchmarkUsageLedger().beginRequest({
        turn: task._currentTurn,
        requestType: 'streamComplete',
        ...task.resolveBenchmarkUsageModelInfo()
    });

    // Track the last sent text part index to avoid duplicate sends
    let lastSentTextPartIndex = -1;
    const toolCallsBeforeCompletion = new Set(collectToolCalls(assistant_message));
    const getCurrentRequestToolCalls = (): ToolCall[] =>
        collectToolCalls(assistant_message).filter((toolCall) => !toolCallsBeforeCompletion.has(toolCall));
    // 记录上次合并后是否已有本次请求的工具调用，用于检测新工具调用到达
    let hadRequestToolCall = false;
    let toolcallRejection: TurnInterruptFeedback | false = false;
    // 已通过 afterToolcallParse 校验的调用：每个调用只校验一次。
    // 原有设计假定「下一个调用 id 到达」即前一个调用收口，但并行交错流式打破了这个前提
    // （call_01 的 id 先到、call_00 的参数后收口），因此流结束时必须补齐校验所有未校验的调用，
    // 否则被交错流式「跳过」的调用会完全绕开 afterToolcallParse 的参数格式校验。
    const validatedToolCalls = new Set<ToolCall>();
    const confirmedStreamToolCalls = new WeakSet<ToolCall>();
    let lastChunk: AssistantResponse | undefined;
    // 解析本次 turn 的有效推理档位（在 turn 起点固定一次，同一 turn 内所有轮次保持一致）：
    // 1. 调用方（modelRequestOptions）显式指定档位 → 优先级最高；
    // 2. 任务级覆盖值 task.reasoningEffort（''/undefined 均视为「使用模型默认档位」）；
    // 3. 兜底回退到实时读取的 modelInstance.reasoning_effort——modelInstance 在此处新建获取
    //    （含最新模型配置），可避免 LLM.__getAdapter 缓存中旧 ModelInstance 引用导致
    //    「修改模型档位后重新发送仍用旧档位」的问题（重新发送会开启新 turn、重新走到这里），
    //    同时不会影响同一 turn 内已固定的档位。
    const turnModelInstance = model
        ? Setting.getInstance().getModelInstance(model, 'chat')
        : Setting.getInstance().getDefaultModelInstance();
    const requestOptions: LLMRequestOptions = {
        ...modelRequestOptions,
        reasoningEffort: resolveTurnReasoningEffort(
            modelRequestOptions?.reasoningEffort,
            task.reasoningEffort,
            turnModelInstance?.reasoning_effort
        ),
        onRetry: (_attempt: number, _delayMs: number, err: unknown) => {
            task.ensureBenchmarkUsageLedger().recordRetry(benchmarkRequest, err);
        },
        disableInternalRetry: true
    };
    let retryAttempt = 0;
    let receivedUsage = false;
    let successfulRequestBoundaryId: string | undefined;
    let requestStartUsage = assistant_message.usage;
    let requestModel = model;
    let requestModelInstance: ModelInstance | null = null;
    let requestContextWindow = 0;
    let completionSucceeded = false;
    let lastRetryState:
        | {
              attempt: number;
              delayMs: number;
              nextRetryAt: number;
              errorMessage: string;
          }
        | undefined;

    try {
        while (task.task_status !== 'stopped' && task.getTurnGeneration() === myGeneration) {
            // Preparation and retry backoff can receive new input too. Return to the
            // turn loop to rebuild context before issuing another model request.
            if (task.inputQueue.hasPending) {
                if (lastRetryState) {
                    await clearLLMRetryFeedbackForTask(
                        task,
                        lastRetryState.attempt,
                        lastRetryState.delayMs,
                        lastRetryState.nextRetryAt,
                        lastRetryState.errorMessage
                    );
                }
                break;
            }
            requestStartUsage = assistant_message.usage;
            // 每次新的模型请求重新开始收集分片，收尾检查不能拿到上一次请求的旧分片。
            lastChunk = undefined;
            try {
                requestModel = task.ensureValidModelOrFallback();
                const effectiveModel = requestModel || Setting.getInstance().getData().default_model || '';
                const modelInstance = Setting.getInstance().getModelInstance(effectiveModel, 'chat');
                requestModelInstance = modelInstance;
                const autoParseThinkTags = modelInstance?.auto_parse_think_tags ?? false;
                logger.info(
                    `task ${task.task_id}: beginCompletionRound ` +
                        `requestModel=${requestModel}, ` +
                        `effectiveModel=${effectiveModel}, ` +
                        `modelInstanceFound=${modelInstance !== null}, ` +
                        `autoParseThinkTags=${autoParseThinkTags}`
                );
                assistant_message.beginCompletionRound(autoParseThinkTags);
                receivedUsage = false;
                successfulRequestBoundaryId = task.chat_context.findCompactBoundary()?.message.metadata.boundary_id;
                const requestChatContext = buildRequestChatContext(task.chat_context, {
                    activeContext: requestActiveContext,
                    ...(streamOptions ?? {})
                });
                const pluginMessageOptions = {
                    activeContext: {
                        startIndex: 0,
                        messages: requestChatContext.messages
                    },
                    // 外置图片回灌按当前任务的 images 目录做严格校验（防穿越读取）
                    taskId: task.task_id,
                    // Tail 只在适配器投影（buildContextProjection）里注入一次：
                    // 这里再拼进 requestChatContext 会让请求体出现两份 Tail。
                    ...(requestTailText ? { requestTailText } : {})
                };
                await AgentExecutionInstrumentationRegistry.aroundModelRequest(
                    {
                        taskId: task.task_id,
                        chatContext: requestChatContext,
                        messageOptions: pluginMessageOptions,
                        assistantMessage: assistant_message,
                        model: requestModel,
                        metadata: {
                            requestType: 'streamComplete'
                        },
                        getUsage: () => assistant_message.usage
                    },
                    async (instrumentationHeaders) => {
                        // 宿主观测（如 Langfuse）的 headers 在请求钩子（LLM 层）之前合并，
                        // 作为 extraHeaders 的一部分随请求下发
                        requestContextWindow = await resolveContextWindow(requestModel);
                        const pluginRequestOptions: LLMRequestOptions = {
                            ...requestOptions,
                            contextBudget:
                                requestContextWindow > 0
                                    ? {
                                          window: requestContextWindow,
                                          inputEstimate: preparedContextTokens + estimateTextTokens(requestTailText),
                                          requireBelowTrigger: task.compactionAwaitingRequest
                                      }
                                    : undefined,
                            onBudgetValidated: () => task.confirmCompactionRequestBudget(),
                            extraHeaders: instrumentationHeaders
                                ? { ...requestOptions.extraHeaders, ...instrumentationHeaders }
                                : requestOptions.extraHeaders
                        };
                        for await (const chunk_resp of LLM.streamComplete(
                            requestChatContext,
                            requestModel,
                            pluginMessageOptions,
                            pluginRequestOptions
                        )) {
                            const responseError = getAssistantResponseError(chunk_resp);
                            if (responseError) {
                                throw responseError;
                            }

                            // 检查是否已停止或被新 turn 取代
                            if (task.task_status === 'stopped' || task.getTurnGeneration() !== myGeneration) {
                                logger.info(
                                    `task ${task.task_id} completion interrupted by ${task.task_status === 'stopped' ? 'stop request' : 'new turn'}`
                                );
                                break;
                            }

                            // 在 merge 之前，检查本 chunk 是否带来了新的工具调用 ID。
                            // 若是，说明上一个工具调用可能已收口，通过 afterToolcallParse 钩子校验。
                            // 但并行交错流式下「新 id 到达」不等于「上一个调用参数已输出完整」
                            // （网关会让 call_01 的 id 先于 call_00 的参数分片到达），因此这里
                            // 用 commit=false 做非破坏性解析：绝不把 jsonrepair 的补全结果写回
                            // args_string，否则后续分片拼接到假尾部后参数将永久损坏。
                            // 解析失败即为未收口——此时不该触发校验，否则 args_object 仍是
                            // undefined 会让合法调用被 afterToolcallParse 误 reject。
                            // 该调用未收口也不会漏审：流结束时会对所有未校验调用补校验。
                            const chunkHasNewToolCall = chunkIntroducesNewToolCall(
                                chunk_resp.content,
                                assistant_message
                            );
                            if (chunkHasNewToolCall && hadRequestToolCall) {
                                const existingCalls = collectToolCalls(assistant_message);
                                const lastExisting = existingCalls[existingCalls.length - 1];
                                if (
                                    lastExisting &&
                                    !validatedToolCalls.has(lastExisting) &&
                                    finalizeToolCallArgs(lastExisting, false)
                                ) {
                                    validatedToolCalls.add(lastExisting);
                                    const feedback = await task.hooks.checkAfterToolcallParse({
                                        task,
                                        toolCall: lastExisting
                                    });
                                    if (!isCurrentTurn()) return false;
                                    if (feedback.operation === 'reject') {
                                        removeToolCallsFrom(assistant_message, existingCalls.length - 1);
                                        if (chunk_resp.usage) {
                                            assistant_message.usage = chunk_resp.usage;
                                        }
                                        logger.warn(
                                            `task ${task.task_id}: afterToolcallParse rejected ` +
                                                `"${lastExisting.tool_name}" (id=${lastExisting.id}): ${feedback.message}`
                                        );
                                        toolcallRejection = feedback;
                                        await task.sendSubscriptionFeedback();
                                        break;
                                    }
                                }
                            }

                            const confirmedCalls = chunk_resp.confirmedToolCalls
                                ? collectToolCalls(chunk_resp.content)
                                : undefined;
                            // beforeToolcallChunkMerge 钩子：在 merge 前检查是否应拒绝新的工具调用
                            {
                                const requestToolCalls = getCurrentRequestToolCalls();
                                const feedback = await task.hooks.checkBeforeToolcallChunkMerge({
                                    task,
                                    assistantMessage: assistant_message,
                                    chunkHasNewToolCall,
                                    requestToolCalls,
                                    ...(confirmedCalls && { confirmedToolCalls: confirmedCalls })
                                });
                                if (!isCurrentTurn()) return false;
                                if (feedback.operation === 'reject') {
                                    logger.warn(
                                        `task ${task.task_id}: beforeToolcallChunkMerge rejected: ${feedback.message}`
                                    );
                                    if (chunk_resp.usage) {
                                        assistant_message.usage = chunk_resp.usage;
                                    }
                                    toolcallRejection = feedback;
                                    await task.sendSubscriptionFeedback();
                                    break;
                                }
                            }

                            const prevPartCount = assistant_message.content.length;
                            const prevPartTypes = assistant_message.content.map((part) => part.type);
                            assistant_message.mergeChunk(chunk_resp.content);
                            lastChunk = chunk_resp;
                            if (confirmedCalls?.length) {
                                for (const call of getCurrentRequestToolCalls()) {
                                    if (call.id && confirmedCalls.some((confirmed) => confirmed.id === call.id)) {
                                        confirmedStreamToolCalls.add(call);
                                    }
                                }
                            }
                            if (chunk_resp.usage) {
                                assistant_message.usage = chunk_resp.usage;
                                receivedUsage = true;
                            }
                            task.applyRuntimeMetadataToAssistant(assistant_message);

                            // 正文/思考重复检测：必须在推送给渲染端之前完成，
                            // 否则截断前的重复内容已经流到 UI 上了。
                            const chunkAction = await task.hooks.checkAfterAssistantChunkMerge({
                                task,
                                assistantMessage: assistant_message,
                                firstAffectedPart: Math.max(0, prevPartCount - 1),
                                chunk: chunk_resp
                            });
                            if (!isCurrentTurn()) return false;
                            if (chunkAction.operation === 'interrupt') {
                                toolcallRejection = degenerationFeedback(
                                    chunkAction.message,
                                    assistant_message,
                                    chunkAction.rollback,
                                    prevPartCount
                                );
                                // 跳出流式循环即触发底层请求中止，等价于用户停止本次请求；
                                // 已收口的工具调用不受影响。
                                break;
                            }

                            resolveStreamingToolCallsForTask(task, assistant_message);

                            hadRequestToolCall = hasRequestToolCall(assistant_message, toolCallsBeforeCompletion);

                            // When content length increases, a new part was created - the previous part is now complete
                            if (assistant_message.content.length > prevPartCount) {
                                const prevPartIndex = prevPartCount - 1;
                                const prevPart = assistant_message.content[prevPartIndex];

                                // Check if the previous part is a text part that hasn't been sent yet
                                if (prevPart?.type === 'text' && lastSentTextPartIndex < prevPartIndex) {
                                    task.onTextPartComplete?.(prevPart.text);
                                    lastSentTextPartIndex = prevPartIndex;
                                }
                            }

                            if (task.subscribers.length == 0) {
                                // no subscribers, skip
                                continue;
                            }

                            const rebasedPartIndex = findRebasedPartIndex(prevPartTypes, assistant_message.content);
                            if (rebasedPartIndex !== -1) {
                                await task.sendAssistantMessageReplace(assistant_message);
                            } else if (assistant_message.content.length > prevPartCount) {
                                // content 数组增长了（如 <think> 标签拆分产生新 part），
                                // 需要同时更新被修改的旧 part 和新增的 part
                                for (
                                    let i = Math.max(0, prevPartCount - 1);
                                    i < assistant_message.content.length;
                                    i++
                                ) {
                                    await task.sendSubscriptionFeedback(i);
                                }
                            } else {
                                await task.sendSubscriptionFeedback();
                            }
                        }
                    }
                );

                if (!isCurrentTurn()) return false;

                if (lastRetryState) {
                    await clearLLMRetryFeedbackForTask(
                        task,
                        lastRetryState.attempt,
                        lastRetryState.delayMs,
                        lastRetryState.nextRetryAt,
                        lastRetryState.errorMessage
                    );
                }
                if (!isCurrentTurn()) return false;
                completionSucceeded = currentTaskStatus(task) !== 'stopped';
                break;
            } catch (err: unknown) {
                if (isContextLimitError(err)) {
                    if (!isCurrentTurn() || currentTaskStatus(task) === 'stopped') return false;
                    assistant_message.rollbackToRoundStart();
                    assistant_message.usage = requestStartUsage;
                    try {
                        if (
                            requestModelInstance &&
                            (requestContextWindow === 0 ||
                                ModelContextBudgets.getLearnedWindow(requestModelInstance) !== undefined)
                        ) {
                            const learnedWindow = ModelContextBudgets.learnFromOverflow(requestModelInstance, err);
                            if (learnedWindow !== undefined && learnedWindow !== requestContextWindow) {
                                logCompactInfo(task.task_id, {
                                    source: 'tasks',
                                    event: 'context_budget_learned',
                                    message: `[Compact] learned runtime context budget: window=${learnedWindow}`,
                                    data: { contextWindow: learnedWindow, previousContextWindow: requestContextWindow }
                                });
                            }
                            if (requestContextWindow === 0 && learnedWindow === undefined)
                                throw new ContextPreparationBlockedError('unknown_context_window');
                            // A first request may exceed the window solely because of its output reservation.
                            if (
                                requestContextWindow === 0 &&
                                learnedWindow &&
                                preparedContextTokens + estimateTextTokens(requestTailText) < learnedWindow * 0.8
                            ) {
                                lastSentTextPartIndex = -1;
                                hadRequestToolCall = false;
                                continue;
                            }
                        }
                        if (usageRecovery.attempts >= MAX_COMPACT_RECOVERY_ATTEMPTS)
                            throw new ContextPreparationBlockedError('recovery_exhausted');
                        await task.compactTaskContext({
                            trigger: 'auto',
                            model: requestModel,
                            modelRequestOptions,
                            usageRecovery,
                            toolResultOverrides: streamOptions?.toolResultOverrides
                        });
                        if (!isCurrentTurn()) return false;
                        requestActiveContext = buildActiveContextView(task.chat_context);
                        streamOptions = { ...streamOptions, activeContext: requestActiveContext };
                        preparedContextTokens = estimateRequestPayloadTokens({
                            messages: OpenAIAdapter.buildMessages(task.chat_context, true, streamOptions),
                            ...OpenAIAdapter.buildToolOptions(task.chat_context)
                        });
                        requestTailText = await task.hooks.buildTailcards({
                            task,
                            activeContext: requestActiveContext,
                            chatContext: task.chat_context,
                            model: requestModel,
                            requestType: 'streamComplete'
                        });
                        lastSentTextPartIndex = -1;
                        hadRequestToolCall = false;
                        await task.sendAssistantMessageReplace(assistant_message);
                        continue;
                    } catch (recoveryError) {
                        if (isCurrentTurn()) await task.pauseForContextCompaction(recoveryError);
                        return false;
                    }
                }
                if (err instanceof ContextPreparationBlockedError) {
                    if (isCurrentTurn()) await task.pauseForContextCompaction(err);
                    return false;
                }
                if (currentTaskStatus(task) === 'stopped' || task.getTurnGeneration() !== myGeneration) {
                    break;
                }

                const errorDisposition = classifyModelRequestError(err);
                const autoRetry = Setting.getInstance().getData().task_config?.auto_retry !== false;
                if (!autoRetry || errorDisposition === 'non_retryable') {
                    if (lastRetryState) {
                        await clearLLMRetryFeedbackForTask(
                            task,
                            lastRetryState.attempt,
                            lastRetryState.delayMs,
                            lastRetryState.nextRetryAt,
                            lastRetryState.errorMessage
                        );
                    }
                    if (!isCurrentTurn()) return false;
                    const errorTitle = isModelServiceResponseError(err)
                        ? t('error.completion.model_service')
                        : isNetworkConnectionError(err)
                          ? t('error.completion.network_connection')
                          : t('error.completion.response_generation_failed');
                    assistant_message.appendError(errorTitle, errorToMessage(err));
                    await task.sendSubscriptionFeedback();
                    break;
                }

                retryAttempt++;
                const delayMs = Math.max(getLLMRetryDelayMs(retryAttempt), getModelRequestRetryAfterMs(err) ?? 0);
                const nextRetryAt = Date.now() + delayMs;
                const errorMessage = errorToMessage(err);
                lastRetryState = {
                    attempt: retryAttempt,
                    delayMs,
                    nextRetryAt,
                    errorMessage
                };

                task.ensureBenchmarkUsageLedger().recordRetry(benchmarkRequest, err);

                if (assistant_message.content.length > 0) {
                    // 回滚到本轮 completion 开始时的状态：清除本次请求新增的所有 parts，
                    // 保留之前 round 已完成的文本与已执行的 tool_call（含结果），
                    // 避免模型重试时丢失已发生副作用的工具调用记录。
                    assistant_message.rollbackToRoundStart();
                    assistant_message.usage = requestStartUsage;
                    // 重新计算 lastSentTextPartIndex：找到最后一个 text part 的索引
                    lastSentTextPartIndex = -1;
                    for (let i = assistant_message.content.length - 1; i >= 0; i--) {
                        if (assistant_message.content[i].type === 'text') {
                            lastSentTextPartIndex = i;
                            break;
                        }
                    }
                    hadRequestToolCall = hasRequestToolCall(assistant_message, toolCallsBeforeCompletion);
                    await task.sendAssistantMessageReplace(assistant_message);
                    if (!isCurrentTurn()) return false;
                }

                logger.warn(
                    `LLM request failed for task ${task.task_id}; retry ${retryAttempt} in ${delayMs / 1000}s: ` +
                        errorMessage
                );

                const shouldRetry = await waitForLLMRetryDelayForTask(task, retryAttempt, delayMs, err, myGeneration);
                if (!shouldRetry) {
                    break;
                }

                await sendRetryFeedbackForTask(task, {
                    attempt: retryAttempt,
                    delay_ms: delayMs,
                    next_retry_at: Date.now(),
                    error_message: errorMessage,
                    status: 'retrying'
                });
                if (!isCurrentTurn()) return false;
            }
        }

        if (!isCurrentTurn()) return false;

        // 收尾检查：检测器按 checkInterval 整段推进，末尾不足一个区间的文本从未被判定。
        // 「多份完全相同的复读恰好停在流末尾」在这里才第一次有机会被发现。
        if (!toolcallRejection) {
            const finalAction = await task.hooks.checkAfterAssistantChunkMerge({
                task,
                assistantMessage: assistant_message,
                firstAffectedPart: 0,
                chunk: lastChunk ?? new AssistantResponse(new AssistantMessage()),
                final: true
            });
            if (!isCurrentTurn()) return false;
            if (finalAction.operation === 'interrupt') {
                toolcallRejection = degenerationFeedback(
                    finalAction.message,
                    assistant_message,
                    finalAction.rollback,
                    assistant_message.content.length
                );
            }
        }

        // 流正常结束或被复读检测中断时，仍需校验保留下来的工具调用。
        // 正常结束可以修复已收口的参数，复读中断时不能猜测尚未接收的参数。
        //
        // 不能只校验「最后一个」：流式途中的校验由「新调用 id 到达」触发，而并行交错流式下
        // 前一个调用真正收口的 chunk 并不携带新 id（call_01 的 id 早已到过），它就会被跳过。
        // 并发 N 个调用时会漏掉 N-1 个，因此这里必须补齐。
        // 流式回调会修改该变量，TypeScript 无法追踪回调中的赋值。
        const streamInterruption = toolcallRejection as TurnInterruptFeedback | false;
        const repetitionFeedback =
            streamInterruption && streamInterruption.operation === 'degeneration' ? streamInterruption : undefined;
        if (!streamInterruption || repetitionFeedback) {
            const finalToolCalls = collectToolCalls(assistant_message);
            let removed = 0;
            let repetitionMessage = repetitionFeedback?.message;
            for (let i = 0; i < finalToolCalls.length; i++) {
                const tc = finalToolCalls[i];
                // 只处理本次请求新增的调用：同一 assistant message 可能累积了前几轮已执行完的
                // 调用（带副作用），重新规范化/校验它们既无意义，reject 时还会误删已发生的记录。
                if (toolCallsBeforeCompletion.has(tc)) continue;
                // 参数规范化与钩子校验必须解耦：前者是纯数据修复，对所有调用都要做。
                // 已校验过的调用也可能需要修复——流式途中「恰好解析成功」不代表参数已收口，
                // 若它随后继续追加分片（如 `{"a":1}` + `{"b":2}`），就会变成非法 JSON，
                // 只有流结束时的 commit 级规范化（tryExtractFirstJson 提取有效前缀）能救回。
                // 若因「已校验」而跳过这里，这种调用会永久非法且 args_object 与 args_string 不一致。
                const argsComplete = finalizeToolCallArgs(tc, !repetitionFeedback);
                // 仅收到调用头时参数也为空，不能将它当成已收口的无参调用：
                // 复读中断发生在参数到达之前，把空参数当成「无参调用」会执行一个缺参调用。
                // 拒绝的代价只是模型重试一次，因此这里保持安全侧行为。
                const argsInterrupted =
                    repetitionFeedback &&
                    (!argsComplete || (!tc.args_string?.trim() && !confirmedStreamToolCalls.has(tc)));
                if (!argsInterrupted && validatedToolCalls.has(tc)) continue;
                // 此反馈只发送给模型，不参与本地化。
                const feedback = argsInterrupted
                    ? {
                          operation: 'reject' as const,
                          message: 'Tool call arguments were interrupted before completion.'
                      }
                    : await task.hooks.checkAfterToolcallParse({ task, toolCall: tc });
                if (!isCurrentTurn()) return false;
                if (feedback.operation === 'reject') {
                    logger.warn(
                        `task ${task.task_id}: afterToolcallParse rejected tool call ` +
                            `"${tc.tool_name}" (id=${tc.id}) after stream: ${feedback.message}`
                    );
                    if (repetitionFeedback) {
                        // 文本复读已经中断流，独立的并行调用仍须逐个收口和校验。
                        removed += removeToolCallsFrom(assistant_message, i - removed, 1).length;
                        repetitionMessage = `${repetitionMessage}\n${feedback.message}`;
                        continue;
                    }
                    // 正常收口时保留工具钩子拒绝即截断流尾的语义。
                    removeToolCallsFrom(assistant_message, i);
                    toolcallRejection = feedback;
                    await task.sendSubscriptionFeedback();
                    if (!isCurrentTurn()) return false;
                    break;
                }
            }
            if (repetitionFeedback && removed && repetitionMessage !== undefined) {
                toolcallRejection = { ...repetitionFeedback, message: repetitionMessage };
            }
        }

        // After streaming ends, finalize all reasoning timing
        assistant_message.finalizeReasoningTiming();
        if (completionSucceeded && receivedUsage && !toolcallRejection && task.task_status !== 'stopped') {
            assistant_message.recordCompletionUsage(requestModel, successfulRequestBoundaryId);
            if (requestModelInstance) ModelContextBudgets.recordSuccess(requestModelInstance, assistant_message.usage);
        }

        // After streaming ends, send any remaining text part if it hasn't been sent
        const lastPart = assistant_message.content[assistant_message.content.length - 1];
        if (lastPart?.type === 'text' && lastSentTextPartIndex < assistant_message.content.length - 1) {
            task.onTextPartComplete?.(lastPart.text);
        }
    } catch (err) {
        logger.error(`task ${task.task_id}: processTaskTurn crashed: ${(err as Error)?.message || String(err)}`);
        // 确保任务状态被标记为已停止
        if (task.task_status !== 'stopped') {
            task.task_status = 'stopped';
            task.finished_at = new Date();
        }
    } finally {
        task.ensureBenchmarkUsageLedger().finishRequest(benchmarkRequest, {
            usage: assistant_message.usage
        });
        if (isCurrentTurn()) {
            task.profiler?.endLLM({
                prompt_tokens: assistant_message.usage?.prompt_tokens,
                completion_tokens: assistant_message.usage?.completion_tokens,
                total_tokens: assistant_message.usage?.total_tokens,
                input_tokens: assistant_message.usage?.input_tokens,
                output_tokens: assistant_message.usage?.output_tokens,
                cache_creation_input_tokens: assistant_message.usage?.cache_creation_input_tokens,
                cache_read_input_tokens: assistant_message.usage?.cache_read_input_tokens
            });
            recordEvidenceCardLLMUsage(task, assistant_message.usage, 'streamComplete');
        }
        // 确保无论流式成功还是异常，持久化前所有 reasoning part 的耗时都已固化
        assistant_message.finalizeReasoningTiming();
        // 非标准路径（渠道、邮箱等）创建的 assistant 消息可能没有 execution 元数据，
        // 此处为其补记 turn 级时间戳，保证前端 meta row 与耗时展示不因元数据缺失而退化。
        // 已有 execution 的消息不动：finishAt 统一由 turn 收尾的 finalizeTurnFinishAt 固化。
        if (!assistant_message.metadata?.execution) {
            const finalizedAt = Date.now();
            assistant_message.metadata = {
                ...assistant_message.metadata,
                execution: { finishAt: finalizedAt }
            };
        }
    }

    // Successful usage is checked before the next request, after any new input or tool results.
    task.persistLater();
    return toolcallRejection;
}

/**
 * 解析一次 turn 使用的有效推理档位（在 turn 起点固定，同一 turn 内所有轮次保持一致）。
 *
 * 优先级：
 * 1. 调用方（modelRequestOptions）显式指定的档位 → 最高；
 * 2. 任务级覆盖值 taskReasoningEffort（''/undefined 均视为「使用模型默认档位」）；
 * 3. 兜底模型配置的默认档位 modelDefaultEffort（应为实时读取的最新值）。
 *
 * @param explicitEffort 调用方显式指定（modelRequestOptions.reasoningEffort）
 * @param taskReasoningEffort 任务级覆盖值（task.reasoningEffort）
 * @param modelDefaultEffort 模型配置默认档位（modelInstance.reasoning_effort，实时）
 */
export function resolveTurnReasoningEffort(
    explicitEffort: ReasoningEffort | undefined,
    taskReasoningEffort: ReasoningEffort | undefined,
    modelDefaultEffort: ReasoningEffort | undefined
): ReasoningEffort | undefined {
    if (explicitEffort !== undefined) {
        return explicitEffort;
    }
    if (taskReasoningEffort) {
        return taskReasoningEffort;
    }
    return modelDefaultEffort;
}
