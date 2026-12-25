/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import { app, dialog, ipcMain, type BrowserWindow } from 'electron';
import { Setting } from '../../setting.js';
import { t } from '../../../../locale/index.js';
import { createCodexMigrationService, type CodexMigrationRunnerLike, type CodexMigrationService } from './service.js';

export function registerCodexMigrationHandlers(
    getWindow: () => BrowserWindow | null,
    runner: CodexMigrationRunnerLike
): void {
    const service = createCodexMigrationService({
        getWorkspace: () => Setting.getInstance().getEffectiveWorkspace(),
        runner,
        host: {
            async pickCodexPaths(kind) {
                const selected = await dialog.showOpenDialog(getWindow()!, {
                    title: t(kind === 'memory' ? 'taskTransfer.pickMemory' : 'taskTransfer.codex'),
                    properties: kind === 'memory' ? ['openDirectory'] : ['openFile', 'multiSelections'],
                    filters:
                        kind === 'memory'
                            ? undefined
                            : [
                                  {
                                      name: t('taskTransfer.codexFiles'),
                                      extensions: ['jsonl', 'zst', 'md', 'zip', 'json']
                                  }
                              ]
                });
                return selected.canceled || !selected.filePaths.length ? null : selected.filePaths;
            }
        }
    });
    const handle = <Name extends keyof CodexMigrationService>(name: Name) => {
        ipcMain.handle(`codexMigration:${name}`, async (event, ...args: unknown[]) => {
            if (event.sender !== getWindow()?.webContents) {
                return { status: 'error', message: t('taskTransfer.error.expired') };
            }
            return Reflect.apply(service[name], service, args);
        });
    };
    handle('previewCodexImport');
    handle('discardCodexImport');
    handle('migrateCodexImport');
    app.once('will-quit', () => void service.dispose());
}
