import { describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import {
    installApplicationFrameProxies,
    registerApplicationFrameProxyHost
} from '../../../renderer/scripts/application-frame-proxy.js';

const CHANNEL = 'OD_FRAME_API';

function dispatchMessage(window: any, data: unknown, source?: unknown): void {
    const event = new window.Event('message');
    Object.defineProperty(event, 'data', { value: data });
    if (source) {
        Object.defineProperty(event, 'source', { value: source });
    }
    window.dispatchEvent(event);
}

describe('application frame task manager proxy', () => {
    test('the guest renews embedded task views and stops the heartbeat before a failed unsubscribe', async () => {
        const { window } = parseHTML('<html><body></body></html>');
        const postMessage = jest.fn();
        const setInterval = jest.fn((_tick: () => void, _delay: number) => 7);
        const clearInterval = jest.fn();
        Object.defineProperty(window, 'parent', { value: { postMessage }, configurable: true });
        Object.assign(globalThis, { window, document: window.document });
        const originalSetInterval = window.setInterval;
        const originalClearInterval = window.clearInterval;
        window.setInterval = setInterval as typeof window.setInterval;
        window.clearInterval = clearInterval as typeof window.clearInterval;
        try {
            installApplicationFrameProxies('widget');
            const api = window.taskManagerAPI;
            const subscribing = api.subscribeTaskUpdate('embedded', jest.fn(), true);
            const subscribe = postMessage.mock.calls[0][0];
            dispatchMessage(window, { channel: CHANNEL, requestId: subscribe.requestId, result: 'view-id' });
            await subscribing;
            expect(subscribe.args).toEqual(['embedded', true]);
            expect(setInterval).toHaveBeenCalledWith(expect.any(Function), 60_000);

            const [[tick]] = setInterval.mock.calls;
            tick();
            const heartbeat = postMessage.mock.lastCall![0];
            expect(heartbeat).toMatchObject({
                api: 'taskManager',
                method: 'renewTaskViewMemory',
                args: ['embedded', 'view-id']
            });
            dispatchMessage(window, { channel: CHANNEL, requestId: heartbeat.requestId, result: true });

            const unsubscribing = api.unsubscribeTaskUpdate('embedded', 'view-id');
            expect(clearInterval).toHaveBeenCalledWith(7);
            const unsubscribe = postMessage.mock.lastCall![0];
            dispatchMessage(window, { channel: CHANNEL, requestId: unsubscribe.requestId, error: 'deleted' });
            await expect(unsubscribing).rejects.toThrow('deleted');

            const interrupted = api.subscribeTaskUpdate('embedded', jest.fn(), true);
            const pendingRequest = postMessage.mock.lastCall![0];
            const pagehide = new window.Event('pagehide');
            Object.defineProperty(pagehide, 'persisted', { value: true, configurable: true });
            window.dispatchEvent(pagehide);
            expect(postMessage.mock.lastCall![0]).toBe(pendingRequest);
            Object.defineProperty(pagehide, 'persisted', { value: false });
            window.dispatchEvent(pagehide);
            expect(postMessage.mock.lastCall![0]).toEqual({
                channel: CHANNEL,
                type: 'cancelTaskSubscription',
                requestId: pendingRequest.requestId
            });
            await expect(interrupted).rejects.toMatchObject({ name: 'AbortError' });
            dispatchMessage(window, { channel: CHANNEL, requestId: pendingRequest.requestId, result: 'late-view' });
            expect(setInterval).toHaveBeenCalledTimes(1);
        } finally {
            window.setInterval = originalSetInterval;
            window.clearInterval = originalClearInterval;
            Reflect.deleteProperty(window, '__odFrameProxyListener');
            Reflect.deleteProperty(window, 'taskManagerAPI');
            Reflect.deleteProperty(window, 'applicationAPI');
        }
    });

    test('bridges task callbacks and falls back to file requests when the host has no fsAPI', async () => {
        const { window } = parseHTML('<html><body></body></html>');
        const postMessage = jest.fn();
        Object.defineProperty(window, 'parent', { value: { postMessage } });
        Object.assign(globalThis, { window, document: window.document });

        expect(installApplicationFrameProxies('mailbox')).toBe(true);

        const taskUpdate = jest.fn();
        const subscriptionPromise = (window as any).taskManagerAPI.subscribeTaskUpdate('task-1', taskUpdate);
        const subscriptionRequest = postMessage.mock.calls[0][0];
        expect(subscriptionRequest).toMatchObject({
            channel: CHANNEL,
            api: 'taskManager',
            method: 'subscribeTaskUpdate',
            args: ['task-1']
        });
        expect(subscriptionRequest.args).toHaveLength(1);

        dispatchMessage(window, {
            channel: CHANNEL,
            requestId: subscriptionRequest.requestId,
            result: 'subscription-1'
        });
        await expect(subscriptionPromise).resolves.toBe('subscription-1');
        dispatchMessage(window, {
            channel: CHANNEL,
            type: 'taskUpdate',
            requestId: subscriptionRequest.requestId,
            progress: { task_status: 'running' }
        });
        expect(taskUpdate).toHaveBeenCalledWith({ task_status: 'running' });

        const toolCallback = jest.fn(async () => ({ draft: 'reply' }));
        const attachPromise = (window as any).taskManagerAPI.attachToolset(
            'task-1',
            { name: 'mailbox', tools: [] },
            toolCallback
        );
        const attachRequest = postMessage.mock.calls[1][0];
        expect(attachRequest).toMatchObject({
            channel: CHANNEL,
            api: 'taskManager',
            method: 'attachToolset',
            args: ['task-1', { name: 'mailbox', tools: [] }]
        });
        expect(attachRequest.args).toHaveLength(2);

        dispatchMessage(window, {
            channel: CHANNEL,
            requestId: attachRequest.requestId,
            result: null
        });
        await expect(attachPromise).resolves.toBeNull();
        dispatchMessage(window, {
            channel: CHANNEL,
            type: 'toolCall',
            callbackId: attachRequest.requestId,
            callId: 'call-1',
            toolName: 'draftReply',
            args: { tone: 'friendly' }
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(toolCallback).toHaveBeenCalledWith('draftReply', { tone: 'friendly' });
        expect(postMessage.mock.calls[2][0]).toEqual({
            channel: CHANNEL,
            type: 'toolCallResult',
            callId: 'call-1',
            result: { draft: 'reply' }
        });

        const unsubscribePromise = (window as any).taskManagerAPI.unsubscribeTaskUpdate('task-1', 'subscription-1');
        const unsubscribeRequest = postMessage.mock.calls[3][0];
        dispatchMessage(window, {
            channel: CHANNEL,
            requestId: unsubscribeRequest.requestId,
            result: null
        });
        await expect(unsubscribePromise).resolves.toBeUndefined();

        dispatchMessage(window, {
            channel: CHANNEL,
            type: 'taskUpdate',
            requestId: subscriptionRequest.requestId,
            progress: { task_status: 'stopped' }
        });
        expect(taskUpdate).toHaveBeenCalledTimes(1);

        const listPromise = (window as any).taskManagerAPI.listFrontendTailCardSections('task-1');
        const listRequest = postMessage.mock.calls[4][0];
        expect(listRequest).toMatchObject({
            channel: CHANNEL,
            api: 'taskManager',
            method: 'listFrontendTailCardSections',
            args: ['task-1']
        });
        dispatchMessage(window, {
            channel: CHANNEL,
            requestId: listRequest.requestId,
            result: [{ id: 'renderer.context', content: 'opaque' }]
        });
        await expect(listPromise).resolves.toEqual([{ id: 'renderer.context', content: 'opaque' }]);

        const setPromise = (window as any).taskManagerAPI.setFrontendTailCardSection('task-1', 'id', 'content');
        const setRequest = postMessage.mock.calls[5][0];
        expect(setRequest).toMatchObject({
            channel: CHANNEL,
            api: 'taskManager',
            method: 'setFrontendTailCardSection',
            args: ['task-1', 'id', 'content']
        });
        dispatchMessage(window, {
            channel: CHANNEL,
            requestId: setRequest.requestId,
            error: 'write failed'
        });
        await expect(setPromise).rejects.toThrow('write failed');

        const selecting = window.fsAPI.selectFile();
        const request = postMessage.mock.lastCall![0];
        expect(request).toMatchObject({ api: 'fs', method: 'selectFile', args: [] });
        dispatchMessage(window, { channel: CHANNEL, requestId: request.requestId, result: ['/tmp/report.csv'] });
        await expect(selecting).resolves.toEqual(['/tmp/report.csv']);
    });

    test('host relays task events and application tool results', async () => {
        const { window } = parseHTML('<html><body></body></html>');
        Object.assign(globalThis, { window, document: window.document });
        const source = { postMessage: jest.fn() };
        let hostTaskUpdate: ((progress: unknown) => void) | null = null;
        let hostToolCallback: ((toolName: string, args: unknown) => Promise<unknown>) | null = null;
        let finishDelayedSubscription!: (id: string) => void;
        (window as any).taskManagerAPI = {
            subscribeTaskUpdate: jest.fn(async (_taskId: string, callback: (progress: unknown) => void) => {
                hostTaskUpdate = callback;
                return 'subscription-host';
            }),
            renewTaskViewMemory: jest.fn(async () => true),
            unsubscribeTaskUpdate: jest.fn(async () => undefined),
            attachToolset: jest.fn(
                async (
                    _taskId: string,
                    _toolset: unknown,
                    callback: (toolName: string, args: unknown) => Promise<unknown>
                ) => {
                    hostToolCallback = callback;
                }
            )
        };

        registerApplicationFrameProxyHost();
        dispatchMessage(
            window,
            {
                channel: CHANNEL,
                requestId: 'subscription-request',
                api: 'taskManager',
                method: 'subscribeTaskUpdate',
                args: ['task-1', true]
            },
            source
        );
        await Promise.resolve();
        await Promise.resolve();
        expect(source.postMessage).toHaveBeenCalledWith(
            { channel: CHANNEL, requestId: 'subscription-request', result: 'subscription-host' },
            '*'
        );
        expect(window.taskManagerAPI.subscribeTaskUpdate).toHaveBeenCalledWith(
            'task-1',
            expect.any(Function),
            true,
            false
        );
        const heartbeat = {
            channel: CHANNEL,
            requestId: 'heartbeat-request',
            api: 'taskManager',
            method: 'renewTaskViewMemory',
            args: ['task-1', 'subscription-host']
        };
        dispatchMessage(window, heartbeat, { postMessage: jest.fn() });
        expect(window.taskManagerAPI.renewTaskViewMemory).not.toHaveBeenCalled();
        dispatchMessage(window, heartbeat, source);
        expect(window.taskManagerAPI.renewTaskViewMemory).toHaveBeenCalledWith('task-1', 'subscription-host');

        hostTaskUpdate?.({ task_status: 'running' });
        expect(source.postMessage).toHaveBeenCalledWith(
            {
                channel: CHANNEL,
                type: 'taskUpdate',
                requestId: 'subscription-request',
                progress: { task_status: 'running' }
            },
            '*'
        );

        dispatchMessage(
            window,
            {
                channel: CHANNEL,
                requestId: 'attach-request',
                api: 'taskManager',
                method: 'attachToolset',
                args: ['task-1', { name: 'mailbox', tools: [] }]
            },
            source
        );
        await Promise.resolve();
        await Promise.resolve();
        expect(hostToolCallback).not.toBeNull();

        const toolResultPromise = hostToolCallback?.('draftReply', { tone: 'friendly' });
        const toolCall = source.postMessage.mock.calls.find(([message]) => message.type === 'toolCall')?.[0];
        expect(toolCall).toMatchObject({
            channel: CHANNEL,
            type: 'toolCall',
            callbackId: 'attach-request',
            toolName: 'draftReply',
            args: { tone: 'friendly' }
        });
        dispatchMessage(window, {
            channel: CHANNEL,
            type: 'toolCallResult',
            callId: toolCall.callId,
            result: 'drafted reply'
        });
        await expect(toolResultPromise).resolves.toBe('drafted reply');

        const delayed = new Promise<string>((resolve) => {
            finishDelayedSubscription = resolve;
        });
        (window.taskManagerAPI.subscribeTaskUpdate as jest.Mock).mockReturnValueOnce(delayed);
        dispatchMessage(
            window,
            {
                channel: CHANNEL,
                requestId: 'leaving-guest',
                api: 'taskManager',
                method: 'subscribeTaskUpdate',
                args: ['task-1', true]
            },
            source
        );
        dispatchMessage(
            window,
            {
                channel: CHANNEL,
                type: 'cancelTaskSubscription',
                requestId: 'leaving-guest'
            },
            source
        );
        finishDelayedSubscription('late-host-id');
        await Promise.resolve();
        await Promise.resolve();
        expect(window.taskManagerAPI.unsubscribeTaskUpdate).toHaveBeenCalledWith('task-1', 'late-host-id');
        expect(source.postMessage).not.toHaveBeenCalledWith(
            expect.objectContaining({ requestId: 'leaving-guest', result: 'late-host-id' }),
            '*'
        );

        dispatchMessage(
            window,
            { channel: CHANNEL, type: 'cancelTaskSubscription', requestId: 'subscription-request' },
            source
        );
        expect(window.taskManagerAPI.unsubscribeTaskUpdate).toHaveBeenCalledWith('task-1', 'subscription-host');
    });
});

describe('application frame host API 借用', () => {
    test('同源应用按引用借用宿主的语言设置和完整文件接口', () => {
        const postMessage = jest.fn();
        const hostLocaleAPI = {
            getLocalePacks: () => null,
            onLocalePacksChanged: () => () => undefined
        };
        const hostSettingAPI = { loadSettingObject: jest.fn(async () => ({})) };
        // 用普通对象模拟子帧窗口：linkedom 的 Window 实例间共享属性定义，
        // 其他用例已 define 过的 parent 属性在本用例无法重复定义
        const childWindow: Record<string, unknown> = {
            addEventListener: jest.fn(),
            postMessage: jest.fn()
        };
        const fsAPI = { selectFile: jest.fn(), getFilePath: jest.fn(), watchFile: jest.fn() };
        childWindow.parent = { postMessage, localeAPI: hostLocaleAPI, settingAPI: hostSettingAPI, fsAPI };
        Object.assign(globalThis, { window: childWindow });

        expect(installApplicationFrameProxies('todomgr')).toBe(true);
        // 借用必须是同一引用：翻译器按调用时序读取最新快照，且回调注册在宿主 preload 侧
        expect(childWindow.localeAPI).toBe(hostLocaleAPI);
        expect(childWindow.settingAPI).toBe(hostSettingAPI);
        expect(childWindow.fsAPI === fsAPI).toBe(true);
    });
});
