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

export function registerWebTaskSubscriptionHandlers(channel: ServerChannel): () => void {
    const taskManagerState = GlobalState.getInstance().taskManagerState;

    const taskUpdateSubs = new Map<string, Map<string, string>>();
    const taskListSubs = new Map<string, Set<string>>();
    const registeredChannels: string[] = [];

    const register = (name: string, handler: Parameters<ServerChannel['handle']>[1]) => {
        channel.handle(name, handler);
        registeredChannels.push(name);
    };

    const cleanupClientSubscriptions = (clientId: string) => {
        const taskSubs = taskUpdateSubs.get(clientId);
        if (taskSubs) {
            taskUpdateSubs.delete(clientId);
            for (const [subId, taskId] of taskSubs) {
                taskManagerState.getTask(taskId)?.removeSubscriber(subId);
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
        const visibleTasks = taskManagerState.tasks.filter(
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

    const getTaskView = (origin: string) => {
        const taskView = taskManagerState.taskView;
        if (!taskView.isAvailable) return { status: 'error', message: 'task view unavailable' };
        return {
            status: 'ok',
            data: {
                favorited_tasks: taskView.favoritedTasks,
                legacy_favorites_migrated: taskView.hasMigratedLegacyFavorites(origin)
            }
        };
    };

    register('taskManager:getTaskView', () => getTaskView('web:'));

    register('taskManager:toggleFavoriteTask', async (_event, taskId) => {
        if (typeof taskId !== 'string' || !taskId) {
            return { status: 'error', message: 'invalid task id' };
        }
        const taskView = taskManagerState.taskView;
        const parentById = new Map(taskManagerState.tasks.map((task) => [task.task_id, task.parent_id] as const));
        const favorited = await taskView.toggleFavorite(taskId, parentById);
        if (favorited === undefined) {
            return { status: 'error', message: 'failed to update favorite task' };
        }
        return { status: 'ok', data: { favorited_tasks: taskView.favoritedTasks } };
    });

    register('taskManager:migrateLegacyFavorites', async (_event, legacyTaskIds) => {
        const ids = Array.isArray(legacyTaskIds)
            ? legacyTaskIds.filter((id): id is string => typeof id === 'string')
            : [];
        const taskView = taskManagerState.taskView;
        const parentById = new Map(taskManagerState.tasks.map((task) => [task.task_id, task.parent_id] as const));
        await taskView.migrateLegacyFavorites('web:', ids, parentById);
        return getTaskView('web:');
    });

    register('taskManager:subscribeTaskUpdate', (event, taskId) => {
        const id = String(taskId ?? '');
        const { task, corrupted } = taskManagerState.getTaskLoadResult(id);
        if (!task) return { status: 'error', message: `task ${id} not found` };
        if (corrupted) {
            return { status: 'error', code: 'TASK_CORRUPTED', message: t('task.corrupted.detail', { taskId: id }) };
        }
        const subscriber = new WebTaskUpdateSubscriber(createWebChannelEventPublisher(channel, event.senderId));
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
        const task = taskManagerState.getTask(id);
        if (!task) return { status: 'error', message: `task ${id} not found` };
        const clientSubs = taskUpdateSubs.get(event.senderId);
        if (!clientSubs?.has(subId)) {
            return { status: 'ok', data: false };
        }
        clientSubs.delete(subId);
        if (channel instanceof WebServerChannel) {
            channel.unsubscribeClient(event.senderId, `taskManager:taskUpdate:${subId}`);
        }
        return { status: 'ok', data: task.removeSubscriber(subId) };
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

    const onUnsubscribeTaskList = (event: ChannelEvent, subscriptionId: unknown) => {
        removeTaskListSubscription(event.senderId, subscriptionId);
    };
    const onRefreshSearchIndex = () => {};

    channel.on('taskManager:unsubscribeTaskListUpdate', onUnsubscribeTaskList);
    channel.on('taskManager:refreshSearchIndex', onRefreshSearchIndex);

    return () => {
        unsubscribeDisconnect();
        for (const clientId of [...taskUpdateSubs.keys()]) {
            cleanupClientSubscriptions(clientId);
        }
        for (const clientId of [...taskListSubs.keys()]) {
            cleanupClientSubscriptions(clientId);
        }
        channel.removeListener('taskManager:unsubscribeTaskListUpdate', onUnsubscribeTaskList);
        channel.removeListener('taskManager:refreshSearchIndex', onRefreshSearchIndex);
        for (const name of registeredChannels) {
            channel.removeHandler(name);
        }
    };
}
