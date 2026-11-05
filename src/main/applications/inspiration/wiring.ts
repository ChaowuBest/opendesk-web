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

import { app } from 'electron';
import type { IpcMain } from 'electron';
import path from 'node:path';
import { GlobalState } from '../../aikernel/states/global.js';
import { Setting, getOpendeskDirectory } from '../../utils/setting.js';
import { logger } from '../../utils/logger.js';
import { broadcastToAllWindows } from '../../utils/electron-ipc.js';
import { NotificationManager } from '../../utils/notificationmgr.js';
import { getLocale } from '../../../locale/index.js';
import { getPlatform } from '../../../platforms/base.js';
import { registerInspirationHandlers } from './electron.js';
import { CommunityInspirationStore } from './community.js';
import { translateInspiration } from './locale/index.js';

/**
 * inspiration 应用的组合根装配：main.ts 只注入 ipcMain 与 createTask
 * （复用 taskManager:createTask 的任务创建流程），目录布局、通知、广播等
 * 依赖都在本模块收拢，保持 main.ts 对 inspiration 零业务细节。
 */
export function registerInspirationIntegration(options: {
    ipcMain: Pick<IpcMain, 'handle'>;
    createTask: (workspace: string, taskName: string) => Promise<string | undefined>;
}): void {
    // 社区灵感案例的本地存储与清单缓存都放在应用数据目录下
    const inspirationCommunityRoot = path.join(getOpendeskDirectory(), 'inspiration', 'community');
    const inspirationCommunityStore = new CommunityInspirationStore(inspirationCommunityRoot);
    inspirationCommunityStore.init();

    registerInspirationHandlers({
        ipcMain: options.ipcMain,
        // electron-vite leaves main public assets at the application root, including inside app.asar.
        catalogDirectory: path.join(app.getAppPath(), 'resources', 'main', 'applications', 'inspiration'),
        runsDirectory: path.join(getOpendeskDirectory(), 'inspiration', 'runs'),
        getTaskWorkspace: () => Setting.getInstance().getEffectiveWorkspace(),
        locale: () => getLocale(),
        taskManager: GlobalState.getInstance().taskManagerState,
        createTask: options.createTask,
        warn: (message, error) => logger.warn(message, error),
        communityStore: inspirationCommunityStore,
        communityCatalogCacheFile: path.join(inspirationCommunityRoot, 'catalog-cache.json'),
        communityFetch: (input, init) => getPlatform().fetch(input as string | URL, init),
        openPath: (filePath) => getPlatform().openPath(filePath),
        onCommunityDownloadsChanged: (states) => broadcastToAllWindows('inspiration:downloadsChanged', states),
        onCommunityDownloadFinished: (result) => {
            const locale = getLocale();
            const title = translateInspiration(locale, 'inspiration.download.notifyTitle');
            const message = translateInspiration(
                locale,
                result.success ? 'inspiration.download.notifySuccess' : 'inspiration.download.notifyFailed',
                { name: result.title, error: result.error }
            );
            const notifications = NotificationManager.getInstance();
            if (result.success) notifications.info('inspiration', title, message);
            else notifications.error('inspiration', title, message);
        }
    });
}
