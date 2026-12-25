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

import type { ServerChannel } from '../../../utils/channel.js';
import type { PermissionPromptProvider } from '../../aikernel/security/permission.js';
import {
    registerAgentGateHandlers,
    registerFeaturesHandlers,
    registerMemoryHandlers,
    registerModeHandlers,
    registerRendererLogHandler,
    registerSettingHandlers,
    registerSharedApplicationRegistryHandlers,
    registerSkillBlacklistHandlers,
    registerTaskManagerHandlers,
    registerUsageHandlers,
    registerWorkspaceHandlers,
    rendererSettingsSnapshot
} from '../index.js';
import { registerWebApplicationRegistryExtras } from './application-registry.js';
import { registerWebExportHandlers } from './export.js';
import { registerWebFileWatchHandlers } from './file-watch.js';
import { registerWebNotificationHandlers } from './notification.js';
import { registerWebSettingExtras } from './setting.js';
import { registerWebTaskSubscriptionHandlers } from './task-subscriptions.js';

export { createWebInteractionRuntime, type WebInteractionRuntime } from './interaction.js';
export { registerWebUploadRoutes, type WebUploadRoutesOptions } from './uploads.js';

export interface WebHandlersOptions {
    getPermissionPromptProvider: () => PermissionPromptProvider;
    getWorkspace?: () => string;
}

export function registerWebHandlers(channel: ServerChannel, options: WebHandlersOptions): () => void {
    let currentModeId: string | null = null;
    const taskSubscriptions = registerWebTaskSubscriptionHandlers(channel);

    const disposers = [
        registerRendererLogHandler(channel),
        registerSettingHandlers(channel),
        registerWebSettingExtras(channel),
        registerFeaturesHandlers(channel, {
            onExperimentalFeaturesChanged: () => channel.broadcast('setting:changed', rendererSettingsSnapshot())
        }),
        registerWorkspaceHandlers(channel),
        registerModeHandlers(channel, {
            getCurrentModeId: () => currentModeId,
            setCurrentModeId: (modeId) => {
                currentModeId = modeId;
            },
            getPermissionPromptProvider: options.getPermissionPromptProvider,
            getWorkspace: options.getWorkspace
        }),
        registerTaskManagerHandlers(channel, {
            getCurrentModeId: () => currentModeId,
            getPermissionPromptProvider: options.getPermissionPromptProvider,
            resolveLegacyFavoritesOrigin: () => 'web:',
            renewTaskViewHeartbeat: (task, event, subscriptionId) =>
                taskSubscriptions.renewTaskViewHeartbeat(task, event.senderId, subscriptionId)
        }),
        taskSubscriptions.dispose,
        registerWebFileWatchHandlers(channel),
        registerWebNotificationHandlers(channel),
        registerWebExportHandlers(channel),
        registerSharedApplicationRegistryHandlers(channel),
        registerWebApplicationRegistryExtras(channel),
        registerMemoryHandlers(channel),
        registerUsageHandlers(channel),
        registerSkillBlacklistHandlers(channel),
        registerAgentGateHandlers(channel)
    ];

    let disposed = false;
    return () => {
        if (disposed) return;
        disposed = true;
        for (const dispose of disposers.reverse()) {
            try {
                dispose();
            } catch (error) {
                console.error('[web-handlers] disposer failed', error);
            }
        }
    };
}
