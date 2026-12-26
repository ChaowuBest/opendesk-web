import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import type { TaskState } from '../../../main/aikernel/states/tasks.js';
import type { TaskManagerState } from '../../../main/aikernel/task/manager.js';
import { UnsupportedAttachmentFileTypeError } from '../../../main/aikernel/attachment-support.js';

const events: string[] = [];
const ensureFullyLoaded = jest.fn(async () => {
    events.push('applications');
});
const applyNode = jest.fn(async (_task: unknown, nodeId: string | null | undefined) => {
    events.push(`node:${nodeId}`);
    return { status: 'ok', data: { type: 'local' } };
});
const createForMode = jest.fn(async () => ({
    grantTaskArtifactAccess: async () => {
        events.push('artifacts');
    }
}));
const createEmpty = jest.fn(() => ({}));
const standard = { id: 'standard', allowedTools: ['read'], disabledTools: ['write'] };
const plan = { id: 'plan', allowedTools: ['plan'], disabledTools: [] };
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
    Setting: { getInstance: () => ({ getEffectiveWorkspace: () => '/workspace' }) },
    getTaskArtifactDirectory: () => '/artifacts'
}));
jest.unstable_mockModule('../../../main/aikernel/agents/registry.js', () => ({
    AgentRegistry: { getMainAgent: () => ({ supportedModes: () => [standard, plan], getDefaultMode: () => standard }) }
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
const { createGuiTask, submitGuiTaskMessage, continueGuiTaskFromMessage } =
    await import('../../../main/applications/task-gui/operations.js');

function fixture() {
    const task = {
        task_id: 'task-1',
        workspace: '',
        activeModeId: '',
        harnessContext: {},
        model: 'old',
        reasoningEffort: 'high',
        currentLocale: 'zh-CN',
        withTaskMemoryRetained: async <T>(operation: () => Promise<T>) => operation(),
        withTaskInputRetained: async <T>(operation: () => Promise<T>, _onUnavailable?: () => T) => operation(),
        rebuildSystemPrompt: jest.fn(async () => {
            events.push('prompt');
        }),
        attachFiles: jest.fn(async () => {
            events.push('files');
        }),
        ensureValidModelOrFallback: jest.fn(() => {
            events.push('model');
        }),
        submitUserMessage: jest.fn(async () => {
            events.push('submit');
            return { status: 'ok' as const };
        }),
        rewindAfterMessage: jest.fn(async (messageId: string) => {
            events.push(`rewind:${messageId}`);
            return 0;
        })
    };
    const taskView = {
        getWorkspaceDefaultMode: jest.fn((workspace: string): string | undefined =>
            workspace === '/workspace' ? 'plan' : undefined
        )
    };
    const manager = {
        createTask: jest.fn(() => {
            events.push('create');
            return task;
        }),
        publishTaskListUpdate: jest.fn(() => {
            events.push('publish');
        }),
        taskView,
        getTask: jest.fn(() => task),
        refreshLazyTaskSystemPrompt: jest.fn(async () => {
            events.push('lazy');
        })
    };
    const host = {
        defaultExecutionNodeId: '',
        permissionPromptFactory: jest.fn(() => ({ host: true })),
        createInteractionToolset: jest.fn(() => ({ tools: true }))
    };
    return { task, manager, host, taskView };
}

describe('shared GUI task operations', () => {
    beforeEach(() => {
        events.length = 0;
        jest.clearAllMocks();
    });

    test('a retried submission joins the in-flight request and reuses its confirmed outcome', async () => {
        const { task, manager } = fixture();
        const details = { message: 'hello', submissionId: '3c32988b-9eb2-45a6-9c6a-a54ac0fde506' };
        const submit = () => submitGuiTaskMessage(manager as unknown as TaskManagerState, 'task-1', details);

        await expect(Promise.all([submit(), submit()])).resolves.toEqual([{ status: 'ok' }, { status: 'ok' }]);
        await expect(submit()).resolves.toEqual({ status: 'ok' });
        expect(task.submitUserMessage).toHaveBeenCalledTimes(1);
    });

    test('creates after application readiness and publishes only after the complete harness initialization', async () => {
        const { task, manager, host } = fixture();
        const result = await createGuiTask(
            manager as unknown as TaskManagerState,
            { taskName: 'Review', internal: true },
            host as never
        );
        expect(result).toEqual({ status: 'ok', data: 'task-1' });
        expect(events).toEqual(['applications', 'create', 'artifacts', 'prompt', 'publish']);
        expect(manager.createTask).toHaveBeenCalledWith(undefined, { internal: true, taskName: 'Review' });
        expect(createForMode).toHaveBeenCalledWith('/workspace', plan);
        expect(task).toMatchObject({ workspace: '/workspace', activeModeId: 'plan', allowedTools: ['plan'] });
    });

    test('a retried creation shares the pending task and its acknowledged task ID', async () => {
        const { manager, host } = fixture();
        const request = { creationId: '8e147ab9-4b6f-45d5-9d1d-44f969596787' };
        const create = () => createGuiTask(manager as unknown as TaskManagerState, request, host as never);
        const receipt = { status: 'ok', data: 'task-1' };
        await expect(Promise.all([create(), create()])).resolves.toEqual([receipt, receipt]);
        await expect(create()).resolves.toEqual(receipt);
        expect(manager.createTask).toHaveBeenCalledTimes(1);
    });

    test('rejects a disconnected node before creating a task', async () => {
        const { manager, host } = fixture();
        expect(
            await createGuiTask(
                manager as unknown as TaskManagerState,
                { selectedExecutionNodeId: 'offline' },
                host as never
            )
        ).toEqual({ status: 'error', message: 'node offline not connected' });
        expect(events).toEqual([]);
    });

    test('reads the live workspace default mode after the application readiness barrier settles', async () => {
        const { manager, host, taskView } = fixture();
        taskView.getWorkspaceDefaultMode.mockReturnValueOnce('standard');
        let ready!: () => void;
        ensureFullyLoaded.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    ready = resolve;
                })
        );
        const pending = createGuiTask(manager as unknown as TaskManagerState, {}, host as never);
        expect(manager.createTask).not.toHaveBeenCalled();
        expect(taskView.getWorkspaceDefaultMode).not.toHaveBeenCalled();
        ready();
        expect(await pending).toEqual({ status: 'ok', data: 'task-1' });
        expect(taskView.getWorkspaceDefaultMode).toHaveBeenCalledWith('/workspace');
        expect(createForMode).toHaveBeenCalledWith('/workspace', standard);
    });

    test('uses standard mode when the workspace has no recorded default mode', async () => {
        const { task, manager, host, taskView } = fixture();
        taskView.getWorkspaceDefaultMode.mockReturnValueOnce(undefined);
        expect(await createGuiTask(manager as unknown as TaskManagerState, {}, host as never)).toEqual({
            status: 'ok',
            data: 'task-1'
        });
        expect(createForMode).toHaveBeenCalledWith('/workspace', standard);
        expect(task).toMatchObject({ activeModeId: 'standard', allowedTools: ['read'] });
    });

    test('retains the existing default-node fallback and legacy string mode input', async () => {
        const { manager, host } = fixture();
        host.defaultExecutionNodeId = 'remote';
        await createGuiTask(manager as unknown as TaskManagerState, 'standard', host as never);
        expect(createForMode).toHaveBeenCalledWith('/workspace', standard);
        expect(events).toEqual(['applications', 'create', 'artifacts', 'node:remote', 'prompt', 'publish']);
    });

    test('keeps the existing empty-harness fallback and still publishes on initialization failure', async () => {
        const { task, manager, host } = fixture();
        createForMode.mockRejectedValueOnce(new Error('init failed'));
        expect(await createGuiTask(manager as unknown as TaskManagerState, {}, host as never)).toEqual({
            status: 'ok',
            data: 'task-1'
        });
        expect(task.harnessContext).toEqual({ workspace: '/workspace' });
        expect(events).toEqual(['applications', 'create', 'publish']);
    });

    test('applies attachments, model, explicit empty effort and node before interactive submission', async () => {
        const { task, manager } = fixture();
        expect(
            await submitGuiTaskMessage(manager as unknown as TaskManagerState, 'task-1', {
                message: 'Hello',
                attachedFilePaths: ['/input.txt'],
                selectedModel: 'new',
                reasoningEffort: '',
                selectedExecutionNodeId: null,
                attachedImages: ['data:image/png;base64,AA==']
            })
        ).toEqual({ status: 'ok' });
        expect(events).toEqual(['lazy', 'files', 'model', 'node:null', 'submit']);
        expect(task.reasoningEffort).toBe('');
        expect(task.submitUserMessage).toHaveBeenCalledWith('Hello', {
            imageDataUris: ['data:image/png;base64,AA=='],
            interactive: true
        });
    });

    test('continue from here truncates later content, then submits a hidden prompt in the task locale', async () => {
        const { task, manager } = fixture();

        expect(await continueGuiTaskFromMessage(manager as unknown as TaskManagerState, 'task-1', 'motif-1')).toEqual({
            status: 'ok'
        });

        expect(events).toEqual(['rewind:motif-1', 'submit']);
        expect(task.submitUserMessage).toHaveBeenCalledWith('main.task.continueFromHerePrompt@zh-CN', {
            interactive: true,
            internal: true
        });
    });

    test('continue falls back to the app locale when the task has no recorded conversation locale', async () => {
        const { task, manager } = fixture();
        task.currentLocale = undefined;

        await continueGuiTaskFromMessage(manager as unknown as TaskManagerState, 'task-1', 'motif-1');

        expect(task.submitUserMessage).toHaveBeenCalledWith('main.task.continueFromHerePrompt@en-US', {
            interactive: true,
            internal: true
        });
    });

    test('continue reports a truncation failure and never submits the hidden prompt', async () => {
        const { task, manager } = fixture();
        (task.rewindAfterMessage as jest.Mock).mockRejectedValueOnce(new Error('message motif-x not found'));

        expect(await continueGuiTaskFromMessage(manager as unknown as TaskManagerState, 'task-1', 'motif-x')).toEqual({
            status: 'error',
            message: 'message motif-x not found'
        });
        expect(task.submitUserMessage).not.toHaveBeenCalled();
    });

    test('continue requires a message id', async () => {
        const { task, manager } = fixture();

        expect(await continueGuiTaskFromMessage(manager as unknown as TaskManagerState, 'task-1', '')).toEqual({
            status: 'error',
            message: 'message id required'
        });
        expect(task.rewindAfterMessage).not.toHaveBeenCalled();
    });

    test('continue rejects an unknown task', async () => {
        const { manager } = fixture();
        manager.getTask.mockReturnValueOnce(undefined as never);

        expect(await continueGuiTaskFromMessage(manager as unknown as TaskManagerState, 'task-x', 'motif-1')).toEqual({
            status: 'error',
            message: 'task task-x not found'
        });
    });

    test('an omitted node keeps the task selection, and missing tasks run no mutations', async () => {
        const { manager } = fixture();
        await submitGuiTaskMessage(manager as unknown as TaskManagerState, 'task-1', { message: 'keep node' });
        expect(applyNode).not.toHaveBeenCalled();
        manager.getTask.mockReturnValueOnce(undefined as never);
        expect(
            await submitGuiTaskMessage(manager as unknown as TaskManagerState, 'missing', { message: 'no' })
        ).toMatchObject({ status: 'error', messageKey: 'chat.submit.taskUnavailable' });
    });

    test('reports input admission failure as a structured submit error', async () => {
        const { task, manager } = fixture();
        jest.spyOn(task, 'withTaskInputRetained').mockImplementation(async (_operation, onUnavailable) => {
            return onUnavailable!();
        });
        const result = await submitGuiTaskMessage(manager as unknown as TaskManagerState, 'task-1', { message: 'no' });
        expect(result).toMatchObject({ status: 'error', messageKey: 'chat.submit.taskUnavailable' });
        expect(task.submitUserMessage).not.toHaveBeenCalled();
    });

    test('unsupported attachments retain localized feedback and prevent submission', async () => {
        const { task, manager } = fixture();
        task.attachFiles.mockRejectedValueOnce(
            new UnsupportedAttachmentFileTypeError([{ filePath: '/file.ppt', extension: 'ppt' }], ['pptx'])
        );
        const result = await submitGuiTaskMessage(manager as unknown as TaskManagerState, 'task-1', {
            message: 'no',
            attachedFilePaths: ['/file.ppt']
        });
        expect(result.status).toBe('error');
        expect('message' in result && result.message).toContain('renderer.agentInput.unsupportedFile.message');
        expect(task.submitUserMessage).not.toHaveBeenCalled();
    });

    test('a rejected execution node never submits on the previous host', async () => {
        const { task, manager } = fixture();
        applyNode.mockResolvedValueOnce({ status: 'error', message: 'node offline not connected' } as never);
        expect(
            await submitGuiTaskMessage(manager as unknown as TaskManagerState, 'task-1', {
                message: 'must not execute',
                selectedExecutionNodeId: 'offline'
            })
        ).toEqual({ status: 'error', message: 'node offline not connected' });
        expect(task.submitUserMessage).not.toHaveBeenCalled();
    });

    test('unexpected attachment errors still reach the host instead of being reported as a successful send', async () => {
        const { task, manager } = fixture();
        task.attachFiles.mockRejectedValueOnce(new Error('read failed'));
        await expect(
            submitGuiTaskMessage(manager as unknown as TaskManagerState, 'task-1', {
                message: 'must not execute',
                attachedFilePaths: ['/file.txt']
            })
        ).rejects.toThrow('read failed');
        expect(task.submitUserMessage).not.toHaveBeenCalled();
    });

    test('forwards returnedInputId and passes through supplementId from submitUserMessage', async () => {
        const { task, manager } = fixture();
        task.submitUserMessage.mockResolvedValueOnce({ status: 'ok', supplementId: 'supp-1' } as never);
        expect(
            await submitGuiTaskMessage(manager as unknown as TaskManagerState, 'task-1', {
                message: 'retry queued input',
                returnedInputId: 'ret-1'
            })
        ).toEqual({ status: 'ok', supplementId: 'supp-1' });
        expect(task.submitUserMessage).toHaveBeenCalledWith('retry queued input', {
            imageDataUris: undefined,
            interactive: true,
            returnedInputId: 'ret-1'
        });
    });

    test('localizes structured errors returned by submitUserMessage', async () => {
        const { task, manager } = fixture();
        task.submitUserMessage.mockResolvedValueOnce({
            status: 'error',
            messageKey: 'chat.steer.invalid',
            messageArgs: { max: 64000 }
        } as never);
        expect(
            await submitGuiTaskMessage(manager as unknown as TaskManagerState, 'task-1', {
                message: 'invalid',
                returnedInputId: 'missing-id'
            })
        ).toEqual({
            status: 'error',
            messageKey: 'chat.steer.invalid',
            messageArgs: { max: 64000 },
            message: 'chat.steer.invalid:{"max":64000}'
        });
    });
});

test('自动化准备期间不会把追问或附件抢先写成首轮输入', async () => {
    const { task, manager } = fixture();
    Object.assign(task, { origin: { type: 'automation' }, task_status: 'waiting' });
    const result = await submitGuiTaskMessage(manager as unknown as TaskManagerState, 'task-1', {
        message: 'follow up',
        attachedFilePaths: ['report.csv']
    });
    expect(result.status).toBe('error');
    expect(task.attachFiles).not.toHaveBeenCalled();
    expect(task.submitUserMessage).not.toHaveBeenCalled();
});
