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

import fs from 'fs';
import type { selectStorageBackend } from './platform.js';
import { toWasmDbPath } from './wasm-path.js';

type IndexBackend = ReturnType<typeof selectStorageBackend<'base' | 'bm25' | 'vector' | 'chunk'>>;

export const WASM_HNSW_SNAPSHOT_SUFFIXES = ['.hnsw.json', '.hnsw.json.tmp'] as const;

export function assertStoreDropUnlocked(dbPath: string, backend: IndexBackend): void {
    if (backend === 'wasm') assertWasmStoreUnlocked(dbPath);
}

export function assertWasmStoreUnlocked(dbPath: string): void {
    const lockPath = `${toWasmDbPath(dbPath)}.lock`;
    try {
        fs.lstatSync(lockPath);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
    }
    // A conservative snapshot, not a lock acquisition or stale-lock cleanup.
    throw Object.assign(new Error(`EBUSY: ${lockPath}`), { code: 'EBUSY', path: lockPath });
}

export async function removePathIfExists(targetPath: string): Promise<void> {
    try {
        await fs.promises.rm(targetPath, { recursive: true, force: true });
    } catch (error: any) {
        if (error?.code !== 'ENOENT') throw error;
    }
}

export async function removeSqliteStoreFiles(dbPath: string, extraPaths: string[] = []): Promise<void> {
    for (const target of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, ...extraPaths]) {
        await removePathIfExists(target);
    }
}

export async function removeWasmHnswStoreFiles(dbPath: string): Promise<void> {
    const wasmPath = toWasmDbPath(dbPath);
    await removeSqliteStoreFiles(
        wasmPath,
        WASM_HNSW_SNAPSHOT_SUFFIXES.map((suffix) => wasmPath + suffix)
    );
}

export async function removeWasmStoreFiles(
    dbPath: string,
    backend: IndexBackend,
    extraSuffixes: readonly string[] = []
): Promise<void> {
    const wasmPath = toWasmDbPath(dbPath);
    // A previous attempt may already have removed the main file before failing on a sidecar.
    await removeSqliteStoreFiles(wasmPath, [
        `${wasmPath}-journal`,
        ...extraSuffixes.map((suffix) => wasmPath + suffix)
    ]);
    if (backend !== 'wasm') await removePathIfExists(`${wasmPath}.lock`);
}
