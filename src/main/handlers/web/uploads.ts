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

import fs from 'node:fs/promises';
import path from 'node:path';
import type { Hono } from 'hono';
import { getChatImageMimeType } from '../../../common/chat-image-attachment.js';
import { isOriginAllowedForRequest } from '../../server/web/server.js';
import { readImageDimensions } from '../../utils/image-dimensions.js';
import { getOpendeskDirectory } from '../../utils/setting.js';

export interface WebUploadRoutesOptions {
    getUploadDir?: () => string;
    maxFileSizeBytes?: number;
    maxImageSizeBytes?: number;
    maxFiles?: number;
    maxTotalBytes?: number;
    corsOrigins?: string[];
    isOriginAllowed?: (origin: string | undefined, host: string | undefined) => boolean;
}

interface UploadFileLike {
    readonly name?: string;
    arrayBuffer(): Promise<ArrayBuffer>;
}

const DEFAULT_MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024;
const DEFAULT_MAX_IMAGE_SIZE_BYTES = 20 * 1024 * 1024;
const DEFAULT_MAX_IMAGE_PIXELS = 100_000_000;
const DEFAULT_MAX_FILES = 20;
const DEFAULT_MAX_TOTAL_CAP_BYTES = 200 * 1024 * 1024;
const MULTIPART_OVERHEAD_BYTES = 1024 * 1024;

function isUploadFileLike(value: unknown): value is UploadFileLike {
    return typeof value === 'object' && value !== null && typeof (value as UploadFileLike).arrayBuffer === 'function';
}

function sanitizeUploadFilename(rawName: string): string {
    const base = path.posix.basename(rawName.replace(/\\/g, '/'));
    const sanitized = base.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff]/g, '_').replace(/^\.+/, '');
    return sanitized || 'upload.bin';
}

export function registerWebUploadRoutes(app: Hono, options: WebUploadRoutesOptions = {}): void {
    const getUploadDir = options.getUploadDir ?? (() => path.join(getOpendeskDirectory(), 'web-uploads'));
    const maxFileSizeBytes = options.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES;
    const maxImageSizeBytes = options.maxImageSizeBytes ?? DEFAULT_MAX_IMAGE_SIZE_BYTES;
    const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
    const maxTotalBytes =
        options.maxTotalBytes ??
        Math.min(maxFileSizeBytes * maxFiles, DEFAULT_MAX_TOTAL_CAP_BYTES) + MULTIPART_OVERHEAD_BYTES;
    const corsOrigins = options.corsOrigins ?? [];
    const isOriginAllowed =
        options.isOriginAllowed ??
        ((origin: string | undefined, host: string | undefined) =>
            isOriginAllowedForRequest(origin, host, corsOrigins));

    app.post('/api/uploads', async (c) => {
        if (!isOriginAllowed(c.req.header('origin'), c.req.header('host'))) {
            return c.json({ status: 'error', message: 'Forbidden origin' }, 403);
        }
        const rawContentLength = c.req.header('content-length');
        if (rawContentLength !== undefined) {
            const parsedLength = Number(rawContentLength);
            if (Number.isFinite(parsedLength) && parsedLength > maxTotalBytes) {
                return c.json(
                    {
                        status: 'error',
                        message: `Upload payload exceeds maximum size of ${maxTotalBytes} bytes`
                    },
                    413
                );
            }
        }
        let formData: FormData;
        try {
            formData = await c.req.formData();
        } catch {
            return c.json({ status: 'error', message: 'Invalid multipart upload payload' }, 400);
        }

        const rawEntries = [...formData.getAll('files'), ...formData.getAll('file')];
        const files: UploadFileLike[] = [];
        for (const entry of rawEntries) {
            if (isUploadFileLike(entry)) {
                files.push(entry);
            }
        }
        if (files.length === 0) {
            return c.json({ status: 'error', message: 'No files uploaded' }, 400);
        }
        if (files.length > maxFiles) {
            return c.json({ status: 'error', message: `Too many files uploaded (max ${maxFiles})` }, 400);
        }

        const mode = c.req.query('mode') === 'chat-attachments' ? 'chat-attachments' : 'files';
        const uploadDir = path.resolve(getUploadDir());
        const filePaths: string[] = [];
        const writtenFiles: string[] = [];
        const images: Array<{ name: string; dataUrl: string }> = [];
        const failedImageNames: string[] = [];

        const rollbackWrittenFiles = async () => {
            if (writtenFiles.length === 0) return;
            await Promise.allSettled(writtenFiles.splice(0).map((filePath) => fs.unlink(filePath)));
        };

        try {
            for (const file of files) {
                const originalName =
                    path.posix.basename((file.name || 'upload.bin').replace(/\\/g, '/')) || 'upload.bin';
                const ext = path.extname(originalName).slice(1);
                const mimeType = getChatImageMimeType(ext);
                const buffer = Buffer.from(await file.arrayBuffer());

                if (mode === 'chat-attachments' && mimeType) {
                    if (buffer.length > maxImageSizeBytes) {
                        failedImageNames.push(originalName);
                        continue;
                    }
                    const dimensions = readImageDimensions(buffer, mimeType);
                    if (
                        !dimensions?.width ||
                        !dimensions.height ||
                        dimensions.width * dimensions.height > DEFAULT_MAX_IMAGE_PIXELS
                    ) {
                        failedImageNames.push(originalName);
                        continue;
                    }
                    images.push({
                        name: originalName,
                        dataUrl: `data:${mimeType};base64,${buffer.toString('base64')}`
                    });
                    continue;
                }

                if (buffer.length > maxFileSizeBytes) {
                    await rollbackWrittenFiles();
                    return c.json(
                        {
                            status: 'error',
                            message: `File "${originalName}" exceeds maximum size of ${maxFileSizeBytes} bytes`
                        },
                        413
                    );
                }

                await fs.mkdir(uploadDir, { recursive: true });
                const safeName = sanitizeUploadFilename(originalName);
                const storedName = `${Date.now()}-${globalThis.crypto.randomUUID().slice(0, 8)}-${safeName}`;
                const resolvedTarget = path.resolve(uploadDir, storedName);
                const relative = path.relative(uploadDir, resolvedTarget);
                if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
                    await rollbackWrittenFiles();
                    return c.json({ status: 'error', message: 'Invalid upload file path' }, 400);
                }

                await fs.writeFile(resolvedTarget, buffer);
                writtenFiles.push(resolvedTarget);
                filePaths.push(resolvedTarget.replace(/\\/g, '/'));
            }
        } catch (error) {
            await rollbackWrittenFiles();
            throw error;
        }

        return c.json({
            status: 'ok',
            data: { filePaths, images, failedImageNames }
        });
    });
}
