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
import type {
    ExportContent,
    ExportDestination,
    ExportDestinationHost,
    ExportReceipt,
    ExportRequest
} from '../../../common/export.js';
import type { ChannelEvent, ServerChannel } from '../../../utils/channel.js';
import { GlobalState } from '../../aikernel/states/global.js';
import { inlineTaskExportHtmlFonts } from '../../utils/export-html-writer.js';
import { exportLogEntries } from '../../utils/export-log.js';
import { generateTaskHtml } from '../../utils/export.js';
import { logger } from '../../utils/logger.js';

interface WebMemoryExportReceipt extends ExportReceipt {
    readonly filename: string;
    readonly content: string;
    readonly mimeType: string;
}

const WEB_DOWNLOAD_PREFIX = 'web-download://';

function stripControlChars(input: string): string {
    return Array.from(input)
        .filter((ch) => ch.charCodeAt(0) >= 0x20)
        .join('');
}

export function sanitizeDownloadFilename(rawPath: unknown, fallback: string): string {
    if (typeof rawPath !== 'string' || !rawPath.trim()) {
        return fallback;
    }
    const stripped = rawPath.startsWith(WEB_DOWNLOAD_PREFIX) ? rawPath.slice(WEB_DOWNLOAD_PREFIX.length) : rawPath;
    const base = path.posix.basename(stripped.replace(/\\/g, '/'));
    const sanitized = stripControlChars(base)
        .replace(/[<>:"/\\|?*]+/g, '_')
        .trim();
    if (!sanitized || sanitized === '.' || sanitized === '..') {
        return fallback;
    }
    return sanitized;
}

function createInMemoryExportHost(): ExportDestinationHost<WebMemoryExportReceipt> {
    const pendingRequests = new Map<string, ExportRequest>();
    const staged = new Map<string, { request: ExportRequest; content: string }>();

    return {
        async selectDestination(request: ExportRequest): Promise<ExportDestination> {
            const id = globalThis.crypto.randomUUID();
            pendingRequests.set(id, request);
            return {
                id,
                displayName: request.suggestedName
            };
        },
        async write(destination: ExportDestination, content: ExportContent): Promise<void> {
            const text = typeof content === 'string' ? content : Buffer.from(content).toString('utf8');
            const request = pendingRequests.get(destination.id) ?? {
                suggestedName: destination.displayName || 'export.txt',
                mimeType: 'text/plain;charset=utf-8',
                extensions: ['txt']
            };
            staged.set(destination.id, { request, content: text });
        },
        async commit(destination: ExportDestination): Promise<WebMemoryExportReceipt> {
            const entry = staged.get(destination.id);
            if (!entry) {
                throw new Error('Missing staged export content');
            }
            return {
                displayName: entry.request.suggestedName,
                filename: sanitizeDownloadFilename(entry.request.suggestedName, 'export.txt'),
                content: entry.content,
                mimeType: entry.request.mimeType
            };
        },
        async release(destination: ExportDestination): Promise<void> {
            pendingRequests.delete(destination.id);
            staged.delete(destination.id);
        }
    };
}

export function registerWebExportHandlers(channel: ServerChannel): () => void {
    channel.handle('setting:exportLogEntries', async (_event: ChannelEvent, options: unknown) => {
        try {
            const result = await exportLogEntries(options, createInMemoryExportHost());
            return {
                status: 'ok',
                data: result.canceled
                    ? { canceled: true }
                    : {
                          canceled: false,
                          filename: result.receipt.filename,
                          content: result.receipt.content,
                          mimeType: result.receipt.mimeType
                      }
            };
        } catch (error: unknown) {
            logger.error('exporting log entries failed', error);
            return {
                status: 'error',
                message: error instanceof Error ? error.message : String(error)
            };
        }
    });

    channel.handle('taskManager:exportTask', async (_event: ChannelEvent, taskId: unknown, filePath: unknown) => {
        const id = String(taskId ?? '');
        const task = await GlobalState.getInstance().taskManagerState.getTaskAsync(id);
        if (task === undefined) {
            return { status: 'error', message: `task ${id} not found` };
        }
        try {
            const html = await task.withTaskMemoryRetained(() => generateTaskHtml(task));
            return {
                status: 'ok',
                data: {
                    filename: sanitizeDownloadFilename(filePath, `task-${id}.html`),
                    content: html,
                    mimeType: 'text/html;charset=utf-8'
                }
            };
        } catch (error: unknown) {
            logger.error('exporting task failed', error);
            return {
                status: 'error',
                message: error instanceof Error ? error.message : String(error)
            };
        }
    });

    channel.handle(
        'taskManager:saveExportHtml',
        (_event: ChannelEvent, filePath: unknown, html: unknown, fontUrls: unknown) => {
            try {
                const finalHtml = inlineTaskExportHtmlFonts(html, fontUrls);
                return {
                    status: 'ok',
                    data: {
                        filename: sanitizeDownloadFilename(filePath, 'task-export.html'),
                        content: finalHtml,
                        mimeType: 'text/html;charset=utf-8'
                    }
                };
            } catch (error: unknown) {
                logger.error('saving export html failed', error);
                return {
                    status: 'error',
                    message: error instanceof Error ? error.message : String(error)
                };
            }
        }
    );

    channel.handle('taskManager:exportTaskJson', async (_event: ChannelEvent, taskId: unknown, filePath: unknown) => {
        const id = String(taskId ?? '');
        const task = await GlobalState.getInstance().taskManagerState.getTaskAsync(id);
        if (task === undefined) {
            return { status: 'error', message: `task ${id} not found` };
        }
        try {
            const json = await task.withTaskMemoryRetained(async () => {
                task.ensureLoaded();
                return JSON.stringify(task.toJSON(), null, 4);
            });
            return {
                status: 'ok',
                data: {
                    filename: sanitizeDownloadFilename(filePath, `${id}.json`),
                    content: json,
                    mimeType: 'application/json;charset=utf-8'
                }
            };
        } catch (error: unknown) {
            logger.error('exporting task json failed', error);
            return {
                status: 'error',
                message: error instanceof Error ? error.message : String(error)
            };
        }
    });

    return () => {
        channel.removeHandler('setting:exportLogEntries');
        channel.removeHandler('taskManager:exportTask');
        channel.removeHandler('taskManager:saveExportHtml');
        channel.removeHandler('taskManager:exportTaskJson');
    };
}
