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

import type { ChannelEvent, ChannelHandler, ServerChannel } from '../../utils/channel.js';
import { GlobalState } from '../aikernel/states/global.js';
import { isTaskVisibleForDeveloperMode } from '../aikernel/states/tasks.js';
import type { RankPeriod } from '../telemetry/local-telemetry.js';
import { createTaskUsageViewService } from '../telemetry/task-usage-view.js';
import { isDeveloperModeEnabled } from '../utils/setting.js';

type ChannelInvokeHandler = (event: ChannelEvent, ...args: any[]) => unknown | Promise<unknown>;

export function registerUsageHandlers(channel: ServerChannel): () => void {
    const usageViews = createTaskUsageViewService({
        listTasks: () => GlobalState.getInstance().taskManagerState.tasks,
        // 排行榜只读任务名与可见性：用 peekTask 避免为 30 个任务加载整份历史（单个可达几十 MB）
        getTask: (taskId) => GlobalState.getInstance().taskManagerState.peekTask(taskId),
        isDeveloperMode: isDeveloperModeEnabled,
        isTaskVisible: isTaskVisibleForDeveloperMode
    });

    const registeredChannels: string[] = [];
    const register = (name: string, handler: ChannelInvokeHandler) => {
        channel.handle(name, handler as ChannelHandler);
        registeredChannels.push(name);
    };

    register('usage:getDashboardSummary', async (_event, params?: { rankPeriod?: RankPeriod }) => {
        try {
            return { status: 'ok', data: await usageViews.getDashboardSummary(params) };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });

    register('usage:getRankings', async (_event, params?: { rankPeriod?: RankPeriod }) => {
        try {
            return { status: 'ok', data: await usageViews.getRankings(params) };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });

    return () => {
        for (const name of registeredChannels) {
            channel.removeHandler(name);
        }
    };
}
