import { jest } from '@jest/globals';
import { AssistantMessage, ChatContext, UserMessage } from '../../../main/aikernel/messages.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { GlobalState } from '../../../main/aikernel/states/global.js';
import { AgentRegistry } from '../../../main/aikernel/agents/registry.js';
import { HarnessContext } from '../../../main/aikernel/security/harness.js';
import { LLM } from '../../../main/aikernel/llm.js';
import { Setting } from '../../../main/utils/setting.js';
import { AbstractPlatform, setPlatform } from '../../../platforms/base.js';

const handlers = new Map<string, (...args: any[]) => Promise<any>>();
jest.unstable_mockModule('electron', () => ({
    ipcMain: { handle: (name: string, handler: any) => handlers.set(name, handler) }
}));
jest.unstable_mockModule('../../../main/aikernel/security/electronPrompt.js', () => ({
    ElectronPermissionPromptProvider: class {}
}));
let registerDesktopAPIHandlers: (typeof import('../../../main/windows/handlers.js'))['registerDesktopAPIHandlers'];
beforeAll(async () => {
    // Electron mocks must be installed before loading the handlers module.
    ({ registerDesktopAPIHandlers } = await import('../../../main/windows/handlers.js'));
});

class TestPlatform extends AbstractPlatform {
    getName() {
        return 'test';
    }
    getEffectiveWorkspace() {
        return process.cwd();
    }
    async initPlatformHarness() {}
    async fetch() {
        return new Response('{}');
    }
}

describe('desktop card terminal output', () => {
    afterEach(() => jest.restoreAllMocks());
    test.each([true, false])('failed turn with usable HTML = %s', async (hasHtml) => {
        setPlatform(new TestPlatform());
        const task = new TaskState(new TaskManagerState());
        task.chat_context = new ChatContext();
        task.chat_context.appendMessage(new UserMessage('card'));
        const assistant = new AssistantMessage();
        if (hasHtml) assistant.appendText('<section>usable card</section>');
        assistant.appendError('Model error', '403 Forbidden');
        task.chat_context.appendMessage(assistant);
        jest.spyOn(GlobalState, 'getInstance').mockReturnValue({
            taskManagerState: { createTask: () => task }
        } as never);
        jest.spyOn(AgentRegistry, 'getMainAgent').mockReturnValue({ supportedModes: () => [{ id: 'solo' }] } as never);
        jest.spyOn(HarnessContext, 'createForMode').mockResolvedValue({
            grantTaskArtifactAccess: async () => {}
        } as never);
        jest.spyOn(Setting.getInstance(), 'getEffectiveWorkspace').mockReturnValue(process.cwd());
        jest.spyOn(task, 'ensureValidModelOrFallback').mockReturnValue('mock');
        jest.spyOn(LLM, 'getMinimalReasoningEffort').mockReturnValue(undefined);
        jest.spyOn(task, 'rebuildSystemPrompt').mockResolvedValue(undefined);
        jest.spyOn(task, 'submitUserMessage').mockImplementation(async () => {
            task.task_status = 'running';
            return { status: 'ok' } as never;
        });
        registerDesktopAPIHandlers();
        const execution = handlers.get('desktop:generateCardContent')!({}, { prompt: 'card' });
        for (let i = 0; i < 30 && task.subscribers.length === 0; i++) await Promise.resolve();
        expect(task.subscribers).toHaveLength(1);
        task.task_status = 'failed';
        await task.sendSubscriptionFeedback();
        const result = await execution;
        expect(task.subscribers).toHaveLength(0);
        if (hasHtml) {
            expect(result).toMatchObject({ status: 'ok', data: { html: '<section>usable card</section>' } });
        } else {
            expect(result).toMatchObject({ status: 'error', message: '403 Forbidden' });
        }
    });
});
