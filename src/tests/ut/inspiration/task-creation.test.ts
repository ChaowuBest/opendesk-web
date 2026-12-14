import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import type { TaskManagerState } from '../../../main/aikernel/task/manager.js';

const events: string[] = [];
const ensureFullyLoaded = jest.fn(async () => {
    events.push('applications');
});
const applyNode = jest.fn(async (_task: unknown, nodeId: string | null | undefined) => {
    events.push(`node:${nodeId}`);
    return { status: 'ok', data: { type: 'local' } };
});
const createForMode = jest.fn(async () => ({
    grantTaskArtifactAccess: jest.fn(async () => {
        events.push('artifacts');
    })
}));
const createEmpty = jest.fn(() => ({ workspace: '' }));
const mainMode = { id: 'main-mode', allowedTools: ['read', 'write'], disabledTools: ['remote-control'] };
jest.unstable_mockModule('../../../main/applications/registry.js', () => ({
    ApplicationRegistry: { ensureFullyLoaded }
}));
jest.unstable_mockModule('../../../main/applications/devicemgr/execution.js', () => ({
    getExecutionNode: (id: string) => (id === 'remote' ? { nodeId: id } : null)
}));
jest.unstable_mockModule('../../../main/applications/devicemgr/task-execution.js', () => ({
    normalizeExecutionNodeId: (id?: string | null) => (typeof id === 'string' ? id.trim() : ''),
    applyTaskExecutionNode: applyNode
}));
jest.unstable_mockModule('../../../main/utils/setting.js', () => ({
    Setting: { getInstance: () => ({ getEffectiveWorkspace: () => '/default/workspace' }) },
    getTaskArtifactDirectory: (taskId: string) => `/artifacts/${taskId}`
}));
jest.unstable_mockModule('../../../main/aikernel/agents/registry.js', () => ({
    AgentRegistry: { getMainAgent: () => ({ supportedModes: () => [mainMode], getDefaultMode: () => mainMode }) }
}));
jest.unstable_mockModule('../../../main/aikernel/security/harness.js', () => ({
    HarnessContext: { createForMode, createEmpty }
}));
jest.unstable_mockModule('../../../main/utils/logger.js', () => ({ logger: { warn: jest.fn() } }));
jest.unstable_mockModule('../../../locale/index.js', () => ({
    t: (key: string, values?: Record<string, string>) => key + ':' + JSON.stringify(values || {}),
    tForLocale: (key: string, locale: string) => `${key}@${locale}`,
    getLocale: () => 'en-US'
}));
const { createGuiTask } = await import('../../../main/applications/task-gui/operations.js');

/**
 * 镜像 main.ts createInspirationTask 的 host 形态：注入案例运行目录作为工作区覆盖，
 * 且不提供 defaultExecutionNodeId（场景任务保持本机执行，不接默认远程节点）。
 * workspace 传 null 表示宿主未提供覆盖（对应普通任务创建路径）。
 */
function inspirationHost(prompt: unknown, workspace: string | null) {
    const host: Record<string, unknown> = {
        get currentModeId() {
            return 'main-mode';
        },
        permissionPromptFactory: () => prompt,
        createInteractionToolset: () => ({ kind: 'interactive' })
    };
    if (workspace !== null) host.resolveWorkspace = () => workspace;
    return host;
}

function fixture() {
    const prompt = { sentinel: 'permission-prompt' };
    const task: any = {
        task_id: 'task-1',
        workspace: '',
        activeModeId: '',
        harnessContext: {},
        rebuildSystemPrompt: jest.fn(async () => {
            events.push('prompt');
        })
    };
    const manager = {
        createTask: jest.fn(() => {
            events.push('create');
            return task;
        }),
        publishTaskListUpdate: jest.fn(() => {
            events.push('publish');
        })
    };
    return { prompt, task, manager };
}

describe('inspiration task creation through the shared GUI factory', () => {
    beforeEach(() => {
        events.length = 0;
        jest.clearAllMocks();
    });

    test('creates the case-run task inside the template workspace without inheriting any execution node', async () => {
        const { prompt, task, manager } = fixture();
        await expect(
            createGuiTask(
                manager as unknown as TaskManagerState,
                { taskName: 'Landing page' },
                inspirationHost(prompt, '/runs/template-1') as never
            )
        ).resolves.toEqual({ status: 'ok', data: 'task-1' });
        expect(events).toEqual(['applications', 'create', 'artifacts', 'prompt', 'publish']);
        expect(manager.createTask).toHaveBeenCalledWith(undefined, { internal: false, taskName: 'Landing page' });
        expect(createForMode).toHaveBeenCalledWith('/runs/template-1', mainMode);
        expect(task).toMatchObject({
            workspace: '/runs/template-1',
            activeModeId: 'main-mode',
            allowedTools: ['read', 'write'],
            disabledTools: ['remote-control']
        });
        expect(task.harnessContext.permissionPrompt).toBe(prompt);
        expect(task.harnessContext.grantTaskArtifactAccess).toHaveBeenCalledWith('/artifacts/task-1');
        expect(applyNode).not.toHaveBeenCalled();
        expect(manager.publishTaskListUpdate).toHaveBeenCalledTimes(1);
    });

    test('falls back to the process default workspace when the host provides no override', async () => {
        const { prompt, task, manager } = fixture();
        await expect(
            createGuiTask(
                manager as unknown as TaskManagerState,
                { taskName: 'Plain' },
                inspirationHost(prompt, null) as never
            )
        ).resolves.toEqual({ status: 'ok', data: 'task-1' });
        expect(createForMode).toHaveBeenCalledWith('/default/workspace', mainMode);
        expect(task.workspace).toBe('/default/workspace');
    });

    test.each(['harness', 'system prompt'])(
        'keeps the empty-context fallback inside the case-run workspace when %s initialization fails',
        async (failureStage) => {
            const { prompt, task, manager } = fixture();
            const failure = new Error('Initialization failed');
            if (failureStage === 'harness') createForMode.mockRejectedValueOnce(failure);
            else task.rebuildSystemPrompt.mockRejectedValueOnce(failure);
            await expect(
                createGuiTask(
                    manager as unknown as TaskManagerState,
                    {},
                    inspirationHost(prompt, '/runs/template-1') as never
                )
            ).resolves.toEqual({ status: 'ok', data: 'task-1' });
            expect(createEmpty).toHaveBeenCalledTimes(1);
            expect(task.harnessContext.workspace).toBe('/runs/template-1');
            expect(task.workspace).toBe('/runs/template-1');
            expect(manager.publishTaskListUpdate).toHaveBeenCalledTimes(1);
        }
    );
});
