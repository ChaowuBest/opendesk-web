import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import type { IpcMain } from 'electron';
import { BaseApplication, BaseWorker } from '../../../main/applications/base.js';
import { ApplicationRegistry, dispatchWorkerMessage } from '../../../main/applications/registry.js';
import { ServerChannel } from '../../../utils/channel.js';

/**
 * electron 版 applicationRegistry:streamCall 的启动期等待守护：worker 尚未 spawn 时
 * 应与 callWorker 一致地等待就绪（ensureGlobalWorkerReady），而不是立即返回
 * "global worker not initialized yet"。
 */

const ipcHandlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();

jest.unstable_mockModule('electron', () => ({
    ipcMain: {
        handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
            ipcHandlers.set(name, handler);
        },
        removeHandler: (name: string) => {
            ipcHandlers.delete(name);
        }
    },
    webContents: { fromId: () => undefined }
}));

class FakeServerChannel extends ServerChannel {
    protected attachInvoke(): () => void {
        return () => {};
    }

    protected attachSend(): () => void {
        return () => {};
    }

    sendTo(): void {}
    broadcast(): void {}
}

class StreamWorkerApplication extends BaseApplication {
    constructor(bundleName = 'demo') {
        super(bundleName, false);
    }

    getName(): string {
        return this.bundleName;
    }

    static getWorkerClass(): typeof BaseWorker {
        return BaseWorker;
    }
}

class WorkerlessStreamApplication extends BaseApplication {
    constructor() {
        super('workerless', false);
    }

    getName(): string {
        return 'Workerless';
    }
}

function makeEvent() {
    let destroyed = false;
    const send = jest.fn();
    const event = {
        sender: {
            id: 1,
            isDestroyed: () => destroyed
        },
        senderFrame: {
            send,
            isDestroyed: () => destroyed
        }
    };
    return { event, send, destroy: () => (destroyed = true) };
}

describe('electron applicationRegistry:streamCall worker readiness', () => {
    let disposeHandlers: (() => void) | undefined;
    let originalGlobalWorker: typeof ApplicationRegistry.globalWorker;
    let originalApplications: Map<string, BaseApplication>;

    beforeAll(async () => {
        const { registerApplicationRegistryHandlers } =
            await import('../../../main/handlers/electron/application-registry.js');
        const fakeIpcMain = {
            handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
                ipcHandlers.set(name, handler);
            },
            removeHandler: (name: string) => {
                ipcHandlers.delete(name);
            }
        } as unknown as IpcMain;
        disposeHandlers = registerApplicationRegistryHandlers(
            fakeIpcMain,
            async () => {},
            async () => {},
            new FakeServerChannel()
        );
    });

    beforeEach(() => {
        originalGlobalWorker = ApplicationRegistry.globalWorker;
        originalApplications = ApplicationRegistry.applications;
        ApplicationRegistry.applications = new Map<string, BaseApplication>([
            ['demo', new StreamWorkerApplication()],
            ['workerless', new WorkerlessStreamApplication()]
        ]);
        ApplicationRegistry.globalWorker = null;
        ApplicationRegistry.pendingStreamRequests.clear();
    });

    afterEach(() => {
        ApplicationRegistry.globalWorker = originalGlobalWorker;
        ApplicationRegistry.applications = originalApplications;
        ApplicationRegistry.pendingStreamRequests.clear();
    });

    test('streamCall waits for the global worker instead of failing immediately and cleans up stream frames', async () => {
        const streamCall = ipcHandlers.get('applicationRegistry:streamCall');
        expect(streamCall).toBeDefined();

        const { event, send } = makeEvent();
        let settled = false;
        const pending = Promise.resolve(streamCall!(event, 'demo', 'demoStream', 'chunk')).then((result) => {
            settled = true;
            return result;
        });

        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(settled).toBe(false);

        const postMessage = jest.fn();
        ApplicationRegistry.globalWorker = { postMessage } as never;

        const init = (await pending) as { status: string; requestId: string };
        expect(init.status).toBe('ok');
        expect(postMessage).toHaveBeenCalledWith(
            expect.objectContaining({ bundleName: 'demo', methodName: 'demoStream', stream: true })
        );
        const worker = ApplicationRegistry.getGlobalWorker();
        dispatchWorkerMessage({ type: 'response_chunk', id: init.requestId, chunk: 'part-1' }, worker);
        expect(send).toHaveBeenCalledWith(`applicationRegistry:streamChunk:${init.requestId}`, 'part-1', undefined);
        expect(ApplicationRegistry.pendingStreamRequests.size).toBe(1);

        dispatchWorkerMessage({ type: 'response_complete', id: init.requestId, status: 'ok' }, worker);
        expect(ApplicationRegistry.pendingStreamRequests.size).toBe(0);
    });

    test('streamCall still rejects a missing application without waiting', async () => {
        const streamCall = ipcHandlers.get('applicationRegistry:streamCall');

        const result = await Promise.race([
            Promise.resolve(streamCall!(makeEvent().event, 'missing-bundle', 'demoStream')),
            new Promise((resolve) => setTimeout(() => resolve('waited-for-worker'), 200))
        ]);
        expect(result).toEqual({ status: 'error', message: 'application missing-bundle not found' });
    });

    test('streamCall rejects a workerless application without waiting for global worker', async () => {
        const streamCall = ipcHandlers.get('applicationRegistry:streamCall');

        const result = await Promise.race([
            Promise.resolve(streamCall!(makeEvent().event, 'workerless', 'demoStream')),
            new Promise((resolve) => setTimeout(() => resolve('waited-for-worker'), 200))
        ]);
        expect(result).toEqual({ status: 'error', message: 'worker workerless not found' });
    });

    test('streamCall does not start a stream when the caller frame is destroyed while waiting', async () => {
        const streamCall = ipcHandlers.get('applicationRegistry:streamCall');
        const { event, destroy } = makeEvent();

        const pending = Promise.resolve(streamCall!(event, 'demo', 'demoStream'));
        await new Promise((resolve) => setTimeout(resolve, 30));
        destroy();

        const postMessage = jest.fn();
        ApplicationRegistry.globalWorker = { postMessage } as never;
        const result = (await pending) as { status: string };
        expect(result.status).toBe('error');
        expect(postMessage).not.toHaveBeenCalled();
        expect(ApplicationRegistry.pendingStreamRequests.size).toBe(0);
    });

    test('streamCall cleans pendingStreamRequests when postMessage throws synchronously', async () => {
        const streamCall = ipcHandlers.get('applicationRegistry:streamCall');
        ApplicationRegistry.globalWorker = {
            postMessage: jest.fn(() => {
                throw new Error('Worker is not running');
            })
        } as never;

        const result = (await streamCall!(makeEvent().event, 'demo', 'demoStream')) as { status: string };
        expect(result.status).toBe('error');
        expect(ApplicationRegistry.pendingStreamRequests.size).toBe(0);
    });

    test('streamCall stops when the caller frame is gone even if its webContents is still alive', async () => {
        const streamCall = ipcHandlers.get('applicationRegistry:streamCall');
        let frameGone = false;
        const event = {
            sender: { id: 1, isDestroyed: () => false },
            get senderFrame() {
                return frameGone ? null : { send: jest.fn(), isDestroyed: () => false };
            }
        };

        const pending = Promise.resolve(streamCall!(event, 'demo', 'demoStream'));
        await new Promise((resolve) => setTimeout(resolve, 30));
        // frame 已销毁（senderFrame 变为 null）但窗口还活着：不能往 worker 发流，也不能留挂起登记
        frameGone = true;

        const postMessage = jest.fn();
        ApplicationRegistry.globalWorker = { postMessage } as never;
        const result = (await pending) as { status: string };
        expect(result.status).toBe('error');
        expect(postMessage).not.toHaveBeenCalled();
        expect(ApplicationRegistry.pendingStreamRequests.size).toBe(0);
    });

    afterAll(() => {
        disposeHandlers?.();
    });
});
