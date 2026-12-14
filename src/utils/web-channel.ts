/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import { ClientChannel, ServerChannel, type ChannelEvent, type ChannelListener } from './channel.js';
import type { RawData, WebSocket as ServerWebSocket, WebSocketServer } from 'ws';

interface RequestFrame {
    type: 'request';
    id: string;
    channel: string;
    args: unknown[];
}

interface SendFrame {
    type: 'send';
    channel: string;
    args: unknown[];
}

interface SubscriptionFrame {
    type: 'subscribe' | 'unsubscribe';
    channel: string;
}

interface PendingRequest {
    resolve(value: unknown): void;
    reject(error: Error): void;
    timer: ReturnType<typeof setTimeout>;
}

interface WebChannelClient {
    id: string;
    socket: ServerWebSocket;
    subscriptions: Set<string>;
    onMessage: (data: RawData, isBinary: boolean) => void;
    onClose: () => void;
    onError: (error: Error) => void;
}

export interface WebChannelOptions {
    protocols?: string | string[];
    requestTimeoutMs?: number;
    createSocket?: (url: string | URL, protocols?: string | string[]) => WebSocket;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toError(value: unknown): Error {
    if (value instanceof Error) return value;
    return new Error(typeof value === 'string' ? value : String(value));
}

function toErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Renderer-side WebSocket adapter.
 *
 * Wire frames use request/response, send, subscribe/unsubscribe, and event types.
 */
export class WebClientChannel extends ClientChannel {
    private readonly socket: WebSocket;
    private readonly requestTimeoutMs: number;
    private readonly ready: Promise<void>;
    private resolveReady!: () => void;
    private rejectReady!: (error: Error) => void;
    private readySettled = false;
    private transportError: Error | undefined;
    private nextRequestId = 0;
    private readonly pendingRequests = new Map<string, PendingRequest>();
    private readonly eventListeners = new Map<string, Set<ChannelListener>>();
    private readonly pendingSends: object[] = [];

    constructor(url: string | URL, options: WebChannelOptions = {}) {
        super();
        this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
        if (!Number.isFinite(this.requestTimeoutMs) || this.requestTimeoutMs <= 0) {
            throw new RangeError('requestTimeoutMs must be a positive finite number');
        }
        this.ready = new Promise<void>((resolve, reject) => {
            this.resolveReady = resolve;
            this.rejectReady = reject;
        });
        this.ready.catch(() => {});

        const createSocket = options.createSocket ?? ((socketUrl, protocols) => new WebSocket(socketUrl, protocols));
        this.socket = createSocket(url, options.protocols);
        this.socket.addEventListener('open', this.handleOpen);
        this.socket.addEventListener('message', this.handleMessage);
        this.socket.addEventListener('error', this.handleError);
        this.socket.addEventListener('close', this.handleClose);

        if (this.socket.readyState === WebSocket.OPEN) {
            this.handleOpen();
        } else if (this.socket.readyState === WebSocket.CLOSED) {
            this.fail(new Error('WebSocket is already closed'));
        }
    }

    invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
        this.assertActive();
        return this.sendRequest<T>(channel, args);
    }

    send(channel: string, ...args: unknown[]): void {
        this.assertActive();
        const frame = { type: 'send', channel, args } satisfies SendFrame;
        if (this.socket.readyState === WebSocket.OPEN) {
            this.sendFrame(frame);
            return;
        }
        if (this.socket.readyState === WebSocket.CONNECTING) {
            this.pendingSends.push(frame);
            return;
        }
        if (this.transportError) throw this.transportError;
        throw new Error('WebSocket channel is not connected');
    }

    protected listen(channel: string, listener: ChannelListener): () => void {
        if (this.transportError) throw this.transportError;
        if (this.socket.readyState !== WebSocket.OPEN && this.socket.readyState !== WebSocket.CONNECTING) {
            throw new Error('WebSocket channel is not connected');
        }

        let listeners = this.eventListeners.get(channel);
        const shouldSubscribe = !listeners;
        if (!listeners) {
            listeners = new Set();
            this.eventListeners.set(channel, listeners);
        }
        listeners.add(listener);

        if (shouldSubscribe && this.socket.readyState === WebSocket.OPEN) {
            try {
                this.sendFrame({ type: 'subscribe', channel } satisfies SubscriptionFrame);
            } catch (error) {
                listeners.delete(listener);
                this.eventListeners.delete(channel);
                throw error;
            }
        }

        return () => {
            const currentListeners = this.eventListeners.get(channel);
            if (!currentListeners?.delete(listener) || currentListeners.size > 0) return;
            this.eventListeners.delete(channel);
            if (this.socket.readyState === WebSocket.OPEN && !this.isDisposed) {
                this.sendFrame({ type: 'unsubscribe', channel } satisfies SubscriptionFrame);
            }
        };
    }

    protected onDispose(): void {
        this.rejectAllPending(new Error('WebSocket channel has been disposed'));
        this.rejectConnection(new Error('WebSocket channel has been disposed'));
        this.socket.removeEventListener('open', this.handleOpen);
        this.socket.removeEventListener('message', this.handleMessage);
        this.socket.removeEventListener('error', this.handleError);
        this.socket.removeEventListener('close', this.handleClose);
        if (this.socket.readyState === WebSocket.CONNECTING || this.socket.readyState === WebSocket.OPEN) {
            this.socket.close(1000, 'Channel disposed');
        }
    }

    private async sendRequest<T>(channel: string, args: unknown[]): Promise<T> {
        await this.ensureConnected();
        const id = `web-${Date.now().toString(36)}-${++this.nextRequestId}`;

        return new Promise<T>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pendingRequests.delete(id);
                reject(new Error(`WebSocket request timed out: ${channel}`));
            }, this.requestTimeoutMs);
            this.pendingRequests.set(id, {
                resolve: (value) => resolve(value as T),
                reject,
                timer
            });

            try {
                this.sendFrame({ type: 'request', id, channel, args } satisfies RequestFrame);
            } catch (error) {
                clearTimeout(timer);
                this.pendingRequests.delete(id);
                reject(toError(error));
            }
        });
    }

    private async ensureConnected(): Promise<void> {
        await this.ready;
        this.assertActive();
        if (this.transportError) throw this.transportError;
        if (this.socket.readyState !== WebSocket.OPEN) {
            throw new Error('WebSocket channel is not connected');
        }
    }

    private sendFrame(frame: object): void {
        this.assertActive();
        if (this.transportError) throw this.transportError;
        if (this.socket.readyState !== WebSocket.OPEN) {
            throw new Error('WebSocket channel is not connected');
        }
        this.socket.send(JSON.stringify(frame));
    }

    private handleOpen = (): void => {
        if (this.isDisposed) return;
        this.resolveConnection();
        for (const frame of this.pendingSends.splice(0)) {
            try {
                this.sendFrame(frame);
            } catch (error) {
                this.fail(toError(error));
                return;
            }
        }
        for (const channel of this.eventListeners.keys()) {
            try {
                this.sendFrame({ type: 'subscribe', channel } satisfies SubscriptionFrame);
            } catch (error) {
                this.fail(toError(error));
                return;
            }
        }
    };

    private handleMessage = (event: MessageEvent): void => {
        if (typeof event.data !== 'string') {
            this.fail(new Error('WebSocket channel received a non-text frame'));
            this.socket.close(1003, 'Expected a JSON text frame');
            return;
        }

        let frame: unknown;
        try {
            frame = JSON.parse(event.data);
        } catch (error) {
            this.fail(new Error(`WebSocket channel received invalid JSON: ${toError(error).message}`));
            this.socket.close(1007, 'Invalid JSON frame');
            return;
        }
        if (!isRecord(frame) || typeof frame.type !== 'string') {
            this.fail(new Error('WebSocket channel received an invalid frame'));
            this.socket.close(1002, 'Invalid channel frame');
            return;
        }

        if (frame.type === 'response') {
            this.handleResponse(frame);
            return;
        }
        if (frame.type === 'event') {
            if (typeof frame.channel !== 'string' || (frame.args !== undefined && !Array.isArray(frame.args))) {
                this.fail(new Error('WebSocket channel received an invalid event frame'));
                this.socket.close(1002, 'Invalid event frame');
                return;
            }
            this.dispatch(frame.channel, ...(Array.isArray(frame.args) ? frame.args : []));
            return;
        }

        this.fail(new Error(`WebSocket channel received an unsupported frame type: ${frame.type}`));
        this.socket.close(1002, 'Unsupported channel frame');
    };

    private handleResponse(frame: Record<string, unknown>): void {
        if (typeof frame.id !== 'string' || typeof frame.ok !== 'boolean') {
            this.fail(new Error('WebSocket channel received an invalid response frame'));
            this.socket.close(1002, 'Invalid response frame');
            return;
        }

        const pending = this.pendingRequests.get(frame.id);
        if (!pending) return;
        this.pendingRequests.delete(frame.id);
        clearTimeout(pending.timer);

        if (frame.ok) {
            pending.resolve(frame.data);
            return;
        }
        const errorMessage =
            typeof frame.error === 'string'
                ? frame.error
                : isRecord(frame.error) && typeof frame.error.message === 'string'
                  ? frame.error.message
                  : 'WebSocket request failed';
        pending.reject(new Error(errorMessage));
    }

    private handleError = (): void => {
        this.fail(new Error('WebSocket channel transport error'));
    };

    private handleClose = (): void => {
        this.fail(new Error('WebSocket channel connection closed'));
    };

    private dispatch(channel: string, ...args: unknown[]): void {
        for (const listener of [...(this.eventListeners.get(channel) ?? [])]) {
            listener({ senderId: 'server' }, ...args);
        }
    }

    private fail(error: Error): void {
        if (this.transportError) return;
        this.transportError ??= error;
        console.error('[WebClientChannel] transport failed', error);
        this.pendingSends.length = 0;
        this.rejectConnection(error);
        this.rejectAllPending(error);
    }

    private resolveConnection(): void {
        if (this.readySettled) return;
        this.readySettled = true;
        this.resolveReady();
    }

    private rejectConnection(error: Error): void {
        if (this.readySettled) return;
        this.readySettled = true;
        this.rejectReady(error);
    }

    private rejectAllPending(error: Error): void {
        for (const [id, pending] of this.pendingRequests) {
            clearTimeout(pending.timer);
            pending.reject(error);
            this.pendingRequests.delete(id);
        }
    }
}

/**
 * Main-side WebSocket adapter. The caller owns the WebSocketServer and is
 * responsible for authenticating connections before they reach this adapter.
 */
export class WebServerChannel extends ServerChannel {
    private readonly clients = new Map<string, WebChannelClient>();
    private readonly disconnectListeners = new Set<(clientId: string) => void>();

    constructor(private readonly server: WebSocketServer) {
        super();
        this.server.on('connection', this.handleConnection);
    }

    onClientDisconnect(listener: (clientId: string) => void): () => void {
        this.disconnectListeners.add(listener);
        return () => {
            this.disconnectListeners.delete(listener);
        };
    }

    subscribeClient(clientId: string, channel: string): void {
        this.clients.get(clientId)?.subscriptions.add(channel);
    }

    unsubscribeClient(clientId: string, channel: string): void {
        this.clients.get(clientId)?.subscriptions.delete(channel);
    }

    hasSubscribers(channel: string): boolean {
        for (const client of this.clients.values()) {
            if (client.subscriptions.has(channel)) {
                return true;
            }
        }
        return false;
    }

    protected attachInvoke(
        _channel: string,
        _handler: (event: ChannelEvent, ...args: unknown[]) => unknown | Promise<unknown>
    ): () => void {
        return () => {};
    }

    protected attachSend(_channel: string, _listener: ChannelListener): () => void {
        return () => {};
    }

    sendTo(senderId: string, channel: string, ...args: unknown[]): void {
        this.assertActive();
        const client = this.clients.get(senderId);
        if (!client || !client.subscriptions.has(channel)) return;
        this.sendFrame(client.socket, { type: 'event', channel, args });
    }

    broadcast(channel: string, ...args: unknown[]): void {
        this.assertActive();
        for (const client of this.clients.values()) {
            if (client.subscriptions.has(channel)) {
                this.sendFrame(client.socket, { type: 'event', channel, args });
            }
        }
    }

    protected onDispose(): void {
        this.server.removeListener('connection', this.handleConnection);
        const clientIds = [...this.clients.keys()];
        for (const client of this.clients.values()) {
            client.socket.removeListener('message', client.onMessage);
            client.socket.removeListener('close', client.onClose);
            client.socket.removeListener('error', client.onError);
            if (client.socket.readyState === 1 || client.socket.readyState === 0) {
                client.socket.close(1001, 'Channel disposed');
            }
        }
        this.clients.clear();
        for (const clientId of clientIds) {
            this.notifyClientDisconnect(clientId);
        }
        this.disconnectListeners.clear();
    }

    private handleConnection = (socket: ServerWebSocket): void => {
        if (this.isDisposed) {
            socket.close(1001, 'Channel disposed');
            return;
        }

        const client: WebChannelClient = {
            id: globalThis.crypto.randomUUID(),
            socket,
            subscriptions: new Set(),
            onMessage: (data, isBinary) => this.handleMessage(client, data, isBinary),
            onClose: () => this.removeClient(client),
            onError: (error) => {
                console.error(`[WebServerChannel] client transport failed (${client.id})`, error);
                this.removeClient(client);
            }
        };
        this.clients.set(client.id, client);
        socket.on('message', client.onMessage);
        socket.once('close', client.onClose);
        socket.once('error', client.onError);
    };

    private handleMessage(client: WebChannelClient, data: RawData, isBinary: boolean): void {
        if (isBinary) {
            this.closeInvalidClient(client, 'Binary frames are not supported');
            return;
        }

        let frame: unknown;
        try {
            frame = JSON.parse(data.toString());
        } catch (error) {
            this.closeInvalidClient(client, `Invalid JSON frame: ${toErrorMessage(error)}`);
            return;
        }

        if (!isRecord(frame) || typeof frame.type !== 'string') {
            this.closeInvalidClient(client, 'Invalid channel frame');
            return;
        }

        if (frame.type === 'request') {
            if (typeof frame.id !== 'string' || typeof frame.channel !== 'string' || !Array.isArray(frame.args)) {
                this.closeInvalidClient(client, 'Invalid request frame');
                return;
            }
            void this.handleRequest(client, {
                type: 'request',
                id: frame.id,
                channel: frame.channel,
                args: frame.args
            });
            return;
        }

        if (frame.type === 'send') {
            if (typeof frame.channel !== 'string' || !Array.isArray(frame.args)) {
                this.closeInvalidClient(client, 'Invalid send frame');
                return;
            }
            this.dispatchSend({ senderId: client.id }, frame.channel, ...frame.args);
            return;
        }

        if (frame.type === 'subscribe' || frame.type === 'unsubscribe') {
            if (typeof frame.channel !== 'string') {
                this.closeInvalidClient(client, 'Invalid subscription frame');
                return;
            }
            this.updateSubscription(client, { type: frame.type, channel: frame.channel });
            return;
        }

        this.closeInvalidClient(client, `Unsupported frame type: ${frame.type}`);
    }

    private async handleRequest(client: WebChannelClient, frame: RequestFrame): Promise<void> {
        const event: ChannelEvent = { senderId: client.id };
        try {
            const data = await this.dispatchInvoke(event, frame.channel, ...frame.args);
            this.sendFrame(client.socket, { type: 'response', id: frame.id, ok: true, data });
        } catch (error) {
            this.sendFrame(client.socket, {
                type: 'response',
                id: frame.id,
                ok: false,
                error: toErrorMessage(error)
            });
        }
    }

    private updateSubscription(client: WebChannelClient, frame: SubscriptionFrame): void {
        if (frame.type === 'subscribe') {
            client.subscriptions.add(frame.channel);
        } else {
            client.subscriptions.delete(frame.channel);
        }
    }

    private sendFrame(socket: ServerWebSocket, frame: object): void {
        if (socket.readyState !== 1) return;
        try {
            socket.send(JSON.stringify(frame));
        } catch (error) {
            console.error('[WebServerChannel] failed to send frame', error);
        }
    }

    private closeInvalidClient(client: WebChannelClient, reason: string): void {
        console.error(`[WebServerChannel] invalid frame from client ${client.id}: ${reason}`);
        client.socket.close(1002, 'Invalid channel frame');
    }

    private removeClient(client: WebChannelClient): void {
        if (this.clients.get(client.id) !== client) return;
        this.clients.delete(client.id);
        client.socket.removeListener('message', client.onMessage);
        client.socket.removeListener('close', client.onClose);
        client.socket.removeListener('error', client.onError);
        this.notifyClientDisconnect(client.id);
    }

    private notifyClientDisconnect(clientId: string): void {
        for (const listener of [...this.disconnectListeners]) {
            try {
                listener(clientId);
            } catch (error) {
                console.error(`[WebServerChannel] disconnect listener failed (${clientId})`, error);
            }
        }
    }
}
