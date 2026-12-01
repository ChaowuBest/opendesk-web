import { jest } from '@jest/globals';
import { AssistantMessage, ChatContext, UserMessage } from '../../../main/aikernel/messages.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { registerOpenClawMethods } from '../../../main/applications/devicemgr/gateway-methods.js';
import type { DeviceGateway, GatewayMethodHandler } from '../../../main/applications/devicemgr/gateway.js';

describe('gateway terminal replies', () => {
    afterEach(() => jest.restoreAllMocks());

    test.each(['stopped', 'failed'] as const)('%s closes the stream without hiding failure', async (status) => {
        const task = new TaskState(new TaskManagerState());
        task.chat_context = new ChatContext();
        task.chat_context.appendMessage(new UserMessage('hello'));
        const assistant = new AssistantMessage().appendText('partial reply');
        if (status === 'failed') assistant.appendError('Model error', '403 Forbidden');
        task.chat_context.appendMessage(assistant);
        jest.spyOn(task, 'getAgentMode').mockReturnValue({} as never);
        jest.spyOn(task, 'rebuildSystemPrompt').mockResolvedValue(undefined);
        jest.spyOn(task, 'submitUserMessage').mockImplementation(async () => {
            task.task_status = 'running';
            return { status: 'ok' } as never;
        });
        let handlers!: Record<string, GatewayMethodHandler>;
        const events: any[] = [];
        registerOpenClawMethods(
            {
                registerMethods: (registered: Record<string, GatewayMethodHandler>) => {
                    handlers = registered;
                },
                sendEventToConnection: (_conn: string, _event: string, payload: unknown) => events.push(payload)
            } as unknown as DeviceGateway,
            {
                taskManagerState: {
                    createTask: () => task,
                    initHarness: async () => undefined
                } as unknown as TaskManagerState,
                workspace: process.cwd()
            }
        );
        const execution = handlers['chat.send'](
            { connId: task.task_id } as never,
            {} as never,
            { message: 'hello' },
            () => {}
        );
        for (let i = 0; i < 30 && task.subscribers.length < 2; i++) await Promise.resolve();
        expect(task.subscribers).toHaveLength(2);
        task.task_status = status;
        await task.sendSubscriptionFeedback();
        await execution;
        expect(task.subscribers).toHaveLength(0);
        expect(events.at(-1)).toMatchObject({ state: status === 'failed' ? 'error' : 'final' });
        if (status === 'failed') {
            expect(events.some((event) => event.state === 'final')).toBe(false);
            expect(events.at(-1).errorMessage).toBe('403 Forbidden');
        }
    });
});
