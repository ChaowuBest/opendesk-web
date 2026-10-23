import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const mainSource = readFileSync(new URL('../../../main/main.ts', import.meta.url), 'utf8');

function loadFactory() {
    const start = mainSource.indexOf('    type CreateTaskOptions =');
    const end = mainSource.indexOf("    ipcMain.handle('taskManager:createTask'", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const source = ts.transpileModule(mainSource.slice(start, end), {
        compilerOptions: { target: ts.ScriptTarget.ES2022 }
    }).outputText;
    const mainMode = { id: 'main-mode', allowedTools: ['read', 'write'], disabledTools: ['remote-control'] };
    const remote = {
        nodeId: 'default-remote',
        displayName: 'Remote worker',
        platform: 'linux',
        workspace: '/remote/workspace',
        commands: [],
        shells: [],
        defaultShell: 'sh'
    };
    const getDefaultExecutionNodeId = jest.fn(() => remote.nodeId);
    const getExecutionNode = jest.fn((nodeId: string) => (nodeId === remote.nodeId ? remote : undefined));
    const harness = { workspace: '', permissionPrompt: undefined, grantTaskArtifactAccess: jest.fn(async () => {}) };
    const createForMode = jest.fn(async () => harness);
    const createEmpty = jest.fn(() => ({ workspace: '' }));
    const task: any = {
        task_id: 'task-1',
        agentId: 'main',
        executionHost: { type: 'local' },
        persistLater: jest.fn(),
        rebuildSystemPrompt: jest.fn(async () => {}),
        setExecutionHost: jest.fn(async (host: object) => {
            task.executionHost = host;
        })
    };
    const manager = {
        createTask: jest.fn(() => task),
        removeTask: jest.fn(),
        publishTaskListUpdate: jest.fn()
    };
    const getMainAgent = jest.fn(() => ({
        agentId: 'main',
        supportedModes: () => [mainMode],
        getDefaultMode: () => mainMode
    }));
    const ensureFullyLoaded = jest.fn(async () => {});
    class PermissionPrompt {}
    const context = {
        globalState: { taskManagerState: manager, getDefaultExecutionNodeId },
        getExecutionNode,
        ApplicationRegistry: { ensureFullyLoaded },
        AgentRegistry: { getMainAgent },
        Setting: { getInstance: () => ({ getEffectiveWorkspace: () => '/default/workspace' }) },
        HarnessContext: { createForMode, createEmpty },
        ElectronPermissionPromptProvider: PermissionPrompt,
        getTaskArtifactDirectory: (taskId: string) => `/artifacts/${taskId}`,
        getPlatform: () => ({ createInteractionToolset: () => ({ kind: 'interactive' }) }),
        _currentElectronModeId: 'main-mode',
        logger: { warn: jest.fn() }
    };
    // Execute the real factory and its normalizers without starting Electron.
    const create = runInNewContext(`${source}\ncreateElectronTask;`, context) as (
        options?: unknown,
        workspaceOverride?: string
    ) => Promise<{ status: string; data?: string }>;
    return {
        create,
        task,
        manager,
        mainMode,
        harness,
        createForMode,
        createEmpty,
        getMainAgent,
        ensureFullyLoaded,
        getDefaultExecutionNodeId,
        getExecutionNode,
        PermissionPrompt
    };
}

describe('inspiration task creation through the Electron factory', () => {
    test('initializes a template workspace with the main Agent and does not inherit the default remote node', async () => {
        const runtime = loadFactory();
        await expect(runtime.create({ taskName: 'Landing page' }, '/runs/template-1')).resolves.toEqual({
            status: 'ok',
            data: 'task-1'
        });
        expect(runtime.ensureFullyLoaded).toHaveBeenCalledTimes(1);
        expect(runtime.manager.createTask).toHaveBeenCalledWith(undefined, {
            internal: false,
            taskName: 'Landing page'
        });
        expect(runtime.getMainAgent).toHaveBeenCalledTimes(1);
        expect(runtime.createForMode).toHaveBeenCalledWith('/runs/template-1', runtime.mainMode);
        expect(runtime.task.workspace).toBe('/runs/template-1');
        expect(runtime.task.activeModeId).toBe('main-mode');
        expect(runtime.task.allowedTools).toEqual(runtime.mainMode.allowedTools);
        expect(runtime.task.disabledTools).toEqual(runtime.mainMode.disabledTools);
        expect(runtime.harness.permissionPrompt).toBeInstanceOf(runtime.PermissionPrompt);
        expect(runtime.harness.grantTaskArtifactAccess).toHaveBeenCalledWith('/artifacts/task-1');
        expect(runtime.getDefaultExecutionNodeId).not.toHaveBeenCalled();
        expect(runtime.getExecutionNode).not.toHaveBeenCalled();
        expect(runtime.task.executionHost).toEqual({ type: 'local' });
        expect(runtime.task.setExecutionHost).not.toHaveBeenCalled();
        expect(runtime.task.rebuildSystemPrompt).toHaveBeenCalledTimes(1);
        expect(runtime.task.persistLater).toHaveBeenCalledTimes(1);
        expect(runtime.manager.publishTaskListUpdate).toHaveBeenCalledTimes(1);
    });

    test('localOnly ignores explicit and default remote selections without changing the normal workspace', async () => {
        const runtime = loadFactory();
        await expect(
            runtime.create({ localOnly: true, selectedExecutionNodeId: 'explicit-remote' })
        ).resolves.toMatchObject({ status: 'ok' });
        expect(runtime.getDefaultExecutionNodeId).not.toHaveBeenCalled();
        expect(runtime.getExecutionNode).not.toHaveBeenCalled();
        expect(runtime.task.executionHost).toEqual({ type: 'local' });
        expect(runtime.createForMode).toHaveBeenCalledWith('/default/workspace', runtime.mainMode);
    });

    test.each([undefined, { localOnly: false }, { localOnly: 'true' }])(
        'ordinary creation still inherits the configured remote node for options %p',
        async (options) => {
            const runtime = loadFactory();
            await expect(runtime.create(options)).resolves.toMatchObject({ status: 'ok' });
            expect(runtime.getDefaultExecutionNodeId).toHaveBeenCalledTimes(1);
            expect(runtime.task.setExecutionHost).toHaveBeenCalledWith(
                expect.objectContaining({ type: 'node', nodeId: 'default-remote' })
            );
            expect(runtime.task.workspace).toBe('/default/workspace');
        }
    );

    test.each(['harness', 'system prompt'])(
        'removes a template task after %s initialization fails instead of granting an empty context',
        async (failureStage) => {
            const runtime = loadFactory();
            const failure = new Error('Initialization failed');
            if (failureStage === 'harness') runtime.createForMode.mockRejectedValueOnce(failure);
            else runtime.task.rebuildSystemPrompt.mockRejectedValueOnce(failure);
            await expect(runtime.create({}, '/runs/template-1')).rejects.toBe(failure);
            expect(runtime.manager.removeTask).toHaveBeenCalledWith('task-1');
            expect(runtime.createEmpty).not.toHaveBeenCalled();
            expect(runtime.manager.publishTaskListUpdate).not.toHaveBeenCalled();
            expect(runtime.task.persistLater).not.toHaveBeenCalled();
        }
    );

    test('preserves the existing fallback for ordinary task initialization failures', async () => {
        const runtime = loadFactory();
        runtime.createForMode.mockRejectedValueOnce(new Error('Initialization failed'));
        await expect(runtime.create()).resolves.toMatchObject({ status: 'ok' });
        expect(runtime.createEmpty).toHaveBeenCalledTimes(1);
        expect(runtime.manager.removeTask).not.toHaveBeenCalled();
        expect(runtime.task.harnessContext.workspace).toBe('/default/workspace');
    });
});
