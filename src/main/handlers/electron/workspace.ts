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

import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { dialog, type BrowserWindow, type IpcMain } from 'electron';
import { t } from '../../../locale/index.js';
import { getPlatform } from '../../../platforms/base.js';
import { applyWorkspaceSelection } from '../../applications/settings/workspace.js';
import { Setting } from '../../utils/setting.js';

export interface ElectronWorkspaceHandlerOptions {
    getMainWindow: () => BrowserWindow | null;
    getPreferredSystemLanguages: () => string[];
}

export function registerElectronWorkspaceHandlers(ipcMain: IpcMain, options: ElectronWorkspaceHandlerOptions): void {
    ipcMain.handle('workspace:openWorkspaceDirectory', async () => {
        try {
            const workspace = Setting.getInstance().getEffectiveWorkspace();
            await getPlatform().openPath(workspace);
            return { status: 'ok' };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });

    ipcMain.handle('workspace:selectWorkspaceDirectory', async () => {
        try {
            const result = await dialog.showOpenDialog(options.getMainWindow()!, {
                title: t('main.dialog.selectWorkspaceDirectory'),
                properties: ['openDirectory']
            });
            if (result.canceled || result.filePaths.length === 0) {
                return { status: 'ok', data: null };
            }
            const selectedPath = result.filePaths[0].replace(/\\/g, '/');
            await applyWorkspaceSelection(selectedPath, {
                getPreferredSystemLanguages: options.getPreferredSystemLanguages
            });
            return { status: 'ok', data: selectedPath };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });

    ipcMain.handle('workspace:pickDirectoryDialog', async (_event, currentPath?: string) => {
        try {
            const initialPath =
                typeof currentPath === 'string' && path.isAbsolute(currentPath)
                    ? path.normalize(currentPath)
                    : undefined;
            const stat = initialPath ? await fsPromises.stat(initialPath).catch(() => undefined) : undefined;
            const result = await dialog.showOpenDialog(options.getMainWindow()!, {
                title: t('main.dialog.selectWorkspaceDirectory'),
                defaultPath: stat?.isDirectory() ? initialPath : undefined,
                properties: ['openDirectory', 'createDirectory']
            });
            if (result.canceled || result.filePaths.length === 0) {
                return { status: 'ok', data: null };
            }
            const selectedPath = result.filePaths[0].replace(/\\/g, '/');
            return { status: 'ok', data: selectedPath };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });
}
