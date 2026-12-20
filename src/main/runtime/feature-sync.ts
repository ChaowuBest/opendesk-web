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

import { getFeatureManager } from '../../common/features/manager.js';
import { AgentRegistry } from '../aikernel/agents/registry.js';
import { startMemoryCleanupScheduler } from '../aikernel/memory/cleanup.js';
import { registerMemoryReviewHook, unregisterMemoryReviewHook } from '../aikernel/memory/review.js';
import { FactorialMemoryStore } from '../aikernel/memory/store.js';
import { GlobalState } from '../aikernel/states/global.js';
import type { TaskState } from '../aikernel/states/tasks.js';
import { ApplicationRegistry } from '../applications/registry.js';
import type { TodoMgrApplication } from '../applications/todomgr/app.js';
import { Setting } from '../utils/setting.js';

/**
 * 用户级记忆开关在 FeatureManager 中的占位 owner id。
 * 与插件 `ctx.features.disableFeature('memory')` 叠加：任意一方要求禁用即生效。
 */
export const USER_MEMORY_DISABLE_OWNER = 'user-setting';

export interface FeatureSyncOptions {
    getCurrentModeId?: () => string | null;
    getWorkspace?: () => string;
    onTelemetryFeatureChanged?: () => void;
}

export interface FeatureSyncController {
    syncFromUserSetting(): void;
    syncMemoryState(): void;
    start(): void;
    stop(): void;
}

export function createFeatureSyncController(options: FeatureSyncOptions = {}): FeatureSyncController {
    const getCurrentModeId = options.getCurrentModeId ?? (() => null);
    const getWorkspace = options.getWorkspace ?? (() => Setting.getInstance().getEffectiveWorkspace());

    let stopMemoryCleanupSchedulerFn: (() => void) | null = null;
    let started = false;
    let unsubscribeFeatures: Array<() => void> = [];
    let afterSetDataCallback: (() => void) | null = null;

    const initializeMemoryReviewTask = async (task: TaskState): Promise<void> => {
        const workspace = getWorkspace();
        const agent = AgentRegistry.getMainAgent();
        const modes = agent.supportedModes();
        const currentModeId = getCurrentModeId();
        const mode = modes.find((candidate) => candidate.id === currentModeId) ?? agent.getDefaultMode();
        await GlobalState.getInstance().taskManagerState.initHarness(task, workspace, mode);
    };

    const syncMemoryState = (): void => {
        if (getFeatureManager().isFeatureDisabled('memory')) {
            unregisterMemoryReviewHook();
            stopMemoryCleanupSchedulerFn?.();
            stopMemoryCleanupSchedulerFn = null;
            return;
        }
        registerMemoryReviewHook({
            taskManagerState: GlobalState.getInstance().taskManagerState,
            initializeReviewTask: initializeMemoryReviewTask,
            onReviewFinished(task) {
                const todo = ApplicationRegistry.getApplication('todomgr') as TodoMgrApplication | undefined;
                return todo?.recordMemoryReviewRun(task);
            }
        });
        stopMemoryCleanupSchedulerFn ??= startMemoryCleanupScheduler(() =>
            FactorialMemoryStore.getInstance(getWorkspace()).cleanupStaleMemories()
        );
    };

    const syncFromUserSetting = (): void => {
        const enabled = Setting.getInstance().getData().gui_config?.memory_enabled !== false;
        getFeatureManager().setFeatureDisabled('memory', USER_MEMORY_DISABLE_OWNER, !enabled);
    };

    return {
        syncFromUserSetting,
        syncMemoryState,
        start(): void {
            syncFromUserSetting();
            syncMemoryState();
            if (started) return;
            started = true;

            const manager = getFeatureManager();
            unsubscribeFeatures = [manager.onFeaturesChanged(syncMemoryState)];
            if (options.onTelemetryFeatureChanged) {
                unsubscribeFeatures.push(manager.onFeaturesChanged(options.onTelemetryFeatureChanged));
            }

            afterSetDataCallback = () => {
                syncFromUserSetting();
            };
            Setting.afterSetDataCallbacks.push(afterSetDataCallback);
        },
        stop(): void {
            if (!started && stopMemoryCleanupSchedulerFn === null) return;
            started = false;

            for (const unsubscribe of unsubscribeFeatures.splice(0)) {
                unsubscribe();
            }

            if (afterSetDataCallback) {
                const idx = Setting.afterSetDataCallbacks.indexOf(afterSetDataCallback);
                if (idx >= 0) {
                    Setting.afterSetDataCallbacks.splice(idx, 1);
                }
                afterSetDataCallback = null;
            }

            unregisterMemoryReviewHook();
            stopMemoryCleanupSchedulerFn?.();
            stopMemoryCleanupSchedulerFn = null;
        }
    };
}
