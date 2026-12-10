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
import path from 'node:path';
import type { ChannelEvent, ServerChannel } from '../../../utils/channel.js';
import { WebServerChannel } from '../../../utils/web-channel.js';
import { FileWatchService, type FileWatchSubscription } from '../../services/file-watch/service.js';

interface WatchedEntry {
    subscription?: Pick<FileWatchSubscription, 'dispose'>;
}

export function registerWebFileWatchHandlers(channel: ServerChannel): () => void {
    const fileWatchService = new FileWatchService();
    const fileWatchOwners = new Map<string, Map<string, WatchedEntry>>();

    const stopFileWatch = (senderId: string, id: string): void => {
        const files = fileWatchOwners.get(senderId);
        if (!files) return;
        files.get(id)?.subscription?.dispose();
        files.delete(id);
        if (files.size === 0) {
            fileWatchOwners.delete(senderId);
        }
    };

    const cleanupClient = (senderId: string): void => {
        const files = fileWatchOwners.get(senderId);
        if (!files) return;
        for (const entry of files.values()) {
            entry.subscription?.dispose();
        }
        files.clear();
        fileWatchOwners.delete(senderId);
    };

    const unsubscribeDisconnect =
        channel instanceof WebServerChannel
            ? channel.onClientDisconnect((clientId) => cleanupClient(clientId))
            : () => {};

    channel.handle('fs:watchFile', async (event: ChannelEvent, id: unknown, filePath: unknown, directory = false) => {
        if (typeof id !== 'string' || !id || typeof filePath !== 'string' || !filePath) {
            throw new Error('Invalid file watch request');
        }

        const senderId = event.senderId;
        stopFileWatch(senderId, id);

        let files = fileWatchOwners.get(senderId);
        if (!files) {
            files = new Map<string, WatchedEntry>();
            fileWatchOwners.set(senderId, files);
        }

        const entry: WatchedEntry = {};
        files.set(id, entry);

        try {
            const notify = (change?: unknown): void => {
                if (files?.get(id) === entry) {
                    channel.sendTo(senderId, 'fs:fileChanged', id, change);
                }
            };

            if (directory === true) {
                const watcher = fs.watch(path.resolve(filePath), () => notify());
                entry.subscription = { dispose: () => watcher.close() };
                watcher.on('error', () => {
                    notify();
                    if (files?.get(id) === entry) {
                        stopFileWatch(senderId, id);
                    }
                });
            } else {
                entry.subscription = await fileWatchService.watch(filePath, notify);
            }

            if (files.get(id) !== entry) {
                entry.subscription.dispose();
            }
        } catch (error) {
            if (files.get(id) === entry) {
                stopFileWatch(senderId, id);
            }
            throw error;
        }
    });

    const unwatchListener = (event: ChannelEvent, id: unknown): void => {
        if (typeof id === 'string' && id) {
            stopFileWatch(event.senderId, id);
        }
    };
    channel.on('fs:unwatchFile', unwatchListener);

    return () => {
        unsubscribeDisconnect();
        channel.removeHandler('fs:watchFile');
        channel.removeListener('fs:unwatchFile', unwatchListener);
        for (const clientId of [...fileWatchOwners.keys()]) {
            cleanupClient(clientId);
        }
        fileWatchService.dispose();
    };
}
