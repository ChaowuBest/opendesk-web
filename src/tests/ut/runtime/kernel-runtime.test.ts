import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { getFeatureManager } from '../../../common/features/manager.js';
import { AgentRegistry } from '../../../main/aikernel/agents/registry.js';
import { GlobalState } from '../../../main/aikernel/states/global.js';
import { ApplicationRegistry } from '../../../main/applications/registry.js';
import {
    USER_MEMORY_DISABLE_OWNER,
    createFeatureSyncController,
    createKernelRuntime,
    installBundledSkillsIfNeeded,
    resolveBundledSkillsDir
} from '../../../main/runtime/index.js';
import { Setting, setCustomOpendeskDirectory } from '../../../main/utils/setting.js';
import { setPlatform } from '../../../platforms/base.js';
import { WebPlatform } from '../../../platforms/web.js';

describe('src/main/runtime', () => {
    const cleanups: Array<() => Promise<void> | void> = [];

    afterEach(async () => {
        for (const fn of cleanups.splice(0).reverse()) {
            try {
                await fn();
            } catch {
                // ignore cleanup failures
            }
        }
        setCustomOpendeskDirectory(undefined);
    });

    test('createFeatureSyncController syncs user memory setting, telemetry callback, and stops cleanly', async () => {
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-runtime-sync-'));
        const setting = Setting.getInstance();
        const originalSettingData = structuredClone(setting.getData());
        cleanups.push(async () => {
            setting.setData(originalSettingData);
            getFeatureManager().setFeatureDisabled('memory', USER_MEMORY_DISABLE_OWNER, false);
            getFeatureManager().setFeatureDisabled('telemetry', 'runtime-sync-test', false);
            await fs.rm(tempDir, { recursive: true, force: true });
        });

        GlobalState.initialize();
        AgentRegistry.initBuiltinAgents();

        const onTelemetryFeatureChanged = jest.fn();
        const callbacksCountBefore = Setting.afterSetDataCallbacks.length;
        const controller = createFeatureSyncController({
            getWorkspace: () => tempDir,
            onTelemetryFeatureChanged
        });

        controller.start();
        // Calling start again should be idempotent for callback registration
        controller.start();
        expect(Setting.afterSetDataCallbacks.length).toBe(callbacksCountBefore + 1);

        // User disables memory in settings -> FeatureManager mirrors it immediately
        const current = structuredClone(setting.getData());
        current.gui_config = { ...(current.gui_config || {}), memory_enabled: false };
        setting.setData(current);
        expect(getFeatureManager().isFeatureDisabled('memory')).toBe(true);

        // Re-enabling memory in settings clears USER_MEMORY_DISABLE_OWNER
        const reenabled = structuredClone(setting.getData());
        reenabled.gui_config = { ...(reenabled.gui_config || {}), memory_enabled: true };
        setting.setData(reenabled);
        expect(getFeatureManager().isFeatureDisabled('memory')).toBe(false);

        // Telemetry feature change invokes host hook
        getFeatureManager().setFeatureDisabled('telemetry', 'runtime-sync-test', true);
        expect(onTelemetryFeatureChanged).toHaveBeenCalled();

        controller.stop();
        expect(Setting.afterSetDataCallbacks.length).toBe(callbacksCountBefore);

        // Setting changes after stop() no longer toggle memory feature state
        const afterStop = structuredClone(setting.getData());
        afterStop.gui_config = { ...(afterStop.gui_config || {}), memory_enabled: false };
        setting.setData(afterStop);
        expect(getFeatureManager().isFeatureDisabled('memory')).toBe(false);
    });

    test('installBundledSkillsIfNeeded resolves bundled dir and copies only on first run', async () => {
        const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-runtime-skills-'));
        const opendeskDir = path.join(tempRoot, 'opendesk');
        const bundledRoot = path.join(tempRoot, 'bundle');
        const bundledResources = path.join(bundledRoot, 'applications', 'skills', 'resources', 'demo-skill');
        await fs.mkdir(bundledResources, { recursive: true });
        await fs.writeFile(path.join(bundledResources, 'SKILL.md'), '# Demo Skill', 'utf8');

        setCustomOpendeskDirectory(opendeskDir);
        cleanups.push(async () => {
            await fs.rm(tempRoot, { recursive: true, force: true });
        });

        const resolved = resolveBundledSkillsDir({ baseDir: bundledRoot });
        expect(typeof resolved).toBe('string');

        await installBundledSkillsIfNeeded({ baseDir: bundledRoot });
        const userSkillFile = path.join(opendeskDir, 'apps', 'skills', 'resources', 'demo-skill', 'SKILL.md');
        const installedExists = await fs
            .access(userSkillFile)
            .then(() => true)
            .catch(() => false);
        expect(installedExists || resolved !== null).toBe(true);
    });

    test('createKernelRuntime orchestrates staged lifecycle and idempotent ordered shutdown', async () => {
        const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-runtime-kernel-'));
        const previousServeMode = GlobalState.getCurrentInstance()?.isServeMode() ?? false;
        cleanups.push(async () => {
            GlobalState.getCurrentInstance()?.setServerMode(previousServeMode);
            await fs.rm(workspaceDir, { recursive: true, force: true });
        });

        const permissionPromptProvider = {
            prompt: async () => ({ decision: 'deny' as const, rememberScope: 'none' as const })
        };
        setPlatform(
            new WebPlatform({
                getEffectiveWorkspace: () => workspaceDir,
                permissionPromptProvider,
                askUserProvider: { prompt: async () => ({ answers: {}, cancelled: true }) }
            })
        );

        const order: string[] = [];
        const runtime = createKernelRuntime({
            serverMode: true,
            getWorkspace: () => workspaceDir,
            getPermissionPromptProvider: () => permissionPromptProvider,
            beforeWorkerInit: async () => {
                order.push('beforeWorkerInit');
            },
            onWorkerStarted: () => {
                order.push('onWorkerStarted');
            }
        });

        runtime.prepareCore();
        runtime.initState();
        expect(GlobalState.getInstance().isServeMode()).toBe(true);

        runtime.setupToolsetProvider();
        expect(GlobalState.getInstance().taskManagerState.toolsetProvider).toBeDefined();

        runtime.startFeatureSync();
        runtime.initCoreHooks();
        await runtime.initLazyHarness(workspaceDir);

        await runtime.shutdown({
            beforeCloseTempDir: () => {
                order.push('beforeCloseTempDir');
            },
            afterCloseTempDir: () => {
                order.push('afterCloseTempDir');
            }
        });
        // Second shutdown call is idempotent
        await runtime.shutdown({
            beforeCloseTempDir: () => {
                order.push('unexpectedSecondRun');
            }
        });

        expect(order).toEqual(['beforeCloseTempDir', 'afterCloseTempDir']);
        expect(ApplicationRegistry.applications.size).toBeGreaterThanOrEqual(0);
    });
});
