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
import { registerGoalHooks } from '../aikernel/goal/hooks.js';
import { initializeHarnesses } from '../aikernel/harnesses/index.js';
import type { PermissionPromptProvider } from '../aikernel/security/permission.js';
import { GlobalState } from '../aikernel/states/global.js';
import { initAgentGateHook } from '../applications/agentgate/hook.js';
import type { AgentGateApplication } from '../applications/agentgate/app.js';
import { prepareFileMgrStartupWorkspaceSettings } from '../applications/filemgr/workspace.js';
import {
    PluginToolsetProvider,
    combineToolsetProviders,
    initializePluginHost,
    syncPluginSkillServers
} from '../applications/pluginmgr/index.js';
import { ApplicationRegistry, initializeRegistry, initializeRegistryWorker } from '../applications/registry.js';
import { dropDeprecatedLogs, logger } from '../utils/logger.js';
import { startProxyEnvRefreshScheduler } from '../utils/proxy-env.js';
import { Setting } from '../utils/setting.js';
import { initTempDir } from '../utils/temp.js';
import { initializeTrash, startTrashPreviewCleanupScheduler } from '../utils/trash.js';
import { installBundledSkillsIfNeeded } from './bundled-skills.js';
import { createFeatureSyncController } from './feature-sync.js';
import { shutdownKernelResources, type KernelShutdownHooks } from './shutdown.js';

export interface KernelRuntimeOptions {
    serverMode?: boolean;
    getWorkspace: () => string;
    getDefaultModeId?: () => string | null;
    getPermissionPromptProvider: () => PermissionPromptProvider;
    getPreferredSystemLanguages?: () => string[];
    beforeWorkerInit?: () => Promise<void> | void;
    onWorkerStarted?: () => void;
    onTelemetryFeatureChanged?: () => void;
    onAgentGateEvent?: (channel: string, payload: object) => void;
    appPath?: string;
    baseDir?: string;
}

export interface StartWorkerAndAgentsOptions {
    awaitSkillServers?: boolean;
    workspace?: string;
}

export interface KernelRuntime {
    prepareCore(): void;
    initState(): void;
    setupToolsetProvider(): void;
    startFeatureSync(): void;
    startProxyEnvScheduler(): void;
    initCoreHooks(): void;
    startWorker(): Promise<void>;
    registerAgentGateGuiHooks(): Promise<void>;
    initLazyHarness(workspace?: string): Promise<void>;
    migrateWorkspaceSettingsOnStartup(): void;
    installBundledSkills(): Promise<void>;
    runMaintenanceTasks(): void;
    initPluginsAndHooks(): Promise<void>;
    startWorkerAndAgents(opts?: StartWorkerAndAgentsOptions): Promise<void>;
    shutdown(hooks?: KernelShutdownHooks): Promise<void>;
}

export function createKernelRuntime(options: KernelRuntimeOptions): KernelRuntime {
    const featureSync = createFeatureSyncController({
        getCurrentModeId: options.getDefaultModeId,
        getWorkspace: options.getWorkspace,
        onTelemetryFeatureChanged: options.onTelemetryFeatureChanged
    });

    let stopProxyScheduler: (() => void) | null = null;
    let shutdownPromise: Promise<void> | undefined;

    const startProxyEnvScheduler = (): void => {
        stopProxyScheduler ??= startProxyEnvRefreshScheduler();
    };

    const setupToolsetProvider = (): void => {
        GlobalState.getInstance().taskManagerState.toolsetProvider = combineToolsetProviders(
            {
                listAvailableToolsets: (taskState) => ApplicationRegistry.listAvailableToolsets(taskState)
            },
            new PluginToolsetProvider()
        );
    };

    const startFeatureSync = (): void => {
        featureSync.start();
    };

    const initCoreHooks = (): void => {
        registerGoalHooks();
        initializeHarnesses();
        initAgentGateHook();
    };

    const startWorker = async (): Promise<void> => {
        await options.beforeWorkerInit?.();
        const manager = getFeatureManager();
        initializeRegistryWorker({
            getPreferredSystemLanguages: options.getPreferredSystemLanguages,
            disabledFeatures: manager.getDisabledFeatures(),
            disabledApplications: manager.getDisabledApplications()
        });
        options.onWorkerStarted?.();
    };

    const registerAgentGateGuiHooks = async (): Promise<void> => {
        if (!options.onAgentGateEvent) return;
        const agApp = ApplicationRegistry.getApplication('agentgate') as AgentGateApplication | undefined;
        agApp?.registerGuiHooks(options.onAgentGateEvent);
    };

    const initLazyHarness = async (workspace?: string): Promise<void> => {
        const agentDecl = AgentRegistry.getMainAgent();
        const modeId = options.getDefaultModeId?.();
        const defaultMode =
            (modeId ? agentDecl.supportedModes().find((candidate) => candidate.id === modeId) : undefined) ??
            agentDecl.getDefaultMode();
        await GlobalState.getInstance().taskManagerState.setupLazyHarnessInit(
            defaultMode,
            workspace ?? options.getWorkspace(),
            options.getPermissionPromptProvider
        );
    };

    const installBundledSkills = (): Promise<void> => {
        return installBundledSkillsIfNeeded({
            appPath: options.appPath,
            baseDir: options.baseDir
        });
    };

    return {
        prepareCore(): void {
            initTempDir();
            AgentRegistry.initBuiltinAgents();
            initializeRegistry();
        },
        initState(): void {
            GlobalState.initialize();
            if (options.serverMode === true) {
                GlobalState.getInstance().setServerMode(true);
            }
        },
        setupToolsetProvider,
        startFeatureSync,
        startProxyEnvScheduler,
        initCoreHooks,
        startWorker,
        registerAgentGateGuiHooks,
        initLazyHarness,
        migrateWorkspaceSettingsOnStartup(): void {
            const setting = Setting.getInstance();
            const prepared = prepareFileMgrStartupWorkspaceSettings(setting.getData());
            if (prepared.changed) {
                setting.setData(prepared.data);
            }
        },
        installBundledSkills,
        runMaintenanceTasks(): void {
            dropDeprecatedLogs().catch(() => {});
            void initializeTrash(() => {
                const state = GlobalState.getInstance().taskManagerState;
                return new Map(state.getTaskList().map((task) => [task.task_id, task.updated_at] as const));
            }).catch((error: unknown) => {
                logger.warn(`初始化统一回收站失败（忽略）: ${error}`);
            });
            startTrashPreviewCleanupScheduler();
        },
        async initPluginsAndHooks(): Promise<void> {
            startProxyEnvScheduler();
            await initializePluginHost();
            setupToolsetProvider();
            startFeatureSync();
            initCoreHooks();
        },
        async startWorkerAndAgents(opts: StartWorkerAndAgentsOptions = {}): Promise<void> {
            await startWorker();
            const skillSync = syncPluginSkillServers();
            if (opts.awaitSkillServers) {
                await skillSync;
            }
            await registerAgentGateGuiHooks();
            await initLazyHarness(opts.workspace);
        },
        shutdown(hooks: KernelShutdownHooks = {}): Promise<void> {
            if (shutdownPromise) return shutdownPromise;
            shutdownPromise = (async () => {
                featureSync.stop();
                stopProxyScheduler?.();
                stopProxyScheduler = null;
                await shutdownKernelResources(hooks);
            })();
            return shutdownPromise;
        }
    };
}
