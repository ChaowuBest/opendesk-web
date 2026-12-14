import { EventEmitter } from 'node:events';
import { describe, expect, jest, test } from '@jest/globals';
import { ClientChannel, type ChannelListener } from '../../../utils/channel.js';
import { ElectronMainChannel } from '../../../utils/electron-channel.js';
import { WebClientChannel, WebServerChannel } from '../../../utils/web-channel.js';
import type { IpcMain } from 'electron';
import { PlatformOptions } from '../../../platforms/factory.js';
import type { WebSocketServer } from 'ws';

class TestChannel extends ClientChannel {
    private readonly transportListeners = new Map<string, Set<ChannelListener>>();

    async invoke<T = unknown>(_channel: string, ..._args: unknown[]): Promise<T> {
        return 'response' as T;
    }

    send(_channel: string, ..._args: unknown[]): void {}

    protected listen(channel: string, listener: ChannelListener): () => void {
        const listeners = this.transportListeners.get(channel) ?? new Set<ChannelListener>();
        listeners.add(listener);
        this.transportListeners.set(channel, listeners);
        return () => {
            listeners.delete(listener);
            if (listeners.size === 0) this.transportListeners.delete(channel);
        };
    }

    emit(channel: string, ...args: unknown[]): void {
        for (const listener of this.transportListeners.get(channel) ?? []) {
            listener({ senderId: 'server' }, ...args);
        }
    }

    listenerCount(channel: string): number {
        return this.transportListeners.get(channel)?.size ?? 0;
    }
}

class FakeWebSocket {
    readyState = 0;
    readonly sentFrames: Array<Record<string, unknown>> = [];
    onSend: ((data: string) => void) | undefined;
    private readonly handlers = new Map<string, Set<(event: Event | MessageEvent) => void>>();

    addEventListener(type: string, listener: (event: Event | MessageEvent) => void): void {
        const listeners = this.handlers.get(type) ?? new Set();
        listeners.add(listener);
        this.handlers.set(type, listeners);
    }

    removeEventListener(type: string, listener: (event: Event | MessageEvent) => void): void {
        this.handlers.get(type)?.delete(listener);
    }

    send(data: string): void {
        this.sentFrames.push(JSON.parse(data) as Record<string, unknown>);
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

class FakeServerWebSocket extends EventEmitter {
    readyState = 1;

    constructor(private readonly clientSocket: FakeWebSocket) {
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

type FakeIpcEvent = { sender: { id: number } };
type FakeIpcHandler = (event: FakeIpcEvent, ...args: unknown[]) => unknown;
type FakeIpcListener = (event: FakeIpcEvent, ...args: unknown[]) => void;

class FakeIpcMain {
    readonly handlers = new Map<string, FakeIpcHandler>();
    readonly listeners = new Map<string, Set<FakeIpcListener>>();

    handle(channel: string, handler: FakeIpcHandler): void {
        this.handlers.set(channel, handler);
    }

    removeHandler(channel: string): void {
        this.handlers.delete(channel);
    }

    on(channel: string, listener: FakeIpcListener): void {
        const listeners = this.listeners.get(channel) ?? new Set();
        listeners.add(listener);
        this.listeners.set(channel, listeners);
    }

    removeListener(channel: string, listener: FakeIpcListener): void {
        const listeners = this.listeners.get(channel);
        listeners?.delete(listener);
        if (listeners?.size === 0) this.listeners.delete(channel);
    }

    invoke(channel: string, event: FakeIpcEvent, ...args: unknown[]): unknown {
        return this.handlers.get(channel)?.(event, ...args);
    }

    send(channel: string, event: FakeIpcEvent, ...args: unknown[]): void {
        for (const listener of this.listeners.get(channel) ?? []) listener(event, ...args);
    }
}

describe('ClientChannel', () => {
    test('matches listeners by channel and removes the transport listener after the last removal', () => {
        const channel = new TestChannel();
        const first = jest.fn();
        const second = jest.fn();
        channel.on('updates', first);
        channel.on('updates', second);

        expect(channel.listenerCount('updates')).toBe(1);
        channel.emit('updates', 'before');
        channel.removeListener('updates', first);
        channel.emit('updates', 'after');

        expect(first).toHaveBeenCalledTimes(1);
        expect(second).toHaveBeenCalledTimes(2);
        expect(channel.listenerCount('updates')).toBe(1);

        channel.removeAllListeners('updates');
        expect(channel.listenerCount('updates')).toBe(0);
    });

    test('supports one-time listeners', () => {
        const channel = new TestChannel();
        const listener = jest.fn();
        channel.once('updates', listener);
        channel.emit('updates', 'first');
        channel.emit('updates', 'second');

        expect(listener).toHaveBeenCalledTimes(1);
        expect(channel.listenerCount('updates')).toBe(0);
    });

    test('rejects new listeners after disposal', () => {
        const channel = new TestChannel();
        channel.dispose();

        expect(() => channel.on('updates', () => {})).toThrow('Client channel has been disposed');
    });
});

describe('ElectronMainChannel', () => {
    test('adapts ipcMain handlers, listeners, and outgoing messages', async () => {
        const ipcMain = new FakeIpcMain();
        const sendTo = jest.fn();
        const broadcast = jest.fn();
        const main = new ElectronMainChannel(ipcMain as unknown as IpcMain, { sendTo, broadcast });
        const event = { sender: { id: 42 } };
        const received = jest.fn();

        main.handle('value:get', (channelEvent, value) => {
            expect(channelEvent).toEqual({ senderId: '42' });
            return value;
        });
        main.on('value:set', received);

        expect(await ipcMain.invoke('value:get', event, 'ok')).toBe('ok');
        ipcMain.send('value:set', event, 'updated');
        expect(received).toHaveBeenCalledWith({ senderId: '42' }, 'updated');

        main.sendTo('42', 'value:changed', 'targeted');
        main.broadcast('value:changed', 'all');
        expect(sendTo).toHaveBeenCalledWith('42', 'value:changed', 'targeted');
        expect(broadcast).toHaveBeenCalledWith('value:changed', 'all');

        main.removeHandler('value:get');
        main.removeListener('value:set', received);
        expect(ipcMain.handlers.has('value:get')).toBe(false);
        expect(ipcMain.listeners.has('value:set')).toBe(false);
        main.dispose();
    });

    test('forwards senderFrameUrl when senderFrame is present', async () => {
        const ipcMain = new FakeIpcMain();
        const main = new ElectronMainChannel(ipcMain as unknown as IpcMain, {
            sendTo: jest.fn(),
            broadcast: jest.fn()
        });
        const event = { sender: { id: 7 }, senderFrame: { url: 'file:///app/index.html' } } as FakeIpcEvent & {
            senderFrame: { url: string };
        };
        const received = jest.fn();

        main.handle('frame:get', (channelEvent) => channelEvent);
        main.on('frame:send', received);

        expect(await ipcMain.invoke('frame:get', event)).toEqual({
            senderId: '7',
            senderFrameUrl: 'file:///app/index.html'
        });
        ipcMain.send('frame:send', event, 'ping');
        expect(received).toHaveBeenCalledWith(
            { senderId: '7', senderFrameUrl: 'file:///app/index.html' },
            'ping'
        );
        main.dispose();
    });

    test('forwards senderFrameId alongside senderFrameUrl when frame identifiers are present', async () => {
        const ipcMain = new FakeIpcMain();
        const main = new ElectronMainChannel(ipcMain as unknown as IpcMain, {
            sendTo: jest.fn(),
            broadcast: jest.fn()
        });
        const event = {
            sender: { id: 9 },
            senderFrame: { url: 'file:///app/index.html', processId: 12, routingId: 34 }
        } as FakeIpcEvent & {
            senderFrame: { url: string; processId: number; routingId: number };
        };
        const received = jest.fn();

        main.handle('frame:get', (channelEvent) => channelEvent);
        main.on('frame:send', received);

        expect(await ipcMain.invoke('frame:get', event)).toEqual({
            senderId: '9',
            senderFrameId: '12:34',
            senderFrameUrl: 'file:///app/index.html'
        });
        ipcMain.send('frame:send', event, 'ping');
        expect(received).toHaveBeenCalledWith(
            { senderId: '9', senderFrameId: '12:34', senderFrameUrl: 'file:///app/index.html' },
            'ping'
        );
        main.dispose();
    });
});

describe('PlatformOptions', () => {
    test('rejects unsupported platforms', () => {
        expect(() => PlatformOptions.getClientChannel('cli')).toThrow('Unsupported client channel platform: "cli"');
        expect(() => PlatformOptions.getServerChannel('cli')).toThrow('Unsupported server channel platform: "cli"');
    });

    test('returns cached web client and server channel singletons', () => {
        const socket = new FakeWebSocket();
        PlatformOptions.webSocketUrl = 'ws://localhost/channel';
        PlatformOptions.webSocketServer = new EventEmitter() as unknown as WebSocketServer;
        PlatformOptions.webChannelOptions = {
            createSocket: () => socket as unknown as WebSocket
        };
        const clientChannel = PlatformOptions.getClientChannel('web');
        const serverChannel = PlatformOptions.getServerChannel('web');

        expect(PlatformOptions.getClientChannel('web')).toBe(clientChannel);
        expect(PlatformOptions.getServerChannel('web')).toBe(serverChannel);
        clientChannel.dispose();
        serverChannel.dispose();
    });
});

describe('WebClientChannel', () => {
    test('sends request frames and resolves the matching response', async () => {
        const socket = new FakeWebSocket();
        const channel = new WebClientChannel('ws://localhost/channel', {
            createSocket: () => socket as unknown as WebSocket
        });
        const response = channel.invoke<string>('task:get', 'task-1');
        socket.open();
        await Promise.resolve();
        await Promise.resolve();

        expect(socket.sentFrames[0]).toMatchObject({
            type: 'request',
            channel: 'task:get',
            args: ['task-1']
        });
        socket.receive({
            type: 'response',
            id: socket.sentFrames[0].id,
            ok: true,
            data: 'task-data'
        });

        await expect(response).resolves.toBe('task-data');
        channel.dispose();
    });

    test('subscribes remotely once and removes the event listener by callback', () => {
        const socket = new FakeWebSocket();
        const channel = new WebClientChannel('ws://localhost/channel', {
            createSocket: () => socket as unknown as WebSocket
        });
        const listener = jest.fn();
        channel.on('task:update', listener);
        socket.open();

        expect(socket.sentFrames).toEqual([{ type: 'subscribe', channel: 'task:update' }]);
        socket.receive({ type: 'event', channel: 'task:update', args: ['task-1'] });
        channel.removeListener('task:update', listener);
        socket.receive({ type: 'event', channel: 'task:update', args: ['task-2'] });

        expect(listener).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledWith({ senderId: 'server' }, 'task-1');
        expect(socket.sentFrames[1]).toEqual({ type: 'unsubscribe', channel: 'task:update' });
        channel.dispose();
    });

    test('works with WebServerChannel for request, notification, and server events', async () => {
        const socket = new FakeWebSocket();
        const serverSocket = new FakeServerWebSocket(socket);
        const server = new EventEmitter();
        const main = new WebServerChannel(server as unknown as WebSocketServer);
        const channel = new WebClientChannel('ws://localhost/channel', {
            createSocket: () => socket as unknown as WebSocket
        });
        const receivedEvent = jest.fn();
        const receivedNotification = jest.fn();
        let senderId = '';

        socket.onSend = (data) => serverSocket.emit('message', Buffer.from(data), false);
        serverSocket.send = (data) => socket.receive(JSON.parse(data));
        server.emit('connection', serverSocket);

        main.handle('math:add', (_event, left, right) => Number(left) + Number(right));
        main.on('client:ready', (event, name) => {
            senderId = event.senderId;
            receivedNotification(name);
        });
        channel.on('server:notice', receivedEvent);
        socket.open();

        await expect(channel.invoke('math:add', 2, 3)).resolves.toBe(5);
        channel.send('client:ready', 'web-client');
        expect(receivedNotification).toHaveBeenCalledWith('web-client');

        main.sendTo(senderId, 'server:notice', 'private');
        expect(receivedEvent).toHaveBeenCalledWith({ senderId: 'server' }, 'private');

        main.dispose();
        channel.dispose();
    });
});
