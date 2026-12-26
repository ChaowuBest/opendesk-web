import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import type { IpcMain } from 'electron';
import { Hono } from 'hono';
import type { WebSocketServer } from 'ws';
import { getFeatureManager } from '../../../common/features/manager.js';
import { AgentRegistry } from '../../../main/aikernel/agents/registry.js';
import { initializeHarnesses } from '../../../main/aikernel/harnesses/index.js';
import { GlobalState } from '../../../main/aikernel/states/global.js';
import { ApplicationRegistry, dispatchWorkerMessage } from '../../../main/applications/registry.js';
import { BaseApplication, BaseWorker } from '../../../main/applications/base.js';
import { registerWebApplicationRegistryExtras } from '../../../main/handlers/web/application-registry.js';
import {
    registerFeaturesHandlers,
    registerModeHandlers,
    registerSettingHandlers,
    registerWorkspaceHandlers
} from '../../../main/handlers/index.js';
import {
    createWebInteractionRuntime,
    registerWebHandlers,
    registerWebUploadRoutes
} from '../../../main/handlers/web/index.js';
import { NotificationManager } from '../../../main/utils/notificationmgr.js';
import { setPlatform } from '../../../platforms/base.js';
import { WebPlatform } from '../../../platforms/web.js';
import { ElectronMainChannel } from '../../../utils/electron-channel.js';
import { WebClientChannel, WebServerChannel } from '../../../utils/web-channel.js';

class FakeBrowserSocket {
    readyState = 0;
    onSend: ((data: string) => void) | undefined;
    private readonly handlers = new Map<string, Set<(event: Event | MessageEvent) => void>>();

    addEventListener(type: string, listener: (event: Event | MessageEvent) => void): void {
        const set = this.handlers.get(type) ?? new Set();
        set.add(listener);
        this.handlers.set(type, set);
    }

    removeEventListener(type: string, listener: (event: Event | MessageEvent) => void): void {
        this.handlers.get(type)?.delete(listener);
    }

    send(data: string): void {
        this.onSend?.(data);
    }

    close(): void {
        this.readyState = 3;
        this.emit('close', new Event('close'));
    }

    open(): void {
        this.readyState = 1;
        this.emit('open', new Event('open'));
    }

    receive(frame: unknown): void {
        this.emit('message', new MessageEvent('message', { data: JSON.stringify(frame) }));
    }

    private emit(type: string, event: Event | MessageEvent): void {
        for (const listener of [...(this.handlers.get(type) ?? [])]) {
            listener(event);
        }
    }
}

class FakeNodeServerSocket extends EventEmitter {
    readyState = 1;

    constructor(private readonly clientSocket: FakeBrowserSocket) {
        super();
    }

    send(data: string): void {
        this.clientSocket.receive(JSON.parse(data));
    }

    close(): void {
        this.readyState = 3;
        this.emit('close');
    }
}

function createConnectedChannelPair() {
    const wss = new EventEmitter();
    const serverChannel = new WebServerChannel(wss as unknown as WebSocketServer);
    const clientSocket = new FakeBrowserSocket();
    const serverSocket = new FakeNodeServerSocket(clientSocket);

    clientSocket.onSend = (data) => serverSocket.emit('message', Buffer.from(data), false);
    const clientChannel = new WebClientChannel('ws://localhost/channel', {
        createSocket: () => clientSocket as unknown as WebSocket
    });
    wss.emit('connection', serverSocket);
    clientSocket.open();

    return { serverChannel, clientChannel, serverSocket, clientSocket };
}

describe('WebServerChannel disconnect & web core handlers', () => {
    const cleanups: Array<() => void> = [];

    afterEach(() => {
        for (const fn of cleanups.splice(0).reverse()) {
            try {
                fn();
            } catch {
                // ignore cleanup errors
            }
        }
    });

    test('WebServerChannel.onClientDisconnect notifies listeners when socket closes', () => {
        const { serverChannel, clientChannel, serverSocket } = createConnectedChannelPair();
        cleanups.push(
            () => clientChannel.dispose(),
            () => serverChannel.dispose()
        );

        const disconnected = jest.fn();
        serverChannel.onClientDisconnect(disconnected);

        let seenSenderId = '';
        serverChannel.handle('whoami', (event) => {
            seenSenderId = event.senderId;
            return seenSenderId;
        });

        return clientChannel.invoke<string>('whoami').then((id) => {
            expect(id).toBe(seenSenderId);
            serverSocket.close();
            expect(disconnected).toHaveBeenCalledTimes(1);
            expect(disconnected).toHaveBeenCalledWith(seenSenderId);
        });
    });

    test('core web handlers serve setting, features, workspace, mode, and taskManager with disconnect cleanup', async () => {
        const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-web-handlers-ws-'));
        await fs.writeFile(path.join(workspaceDir, 'hello.txt'), 'world', 'utf8');
        cleanups.push(() => {
            void fs.rm(workspaceDir, { recursive: true, force: true });
        });

        const permissionPromptProvider = {
            prompt: async () => ({ decision: 'deny' as const, rememberScope: 'none' as const })
        };
        setPlatform(
            new WebPlatform({
                getEffectiveWorkspace: () => workspaceDir,
                permissionPromptProvider,
                askUserProvider: { prompt: async () => ({ answers: {}, cancelled: true }) }
            })
        );

        GlobalState.initialize();
        AgentRegistry.initBuiltinAgents();
        initializeHarnesses();

        const { serverChannel, clientChannel, serverSocket } = createConnectedChannelPair();
        const disposeHandlers = registerWebHandlers(serverChannel, {
            getPermissionPromptProvider: () => permissionPromptProvider
        });
        cleanups.push(
            () => disposeHandlers(),
            () => clientChannel.dispose(),
            () => serverChannel.dispose()
        );

        const settingRes = await clientChannel.invoke<{ status: string; data: Record<string, unknown> }>(
            'setting:loadSettingObject'
        );
        expect(settingRes.status).toBe('ok');
        expect(settingRes.data).toHaveProperty('resolved_locale');

        const buildTimeRes = await clientChannel.invoke<{ status: string; data: { time: string; dev: boolean } }>(
            'setting:getBuildTime'
        );
        expect(buildTimeRes.status).toBe('ok');
        expect(typeof buildTimeRes.data.time).toBe('string');
        expect(typeof buildTimeRes.data.dev).toBe('boolean');

        const featuresRes = await clientChannel.invoke<{ status: string; data: { features: unknown[] } }>(
            'features:getState'
        );
        expect(featuresRes.status).toBe('ok');
        expect(Array.isArray(featuresRes.data.features)).toBe(true);

        const featuresEvents: unknown[] = [];
        clientChannel.on('features:changed', (_ev, payload) => featuresEvents.push(payload));
        getFeatureManager().setFeatureDisabled('memory', 'web-handler-test', true);
        cleanups.push(() => getFeatureManager().setFeatureDisabled('memory', 'web-handler-test', false));
        expect(featuresEvents.length).toBeGreaterThanOrEqual(1);

        const readRes = await clientChannel.invoke<{ status: string; data: { content: string } }>(
            'fs:readTextFile',
            path.join(workspaceDir, 'hello.txt')
        );
        expect(readRes.status).toBe('ok');
        expect(readRes.data.content).toBe('world');

        const missingType = await clientChannel.invoke<{ status: string; data: unknown }>(
            'fs:getPathType',
            path.join(workspaceDir, 'missing.txt')
        );
        expect(missingType).toEqual({ status: 'ok', data: null });

        const missingWorkerCall = await clientChannel.invoke<{ status: string; message?: string }>(
            'applicationRegistry:call',
            'unknown-bundle',
            'ping'
        );
        expect(missingWorkerCall.status).toBe('error');

        const writeFilePath = path.join(workspaceDir, 'written.txt');
        expect(await clientChannel.invoke('fs:writeTextFile', writeFilePath, 'abc')).toEqual({
            status: 'ok',
            data: true
        });
        expect(await clientChannel.invoke('fs:getFileSize', writeFilePath)).toEqual({ status: 'ok', data: 3 });

        const logEntriesRes = await clientChannel.invoke<{ status: string; data: unknown }>(
            'setting:getLogEntries',
            {}
        );
        expect(logEntriesRes.status).toBe('ok');

        const usageRes = await clientChannel.invoke<{ status: string; data: unknown }>('usage:getDashboardSummary');
        expect(usageRes.status).toBe('ok');

        expect(await clientChannel.invoke('taskManager:readExternalizedImage', '', 'x')).toEqual({
            status: 'error',
            message: 'invalid externalized image request'
        });

        const disabledMemoryRes = await clientChannel.invoke<{ status: string }>('memory:listMemories');
        expect(disabledMemoryRes.status).toBe('error');

        const modesRes = await clientChannel.invoke<{ status: string; data: { currentModeId: string } }>(
            'mode:getSupportedModes'
        );
        expect(modesRes.status).toBe('ok');
        expect(typeof modesRes.data.currentModeId).toBe('string');

        const taskManagerState = GlobalState.getInstance().taskManagerState;
        const created = await clientChannel.invoke<{ status: string; data: string }>('taskManager:createTask', {});
        expect(created.status).toBe('ok');
        const taskId = created.data;
        const task = taskManagerState.getTask(taskId)!;
        expect(task).toBeDefined();

        const listSub = await clientChannel.invoke<{ status: string; data: string }>(
            'taskManager:subscribeTaskListUpdate'
        );
        expect(listSub.status).toBe('ok');

        const taskSub = await clientChannel.invoke<{ status: string; data: string }>(
            'taskManager:subscribeTaskUpdate',
            taskId
        );
        expect(taskSub.status).toBe('ok');
        expect(task.subscribers.some((sub) => sub.subscription_id === taskSub.data)).toBe(true);
        expect(taskManagerState.subscribers.some((sub) => sub.subscription_id === listSub.data)).toBe(true);

        task.rename('Web Searchable Task');
        const searchRes = await clientChannel.invoke<{
            status: string;
            data: {
                items: Array<{ taskId: string; title: string }>;
                hasMore: boolean;
                indexing: boolean;
                failedTasks: number;
            };
        }>('taskManager:searchTasks', 'searchable', 10);
        expect(searchRes.status).toBe('ok');
        expect(searchRes.data.indexing).toBe(false);
        expect(searchRes.data.failedTasks).toBe(0);
        expect(
            searchRes.data.items.some((item) => item.taskId === taskId && item.title === 'Web Searchable Task')
        ).toBe(true);

        const invalidSearch = await clientChannel.invoke<{ status: string }>('taskManager:searchTasks', 'ok', 0);
        expect(invalidSearch).toEqual({ status: 'error' });

        // Shared taskView / favorite handlers via registerTaskManagerHandlers with web: origin
        const initialTaskView = await clientChannel.invoke<{
            status: string;
            data: { favorited_tasks: string[]; legacy_favorites_migrated: boolean };
        }>('taskManager:getTaskView');
        expect(initialTaskView.status).toBe('ok');
        expect(Array.isArray(initialTaskView.data.favorited_tasks)).toBe(true);

        const changes: unknown[] = [];
        clientChannel.on('taskManager:membershipChanged', (_event, membership) => changes.push(membership));
        const guardedDelete = (archived: boolean) =>
            clientChannel.invoke('taskManager:removeTask', taskId, true, archived);
        const toggledFav = await clientChannel.invoke<{
            status: string;
            data: { favorited_tasks: string[]; archived_tasks: string[] };
        }>('taskManager:toggleFavoriteTask', taskId);
        expect(toggledFav).toEqual({ status: 'ok', data: { favorited_tasks: [taskId], archived_tasks: [] } });

        expect(await guardedDelete(false)).toEqual({ status: 'ok', data: [] });
        expect(taskManagerState.getTask(taskId)).toBeDefined();
        const unpinnedFav = await clientChannel.invoke<{
            status: string;
            data: { favorited_tasks: string[]; archived_tasks: string[] };
        }>('taskManager:toggleFavoriteTask', taskId);
        expect(unpinnedFav).toEqual({ status: 'ok', data: { favorited_tasks: [], archived_tasks: [] } });

        task.task_status = 'stopped';
        // 归档通道：与置顶互斥，回包同时带回两份集合
        const archivedTask = await clientChannel.invoke<{
            status: string;
            data: { archived_tasks: string[]; favorited_tasks: string[] };
        }>('taskManager:toggleArchiveTask', taskId);
        expect(archivedTask.status).toBe('ok');
        expect(archivedTask.data.archived_tasks).toEqual([taskId]);
        expect(archivedTask.data.favorited_tasks).toEqual([]);

        const archivedView = await clientChannel.invoke<{
            status: string;
            data: { archived_tasks: string[] };
        }>('taskManager:getTaskView');
        expect(archivedView.status).toBe('ok');
        expect(archivedView.data.archived_tasks).toEqual([taskId]);
        expect(archivedView.data).not.toHaveProperty('collapsed_archived');
        expect(changes.at(-1)).toEqual(archivedTask.data);
        expect(await guardedDelete(false)).toEqual({ status: 'ok', data: [] });

        expect(await clientChannel.invoke('taskManager:toggleArchiveTask', taskId, true)).toEqual(archivedTask);
        const unarchivedTask = await clientChannel.invoke<{
            status: string;
            data: { archived_tasks: string[]; favorited_tasks: string[] };
        }>('taskManager:toggleArchiveTask', taskId);
        expect(unarchivedTask.status).toBe('ok');
        expect(unarchivedTask.data.archived_tasks).toEqual([]);

        expect(await guardedDelete(true)).toEqual({ status: 'ok', data: [] });
        expect(taskManagerState.getTask(taskId)).toBeDefined();

        const migratedFav = await clientChannel.invoke<{
            status: string;
            data: { favorited_tasks: string[]; legacy_favorites_migrated: boolean };
        }>('taskManager:migrateLegacyFavorites', [taskId]);
        expect(migratedFav.status).toBe('ok');
        expect(migratedFav.data.legacy_favorites_migrated).toBe(true);
        expect(migratedFav.data.favorited_tasks).toEqual([]);

        const originalStatus = task.task_status;
        task.task_status = 'running';
        try {
            expect(await clientChannel.invoke('taskManager:toggleArchiveTask', taskId, true)).toMatchObject({
                status: 'error'
            });
            expect(taskManagerState.taskView.isArchived(taskId)).toBe(false);
        } finally {
            task.task_status = originalStatus;
        }

        const archiveWorkspace = (workspace: string) =>
            clientChannel.invoke('taskManager:archiveWorkspaceTasks', workspace, [taskId, 'missing']);
        const workspace = task.workspace ?? '';
        await expect(archiveWorkspace(workspace + '/elsewhere')).resolves.toMatchObject({
            data: { archived_tasks: [] }
        });
        task.task_status = 'waiting';
        await expect(archiveWorkspace(workspace)).resolves.toMatchObject({ data: { archived_tasks: [] } });
        task.task_status = 'stopped';
        await expect(archiveWorkspace(workspace)).resolves.toMatchObject({ data: { archived_tasks: [taskId] } });
        await clientChannel.invoke('taskManager:toggleArchiveTask', taskId, false);

        // Test export handlers in web mode
        const exportLogRes = await clientChannel.invoke<{
            status: string;
            data: { canceled: boolean; filename?: string; content?: string; mimeType?: string };
        }>('setting:exportLogEntries', { scope: 'all' });
        expect(exportLogRes.status).toBe('ok');
        expect(exportLogRes.data.canceled).toBe(false);
        expect(exportLogRes.data.filename).toMatch(/^opendesk-logs-.*\.txt$/);

        const exportHtmlRes = await clientChannel.invoke<{
            status: string;
            data: { filename: string; content: string; mimeType: string };
        }>('taskManager:exportTask', taskId, `web-download://custom-${taskId}.html`);
        expect(exportHtmlRes.status).toBe('ok');
        expect(exportHtmlRes.data.filename).toBe(`custom-${taskId}.html`);
        expect(exportHtmlRes.data.content).toContain('<html');
        expect(exportHtmlRes.data.content).toContain('Web Searchable Task');

        const fontPath = path.join(workspaceDir, 'test-font.woff2');
        await fs.writeFile(fontPath, Buffer.from([1, 2, 3, 4]));
        const fontUrl = pathToFileURL(fontPath).href;
        const saveExportHtmlRes = await clientChannel.invoke<{
            status: string;
            data: { filename: string; content: string; mimeType: string };
        }>('taskManager:saveExportHtml', 'web-download://export.html', `<style>src:url(${fontUrl})</style>`, [fontUrl]);
        expect(saveExportHtmlRes.status).toBe('ok');
        expect(saveExportHtmlRes.data.filename).toBe('export.html');
        expect(saveExportHtmlRes.data.content).toContain('data:font/woff2;base64,');

        const exportJsonRes = await clientChannel.invoke<{
            status: string;
            data: { filename: string; content: string; mimeType: string };
        }>('taskManager:exportTaskJson', taskId, `${taskId}.json`);
        expect(exportJsonRes.status).toBe('ok');
        expect(exportJsonRes.data.filename).toBe(`${taskId}.json`);
        expect(JSON.parse(exportJsonRes.data.content).task_id).toBe(taskId);

        const missingJsonRes = await clientChannel.invoke<{ status: string; message: string }>(
            'taskManager:exportTaskJson',
            'missing-task',
            'missing.json'
        );
        expect(missingJsonRes).toEqual({ status: 'error', message: 'task missing-task not found' });

        task.internal = true;
        task.task_name = '[记忆更新] 长期记忆';
        await clientChannel.invoke('taskManager:renameTask', taskId, 'Review');
        expect(task.origin).toEqual({ type: 'automation' });

        // Closing the client WebSocket automatically cleans up task and taskList subscribers
        serverSocket.close();
        expect(task.subscribers.some((sub) => sub.subscription_id === taskSub.data)).toBe(false);
        expect(taskManagerState.subscribers.some((sub) => sub.subscription_id === listSub.data)).toBe(false);

        taskManagerState.removeTask(taskId);
        await taskManagerState.flushAllPendingSaves();
    });

    test('web file-watch and notification handlers stream events and clean up on disconnect', async () => {
        const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-web-stage2-'));
        const watchedFile = path.join(workspaceDir, 'watched.txt');
        await fs.writeFile(watchedFile, 'v1', 'utf8');
        cleanups.push(() => {
            void fs.rm(workspaceDir, { recursive: true, force: true });
        });

        setPlatform(
            new WebPlatform({
                getEffectiveWorkspace: () => workspaceDir,
                permissionPromptProvider: {
                    prompt: async () => ({ decision: 'deny', rememberScope: 'none' })
                },
                askUserProvider: { prompt: async () => ({ answers: {}, cancelled: true }) }
            })
        );
        GlobalState.initialize();

        const { serverChannel, clientChannel, serverSocket } = createConnectedChannelPair();
        const disposeHandlers = registerWebHandlers(serverChannel, {
            getPermissionPromptProvider: () => ({
                prompt: async () => ({ decision: 'deny', rememberScope: 'none' })
            })
        });
        cleanups.push(
            () => disposeHandlers(),
            () => clientChannel.dispose(),
            () => serverChannel.dispose()
        );

        const fileEvents: Array<{ id: unknown; change: unknown }> = [];
        clientChannel.on('fs:fileChanged', (_ev, id, change) => {
            fileEvents.push({ id, change });
        });

        // fs.watch 事件在 CI 高并发下可能晚于固定延时到达，改为轮询等待
        const waitFor = async (predicate: () => boolean, timeoutMs = 10000): Promise<void> => {
            const deadline = Date.now() + timeoutMs;
            while (!predicate() && Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, 50));
            }
        };

        await clientChannel.invoke('fs:watchFile', 'w-1', watchedFile, false);
        await clientChannel.invoke('fs:watchFile', 'd-1', workspaceDir, true);
        await fs.writeFile(watchedFile, 'v2', 'utf8');
        await waitFor(() => fileEvents.some((ev) => ev.id === 'w-1'));
        expect(fileEvents.some((ev) => ev.id === 'w-1')).toBe(true);

        clientChannel.send('fs:unwatchFile', 'w-1');
        clientChannel.send('fs:unwatchFile', 'd-1');
        const countBefore = fileEvents.length;
        await fs.writeFile(watchedFile, 'v3', 'utf8');
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(fileEvents.length).toBe(countBefore);

        const notifications: unknown[][] = [];
        clientChannel.on('notification:notificationReceived', (_ev, ...args) => {
            notifications.push(args);
        });
        const notifSubRes = await clientChannel.invoke<{ status: string }>('notification:subscribeNotification');
        expect(notifSubRes).toEqual({ status: 'ok' });

        await clientChannel.invoke('notification:sendNotification', 'info', 'web-test', 'Title', 'Body');
        expect(notifications).toContainEqual(['info', 'web-test', 'Title', 'Body']);

        const subscriberCountBeforeClose = NotificationManager.getInstance().subscribers.length;
        serverSocket.close();
        expect(NotificationManager.getInstance().subscribers.length).toBeLessThan(subscriberCountBeforeClose);
    });

    test('POST /api/uploads stores files safely and extracts valid chat attachment images', async () => {
        const uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-web-uploads-'));
        cleanups.push(() => {
            void fs.rm(uploadDir, { recursive: true, force: true });
        });

        const app = new Hono();
        registerWebUploadRoutes(app, {
            getUploadDir: () => uploadDir,
            maxFileSizeBytes: 1024
        });

        // Empty payload -> 400
        const emptyRes = await app.request('/api/uploads', { method: 'POST', body: new FormData() });
        expect(emptyRes.status).toBe(400);

        // Normal file upload
        const normalForm = new FormData();
        normalForm.append(
            'files',
            new File([Buffer.from('hello upload')], '../evil/notes.txt', { type: 'text/plain' })
        );
        const normalRes = await app.request('/api/uploads', { method: 'POST', body: normalForm });
        expect(normalRes.status).toBe(200);
        const normalJson = (await normalRes.json()) as {
            status: string;
            data: { filePaths: string[]; images: unknown[]; failedImageNames: string[] };
        };
        expect(normalJson.status).toBe('ok');
        expect(normalJson.data.filePaths).toHaveLength(1);
        expect(normalJson.data.filePaths[0].startsWith(uploadDir.replace(/\\/g, '/'))).toBe(true);
        await expect(fs.readFile(normalJson.data.filePaths[0], 'utf8')).resolves.toBe('hello upload');

        // Chat attachments mode: valid 1x1 PNG + broken PNG
        const validPngBase64 =
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
        const chatForm = new FormData();
        chatForm.append('files', new File([Buffer.from(validPngBase64, 'base64')], 'tiny.png', { type: 'image/png' }));
        chatForm.append('files', new File([Buffer.from('not-a-png')], 'broken.png', { type: 'image/png' }));
        const chatRes = await app.request('/api/uploads?mode=chat-attachments', { method: 'POST', body: chatForm });
        expect(chatRes.status).toBe(200);
        const chatJson = (await chatRes.json()) as {
            status: string;
            data: {
                filePaths: string[];
                images: Array<{ name: string; dataUrl: string }>;
                failedImageNames: string[];
            };
        };
        expect(chatJson.data.images).toHaveLength(1);
        expect(chatJson.data.images[0].name).toBe('tiny.png');
        expect(chatJson.data.images[0].dataUrl).toMatch(/^data:image\/png;base64,/);
        expect(chatJson.data.failedImageNames).toEqual(['broken.png']);

        // Oversized file -> 413
        const bigForm = new FormData();
        bigForm.append('files', new File([Buffer.alloc(2048, 65)], 'big.txt', { type: 'text/plain' }));
        const bigRes = await app.request('/api/uploads', { method: 'POST', body: bigForm });
        expect(bigRes.status).toBe(413);

        // Cross-origin POST /api/uploads is rejected on standalone Hono app -> 403
        const evilForm = new FormData();
        evilForm.append('files', new File([Buffer.from('evil')], 'evil.txt', { type: 'text/plain' }));
        const evilRes = await app.request('http://127.0.0.1:3000/api/uploads', {
            method: 'POST',
            headers: { Origin: 'https://evil.example.test' },
            body: evilForm
        });
        expect(evilRes.status).toBe(403);

        // Content-Length exceeding maxTotalBytes is rejected before buffering formData
        const contentLenRes = await app.request('http://127.0.0.1:3000/api/uploads', {
            method: 'POST',
            headers: { 'Content-Length': String(999_999_999) },
            body: 'ignored'
        });
        expect(contentLenRes.status).toBe(413);

        // Partial write rollback: if file #2 exceeds maxFileSizeBytes, file #1 is unlinked
        const beforeFiles = await fs.readdir(uploadDir);
        const partialForm = new FormData();
        partialForm.append('files', new File([Buffer.from('first-ok')], 'first.txt', { type: 'text/plain' }));
        partialForm.append('files', new File([Buffer.alloc(2048, 66)], 'second-too-big.txt', { type: 'text/plain' }));
        const partialRes = await app.request('/api/uploads', { method: 'POST', body: partialForm });
        expect(partialRes.status).toBe(413);
        const afterFiles = await fs.readdir(uploadDir);
        expect(afterFiles).toEqual(beforeFiles);
    });

    test('delivers initial server events without subscription race and isolates unsubscribe ownership', async () => {
        const pairA = createConnectedChannelPair();
        const wss = new EventEmitter();
        const serverChannel = new WebServerChannel(wss as unknown as WebSocketServer);
        const socketA = new FakeBrowserSocket();
        const srvSocketA = new FakeNodeServerSocket(socketA);
        socketA.onSend = (d) => srvSocketA.emit('message', Buffer.from(d), false);
        const clientA = new WebClientChannel('ws://localhost/channel', {
            createSocket: () => socketA as unknown as WebSocket
        });
        wss.emit('connection', srvSocketA);
        socketA.open();

        const socketB = new FakeBrowserSocket();
        const srvSocketB = new FakeNodeServerSocket(socketB);
        socketB.onSend = (d) => srvSocketB.emit('message', Buffer.from(d), false);
        const clientB = new WebClientChannel('ws://localhost/channel', {
            createSocket: () => socketB as unknown as WebSocket
        });
        wss.emit('connection', srvSocketB);
        socketB.open();

        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-web-sub-race-'));
        const origGlobal = (GlobalState as unknown as { instance?: GlobalState }).instance;
        const origTaskList = [];
        GlobalState.initialize();
        const disposeHandlers = registerWebHandlers(serverChannel, {
            getPermissionPromptProvider: () => ({ prompt: async () => ({ decision: 'deny', rememberScope: 'none' }) })
        });
        cleanups.push(
            () => pairA.clientChannel.dispose(),
            () => pairA.serverChannel.dispose(),
            () => disposeHandlers(),
            () => clientA.dispose(),
            () => clientB.dispose(),
            () => serverChannel.dispose(),
            () => {
                (GlobalState as unknown as { instance?: GlobalState }).instance = origGlobal;
                void origTaskList;
                void fs.rm(tempDir, { recursive: true, force: true });
            }
        );

        // Client A subscribes to notifications via RPC invoke and verifies immediate server-side subscription
        await clientA.invoke('notification:subscribeNotification');
        const senderIds = [
            ...(serverChannel as unknown as { clients: Map<string, { subscriptions: Set<string> }> }).clients.entries()
        ];
        expect(senderIds.some(([, c]) => c.subscriptions.has('notification:notificationReceived'))).toBe(true);

        // Client B cannot unsubscribe Client A's task list subscription
        const subIdA = (
            (await clientA.invoke('taskManager:subscribeTaskListUpdate')) as { status: string; data: string }
        ).data;
        const unsubByB = (await clientB.invoke('taskManager:unsubscribeTaskListUpdate', subIdA)) as {
            status: string;
            data: boolean;
        };
        expect(unsubByB).toEqual({ status: 'ok', data: false });

        const unsubByA = (await clientA.invoke('taskManager:unsubscribeTaskListUpdate', subIdA)) as {
            status: string;
            data: boolean;
        };
        expect(unsubByA).toEqual({ status: 'ok', data: true });
    });

    test('createWebInteractionRuntime handles no-subscriber fallback and live interactive round-trips', async () => {
        const { serverChannel, clientChannel } = createConnectedChannelPair();
        const runtime = createWebInteractionRuntime(serverChannel, {
            timeoutMs: 2000,
            switchTaskMode: async () => true
        });
        cleanups.push(
            () => runtime.dispose(),
            () => clientChannel.dispose(),
            () => serverChannel.dispose()
        );

        // With no active browser subscribers on permission/askUser/exitPlanMode channels, fails closed immediately
        await expect(runtime.permissionPromptProvider.prompt([], 'bash', [])).resolves.toEqual({
            decision: 'deny',
            rememberScope: 'none',
            denyReason: 'no_prompt_provider'
        });
        await expect(
            runtime.askUserProvider.prompt({ requestId: 'q1', questions: [], taskId: 't1', taskName: null })
        ).resolves.toEqual({ answers: {}, cancelled: true });
        await expect(runtime.exitPlanModeProvider.promptAndSwitch('plan body', '/tmp/plan.md', 't1')).resolves.toEqual({
            action: 'continue-editing'
        });

        // Once client subscribes to permission/askUser/exitPlanMode channels, prompts resolve from client responses
        clientChannel.on('permission:request', (_event, reqId) => {
            clientChannel.send('permission:response', reqId, {
                decision: 'allow',
                rememberScope: 'none'
            });
        });
        clientChannel.on('askUser:request', (_event, reqId) => {
            clientChannel.send('askUser:response', reqId, {
                answers: { 0: ['Yes'] },
                cancelled: false
            });
        });
        clientChannel.on('exitPlanMode:request', async (_event, reqId) => {
            const pending = (await clientChannel.invoke('exitPlanMode:getPending', 't2')) as {
                status: string;
                data: { requestId: string; planContent: string } | null;
            };
            expect(pending.status).toBe('ok');
            expect(pending.data?.planContent).toBe('detailed plan');
            clientChannel.send('exitPlanMode:response', reqId, { action: 'execute-standard' });
        });

        await expect(runtime.permissionPromptProvider.prompt([], 'bash', [], { taskId: 't2' })).resolves.toEqual({
            decision: 'allow',
            rememberScope: 'none'
        });
        await expect(
            runtime.askUserProvider.prompt({ requestId: 'q2', questions: [], taskId: 't2', taskName: 'Demo' })
        ).resolves.toEqual({
            answers: { 0: ['Yes'] },
            cancelled: false
        });
        await expect(
            runtime.exitPlanModeProvider.promptAndSwitch('detailed plan', '/tmp/plan2.md', 't2')
        ).resolves.toEqual({
            action: 'execute-standard'
        });
    });

    test('createWebInteractionRuntime resolves pending permission prompts on mode/rule re-check', async () => {
        const { serverChannel, clientChannel } = createConnectedChannelPair();
        const runtime = createWebInteractionRuntime(serverChannel, { timeoutMs: 2000 });
        cleanups.push(
            () => runtime.dispose(),
            () => clientChannel.dispose(),
            () => serverChannel.dispose()
        );

        const requests: string[] = [];
        const dismissals: string[] = [];
        clientChannel.on('permission:request', (_event, reqId) => {
            requests.push(reqId as string);
        });
        clientChannel.on('permission:dismiss', (_event, reqId) => {
            dismissals.push(reqId as string);
        });

        const pending = runtime.permissionPromptProvider.prompt(
            [{ resourceType: 'file', action: 'read', resourcePath: '/home/u/.npmrc' }],
            'executeZsh',
            [],
            { taskId: 'task-1', taskName: 'Task 1' }
        );
        expect(requests).toHaveLength(1);

        const enforcer = {
            check: async (request: unknown) => ({ effect: 'deny' as const, request }),
            checkAll: async () => null,
            checkAllDetailed: async () => [
                {
                    effect: 'deny' as const,
                    request: { resourceType: 'file', action: 'read', resourcePath: '/home/u/.npmrc' }
                }
            ],
            addRule: async () => {},
            removeRule: async () => {}
        };
        await runtime.permissionPromptProvider.notifyPermissionRulesChanged?.(enforcer as never, ['task-1'], {
            nonInteractive: true
        });

        await expect(pending).resolves.toEqual({
            decision: 'deny',
            rememberScope: 'none',
            denyReason: 'policy_denied'
        });
        expect(dismissals).toEqual([requests[0]]);
    });

    test('Web applicationRegistry extras support real event subscriptions and main-world streams', async () => {
        const { serverChannel, clientChannel } = createConnectedChannelPair();
        const receivedChunks: unknown[] = [];
        class WebStreamDemoApplication extends BaseApplication {
            _sub?: { send: (ch: string, ...args: unknown[]) => void };

            constructor() {
                super('demo', false);
            }

            getName(): string {
                return 'Demo';
            }

            static getWorkerClass(): typeof BaseWorker {
                return BaseWorker;
            }

            addSubscriber(_evt: string, sub: { send: (ch: string, ...args: unknown[]) => void }): void {
                this._sub = sub;
            }

            removeSubscriber(): void {}

            async *demoStream(label: string) {
                yield `${label}-1`;
                yield `${label}-2`;
            }
        }
        class WebWorkerlessDemoApplication extends BaseApplication {
            constructor() {
                super('workerless', false);
            }

            getName(): string {
                return 'Workerless';
            }
        }
        const appStub = new WebStreamDemoApplication();

        const origApps = ApplicationRegistry.applications;
        ApplicationRegistry.applications = new Map<string, BaseApplication>([
            ['demo', appStub],
            ['workerless', new WebWorkerlessDemoApplication()]
        ]);
        const disposeShared = registerWebHandlers(serverChannel, {
            getPermissionPromptProvider: () => ({ prompt: async () => ({ decision: 'deny', rememberScope: 'none' }) })
        });
        cleanups.push(
            () => {
                ApplicationRegistry.applications = origApps;
            },
            () => disposeShared(),
            () => clientChannel.dispose(),
            () => serverChannel.dispose()
        );

        const events: unknown[] = [];
        clientChannel.on('applicationRegistry:event:ping', (_e, payload) => events.push(payload));
        await expect(clientChannel.invoke('applicationRegistry:subscribe', 'demo', 'ping')).resolves.toEqual({
            status: 'ok'
        });
        (appStub as { _sub?: { send: (ch: string, ...args: unknown[]) => void } })._sub?.send(
            'applicationRegistry:event:ping',
            { count: 1 }
        );
        expect(events).toEqual([{ count: 1 }]);

        // Missing app returns error instead of silent ok
        await expect(clientChannel.invoke('applicationRegistry:subscribe', 'missing', 'ping')).resolves.toEqual({
            status: 'error',
            message: 'application missing not found'
        });

        const streamInit = (await clientChannel.invoke(
            'applicationRegistry:streamCallMainWorld',
            'demo',
            'demoStream',
            'chunk'
        )) as { status: string; requestId: string };
        expect(streamInit.status).toBe('ok');
        await new Promise<void>((resolve) => {
            clientChannel.on(`applicationRegistry:streamChunk:${streamInit.requestId}`, (_e, chunk) => {
                if (chunk === undefined) {
                    resolve();
                } else {
                    receivedChunks.push(chunk);
                }
            });
        });
        expect(receivedChunks).toEqual(['chunk-1', 'chunk-2']);

        // Disabled application is blocked for subscribe, streamCallMainWorld, and streamCall
        getFeatureManager().setApplicationDisabled('demo', 'test-disable', true);
        try {
            await expect(clientChannel.invoke('applicationRegistry:subscribe', 'demo', 'ping')).resolves.toMatchObject({
                status: 'error'
            });
            await expect(
                clientChannel.invoke('applicationRegistry:streamCallMainWorld', 'demo', 'demoStream', 'chunk')
            ).resolves.toMatchObject({ status: 'error' });
            await expect(
                clientChannel.invoke('applicationRegistry:streamCall', 'demo', 'demoStream', 'chunk')
            ).resolves.toMatchObject({ status: 'error' });
        } finally {
            getFeatureManager().setApplicationDisabled('demo', 'test-disable', false);
        }

        // 启动期 worker 尚未 spawn：streamCall 应等待就绪而不是立即返回未初始化错误
        const originalGlobalWorker = ApplicationRegistry.globalWorker;
        ApplicationRegistry.globalWorker = null;
        cleanups.push(() => {
            ApplicationRegistry.globalWorker = originalGlobalWorker;
        });

        let streamSettled = false;
        const pendingStream = clientChannel
            .invoke('applicationRegistry:streamCall', 'demo', 'demoStream', 'chunk')
            .then((response) => {
                streamSettled = true;
                return response;
            });
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(streamSettled).toBe(false);

        // workerless 应用在 worker 未就绪时也不白等
        expect(await clientChannel.invoke('applicationRegistry:streamCall', 'workerless', 'demoStream')).toEqual({
            status: 'error',
            message: 'worker workerless not found'
        });

        const streamPostMessage = jest.fn();
        ApplicationRegistry.globalWorker = { postMessage: streamPostMessage } as never;
        const webInit = (await pendingStream) as { status: string; requestId: string };
        expect(webInit.status).toBe('ok');
        // web 侧 postMessage 在 setTimeout(0) 里发出，等这一个 tick 后再断言
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(streamPostMessage).toHaveBeenCalledWith(
            expect.objectContaining({ bundleName: 'demo', methodName: 'demoStream', stream: true })
        );
        const webChunks: unknown[] = [];
        clientChannel.on(`applicationRegistry:streamChunk:${webInit.requestId}`, (_e, chunk) => {
            webChunks.push(chunk);
        });
        const webWorker = ApplicationRegistry.getGlobalWorker();
        dispatchWorkerMessage({ type: 'response_chunk', id: webInit.requestId, chunk: 'web-part' }, webWorker);
        dispatchWorkerMessage({ type: 'response_complete', id: webInit.requestId, status: 'ok' }, webWorker);
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(webChunks).toContain('web-part');
        expect(ApplicationRegistry.pendingStreamRequests.has(webInit.requestId)).toBe(false);
    });

    test('createWebInteractionRuntime switches mode, validates payloads, isolates per-task cancel, and settles on disconnect', async () => {
        const wss = new EventEmitter();
        const serverChannel = new WebServerChannel(wss as unknown as WebSocketServer);
        const clientSocket = new FakeBrowserSocket();
        const serverSocket = new FakeNodeServerSocket(clientSocket);
        clientSocket.onSend = (d) => serverSocket.emit('message', Buffer.from(d), false);
        const clientChannel = new WebClientChannel('ws://localhost/channel', {
            createSocket: () => clientSocket as unknown as WebSocket
        });
        wss.emit('connection', serverSocket);
        clientSocket.open();

        const switchCalls: Array<{ taskId: string; modeId: string }> = [];
        const runtime = createWebInteractionRuntime(serverChannel, {
            timeoutMs: 5000,
            switchTaskMode: async (taskId, modeId) => {
                switchCalls.push({ taskId, modeId });
                return modeId !== 'solo';
            }
        });
        cleanups.push(
            () => runtime.dispose(),
            () => clientChannel.dispose(),
            () => serverChannel.dispose()
        );

        // Subscribe on client so runtime sees active UI listener
        clientChannel.on('permission:request', (_e, reqId) => {
            // First send malformed payloads (must be ignored), then a valid allow
            clientChannel.send('permission:response', reqId, { decision: 'bogus', rememberScope: 'none' });
            clientChannel.send('permission:response', reqId, { decision: 'allow', rememberScope: 'invalid-scope' });
            clientChannel.send('permission:response', reqId, { decision: 'allow', rememberScope: 'prefix' });
        });
        await expect(runtime.permissionPromptProvider.prompt([], 'bash', [], { taskId: 'task-perm' })).resolves.toEqual(
            { decision: 'allow', rememberScope: 'prefix' }
        );

        // exitPlanMode switches task mode on approval, and falls back to continue-editing if switch fails
        let planAction: 'execute-standard' | 'execute-solo' = 'execute-standard';
        clientChannel.on('exitPlanMode:request', (_e, reqId) => {
            clientChannel.send('exitPlanMode:response', reqId, { action: 'invalid-action' });
            clientChannel.send('exitPlanMode:response', reqId, { action: planAction });
        });
        await expect(runtime.exitPlanModeProvider.promptAndSwitch('plan', '/p.md', 'task-plan-1')).resolves.toEqual({
            action: 'execute-standard'
        });
        expect(switchCalls).toContainEqual({ taskId: 'task-plan-1', modeId: 'standard' });

        planAction = 'execute-solo';
        await expect(runtime.exitPlanModeProvider.promptAndSwitch('plan', '/p.md', 'task-plan-2')).resolves.toEqual({
            action: 'continue-editing'
        });
        expect(switchCalls).toContainEqual({ taskId: 'task-plan-2', modeId: 'solo' });

        // Per-task forTask() cancelCurrent only cancels its own task, leaving sibling task pending until disconnect
        let askCount = 0;
        const askReqIds: string[] = [];
        clientChannel.on('askUser:request', (_e, reqId) => {
            askCount += 1;
            askReqIds.push(String(reqId));
        });
        const scopedA = runtime.forTask('task-A');
        const scopedB = runtime.forTask('task-B');
        const promiseA = scopedA.askUserProvider.prompt({
            requestId: 'qa',
            questions: [],
            taskId: 'task-A',
            taskName: null
        });
        const promiseB = scopedB.askUserProvider.prompt({
            requestId: 'qb',
            questions: [],
            taskId: 'task-B',
            taskName: null
        });
        expect(askCount).toBe(2);
        expect(scopedA.askUserProvider.isPrompting?.()).toBe(true);
        expect(scopedB.askUserProvider.isPrompting?.()).toBe(true);

        // Cancelling task A resolves A cleanly while B remains prompting
        scopedA.askUserProvider.cancelCurrent?.();
        await expect(promiseA).resolves.toEqual({ answers: {}, cancelled: true });
        expect(scopedA.askUserProvider.isPrompting?.()).toBe(false);
        expect(scopedB.askUserProvider.isPrompting?.()).toBe(true);

        // Closing the last browser socket settles remaining pending task B immediately (no 5s wait)
        serverSocket.close();
        await expect(promiseB).resolves.toEqual({ answers: {}, cancelled: true });
        expect(scopedB.askUserProvider.isPrompting?.()).toBe(false);
    });

    test('shared handlers also register and dispose cleanly on ElectronMainChannel', async () => {
        const ipcHandlers = new Map<string, (_event: { sender: { id: number } }, ...args: unknown[]) => unknown>();
        const ipcMainMock = {
            handle: jest.fn((ch: string, fn: (_event: { sender: { id: number } }, ...args: unknown[]) => unknown) => {
                ipcHandlers.set(ch, fn);
            }),
            removeHandler: jest.fn((ch: string) => {
                ipcHandlers.delete(ch);
            }),
            on: jest.fn(),
            removeListener: jest.fn()
        };
        const broadcast = jest.fn();
        const channel = new ElectronMainChannel(ipcMainMock as unknown as IpcMain, {
            sendTo: jest.fn(),
            broadcast
        });

        let currentModeId: string | null = null;
        const disposers = [
            registerFeaturesHandlers(channel),
            registerSettingHandlers(channel, { syncDebugMode: false }),
            registerModeHandlers(channel, {
                getCurrentModeId: () => currentModeId,
                setCurrentModeId: (id) => {
                    currentModeId = id;
                },
                getPermissionPromptProvider: () => ({
                    prompt: async () => ({ decision: 'deny', rememberScope: 'none' })
                })
            }),
            registerWorkspaceHandlers(channel)
        ];

        expect(ipcHandlers.has('features:getState')).toBe(true);
        expect(ipcHandlers.has('setting:getBuildTime')).toBe(true);
        expect(ipcHandlers.has('mode:getSupportedModes')).toBe(true);
        expect(ipcHandlers.has('workspace:getEffectiveWorkspace')).toBe(true);

        const featuresRes = (await ipcHandlers.get('features:getState')!({ sender: { id: 1 } })) as {
            status: string;
        };
        expect(featuresRes.status).toBe('ok');

        const electronBuildTime = (await ipcHandlers.get('setting:getBuildTime')!({ sender: { id: 1 } })) as {
            status: string;
            data: { time: string; dev: boolean };
        };
        expect(electronBuildTime.status).toBe('ok');
        expect(typeof electronBuildTime.data.time).toBe('string');

        // 任务模式变化（含渠道/办公等非 GUI 切换路径）要广播给渲染端
        const taskManagerState = GlobalState.getInstance().taskManagerState;
        taskManagerState.notifyTaskModeChanged('task-mode', 'plan');
        expect(broadcast).toHaveBeenCalledWith('mode:taskModeChanged', 'task-mode', 'plan');
        broadcast.mockClear();

        for (const dispose of disposers.reverse()) {
            dispose();
        }
        // 卸载后不再广播，避免残留监听器
        taskManagerState.notifyTaskModeChanged('task-mode', 'solo');
        expect(broadcast).not.toHaveBeenCalled();
        expect(ipcHandlers.size).toBe(0);
    });

    test('web handlers align sidebar view preferences, taskView memory retention/release, drafts, and modelauth', async () => {
        const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-web-memory-'));
        cleanups.push(() => {
            void fs.rm(workspaceDir, { recursive: true, force: true });
        });

        setPlatform(
            new WebPlatform({
                getEffectiveWorkspace: () => workspaceDir,
                permissionPromptProvider: {
                    prompt: async () => ({ decision: 'deny', rememberScope: 'none' })
                },
                askUserProvider: { prompt: async () => ({ answers: {}, cancelled: true }) }
            })
        );
        GlobalState.initialize();

        const { serverChannel, clientChannel, serverSocket } = createConnectedChannelPair();
        const disposeHandlers = registerWebHandlers(serverChannel, {
            getPermissionPromptProvider: () => ({
                prompt: async () => ({ decision: 'deny', rememberScope: 'none' })
            })
        });
        cleanups.push(
            () => disposeHandlers(),
            () => clientChannel.dispose(),
            () => serverChannel.dispose()
        );

        await expect(
            clientChannel.invoke('taskManager:saveCollapsedGroups', {
                collapsed_workspace_groups: ['workspace:/demo'],
                collapsed_pinned: true
            })
        ).resolves.toEqual({ status: 'ok' });
        await expect(clientChannel.invoke('taskManager:saveDefaultView', 'workspace')).resolves.toEqual({
            status: 'ok'
        });

        const viewRes = await clientChannel.invoke<{
            status: string;
            data: {
                collapsed_workspace_groups?: string[];
                collapsed_pinned: boolean;
                default_view?: string;
            };
        }>('taskManager:getTaskView');
        expect(viewRes.status).toBe('ok');
        expect(viewRes.data.collapsed_workspace_groups).toEqual(['workspace:/demo']);
        expect(viewRes.data.collapsed_pinned).toBe(true);
        expect(viewRes.data.default_view).toBe('workspace');

        const authProvidersRes = await clientChannel.invoke<{ status: string; data: unknown[] }>(
            'modelauth:listProviders'
        );
        expect(authProvidersRes.status).toBe('ok');
        expect(Array.isArray(authProvidersRes.data)).toBe(true);

        const taskManagerState = GlobalState.getInstance().taskManagerState;
        const created = await clientChannel.invoke<{ status: string; data: string }>('taskManager:createTask', {});
        expect(created.status).toBe('ok');
        const taskId = created.data;
        const task = taskManagerState.getTask(taskId)!;
        task._dirty = false;
        task.task_status = 'stopped';

        const subRes = await clientChannel.invoke<{ status: string; data: string }>(
            'taskManager:subscribeTaskUpdate',
            taskId,
            true
        );
        expect(subRes.status).toBe('ok');
        const subId = subRes.data;
        const subscriber = task.subscribers.find((candidate) => candidate.subscription_id === subId)!;
        expect(subscriber.keepsTaskMemoryLoaded).toBe(true);

        subscriber.taskViewHeartbeatAt = 0;
        await expect(clientChannel.invoke('taskManager:renewTaskViewMemory', taskId, subId)).resolves.toBe(true);
        expect(subscriber.taskViewHeartbeatAt).toBeGreaterThan(0);

        subscriber.taskViewHeartbeatAt = 0;
        clientChannel.send('taskManager:taskViewHeartbeat', [[subId, taskId]]);
        expect(subscriber.taskViewHeartbeatAt).toBeGreaterThan(0);

        subscriber.taskViewHeartbeatAt = 0;
        await expect(clientChannel.invoke('taskManager:getFullTask', taskId, subId)).resolves.toMatchObject({
            status: 'ok'
        });
        expect(subscriber.taskViewHeartbeatAt).toBeGreaterThan(0);

        const setDraftSpy = jest.spyOn(taskManagerState, 'setTaskDraftPresence').mockResolvedValue();
        const reconcileDraftsSpy = jest.spyOn(taskManagerState, 'reconcileTaskDrafts').mockResolvedValue();
        await clientChannel.invoke('taskManager:setTaskDraftPresence', taskId, true, 'main');
        await clientChannel.invoke('taskManager:setTaskDraftPresence', taskId, true, 'other');
        await clientChannel.invoke('taskManager:reconcileTaskDrafts', [taskId], 'application');
        await clientChannel.invoke('taskManager:reconcileTaskDrafts', [taskId], 'other');
        expect(setDraftSpy).toHaveBeenCalledTimes(1);
        expect(setDraftSpy).toHaveBeenCalledWith(taskId, true, 'main');
        expect(reconcileDraftsSpy).toHaveBeenCalledTimes(1);
        expect(reconcileDraftsSpy).toHaveBeenCalledWith([taskId], 'application');

        await clientChannel.invoke('taskManager:unsubscribeTaskUpdate', taskId, subId);
        expect(task._fullyLoaded).toBe(false);

        const cached = await clientChannel.invoke<{ data: string }>('taskManager:subscribeTaskUpdate', taskId, true);
        taskManagerState.removeTask(taskId);
        await expect(clientChannel.invoke('taskManager:unsubscribeTaskUpdate', taskId, cached.data)).resolves.toEqual({
            status: 'ok',
            data: false
        });
        serverSocket.close();
        await taskManagerState.flushAllPendingSaves();
    });
});

describe('Web applicationRegistry:streamCall worker readiness lifecycle', () => {
    function createFakeWebChannel() {
        const handlers = new Map<string, (event: { senderId: string }, ...args: unknown[]) => unknown>();
        let disconnectListener: ((clientId: string) => void) | undefined;
        const subscribeClient = jest.fn();
        const unsubscribeClient = jest.fn();
        const sendTo = jest.fn();
        const fake = Object.assign(Object.create(WebServerChannel.prototype), {
            handle: (name: string, fn: (event: { senderId: string }, ...args: unknown[]) => unknown) => {
                handlers.set(name, fn);
            },
            removeHandler: (name: string) => {
                handlers.delete(name);
            },
            onClientDisconnect: (fn: (clientId: string) => void) => {
                disconnectListener = fn;
                return () => {
                    disconnectListener = undefined;
                };
            },
            subscribeClient,
            unsubscribeClient,
            sendTo
        });
        return {
            fake: fake as WebServerChannel,
            handlers,
            subscribeClient,
            unsubscribeClient,
            sendTo,
            disconnect: (clientId: string) => disconnectListener?.(clientId)
        };
    }

    test('client disconnect during worker wait does not create orphan stream or send to worker', async () => {
        class WebWorkerApp extends BaseApplication {
            getName(): string {
                return 'demo';
            }
            static getWorkerClass(): typeof BaseWorker {
                return BaseWorker;
            }
        }
        const origApps = ApplicationRegistry.applications;
        const origWorker = ApplicationRegistry.globalWorker;
        ApplicationRegistry.applications = new Map<string, BaseApplication>([['demo', new WebWorkerApp('demo')]]);
        ApplicationRegistry.globalWorker = null;
        ApplicationRegistry.pendingStreamRequests.clear();

        const channel = createFakeWebChannel();
        const dispose = registerWebApplicationRegistryExtras(channel.fake);
        try {
            const pending = Promise.resolve(
                channel.handlers.get('applicationRegistry:streamCall')!(
                    { senderId: 'client-gone' },
                    'demo',
                    'demoStream'
                )
            ) as Promise<{ status: string }>;
            await new Promise((resolve) => setTimeout(resolve, 40));
            channel.disconnect('client-gone');

            const postMessage = jest.fn();
            ApplicationRegistry.globalWorker = { postMessage } as never;
            const result = await pending;
            expect(result.status).toBe('error');
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(postMessage).not.toHaveBeenCalled();
            expect(channel.subscribeClient).not.toHaveBeenCalled();
            expect(channel.sendTo).not.toHaveBeenCalled();
            expect(ApplicationRegistry.pendingStreamRequests.size).toBe(0);
        } finally {
            dispose();
            ApplicationRegistry.applications = origApps;
            ApplicationRegistry.globalWorker = origWorker;
            ApplicationRegistry.pendingStreamRequests.clear();
        }
    });

    test('workerless application is rejected before waiting for global worker', async () => {
        class NoWorkerApp extends BaseApplication {
            getName(): string {
                return 'noworker';
            }
        }
        const origApps = ApplicationRegistry.applications;
        const origWorker = ApplicationRegistry.globalWorker;
        ApplicationRegistry.applications = new Map<string, BaseApplication>([
            ['noworker', new NoWorkerApp('noworker')]
        ]);
        ApplicationRegistry.globalWorker = null;

        const channel = createFakeWebChannel();
        const dispose = registerWebApplicationRegistryExtras(channel.fake);
        try {
            const result = await Promise.race([
                Promise.resolve(
                    channel.handlers.get('applicationRegistry:streamCall')!(
                        { senderId: 'client-1' },
                        'noworker',
                        'ping'
                    )
                ),
                new Promise((resolve) => setTimeout(() => resolve('waited-for-worker'), 200))
            ]);
            expect(result).toEqual({ status: 'error', message: 'worker noworker not found' });
        } finally {
            dispose();
            ApplicationRegistry.applications = origApps;
            ApplicationRegistry.globalWorker = origWorker;
        }
    });

    test('startup timeout after worker wait leaves no orphan client state or stream registration', async () => {
        class WebWorkerApp extends BaseApplication {
            getName(): string {
                return 'demo';
            }
            static getWorkerClass(): typeof BaseWorker {
                return BaseWorker;
            }
        }
        const origApps = ApplicationRegistry.applications;
        const origWorker = ApplicationRegistry.globalWorker;
        ApplicationRegistry.applications = new Map<string, BaseApplication>([['demo', new WebWorkerApp('demo')]]);
        ApplicationRegistry.globalWorker = null;
        ApplicationRegistry.pendingStreamRequests.clear();

        const channel = createFakeWebChannel();
        const dispose = registerWebApplicationRegistryExtras(channel.fake);
        const readySpy = jest.spyOn(ApplicationRegistry, 'ensureGlobalWorkerReady').mockResolvedValue(false);
        try {
            const result = await channel.handlers.get('applicationRegistry:streamCall')!(
                { senderId: 'client-timeout' },
                'demo',
                'demoStream'
            );
            expect(result).toEqual({ status: 'error', message: 'global worker not initialized yet' });
            expect(channel.subscribeClient).not.toHaveBeenCalled();
            expect(ApplicationRegistry.pendingStreamRequests.size).toBe(0);
            // 断连清理在超时后调用也不应残留任何 activeStreams 或 pendingTimers
            channel.disconnect('client-timeout');
            expect(ApplicationRegistry.pendingStreamRequests.size).toBe(0);
        } finally {
            readySpy.mockRestore();
            dispose();
            ApplicationRegistry.applications = origApps;
            ApplicationRegistry.globalWorker = origWorker;
            ApplicationRegistry.pendingStreamRequests.clear();
        }
    });
});
