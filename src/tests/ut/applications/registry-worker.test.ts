import { jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { z } from 'zod';
import { BaseApplication, BaseWorker } from '../../../main/applications/base.js';
import {
    ApplicationRegistry,
    WORKER_SYNC_TIMEOUT_MS,
    notifyWorkerFeatureUpdate
} from '../../../main/applications/registry.js';
import { Setting, setCustomOpendeskDirectory } from '../../../main/utils/setting.js';

let workerlessConfigChangedCount = 0;
let workerBackedConfigChangedCount = 0;

class WorkerlessTestApplication extends BaseApplication {
    constructor() {
        super('workerless-test', false);
    }

    getName(): string {
        return 'Workerless Test';
    }

    static getConfigSchema(): z.ZodObject<any> {
        return z.object({
            enabled: z.boolean().default(true)
        });
    }

    onConfigChanged(): void {
        workerlessConfigChangedCount += 1;
    }
}

class WorkerBackedTestApplication extends BaseApplication {
    constructor() {
        super('worker-backed-test', false);
    }

    getName(): string {
        return 'Worker Backed Test';
    }

    static getWorkerClass(): typeof BaseWorker {
        return BaseWorker;
    }

    static getConfigSchema(): z.ZodObject<any> {
        return z.object({
            enabled: z.boolean().default(true)
        });
    }

    onConfigChanged(): void {
        workerBackedConfigChangedCount += 1;
    }
}

function makeTempDir(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-registry-worker-test-'));
}

describe('ApplicationRegistry worker notifications', () => {
    let tempDir: string;
    let originalApplications: Map<string, BaseApplication>;
    let originalGlobalWorker: typeof ApplicationRegistry.globalWorker;
    let originalCallbacks: Map<string, () => void>;

    beforeEach(() => {
        tempDir = makeTempDir();
        setCustomOpendeskDirectory(tempDir);
        Setting.clearCache();
        workerlessConfigChangedCount = 0;
        workerBackedConfigChangedCount = 0;
        originalApplications = ApplicationRegistry.applications;
        originalGlobalWorker = ApplicationRegistry.globalWorker;
        originalCallbacks = Setting.applicationConfigChangedCallbacks;
        ApplicationRegistry.applications = new Map();
        ApplicationRegistry.globalWorker = null;
        Setting.applicationConfigChangedCallbacks = new Map();
    });

    afterEach(() => {
        ApplicationRegistry.applications = originalApplications;
        ApplicationRegistry.globalWorker = originalGlobalWorker;
        Setting.applicationConfigChangedCallbacks = originalCallbacks;
        Setting.clearCache();
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('does not notify global worker for applications without a worker class', () => {
        const postMessage = jest.fn();
        ApplicationRegistry.globalWorker = { postMessage } as any;
        ApplicationRegistry.registerApplication(new WorkerlessTestApplication());

        const setting = Setting.getInstance();
        setting.setData({
            ...setting.getData(),
            applications: {
                ...setting.getData().applications,
                'workerless-test': { enabled: false }
            }
        });

        expect(workerlessConfigChangedCount).toBe(1);
        expect(postMessage).not.toHaveBeenCalled();
    });

    test('keeps notifying global worker for applications with a worker class', () => {
        const postMessage = jest.fn();
        ApplicationRegistry.globalWorker = { postMessage } as any;
        ApplicationRegistry.registerApplication(new WorkerBackedTestApplication());

        const setting = Setting.getInstance();
        setting.setData({
            ...setting.getData(),
            applications: {
                ...setting.getData().applications,
                'worker-backed-test': { enabled: false }
            }
        });

        expect(workerBackedConfigChangedCount).toBe(1);
        expect(postMessage).toHaveBeenCalledWith({
            bundleName: 'worker-backed-test',
            methodName: 'applicationConfigChanged',
            args: [{ enabled: false }]
        });
    });

    test('callWorker returns before posting when application has no worker class', async () => {
        const postMessage = jest.fn();
        ApplicationRegistry.globalWorker = { postMessage } as any;
        ApplicationRegistry.registerApplication(new WorkerlessTestApplication());

        const result = await ApplicationRegistry.callWorker('workerless-test', 'applicationConfigChanged', {
            enabled: false
        });

        expect(result).toEqual({
            status: 'error',
            message: 'worker workerless-test not found'
        });
        expect(postMessage).not.toHaveBeenCalled();
    });
});

describe('ApplicationRegistry.callWorker worker readiness', () => {
    let originalGlobalWorker: typeof ApplicationRegistry.globalWorker;
    let originalApplications: Map<string, BaseApplication>;

    beforeEach(() => {
        originalGlobalWorker = ApplicationRegistry.globalWorker;
        originalApplications = ApplicationRegistry.applications;
        ApplicationRegistry.applications = new Map();
        ApplicationRegistry.globalWorker = null;
        ApplicationRegistry.pendingRequests.clear();
    });

    afterEach(() => {
        ApplicationRegistry.globalWorker = originalGlobalWorker;
        ApplicationRegistry.applications = originalApplications;
        ApplicationRegistry.pendingRequests.clear();
    });

    /**
     * 启动竞态复现：主窗口加载与 initializePluginHost 等初始化并行，renderer 的
     * mailbox 徽标（getAllNewEmailCounts）可能先于 spawnGlobalWorker 到达主进程。
     * 原实现立即返回 'global worker not initialized yet'，在开发者工具里表现为
     * "calling application failed" + "Failed to update mailbox badge" 两条报错。
     */
    test('callWorker waits for the global worker to spawn instead of failing immediately', async () => {
        ApplicationRegistry.applications.set('worker-backed-test', new WorkerBackedTestApplication());

        let settled = false;
        const pending = ApplicationRegistry.callWorker('worker-backed-test', 'getAllNewEmailCounts').then((result) => {
            settled = true;
            return result;
        });

        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(settled).toBe(false);

        const postMessage = jest.fn((message: { requestId?: string }) => {
            ApplicationRegistry.pendingRequests.get(message.requestId!)?.resolve({});
        });
        ApplicationRegistry.globalWorker = { postMessage } as any;

        await expect(pending).resolves.toEqual({ status: 'ok', data: {} });
        expect(postMessage).toHaveBeenCalledWith(
            expect.objectContaining({ bundleName: 'worker-backed-test', methodName: 'getAllNewEmailCounts' })
        );
    });

    test('waitForGlobalWorker gives up after the timeout when no worker ever spawns', async () => {
        await expect(ApplicationRegistry.waitForGlobalWorker(50)).resolves.toBe(false);
    });

    test('waitForGlobalWorker resolves immediately when the worker is already up', async () => {
        const postMessage = jest.fn();
        ApplicationRegistry.globalWorker = { postMessage } as any;
        await expect(ApplicationRegistry.waitForGlobalWorker(5_000)).resolves.toBe(true);
    });

    test('waiting for the worker never blocks the main process event loop', async () => {
        ApplicationRegistry.applications.set('worker-backed-test', new WorkerBackedTestApplication());

        const pending = ApplicationRegistry.callWorker('worker-backed-test', 'getAllNewEmailCounts');

        // 轮询用 await 让出事件循环：等待期间其它定时器必须照常触发（主进程不被冻结）。
        // 阈值只取下限 2：若等待是同步自旋，ticker 一次都不会触发。
        const start = Date.now();
        const ticks: number[] = [];
        const ticker = setInterval(() => ticks.push(Date.now() - start), 5);
        await new Promise((resolve) => setTimeout(resolve, 60));
        clearInterval(ticker);
        expect(ticks.length).toBeGreaterThanOrEqual(2);

        const assignedAt = Date.now();
        const postMessage = jest.fn((message: { requestId?: string }) => {
            ApplicationRegistry.pendingRequests.get(message.requestId!)?.resolve({});
        });
        ApplicationRegistry.globalWorker = { postMessage } as any;
        await expect(pending).resolves.toEqual({ status: 'ok', data: {} });
        // worker 赋值到调用被放行，延迟不超过一个轮询周期
        expect(Date.now() - assignedAt).toBeLessThan(100);
    });

    test('callWorker takes no wait path when the worker is already up', async () => {
        ApplicationRegistry.applications.set('worker-backed-test', new WorkerBackedTestApplication());
        const postMessage = jest.fn((message: { requestId?: string }) => {
            ApplicationRegistry.pendingRequests.get(message.requestId!)?.resolve({});
        });
        ApplicationRegistry.globalWorker = { postMessage } as any;

        const waitSpy = jest.spyOn(ApplicationRegistry, 'waitForGlobalWorker');
        const result = await ApplicationRegistry.callWorker('worker-backed-test', 'getAllNewEmailCounts');
        waitSpy.mockRestore();

        expect(result).toEqual({ status: 'ok', data: {} });
        // 稳态零等待：已就绪时短路，不进入轮询（回执超时定时器由正常请求路径设置，不在此断言）
        expect(waitSpy).not.toHaveBeenCalled();
    });

    test('callWorker rejects a workerless application without waiting for the global worker', async () => {
        ApplicationRegistry.applications.set('workerless-test', new WorkerlessTestApplication());

        // globalWorker 为 null（beforeEach 已置空）：无 worker 的应用应立即得到 worker 缺失，
        // 而不是先等满 WORKER_STARTUP_WAIT_MS。200ms 远小于启动等待上限，足以区分两种行为。
        const result = await Promise.race([
            ApplicationRegistry.callWorker('workerless-test', 'ping'),
            new Promise((resolve) => setTimeout(() => resolve('waited-for-worker'), 200))
        ]);
        expect(result).toEqual({ status: 'error', message: 'worker workerless-test not found' });
    });

    test('callWorker does not cut off a slow valid reply beyond system sync timeout', async () => {
        jest.useFakeTimers();
        try {
            ApplicationRegistry.applications.set('worker-backed-test', new WorkerBackedTestApplication());
            const postMessage = jest.fn();
            ApplicationRegistry.globalWorker = { postMessage } as any;

            let settled = false;
            const pending = ApplicationRegistry.callWorker('worker-backed-test', 'callMcpTool').then((result) => {
                settled = true;
                return result;
            });
            // MCP 工具等合法业务调用允许运行 180s+，不能被系统同步的 10s 上限截断
            await jest.advanceTimersByTimeAsync(WORKER_SYNC_TIMEOUT_MS * 3);
            expect(settled).toBe(false);

            const message = postMessage.mock.calls[0][0] as { requestId: string };
            ApplicationRegistry.pendingRequests.get(message.requestId)?.resolve({ slow: true });
            await expect(pending).resolves.toEqual({ status: 'ok', data: { slow: true } });
            expect(ApplicationRegistry.pendingRequests.size).toBe(0);
        } finally {
            jest.useRealTimers();
        }
    });

    test('callWorker cleans up immediately and never triggers unhandledRejection when postMessage throws', async () => {
        jest.useFakeTimers();
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown) => unhandled.push(reason);
        process.on('unhandledRejection', onUnhandled);
        try {
            ApplicationRegistry.applications.set('worker-backed-test', new WorkerBackedTestApplication());
            ApplicationRegistry.globalWorker = {
                postMessage: jest.fn(() => {
                    throw new Error('Worker is not running');
                })
            } as any;

            const result = await ApplicationRegistry.callWorker('worker-backed-test', 'sendEmail');
            expect(result.status).toBe('error');
            expect(String(result.message)).toContain('Worker is not running');
            expect(ApplicationRegistry.pendingRequests.size).toBe(0);
            expect(jest.getTimerCount()).toBe(0);

            await jest.advanceTimersByTimeAsync(WORKER_SYNC_TIMEOUT_MS * 2);
            await Promise.resolve();
            expect(unhandled).toEqual([]);
        } finally {
            process.off('unhandledRejection', onUnhandled);
            jest.useRealTimers();
        }
    });

    test('requestSystemWorker keeps 10s timeout and cleans up when postMessage throws', async () => {
        jest.useFakeTimers();
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown) => unhandled.push(reason);
        process.on('unhandledRejection', onUnhandled);
        try {
            ApplicationRegistry.globalWorker = { postMessage: jest.fn() } as any;
            const pendingSync = notifyWorkerFeatureUpdate(['memory']);
            const rejection = expect(pendingSync).rejects.toThrow('worker feature sync timed out');
            await jest.advanceTimersByTimeAsync(WORKER_SYNC_TIMEOUT_MS);
            await rejection;
            expect(ApplicationRegistry.pendingRequests.size).toBe(0);

            ApplicationRegistry.globalWorker = {
                postMessage: jest.fn(() => {
                    throw new Error('DataCloneError');
                })
            } as any;
            await expect(notifyWorkerFeatureUpdate(['memory'])).rejects.toThrow('DataCloneError');
            expect(ApplicationRegistry.pendingRequests.size).toBe(0);
            expect(jest.getTimerCount()).toBe(0);

            await jest.advanceTimersByTimeAsync(WORKER_SYNC_TIMEOUT_MS * 2);
            await Promise.resolve();
            expect(unhandled).toEqual([]);
        } finally {
            process.off('unhandledRejection', onUnhandled);
            jest.useRealTimers();
        }
    });
});
