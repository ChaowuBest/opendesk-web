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

import { dialog, type BrowserWindow, type IpcMain } from 'electron';
import { GlobalState } from '../../aikernel/states/global.js';
import { exportTaskJsonToFile, exportTaskToHtml } from '../../utils/export.js';
import { saveTaskExportHtml } from '../../utils/export-html-writer.js';
import { logger } from '../../utils/logger.js';

export interface ElectronExportHandlerOptions {
    getMainWindow: () => BrowserWindow | null;
}

export function registerElectronExportHandlers(ipcMain: IpcMain, handlerOptions: ElectronExportHandlerOptions): void {
    const globalState = GlobalState.getInstance();

    // 显示保存文件对话框
    ipcMain.handle('dialog:saveFile', async (_event, options) => {
        try {
            const result = await dialog.showSaveDialog(handlerOptions.getMainWindow()!, options);
            return { status: 'ok', data: result };
        } catch (error: any) {
            logger.error('showing save dialog failed', error);
            return { status: 'error', message: error.message };
        }
    });

    ipcMain.handle('taskManager:exportTask', async (_event, taskId, filePath) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        try {
            await task.withTaskMemoryRetained(() => exportTaskToHtml(task, filePath));
            return { status: 'ok', data: filePath };
        } catch (error: any) {
            logger.error('exporting task failed', error);
            return { status: 'error', message: error.message };
        }
    });

    // 保存 renderer 侧生成的任务导出 HTML（内联字体后写盘）
    ipcMain.handle('taskManager:saveExportHtml', async (_event, filePath, html, fontUrls) => {
        try {
            await saveTaskExportHtml(filePath, html, fontUrls);
            return { status: 'ok', data: filePath };
        } catch (error: any) {
            logger.error('saving export html failed', error);
            return { status: 'error', message: error.message };
        }
    });

    // 将任务的 .task.json 导出到用户选择的路径
    ipcMain.handle('taskManager:exportTaskJson', async (_event, taskId, filePath) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        try {
            await task.withTaskMemoryRetained(() => exportTaskJsonToFile(task, filePath));
            return { status: 'ok', data: filePath };
        } catch (error: any) {
            logger.error('exporting task json failed', error);
            return { status: 'error', message: error.message };
        }
    });
}
