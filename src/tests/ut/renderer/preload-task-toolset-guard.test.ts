import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const preloadSource = readFileSync(new URL('../../../renderer/preload.js', import.meta.url), 'utf8');
const runtimeEnvironmentSource = readFileSync(
    new URL('../../../platforms/bridges/harmonyos/runtime-environment.ts', import.meta.url),
    'utf8'
);

function taskManagerBridge(ipcRenderer: object, timerWindow: object = {}) {
    const start = preloadSource.indexOf('function exposeTaskManagerAPI()');
    const end = preloadSource.indexOf('function exposeThemeAPI()', start);
    let taskManager: any;
    runInNewContext(`${preloadSource.slice(start, end)}\nexposeTaskManagerAPI();`, {
        ipcRenderer: { on: jest.fn(), ...ipcRenderer },
        window: { addEventListener: jest.fn(), ...timerWindow },
        console: { info: jest.fn(), error: jest.fn() },
        safeExposeInMainWorld(name: string, api: object) {
            if (name === 'taskManagerAPI') taskManager = api;
            return true;
        }
    });
    return taskManager;
}

test('renderer releases its task listener even when main has already deleted the task', async () => {
    const ipcRenderer = {
        invoke: jest.fn(async () => ({ status: 'error', message: 'task not found' })),
        removeAllListeners: jest.fn()
    };
    const { unsubscribeTaskUpdate } = taskManagerBridge(ipcRenderer);

    await expect(unsubscribeTaskUpdate('deleted-task', 'sub-1')).rejects.toThrow('task not found');
    expect(ipcRenderer.removeAllListeners).toHaveBeenCalledWith('taskManager:taskUpdate:sub-1');
});

test('batches only task-view subscriptions and stops heartbeats when the last view disconnects', async () => {
    const ipcRenderer = {
        invoke: jest.fn(async (_channel: string, taskId: string) => ({ status: 'ok', data: 'sub-' + taskId })),
        send: jest.fn(),
        removeAllListeners: jest.fn()
    };
    const timerWindow = {
        setInterval: jest.fn((_callback: () => void, _delay: number) => 42),
        clearInterval: jest.fn()
    };
    const api = taskManagerBridge(ipcRenderer, timerWindow);
    await api.subscribeTaskUpdate('ordinary', jest.fn());
    expect(timerWindow.setInterval).not.toHaveBeenCalled();
    await api.subscribeTaskUpdate('first', jest.fn(), true);
    await api.subscribeTaskUpdate('second', jest.fn(), true);
    expect(timerWindow.setInterval).toHaveBeenCalledTimes(1);
    expect(timerWindow.setInterval).toHaveBeenCalledWith(expect.any(Function), 60_000);
    const [[sendHeartbeat]] = timerWindow.setInterval.mock.calls;

    sendHeartbeat();
    expect(ipcRenderer.send).toHaveBeenLastCalledWith('taskManager:taskViewHeartbeat', [
        ['sub-first', 'first'],
        ['sub-second', 'second']
    ]);
    await api.unsubscribeTaskUpdate('first', 'sub-first');
    sendHeartbeat();
    expect(ipcRenderer.send).toHaveBeenLastCalledWith('taskManager:taskViewHeartbeat', [['sub-second', 'second']]);
    await api.unsubscribeTaskUpdate('second', 'sub-second');
    expect(timerWindow.clearInterval).toHaveBeenCalledWith(42);
});

describe('renderer preload task toolset callback ownership', () => {
    test('only the preload instance that exposed taskManagerAPI listens for tool calls', () => {
        const exposure = "const taskManagerExposed = safeExposeInMainWorld('taskManagerAPI'";
        const duplicateGuard = 'if (!taskManagerExposed)';
        const toolCallListener = "ipcRenderer.on('taskManager:callTool'";

        expect(preloadSource).toContain('return true;');
        expect(preloadSource).toContain('return false;');
        expect(preloadSource.indexOf(exposure)).toBeGreaterThan(-1);
        expect(preloadSource.indexOf(duplicateGuard)).toBeGreaterThan(preloadSource.indexOf(exposure));
        expect(preloadSource.indexOf(toolCallListener)).toBeGreaterThan(preloadSource.indexOf(duplicateGuard));
    });
});

describe('renderer preload Harmony runtime sandbox compatibility', () => {
    test('uses the Node-free HarmonyOS runtime environment parser', () => {
        expect(preloadSource).toContain("from '../platforms/bridges/harmonyos/runtime-environment.js'");
        expect(preloadSource).not.toContain("from '../platforms/bridges/harmonyos/runtime.js'");
        expect(runtimeEnvironmentSource).not.toMatch(/from\s+['"]node:/);
        expect(runtimeEnvironmentSource).not.toMatch(/require\(['"]node:/);
    });

    test('keeps exposing renderer APIs when Harmony metadata is unavailable', () => {
        expect(preloadSource).toContain('function resolveRendererHarmonyRuntime()');
        expect(preloadSource).toContain('createHarmonyRuntimeEnvironment({');
        expect(preloadSource).toContain("console.warn('[HarmonyRuntime] Renderer metadata unavailable:', error)");
        expect(preloadSource).toMatch(/catch \(error\) \{[\s\S]*?return null;/);
    });
});
