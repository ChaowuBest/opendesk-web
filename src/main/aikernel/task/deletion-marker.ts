/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of the Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import fs from 'node:fs';
import path from 'node:path';

const directoryName = '.deleted-tasks';
const caches = new Map<string, { ids: Set<string>; version: number }>();

function deletionMarkerCache(taskDirectory: string) {
    let cache = caches.get(taskDirectory);
    if (!cache) {
        cache = { ids: new Set(), version: 0 };
        caches.set(taskDirectory, cache);
    }
    return cache;
}

export function getCachedTaskDeletionMarkers(taskDirectory: string): ReadonlySet<string> {
    return deletionMarkerCache(taskDirectory).ids;
}

function updateDeletionMarkerCache(cache: ReturnType<typeof deletionMarkerCache>, names: string[]): boolean {
    if (cache.ids.size === names.length && names.every((name) => cache.ids.has(name))) return false;
    cache.ids.clear();
    for (const name of names) cache.ids.add(name);
    cache.version++;
    return true;
}

function missingDeletionMarkerDirectory(error: NodeJS.ErrnoException): string[] {
    if (error.code === 'ENOENT') return [];
    throw error;
}

/** Called with the task index lock held when the task JSON could not be unlinked. */
export function recordFailedTaskDeletion(taskDirectory: string, taskId: string): void {
    const directory = path.join(taskDirectory, directoryName);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, taskId), '', { flag: 'a', mode: 0o600 });
    const cache = deletionMarkerCache(taskDirectory);
    cache.ids.add(taskId);
    cache.version++;
}

export function isTaskDeletionMarked(taskDirectory: string, taskId: string): boolean {
    return (
        /^[a-zA-Z0-9_-]{1,128}$/.test(taskId) &&
        fs.statSync(path.join(taskDirectory, directoryName, taskId), { throwIfNoEntry: false }) !== undefined
    );
}

export function readTaskDeletionMarkers(taskDirectory: string): ReadonlySet<string> {
    const directory = path.join(taskDirectory, directoryName);
    let names: string[];
    try {
        names = fs.readdirSync(directory);
    } catch (error) {
        names = missingDeletionMarkerDirectory(error as NodeJS.ErrnoException);
    }
    updateDeletionMarkerCache(deletionMarkerCache(taskDirectory), names);
    // Index transactions need an independent snapshot to detect concurrent marker changes.
    return new Set(names);
}

export async function refreshTaskDeletionMarkers(taskDirectory: string): Promise<boolean> {
    const cache = deletionMarkerCache(taskDirectory);
    const version = cache.version;
    const names = await fs.promises
        .readdir(path.join(taskDirectory, directoryName))
        .catch(missingDeletionMarkerDirectory);
    return cache.version === version && updateDeletionMarkerCache(cache, names);
}

/** Called with the task index lock held after deletion or explicit recovery succeeds. */
export function clearTaskDeletionMarker(taskDirectory: string, taskId: string): void {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(taskId)) return;
    fs.rmSync(path.join(taskDirectory, directoryName, taskId), { force: true });
    const cache = deletionMarkerCache(taskDirectory);
    cache.ids.delete(taskId);
    cache.version++;
}
