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

import { webContents, type IpcMain } from 'electron';
import { ElectronMainChannel } from '../../../utils/electron-channel.js';
import { broadcastToAllWindows, safeSendToWebContents } from '../../utils/electron-ipc.js';

export function createElectronMainChannel(ipcMain: IpcMain): ElectronMainChannel {
    return new ElectronMainChannel(ipcMain, {
        sendTo: (senderId, channel, ...args) => {
            const targetId = Number(senderId);
            if (!Number.isInteger(targetId)) return;
            const target = webContents.fromId(targetId);
            if (target && !target.isDestroyed()) {
                safeSendToWebContents(target, channel, ...args);
            }
        },
        broadcast: (channel, ...args) => {
            broadcastToAllWindows(channel, ...args);
        }
    });
}
