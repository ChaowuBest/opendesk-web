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

import type { IpcMain } from 'electron';
import { getHuaweiAuthService } from '../../../platforms/bridges/harmonyos/auth/huawei-auth.js';

export function registerElectronAuthHandlers(ipcMain: IpcMain): void {
    ipcMain.handle('auth:isAvailable', async () => {
        try {
            const available = await getHuaweiAuthService().isAvailable();
            return { status: 'ok', data: { available } };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });

    ipcMain.handle('auth:login', async () => {
        try {
            const session = await getHuaweiAuthService().login();
            return { status: 'ok', data: session };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });

    ipcMain.handle('auth:getSession', () => {
        try {
            const session = getHuaweiAuthService().getSession();
            return { status: 'ok', data: session };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });

    ipcMain.handle('auth:refreshToken', async () => {
        try {
            const session = await getHuaweiAuthService().refreshToken();
            return { status: 'ok', data: session };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });

    ipcMain.handle('auth:logout', async () => {
        try {
            await getHuaweiAuthService().logout();
            return { status: 'ok' };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });
}
