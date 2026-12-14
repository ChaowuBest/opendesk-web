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

import type { IpcMain, IpcRenderer } from 'electron';
import type { WebSocketServer } from 'ws';
import type { ClientChannel, ServerChannel } from '../utils/channel.js';
import { electron } from '../utils/electron.js';
import { ElectronChannel, ElectronMainChannel, type ElectronMainChannelOptions } from '../utils/electron-channel.js';
import { WebClientChannel, WebServerChannel, type WebChannelOptions } from '../utils/web-channel.js';

export class PlatformOptions {
    static electronIpcRenderer: IpcRenderer | undefined;
    static electronIpcMain: IpcMain | undefined;
    static electronMainChannelOptions: ElectronMainChannelOptions | undefined;
    static webSocketUrl: string | URL | undefined;
    static webSocketServer: WebSocketServer | undefined;
    static webChannelOptions: WebChannelOptions | undefined;

    private static clientChannel: ClientChannel | undefined;
    private static serverChannel: ServerChannel | undefined;

    static getClientChannel(platform: string): ClientChannel {
        if (this.clientChannel) return this.clientChannel;

        let channel: ClientChannel;
        switch (platform) {
            case 'electron':
                this.electronIpcRenderer = this.electronIpcRenderer || (electron().ipcRenderer as IpcRenderer);
                if (!this.electronIpcRenderer) {
                    throw new Error('Electron ipcRenderer must be configured before creating the client channel');
                }
                channel = new ElectronChannel(this.electronIpcRenderer);
                break;
            case 'web':
                if (!this.webSocketUrl) {
                    throw new Error('WebSocket URL must be configured before creating the client channel');
                }
                channel = new WebClientChannel(this.webSocketUrl, this.webChannelOptions);
                break;
            default:
                throw new Error(`Unsupported client channel platform: "${platform}"`);
        }

        this.clientChannel = channel;
        return channel;
    }

    static getServerChannel(platform: string): ServerChannel {
        if (this.serverChannel) return this.serverChannel;

        let channel: ServerChannel;
        switch (platform) {
            case 'electron':
                this.electronIpcMain = this.electronIpcMain || (electron().ipcMain as IpcMain);
                if (!this.electronIpcMain || !this.electronMainChannelOptions) {
                    throw new Error(
                        'Electron main channel dependencies must be configured before creating the server channel'
                    );
                }
                channel = new ElectronMainChannel(this.electronIpcMain, this.electronMainChannelOptions);
                break;
            case 'web':
                if (!this.webSocketServer) {
                    throw new Error('WebSocketServer must be configured before creating the server channel');
                }
                channel = new WebServerChannel(this.webSocketServer);
                break;
            default:
                throw new Error(`Unsupported server channel platform: "${platform}"`);
        }

        this.serverChannel = channel;
        return channel;
    }

    static setServerChannel(channel: ServerChannel | undefined): void {
        this.serverChannel = channel;
    }

    static resetServerChannel(): void {
        this.serverChannel = undefined;
        this.webSocketServer = undefined;
    }
}
