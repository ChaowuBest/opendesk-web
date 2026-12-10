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

import path from 'node:path';
import { app, dialog, type BrowserWindow, type IpcMain } from 'electron';
import { t } from '../../../locale/index.js';
import { getPlatform } from '../../../platforms/base.js';
import { createLocalExportDestinationHost } from '../../utils/export-local-destination.js';
import { exportLogEntries } from '../../utils/export-log.js';
import { logger } from '../../utils/logger.js';
import { getOpendeskDirectory } from '../../utils/setting.js';

export interface ElectronSettingHandlerOptions {
    getMainWindow: () => BrowserWindow | null;
    openLogViewFromTray: () => void;
}

export function registerElectronSettingHandlers(ipcMain: IpcMain, handlerOptions: ElectronSettingHandlerOptions): void {
    ipcMain.handle('setting:openDevTools', () => {
        const mainWindow = handlerOptions.getMainWindow();
        if (mainWindow === null) {
            return { status: 'error', message: 'main window not found' };
        }
        mainWindow.webContents.openDevTools();
        return { status: 'ok' };
    });

    ipcMain.handle('setting:isFullscreen', () => {
        const mainWindow = handlerOptions.getMainWindow();
        if (mainWindow === null) {
            return { status: 'error', message: 'main window not found' };
        }
        return { status: 'ok', data: mainWindow.isFullScreen() };
    });

    ipcMain.handle('setting:setFullscreen', (_event, fullscreen: boolean) => {
        const mainWindow = handlerOptions.getMainWindow();
        if (mainWindow === null) {
            return { status: 'error', message: 'main window not found' };
        }
        mainWindow.setFullScreen(!!fullscreen);
        return { status: 'ok', data: mainWindow.isFullScreen() };
    });

    ipcMain.handle('setting:openConfigDirectory', async () => {
        try {
            const configDir = getOpendeskDirectory();
            await getPlatform().openPath(configDir);
            return { status: 'ok' };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });

    ipcMain.handle('setting:openLogWindow', () => {
        handlerOptions.openLogViewFromTray();
        return { status: 'ok' };
    });

    ipcMain.handle('setting:exportLogEntries', async (_event: any, options: any) => {
        try {
            const host = createLocalExportDestinationHost(async (request) => {
                const dialogOptions: Electron.SaveDialogOptions = {
                    title: request.title,
                    defaultPath: path.join(app.getPath('desktop'), request.suggestedName),
                    filters: [{ name: t('main.log.export.textFiles'), extensions: [...request.extensions] }]
                };
                const mainWindow = handlerOptions.getMainWindow();
                const selected =
                    mainWindow === null
                        ? await dialog.showSaveDialog(dialogOptions)
                        : await dialog.showSaveDialog(mainWindow, dialogOptions);
                return selected.canceled || !selected.filePath ? null : selected.filePath;
            });
            const result = await exportLogEntries(options, host);
            return {
                status: 'ok',
                data: result.canceled ? { canceled: true } : { canceled: false, filePath: result.receipt.localPath }
            };
        } catch (error: any) {
            logger.error('exporting log entries failed', error);
            return { status: 'error', message: error.message };
        }
    });

    ipcMain.handle('setting:closeMainWindow', () => {
        const mainWindow = handlerOptions.getMainWindow();
        if (mainWindow === null) {
            return { status: 'error', message: 'main window not found' };
        }
        mainWindow.close();
        return { status: 'ok' };
    });

    ipcMain.handle('setting:minimizeMainWindow', () => {
        const mainWindow = handlerOptions.getMainWindow();
        if (mainWindow === null) {
            return { status: 'error', message: 'main window not found' };
        }
        mainWindow.minimize();
        return { status: 'ok' };
    });

    ipcMain.handle('setting:maximizeMainWindow', () => {
        const mainWindow = handlerOptions.getMainWindow();
        if (mainWindow === null) {
            return { status: 'error', message: 'main window not found' };
        }
        if (mainWindow.isMaximized()) {
            mainWindow.unmaximize();
        } else {
            mainWindow.maximize();
        }
        return { status: 'ok' };
    });

    ipcMain.handle('setting:isMaximized', () => {
        const mainWindow = handlerOptions.getMainWindow();
        if (mainWindow === null) {
            return { status: 'error', message: 'main window not found' };
        }
        return { status: 'ok', data: mainWindow.isMaximized() };
    });

    ipcMain.handle('setting:isFullScreen', () => {
        const mainWindow = handlerOptions.getMainWindow();
        if (mainWindow === null) {
            return { status: 'error', message: 'main window not found' };
        }
        return { status: 'ok', data: mainWindow.isFullScreen() };
    });

    ipcMain.handle('setting:getAppVersion', () => {
        return { status: 'ok', data: app.getVersion() };
    });
}
