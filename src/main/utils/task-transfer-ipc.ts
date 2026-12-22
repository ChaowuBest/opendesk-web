/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of the Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import { app, dialog, ipcMain, type BrowserWindow } from 'electron';
import type { TaskManagerState } from '../aikernel/task/manager.js';
import type * as TaskTransfer from '../aikernel/task/transfer.js';
import { createTaskTransferService, type TaskTransferService } from './task-transfer-service.js';
import { Setting } from './setting.js';
import { t } from '../../locale/index.js';

export function registerTaskTransferHandlers(
    manager: TaskManagerState,
    getWindow: () => BrowserWindow | null,
    transfer: typeof TaskTransfer
): void {
    const service = createTaskTransferService({
        getManager: () => manager,
        getWorkspace: () => Setting.getInstance().getEffectiveWorkspace(),
        transfer,
        host: {
            async pickImportFile(mode = 'import') {
                if (mode !== 'codex') {
                    const selected = await dialog.showOpenDialog(getWindow()!, {
                        title: t('taskTransfer.import'),
                        properties: ['openFile'],
                        filters: [{ name: t('taskTransfer.files'), extensions: ['zip', 'json'] }]
                    });
                    return selected.canceled || !selected.filePaths.length
                        ? null
                        : { filePaths: [selected.filePaths[0]], auto: false };
                }
                const choice = (
                    await dialog.showMessageBox(getWindow()!, {
                        message: t('taskTransfer.codex'),
                        buttons: [
                            t('taskTransfer.scanCodex'),
                            t('taskTransfer.pickCodex'),
                            t('taskTransfer.pickMemory'),
                            t('common.cancel')
                        ],
                        cancelId: 3
                    })
                ).response;
                if (choice === 3) return null;
                if (choice === 0) return { filePaths: [], auto: true };
                const selected = await dialog.showOpenDialog(getWindow()!, {
                    title: t('taskTransfer.codex'),
                    properties: choice === 2 ? ['openDirectory'] : ['openFile', 'multiSelections'],
                    filters: [{ name: t('taskTransfer.codexFiles'), extensions: ['jsonl', 'zst', 'md', 'zip', 'json'] }]
                });
                return selected.canceled || !selected.filePaths.length
                    ? null
                    : { filePaths: selected.filePaths, auto: false };
            },
            async saveExportFile(defaultName, write) {
                const selected = await dialog.showSaveDialog(getWindow()!, {
                    title: t('taskTransfer.export'),
                    defaultPath: defaultName,
                    filters: [{ name: t('taskTransfer.bundle'), extensions: ['zip'] }]
                });
                if (selected.canceled || !selected.filePath) return null;
                const count = await write(selected.filePath);
                return { count, filePath: selected.filePath };
            }
        }
    });
    const handle = <Name extends keyof TaskTransferService>(name: Name) => {
        ipcMain.handle(`taskManager:${name}`, async (event, ...args: unknown[]) => {
            if (event.sender !== getWindow()?.webContents) {
                return { status: 'error', message: t('taskTransfer.error.expired') };
            }
            return Reflect.apply(service[name], service, args);
        });
    };
    handle('previewTaskImport');
    handle('discardTaskImport');
    handle('importTaskBundle');
    handle('exportTaskBundle');
    app.once('will-quit', () => void service.dispose());
}
