import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { ClientChannel, type ChannelListener } from '../../../utils/channel.js';
import { createRendererBridge } from '../../../renderer/bridge/create-renderer-bridge.js';
import type { RendererBridgeEnv } from '../../../renderer/bridge/types.js';
import { installWebBridge, resolveWebChannelUrl } from '../../../renderer/scripts/web-preload.js';

class MockClientChannel extends ClientChannel {
    readonly invokeCalls: Array<{ channel: string; args: unknown[] }> = [];
    readonly sendCalls: Array<{ channel: string; args: unknown[] }> = [];
    readonly listeners = new Map<string, Set<ChannelListener>>();
    invokeHandler: (channel: string, ...args: unknown[]) => unknown | Promise<unknown> = async () => ({
        status: 'ok',
        data: null
    });

    async invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
        this.invokeCalls.push({ channel, args });
        return (await this.invokeHandler(channel, ...args)) as T;
    }

    send(channel: string, ...args: unknown[]): void {
        this.sendCalls.push({ channel, args });
    }

    protected listen(channel: string, listener: ChannelListener): () => void {
        const set = this.listeners.get(channel) ?? new Set<ChannelListener>();
        set.add(listener);
        this.listeners.set(channel, set);
        return () => {
            set.delete(listener);
            if (set.size === 0) this.listeners.delete(channel);
        };
    }

    emitEvent(channel: string, ...args: unknown[]): void {
        for (const listener of [...(this.listeners.get(channel) ?? [])]) {
            listener({ senderId: 'server' }, ...args);
        }
    }
}

const WEB_ENV: RendererBridgeEnv = {
    platform: 'web',
    isWeb: true,
    isMac: false,
    isWindows: false,
    isLinux: false,
    isOpenHarmony: false,
    initialZoomFactor: 1,
    homePath: '',
    harmonyRuntime: null
};

describe('web renderer bridge', () => {
    const originalWindow = (globalThis as Record<string, unknown>).window;
    const originalDocument = (globalThis as Record<string, unknown>).document;
    const originalLocalStorage = (globalThis as Record<string, unknown>).localStorage;

    beforeEach(() => {
        const storage = new Map<string, string>();
        (globalThis as Record<string, unknown>).localStorage = {
            getItem: (key: string) => storage.get(key) ?? null,
            setItem: (key: string, value: string) => {
                storage.set(key, value);
            }
        };
        (globalThis as Record<string, unknown>).document = {
            querySelector: (selector: string) =>
                selector === 'meta[name="opendesk-ws-path"]' ? { getAttribute: () => '/channel' } : null,
            documentElement: {
                dataset: {} as Record<string, string>
            }
        };
        (globalThis as Record<string, unknown>).window = {
            location: { protocol: 'http:', host: '127.0.0.1:3000' },
            addEventListener: jest.fn(),
            removeEventListener: jest.fn(),
            matchMedia: () => ({
                matches: false,
                addEventListener: jest.fn()
            })
        };
    });

    afterEach(() => {
        (globalThis as Record<string, unknown>).window = originalWindow;
        (globalThis as Record<string, unknown>).document = originalDocument;
        (globalThis as Record<string, unknown>).localStorage = originalLocalStorage;
    });

    test('resolves ws and wss URLs from location', () => {
        expect(resolveWebChannelUrl({ protocol: 'http:', host: 'localhost:3000' })).toBe('ws://localhost:3000/channel');
        expect(resolveWebChannelUrl({ protocol: 'https:', host: 'opendesk.example.test' })).toBe(
            'wss://opendesk.example.test/channel'
        );
        expect(resolveWebChannelUrl({ protocol: 'http:', host: 'localhost:3000' }, '/custom-ws')).toBe(
            'ws://localhost:3000/custom-ws'
        );

        const doc = (globalThis as Record<string, unknown>).document as Record<string, unknown>;
        doc.querySelector = (selector: string) =>
            selector === 'meta[name="opendesk-ws-path"]'
                ? { getAttribute: (name: string) => (name === 'content' ? '/meta-ws' : null) }
                : null;
        expect(resolveWebChannelUrl({ protocol: 'https:', host: 'opendesk.example.test' })).toBe(
            'wss://opendesk.example.test/meta-ws'
        );
    });

    test('installWebBridge skips installation if window.systemInfo already exists (Electron preload)', () => {
        const win = (globalThis as Record<string, unknown>).window as Record<string, unknown>;
        const sentinelSettingApi = { sentinel: true };
        win.systemInfo = { isMac: true };
        win.settingAPI = sentinelSettingApi;

        const channel = new MockClientChannel();
        expect(installWebBridge({ channel })).toBe(false);
        expect(win.settingAPI).toBe(sentinelSettingApi);
        expect(win.__opendeskWebChannel).toBeUndefined();
    });

    test('installWebBridge skips pages without the ws-path meta (Electron application frames)', () => {
        const doc = (globalThis as Record<string, unknown>).document as Record<string, unknown>;
        const win = (globalThis as Record<string, unknown>).window as Record<string, unknown>;
        doc.querySelector = () => null;
        win.location = { protocol: 'http:', host: 'localhost:5173' };

        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const channel = new MockClientChannel();
            expect(installWebBridge({ channel })).toBe(false);
            expect(win.systemInfo).toBeUndefined();
            expect(win.settingAPI).toBeUndefined();
            expect(win.__opendeskWebChannel).toBeUndefined();
            expect(channel.invokeCalls).toEqual([]);
            // 缺 meta 又是非 Electron 页面时打一条诊断日志，否则「HTML 没注入 meta」只能靠猜
            expect(warn).toHaveBeenCalledTimes(1);
            expect(String(warn.mock.calls[0][0])).toContain('opendesk-ws-path');
        } finally {
            warn.mockRestore();
        }
    });

    test('installWebBridge stays silent on Electron frames without the meta', () => {
        const doc = (globalThis as Record<string, unknown>).document as Record<string, unknown>;
        const win = (globalThis as Record<string, unknown>).window as Record<string, unknown>;
        doc.querySelector = () => null;
        win.__opendeskHostKind = 'electron';

        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            expect(installWebBridge({ channel: new MockClientChannel() })).toBe(false);
            expect(warn).not.toHaveBeenCalled();
        } finally {
            warn.mockRestore();
        }
    });

    test('falls back to the Electron UA when an older preload has no host kind marker', () => {
        const doc = (globalThis as Record<string, unknown>).document as Record<string, unknown>;
        doc.querySelector = () => null;

        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const userAgent = jest
            .spyOn(globalThis.navigator, 'userAgent', 'get')
            .mockReturnValue('Mozilla/5.0 (Windows NT 10.0) Electron/31.0.0');
        try {
            expect(installWebBridge({ channel: new MockClientChannel() })).toBe(false);
            expect(warn).not.toHaveBeenCalled();
        } finally {
            userAgent.mockRestore();
            warn.mockRestore();
        }
    });

    test('Electron preload marks every frame with __opendeskHostKind=electron', () => {
        const preloadSource = readFileSync(new URL('../../../renderer/preload.js', import.meta.url), 'utf8');
        expect(preloadSource).toContain("const HOST_KIND_ELECTRON = 'electron';");
        expect(preloadSource).toContain("safeExposeInMainWorld('__opendeskHostKind', HOST_KIND_ELECTRON);");
        // 标记必须在所有业务 expose 之前执行，否则后置 expose 抛错会让应用 iframe 失去标记
        const markerCallIndex = preloadSource.indexOf('\nsetupHostKindMarker();');
        expect(markerCallIndex).toBeGreaterThanOrEqual(0);
        expect(markerCallIndex).toBeLessThan(preloadSource.indexOf('function exposeTaskManagerAPI'));
    });

    test('installWebBridge sets data-platform=web and installs bridge APIs on window', async () => {
        const channel = new MockClientChannel();
        channel.invokeHandler = async (ch) => {
            if (ch === 'locale:getLocalePacks') {
                return { status: 'ok', data: { locale: 'zh-CN', packs: {} } };
            }
            if (ch === 'setting:loadSettingObject') {
                return { status: 'ok', data: { default_model: 'gpt-4o' } };
            }
            return { status: 'ok', data: null };
        };

        expect(installWebBridge({ channel })).toBe(true);

        const doc = (globalThis as Record<string, unknown>).document as {
            documentElement: { dataset: Record<string, string> };
        };
        const win = (globalThis as Record<string, unknown>).window as Record<string, any>;

        expect(doc.documentElement.dataset.platform).toBe('web');
        expect(win.systemInfo.isWeb).toBe(true);
        expect(win.__opendeskWebChannel).toBe(channel);
        await expect(win.settingAPI.loadSettingObject()).resolves.toEqual({ default_model: 'gpt-4o' });
    });

    test('Web 传输保留显式布尔值，省略的删除范围和目标状态不会序列化为 null', async () => {
        const channel = new MockClientChannel();
        const bridge = createRendererBridge(channel, WEB_ENV) as Record<string, any>;
        const api = bridge.taskManagerAPI;
        await api.removeTask('single', true);
        await api.removeTask('regular', true, false);
        await api.removeTask('archived', true, true);
        await api.toggleArchiveTask('toggle');
        await api.toggleArchiveTask('restore', false);
        await api.toggleFavoriteTask('pin', true);
        const calls = channel.invokeCalls.filter((call) => call.channel.startsWith('taskManager:'));
        expect(JSON.parse(JSON.stringify(calls.map((call) => call.args)))).toEqual([
            ['single', true],
            ['regular', true, false],
            ['archived', true, true],
            ['toggle'],
            ['restore', false],
            ['pin', true]
        ]);
        const listener = jest.fn();
        const unsubscribe = api.subscribeTaskMembership(listener);
        const snapshot = { favorited_tasks: [], archived_tasks: ['t'] };
        channel.emitEvent('taskManager:membershipChanged', snapshot);
        unsubscribe();
        channel.emitEvent('taskManager:membershipChanged', snapshot);
        expect(listener).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledWith(snapshot);
    });

    test('createRendererBridge handles setting, task, mode, features, locale, workspace, and theme APIs', async () => {
        const channel = new MockClientChannel();
        channel.invokeHandler = async (ch, ...args) => {
            switch (ch) {
                case 'locale:getLocalePacks':
                    return { status: 'ok', data: { locale: 'en-US', bundles: {} } };
                case 'setting:saveSettingObject':
                    return {
                        status: 'ok',
                        data: args[0],
                        sideEffectFailures: [{ label: 'worker', message: 'warn' }]
                    };
                case 'setting:updateModelSettings':
                    return {
                        status: 'ok',
                        data: { default_model: (args[0] as { alias: string }).alias },
                        sideEffectFailures: []
                    };
                case 'taskManager:subscribeTaskUpdate':
                    return { status: 'ok', data: 'sub-1' };
                case 'taskManager:subscribeTaskListUpdate':
                    return { status: 'ok', data: 'list-sub-1' };
                case 'taskManager:unsubscribeTaskUpdate':
                    return { status: 'ok', data: true };
                case 'features:getState':
                    return { status: 'ok', data: { disabledFeatures: [], disabledApplications: [], features: [] } };
                case 'mode:setCurrentMode':
                    return { status: 'ok', data: args[0] };
                case 'workspace:getEffectiveWorkspace':
                    return { status: 'ok', data: '/ws/project' };
                default:
                    return { status: 'ok', data: null };
            }
        };

        const bridge = createRendererBridge(channel, WEB_ENV) as Record<string, any>;
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(bridge.localeAPI.getLocalePacks()).toEqual({ locale: 'en-US', bundles: {} });

        const saved = await bridge.settingAPI.saveSettingObjectDetailed({ default_model: 'test-model' });
        expect(saved).toEqual({
            data: { default_model: 'test-model' },
            sideEffectFailures: [{ label: 'worker', message: 'warn' }]
        });

        await expect(
            bridge.settingAPI.updateModelSettings({ kind: 'preference', alias: 'updated', useAsDefault: true })
        ).resolves.toMatchObject({ data: { default_model: 'updated' }, sideEffectFailures: [] });
        const settingListener = jest.fn();
        const unsubSetting = bridge.settingAPI.onSettingChanged(settingListener);
        channel.emitEvent('setting:changed', { default_model: 'updated' });
        expect(settingListener).toHaveBeenCalledWith({ default_model: 'updated' });
        unsubSetting();

        const taskUpdates: unknown[] = [];
        const subId = await bridge.taskManagerAPI.subscribeTaskUpdate('task-1', (chunk: unknown) => {
            taskUpdates.push(chunk);
        });
        expect(subId).toBe('sub-1');
        channel.emitEvent('taskManager:taskUpdate:sub-1', { type: 'assistant', text: 'hi' });
        expect(taskUpdates).toEqual([{ type: 'assistant', text: 'hi' }]);

        await bridge.taskManagerAPI.unsubscribeTaskUpdate('task-1', subId);
        expect(channel.listeners.has('taskManager:taskUpdate:sub-1')).toBe(false);

        const listUpdates: unknown[] = [];
        const unsubList = await bridge.taskManagerAPI.subscribeTaskListUpdate((list: unknown) => {
            listUpdates.push(list);
        });
        channel.emitEvent('taskManager:taskListUpdate', [{ task_id: 'task-1' }]);
        expect(listUpdates).toEqual([[{ task_id: 'task-1' }]]);
        unsubList();
        expect(channel.sendCalls).toContainEqual({
            channel: 'taskManager:unsubscribeTaskListUpdate',
            args: ['list-sub-1']
        });

        await expect(bridge.modeAPI.setCurrentMode('plan')).resolves.toBe('plan');
        await expect(bridge.workspaceAPI.getEffectiveWorkspace()).resolves.toBe('/ws/project');
        await expect(bridge.featuresAPI.getState()).resolves.toEqual({
            disabledFeatures: [],
            disabledApplications: [],
            features: []
        });

        const resolvedInitial = await bridge.themeAPI.getResolvedTheme();
        expect(resolvedInitial).toEqual({
            status: 'ok',
            data: { preference: 'system', effective: 'light', systemDark: false }
        });
        const themeListener = jest.fn();
        bridge.themeAPI.onThemeChanged(themeListener);
        const resolvedDark = await bridge.themeAPI.setPreference('dark');
        expect(resolvedDark).toEqual({
            status: 'ok',
            data: { preference: 'dark', effective: 'dark', systemDark: false }
        });
        expect(themeListener).toHaveBeenCalledWith({ preference: 'dark', effective: 'dark', systemDark: false });
    });

    test('createRendererBridge handles Stage 2 clipboard, windows, file watch, upload/download, directory picker, notification, memory, and usage APIs', async () => {
        const channel = new MockClientChannel();
        const downloads: Array<{ filename: string; content: string | Blob; mimeType?: string }> = [];
        const openedWindows: Array<{ url: string; target?: string; features?: string }> = [];
        let clipboardBuffer = 'copied-before';

        channel.invokeHandler = async (ch, ...args) => {
            switch (ch) {
                case 'workspace:getEffectiveWorkspace':
                    return { status: 'ok', data: '/ws/root' };
                case 'workspace:setWorkspaceDirectory':
                    return { status: 'ok', data: args[0] };
                case 'workspace:renameEntry':
                    return { status: 'ok', data: `/ws/root/${args[1]}` };
                case 'workspace:createDirectory':
                    return { status: 'ok', data: `${args[0]}/${args[1]}` };
                case 'workspace:deleteEntry':
                    return { status: 'ok' };
                case 'setting:getLogContent':
                    return { status: 'ok', data: 'line-1' };
                case 'setting:getLogEntries':
                    return { status: 'ok', data: [{ level: 'info', message: 'hi' }] };
                case 'setting:exportLogEntries':
                    return {
                        status: 'ok',
                        data: {
                            canceled: false,
                            filename: 'opendesk-logs.txt',
                            content: 'log-text',
                            mimeType: 'text/plain;charset=utf-8'
                        }
                    };
                case 'feedback:submit':
                    return { status: 'ok', data: { submitted: true } };
                case 'taskManager:exportTask':
                    return {
                        status: 'ok',
                        data: {
                            filename: 'task-1.html',
                            content: '<html>task</html>',
                            mimeType: 'text/html;charset=utf-8'
                        }
                    };
                case 'taskManager:saveExportHtml':
                    return {
                        status: 'ok',
                        data: {
                            filename: 'saved.html',
                            content: String(args[1]),
                            mimeType: 'text/html;charset=utf-8'
                        }
                    };
                case 'taskManager:exportTaskJson':
                    return {
                        status: 'ok',
                        data: {
                            filename: 'task-1.json',
                            content: '{"task_id":"task-1"}',
                            mimeType: 'application/json;charset=utf-8'
                        }
                    };
                case 'taskManager:exportTaskToHtml':
                    return { status: 'ok', data: '<html>preview</html>' };
                case 'taskManager:readExternalizedImage':
                    return { status: 'ok', data: 'data:image/png;base64,abc' };
                case 'taskManager:getGoalStatus':
                    return { status: 'ok', data: { state: 'active' } };
                case 'taskManager:listFrontendTailCardSections':
                    return { status: 'ok', data: [{ id: 's1', content: 'hi' }] };
                case 'taskManager:setSystemPrompt':
                    return undefined;
                case 'taskManager:getSessionMemory':
                    return { status: 'ok', data: 'summary' };
                case 'taskManager:getTaskChanges':
                    return { status: 'ok', data: [{ path: 'a.ts' }] };
                case 'fs:getFileSize':
                    return { status: 'ok', data: 42 };
                case 'fs:writeTextFile':
                    return { status: 'ok', data: true };
                case 'fs:watchFile':
                    return { status: 'ok', data: undefined };
                case 'notification:sendNotification':
                case 'notification:subscribeNotification':
                    return { status: 'ok' };
                case 'memory:listMemories':
                    return { status: 'ok', data: [{ uid: 'm1' }] };
                case 'usage:getDashboardSummary':
                    return { status: 'ok', data: { totalTokens: 100 } };
                case 'quickpass:isQuickPass':
                    return { status: 'ok', data: true };
                case 'quickpass:exportBase':
                    return { status: 'ok', data: '[[OpendeskBase]]' };
                case 'node:listExecutionNodes':
                    return { status: 'ok', data: [{ id: 'local' }] };
                default:
                    return { status: 'ok', data: null };
            }
        };

        const mockFile = new File(['hello'], 'doc.txt', { type: 'text/plain' });
        const pickFiles = jest.fn(async () => [mockFile]);
        const uploadFiles = jest.fn(async (_files: File[], opts?: { mode?: 'files' | 'chat-attachments' }) =>
            opts?.mode === 'chat-attachments'
                ? { filePaths: ['/ws/.opendesk-uploads/doc.txt'], images: [], failedImageNames: [] }
                : { filePaths: ['/ws/.opendesk-uploads/doc.txt'], images: [], failedImageNames: [] }
        );
        const pickDirectory = jest.fn(async (defaultPath?: string) =>
            defaultPath ? `${defaultPath}/sub` : '/ws/selected'
        );

        const bridge = createRendererBridge(channel, WEB_ENV, {
            openWindow: (url, target, features) => {
                openedWindows.push({ url, target, features });
                return null;
            },
            pickFiles,
            uploadFiles,
            downloadFile: (filename, content, mimeType) => {
                downloads.push({ filename, content, mimeType });
            },
            pickDirectory,
            clipboard: {
                readText: async () => clipboardBuffer,
                writeText: async (text: string) => {
                    clipboardBuffer = text;
                }
            }
        }) as Record<string, any>;

        // Clipboard + workspace copy
        await expect(bridge.childFrameClipboard.readText()).resolves.toBe('copied-before');
        await bridge.workspaceAPI.copyWorkspacePath();
        expect(clipboardBuffer).toBe('/ws/root');

        // Multi-page openers
        await bridge.settingAPI.openLogWindow();
        await bridge.applicationRegistryAPI.openInNewWindow('file mgr');
        expect(openedWindows).toEqual([
            { url: '/logs', target: '_blank', features: 'noopener' },
            { url: '/application?applicationBundleName=file%20mgr', target: '_blank', features: 'noopener' }
        ]);

        // Directory picker + workspace mutations
        await expect(bridge.fsAPI.selectDirectory()).resolves.toBe('/ws/selected');
        await expect(bridge.workspaceAPI.pickDirectoryDialog('/ws')).resolves.toBe('/ws/sub');
        await expect(bridge.workspaceAPI.selectWorkspaceDirectory()).resolves.toBe('/ws/selected');
        await expect(bridge.workspaceAPI.renameEntry('/ws/root/a.txt', 'b.txt')).resolves.toBe('/ws/root/b.txt');
        await expect(bridge.workspaceAPI.createDirectory('/ws/root', 'dir')).resolves.toBe('/ws/root/dir');
        await expect(bridge.workspaceAPI.deleteEntry('/ws/root/dir')).resolves.toBeUndefined();

        // File uploads
        await expect(bridge.fsAPI.selectFile()).resolves.toEqual(['/ws/.opendesk-uploads/doc.txt']);
        await expect(bridge.fsAPI.selectChatAttachments()).resolves.toEqual({
            filePaths: ['/ws/.opendesk-uploads/doc.txt'],
            images: [],
            failedImageNames: []
        });
        expect(pickFiles).toHaveBeenCalledTimes(2);
        expect(uploadFiles).toHaveBeenCalledTimes(2);

        // File watch + unwatch
        const watchEvents: unknown[] = [];
        const unwatch = await bridge.fsAPI.watchFile('/ws/root/a.txt', (change: unknown) => watchEvents.push(change));
        const watchInvoke = channel.invokeCalls.find((call) => call.channel === 'fs:watchFile');
        expect(watchInvoke).toBeDefined();
        const watchId = watchInvoke!.args[0];
        channel.emitEvent('fs:fileChanged', 'other-id', { type: 'changed' });
        channel.emitEvent('fs:fileChanged', watchId, { type: 'changed' });
        expect(watchEvents).toEqual([{ type: 'changed' }]);
        unwatch();
        expect(channel.sendCalls).toContainEqual({ channel: 'fs:unwatchFile', args: [watchId] });

        // Exports & saveFile browser download
        const saveTarget = await bridge.fsAPI.saveFile({ defaultPath: 'setting.json' });
        expect(saveTarget).toEqual({ canceled: false, filePath: 'web-download://setting.json' });
        await expect(bridge.fsAPI.writeTextFile(saveTarget.filePath, '{"k":1}')).resolves.toBe(true);
        await expect(bridge.fsAPI.writeTextFile('/ws/root/real.txt', 'abc')).resolves.toBe(true);
        await bridge.settingAPI.exportLogEntries({ scope: 'all' });
        await bridge.taskManagerAPI.exportTask('task-1', 'task-1.html');
        await bridge.taskManagerAPI.saveExportHtml('web-download://saved.html', '<html>ok</html>', []);
        await bridge.taskManagerAPI.exportTaskJson('task-1', 'web-download://task-1.json');
        expect(downloads.map((d) => d.filename)).toEqual([
            'setting.json',
            'opendesk-logs.txt',
            'task-1.html',
            'saved.html',
            'task-1.json'
        ]);

        // Notifications
        const receivedNotifications: unknown[][] = [];
        const unsubNotif = await bridge.notificationAPI.subscribeNotification((...args: unknown[]) => {
            receivedNotifications.push(args);
        });
        channel.emitEvent('notification:notificationReceived', 'info', 'app', 'Title', 'Message');
        expect(receivedNotifications).toEqual([['info', 'app', 'Title', 'Message']]);
        unsubNotif();
        await bridge.notificationAPI.sendNotification('info', 'app', 'Hello', 'World');

        // Previously stubbed shared APIs
        await expect(bridge.memoryAPI.listMemories()).resolves.toEqual([{ uid: 'm1' }]);
        await expect(bridge.usageAPI.getDashboardSummary()).resolves.toEqual({ totalTokens: 100 });
        await expect(bridge.quickpassAPI.isQuickPass('[[Opendesk]]')).resolves.toBe(true);
        await expect(bridge.quickpassAPI.exportBaseConfig()).resolves.toBe('[[OpendeskBase]]');
        await expect(bridge.nodeAPI.listExecutionNodes()).resolves.toEqual([{ id: 'local' }]);
        await expect(bridge.settingAPI.getLogContent()).resolves.toBe('line-1');
        await expect(bridge.settingAPI.getLogEntries({})).resolves.toEqual([{ level: 'info', message: 'hi' }]);
        await expect(bridge.settingAPI.submitFeedback({ type: 'bug' })).resolves.toEqual({
            status: 'ok',
            data: { submitted: true }
        });
        await expect(bridge.fsAPI.getFileSize('/ws/root/a.txt')).resolves.toBe(42);
        await expect(bridge.taskManagerAPI.getGoalStatus('task-1')).resolves.toEqual({ state: 'active' });
        await expect(bridge.taskManagerAPI.listFrontendTailCardSections('task-1')).resolves.toEqual([
            { id: 's1', content: 'hi' }
        ]);
        await expect(bridge.taskManagerAPI.exportTaskToHtml('task-1')).resolves.toBe('<html>preview</html>');
        await expect(bridge.taskManagerAPI.readExternalizedImage('task-1', 'img.png')).resolves.toBe(
            'data:image/png;base64,abc'
        );
        await expect(bridge.taskManagerAPI.getSessionMemory('task-1')).resolves.toBe('summary');
        await expect(bridge.taskManagerAPI.getTaskChanges('task-1')).resolves.toEqual([{ path: 'a.ts' }]);
        await bridge.taskManagerAPI.setSystemPrompt('task-1', 'Be helpful');

        bridge.skillBlacklistAPI.addToBlacklist(['bad-skill']);
        bridge.skillBlacklistAPI.dismissBlacklist('task-1');
        expect(channel.sendCalls).toContainEqual({ channel: 'skill:blacklist:add', args: [['bad-skill']] });
        expect(channel.sendCalls).toContainEqual({ channel: 'skill:blacklist:dismiss', args: ['task-1'] });
    });

    test('delivers localized, deduplicated local warning toast for explicit unsupported actions without broadcasting', async () => {
        const channel = new MockClientChannel();
        channel.invokeHandler = async (ch) => {
            if (ch === 'setting:loadSettingObject') {
                return { status: 'ok', data: { resolved_locale: 'zh-CN' } };
            }
            return { status: 'ok', data: null };
        };

        let fakeNow = 0;
        const fallbackToasts: Array<{ title: string; message: string }> = [];
        const bridge = createRendererBridge(channel, WEB_ENV, {
            now: () => fakeNow,
            showFallbackToast: (title, message) => {
                fallbackToasts.push({ title, message });
            }
        }) as Record<string, any>;

        // Load initial zh-CN setting
        await bridge.settingAPI.loadSettingObject();

        // Fallback toast fires when no notificationAPI subscriber exists
        await bridge.settingAPI.openDevTools();
        expect(fallbackToasts).toEqual([
            {
                title: 'Web 端暂不支持',
                message: '「打开开发者工具」功能尚未在 Web 端实现，请在桌面端使用。'
            }
        ]);

        // Subscribe local toast listener (simulates <notification-panel>)
        const delivered: unknown[][] = [];
        const unsubscribe = await bridge.notificationAPI.subscribeNotification((...args: unknown[]) => {
            delivered.push(args);
        });

        // Passive lifecycle probes must remain silent
        await expect(bridge.settingAPI.isFullscreen()).resolves.toBe(false);
        await expect(bridge.settingAPI.isMaximized()).resolves.toBe(false);
        await expect(bridge.updateAPI.getState()).resolves.toEqual({ status: 'unsupported' });
        await expect(bridge.displayAPI.getScaleFactor()).resolves.toBe(1);
        await expect(bridge.accountAPI.isSetupComplete()).resolves.toBe(true);
        bridge.windowDragAPI.start(0, 0, 'cursor');
        expect(delivered).toHaveLength(0);

        // User-triggered unsupported actions deliver local warning toast without channel sendNotification
        fakeNow = 3000;
        await bridge.fsAPI.openPath('/ws/a.pdf');
        await bridge.fsAPI.openPath('/ws/b.pdf'); // throttled within 2500ms cooldown
        expect(delivered).toHaveLength(1);
        expect(delivered[0]).toEqual([
            'warning',
            'Web',
            'Web 端暂不支持',
            '「使用系统默认应用打开」功能尚未在 Web 端实现，请在桌面端使用。'
        ]);

        // Different feature key is not blocked by openPath cooldown
        await bridge.fsAPI.showItemInFolder('/ws/a.pdf');
        expect(delivered).toHaveLength(2);

        // After cooldown elapses, same feature notifies again
        fakeNow = 6000;
        await bridge.fsAPI.openPath('/ws/c.pdf');
        expect(delivered).toHaveLength(3);

        // Switch locale via setting:changed -> en-US
        channel.emitEvent('setting:changed', { resolved_locale: 'en-US' });
        await bridge.fsAPI.openTrash();
        await bridge.workspaceAPI.openWorkspaceDirectory();
        await bridge.settingAPI.openConfigDirectory();
        await bridge.settingAPI.setFullscreen(true);
        await bridge.displayAPI.setScaleFactor(1.25);
        await bridge.windowControlAPI.quitApp();
        await bridge.updateAPI.check();
        await bridge.accountAPI.startLogin();
        await expect(bridge.terminalAPI.create()).rejects.toThrow('Built-in terminal');
        expect(delivered.slice(3, 5)).toEqual([
            [
                'warning',
                'Web',
                'Not available in Web mode',
                '&quot;Open system trash&quot; is not yet supported in Web mode. Please use the desktop app.'
            ],
            [
                'warning',
                'Web',
                'Not available in Web mode',
                '&quot;Open workspace in file manager&quot; is not yet supported in Web mode. Please use the desktop app.'
            ]
        ]);

        // Tab-local notices must NOT invoke notification:sendNotification over the channel
        expect(channel.invokeCalls.filter((c) => c.channel === 'notification:sendNotification')).toHaveLength(0);

        unsubscribe();
        fakeNow = 10000;
        await bridge.settingAPI.openDevTools();
        expect(fallbackToasts).toHaveLength(2);
    });

    test('wires fsAPI file search, applicationRegistry streaming, and interactive prompt APIs cleanly', async () => {
        const channel = new MockClientChannel();
        const callOrder: string[] = [];
        const originalListen = channel.on.bind(channel);
        channel.on = ((name: string, listener: ChannelListener) => {
            if (name === 'applicationRegistry:event:updated' || name === 'notification:notificationReceived') {
                callOrder.push(`listen:${name}`);
            }
            return originalListen(name, listener);
        }) as typeof channel.on;

        channel.invokeHandler = async (ch, ...args) => {
            if (ch === 'locale:getLocalePacks') return { status: 'ok', data: null };
            if (ch === 'applicationRegistry:subscribe') {
                callOrder.push(`invoke:${ch}`);
                return { status: 'ok' };
            }
            if (ch === 'notification:subscribeNotification') {
                callOrder.push(`invoke:${ch}`);
                return { status: 'ok' };
            }
            if (ch === 'applicationRegistry:call') {
                return { status: 'ok', data: [{ path: `/ws/${String(args[2])}` }] };
            }
            if (ch === 'applicationRegistry:streamCall') {
                setTimeout(() => {
                    channel.emitEvent('applicationRegistry:streamChunk:req-1', { step: 1 });
                    channel.emitEvent('applicationRegistry:streamChunk:req-1', undefined);
                }, 0);
                return { status: 'ok', requestId: 'req-1' };
            }
            if (ch === 'exitPlanMode:getPending') {
                return { status: 'ok', data: { requestId: 'ep-1', planContent: 'Plan A', planFilePath: '/p.md' } };
            }
            return { status: 'ok', data: null };
        };

        const bridge = createRendererBridge(channel, WEB_ENV) as Record<string, any>;

        // Verify subscribe-before-invoke order eliminates race window
        await bridge.notificationAPI.subscribeNotification(() => {});
        await bridge.applicationRegistryAPI.subscribeEvent('demo', 'updated', () => {});
        expect(callOrder).toEqual([
            'listen:notification:notificationReceived',
            'invoke:notification:subscribeNotification',
            'listen:applicationRegistry:event:updated',
            'invoke:applicationRegistry:subscribe'
        ]);

        // Verify fsAPI file search forwarding
        await expect(bridge.fsAPI.searchFilesByKeyword('foo')).resolves.toEqual([{ path: '/ws/foo' }]);
        await expect(bridge.fsAPI.searchFilesByKeywordInPath('bar', '/ws')).resolves.toEqual([{ path: '/ws/bar' }]);
        await expect(bridge.fsAPI.searchIndexedFiles('baz', { limit: 5 })).resolves.toEqual([{ path: '/ws/baz' }]);

        // Verify applicationRegistryAPI.streamCall
        const chunks: unknown[] = [];
        await bridge.applicationRegistryAPI.streamCall('demo', 'run', (c: unknown) => chunks.push(c), 'arg1');
        expect(chunks).toEqual([{ step: 1 }]);

        // Verify interactive permissionAPI, askUserAPI, exitPlanModeAPI
        const permSpy = jest.fn();
        channel.emitEvent('permission:request', 'p-1', { toolName: 'bash' });
        bridge.permissionAPI.onPermissionRequest(permSpy);
        expect(permSpy).toHaveBeenCalledWith('p-1', { toolName: 'bash' });
        bridge.permissionAPI.respondPermission('p-1', { decision: 'allow', rememberScope: 'none' });
        expect(channel.sendCalls).toContainEqual({
            channel: 'permission:response',
            args: ['p-1', { decision: 'allow', rememberScope: 'none' }]
        });

        const askSpy = jest.fn();
        bridge.askUserAPI.onAskUserRequest(askSpy);
        channel.emitEvent('askUser:request', 'a-1', { questions: [] });
        expect(askSpy).toHaveBeenCalledWith('a-1', { questions: [] });
        bridge.askUserAPI.respondAskUser('a-1', { answers: {} });
        expect(channel.sendCalls).toContainEqual({
            channel: 'askUser:response',
            args: ['a-1', { answers: {} }]
        });

        await expect(bridge.exitPlanModeAPI.getPendingRequest('t-1')).resolves.toEqual({
            requestId: 'ep-1',
            planContent: 'Plan A',
            planFilePath: '/p.md'
        });

        // Verify themeAPI.onFontPresetChanged emits when gui_config.font_preset changes
        const fontPresetSpy = jest.fn();
        const unsubFont = bridge.themeAPI.onFontPresetChanged(fontPresetSpy);
        channel.emitEvent('setting:changed', { gui_config: { font_preset: 'lxgwwenkai' } });
        channel.emitEvent('setting:changed', { gui_config: { font_preset: 'lxgwwenkai' } });
        channel.emitEvent('setting:changed', { gui_config: { font_preset: 'default' } });
        expect(fontPresetSpy).toHaveBeenNthCalledWith(1, 'lxgwwenkai');
        expect(fontPresetSpy).toHaveBeenNthCalledWith(2, 'default');
        expect(fontPresetSpy).toHaveBeenCalledTimes(2);
        unsubFont();
    });

    test('createRendererBridge exposes modelauth, openExternal, sidebar view preferences, draft presence, and taskView heartbeats', async () => {
        jest.useFakeTimers();
        try {
            const channel = new MockClientChannel();
            const openedWindows: Array<{ url: string; target?: string; features?: string }> = [];
            const invokeCalls: Array<{ channel: string; args: unknown[] }> = [];

            channel.invokeHandler = async (ch, ...args) => {
                invokeCalls.push({ channel: ch, args });
                switch (ch) {
                    case 'locale:getLocalePacks':
                        return { status: 'ok', data: null };
                    case 'modelauth:listProviders':
                        return { status: 'ok', data: [{ id: 'copilot', displayName: 'Copilot' }] };
                    case 'modelauth:startLogin':
                        return { status: 'ok', data: { flowId: 'flow-1', state: { status: 'waiting' } } };
                    case 'modelauth:pollLogin':
                        return { status: 'ok', data: { status: 'completed' } };
                    case 'modelauth:cancelLogin':
                    case 'modelauth:logout':
                    case 'taskManager:saveCollapsedGroups':
                    case 'taskManager:saveDefaultView':
                    case 'taskManager:unsubscribeTaskUpdate':
                        return { status: 'ok', data: true };
                    case 'taskManager:subscribeTaskUpdate':
                        return { status: 'ok', data: 'view-sub-1' };
                    case 'taskManager:getFullTask':
                        return { status: 'ok', data: { task_id: args[0] } };
                    case 'taskManager:renewTaskViewMemory':
                        return true;
                    case 'taskManager:setTaskDraftPresence':
                    case 'taskManager:reconcileTaskDrafts':
                        return undefined;
                    case 'taskManager:submitMessage':
                        return { status: 'error', message: 'busy' };
                    default:
                        return { status: 'ok', data: null };
                }
            };

            const bridge = createRendererBridge(channel, WEB_ENV, {
                openWindow: (url, target, features) => {
                    openedWindows.push({ url, target, features });
                    return null;
                }
            }) as Record<string, any>;

            await bridge.settingAPI.openExternal('https://example.com/auth?code=1');
            expect(openedWindows).toEqual([
                { url: 'https://example.com/auth?code=1', target: '_blank', features: 'noopener' }
            ]);
            await expect(bridge.settingAPI.openExternal('javascript:alert(1)')).rejects.toThrow('invalid_protocol');

            await expect(bridge.settingAPI.listModelAuthProviders()).resolves.toEqual([
                { id: 'copilot', displayName: 'Copilot' }
            ]);
            await expect(bridge.settingAPI.startModelAuthLogin('copilot', 'device')).resolves.toEqual({
                flowId: 'flow-1',
                state: { status: 'waiting' }
            });
            await expect(bridge.settingAPI.pollModelAuthLogin('flow-1')).resolves.toEqual({ status: 'completed' });
            await bridge.settingAPI.cancelModelAuthLogin('flow-1');
            await bridge.settingAPI.logoutModelAuthProvider('copilot');

            await bridge.taskManagerAPI.saveCollapsedGroups(['workspace:/repo'], true);
            await bridge.taskManagerAPI.saveDefaultView('workspace');
            await expect(bridge.taskManagerAPI.getFullTask('task-9', 'view-sub-1')).resolves.toEqual({
                task_id: 'task-9'
            });
            await expect(bridge.taskManagerAPI.renewTaskViewMemory('task-9', 'view-sub-1')).resolves.toBe(true);
            await bridge.taskManagerAPI.setTaskDraftPresence('task-9', true, 'main');
            await bridge.taskManagerAPI.reconcileTaskDrafts(['task-9'], 'main');
            await expect(bridge.taskManagerAPI.submitMessageResult('task-9', { message: 'hi' })).resolves.toEqual({
                status: 'error',
                message: 'busy'
            });

            const subId = await bridge.taskManagerAPI.subscribeTaskUpdate('task-9', () => {}, true, true);
            expect(subId).toBe('view-sub-1');
            jest.advanceTimersByTime(60_000);
            expect(channel.sendCalls).toContainEqual({
                channel: 'taskManager:taskViewHeartbeat',
                args: [[['view-sub-1', 'task-9']]]
            });

            await bridge.taskManagerAPI.unsubscribeTaskUpdate('task-9', subId);
            const sentCountBefore = channel.sendCalls.length;
            jest.advanceTimersByTime(60_000);
            expect(channel.sendCalls.length).toBe(sentCountBefore);

            expect(invokeCalls).toContainEqual({
                channel: 'taskManager:subscribeTaskUpdate',
                args: ['task-9', true]
            });
            expect(invokeCalls).toContainEqual({
                channel: 'taskManager:getFullTask',
                args: ['task-9', 'view-sub-1']
            });
            expect(invokeCalls).toContainEqual({
                channel: 'taskManager:saveCollapsedGroups',
                args: [{ collapsed_workspace_groups: ['workspace:/repo'], collapsed_pinned: true }]
            });
            expect(invokeCalls).toContainEqual({
                channel: 'taskManager:saveDefaultView',
                args: ['workspace']
            });
        } finally {
            jest.useRealTimers();
        }
    });
});
