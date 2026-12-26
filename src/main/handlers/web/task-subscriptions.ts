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

import { ordinaryTasks } from '../../../common/automation.js';
import {
    TASK_SEARCH_MAX_QUERY,
    TASK_SEARCH_MAX_RESULTS,
    type TaskSearchHit,
    type TaskSearchResponse
} from '../../../common/task-search.js';
import { t } from '../../../locale/index.js';
import {
    WebTaskManagerUpdateSubscriber,
    WebTaskUpdateSubscriber,
    createWebChannelEventPublisher
} from '../../../platforms/web.js';
import type { ChannelEvent, ServerChannel } from '../../../utils/channel.js';
import { WebServerChannel } from '../../../utils/web-channel.js';
import { GlobalState } from '../../aikernel/states/global.js';
import type { TaskState } from '../../aikernel/states/tasks.js';
import { logger } from '../../utils/logger.js';

export interface WebTaskSubscriptionHandlers {
    dispose: () => void;
    renewTaskViewHeartbeat: (task: TaskState, senderId: string, subscriptionId: string) => boolean;
}

export function registerWebTaskSubscriptionHandlers(channel: ServerChannel): WebTaskSubscriptionHandlers {
    const taskManagerState = GlobalState.getInstance().taskManagerState;

    const taskUpdateSubs = new Map<string, Map<string, string>>();
    const taskListSubs = new Map<string, Set<string>>();
    const registeredChannels: string[] = [];
    let pendingDraftUpdates = Promise.resolve();

    const register = (name: string, handler: Parameters<ServerChannel['handle']>[1]) => {
        channel.handle(name, handler);
        registeredChannels.push(name);
    };

    const queueDraftUpdate = (update: () => Promise<void>): Promise<void> => {
        const result = pendingDraftUpdates.then(update);
        pendingDraftUpdates = result.catch(() => {});
        return result;
    };

    const releaseTaskViewIfLast = (task: TaskState, subscriber: unknown): void => {
        if (
            subscriber instanceof WebTaskUpdateSubscriber &&
            subscriber.keepsTaskMemoryLoaded &&
            !task.hasTaskViewSubscriber
        ) {
            try {
                taskManagerState.requestTaskMemoryRelease(task);
            } catch (error) {
                logger.warn(`Failed to release task ${task.task_id} after view unsubscribe: ${error}`);
            }
        }
    };

    const renewTaskViewHeartbeat = (task: TaskState, senderId: string, subscriptionId: string): boolean => {
        if (taskUpdateSubs.get(senderId)?.get(subscriptionId) !== task.task_id) {
            return false;
        }
        for (const subscriber of task.subscribers) {
            if (
                subscriber instanceof WebTaskUpdateSubscriber &&
                subscriber.keepsTaskMemoryLoaded &&
                subscriptionId === subscriber.subscription_id &&
                subscriber.isAvailable()
            ) {
                task.recordTaskViewHeartbeat(subscriber);
                return true;
            }
        }
        return false;
    };

    const cleanupClientSubscriptions = (clientId: string) => {
        const taskSubs = taskUpdateSubs.get(clientId);
        if (taskSubs) {
            taskUpdateSubs.delete(clientId);
            for (const [subId, taskId] of taskSubs) {
                const task = taskManagerState.peekTask(taskId);
                if (!task) continue;
                const subscriber = task.subscribers.find((candidate) => candidate.subscription_id === subId);
                const removed = task.removeSubscriber(subId);
                if (removed) {
                    releaseTaskViewIfLast(task, subscriber);
                }
            }
        }
        const listSubs = taskListSubs.get(clientId);
        if (listSubs) {
            taskListSubs.delete(clientId);
            for (const subId of listSubs) {
                taskManagerState.removeSubscriber(subId);
            }
        }
    };

    const unsubscribeDisconnect =
        channel instanceof WebServerChannel
            ? channel.onClientDisconnect((clientId) => cleanupClientSubscriptions(clientId))
            : () => {};

    register('taskManager:searchTasks', (_event, query, limit) => {
        if (
            typeof query !== 'string' ||
            query.length > TASK_SEARCH_MAX_QUERY ||
            typeof limit !== 'number' ||
            !Number.isInteger(limit) ||
            limit < 1 ||
            limit > TASK_SEARCH_MAX_RESULTS
        ) {
            return { status: 'error' };
        }
        const q = query.trim().toLowerCase();
        const visibleTasks = ordinaryTasks(taskManagerState.tasks).filter(
            (task) => task.internal !== true && Boolean(task.task_name?.trim() || task.name_pending)
        );
        const matched = q
            ? visibleTasks.filter(
                  (task) =>
                      task.task_id.toLowerCase().includes(q) ||
                      (typeof task.task_name === 'string' && task.task_name.toLowerCase().includes(q)) ||
                      (typeof task.workspace === 'string' && task.workspace.toLowerCase().includes(q))
              )
            : visibleTasks;
        const items: TaskSearchHit[] = matched.slice(0, limit).map((task) => ({
            taskId: task.task_id,
            title: task.task_name || '',
            workspace: task.workspace || '',
            snippet: task.task_name || '',
            priority: 1
        }));
        const data: TaskSearchResponse = {
            items,
            hasMore: matched.length > limit,
            indexing: false,
            failedTasks: 0
        };
        return { status: 'ok', data };
    });

    register('taskManager:subscribeTaskUpdate', async (event, taskId, fromTaskView = false) => {
        const id = String(taskId ?? '');
        const { task, corrupted } = await taskManagerState.loadTaskAsync(id);
        if (!task) return { status: 'error', message: `task ${id} not found` };
        if (corrupted) {
            return { status: 'error', code: 'TASK_CORRUPTED', message: t('task.corrupted.detail', { taskId: id }) };
        }
        const subscriber = new WebTaskUpdateSubscriber(createWebChannelEventPublisher(channel, event.senderId));
        subscriber.keepsTaskMemoryLoaded = fromTaskView === true;
        if (subscriber.keepsTaskMemoryLoaded) {
            taskManagerState.cancelBackgroundTaskMemoryRelease(task);
        }
        const subscriptionId = task.addSubscriber(subscriber);
        if (channel instanceof WebServerChannel) {
            channel.subscribeClient(event.senderId, `taskManager:taskUpdate:${subscriptionId}`);
        }
        let clientSubs = taskUpdateSubs.get(event.senderId);
        if (!clientSubs) {
            clientSubs = new Map();
            taskUpdateSubs.set(event.senderId, clientSubs);
        }
        clientSubs.set(subscriptionId, id);
        return { status: 'ok', data: subscriptionId };
    });

    register('taskManager:unsubscribeTaskUpdate', (event, taskId, subscriptionId) => {
        const id = String(taskId ?? '');
        const subId = String(subscriptionId ?? '');
        const clientSubs = taskUpdateSubs.get(event.senderId);
        if (!clientSubs || clientSubs.get(subId) !== id) return { status: 'ok', data: false };
        clientSubs.delete(subId);
        if (channel instanceof WebServerChannel) {
            channel.unsubscribeClient(event.senderId, `taskManager:taskUpdate:${subId}`);
        }
        // 删除任务后缓存视图仍会退订，需要先清理连接上的订阅。
        const task = taskManagerState.peekTask(id);
        if (!task) return { status: 'ok', data: false };
        const subscriber = task.subscribers.find((candidate) => candidate.subscription_id === subId);
        const removed = task.removeSubscriber(subId);
        if (removed) {
            releaseTaskViewIfLast(task, subscriber);
        }
        return { status: 'ok', data: removed };
    });

    register('taskManager:renewTaskViewMemory', (event, taskId, subscriptionId) => {
        const task = typeof taskId === 'string' ? taskManagerState.peekTask(taskId) : undefined;
        if (!task?._fullyLoaded || task._corrupted) return false;
        return typeof subscriptionId === 'string' && renewTaskViewHeartbeat(task, event.senderId, subscriptionId);
    });

    register('taskManager:setTaskDraftPresence', (_event, taskId, present, scope) => {
        if (
            typeof taskId === 'string' &&
            typeof present === 'boolean' &&
            (scope === 'main' || scope === 'application')
        ) {
            return queueDraftUpdate(() => taskManagerState.setTaskDraftPresence(taskId, present, scope));
        }
        return undefined;
    });

    register('taskManager:reconcileTaskDrafts', (_event, taskIds, scope) => {
        if (
            (scope === 'main' || scope === 'application') &&
            Array.isArray(taskIds) &&
            taskIds.every((id) => typeof id === 'string')
        ) {
            return queueDraftUpdate(() => taskManagerState.reconcileTaskDrafts(taskIds, scope));
        }
        return undefined;
    });

    register('taskManager:subscribeTaskListUpdate', (event) => {
        if (channel instanceof WebServerChannel) {
            channel.subscribeClient(event.senderId, 'taskManager:taskListUpdate');
        }
        const subscriber = new WebTaskManagerUpdateSubscriber(createWebChannelEventPublisher(channel, event.senderId));
        const subscriptionId = taskManagerState.addSubscriber(subscriber);
        let clientSubs = taskListSubs.get(event.senderId);
        if (!clientSubs) {
            clientSubs = new Set();
            taskListSubs.set(event.senderId, clientSubs);
        }
        clientSubs.add(subscriptionId);
        return { status: 'ok', data: subscriptionId };
    });

    const removeTaskListSubscription = (senderId: string, subscriptionId: unknown) => {
        const subId = String(subscriptionId ?? '');
        const clientSubs = taskListSubs.get(senderId);
        if (!clientSubs?.delete(subId)) {
            return false;
        }
        return taskManagerState.removeSubscriber(subId);
    };

    register('taskManager:unsubscribeTaskListUpdate', (event, subscriptionId) => ({
        status: 'ok',
        data: removeTaskListSubscription(event.senderId, subscriptionId)
    }));

    const onTaskViewHeartbeat = (event: ChannelEvent, subscriptions: unknown) => {
        if (!Array.isArray(subscriptions)) return;
        for (const entry of subscriptions) {
            if (!Array.isArray(entry)) continue;
            const [subscriptionId, taskId] = entry;
            if (typeof subscriptionId !== 'string' || typeof taskId !== 'string') continue;
            const task = taskManagerState.peekTask(taskId);
            if (task?._fullyLoaded) renewTaskViewHeartbeat(task, event.senderId, subscriptionId);
        }
    };
    const onUnsubscribeTaskList = (event: ChannelEvent, subscriptionId: unknown) => {
        removeTaskListSubscription(event.senderId, subscriptionId);
    };
    const onRefreshSearchIndex = () => {};

    channel.on('taskManager:taskViewHeartbeat', onTaskViewHeartbeat);
    channel.on('taskManager:unsubscribeTaskListUpdate', onUnsubscribeTaskList);
    channel.on('taskManager:refreshSearchIndex', onRefreshSearchIndex);

    return {
        renewTaskViewHeartbeat,
        dispose: () => {
            unsubscribeDisconnect();
            for (const clientId of [...taskUpdateSubs.keys()]) {
                cleanupClientSubscriptions(clientId);
            }
            for (const clientId of [...taskListSubs.keys()]) {
                cleanupClientSubscriptions(clientId);
            }
            channel.removeListener('taskManager:taskViewHeartbeat', onTaskViewHeartbeat);
            channel.removeListener('taskManager:unsubscribeTaskListUpdate', onUnsubscribeTaskList);
            channel.removeListener('taskManager:refreshSearchIndex', onRefreshSearchIndex);
            for (const name of registeredChannels) {
                channel.removeHandler(name);
            }
        }
    };
}
