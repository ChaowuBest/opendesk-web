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
import { logger } from '../../utils/logger.js';
import { isTaskIndexLocked, withTaskIndexLock } from './index-lock.js';

export function guiTaskDraftMarker(scope: 'main' | 'application'): string {
    return `draft-gui-${scope}`;
}

function protectionDirectory(taskFile: string): string {
    return path.join(path.dirname(taskFile), '.waiting-task-input', path.basename(taskFile));
}

function removeMarker(target: string): void {
    try {
        fs.rmSync(target, { force: true });
    } catch (error) {
        logger.warn(`Failed to remove waiting task protection: ${error}`);
    }
}

/** Markers are added under the same task index lock as automatic deletion. */
export function setWaitingTaskMarker(taskFile: string, name: string, present: boolean): () => void {
    const directory = protectionDirectory(taskFile);
    const marker = path.join(directory, name);
    if (present) {
        if (name.startsWith('draft-') && fs.existsSync(marker)) return () => removeMarker(marker);
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(marker, '', { mode: 0o600 });
    } else {
        removeMarker(marker);
    }
    return () => removeMarker(marker);
}

export function hasSharedWaitingTaskInput(taskFile: string, viewTimeoutMs: number): boolean {
    const directory = protectionDirectory(taskFile);
    let names: string[];
    try {
        names = fs.readdirSync(directory);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
    }
    for (const name of names) {
        if (name.startsWith('draft-')) return true;
        const marker = path.join(directory, name);
        const workOwner = /^work-(\d+)-/.exec(name);
        if (workOwner) {
            // A reused PID is conservatively treated as alive.
            try {
                process.kill(Number(workOwner[1]), 0);
                return true;
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return true;
            }
        } else if (name.startsWith('view-')) {
            const stat = fs.statSync(marker, { throwIfNoEntry: false });
            if (stat && stat.mtimeMs > Date.now() - viewTimeoutMs) return true;
        }
        removeMarker(marker);
    }
    return false;
}

/** Sweep legacy and crash-orphaned view leases without touching draft or work markers. */
export async function removeExpiredWaitingTaskViews(taskDirectory: string, cutoff: number): Promise<void> {
    const root = path.join(taskDirectory, '.waiting-task-input');
    const ignoreMissing = (error: NodeJS.ErrnoException): [] => {
        if (error.code === 'ENOENT') return [];
        throw error;
    };
    const directories = await fs.promises.readdir(root, { withFileTypes: true }).catch(ignoreMissing);
    for (const directory of directories) {
        if (!directory.isDirectory() || !/^[a-zA-Z0-9_-]{1,128}\.json$/.test(directory.name)) continue;
        const markerDirectory = path.join(root, directory.name);
        const names = await fs.promises.readdir(markerDirectory).catch(ignoreMissing);
        const expired: string[] = [];
        for (const name of names) {
            if (!name.startsWith('view-')) continue;
            const marker = path.join(markerDirectory, name);
            const stat = await fs.promises.stat(marker).catch((error: NodeJS.ErrnoException) => {
                if (error.code !== 'ENOENT') throw error;
            });
            if (stat && stat.mtimeMs <= cutoff) expired.push(marker);
        }
        if (!expired.length) continue;
        try {
            withTaskIndexLock(path.join(taskDirectory, 'task_list.json'), () => {
                for (const marker of expired) {
                    const stat = fs.statSync(marker, { throwIfNoEntry: false });
                    if (stat && stat.mtimeMs <= cutoff) removeMarker(marker);
                }
            });
        } catch (error) {
            if (!isTaskIndexLocked(error)) throw error;
        }
    }
}

export async function listGuiTaskDraftFiles(taskDirectory: string, marker: string): Promise<string[]> {
    const root = path.join(taskDirectory, '.waiting-task-input');
    const ignoreMissingDirectory = <T>(error: NodeJS.ErrnoException): T[] => {
        if (error.code === 'ENOENT') return [];
        throw error;
    };
    const directories = await fs.promises
        .readdir(root, { withFileTypes: true })
        .catch(ignoreMissingDirectory<fs.Dirent>);
    const files: string[] = [];
    for (const entry of directories) {
        if (!entry.isDirectory() || !entry.name.endsWith('.json')) continue;
        const names = await fs.promises.readdir(path.join(root, entry.name)).catch(ignoreMissingDirectory<string>);
        if (names.includes(marker)) {
            files.push(path.join(taskDirectory, entry.name));
        }
    }
    return files;
}

/** Only the renderer that read this storage can declare its drafts absent. */
export function reconcileGuiTaskDraftMarkers(files: string[], drafts: ReadonlySet<string>, marker: string): void {
    for (const file of files) {
        const directory = protectionDirectory(file);
        if (!drafts.has(path.basename(file, '.json'))) removeMarker(path.join(directory, marker));
    }
}

export function removeWaitingTaskMarkers(taskFile: string): void {
    const directory = protectionDirectory(taskFile);
    try {
        fs.rmSync(directory, { recursive: true, force: true });
    } catch (error) {
        logger.warn(`Failed to remove waiting task protection directory: ${error}`);
    }
}
