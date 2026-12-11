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
import { resolveInspirationAsset } from './catalog.js';

/**
 * 运行态预览协议：把案例目录映射为自定义 scheme，让 webview 能按相对路径加载多文件资源
 * （页面、脚本、图片、音频等），复用内置浏览器内核执行交互产物（如游戏 HTML）。
 */
export const INSPIRATION_PREVIEW_SCHEME = 'inspiration-preview';

export interface InspirationPreviewCaseEntry {
    id: string;
    directory: string;
}

const caseDirectories = new Map<string, string>();

export function inspirationPreviewUrl(caseId: string, relativePath: string): string {
    const encoded = relativePath.split('/').map(encodeURIComponent).join('/');
    return `${INSPIRATION_PREVIEW_SCHEME}://${caseId}/${encoded}`;
}

/** 用最新目录快照整体替换注册表；目录缓存刷新后由 electron 层再次调用 */
export function setInspirationPreviewCases(cases: InspirationPreviewCaseEntry[]): void {
    caseDirectories.clear();
    for (const entry of cases) {
        caseDirectories.set(entry.id, entry.directory);
    }
}

function previewMimeTypeFor(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase();
    switch (ext) {
        case '.html':
            return 'text/html; charset=utf-8';
        case '.js':
        case '.mjs':
            return 'text/javascript; charset=utf-8';
        case '.css':
            return 'text/css; charset=utf-8';
        case '.json':
            return 'application/json; charset=utf-8';
        case '.png':
            return 'image/png';
        case '.jpg':
        case '.jpeg':
            return 'image/jpeg';
        case '.gif':
            return 'image/gif';
        case '.svg':
            return 'image/svg+xml';
        case '.webp':
            return 'image/webp';
        case '.bmp':
            return 'image/bmp';
        case '.pdf':
            return 'application/pdf';
        case '.ico':
            return 'image/x-icon';
        case '.wasm':
            return 'application/wasm';
        case '.mp3':
            return 'audio/mpeg';
        case '.ogg':
            return 'audio/ogg';
        case '.wav':
            return 'audio/wav';
        case '.mp4':
            return 'video/mp4';
        case '.webm':
            return 'video/webm';
        case '.woff':
            return 'font/woff';
        case '.woff2':
            return 'font/woff2';
        case '.ttf':
            return 'font/ttf';
        case '.otf':
            return 'font/otf';
        case '.glb':
            return 'model/gltf-binary';
        case '.gltf':
            return 'model/gltf+json';
        default:
            return 'application/octet-stream';
    }
}

/** 运行态预览资源 handler；路径解析复用目录加载时的安全校验（schema + realpath 边界检查） */
export async function inspirationPreviewHandler(request: { url: string }): Promise<Response> {
    const url = new URL(request.url);
    const directory = caseDirectories.get(url.hostname);
    if (!directory) {
        return new Response('Inspiration case not found', { status: 404 });
    }
    // 字面 ".." 段会被 URL 解析规范化吞掉，只有 percent-encoded 形式能到达这里
    const segments = url.pathname
        .split('/')
        .filter(Boolean)
        .map((segment) => decodeURIComponent(segment));
    if (
        segments.some(
            (segment) => segment === '.' || segment === '..' || segment.includes('/') || segment.includes('\\')
        )
    ) {
        return new Response('Unsafe inspiration asset path', { status: 400 });
    }
    try {
        const filePath = await resolveInspirationAsset(directory, segments.join('/'));
        const body = await fs.readFile(filePath);
        return new Response(body, {
            headers: {
                'content-type': previewMimeTypeFor(filePath),
                'cache-control': 'no-store'
            }
        });
    } catch {
        return new Response('Inspiration asset not found', { status: 404 });
    }
}
