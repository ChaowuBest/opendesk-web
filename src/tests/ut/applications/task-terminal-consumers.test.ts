import { jest } from '@jest/globals';
import { AppMgrApplication } from '../../../main/applications/appmgr/app.js';
import { AppManagerStore } from '../../../main/applications/appmgr/manager.js';
import { ApplicationRegistry } from '../../../main/applications/registry.js';
import { AssistantMessage, ChatContext, UserMessage } from '../../../main/aikernel/messages.js';
import { HarnessContext } from '../../../main/aikernel/security/harness.js';
import { GlobalState } from '../../../main/aikernel/states/global.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { HeadlessRunner } from '../../../main/tui/headless.js';
import { Setting } from '../../../main/utils/setting.js';

function createTask() {
    const task = new TaskState(new TaskManagerState());
    task.task_status = 'running';
    task.chat_context = new ChatContext();
    task.chat_context.appendMessage(new UserMessage('test'));
    const assistant = new AssistantMessage();
    assistant.appendError('Model error', '403 Forbidden');
    task.chat_context.appendMessage(assistant);
    return task;
}

describe('failed terminal consumers', () => {
    afterEach(() => jest.restoreAllMocks());

    test.each(['stopped', 'failed'] as const)('appmgr does not activate a version after %s', async (status) => {
        const task = createTask();
        task.stop_requested_by_user = status === 'stopped';
        jest.spyOn(GlobalState, 'getInstance').mockReturnValue({
            taskManagerState: { getTask: () => task }
        } as unknown as GlobalState);
        const getApp = jest.spyOn(AppManagerStore, 'getApp').mockReturnValue({
            currentVersionId: 'old-version'
        } as ReturnType<typeof AppManagerStore.getApp>);
        const app = new AppMgrApplication();
        const activate = jest.spyOn(app, 'setCurrentVersion').mockImplementation(() => undefined as never);
        const refresh = jest.spyOn(app as any, 'refreshExternalApplications').mockImplementation(() => {});
        const emit = jest.spyOn(app, 'emitEvent').mockResolvedValue(undefined);
        const completion = (app as any)._handleTaskCompletion(task.task_id, 'test-app', 'new-version');
        expect(task.subscribers).toHaveLength(1);
        task.task_status = status;
        await task.sendSubscriptionFeedback();
        await completion;
        expect(getApp).not.toHaveBeenCalled();
        expect(activate).not.toHaveBeenCalled();
        expect(refresh).not.toHaveBeenCalled();
        expect(emit).not.toHaveBeenCalled();
        expect(task.subscribers).toHaveLength(0);
    });

    test('appmgr does not refresh after a system stop', async () => {
        const task = createTask();
        jest.spyOn(GlobalState, 'getInstance').mockReturnValue({
            taskManagerState: { getTask: () => task }
        } as unknown as GlobalState);
        const app = new AppMgrApplication();
        const getApp = jest.spyOn(AppManagerStore, 'getApp');
        const completion = (app as any)._handleTaskCompletion(task.task_id, 'test-app', 'new-version');
        task.stop('system');
        await task.sendSubscriptionFeedback();
        await completion;
        expect(task.stop_requested_by_user).toBe(false);
        expect(getApp).not.toHaveBeenCalled();
    });

    test('appmgr refreshes the current version after natural completion', async () => {
        const task = createTask();
        task.chat_context = new ChatContext();
        task.chat_context.appendMessage(new UserMessage('modify app'));
        task.chat_context.appendMessage(new AssistantMessage().appendText('Updated app.'));
        jest.spyOn(GlobalState, 'getInstance').mockReturnValue({
            taskManagerState: { getTask: () => task }
        } as unknown as GlobalState);
        jest.spyOn(AppManagerStore, 'getApp').mockReturnValue({
            currentVersionId: 'new-version'
        } as ReturnType<typeof AppManagerStore.getApp>);
        const app = new AppMgrApplication();
        const refresh = jest.spyOn(app as any, 'refreshExternalApplications').mockImplementation(() => {});
        const emit = jest.spyOn(app, 'emitEvent').mockResolvedValue(undefined);
        const completion = (app as any)._handleTaskCompletion(task.task_id, 'test-app', 'new-version');
        expect(task.subscribers).toHaveLength(1);
        task.task_status = 'stopped';
        await task.sendSubscriptionFeedback();
        await completion;
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(emit).toHaveBeenCalledWith('appUpdated', 'test-app', 'new-version');
        expect(task.subscribers).toHaveLength(0);
    });

    test.each([
        ['stopped', 0, '任务完成'],
        ['failed', 1, '任务失败']
    ] as const)('headless handles %s after receiving the terminal error chunk', async (status, code, label) => {
        Setting.updateInstanceData({ locale: 'zh-CN' });
        const task = createTask();
        const mode = { id: 'test', name: 'Test', icon: '', description: '' };
        jest.spyOn(task, 'getAgent').mockReturnValue({ agentId: 'test-agent' } as ReturnType<TaskState['getAgent']>);
        jest.spyOn(task, 'rebuildSystemPrompt').mockResolvedValue(undefined);
        jest.spyOn(task, 'submitUserMessage').mockResolvedValue({ status: 'ok' } as never);
        jest.spyOn(HarnessContext, 'createForMode').mockResolvedValue({
            grantTaskArtifactAccess: async () => {}
        } as unknown as HarnessContext);
        const flush = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
        const runner = Object.create(HeadlessRunner.prototype) as any;
        runner.args = { workspace: process.cwd() };
        runner.agentDecl = { agentId: 'test-agent' };
        runner.activeMode = mode;
        runner.taskManagerState = {
            createTask: () => task,
            refreshLazyTaskSystemPrompt: async () => false,
            flushAllPendingSaves: flush
        };
        runner.flushedParts = new Map();
        const output: string[] = [];
        jest.spyOn(process.stdout, 'write').mockImplementation((text) => {
            output.push(String(text));
            return true;
        });
        // process.exit must terminate execute(), including in the test.
        const exit = new Error('test process exit');
        const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {
            throw exit;
        });
        jest.replaceProperty(ApplicationRegistry, 'globalWorker', null);
        const execution = runner.execute('test');
        const result = expect(execution).rejects.toBe(exit);
        for (let i = 0; i < 20 && task.subscribers.length === 0; i++) await Promise.resolve();
        expect(task.subscribers).toHaveLength(1);
        // A message finalization snapshot must not end the headless subscription.
        task.publishTaskUpdate(
            {
                type: 'assistant_replace',
                task_id: task.task_id,
                task_status: status,
                finalized: true,
                message: task.chat_context.lastMessage()
            } as any,
            'test finalized snapshot'
        );
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(exitSpy).not.toHaveBeenCalled();
        expect(task.subscribers).toHaveLength(1);
        task.task_status = status;
        await task.sendSubscriptionFeedback();
        await result;
        expect(output.join('')).toContain('403 Forbidden');
        expect(output.join('')).toContain(label);
        expect(exitSpy).toHaveBeenCalledWith(code);
        expect(flush).toHaveBeenCalledTimes(1);
        expect(task.subscribers).toHaveLength(0);
    });
});
