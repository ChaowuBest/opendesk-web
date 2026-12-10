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

export interface ChannelEvent {
    senderId: string;
    senderFrameId?: string;
    senderFrameUrl?: string;
}

export type ChannelListener = (event: ChannelEvent, ...args: unknown[]) => void;
export type ChannelHandler = (event: ChannelEvent, ...args: unknown[]) => unknown | Promise<unknown>;

interface ListenerEntry<TListener> {
    id: symbol;
    listener: TListener;
    once: boolean;
}

interface ClientSubscription {
    listeners: Map<symbol, ListenerEntry<ChannelListener>>;
    detach: () => void;
}

interface ServerHandler {
    handler: ChannelHandler;
    detach: () => void;
}

interface ServerSubscription {
    listeners: Map<symbol, ListenerEntry<ChannelListener>>;
    detach: () => void;
}

/**
 * Renderer-side counterpart of ipcRenderer.
 * Transport-specific classes implement invoke/send/listen while this class owns listener lifecycle.
 * Synchronous IPC is intentionally omitted because WebSocket transports cannot implement it.
 */
export abstract class ClientChannel {
    private readonly subscriptions = new Map<string, ClientSubscription>();
    private disposed = false;

    abstract invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T>;

    abstract send(channel: string, ...args: unknown[]): void;

    protected abstract listen(channel: string, listener: ChannelListener): () => void;

    protected onDispose(): void {}

    protected assertActive(): void {
        if (this.disposed) throw new Error('Client channel has been disposed');
    }

    protected get isDisposed(): boolean {
        return this.disposed;
    }

    on(channel: string, listener: ChannelListener): this {
        return this.addListener(channel, listener, false);
    }

    once(channel: string, listener: ChannelListener): this {
        return this.addListener(channel, listener, true);
    }

    removeListener(channel: string, listener: ChannelListener): this {
        const subscription = this.subscriptions.get(channel);
        if (!subscription) return this;

        const entry = [...subscription.listeners.values()].findLast((current) => current.listener === listener);
        if (entry) this.detachListener(channel, subscription, entry.id);
        return this;
    }

    removeAllListeners(channel?: string): this {
        const subscriptions =
            channel !== undefined
                ? [[channel, this.subscriptions.get(channel)] as const]
                : [...this.subscriptions.entries()];

        const errors: unknown[] = [];
        for (const [currentChannel, subscription] of subscriptions) {
            if (!subscription) continue;
            this.subscriptions.delete(currentChannel);
            subscription.listeners.clear();
            try {
                subscription.detach();
            } catch (error) {
                errors.push(error);
            }
        }
        if (errors.length > 0) throw new AggregateError(errors, 'Failed to remove client channel listeners');
        return this;
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;

        const errors: unknown[] = [];
        for (const subscription of this.subscriptions.values()) {
            try {
                subscription.detach();
            } catch (error) {
                errors.push(error);
            }
        }
        this.subscriptions.clear();
        try {
            this.onDispose();
        } catch (error) {
            errors.push(error);
        }
        if (errors.length > 0) throw new AggregateError(errors, 'Failed to dispose client channel');
    }

    private addListener(channel: string, listener: ChannelListener, once: boolean): this {
        this.assertActive();

        let subscription = this.subscriptions.get(channel);
        if (!subscription) {
            subscription = { listeners: new Map(), detach: () => {} };
            this.subscriptions.set(channel, subscription);
            try {
                subscription.detach = this.listen(channel, (event, ...args) =>
                    this.dispatchListeners(channel, subscription!, event, ...args)
                );
            } catch (error) {
                this.subscriptions.delete(channel);
                throw error;
            }
        }

        const id = Symbol(channel);
        subscription.listeners.set(id, { id, listener, once });
        return this;
    }

    private dispatchListeners(
        channel: string,
        subscription: ClientSubscription,
        event: ChannelEvent,
        ...args: unknown[]
    ): void {
        for (const entry of [...subscription.listeners.values()]) {
            if (entry.once) {
                try {
                    this.detachListener(channel, subscription, entry.id);
                } catch (error) {
                    console.error(`[ClientChannel] failed to detach one-time listener on "${channel}"`, error);
                }
            }
            try {
                entry.listener(event, ...args);
            } catch (error) {
                console.error(`[ClientChannel] listener failed on "${channel}"`, error);
            }
        }
    }

    private detachListener(channel: string, subscription: ClientSubscription, id: symbol): void {
        subscription.listeners.delete(id);
        if (subscription.listeners.size > 0) return;
        if (this.subscriptions.get(channel) === subscription) this.subscriptions.delete(channel);
        subscription.detach();
    }
}

/**
 * Main-side counterpart of ipcMain.
 * Transport adapters dispatch incoming invoke/send messages to this class.
 */
export abstract class ServerChannel {
    private readonly handlers = new Map<string, ServerHandler>();
    private readonly subscriptions = new Map<string, ServerSubscription>();
    private disposed = false;

    protected abstract attachInvoke(
        channel: string,
        handler: (event: ChannelEvent, ...args: unknown[]) => unknown | Promise<unknown>
    ): () => void;

    protected abstract attachSend(channel: string, listener: ChannelListener): () => void;

    protected onDispose(): void {}

    protected assertActive(): void {
        if (this.disposed) throw new Error('Server channel has been disposed');
    }

    protected get isDisposed(): boolean {
        return this.disposed;
    }

    handle(channel: string, handler: ChannelHandler): void {
        this.assertActive();
        if (this.handlers.has(channel)) {
            throw new Error(`A handler is already registered for "${channel}"`);
        }

        const entry: ServerHandler = { handler, detach: () => {} };
        this.handlers.set(channel, entry);
        try {
            entry.detach = this.attachInvoke(channel, (event, ...args) => handler(event, ...args));
        } catch (error) {
            this.handlers.delete(channel);
            throw error;
        }
    }

    removeHandler(channel: string): void {
        const entry = this.handlers.get(channel);
        if (!entry) return;
        this.handlers.delete(channel);
        entry.detach();
    }

    on(channel: string, listener: ChannelListener): this {
        return this.addListener(channel, listener, false);
    }

    once(channel: string, listener: ChannelListener): this {
        return this.addListener(channel, listener, true);
    }

    removeListener(channel: string, listener: ChannelListener): this {
        const subscription = this.subscriptions.get(channel);
        if (!subscription) return this;
        const entry = [...subscription.listeners.values()].findLast((current) => current.listener === listener);
        if (entry) this.detachListener(channel, subscription, entry.id);
        return this;
    }

    removeAllListeners(channel?: string): this {
        const subscriptions =
            channel !== undefined
                ? [[channel, this.subscriptions.get(channel)] as const]
                : [...this.subscriptions.entries()];

        const errors: unknown[] = [];
        for (const [currentChannel, subscription] of subscriptions) {
            if (!subscription) continue;
            this.subscriptions.delete(currentChannel);
            subscription.listeners.clear();
            try {
                subscription.detach();
            } catch (error) {
                errors.push(error);
            }
        }
        if (errors.length > 0) throw new AggregateError(errors, 'Failed to remove server channel listeners');
        return this;
    }

    abstract sendTo(senderId: string, channel: string, ...args: unknown[]): void;

    abstract broadcast(channel: string, ...args: unknown[]): void;

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;

        const errors: unknown[] = [];
        for (const entry of this.handlers.values()) {
            try {
                entry.detach();
            } catch (error) {
                errors.push(error);
            }
        }
        for (const subscription of this.subscriptions.values()) {
            try {
                subscription.detach();
            } catch (error) {
                errors.push(error);
            }
        }
        this.handlers.clear();
        this.subscriptions.clear();
        try {
            this.onDispose();
        } catch (error) {
            errors.push(error);
        }
        if (errors.length > 0) throw new AggregateError(errors, 'Failed to dispose server channel');
    }

    protected dispatchInvoke(event: ChannelEvent, channel: string, ...args: unknown[]): Promise<unknown> {
        this.assertActive();
        const handler = this.handlers.get(channel)?.handler;
        if (!handler) return Promise.reject(new Error(`No handler registered for "${channel}"`));
        return Promise.resolve(handler(event, ...args));
    }

    protected dispatchSend(event: ChannelEvent, channel: string, ...args: unknown[]): void {
        this.assertActive();
        const subscription = this.subscriptions.get(channel);
        if (subscription) this.dispatchListeners(channel, subscription, event, ...args);
    }

    private addListener(channel: string, listener: ChannelListener, once: boolean): this {
        this.assertActive();

        let subscription = this.subscriptions.get(channel);
        if (!subscription) {
            subscription = { listeners: new Map(), detach: () => {} };
            this.subscriptions.set(channel, subscription);
            try {
                subscription.detach = this.attachSend(channel, (event, ...args) =>
                    this.dispatchListeners(channel, subscription!, event, ...args)
                );
            } catch (error) {
                this.subscriptions.delete(channel);
                throw error;
            }
        }

        const id = Symbol(channel);
        subscription.listeners.set(id, { id, listener, once });
        return this;
    }

    private dispatchListeners(
        channel: string,
        subscription: ServerSubscription,
        event: ChannelEvent,
        ...args: unknown[]
    ): void {
        for (const entry of [...subscription.listeners.values()]) {
            if (entry.once) {
                try {
                    this.detachListener(channel, subscription, entry.id);
                } catch (error) {
                    console.error(`[ServerChannel] failed to detach one-time listener on "${channel}"`, error);
                }
            }
            try {
                entry.listener(event, ...args);
            } catch (error) {
                console.error(`[ServerChannel] listener failed on "${channel}"`, error);
            }
        }
    }

    private detachListener(channel: string, subscription: ServerSubscription, id: symbol): void {
        subscription.listeners.delete(id);
        if (subscription.listeners.size > 0) return;
        if (this.subscriptions.get(channel) === subscription) this.subscriptions.delete(channel);
        subscription.detach();
    }
}
