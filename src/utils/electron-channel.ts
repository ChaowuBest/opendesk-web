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

import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent, IpcRenderer, IpcRendererEvent } from 'electron';
import { ClientChannel, ServerChannel, type ChannelEvent, type ChannelListener } from './channel.js';

/**
 * Renderer-side IPC adapter. Pass ipcRenderer from the preload boundary rather than
 * exposing it directly to application code.
 */
export class ElectronChannel extends ClientChannel {
    constructor(private readonly ipcRenderer: IpcRenderer) {
        super();
    }

    invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
        this.assertActive();
        return this.ipcRenderer.invoke(channel, ...args) as Promise<T>;
    }

    send(channel: string, ...args: unknown[]): void {
        this.assertActive();
        this.ipcRenderer.send(channel, ...args);
    }

    protected listen(channel: string, listener: ChannelListener): () => void {
        const ipcListener = (event: IpcRendererEvent, ...args: unknown[]) => listener({ senderId: 'main' }, ...args);
        this.ipcRenderer.on(channel, ipcListener);
        return () => this.ipcRenderer.removeListener(channel, ipcListener);
    }
}

export interface ElectronMainChannelOptions {
    sendTo: (senderId: string, channel: string, ...args: unknown[]) => void;
    broadcast: (channel: string, ...args: unknown[]) => void;
}

/**
 * Main-side adapter. Sending to or broadcasting across BrowserWindows is injected
 * so this transport does not depend on a particular window manager.
 */
export class ElectronMainChannel extends ServerChannel {
    constructor(
        private readonly ipcMain: IpcMain,
        private readonly options: ElectronMainChannelOptions
    ) {
        super();
    }

    protected attachInvoke(
        channel: string,
        handler: (event: ChannelEvent, ...args: unknown[]) => unknown | Promise<unknown>
    ): () => void {
        const ipcHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => {
            const senderFrameId =
                typeof event.senderFrame?.processId === 'number' && typeof event.senderFrame?.routingId === 'number'
                    ? `${event.senderFrame.processId}:${event.senderFrame.routingId}`
                    : undefined;
            const senderFrameUrl = event.senderFrame?.url;
            const channelEvent: ChannelEvent = {
                senderId: String(event.sender.id),
                ...(senderFrameId !== undefined ? { senderFrameId } : {}),
                ...(senderFrameUrl !== undefined ? { senderFrameUrl } : {})
            };
            return handler(channelEvent, ...args);
        };
        this.ipcMain.handle(channel, ipcHandler);
        return () => this.ipcMain.removeHandler(channel);
    }

    protected attachSend(channel: string, listener: (event: ChannelEvent, ...args: unknown[]) => void): () => void {
        const ipcListener = (event: IpcMainEvent, ...args: unknown[]) => {
            const senderFrameId =
                typeof event.senderFrame?.processId === 'number' && typeof event.senderFrame?.routingId === 'number'
                    ? `${event.senderFrame.processId}:${event.senderFrame.routingId}`
                    : undefined;
            const senderFrameUrl = event.senderFrame?.url;
            const channelEvent: ChannelEvent = {
                senderId: String(event.sender.id),
                ...(senderFrameId !== undefined ? { senderFrameId } : {}),
                ...(senderFrameUrl !== undefined ? { senderFrameUrl } : {})
            };
            listener(channelEvent, ...args);
        };
        this.ipcMain.on(channel, ipcListener);
        return () => this.ipcMain.removeListener(channel, ipcListener);
    }

    sendTo(senderId: string, channel: string, ...args: unknown[]): void {
        this.assertActive();
        this.options.sendTo(senderId, channel, ...args);
    }

    broadcast(channel: string, ...args: unknown[]): void {
        this.assertActive();
        this.options.broadcast(channel, ...args);
    }
}
