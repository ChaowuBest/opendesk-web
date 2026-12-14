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

import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { app, dialog, type IpcMain, type WebContents } from 'electron';
import { getChatImageMimeType } from '../../../common/chat-image-attachment.js';
import { t } from '../../../locale/index.js';
import { getPlatform } from '../../../platforms/base.js';
import { FileWatchService, type FileWatchSubscription } from '../../services/file-watch/service.js';
import { safeSendToWebContents } from '../../utils/electron-ipc.js';
import { readImageDimensions } from '../../utils/image-dimensions.js';
import { logger } from '../../utils/logger.js';
import { openSystemTrash } from '../../utils/trash.js';

// TODO: FSService 当前未接入，保留 ipcMain handler 以兼容旧前端
declare const FSService: any;

async function readChatImage(filePath: string, mimeType: string): Promise<string | undefined> {
    const file = await fsPromises.open(filePath, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
    try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > 20 * 1024 * 1024) return;

        // Read one extra byte to detect a file growing after the size check.
        const bytes = Buffer.allocUnsafe(stat.size + 1);
        let offset = 0;
        while (offset < bytes.length) {
            const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
            if (!bytesRead) break;
            offset += bytesRead;
        }
        if (offset !== stat.size) return;

        const image = bytes.subarray(0, offset);
        const dimensions = readImageDimensions(image, mimeType);
        if (!dimensions?.width || !dimensions.height || dimensions.width * dimensions.height > 100_000_000) return;
        return `data:${mimeType};base64,${image.toString('base64')}`;
    } finally {
        await file.close();
    }
}

export function registerElectronSystemFSHandlers(ipcMain: IpcMain): void {
    ipcMain.handle('fs:trashItem', async (_event, itemPath) => {
        try {
            await getPlatform().trashItem(path.resolve(itemPath));
            return { status: 'ok', data: true };
        } catch (error: any) {
            logger.error('trashing item failed', error);
            return { status: 'error', message: error.message };
        }
    });

    ipcMain.handle('fs:showItemInFolder', async (_event, filePath) => {
        try {
            await getPlatform().showItemInFolder(filePath);
            return { status: 'ok' };
        } catch (error: any) {
            logger.error('showing item in folder failed', error);
            return { status: 'error', message: error.message };
        }
    });

    // 打开各平台的回收站（Windows 系统回收站窗口；macOS/Linux/OpenHarmony 打开回收站目录）
    ipcMain.handle('fs:openTrash', async () => {
        try {
            await openSystemTrash();
            return { status: 'ok' };
        } catch (error: any) {
            logger.error('opening trash failed', error);
            return { status: 'error', message: error.message };
        }
    });
}

export function registerElectronFSHandlers(ipcMain: IpcMain): void {
    const fileWatchService = new FileWatchService();
    type WatchedFile = { subscription?: Pick<FileWatchSubscription, 'dispose'> };
    // 每个窗口保存自己的订阅，最后一个订阅关闭时一并移除窗口清理回调。
    const fileWatchOwners = new Map<WebContents, { files: Map<string, WatchedFile>; dispose: () => void }>();

    const stopFileWatch = (sender: WebContents, id: string): void => {
        const owner = fileWatchOwners.get(sender);
        if (!owner) return;
        owner.files.get(id)?.subscription?.dispose();
        owner.files.delete(id);
        if (owner.files.size === 0) owner.dispose();
    };

    ipcMain.handle('fs:watchFile', async (event, id: string, filePath: string, directory = false) => {
        const sender = event.sender;
        if (sender.isDestroyed() || event.senderFrame !== sender.mainFrame) {
            throw new Error('File watch requires the main frame');
        }
        if (typeof id !== 'string' || !id || typeof filePath !== 'string' || !filePath) {
            throw new Error('Invalid file watch request');
        }
        stopFileWatch(sender, id);
        let owner = fileWatchOwners.get(sender);
        if (!owner) {
            const files = new Map<string, WatchedFile>();
            const dispose = (): void => {
                for (const file of files.values()) file.subscription?.dispose();
                files.clear();
                fileWatchOwners.delete(sender);
                sender.removeListener('destroyed', dispose);
                sender.removeListener('did-start-navigation', onNavigation);
            };
            const onNavigation = (_event: unknown, _url: string, inPlace: boolean, isMainFrame: boolean): void => {
                if (isMainFrame && !inPlace) dispose();
            };
            owner = { files, dispose };
            fileWatchOwners.set(sender, owner);
            sender.once('destroyed', dispose);
            sender.on('did-start-navigation', onNavigation);
        }

        // 先登记再等待注册：关闭文件/窗口后才返回的句柄，也必须立即释放。
        const files = owner.files;
        const file: WatchedFile = {};
        files.set(id, file);
        try {
            const notify = (change?: unknown): void => {
                if (files.get(id) === file) safeSendToWebContents(sender, 'fs:fileChanged', id, change);
            };
            if (directory === true) {
                const watcher = fs.watch(path.resolve(filePath), () => notify());
                file.subscription = { dispose: () => watcher.close() };
                watcher.on('error', () => {
                    notify();
                    if (files.get(id) === file) stopFileWatch(sender, id);
                });
            } else {
                file.subscription = await fileWatchService.watch(filePath, notify);
            }
            if (files.get(id) !== file) file.subscription.dispose();
        } catch (error) {
            if (files.get(id) === file) stopFileWatch(sender, id);
            throw error;
        }
    });

    ipcMain.on('fs:unwatchFile', (event, id: string) => {
        if (!event.sender.isDestroyed() && event.senderFrame === event.sender.mainFrame) {
            stopFileWatch(event.sender, id);
        }
    });

    app.once('will-quit', () => {
        for (const owner of fileWatchOwners.values()) owner.dispose();
        fileWatchService.dispose();
    });

    ipcMain.handle('fs:searchFilesByKeyword', async (_event, keyword) => {
        try {
            const result = await FSService.searchFilesByKeyword(keyword);
            return { status: 'ok', data: result };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });

    ipcMain.handle('fs:openFile', async (_event, filePath) => {
        if (!filePath) {
            return { status: 'error', message: `file path is required, ${filePath} given` };
        }
        await getPlatform().openPath(filePath);
        return { status: 'ok' };
    });

    const selectFiles = async () => {
        const { canceled, filePaths } = await dialog.showOpenDialog({
            title: t('main.dialog.openFile'),
            properties: ['openFile', 'multiSelections'] // 允许选文件、允许多选
        });
        return canceled ? [] : filePaths;
    };
    // 将 Windows 路径的反斜杠统一替换为正斜杠，保持前后端一致
    const toRendererPath = (filePath: string) => filePath.replace(/\\/g, '/');

    ipcMain.handle('fs:dialog-open', async () => (await selectFiles()).map(toRendererPath));

    ipcMain.handle('fs:dialog-open-chat-attachments', async (event) => {
        if (event.sender.isDestroyed() || event.senderFrame !== event.sender.mainFrame) {
            throw new Error('Chat attachment selection requires the main frame');
        }

        const filePaths: string[] = [];
        const images: { name: string; dataUrl: string }[] = [];
        const failedImageNames: string[] = [];
        for (const filePath of await selectFiles()) {
            const mimeType = getChatImageMimeType(path.extname(filePath).slice(1));
            if (!mimeType) {
                filePaths.push(toRendererPath(filePath));
                continue;
            }

            const name = path.basename(filePath);
            try {
                const dataUrl = await readChatImage(filePath, mimeType);
                if (dataUrl) {
                    images.push({ name, dataUrl });
                } else {
                    failedImageNames.push(name);
                }
            } catch {
                failedImageNames.push(name);
            }
        }
        return { filePaths, images, failedImageNames };
    });

    ipcMain.handle('fs:dialog-open-directory', async () => {
        const { canceled, filePaths } = await dialog.showOpenDialog({
            title: t('main.dialog.openDirectory'),
            properties: ['openDirectory']
        });

        if (canceled) {
            return null;
        } else {
            return (filePaths[0] || '').replace(/\\/g, '/');
        }
    });
}
