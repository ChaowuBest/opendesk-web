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
import { parseJsonChunkedAsync } from '../../utils/json-chunked-parse.js';
import {
    InspirationAssetPathSchema,
    parseInspirationCase,
    parseInspirationCatalog,
    type InspirationCase
} from './common.js';

export interface LoadedInspirationCase {
    manifest: InspirationCase;
    directory: string;
    /** 安装来源的灵感社区渠道 id；仅社区安装的案例携带，渠道页签据此过滤展示 */
    channelId?: string;
}

export async function resolveInspirationAsset(directory: string, relativePath: string): Promise<string> {
    const safePath = InspirationAssetPathSchema.parse(relativePath);
    const root = await fs.realpath(directory);
    const resolved = await fs.realpath(path.resolve(root, safePath));
    const relative = path.relative(root, resolved);
    if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) {
        throw new Error('Inspiration asset resolves outside its case directory');
    }
    if (!(await fs.stat(resolved)).isFile()) {
        throw new Error('Inspiration assets must be regular files');
    }
    return resolved;
}

export async function loadInspirationCatalog(root: string): Promise<LoadedInspirationCase[]> {
    const indexPath = await resolveInspirationAsset(root, 'catalog.json');
    const catalog = parseInspirationCatalog(await parseJsonChunkedAsync(await fs.readFile(indexPath, 'utf8')));
    return Promise.all(
        catalog.cases.map(async (entry) => {
            const manifestPath = await resolveInspirationAsset(root, entry.manifest);
            const manifest = parseInspirationCase(await parseJsonChunkedAsync(await fs.readFile(manifestPath, 'utf8')));
            if (manifest.id !== entry.id || manifest.version !== entry.version) {
                throw new Error(`Inspiration catalog metadata does not match manifest: ${entry.id}`);
            }
            const directory = path.dirname(manifestPath);
            const assets = new Set([
                ...manifest.previewEntries.flatMap((entry) => (entry.type === 'file' ? [entry.path] : [])),
                ...manifest.inputs.flatMap((input) => (input.samplePath ? [input.samplePath] : [])),
                ...(manifest.template?.files || [])
            ]);
            await Promise.all([...assets].map((asset) => resolveInspirationAsset(directory, asset)));
            return { manifest, directory };
        })
    );
}
