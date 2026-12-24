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
import type { BrowserWindow, IpcMain } from 'electron';
import { t } from '../../../locale/index.js';
import { ElectronTaskManagerUpdateSubscriber, ElectronTaskUpdateSubscriber } from '../../../platforms/electron.js';
import type { ChannelEvent } from '../../../utils/channel.js';
import { GlobalState } from '../../aikernel/states/global.js';
import type { TaskState } from '../../aikernel/states/tasks.js';
import { BaseToolset } from '../../aikernel/tool.js';
import { safeSendToWebFrame } from '../../utils/electron-ipc.js';
import { logger } from '../../utils/logger.js';

export interface ElectronTaskSubscriptionHandlerOptions {
    getMainWindow: () => BrowserWindow | null;
    applicationWindowContents: WeakSet<Electron.WebContents>;
    queueDraftUpdate: (update: () => Promise<void>) => Promise<void>;
}

export interface ElectronTaskSubscriptionHandlers {
    renewTaskViewHeartbeat: (task: TaskState, event: ChannelEvent, subscriptionId: string) => boolean;
}

export function registerElectronTaskSubscriptionHandlers(
    ipcMain: IpcMain,
    options: ElectronTaskSubscriptionHandlerOptions
): ElectronTaskSubscriptionHandlers {
    const globalState = GlobalState.getInstance();

    function isTaskWindowSender(sender: Electron.WebContents): boolean {
        return sender === options.getMainWindow()?.webContents || options.applicationWindowContents.has(sender);
    }

    function isTaskSubscriberFrame(
        subscriber: ElectronTaskUpdateSubscriber,
        frame: { processId: number; routingId: number }
    ): boolean {
        return (
            subscriber.senderFrame.processId === frame.processId && subscriber.senderFrame.routingId === frame.routingId
        );
    }

    function renewTaskViewHeartbeats(
        task: TaskState,
        frame: { processId: number; routingId: number },
        subscriptionId: string
    ): boolean {
        for (const subscriber of task.subscribers) {
            if (
                subscriber instanceof ElectronTaskUpdateSubscriber &&
                subscriber.keepsTaskMemoryLoaded &&
                subscriptionId === subscriber.subscription_id &&
                subscriber.isAvailable() &&
                isTaskSubscriberFrame(subscriber, frame)
            ) {
                task.recordTaskViewHeartbeat(subscriber);
                return true;
            }
        }
        return false;
    }

    function isTaskDraftSender(event: Electron.IpcMainInvokeEvent, scope: 'main' | 'application'): boolean {
        if (!isTaskWindowSender(event.sender)) return false;
        const url = event.senderFrame?.url;
        const mainUrl = event.sender.mainFrame.url;
        if (!url || !URL.canParse(url)) return false;
        const frame = new URL(url);
        const frameScope =
            frame.protocol === 'file:' && frame.pathname.endsWith('/application.html') ? 'application' : 'main';
        if (scope !== frameScope) return false;
        if (event.senderFrame === event.sender.mainFrame) return true;
        if (!URL.canParse('application.html', mainUrl)) return false;
        frame.search = '';
        frame.hash = '';
        return frame.href === new URL('application.html', mainUrl).href;
    }

    ipcMain.on('taskManager:taskViewHeartbeat', (event, subscriptions: unknown) => {
        const frame = event.senderFrame;
        if (!frame || !isTaskWindowSender(event.sender) || !Array.isArray(subscriptions)) return;
        for (const entry of subscriptions) {
            if (!Array.isArray(entry)) continue;
            const [subscriptionId, taskId] = entry;
            if (typeof subscriptionId !== 'string' || typeof taskId !== 'string') continue;
            const task = globalState.taskManagerState.peekTask(taskId);
            if (task?._fullyLoaded) renewTaskViewHeartbeats(task, frame, subscriptionId);
        }
    });

    ipcMain.handle('taskManager:renewTaskViewMemory', (event, taskId: unknown, subscriptionId: unknown) => {
        const task = typeof taskId === 'string' ? globalState.taskManagerState.peekTask(taskId) : undefined;
        if (!task?._fullyLoaded || task._corrupted) return false;
        const frame = event.senderFrame;
        return !!frame && typeof subscriptionId === 'string' && renewTaskViewHeartbeats(task, frame, subscriptionId);
    });

    ipcMain.handle('taskManager:setTaskDraftPresence', (event, taskId: unknown, present: unknown, scope: unknown) => {
        if (
            typeof taskId === 'string' &&
            typeof present === 'boolean' &&
            (scope === 'main' || scope === 'application') &&
            isTaskDraftSender(event, scope)
        ) {
            return options.queueDraftUpdate(() =>
                globalState.taskManagerState.setTaskDraftPresence(taskId, present, scope)
            );
        }
        return undefined;
    });

    ipcMain.handle('taskManager:reconcileTaskDrafts', (event, taskIds: unknown, scope: unknown) => {
        if (
            (scope === 'main' || scope === 'application') &&
            isTaskDraftSender(event, scope) &&
            Array.isArray(taskIds) &&
            taskIds.every((id) => typeof id === 'string')
        ) {
            return options.queueDraftUpdate(() => globalState.taskManagerState.reconcileTaskDrafts(taskIds, scope));
        }
        return undefined;
    });

    ipcMain.handle('taskManager:subscribeTaskUpdate', async (event, taskId, fromTaskView = false) => {
        const { task, corrupted } = await globalState.taskManagerState.loadTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        if (corrupted) {
            return { status: 'error', code: 'TASK_CORRUPTED', message: t('task.corrupted.detail', { taskId }) };
        }

        if (!event.senderFrame) {
            return { status: 'error', message: 'sender frame not found' };
        }

        const subscriber = new ElectronTaskUpdateSubscriber(event.senderFrame);
        subscriber.keepsTaskMemoryLoaded = fromTaskView === true;
        if (subscriber.keepsTaskMemoryLoaded) {
            globalState.taskManagerState.cancelBackgroundTaskMemoryRelease(task);
        }
        return { status: 'ok', data: task.addSubscriber(subscriber) };
    });

    ipcMain.handle('taskManager:unsubscribeTaskUpdate', (event, taskId, subscriptionId) => {
        const task = globalState.taskManagerState.peekTask(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }

        const subscriber = task.subscribers.find((candidate) => candidate.subscription_id === subscriptionId);
        if (
            !(subscriber instanceof ElectronTaskUpdateSubscriber) ||
            !event.senderFrame ||
            !isTaskSubscriberFrame(subscriber, event.senderFrame)
        ) {
            return { status: 'ok', data: false };
        }
        const removed = task.removeSubscriber(subscriptionId);
        if (subscriber.keepsTaskMemoryLoaded && removed && !task.hasTaskViewSubscriber) {
            try {
                globalState.taskManagerState.requestTaskMemoryRelease(task);
            } catch (error) {
                logger.warn(`Failed to release task ${taskId} after view unsubscribe: ${error}`);
            }
        }
        return { status: 'ok', data: removed };
    });

    ipcMain.handle('taskManager:subscribeTaskListUpdate', (event) => {
        if (!event.senderFrame) {
            return { status: 'error', message: 'sender frame not found' };
        }
        const subscriber = new ElectronTaskManagerUpdateSubscriber(event.senderFrame);
        return { status: 'ok', data: globalState.taskManagerState.addSubscriber(subscriber) };
    });

    ipcMain.handle('taskManager:unsubscribeTaskListUpdate', (_event, subscriptionId) => {
        return { status: 'ok', data: globalState.taskManagerState.removeSubscriber(subscriptionId) };
    });

    ipcMain.on('taskManager:unsubscribeTaskListUpdate', (_event, subscriptionId) => {
        globalState.taskManagerState.removeSubscriber(subscriptionId);
    });

    ipcMain.handle('taskManager:attachToolset', async (event, taskId, toolsetObject) => {
        if (!event.senderFrame) {
            return { status: 'error', message: 'sender frame not found' };
        }
        const senderFrame = event.senderFrame;

        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }

        const toolset = BaseToolset.fromJSON(toolsetObject);
        for (const tool of toolset.tools.values()) {
            tool.setExecutor(async (args) => {
                const toolCallId = crypto.randomUUID();
                type RendererToolCallResult = { status: 'ok'; data: string } | { status: 'error'; message?: string };

                const result = await new Promise<RendererToolCallResult>((resolve, _reject) => {
                    const timeout = setTimeout(() => {
                        ipcMain.removeAllListeners(`taskManager:reportToolCallResult:${toolCallId}`);
                        resolve({ status: 'error', message: `Renderer tool ${tool.name} timed out (60s)` });
                    }, 60_000);

                    ipcMain.once(
                        `taskManager:reportToolCallResult:${toolCallId}`,
                        (_event, result: RendererToolCallResult) => {
                            clearTimeout(timeout);
                            resolve(result);
                        }
                    );
                    const sent = safeSendToWebFrame(
                        senderFrame,
                        'taskManager:callTool',
                        taskId,
                        toolCallId,
                        toolset.name,
                        tool.name,
                        args
                    );
                    if (!sent) {
                        clearTimeout(timeout);
                        ipcMain.removeAllListeners(`taskManager:reportToolCallResult:${toolCallId}`);
                        resolve({ status: 'error', message: `Renderer tool ${tool.name} target frame unavailable` });
                    }
                });

                if (result.status === 'error') {
                    throw new Error(result.message || 'Renderer tool execution failed');
                }
                return result.data;
            });
        }

        await task.attachToolset(toolset);
        return { status: 'ok' };
    });

    return {
        renewTaskViewHeartbeat(task: TaskState, event: ChannelEvent, subscriptionId: string): boolean {
            if (!event.senderFrameId) return false;
            const [processIdRaw, routingIdRaw] = event.senderFrameId.split(':');
            const processId = Number(processIdRaw);
            const routingId = Number(routingIdRaw);
            if (!Number.isInteger(processId) || !Number.isInteger(routingId)) return false;
            return renewTaskViewHeartbeats(task, { processId, routingId }, subscriptionId);
        }
    };
}
