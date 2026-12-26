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

import { escapeHtml } from '../../common/utils/escape.js';
import type { ClientChannel } from '../../utils/channel.js';
import { createIpcChannelDispatcher } from '../ipcChannelDispatcher.js';
import { createRendererTranslator } from '../locale.js';
import { PermissionPendingStore } from '../permissionPendingStore.js';
import { createSettingChangedDispatcher } from '../settingChangedSubscription.js';
import { createTaskListUpdateSubscription } from '../taskListSubscription.js';
import type { ResolvedTheme, ThemeAppearance, ThemePreference } from '../theme/theme-manager.js';
import type {
    ChannelEnvelope,
    RendererBridgeEnv,
    RendererBridgePlatformDeps,
    WebUnsupportedFeatureKey
} from './types.js';
import {
    WEB_DOWNLOAD_PREFIX,
    openWebDirectoryPicker,
    pickBrowserFiles,
    readBrowserClipboardText,
    sanitizeDownloadFilename,
    showFallbackWebToast,
    triggerBrowserDownload,
    uploadBrowserFiles,
    writeBrowserClipboardText
} from './web-helpers.js';

const THEME_PREFERENCE_KEY = 'opendesk-theme-preference';
const THEME_EFFECTIVE_KEY = 'opendesk-theme-effective';
const WEB_UNSUPPORTED_COOLDOWN_MS = 2500;

function safeStorageGet(key: string): string | null {
    try {
        return globalThis.localStorage?.getItem(key) ?? null;
    } catch {
        return null;
    }
}

function safeStorageSet(key: string, value: string): void {
    try {
        globalThis.localStorage?.setItem(key, value);
    } catch {
        // ignore storage failures in restricted contexts
    }
}

function isSystemDark(): boolean {
    try {
        return Boolean(globalThis.window?.matchMedia?.('(prefers-color-scheme: dark)').matches);
    } catch {
        return false;
    }
}

function normalizeThemePreference(raw: unknown): ThemePreference {
    return raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'system';
}

function resolveTheme(preference: ThemePreference): ResolvedTheme {
    const systemDark = isSystemDark();
    const effective: ThemeAppearance = preference === 'system' ? (systemDark ? 'dark' : 'light') : preference;
    return { preference, effective, systemDark };
}

async function invokeOk<T = unknown>(channel: ClientChannel, channelName: string, ...args: unknown[]): Promise<T> {
    const result = await channel.invoke<ChannelEnvelope<T>>(channelName, ...args);
    if (!result || result.status !== 'ok') {
        const err = new Error(result?.message || `Channel request failed: ${channelName}`) as Error & { code?: string };
        if (result?.code) {
            err.code = result.code;
        }
        throw err;
    }
    return result.data as T;
}

export function createRendererBridge(
    channel: ClientChannel,
    env: RendererBridgeEnv,
    deps: RendererBridgePlatformDeps = {}
): Record<string, unknown> {
    const openWindow =
        deps.openWindow ??
        ((url: string, target = '_blank', features = 'noopener') => globalThis.window?.open?.(url, target, features));
    const pickFiles = deps.pickFiles ?? pickBrowserFiles;
    const uploadFiles = deps.uploadFiles ?? uploadBrowserFiles;
    const downloadFile = deps.downloadFile ?? triggerBrowserDownload;
    const pickDirectory = deps.pickDirectory ?? openWebDirectoryPicker;
    const clipboard = deps.clipboard ?? {
        readText: readBrowserClipboardText,
        writeText: writeBrowserClipboardText
    };
    const now = deps.now ?? (() => Date.now());
    const showFallbackToast = deps.showFallbackToast ?? showFallbackWebToast;

    const settingChangedDispatcher = createSettingChangedDispatcher(channel);
    const featuresChangedDispatcher = createIpcChannelDispatcher(channel, 'features:changed');
    const appListChangedDispatcher = createIpcChannelDispatcher(channel, 'applicationRegistry:changed');
    const modeChangedDispatcher = createIpcChannelDispatcher(channel, 'mode:changed');
    const taskModeChangedDispatcher = createIpcChannelDispatcher(channel, 'mode:taskModeChanged');
    const notificationDispatcher = createIpcChannelDispatcher(channel, 'notification:notificationReceived');

    let currentLocaleSetting: { locale?: string; resolved_locale?: string } | undefined;
    let lastFontPreset: string | undefined;
    const fontPresetListeners = new Set<(preset: string) => void>();
    settingChangedDispatcher.subscribe((data) => {
        if (data && typeof data === 'object') {
            const settingObj = data as {
                locale?: string;
                resolved_locale?: string;
                gui_config?: { font_preset?: unknown };
            };
            currentLocaleSetting = settingObj;
            if (settingObj.gui_config && 'font_preset' in settingObj.gui_config) {
                const rawPreset = settingObj.gui_config.font_preset;
                const nextPreset = typeof rawPreset === 'string' && rawPreset ? rawPreset : 'default';
                if (nextPreset !== lastFontPreset) {
                    lastFontPreset = nextPreset;
                    for (const listener of [...fontPresetListeners]) {
                        try {
                            listener(nextPreset);
                        } catch (error) {
                            console.error('font preset listener failed', error);
                        }
                    }
                }
            }
        }
    });

    const localNotificationListeners = new Set<(...args: unknown[]) => void>();
    const lastUnsupportedNoticeAt = new Map<string, number>();

    const formatUnsupportedTexts = (featureKey: WebUnsupportedFeatureKey = 'generic') => {
        const translator = createRendererTranslator(currentLocaleSetting);
        const source = translator('web.unsupported.source');
        const title = translator('web.unsupported.title');
        const feature = translator(`web.unsupported.feature.${featureKey}`);
        const message = translator('web.unsupported.message', { feature });
        return { source, title, message };
    };

    const notifyWebUnsupported = (featureKey: WebUnsupportedFeatureKey = 'generic'): void => {
        const currentTime = now();
        const previous = lastUnsupportedNoticeAt.get(featureKey);
        if (previous !== undefined && currentTime - previous < WEB_UNSUPPORTED_COOLDOWN_MS) {
            return;
        }
        lastUnsupportedNoticeAt.set(featureKey, currentTime);

        const { source, title, message } = formatUnsupportedTexts(featureKey);
        if (localNotificationListeners.size > 0) {
            const safeSource = escapeHtml(source);
            const safeTitle = escapeHtml(title);
            const safeMessage = escapeHtml(message);
            for (const listener of [...localNotificationListeners]) {
                try {
                    listener('warning', safeSource, safeTitle, safeMessage);
                } catch (error) {
                    console.error('local notification listener failed', error);
                }
            }
            return;
        }
        showFallbackToast(title, message);
    };

    const taskViewHeartbeats = new Map<string, string>();
    let taskViewHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
    const clearTaskViewHeartbeatTimer = () => {
        if (taskViewHeartbeatTimer !== null) {
            globalThis.clearInterval(taskViewHeartbeatTimer);
            taskViewHeartbeatTimer = null;
        }
    };

    const taskListUpdateSubscriptions = new Map<string, (_event: unknown, ...args: unknown[]) => void>();
    const unsubscribeTaskListUpdate = (subscriptionId: string) => {
        const listener = taskListUpdateSubscriptions.get(subscriptionId);
        if (!listener) return;
        channel.removeListener('taskManager:taskListUpdate', listener);
        taskListUpdateSubscriptions.delete(subscriptionId);
        channel.send('taskManager:unsubscribeTaskListUpdate', subscriptionId);
    };

    if (typeof globalThis.window?.addEventListener === 'function') {
        globalThis.window.addEventListener('beforeunload', () => {
            taskViewHeartbeats.clear();
            clearTaskViewHeartbeatTimer();
            for (const subscriptionId of [...taskListUpdateSubscriptions.keys()]) {
                unsubscribeTaskListUpdate(subscriptionId);
            }
        });
    }

    let localePackSnapshot: unknown = null;
    const localePackListeners = new Set<(snapshot: unknown) => void>();
    const dispatchLocalePackSnapshot = (snapshot: unknown) => {
        localePackSnapshot = snapshot;
        for (const listener of [...localePackListeners]) {
            try {
                listener(snapshot);
            } catch (error) {
                console.error('locale pack listener failed', error);
            }
        }
    };

    channel
        .invoke<ChannelEnvelope>('locale:getLocalePacks')
        .then((result) => {
            if (result?.status === 'ok') {
                dispatchLocalePackSnapshot(result.data ?? null);
            }
        })
        .catch(() => {
            // initial snapshot stays null until connected or available
        });
    channel.on('locale:packsChanged', (_event, snapshot) => {
        dispatchLocalePackSnapshot(snapshot);
    });

    let currentThemePreference = normalizeThemePreference(safeStorageGet(THEME_PREFERENCE_KEY));
    const themeListeners = new Set<(resolved: ResolvedTheme) => void>();
    const notifyThemeListeners = (resolved: ResolvedTheme) => {
        safeStorageSet(THEME_EFFECTIVE_KEY, resolved.effective);
        for (const listener of [...themeListeners]) {
            try {
                listener(resolved);
            } catch (error) {
                console.error('theme listener failed', error);
            }
        }
    };

    try {
        const mediaQuery = globalThis.window?.matchMedia?.('(prefers-color-scheme: dark)');
        mediaQuery?.addEventListener?.('change', () => {
            if (currentThemePreference === 'system') {
                notifyThemeListeners(resolveTheme(currentThemePreference));
            }
        });
    } catch {
        // matchMedia unavailable in non-DOM test environments
    }

    const invokeSaveSettingObject = async (settingObject: unknown, name = 'setting:saveSettingObject') => {
        const result = await channel.invoke<ChannelEnvelope>(name, settingObject);
        if (!result || result.status !== 'ok') {
            throw new Error(result?.message || 'saving setting object failed');
        }
        return result;
    };

    const settingAPI = {
        registerCommandCallback: (command: string, callback: (...args: unknown[]) => void) => {
            const channelName = `command:${command}`;
            const listener = (_event: unknown, ...args: unknown[]) => callback(...args);
            channel.on(channelName, listener);
            return () => channel.removeListener(channelName, listener);
        },
        loadSettingSchema: () => invokeOk(channel, 'setting:loadSettingSchema'),
        listShells: () => channel.invoke('setting:listShells'),
        loadSettingObject: async (view?: 'stored') => {
            const data = await invokeOk(channel, 'setting:loadSettingObject', view);
            if (!view && data && typeof data === 'object') {
                currentLocaleSetting = data as { locale?: string; resolved_locale?: string };
            }
            return data;
        },
        saveSettingObject: async (settingObject: unknown) => {
            const data = (await invokeSaveSettingObject(settingObject)).data;
            if (data && typeof data === 'object') {
                currentLocaleSetting = data as { locale?: string; resolved_locale?: string };
            }
            return data;
        },
        saveSettingObjectDetailed: async (settingObject: unknown) => {
            const result = await invokeSaveSettingObject(settingObject);
            if (result.data && typeof result.data === 'object') {
                currentLocaleSetting = result.data as { locale?: string; resolved_locale?: string };
            }
            return {
                data: result.data,
                sideEffectFailures: Array.isArray(result.sideEffectFailures) ? result.sideEffectFailures : []
            };
        },
        updateModelSettings: (change: unknown) => invokeSaveSettingObject(change, 'setting:updateModelSettings'),
        completeAgentMigration: (options: { skills?: boolean } = {}) =>
            invokeOk(channel, 'setting:completeAgentMigration', options),
        onSettingChanged: (callback: (settingObject: unknown) => void) => settingChangedDispatcher.subscribe(callback),
        isFullscreen: async () => false,
        setFullscreen: async () => {
            notifyWebUnsupported('fullscreen');
            return false;
        },
        openDevTools: async () => {
            notifyWebUnsupported('openDevTools');
        },
        openConfigDirectory: async () => {
            notifyWebUnsupported('openConfigDirectory');
        },
        openLogWindow: async () => {
            openWindow('/logs', '_blank', 'noopener');
            return { status: 'ok' };
        },
        getLogContent: () => invokeOk(channel, 'setting:getLogContent'),
        getLogEntries: (options?: unknown) => invokeOk(channel, 'setting:getLogEntries', options),
        submitFeedback: (submission: unknown) => channel.invoke('feedback:submit', submission),
        exportLogEntries: async (options?: unknown) => {
            const data = await invokeOk<{
                canceled?: boolean;
                filename?: string;
                content?: string;
                mimeType?: string;
            }>(channel, 'setting:exportLogEntries', options);
            if (data && !data.canceled && typeof data.content === 'string') {
                downloadFile(
                    data.filename || 'opendesk-logs.txt',
                    data.content,
                    data.mimeType || 'text/plain;charset=utf-8'
                );
            }
            return data;
        },
        subscribeLogContentUpdate: () => () => {},
        closeMainWindow: async () => undefined,
        minimizeMainWindow: async () => undefined,
        maximizeMainWindow: async () => undefined,
        isMaximized: async () => false,
        isFullScreen: async () => false,
        onMaximizeStateChanged: () => () => {},
        getProviderTemplates: () => invokeOk(channel, 'setting:getProviderTemplates'),
        openExternal: async (url: string) => {
            const parsed = new URL(String(url));
            if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
                throw new Error('invalid_protocol');
            }
            openWindow(parsed.toString(), '_blank', 'noopener');
        },
        listModelAuthProviders: () => invokeOk(channel, 'modelauth:listProviders'),
        startModelAuthLogin: (providerId: string, methodId: string) =>
            invokeOk(channel, 'modelauth:startLogin', providerId, methodId),
        pollModelAuthLogin: (flowId: string) => invokeOk(channel, 'modelauth:pollLogin', flowId),
        cancelModelAuthLogin: (flowId: string) => invokeOk(channel, 'modelauth:cancelLogin', flowId),
        logoutModelAuthProvider: (providerId: string) => invokeOk(channel, 'modelauth:logout', providerId),
        getGatewayHostOptions: () => invokeOk(channel, 'setting:getGatewayHostOptions'),
        verifyModel: (params: unknown) => invokeOk(channel, 'setting:verifyModel', params),
        fetchProviderModels: (params: unknown) => invokeOk(channel, 'setting:fetchProviderModels', params),
        getVersion: () => invokeOk(channel, 'setting:getAppVersion'),
        getBuildTime: () => invokeOk(channel, 'setting:getBuildTime'),
        estimateContextSize: async (modelName: string) => {
            const result = await channel.invoke<ChannelEnvelope<number>>('setting:estimateContextSize', modelName);
            return result?.status === 'ok' ? (result.data ?? 0) : 0;
        },
        estimateMaxOutputTokens: async (modelName: string) => {
            const result = await channel.invoke<ChannelEnvelope<number>>('setting:estimateMaxOutputTokens', modelName);
            return result?.status === 'ok' ? (result.data ?? 0) : 0;
        },
        checkVisionSupport: (models: unknown) => channel.invoke('model:checkVisionSupport', models),
        checkReasoningEfforts: (models: unknown) => channel.invoke('model:checkReasoningEfforts', models)
    };

    // WebSocket 的 JSON 编码会把数组里的 undefined 变成 null。保留缺省和显式 false 的区别。
    const optionalFlag = (value?: boolean) => (value === undefined ? [] : [value]);
    const taskManagerAPI = {
        createTask: async (modeIdOrOptions?: unknown, maybeOptions?: Record<string, unknown>) => {
            const options =
                modeIdOrOptions && typeof modeIdOrOptions === 'object'
                    ? modeIdOrOptions
                    : { ...(maybeOptions || {}), modeId: modeIdOrOptions };
            return invokeOk(channel, 'taskManager:createTask', options);
        },
        removeTask: (taskId: string, includeRemovedIds = false, expectedArchived?: boolean) =>
            invokeOk(channel, 'taskManager:removeTask', taskId, includeRemovedIds, ...optionalFlag(expectedArchived)),
        releaseTaskMemory: async (taskId: string) => {
            const result = await channel.invoke<ChannelEnvelope>('taskManager:releaseTaskMemory', taskId);
            if (result?.status !== 'ok') return undefined;
            return result.data;
        },
        forkTask: (taskId: string, upToMessageId?: string) =>
            invokeOk(channel, 'taskManager:forkTask', taskId, upToMessageId),
        compactTask: (taskId: string) => invokeOk(channel, 'taskManager:compactTask', taskId),
        renameTask: (taskId: string, newName: string) => invokeOk(channel, 'taskManager:renameTask', taskId, newName),
        subscribeTaskMembership: (callback: (membership: unknown) => void) => {
            const listener = (_event: unknown, membership: unknown) => callback(membership);
            channel.on('taskManager:membershipChanged', listener);
            return () => channel.removeListener('taskManager:membershipChanged', listener);
        },
        getTaskView: () => invokeOk(channel, 'taskManager:getTaskView'),
        archiveWorkspaceTasks: (workspace: string, ids: string[]) =>
            invokeOk(channel, 'taskManager:archiveWorkspaceTasks', workspace, ids),
        saveCollapsedGroups: (collapsedWorkspaceGroups: string[] | undefined, collapsedPinned: boolean) =>
            invokeOk(channel, 'taskManager:saveCollapsedGroups', {
                collapsed_workspace_groups: collapsedWorkspaceGroups,
                collapsed_pinned: collapsedPinned
            }),
        saveDefaultView: (view: 'time' | 'workspace') => invokeOk(channel, 'taskManager:saveDefaultView', view),
        toggleFavoriteTask: (taskId: string, desired?: boolean) =>
            invokeOk(channel, 'taskManager:toggleFavoriteTask', taskId, ...optionalFlag(desired)),
        toggleArchiveTask: (taskId: string, desired?: boolean) =>
            invokeOk(channel, 'taskManager:toggleArchiveTask', taskId, ...optionalFlag(desired)),
        migrateLegacyFavorites: (taskIds: string[]) => invokeOk(channel, 'taskManager:migrateLegacyFavorites', taskIds),
        updateTaskWorkspace: (taskId: string, newWorkspace: string) =>
            invokeOk(channel, 'taskManager:updateTaskWorkspace', taskId, newWorkspace),
        clearAllTasks: () => invokeOk(channel, 'taskManager:clearAllTasks'),
        stopTask: (taskId: string) => invokeOk(channel, 'taskManager:stopTask', taskId),
        interruptForNewMessage: (taskId: string) => invokeOk(channel, 'taskManager:interruptForNewMessage', taskId),
        triggerTaskReview: (taskId: string) => invokeOk(channel, 'taskManager:triggerTaskReview', taskId),
        setTaskModel: (taskId: string, modelAlias: string, reasoningEffort?: string) =>
            invokeOk(channel, 'taskManager:setTaskModel', taskId, modelAlias, reasoningEffort),
        skipRetryDelay: (taskId: string) => invokeOk(channel, 'taskManager:skipRetryDelay', taskId),
        getFullTask: (taskId: string, subscriptionId?: string | null) =>
            invokeOk(channel, 'taskManager:getFullTask', taskId, subscriptionId),
        renewTaskViewMemory: (taskId: string, subscriptionId?: string | null) =>
            channel.invoke('taskManager:renewTaskViewMemory', taskId, subscriptionId),
        setTaskDraftPresence: (taskId: string, present: boolean, scope: 'main' | 'application') =>
            channel.invoke('taskManager:setTaskDraftPresence', taskId, present, scope),
        reconcileTaskDrafts: (taskIds: string[], scope: 'main' | 'application') =>
            channel.invoke('taskManager:reconcileTaskDrafts', taskIds, scope),
        getTaskInfo: (taskId: string) => invokeOk(channel, 'taskManager:getTaskInfo', taskId),
        getContextDiagnostics: (taskId: string) => invokeOk(channel, 'taskManager:getContextDiagnostics', taskId),
        getTaskTodos: (taskId: string) => invokeOk(channel, 'taskManager:getTaskTodos', taskId),
        getGoalStatus: (taskId: string) => invokeOk(channel, 'taskManager:getGoalStatus', taskId),
        createGoal: (taskId: string, objective: unknown) =>
            invokeOk(channel, 'taskManager:createGoal', taskId, objective),
        editGoal: (taskId: string, objective: unknown, options?: unknown) =>
            invokeOk(channel, 'taskManager:editGoal', taskId, objective, options),
        addGoalSupplement: (taskId: string, details: unknown) =>
            invokeOk(channel, 'taskManager:addGoalSupplement', taskId, details),
        pauseGoal: (taskId: string) => invokeOk(channel, 'taskManager:pauseGoal', taskId),
        resumeGoal: (taskId: string) => invokeOk(channel, 'taskManager:resumeGoal', taskId),
        clearGoal: (taskId: string) => invokeOk(channel, 'taskManager:clearGoal', taskId),
        subscribeTaskUpdate: async (
            taskId: string,
            callback: (...args: unknown[]) => void,
            fromTaskView = false,
            heartbeatFromThisFrame = true
        ) => {
            const subscriptionId = await invokeOk<string>(
                channel,
                'taskManager:subscribeTaskUpdate',
                taskId,
                fromTaskView
            );
            channel.on(`taskManager:taskUpdate:${subscriptionId}`, (_event, ...args) => {
                callback(...args);
            });
            if (fromTaskView === true && heartbeatFromThisFrame) {
                taskViewHeartbeats.set(subscriptionId, taskId);
                taskViewHeartbeatTimer ??= globalThis.setInterval(() => {
                    channel.send('taskManager:taskViewHeartbeat', [...taskViewHeartbeats]);
                }, 60_000);
            }
            return subscriptionId;
        },
        unsubscribeTaskUpdate: async (taskId: string, subscriptionId: string) => {
            if (taskViewHeartbeats.delete(subscriptionId) && taskViewHeartbeats.size === 0) {
                clearTaskViewHeartbeatTimer();
            }
            channel.removeAllListeners(`taskManager:taskUpdate:${subscriptionId}`);
            await invokeOk(channel, 'taskManager:unsubscribeTaskUpdate', taskId, subscriptionId);
        },
        getTaskList: () => invokeOk<unknown[]>(channel, 'taskManager:getTaskList'),
        searchTasks: (query: string, limit?: number) => invokeOk(channel, 'taskManager:searchTasks', query, limit),
        subscribeSearchUpdates: () => () => {},
        subscribeTaskListUpdate: async (callback: (...args: unknown[]) => void) => {
            const { subscriptionId, listener } = await createTaskListUpdateSubscription(channel, callback);
            taskListUpdateSubscriptions.set(subscriptionId, listener);
            return () => unsubscribeTaskListUpdate(subscriptionId);
        },
        attachToolset: async () => undefined,
        listFrontendTailCardSections: (taskId: string) =>
            invokeOk(channel, 'taskManager:listFrontendTailCardSections', taskId),
        setFrontendTailCardSection: (taskId: string, id: string, content: string) =>
            invokeOk(channel, 'taskManager:setFrontendTailCardSection', taskId, id, content),
        removeFrontendTailCardSection: (taskId: string, id: string) =>
            invokeOk(channel, 'taskManager:removeFrontendTailCardSection', taskId, id),
        setSystemPrompt: (taskId: string, prompt: string) =>
            channel.invoke('taskManager:setSystemPrompt', taskId, prompt),
        getAttachmentFileSupport: () => invokeOk(channel, 'taskManager:getAttachmentFileSupport'),
        steerMessage: (taskId: string, details: unknown) => channel.invoke('taskManager:steerMessage', taskId, details),
        removeReturnedInput: (taskId: string, inputId: string) =>
            invokeOk(channel, 'taskManager:removeReturnedInput', taskId, inputId),
        removePendingUserInput: (taskId: string, inputId: string) =>
            invokeOk(channel, 'taskManager:removePendingUserInput', taskId, inputId),
        movePendingUserInputToFront: (taskId: string, inputId: string) =>
            invokeOk(channel, 'taskManager:movePendingUserInputToFront', taskId, inputId),
        submitMessage: (taskId: string, message: unknown) =>
            invokeOk(channel, 'taskManager:submitMessage', taskId, message),
        submitMessageResult: (taskId: string, message: unknown) =>
            channel.invoke('taskManager:submitMessage', taskId, message),
        continueFromMessage: (taskId: string, messageId: string) =>
            invokeOk(channel, 'taskManager:continueFromMessage', taskId, messageId),
        log: (level: string, message: unknown) => {
            const safeLevel = ['debug', 'info', 'warn', 'error'].includes(level) ? level : 'info';
            channel.send('renderer:log', safeLevel, String(message ?? ''));
        },
        rewindToUserMessage: (taskId: string, messageId: string, options = {}) =>
            invokeOk(channel, 'taskManager:rewindToUserMessage', taskId, messageId, options),
        exportTaskToHtml: (taskId: string) => invokeOk(channel, 'taskManager:exportTaskToHtml', taskId),
        exportTask: async (taskId: string, filePath?: string) => {
            const data = await invokeOk<{ filename: string; content: string; mimeType?: string }>(
                channel,
                'taskManager:exportTask',
                taskId,
                filePath
            );
            downloadFile(data.filename, data.content, data.mimeType || 'text/html;charset=utf-8');
            return data.filename;
        },
        saveExportHtml: async (filePath: string, html: string, fontUrls: string[] = []) => {
            const data = await invokeOk<{ filename: string; content: string; mimeType?: string }>(
                channel,
                'taskManager:saveExportHtml',
                filePath,
                html,
                fontUrls
            );
            downloadFile(data.filename, data.content, data.mimeType || 'text/html;charset=utf-8');
            return data.filename;
        },
        exportTaskJson: async (taskId: string, filePath?: string) => {
            const data = await invokeOk<{ filename: string; content: string; mimeType?: string }>(
                channel,
                'taskManager:exportTaskJson',
                taskId,
                filePath
            );
            downloadFile(data.filename, data.content, data.mimeType || 'application/json;charset=utf-8');
            return data.filename;
        },
        readExternalizedImage: (taskId: string, relativePath: string) =>
            invokeOk(channel, 'taskManager:readExternalizedImage', taskId, relativePath),
        getSessionMemory: async (taskId: string) => {
            const result = await channel.invoke<ChannelEnvelope>('taskManager:getSessionMemory', taskId);
            return result?.status === 'ok' ? result.data : null;
        },
        getTaskChanges: async (taskId: string) => {
            const result = await channel.invoke<ChannelEnvelope>('taskManager:getTaskChanges', taskId);
            return result?.status === 'ok' ? result.data : null;
        },
        getModelContextSize: (modelAlias: string) => invokeOk(channel, 'taskManager:getModelContextSize', modelAlias)
    };

    const modeAPI = {
        getSupportedModes: () => invokeOk(channel, 'mode:getSupportedModes'),
        setCurrentMode: (modeId: string) => invokeOk(channel, 'mode:setCurrentMode', modeId),
        setTaskMode: (taskId: string, modeId: string) => invokeOk(channel, 'mode:setTaskMode', taskId, modeId),
        getWorkspaceDefaultMode: (workspace?: string) => invokeOk(channel, 'mode:getWorkspaceDefaultMode', workspace),
        onModeChanged: (callback: (modeId: unknown) => void) => modeChangedDispatcher.subscribe(callback),
        onTaskModeChanged: (callback: (taskId: unknown, modeId: unknown) => void) =>
            taskModeChangedDispatcher.subscribe(callback)
    };

    const featuresAPI = {
        getState: () => invokeOk(channel, 'features:getState'),
        onChanged: (callback: (state: unknown) => void) => featuresChangedDispatcher.subscribe(callback)
    };

    const localeAPI = {
        getLocalePacks: () => localePackSnapshot,
        onLocalePacksChanged: (callback: (snapshot: unknown) => void) => {
            localePackListeners.add(callback);
            return () => localePackListeners.delete(callback);
        }
    };

    const themeAPI = {
        getResolvedTheme: async () => {
            const resolved = resolveTheme(currentThemePreference);
            safeStorageSet(THEME_EFFECTIVE_KEY, resolved.effective);
            return { status: 'ok', data: resolved };
        },
        setPreference: async (preference: string) => {
            currentThemePreference = normalizeThemePreference(preference);
            safeStorageSet(THEME_PREFERENCE_KEY, currentThemePreference);
            const resolved = resolveTheme(currentThemePreference);
            notifyThemeListeners(resolved);
            return { status: 'ok', data: resolved };
        },
        onThemeChanged: (callback: (resolved: ResolvedTheme) => void) => {
            themeListeners.add(callback);
            return () => themeListeners.delete(callback);
        },
        getFontPreset: async () => {
            try {
                const settings = (await settingAPI.loadSettingObject()) as {
                    gui_config?: { font_preset?: string };
                };
                return { status: 'ok', data: settings?.gui_config?.font_preset || 'default' };
            } catch {
                return { status: 'ok', data: 'default' };
            }
        },
        onFontPresetChanged: (callback: (preset: string) => void) => {
            fontPresetListeners.add(callback);
            return () => fontPresetListeners.delete(callback);
        }
    };

    const workspaceAPI = {
        getEffectiveWorkspace: () => invokeOk(channel, 'workspace:getEffectiveWorkspace'),
        openWorkspaceDirectory: async () => {
            notifyWebUnsupported('openWorkspaceDirectory');
        },
        selectWorkspaceDirectory: async () => {
            const selected = await pickDirectory();
            if (!selected) return null;
            return invokeOk(channel, 'workspace:setWorkspaceDirectory', selected);
        },
        pickDirectoryDialog: (defaultPath?: string) => pickDirectory(defaultPath),
        copyWorkspacePath: async () => {
            const workspacePath = await invokeOk<string>(channel, 'workspace:getEffectiveWorkspace');
            await clipboard.writeText(workspacePath);
        },
        setWorkspaceDirectory: (selectedPath: string) =>
            invokeOk(channel, 'workspace:setWorkspaceDirectory', selectedPath),
        getRecentWorkspaces: () => invokeOk(channel, 'workspace:getRecentWorkspaces'),
        removeRecentWorkspace: (workspacePath: string) =>
            invokeOk(channel, 'workspace:removeRecentWorkspace', workspacePath),
        listDrives: () => invokeOk(channel, 'workspace:listDrives'),
        listDirectory: (dirPath: string, opts?: unknown) => invokeOk(channel, 'workspace:listDirectory', dirPath, opts),
        renameEntry: (oldPath: string, newName: string) => invokeOk(channel, 'workspace:renameEntry', oldPath, newName),
        createDirectory: (parentPath: string, dirName: string) =>
            invokeOk(channel, 'workspace:createDirectory', parentPath, dirName),
        deleteEntry: (entryPath: string) => invokeOk(channel, 'workspace:deleteEntry', entryPath)
    };

    const watchPath = async (filePath: string, callback: (change?: unknown) => void, directory = false) => {
        const id = globalThis.crypto.randomUUID();
        const listener = (_event: unknown, watchId: unknown, change: unknown) => {
            if (watchId === id) {
                callback(change);
            }
        };
        const dispose = () => {
            channel.removeListener('fs:fileChanged', listener);
            channel.send('fs:unwatchFile', id);
        };
        channel.on('fs:fileChanged', listener);
        try {
            await channel.invoke('fs:watchFile', id, filePath, directory);
            return dispose;
        } catch (error) {
            dispose();
            throw error;
        }
    };

    const fsAPI = {
        fileExists: (filePath: string) => invokeOk(channel, 'fs:fileExists', filePath),
        getPathType: (filePath: string) => invokeOk(channel, 'fs:getPathType', filePath),
        listDirectory: (dirPath: string) => invokeOk(channel, 'fs:listDirectory', dirPath),
        getFileSize: (filePath: string) => invokeOk(channel, 'fs:getFileSize', filePath),
        readTextFile: (filePath: string, maxBytes?: number) => invokeOk(channel, 'fs:readTextFile', filePath, maxBytes),
        writeTextFile: async (filePath: string, content: string) => {
            if (typeof filePath === 'string' && filePath.startsWith(WEB_DOWNLOAD_PREFIX)) {
                downloadFile(filePath.slice(WEB_DOWNLOAD_PREFIX.length), content, 'text/plain;charset=utf-8');
                return true;
            }
            return invokeOk(channel, 'fs:writeTextFile', filePath, content);
        },
        resolveFilePath: (filePath: string) => invokeOk(channel, 'fs:resolveFilePath', filePath),
        selectFile: async () => {
            const files = await pickFiles({ multiple: true });
            if (files.length === 0) return [];
            return (await uploadFiles(files, { mode: 'files' })).filePaths;
        },
        selectDirectory: () => pickDirectory(),
        selectChatAttachments: async () => {
            const files = await pickFiles({ multiple: true });
            if (files.length === 0) {
                return { filePaths: [], images: [], failedImageNames: [] };
            }
            return uploadFiles(files, { mode: 'chat-attachments' });
        },
        getFilePath: () => '',
        openPath: async () => {
            notifyWebUnsupported('openPath');
        },
        showItemInFolder: async () => {
            notifyWebUnsupported('showItemInFolder');
        },
        openTrash: async () => {
            notifyWebUnsupported('openTrash');
        },
        trashItem: async () => {
            notifyWebUnsupported('trashItem');
        },
        saveFile: async (options?: { defaultPath?: string }) => ({
            canceled: false,
            filePath: WEB_DOWNLOAD_PREFIX + sanitizeDownloadFilename(options?.defaultPath, 'download.txt')
        }),
        searchFilesByKeyword: (keyword: string) =>
            invokeOk(channel, 'applicationRegistry:call', 'filemgr', 'searchFilesByKeyword', keyword),
        searchFilesByKeywordInPath: (keyword: string, basePath: string) =>
            invokeOk(channel, 'applicationRegistry:call', 'filemgr', 'searchFilesByKeywordInPath', keyword, basePath),
        searchIndexedFiles: (query: string, options = {}) =>
            invokeOk(channel, 'applicationRegistry:call', 'filemgr', 'searchIndexedFiles', query, options),
        watchFile: (filePath: string, callback: (change?: unknown) => void) => watchPath(filePath, callback),
        watchDirectory: (dirPath: string, callback: (change?: unknown) => void) => watchPath(dirPath, callback, true)
    };

    const createApplicationStreamCaller =
        (ipcName: 'applicationRegistry:streamCall' | 'applicationRegistry:streamCallMainWorld') =>
        async (
            bundleName: string,
            methodName: string,
            callback: (chunk: unknown) => void,
            ...args: unknown[]
        ): Promise<void> => {
            const result = (await channel.invoke(ipcName, bundleName, methodName, ...args)) as {
                status?: string;
                message?: string;
                requestId?: string;
            };
            if (!result || result.status !== 'ok' || typeof result.requestId !== 'string') {
                throw new Error(result?.message || `calling application stream failed: ${bundleName}.${methodName}`);
            }

            const streamChannel = `applicationRegistry:streamChunk:${result.requestId}`;
            return new Promise<void>((resolve, reject) => {
                const listener = (_event: unknown, chunk: unknown, error?: unknown) => {
                    if (chunk === undefined || error !== undefined) {
                        channel.removeListener(streamChannel, listener);
                        if (error) {
                            reject(new Error(String(error)));
                        } else {
                            resolve();
                        }
                        return;
                    }
                    try {
                        callback(chunk);
                    } catch (callbackError) {
                        console.error('stream callback error', callbackError);
                    }
                };
                channel.on(streamChannel, listener);
            });
        };

    const applicationRegistryAPI = {
        ensureFullyLoaded: (forTaskView = false) =>
            invokeOk(channel, 'applicationRegistry:ensureFullyLoaded', forTaskView),
        ensureApplicationLoaded: (bundleName: string) =>
            invokeOk(channel, 'applicationRegistry:ensureApplicationLoaded', bundleName),
        getApplicationGUIConfig: (bundleName: string) =>
            invokeOk(channel, 'applicationRegistry:getApplicationGUIConfig', bundleName),
        getApplicationList: () => invokeOk(channel, 'applicationRegistry:getApplicationList'),
        onApplicationListChanged: (callback: (apps: unknown) => void) => appListChangedDispatcher.subscribe(callback),
        call: (bundleName: string, methodName: string, ...args: unknown[]) =>
            invokeOk(channel, 'applicationRegistry:call', bundleName, methodName, ...args),
        callMainWorld: (bundleName: string, methodName: string, ...args: unknown[]) =>
            invokeOk(channel, 'applicationRegistry:callMainWorld', bundleName, methodName, ...args),
        streamCall: createApplicationStreamCaller('applicationRegistry:streamCall'),
        streamCallMainWorld: createApplicationStreamCaller('applicationRegistry:streamCallMainWorld'),
        subscribeEvent: async (bundleName: string, eventName: string, callback: (...args: unknown[]) => void) => {
            const eventChannel = `applicationRegistry:event:${eventName}`;
            const listener = (_event: unknown, ...args: unknown[]) => callback(...args);
            channel.on(eventChannel, listener);
            try {
                await invokeOk(channel, 'applicationRegistry:subscribe', bundleName, eventName);
            } catch (error) {
                channel.removeListener(eventChannel, listener);
                throw error;
            }
            return () => {
                channel.removeListener(eventChannel, listener);
                channel.invoke('applicationRegistry:unsubscribe', bundleName, eventName).catch(() => {});
            };
        },
        openInNewWindow: async (bundleName: string) => {
            if (typeof bundleName !== 'string' || !bundleName) return;
            openWindow(`/application?applicationBundleName=${encodeURIComponent(bundleName)}`, '_blank', 'noopener');
        }
    };

    const memoryAPI = {
        getUserPortrait: () => invokeOk(channel, 'memory:getUserPortrait'),
        listMemories: () => invokeOk(channel, 'memory:listMemories'),
        updateUserPortrait: (content: string) => invokeOk(channel, 'memory:updateUserPortrait', content),
        updateMemory: (uid: string, title: string, content: string) =>
            invokeOk(channel, 'memory:updateMemory', uid, title, content),
        removeMemory: (uid: string) => invokeOk(channel, 'memory:removeMemory', uid),
        cleanupMemories: () => invokeOk(channel, 'memory:cleanup')
    };

    const usageAPI = {
        getDashboardSummary: (params?: unknown) => invokeOk(channel, 'usage:getDashboardSummary', params),
        getRankings: (params?: unknown) => invokeOk(channel, 'usage:getRankings', params)
    };

    const permissionStore = new PermissionPendingStore();
    channel.on('permission:request', (_event, requestId, data) => {
        if (typeof requestId === 'string') {
            permissionStore.receiveRequest(requestId, data);
        }
    });
    channel.on('permission:dismiss', (_event, requestId) => {
        if (typeof requestId === 'string') {
            permissionStore.receiveDismiss(requestId);
        }
    });

    const askUserRequestCallbacks = new Set<(requestId: unknown, data: unknown) => void>();
    const askUserDismissCallbacks = new Set<(requestId: unknown) => void>();
    const askUserDeadlineCallbacks = new Set<(requestId: unknown, expiresAt: unknown) => void>();
    channel.on('askUser:request', (_event, requestId, data) => {
        for (const cb of [...askUserRequestCallbacks]) {
            cb(requestId, data);
        }
    });
    channel.on('askUser:dismiss', (_event, requestId) => {
        for (const cb of [...askUserDismissCallbacks]) {
            cb(requestId);
        }
    });
    channel.on('askUser:deadline', (_event, requestId, expiresAt) => {
        for (const cb of [...askUserDeadlineCallbacks]) {
            cb(requestId, expiresAt);
        }
    });

    const exitPlanRequestCallbacks = new Set<(requestId: unknown, data: unknown) => void>();
    const exitPlanDismissCallbacks = new Set<(requestId: unknown) => void>();
    channel.on('exitPlanMode:request', (_event, requestId, data) => {
        for (const cb of [...exitPlanRequestCallbacks]) {
            cb(requestId, data);
        }
    });
    channel.on('exitPlanMode:dismiss', (_event, requestId) => {
        for (const cb of [...exitPlanDismissCallbacks]) {
            cb(requestId);
        }
    });

    const skillBlacklistCallbacks = new Set<(data: unknown) => void>();
    channel.on('skill:blacklistPrompt', (_event, data) => {
        for (const cb of [...skillBlacklistCallbacks]) {
            cb(data);
        }
    });

    return {
        systemInfo: { ...env },
        childFrameClipboard: {
            readText: () => clipboard.readText(),
            writeText: (text: string) => {
                if (typeof text !== 'string') return Promise.resolve();
                return clipboard.writeText(text);
            }
        },
        settingAPI,
        taskManagerAPI,
        modeAPI,
        featuresAPI,
        localeAPI,
        themeAPI,
        workspaceAPI,
        fsAPI,
        applicationRegistryAPI,
        memoryAPI,
        usageAPI,
        accountAPI: {
            isSetupComplete: async () => true,
            getStatus: async () => ({ signedIn: false }),
            startLogin: async () => {
                notifyWebUnsupported('account');
                return null;
            }
        },
        updateAPI: {
            getState: async () => ({ status: 'unsupported' }),
            check: async () => {
                notifyWebUnsupported('update');
                return null;
            },
            download: async () => {
                notifyWebUnsupported('update');
                return null;
            },
            restart: async () => {
                notifyWebUnsupported('update');
                return false;
            },
            applyManual: async () => {
                notifyWebUnsupported('update');
                return false;
            },
            getPendingReleaseNotes: async () => undefined,
            dismissReleaseNotes: async () => false,
            getReleaseNotes: async () => undefined,
            onStateChanged: () => () => {}
        },
        settingErrorAPI: {
            onSettingLoadError: () => {},
            offSettingLoadError: () => {}
        },
        notificationAPI: {
            sendNotification: (...args: unknown[]) => invokeOk(channel, 'notification:sendNotification', ...args),
            subscribeNotification: async (callback: (...args: unknown[]) => void) => {
                localNotificationListeners.add(callback);
                const unsubscribeRemote = notificationDispatcher.subscribe((...args: unknown[]) => callback(...args));
                try {
                    await invokeOk(channel, 'notification:subscribeNotification');
                } catch (error) {
                    localNotificationListeners.delete(callback);
                    unsubscribeRemote();
                    throw error;
                }
                return () => {
                    localNotificationListeners.delete(callback);
                    unsubscribeRemote();
                };
            }
        },
        terminalAPI: {
            listProfiles: async () => [],
            create: async () => {
                notifyWebUnsupported('builtinTerminal');
                throw new Error(formatUnsupportedTexts('builtinTerminal').message);
            },
            start: async () => {
                notifyWebUnsupported('builtinTerminal');
            },
            write: async () => undefined,
            resize: async () => undefined,
            close: async () => undefined,
            acknowledge: async () => undefined,
            onData: () => () => {},
            onExit: () => () => {}
        },
        quickpassAPI: {
            isQuickPass: async (text: string) => {
                const result = await channel.invoke<ChannelEnvelope<boolean>>('quickpass:isQuickPass', text);
                return result?.status === 'ok' ? Boolean(result.data) : false;
            },
            importQuickPass: (quickpass: string) => invokeOk(channel, 'quickpass:import', quickpass),
            exportBaseConfig: () => invokeOk(channel, 'quickpass:exportBase'),
            exportAllConfig: () => invokeOk(channel, 'quickpass:exportAll')
        },
        nodeAPI: {
            listExecutionNodes: () => invokeOk(channel, 'node:listExecutionNodes'),
            getDefaultExecutionNode: () => invokeOk(channel, 'node:getDefaultExecutionNode'),
            setDefaultExecutionNode: (nodeId: string | null, label = '') =>
                invokeOk(channel, 'node:setDefaultExecutionNode', nodeId, label),
            setTaskExecutionNode: (taskId: string, nodeId: string | null) =>
                invokeOk(channel, 'node:setTaskExecutionNode', taskId, nodeId),
            onExecutionNodesChanged: () => () => {}
        },
        skillBlacklistAPI: {
            onBlacklistPrompt: (callback: (data: unknown) => void) => {
                skillBlacklistCallbacks.add(callback);
            },
            offBlacklistPrompt: (callback: (data: unknown) => void) => {
                skillBlacklistCallbacks.delete(callback);
            },
            addToBlacklist: (items: unknown) => {
                channel.send('skill:blacklist:add', items);
            },
            dismissBlacklist: (taskId: string) => {
                channel.send('skill:blacklist:dismiss', taskId);
            }
        },
        agentGateFloatingAPI: {
            onAttributionStart: () => () => {},
            onAttributionEnd: () => () => {},
            onEventsUpdate: () => () => {}
        },
        permissionAPI: {
            onPermissionRequest: (callback: (requestId: string, data: unknown) => void) => {
                permissionStore.onRequest(callback);
            },
            offPermissionRequest: (callback: (requestId: string, data: unknown) => void) => {
                permissionStore.offRequest(callback);
            },
            onPermissionDismiss: (callback: (requestId: string) => void) => {
                permissionStore.onDismiss(callback);
            },
            offPermissionDismiss: (callback: (requestId: string) => void) => {
                permissionStore.offDismiss(callback);
            },
            respondPermission: (requestId: string, response: unknown) => {
                permissionStore.respond(requestId);
                channel.send('permission:response', requestId, response);
            }
        },
        askUserAPI: {
            onAskUserRequest: (callback: (requestId: unknown, data: unknown) => void) => {
                askUserRequestCallbacks.add(callback);
            },
            offAskUserRequest: (callback: (requestId: unknown, data: unknown) => void) => {
                askUserRequestCallbacks.delete(callback);
            },
            onAskUserDismiss: (callback: (requestId: unknown) => void) => {
                askUserDismissCallbacks.add(callback);
            },
            offAskUserDismiss: (callback: (requestId: unknown) => void) => {
                askUserDismissCallbacks.delete(callback);
            },
            onAskUserDeadline: (callback: (requestId: unknown, expiresAt: unknown) => void) => {
                askUserDeadlineCallbacks.add(callback);
            },
            offAskUserDeadline: (callback: (requestId: unknown, expiresAt: unknown) => void) => {
                askUserDeadlineCallbacks.delete(callback);
            },
            respondAskUser: (requestId: unknown, response: unknown) => {
                channel.send('askUser:response', requestId, response);
            },
            notifyAskUserActivity: (requestId: unknown) => {
                channel.send('askUser:activity', requestId);
            }
        },
        exitPlanModeAPI: {
            onExitPlanModeRequest: (callback: (requestId: unknown, data: unknown) => void) => {
                exitPlanRequestCallbacks.add(callback);
            },
            offExitPlanModeRequest: (callback: (requestId: unknown, data: unknown) => void) => {
                exitPlanRequestCallbacks.delete(callback);
            },
            onExitPlanModeDismiss: (callback: (requestId: unknown) => void) => {
                exitPlanDismissCallbacks.add(callback);
            },
            offExitPlanModeDismiss: (callback: (requestId: unknown) => void) => {
                exitPlanDismissCallbacks.delete(callback);
            },
            respondExitPlanMode: (requestId: unknown, response: unknown) => {
                channel.send('exitPlanMode:response', requestId, response);
            },
            getPendingRequest: async (taskId?: string) => {
                const result = await channel.invoke<ChannelEnvelope>('exitPlanMode:getPending', taskId);
                return result?.status === 'ok' ? (result.data ?? null) : null;
            }
        },
        displayAPI: {
            getScaleFactor: async () => 1,
            setScaleFactor: async () => {
                notifyWebUnsupported('displayScale');
                return 1;
            },
            adjustScaleFactor: async () => {
                notifyWebUnsupported('displayScale');
                return 1;
            },
            onScaleFactorChanged: () => () => {}
        },
        windowControlAPI: {
            close: async () => undefined,
            minimize: async () => undefined,
            maximize: async () => undefined,
            isMaximized: async () => false,
            quitApp: async () => {
                notifyWebUnsupported('quitApp');
            }
        },
        windowDragAPI: {
            start: () => {},
            move: () => {},
            end: () => {}
        },
        webBridgeAPI: {
            notifyUnsupported: notifyWebUnsupported
        }
    };
}
