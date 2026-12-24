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

import crypto from 'node:crypto';
import type { ServerChannel } from '../../../utils/channel.js';
import { WebServerChannel } from '../../../utils/web-channel.js';
import type {
    AskUserProvider,
    AskUserRequest,
    AskUserResponse,
    ExitPlanModeAction,
    ExitPlanModeProvider,
    ExitPlanModeResponse,
    PermissionDenyReason
} from '../../aikernel/interaction/contracts.js';
import type {
    PermissionEnforcer,
    PermissionPromptContext,
    PermissionPromptProvider,
    PermissionRecheckOptions,
    PermissionRequest,
    PermissionTaskInfo,
    PermissionUserResponse
} from '../../aikernel/security/permission.js';
import { resolvePermissionRecheckResponse } from '../../aikernel/security/permission.js';
import { GlobalState } from '../../aikernel/states/global.js';
import { switchTaskMode } from '../../aikernel/task/mode.js';
import { logger } from '../../utils/logger.js';

export interface WebInteractionRuntimeOptions {
    timeoutMs?: number;
    switchTaskMode?: (taskId: string, modeId: string) => Promise<boolean>;
}

export interface WebInteractionRuntime {
    readonly permissionPromptProvider: PermissionPromptProvider;
    readonly askUserProvider: AskUserProvider;
    readonly exitPlanModeProvider: ExitPlanModeProvider;
    forTask(taskId: string): {
        askUserProvider: AskUserProvider;
        exitPlanModeProvider: ExitPlanModeProvider;
    };
    dispose(): void;
}

const DEFAULT_INTERACTION_TIMEOUT_MS = 120_000;
const VALID_REMEMBER_SCOPES = new Set(['none', 'prefix', 'type']);
const VALID_DENY_REASONS = new Set<PermissionDenyReason>([
    'user_denied',
    'timeout',
    'no_prompt_provider',
    'prompt_failed',
    'task_stopped',
    'policy_denied'
]);
const VALID_EXIT_PLAN_ACTIONS = new Set<ExitPlanModeAction>(['execute-standard', 'execute-solo', 'continue-editing']);

interface PendingPromptEntry<TResponse> {
    requestId: string;
    taskId: string;
    resolve: (value: TResponse) => void;
    timer: ReturnType<typeof setTimeout>;
    fallback: TResponse;
    dismissChannel: string;
    /** 权限请求的可匹配任务范围（taskId / sourceTaskId / parentTaskId） */
    permissionMatchIds?: Set<string>;
    permissionRequests?: PermissionRequest[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizePermissionResponse(value: unknown): PermissionUserResponse | null {
    if (!isPlainRecord(value)) return null;
    if (value.decision !== 'allow' && value.decision !== 'deny') return null;

    const scope = value.rememberScope ?? 'none';
    if (typeof scope !== 'string' || !VALID_REMEMBER_SCOPES.has(scope)) return null;

    const normalized: PermissionUserResponse = {
        decision: value.decision,
        rememberScope: scope as PermissionUserResponse['rememberScope']
    };
    if (value.selectedPrefixPattern !== undefined) {
        if (typeof value.selectedPrefixPattern !== 'string') return null;
        normalized.selectedPrefixPattern = value.selectedPrefixPattern;
    }
    if (value.denyReason !== undefined) {
        if (typeof value.denyReason !== 'string' || !VALID_DENY_REASONS.has(value.denyReason as PermissionDenyReason)) {
            return null;
        }
        normalized.denyReason = value.denyReason as PermissionDenyReason;
    }
    return normalized;
}

function normalizeAskUserResponse(value: unknown): AskUserResponse | null {
    if (!isPlainRecord(value)) return null;
    if (value.cancelled === true) {
        return { answers: {}, cancelled: true };
    }
    if (value.cancelled !== undefined && typeof value.cancelled !== 'boolean') {
        return null;
    }
    if (!isPlainRecord(value.answers)) {
        return null;
    }
    const answers: Record<number, string[]> = {};
    for (const [key, item] of Object.entries(value.answers)) {
        if (!Array.isArray(item) || !item.every((entry) => typeof entry === 'string')) {
            return null;
        }
        const index = Number(key);
        if (!Number.isInteger(index) || index < 0) {
            return null;
        }
        answers[index] = [...item];
    }
    return {
        answers,
        ...(value.cancelled !== undefined ? { cancelled: value.cancelled } : {})
    };
}

function normalizeExitPlanModeResponse(value: unknown): ExitPlanModeResponse | null {
    if (!isPlainRecord(value)) return null;
    if (typeof value.action !== 'string' || !VALID_EXIT_PLAN_ACTIONS.has(value.action as ExitPlanModeAction)) {
        return null;
    }
    return { action: value.action as ExitPlanModeAction };
}

function hasActiveClientListener(channel: ServerChannel, eventChannel: string): boolean {
    if (channel instanceof WebServerChannel) {
        return channel.hasSubscribers(eventChannel);
    }
    return true;
}

export function createWebInteractionRuntime(
    channel: ServerChannel,
    options: WebInteractionRuntimeOptions = {}
): WebInteractionRuntime {
    const timeoutMs = options.timeoutMs ?? DEFAULT_INTERACTION_TIMEOUT_MS;
    let disposed = false;

    const pendingPermissions = new Map<string, PendingPromptEntry<PermissionUserResponse>>();
    const pendingAskUsers = new Map<string, PendingPromptEntry<AskUserResponse>>();
    const pendingExitPlans = new Map<
        string,
        PendingPromptEntry<ExitPlanModeResponse> & { planContent: string; planFilePath: string }
    >();

    const takeEntry = <TEntry extends { timer: ReturnType<typeof setTimeout>; dismissChannel: string }>(
        store: Map<string, TEntry>,
        requestId: string
    ): TEntry | undefined => {
        const entry = store.get(requestId);
        if (!entry) return undefined;
        store.delete(requestId);
        clearTimeout(entry.timer);
        if (!disposed) {
            try {
                channel.broadcast(entry.dismissChannel, requestId);
            } catch {
                // ignore broadcast after channel disposal
            }
        }
        return entry;
    };

    const settleEntry = <TResponse>(
        store: Map<string, PendingPromptEntry<TResponse>>,
        requestId: string,
        value: TResponse
    ): void => {
        const entry = takeEntry(store, requestId);
        entry?.resolve(value);
    };

    const onPermissionResponse = (_event: unknown, requestId: unknown, response: unknown) => {
        if (typeof requestId !== 'string') return;
        const normalized = normalizePermissionResponse(response);
        if (!normalized) return;
        settleEntry(pendingPermissions, requestId, normalized);
    };

    const onAskUserResponse = (_event: unknown, requestId: unknown, response: unknown) => {
        if (typeof requestId !== 'string') return;
        const normalized = normalizeAskUserResponse(response);
        if (!normalized) return;
        settleEntry(pendingAskUsers, requestId, normalized);
    };

    const permissionPromptProvider: PermissionPromptProvider = {
        prompt(
            requests: PermissionRequest[],
            toolName: string,
            prefixOptions: { label: string; pattern: string }[],
            taskInfo?: PermissionTaskInfo,
            context?: PermissionPromptContext
        ): Promise<PermissionUserResponse> {
            const fallback: PermissionUserResponse = {
                decision: 'deny',
                rememberScope: 'none',
                denyReason: 'no_prompt_provider'
            };
            if (disposed || !hasActiveClientListener(channel, 'permission:request')) {
                return Promise.resolve(fallback);
            }

            const requestId = crypto.randomUUID();
            const taskId = taskInfo?.taskId ?? '';
            const permissionMatchIds = new Set(
                [taskInfo?.taskId, taskInfo?.sourceTaskId, taskInfo?.parentTaskId].filter(
                    (id): id is string => typeof id === 'string' && id.length > 0
                )
            );
            return new Promise<PermissionUserResponse>((resolve) => {
                const timer = setTimeout(() => {
                    settleEntry(pendingPermissions, requestId, {
                        decision: 'deny',
                        rememberScope: 'none',
                        denyReason: 'timeout'
                    });
                }, timeoutMs);

                pendingPermissions.set(requestId, {
                    requestId,
                    taskId,
                    resolve,
                    timer,
                    fallback: { decision: 'deny', rememberScope: 'none', denyReason: 'task_stopped' },
                    dismissChannel: 'permission:dismiss',
                    permissionMatchIds,
                    permissionRequests: requests
                });

                channel.broadcast('permission:request', requestId, {
                    requests: requests.map((req) => ({
                        resourceType: req.resourceType,
                        action: req.action,
                        resourcePath: req.resourcePath
                    })),
                    toolName,
                    toolDisplayNameKey: context?.toolDisplayNameKey,
                    toolDisplayName: context?.toolDisplayName,
                    prefixOptions,
                    timeoutSec: Math.max(1, Math.ceil(timeoutMs / 1000)),
                    taskId,
                    taskName: taskInfo?.taskName ?? null,
                    sourceTaskId: taskInfo?.sourceTaskId,
                    sourceTaskName: taskInfo?.sourceTaskName ?? null,
                    parentTaskId: taskInfo?.parentTaskId ?? null,
                    input: context?.input ?? null
                });
            });
        },

        cancelTaskPrompts(taskIds: string[]): void {
            const targetIds = new Set(taskIds);
            for (const [requestId, entry] of [...pendingPermissions.entries()]) {
                const matched =
                    targetIds.has(entry.taskId) ||
                    (entry.permissionMatchIds ? [...entry.permissionMatchIds].some((id) => targetIds.has(id)) : false);
                if (matched) {
                    settleEntry(pendingPermissions, requestId, entry.fallback);
                }
            }
        },

        async notifyPermissionRulesChanged(
            enforcer: PermissionEnforcer,
            taskIds?: string[],
            options?: PermissionRecheckOptions
        ): Promise<void> {
            if (disposed) return;
            const ids = taskIds ? new Set(taskIds) : null;
            for (const [requestId, entry] of [...pendingPermissions.entries()]) {
                if (ids) {
                    const matched = entry.permissionMatchIds
                        ? [...entry.permissionMatchIds].some((id) => ids.has(id))
                        : false;
                    if (!matched) continue;
                }
                const requests = entry.permissionRequests;
                if (!requests) continue;
                try {
                    // 等待期间请求可能已被用户应答/取消：以当前待处理表为准，避免二次结算
                    const remaining = await enforcer.checkAllDetailed(requests);
                    if (!pendingPermissions.has(requestId)) continue;
                    const resolution = resolvePermissionRecheckResponse(remaining, options);
                    if (resolution) {
                        settleEntry(pendingPermissions, requestId, resolution);
                    }
                } catch (err) {
                    logger.warn(`Web permission prompt re-check failed: ${err}`);
                }
            }
        }
    };

    const resolveSwitchTaskMode =
        options.switchTaskMode ??
        (async (taskId: string, modeId: string): Promise<boolean> => {
            const task = await GlobalState.getCurrentInstance()?.taskManagerState.getTaskAsync(taskId);
            if (!task) return false;
            return switchTaskMode(task, modeId, () => permissionPromptProvider);
        });

    const onExitPlanModeResponse = (_event: unknown, requestId: unknown, response: unknown) => {
        if (typeof requestId !== 'string') return;
        const normalized = normalizeExitPlanModeResponse(response);
        if (!normalized) return;

        const entry = takeEntry(pendingExitPlans, requestId);
        if (!entry) return;

        if (normalized.action === 'continue-editing') {
            entry.resolve(normalized);
            return;
        }

        const targetMode = normalized.action === 'execute-standard' ? 'standard' : 'solo';
        if (!entry.taskId) {
            entry.resolve(normalized);
            return;
        }

        void (async () => {
            try {
                const switched = await resolveSwitchTaskMode(entry.taskId, targetMode);
                entry.resolve(switched ? normalized : { action: 'continue-editing' });
            } catch (error) {
                logger.warn(`Web exitPlanMode mode switch failed: ${error}`);
                entry.resolve({ action: 'continue-editing' });
            }
        })();
    };

    const onAskUserActivity = (_event: unknown, requestId: unknown) => {
        if (typeof requestId !== 'string' || disposed) return;
        const entry = pendingAskUsers.get(requestId);
        if (!entry) return;
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
            settleEntry(pendingAskUsers, requestId, entry.fallback);
        }, timeoutMs);
        try {
            channel.broadcast('askUser:deadline', requestId, Date.now() + timeoutMs);
        } catch {
            // ignore broadcast errors
        }
    };

    channel.on('permission:response', onPermissionResponse);
    channel.on('askUser:response', onAskUserResponse);
    channel.on('askUser:activity', onAskUserActivity);
    channel.on('exitPlanMode:response', onExitPlanModeResponse);

    const unsubscribeDisconnect =
        channel instanceof WebServerChannel
            ? channel.onClientDisconnect(() => {
                  if (!channel.hasSubscribers('permission:request')) {
                      for (const requestId of [...pendingPermissions.keys()]) {
                          settleEntry(pendingPermissions, requestId, {
                              decision: 'deny',
                              rememberScope: 'none',
                              denyReason: 'no_prompt_provider'
                          });
                      }
                  }
                  if (!channel.hasSubscribers('askUser:request')) {
                      for (const requestId of [...pendingAskUsers.keys()]) {
                          settleEntry(pendingAskUsers, requestId, { answers: {}, cancelled: true });
                      }
                  }
                  if (!channel.hasSubscribers('exitPlanMode:request')) {
                      for (const requestId of [...pendingExitPlans.keys()]) {
                          settleEntry(pendingExitPlans, requestId, { action: 'continue-editing' });
                      }
                  }
              })
            : () => {};

    channel.handle('exitPlanMode:getPending', (_event, taskId?: unknown) => {
        const targetTaskId = typeof taskId === 'string' && taskId ? taskId : undefined;
        let matched:
            (PendingPromptEntry<ExitPlanModeResponse> & { planContent: string; planFilePath: string }) | undefined;
        for (const candidate of pendingExitPlans.values()) {
            if (!targetTaskId || candidate.taskId === targetTaskId) {
                matched = candidate;
            }
        }
        if (!matched) {
            return { status: 'ok', data: null };
        }
        return {
            status: 'ok',
            data: {
                requestId: matched.requestId,
                planContent: matched.planContent,
                planFilePath: matched.planFilePath
            }
        };
    });

    const createAskUserProvider = (scopedTaskId?: string): AskUserProvider => ({
        prompt(request: AskUserRequest): Promise<AskUserResponse> {
            const fallback: AskUserResponse = { answers: {}, cancelled: true };
            if (disposed || !hasActiveClientListener(channel, 'askUser:request')) {
                return Promise.resolve(fallback);
            }

            const effectiveTaskId = request.taskId || scopedTaskId || '';
            const requestId = request.requestId || crypto.randomUUID();
            return new Promise<AskUserResponse>((resolve) => {
                const timer = setTimeout(() => {
                    settleEntry(pendingAskUsers, requestId, fallback);
                }, timeoutMs);

                pendingAskUsers.set(requestId, {
                    requestId,
                    taskId: effectiveTaskId,
                    resolve,
                    timer,
                    fallback,
                    dismissChannel: 'askUser:dismiss'
                });

                channel.broadcast('askUser:request', requestId, {
                    questions: request.questions,
                    taskId: effectiveTaskId,
                    taskName: request.taskName
                });
                channel.broadcast('askUser:deadline', requestId, Date.now() + timeoutMs);
            });
        },

        isPrompting(): boolean {
            if (!scopedTaskId) return pendingAskUsers.size > 0;
            for (const entry of pendingAskUsers.values()) {
                if (entry.taskId === scopedTaskId) return true;
            }
            return false;
        },

        cancelCurrent(): void {
            for (const [requestId, entry] of [...pendingAskUsers.entries()]) {
                if (!scopedTaskId || entry.taskId === scopedTaskId) {
                    settleEntry(pendingAskUsers, requestId, entry.fallback);
                }
            }
        }
    });

    const createExitPlanModeProvider = (scopedTaskId?: string): ExitPlanModeProvider => ({
        promptAndSwitch(planContent: string, planFilePath: string, taskId?: string): Promise<ExitPlanModeResponse> {
            const fallback: ExitPlanModeResponse = { action: 'continue-editing' };
            if (disposed || !hasActiveClientListener(channel, 'exitPlanMode:request')) {
                return Promise.resolve(fallback);
            }

            const requestId = crypto.randomUUID();
            const rawTaskId = typeof taskId === 'string' && taskId.trim() ? taskId : scopedTaskId;
            const validTaskId =
                typeof rawTaskId === 'string' && rawTaskId.trim() && rawTaskId !== 'unknown' ? rawTaskId : '';
            return new Promise<ExitPlanModeResponse>((resolve) => {
                const timer = setTimeout(() => {
                    settleEntry(pendingExitPlans, requestId, fallback);
                }, timeoutMs);

                pendingExitPlans.set(requestId, {
                    requestId,
                    taskId: validTaskId,
                    planContent,
                    planFilePath,
                    resolve,
                    timer,
                    fallback,
                    dismissChannel: 'exitPlanMode:dismiss'
                });

                channel.broadcast('exitPlanMode:request', requestId, {
                    planContent,
                    planFilePath,
                    ...(validTaskId ? { taskId: validTaskId } : {})
                });
            });
        },

        isPrompting(): boolean {
            if (!scopedTaskId) return pendingExitPlans.size > 0;
            for (const entry of pendingExitPlans.values()) {
                if (entry.taskId === scopedTaskId) return true;
            }
            return false;
        },

        cancelCurrent(): void {
            for (const [requestId, entry] of [...pendingExitPlans.entries()]) {
                if (!scopedTaskId || entry.taskId === scopedTaskId) {
                    settleEntry(pendingExitPlans, requestId, entry.fallback);
                }
            }
        }
    });

    const askUserProvider = createAskUserProvider();
    const exitPlanModeProvider = createExitPlanModeProvider();

    const dispose = (): void => {
        if (disposed) return;
        disposed = true;
        unsubscribeDisconnect();
        for (const [requestId, entry] of [...pendingPermissions.entries()]) {
            settleEntry(pendingPermissions, requestId, entry.fallback);
        }
        for (const [requestId, entry] of [...pendingAskUsers.entries()]) {
            settleEntry(pendingAskUsers, requestId, entry.fallback);
        }
        for (const [requestId, entry] of [...pendingExitPlans.entries()]) {
            settleEntry(pendingExitPlans, requestId, entry.fallback);
        }
        channel.removeListener('permission:response', onPermissionResponse);
        channel.removeListener('askUser:response', onAskUserResponse);
        channel.removeListener('askUser:activity', onAskUserActivity);
        channel.removeListener('exitPlanMode:response', onExitPlanModeResponse);
        channel.removeHandler('exitPlanMode:getPending');
    };

    return {
        permissionPromptProvider,
        askUserProvider,
        exitPlanModeProvider,
        forTask: (taskId: string) => ({
            askUserProvider: createAskUserProvider(taskId),
            exitPlanModeProvider: createExitPlanModeProvider(taskId)
        }),
        dispose
    };
}
