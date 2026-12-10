import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import type { AskUserProvider, ExitPlanModeProvider } from '../../../main/aikernel/interaction/contracts.js';
import type { TaskState, TaskUpdateChunk } from '../../../main/aikernel/states/tasks.js';
import type { PermissionPromptProvider } from '../../../main/aikernel/security/permission.js';
import type { PlatformNetworkConfig } from '../../../platforms/base.js';

const fetchWithResolvedProxyMock =
    jest.fn<(input: string | URL, init?: RequestInit, options?: Record<string, unknown>) => Promise<Response>>();
const createInteractionToolsetMock = jest.fn<(...args: unknown[]) => object>();
const serializeTaskUpdateForRenderMock = jest.fn<(chunk: unknown) => object>((chunk) => ({ serialized: chunk }));

jest.unstable_mockModule('../../../platforms/proxy-fetch.js', () => ({
    fetchWithResolvedProxy: fetchWithResolvedProxyMock
}));

jest.unstable_mockModule('../../../main/aikernel/interaction/tools.js', () => ({
    createInteractionToolset: createInteractionToolsetMock
}));

jest.unstable_mockModule('../../../main/aikernel/states/tasks.js', () => ({
    BaseTaskManagerUpdateSubscriber: class {},
    BaseTaskUpdateSubscriber: class {
        subscription_id = 'web-test-subscription';
    }
}));

jest.unstable_mockModule('../../../main/aikernel/task/update-render.js', () => ({
    serializeTaskUpdateForRender: serializeTaskUpdateForRenderMock
}));

jest.unstable_mockModule('../../../platforms/applications.js', () => ({
    getGuiApplicationClasses: () => [],
    getWebApplicationClasses: () => []
}));

jest.unstable_mockModule('../../../main/applications/mobileaccess/app.js', () => ({
    MobileAccessApplication: class {}
}));

const { WebPlatform, WebTaskUpdateSubscriber, createWebChannelEventPublisher } =
    await import('../../../platforms/web.js');

function networkConfig(overrides: Partial<PlatformNetworkConfig> = {}): PlatformNetworkConfig {
    return {
        no_ssl: false,
        use_proxy: 'system',
        custom_proxy_addr: '',
        no_proxy: '',
        ...overrides
    };
}

describe('WebPlatform', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        fetchWithResolvedProxyMock.mockResolvedValue(new Response('ok'));
    });

    test('routes requests through the configured custom proxy', async () => {
        const platform = new WebPlatform({
            getEffectiveWorkspace: () => '/workspace',
            permissionPromptProvider: { prompt: async () => ({ decision: 'deny', rememberScope: 'none' }) },
            askUserProvider: { prompt: async () => ({ answers: {} }) },
            getNetworkConfig: () =>
                networkConfig({
                    use_proxy: 'custom',
                    custom_proxy_addr: 'http://proxy.example.test:8080',
                    no_ssl: true
                })
        });

        await platform.fetch('https://api.example.test/v1');

        expect(fetchWithResolvedProxyMock).toHaveBeenCalledWith(
            new URL('https://api.example.test/v1'),
            undefined,
            expect.objectContaining({
                proxyUrl: 'http://proxy.example.test:8080',
                useEnvironmentProxy: false,
                bypassProxy: false,
                skipTlsVerification: true
            })
        );
    });

    test('bypasses the custom proxy for hosts in the configured no_proxy list', async () => {
        const platform = new WebPlatform({
            getEffectiveWorkspace: () => '/workspace',
            permissionPromptProvider: { prompt: async () => ({ decision: 'deny', rememberScope: 'none' }) },
            askUserProvider: { prompt: async () => ({ answers: {} }) },
            getNetworkConfig: () =>
                networkConfig({
                    use_proxy: 'custom',
                    custom_proxy_addr: 'http://proxy.example.test:8080',
                    no_proxy: 'internal.example.test'
                })
        });

        await platform.fetch('https://internal.example.test/api');

        expect(fetchWithResolvedProxyMock).toHaveBeenCalledWith(
            new URL('https://internal.example.test/api'),
            undefined,
            expect.objectContaining({
                proxyUrl: null,
                useEnvironmentProxy: false,
                bypassProxy: true
            })
        );
    });

    test('injects server-provided interaction providers into the task harness', async () => {
        const permissionPromptProvider: PermissionPromptProvider = {
            prompt: async () => ({ decision: 'deny', rememberScope: 'none' })
        };
        const askUserProvider: AskUserProvider = { prompt: async () => ({ answers: {} }) };
        const exitPlanModeProvider: ExitPlanModeProvider = {
            promptAndSwitch: async () => ({ action: 'continue-editing' })
        };
        const interactionToolset = {};
        createInteractionToolsetMock.mockReturnValue(interactionToolset);
        const platform = new WebPlatform({
            getEffectiveWorkspace: () => '/workspace',
            permissionPromptProvider,
            askUserProvider,
            exitPlanModeProvider,
            getNetworkConfig: () => networkConfig()
        });
        const task = { harnessContext: {} } as unknown as TaskState;

        await platform.initPlatformHarness(task);

        expect(task.harnessContext.permissionPrompt).toBe(permissionPromptProvider);
        expect(task.interactionToolset).toBe(interactionToolset);
        expect(createInteractionToolsetMock).toHaveBeenCalledWith(askUserProvider, exitPlanModeProvider);
    });

    test('supports overriding getWorkerPath and falls back to base implementation', () => {
        const defaultPlatform = new WebPlatform({
            getEffectiveWorkspace: () => '/workspace',
            permissionPromptProvider: { prompt: async () => ({ decision: 'deny', rememberScope: 'none' }) },
            askUserProvider: { prompt: async () => ({ answers: {} }) }
        });
        expect(defaultPlatform.getWorkerPath()).toBe(process.argv[1]);

        const customPlatform = new WebPlatform({
            getEffectiveWorkspace: () => '/workspace',
            permissionPromptProvider: { prompt: async () => ({ decision: 'deny', rememberScope: 'none' }) },
            askUserProvider: { prompt: async () => ({ answers: {} }) },
            getWorkerPath: () => '/custom/worker.js'
        });
        expect(customPlatform.getWorkerPath()).toBe('/custom/worker.js');
    });
});

test('createWebChannelEventPublisher broadcasts or targets a sender via ServerChannel', () => {
    const channel = {
        sendTo: jest.fn(),
        broadcast: jest.fn()
    };

    createWebChannelEventPublisher(channel as never).publish('taskManager:taskListUpdate', [{ id: '1' }]);
    expect(channel.broadcast).toHaveBeenCalledWith('taskManager:taskListUpdate', [{ id: '1' }]);

    createWebChannelEventPublisher(channel as never, 'client-42').publish('taskManager:taskUpdate:1', { ok: true });
    expect(channel.sendTo).toHaveBeenCalledWith('client-42', 'taskManager:taskUpdate:1', { ok: true });
});

test('WebTaskUpdateSubscriber publishes serialized task updates through the web event publisher', () => {
    const publisher = { publish: jest.fn(), isAvailable: () => true };
    const subscriber = new WebTaskUpdateSubscriber(publisher);
    const update = { type: 'assistant' } as TaskUpdateChunk;

    subscriber.send(update, 7);

    expect(serializeTaskUpdateForRenderMock).toHaveBeenCalledWith(update);
    expect(publisher.publish).toHaveBeenCalledWith('taskManager:taskUpdate:web-test-subscription', {
        serialized: update,
        task_update_sequence: 7
    });
});
