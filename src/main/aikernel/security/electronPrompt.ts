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

/**
 * Electron 环境下的权限确认 PromptProvider。
 *
 * 通过 IPC 将权限请求发送到 renderer 的 permission-prompt 组件展示，
 * 等待用户在内嵌浮窗中做出选择后回传结果。
 * 同时向操作系统发送通知，提示用户需要进行权限授权。
 */

import type {
    PermissionRequest,
    PermissionUserResponse,
    PermissionPromptProvider,
    PermissionPromptContext,
    PermissionRecheckOptions,
    PermissionTaskInfo,
    PermissionEnforcer
} from './permission.js';
import { resolvePermissionRecheckResponse } from './permission.js';
import type {
    InteractionDeliveryChannel,
    InteractionDeliveryHandle,
    InteractionRemoteSettlement
} from '../interaction/delivery.js';
import type { InteractionTerminalStatus } from '../interaction/contracts.js';
import { createPermissionDeliveryOptions } from './permission-delivery-options.js';
import { RemoteFinishBarrier } from '../interaction/remote-finish-barrier.js';
import {
    clearInterval as nodeClearInterval,
    clearTimeout as nodeClearTimeout,
    setInterval as nodeSetInterval,
    setTimeout as nodeSetTimeout
} from 'node:timers';
import { logger } from '../../utils/logger.js';
import { getInteractionTimeoutMs } from '../../utils/setting.js';
import { safeSendToWebContents } from '../../utils/electron-ipc.js';
import { showTaskNotification, clearPendingOpenTasks } from '../../utils/system-notification.js';
import { electron } from '../../../utils/electron.js';
import { t } from '../../../locale/index.js';

function getActionLabel(action: string): string {
    const key = `permission.action.${action}`;
    const result = t(key);
    return result === key ? action : result;
}

function getResourceTypeLabel(resourceType: string): string {
    const key = `permission.resource.${resourceType}`;
    const result = t(key);
    return result === key ? resourceType : result;
}

interface QueuedElectronPermissionPrompt {
    requestId: string;
    requests: PermissionRequest[];
    toolName: string;
    prefixOptions: { label: string; pattern: string }[];
    taskInfo?: PermissionTaskInfo;
    /** 弹窗附加上下文（工具调用参数，如沙箱命令的 command），随 payload 下发展示 */
    context?: PermissionPromptContext;
    delivery?: InteractionDeliveryHandle;
    /** Endpoint generation this request was published to, so a re-offer never repeats. */
    deliveredGeneration?: number;
    deadlineMs: number;
    resolve: (response: PermissionUserResponse) => void;
    settled: boolean;
    notified?: boolean;
    responseHandler?: (_event: any, requestId: string, response: any) => void;
    timeoutTimer?: ReturnType<typeof setTimeout>;
    resendTimer?: ReturnType<typeof setInterval>;
}

interface GrantedElectronPermission {
    resourceType: string;
    action: string;
    scope: 'prefix' | 'type';
    prefixPath?: string;
}

function allowProcessExit(timer: unknown): void {
    (timer as { unref?: () => void } | null)?.unref?.();
}

function safeSetTimeout(handler: () => void, timeoutMs: number): ReturnType<typeof setTimeout> {
    const setTimer =
        typeof globalThis.setTimeout === 'function' ? globalThis.setTimeout.bind(globalThis) : nodeSetTimeout;
    const timer = setTimer(handler, timeoutMs) as ReturnType<typeof setTimeout>;
    allowProcessExit(timer);
    return timer;
}

function safeSetInterval(handler: () => void, timeoutMs: number): ReturnType<typeof setInterval> {
    const setTimer =
        typeof globalThis.setInterval === 'function' ? globalThis.setInterval.bind(globalThis) : nodeSetInterval;
    const timer = setTimer(handler, timeoutMs) as ReturnType<typeof setInterval>;
    allowProcessExit(timer);
    return timer;
}

function safeClearTimeout(timer: ReturnType<typeof setTimeout>): void {
    const clearTimer =
        typeof globalThis.clearTimeout === 'function' ? globalThis.clearTimeout.bind(globalThis) : nodeClearTimeout;
    clearTimer(timer);
}

function safeClearInterval(timer: ReturnType<typeof setInterval>): void {
    const clearTimer =
        typeof globalThis.clearInterval === 'function' ? globalThis.clearInterval.bind(globalThis) : nodeClearInterval;
    clearTimer(timer);
}

export class ElectronPermissionPromptProvider implements PermissionPromptProvider {
    private queue: QueuedElectronPermissionPrompt[] = [];
    private current: QueuedElectronPermissionPrompt | null = null;
    private grantedPermissions: GrantedElectronPermission[] = [];
    private readonly remoteFinish = new RemoteFinishBarrier();

    private readyUnsubscribe?: () => void;

    constructor(private readonly deliveryChannel?: InteractionDeliveryChannel) {}

    /**
     * Listens only while a request is actually current. Providers are created per Task and have no
     * production dispose, so a constructor-long subscription would retain one closure per Task.
     */
    private watchEndpointReady(): void {
        this.readyUnsubscribe ??= this.deliveryChannel?.subscribeEndpointReady((generation) =>
            this.reofferCurrentToMobile(generation)
        );
    }

    private unwatchEndpointReady(): void {
        this.readyUnsubscribe?.();
        this.readyUnsubscribe = undefined;
    }

    async prompt(
        requests: PermissionRequest[],
        toolName: string,
        prefixOptions: { label: string; pattern: string }[],
        taskInfo?: PermissionTaskInfo,
        context?: PermissionPromptContext
    ): Promise<PermissionUserResponse> {
        try {
            const requestId = `perm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
            // 入队即定死截止时间：排队等待、远端重发都不会延长这条请求的等待时长
            const timeoutMs = getInteractionTimeoutMs();
            const deadlineMs = Date.now() + timeoutMs;

            return new Promise<PermissionUserResponse>((resolve) => {
                const item: QueuedElectronPermissionPrompt = {
                    requestId,
                    requests,
                    toolName,
                    prefixOptions,
                    taskInfo,
                    context,
                    deadlineMs,
                    resolve,
                    settled: false
                };
                item.timeoutTimer = safeSetTimeout(() => this.timeoutItem(item), timeoutMs);
                this.queue.push(item);
                this.processQueue();
            });
        } catch (err) {
            logger.warn(`Electron permission prompt failed, denying: ${err}`);
            return { decision: 'deny', rememberScope: 'none', denyReason: 'no_prompt_provider' };
        }
    }

    private timeoutItem(item: QueuedElectronPermissionPrompt): void {
        if (item.settled) return;
        const active = this.current === item;
        if (active) {
            this.cleanupCurrent();
            this.dismiss(item);
            this.current = null;
        } else {
            const index = this.queue.indexOf(item);
            if (index >= 0) this.queue.splice(index, 1);
        }
        logger.warn(`Permission prompt timed out (request=${item.requestId}), denying`);
        this.settleItem(item, { decision: 'deny', rememberScope: 'none', denyReason: 'timeout' }, 'timeout');
        if (active) this.processQueue();
    }

    async notifyPermissionRulesChanged(
        enforcer: PermissionEnforcer,
        taskIds?: string[],
        options?: PermissionRecheckOptions
    ): Promise<void> {
        const ids = taskIds ? new Set(taskIds) : null;
        const matches = (item: QueuedElectronPermissionPrompt) => !ids || this.matchesTask(item, ids);

        // 复评是异步的，期间可能发生用户应答当前弹窗、排队请求升为 current 等变化；
        // 若只遍历一次，被应答后才成为 current 的请求会漏评，在新引擎已经放通/拒绝的
        // 情况下仍会弹出过期确认框。因此循环复评，直到一整轮检查期间状态不再变化。
        for (;;) {
            let mutated = false;
            const current = this.current;
            if (current && !current.settled && matches(current)) {
                try {
                    const results = await enforcer.checkAllDetailed(current.requests);
                    const resolution = resolvePermissionRecheckResponse(results, options);
                    if (this.current === current && !current.settled && resolution) {
                        this.cleanupCurrent();
                        this.dismiss(current);
                        this.settleItem(current, resolution, 'rule');
                        this.current = null;
                        mutated = true;
                    }
                } catch (err) {
                    logger.warn(`Permission current prompt re-check failed: ${err}`);
                }
                if (this.current !== current || current.settled) {
                    mutated = true;
                }
            }

            const queuedItems = [...this.queue];
            for (const item of queuedItems) {
                if (item.settled) {
                    mutated = true;
                    continue;
                }
                if (!matches(item)) {
                    continue;
                }
                try {
                    const results = await enforcer.checkAllDetailed(item.requests);
                    if (item.settled) {
                        mutated = true;
                        continue;
                    }
                    const resolution = resolvePermissionRecheckResponse(results, options);
                    if (resolution) {
                        if (this.current === item && !item.settled) {
                            // 排队项在复评 await 期间已升为 current：按本次结果收尾并关窗
                            this.cleanupCurrent();
                            this.dismiss(item);
                            this.settleItem(item, resolution, 'rule');
                            this.current = null;
                            mutated = true;
                        } else {
                            const index = this.queue.indexOf(item);
                            if (index >= 0) {
                                this.queue.splice(index, 1);
                                this.settleItem(item, resolution, 'rule');
                                mutated = true;
                            } else if (!item.settled) {
                                mutated = true;
                            }
                        }
                    } else {
                        this.invalidateGrants(item.requests);
                    }
                } catch (err) {
                    logger.warn(`Permission queue re-check failed: ${err}`);
                }
            }
            this.processQueue();
            if (!mutated) break;
        }
    }

    cancelTaskPrompts(taskIds: string[]): void {
        if (taskIds.length === 0) return;
        const ids = new Set(taskIds);

        this.queue = this.queue.filter((item) => {
            if (!this.matchesTask(item, ids)) return true;
            this.settleItem(item, { decision: 'deny', rememberScope: 'none', denyReason: 'task_stopped' }, 'cancel');
            return false;
        });
        if (this.current && this.matchesTask(this.current, ids)) {
            const current = this.current;
            this.cleanupCurrent();
            this.dismiss(current);
            this.settleItem(current, { decision: 'deny', rememberScope: 'none', denyReason: 'task_stopped' }, 'cancel');
            this.current = null;
            this.processQueue();
        }
    }

    dispose(): void {
        this.unwatchEndpointReady();
        if (this.current) {
            this.cleanupCurrent();
            this.settleItem(
                this.current,
                { decision: 'deny', rememberScope: 'none', denyReason: 'task_stopped' },
                'cancel'
            );
            this.current = null;
        }

        const queued = this.queue;
        this.queue = [];
        for (const item of queued) {
            this.settleItem(item, { decision: 'deny', rememberScope: 'none', denyReason: 'task_stopped' }, 'cancel');
        }
        this.grantedPermissions = [];
    }

    private processQueue(): void {
        if (this.current) return;
        // Every advance entry point waits out a closing remote delivery, including a brand new prompt().
        if (this.remoteFinish.blocked) return;

        while (this.queue.length > 0) {
            const item = this.queue.shift()!;
            if (item.settled) continue;

            if (item.deadlineMs <= Date.now()) {
                logger.warn('Queued permission prompt timed out before display, denying');
                this.settleItem(item, { decision: 'deny', rememberScope: 'none', denyReason: 'timeout' }, 'timeout');
                continue;
            }

            const cachedResponse = this.tryAutoResolve(item);
            if (cachedResponse) {
                this.settleItem(item, cachedResponse, 'rule');
                continue;
            }

            this.current = item;
            this.showCurrent(item);
            return;
        }
    }

    private showCurrent(item: QueuedElectronPermissionPrompt): void {
        // 显示失败可能来自 electron()/BrowserWindow/通知层等任意一层；把捕获放在
        // showCurrent 内部，processQueue 的所有入口（prompt、规则变更、取消、超时、
        // 持久化 allow 的延后推进）都会经过这里，异常不会冒到主进程或卡死队列。
        try {
            this.showCurrentLocked(item);
        } catch (error) {
            this.failCurrent(item, error);
        }
    }

    private showCurrentLocked(item: QueuedElectronPermissionPrompt): void {
        // A request may outlive the phone's absence: watch so a newly ready endpoint gets it re-offered.
        this.watchEndpointReady();
        const { BrowserWindow, ipcMain } = electron();
        const hasWindow = BrowserWindow.getAllWindows().some((w) => !w.isDestroyed());
        const delivered = this.publishCurrentToMobile(item);

        if (!hasWindow && !delivered) {
            this.cleanupCurrent();
            this.current = null;
            this.settleItem(
                item,
                { decision: 'deny', rememberScope: 'none', denyReason: 'no_prompt_provider' },
                'fallback'
            );
            this.processQueue();
            return;
        }

        if (!hasWindow) return;

        const first = item.requests[0];
        const actionLabel = getActionLabel(first.action);
        const typeLabel = getResourceTypeLabel(first.resourceType);

        item.notified = true;
        showTaskNotification({
            title: t('notification.permission.title'),
            body: t('notification.permission.body', {
                toolName: item.toolName,
                action: actionLabel,
                type: typeLabel
            }),
            taskId: item.taskInfo?.taskId
        });

        item.responseHandler = (_event: any, respRequestId: string, response: any) => {
            if (respRequestId !== item.requestId) return;
            if (this.current !== item || item.settled) return;

            const decision = response.decision || 'deny';
            const userResponse: PermissionUserResponse = {
                decision,
                rememberScope: response.rememberScope || 'none',
                selectedPrefixPattern: response.selectedPrefixPattern,
                denyReason:
                    decision === 'deny' ? (response.denyReason === 'timeout' ? 'timeout' : 'user_denied') : undefined
            };
            this.completeCurrentResponse(item, userResponse, 'local');
        };
        ipcMain.on('permission:response', item.responseHandler);

        this.broadcastPromptRequest(item);
        item.resendTimer = safeSetInterval(() => {
            if (this.current !== item || item.settled) return;
            try {
                this.broadcastPromptRequest(item);
            } catch (error) {
                // 重播失败同样意味着界面链路已不可用：拒绝本条并推进队列，
                // 不能让异常从定时器回调冒到主进程。
                this.failCurrent(item, error);
            }
        }, 2000);
    }

    /**
     * 权限确认界面显示失败时的统一收尾。
     *
     * 清理动作本身可能因同一根因（electron() / BrowserWindow 不可用）再次失败，因此必须先
     * 摘掉 current 占位，再分别保护性清理、dismiss、关闭 mobile delivery 并拒绝请求；
     * 任何一步失败都不能阻止队列继续前进。
     */
    private failCurrent(item: QueuedElectronPermissionPrompt, error: unknown): void {
        this.current = null;
        const resources = item.requests.map((request) => request.resourcePath).join(', ');
        logger.warn(
            `permission prompt display failed (request=${item.requestId}, tool=${item.toolName}, ` +
                `resources=${resources}), denying: ${error}`
        );
        try {
            this.cleanupItem(item);
        } catch (cleanupError) {
            logger.warn(`permission prompt cleanup failed (request=${item.requestId}): ${cleanupError}`);
        }
        this.dismiss(item);
        try {
            this.settleItem(item, { decision: 'deny', rememberScope: 'none', denyReason: 'prompt_failed' }, 'fallback');
        } catch (settleError) {
            logger.warn(`permission prompt settle failed (request=${item.requestId}): ${settleError}`);
            // settleItem 内部已按步骤防护，这里只兜底极端情况：绝不能让请求悬挂。
            item.resolve({ decision: 'deny', rememberScope: 'none', denyReason: 'prompt_failed' });
        }
        this.processQueue();
    }

    private broadcastPromptRequest(item: QueuedElectronPermissionPrompt): void {
        const { BrowserWindow } = electron();
        const remainingMs = item.deadlineMs - Date.now();
        if (remainingMs <= 0) return;

        const payload = {
            requests: item.requests.map((r) => ({
                resourceType: r.resourceType,
                action: r.action,
                resourcePath: r.resourcePath
            })),
            toolName: item.toolName,
            toolDisplayNameKey: item.context?.toolDisplayNameKey,
            toolDisplayName: item.context?.toolDisplayName,
            prefixOptions: item.prefixOptions,
            timeoutSec: Math.max(1, Math.ceil(remainingMs / 1000)),
            expiresAt: item.deadlineMs,
            taskId: item.taskInfo?.taskId ?? '',
            taskName: item.taskInfo?.taskName ?? null,
            sourceTaskId: item.taskInfo?.sourceTaskId,
            sourceTaskName: item.taskInfo?.sourceTaskName ?? null,
            parentTaskId: item.taskInfo?.parentTaskId ?? null,
            // 弹窗附加上下文（如沙箱命令的 command）：renderer 据此渲染"被执行的命令"
            input: item.context?.input ?? null
        };

        for (const win of BrowserWindow.getAllWindows()) {
            if (win.isDestroyed()) continue;
            safeSendToWebContents(win.webContents, 'permission:request', item.requestId, payload);
        }
    }

    private cleanupCurrent(): void {
        if (!this.current) {
            this.unwatchEndpointReady();
            return;
        }
        this.cleanupItem(this.current);
    }

    private cleanupItem(item: QueuedElectronPermissionPrompt): void {
        this.unwatchEndpointReady();
        if (item.responseHandler) {
            try {
                const { ipcMain } = electron();
                ipcMain.removeListener('permission:response', item.responseHandler);
            } catch (error) {
                // electron 不可用时监听器可能残留，但 item 已 settled，回调会因
                // this.current !== item 直接返回；不能反过来阻断清理和队列推进。
                logger.warn(`permission prompt ipc cleanup failed (request=${item.requestId}): ${error}`);
            }
            item.responseHandler = undefined;
        }
        if (item.resendTimer) {
            safeClearInterval(item.resendTimer);
            item.resendTimer = undefined;
        }
    }

    private dismiss(item: QueuedElectronPermissionPrompt): void {
        try {
            const { BrowserWindow } = electron();
            for (const win of BrowserWindow.getAllWindows()) {
                if (win.isDestroyed()) continue;
                safeSendToWebContents(win.webContents, 'permission:dismiss', item.requestId);
            }
        } catch (error) {
            logger.warn(`permission prompt dismiss failed (request=${item.requestId}): ${error}`);
        }
    }

    private settleItem(
        item: QueuedElectronPermissionPrompt,
        response: PermissionUserResponse,
        source: 'local' | 'mobile' | 'rule' | 'timeout' | 'cancel' | 'fallback'
    ): boolean {
        if (item.settled) return false;
        if (source === 'rule' && item.deadlineMs <= Date.now()) {
            logger.warn(`Permission prompt timed out (request=${item.requestId}), denying`);
            source = 'timeout';
            response = { decision: 'deny', rememberScope: 'none', denyReason: 'timeout' };
        }
        item.settled = true;
        if (item.timeoutTimer !== undefined) {
            safeClearTimeout(item.timeoutTimer);
            item.timeoutTimer = undefined;
        }
        // 请求已结算（应答 / 超时 / 任务停止），通知的待打开记录必须一并作废：
        // 用户多半是在应用内直接应答的，留着会让之后任意一次窗口聚焦把他跳回这个任务。
        if (item.notified && item.taskInfo?.taskId) clearPendingOpenTasks(item.taskInfo.taskId);
        if (source === 'local') this.closeDelivery(item, 'superseded');
        if (source === 'rule') this.closeDelivery(item, 'resolved');
        if (source === 'timeout') this.closeDelivery(item, 'timeout');
        if (source === 'cancel') this.closeDelivery(item, 'cancelled');
        // fallback 既可能来自「无本地窗口且未投递」，也可能来自展示异常后的兜底；
        // 后者可能已投递到手机，必须关闭 delivery，否则手机端残留失效卡片。
        if (source === 'fallback') this.closeDelivery(item, 'failed');
        if (source === 'mobile') this.dismiss(item);
        item.resolve(response);
        return true;
    }

    /** delivery 由远端 endpoint 提供，close 失败不能阻止请求 resolve 和队列推进。 */
    private closeDelivery(item: QueuedElectronPermissionPrompt, status: InteractionTerminalStatus): void {
        try {
            item.delivery?.close(status);
        } catch (error) {
            logger.warn(`permission delivery close failed (request=${item.requestId}, status=${status}): ${error}`);
        }
    }

    /**
     * Re-offers the request still being waited on to a newly ready endpoint. The queue, the settle gate
     * and the original deadline stay here; nothing is revived and no answer is replayed.
     */
    private reofferCurrentToMobile(generation: number): void {
        const item = this.current;
        if (!item || item.settled) return;
        if (item.deliveredGeneration === generation) return;
        if (item.deadlineMs - Date.now() <= 0) return;
        try {
            this.publishCurrentToMobile(item);
        } catch (error) {
            // 端点就绪回调里重投失败不能冒成 uncaughtException；本地弹窗仍在，
            // 保持 current 不变，只记录日志。
            logger.warn(`permission prompt mobile re-offer failed (request=${item.requestId}): ${error}`);
        }
    }

    private publishCurrentToMobile(item: QueuedElectronPermissionPrompt): boolean {
        const sourceTaskId = item.taskInfo?.sourceTaskId;
        if (typeof sourceTaskId !== 'string' || sourceTaskId.trim().length === 0) return false;
        const options = createPermissionDeliveryOptions(item.toolName, item.prefixOptions);
        const delivery = this.deliveryChannel?.publishPermission(
            {
                type: 'permission',
                requestId: item.requestId,
                sourceTaskId,
                ...(item.taskInfo?.sourceTaskName ? { taskName: item.taskInfo.sourceTaskName } : {}),
                expiresAt: item.deadlineMs,
                toolName: item.toolName,
                resources: item.requests.map((request) => request.resourcePath),
                options
            },
            (response, settlement) => this.completeCurrentResponse(item, response, 'mobile', settlement)
        );
        // A failed re-offer must keep the handle from the delivery that is still open.
        if (!delivery) return false;
        item.delivery = delivery;
        item.deliveredGeneration = this.deliveryChannel?.endpointGeneration;
        return true;
    }

    private completeCurrentResponse(
        item: QueuedElectronPermissionPrompt,
        response: PermissionUserResponse,
        source: 'local' | 'mobile',
        settlement?: InteractionRemoteSettlement
    ): boolean {
        if (this.current !== item || item.settled) return false;
        if (item.deadlineMs <= Date.now()) {
            this.timeoutItem(item);
            return false;
        }
        this.cleanupCurrent();
        if (!this.settleItem(item, response, source)) return false;
        this.current = null;
        const persistent =
            response.decision === 'allow' &&
            (response.rememberScope === 'type' ||
                (response.rememberScope === 'prefix' && !!response.selectedPrefixPattern));
        this.recordGrant(item, response);
        const advance = persistent
            ? // Let the caller persist rules before processing the next request.
              () => safeSetTimeout(() => this.processQueue(), 0)
            : () => this.processQueue();
        // A remote answer must not advance the queue while the remote exit still carries this request,
        // or the next item is published into a busy endpoint and never reaches the phone.
        if (settlement) {
            const release = this.remoteFinish.hold();
            settlement.afterRemoteClose(() => {
                release();
                advance();
            });
        } else {
            advance();
        }
        return true;
    }

    private matchesTask(item: QueuedElectronPermissionPrompt, taskIds: Set<string>): boolean {
        const taskInfo = item.taskInfo;
        if (!taskInfo) return false;
        return (
            taskIds.has(taskInfo.taskId) ||
            (taskInfo.sourceTaskId ? taskIds.has(taskInfo.sourceTaskId) : false) ||
            (taskInfo.parentTaskId ? taskIds.has(taskInfo.parentTaskId) : false)
        );
    }

    private tryAutoResolve(item: QueuedElectronPermissionPrompt): PermissionUserResponse | null {
        const first = item.requests[0];
        if (!first) return null;
        for (const grant of this.grantedPermissions) {
            if (grant.resourceType !== first.resourceType || grant.action !== first.action) continue;
            if (grant.scope === 'type') return { decision: 'allow', rememberScope: 'none' };
            if (!grant.prefixPath) continue;
            const prefix = grant.prefixPath.toLowerCase().replace(/\/$/, '');
            if (
                item.requests.every((request) => {
                    const path = request.resourcePath.toLowerCase();
                    return path === prefix || path.startsWith(`${prefix}/`);
                })
            ) {
                return { decision: 'allow', rememberScope: 'none' };
            }
        }
        return null;
    }

    private recordGrant(item: QueuedElectronPermissionPrompt, response: PermissionUserResponse): void {
        const first = item.requests[0];
        if (!first || response.decision !== 'allow') return;
        if (response.rememberScope === 'type') {
            this.grantedPermissions.push({ resourceType: first.resourceType, action: first.action, scope: 'type' });
        } else if (response.rememberScope === 'prefix' && response.selectedPrefixPattern) {
            this.grantedPermissions.push({
                resourceType: first.resourceType,
                action: first.action,
                scope: 'prefix',
                prefixPath: response.selectedPrefixPattern.replace(/\/\*\*$/, '')
            });
        }
    }

    private invalidateGrants(requests: PermissionRequest[]): void {
        this.grantedPermissions = this.grantedPermissions.filter(
            (grant) =>
                !requests.some(
                    (request) => `${grant.resourceType}:${grant.action}` === `${request.resourceType}:${request.action}`
                )
        );
    }
}
