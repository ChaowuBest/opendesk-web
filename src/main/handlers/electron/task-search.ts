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
import { app, type IpcMain } from 'electron';
import { GlobalState } from '../../aikernel/states/global.js';
import { TaskSearchService, searchVisibleTasks } from '../../services/task-search/service.js';
import { broadcastToAllWindows } from '../../utils/electron-ipc.js';
import { logger } from '../../utils/logger.js';
import { getOpendeskDirectory, getTaskDirectory } from '../../utils/setting.js';

export function registerElectronTaskSearchHandlers(ipcMain: IpcMain): void {
    const globalState = GlobalState.getInstance();
    const taskSearch = new TaskSearchService(
        getTaskDirectory(),
        path.join(getOpendeskDirectory(), 'task-search-v3.sqlite'),
        {
            onChange: (unavailable) => broadcastToAllWindows('taskManager:searchChanged', unavailable === true),
            onError: (error) => logger.warn(`Task search worker failed: ${error.stack || error.message}`)
        }
    );
    try {
        taskSearch.start();
    } catch (error) {
        logger.warn(`Task search initialization failed: ${error}`);
    }
    app.once('will-quit', () => void taskSearch.dispose());

    ipcMain.on('taskManager:refreshSearchIndex', () => {
        try {
            taskSearch.refresh();
        } catch (error) {
            logger.warn(`Task search refresh failed: ${error}`);
        }
    });

    ipcMain.handle('taskManager:searchTasks', async (_event, query: unknown, limit: unknown) => {
        try {
            const data = await searchVisibleTasks(
                taskSearch,
                () => globalState.taskManagerState.tasks,
                query,
                limit,
                _event.sender.id
            );
            return { status: 'ok', data };
        } catch (error) {
            logger.warn(`Task search failed: ${error}`);
            return { status: 'error' };
        }
    });
}
