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

import type { IChunkIndexDB } from './chunk-indexer.js';
import type { BaseIndexStoreProbeResult } from './base-indexer.js';
import { selectStorageBackend } from './platform.js';
import type { RetainStorageInitializationCleanup } from './platform.js';
import { lanceDirOf } from './lance-maintenance-core.js';
import {
    assertStoreDropUnlocked,
    removePathIfExists,
    removeSqliteStoreFiles,
    removeWasmStoreFiles,
    WASM_HNSW_SNAPSHOT_SUFFIXES
} from './drop-utils.js';

export async function createChunkIndexDB(
    dbPath: string,
    dimension: number = 1024,
    retainCleanup?: RetainStorageInitializationCleanup
): Promise<IChunkIndexDB> {
    const backend = selectStorageBackend('chunk');
    if (backend === 'arkdata') {
        const { ChunkIndexDBArkdata } = await import('./chunk-index-db-arkdata.js');
        return new ChunkIndexDBArkdata(dbPath, dimension);
    }
    // 线程池默认值在原生模块首次加载前设置，统一见 lance-maintenance-core 的 loadLanceSdk。
    if (backend === 'lancedb') {
        const { ChunkIndexDBLancedb } = await import('./chunk-index-db-lancedb.js');
        return new ChunkIndexDBLancedb(dbPath, dimension);
    }
    const { ChunkIndexDBWasm } = await import('./chunk-index-db-wasm.js');
    return new ChunkIndexDBWasm(dbPath, dimension, retainCleanup);
}

export async function probeChunkIndexStore(dbPath: string): Promise<BaseIndexStoreProbeResult> {
    const backend = selectStorageBackend('chunk');
    if (backend === 'arkdata') {
        const { probeChunkIndexStoreArkdata } = await import('./chunk-index-db-arkdata.js');
        return probeChunkIndexStoreArkdata(dbPath);
    }
    if (backend === 'lancedb') {
        const { probeChunkIndexStoreLancedb } = await import('./chunk-index-db-lancedb.js');
        return probeChunkIndexStoreLancedb(dbPath);
    }
    const { probeChunkIndexStoreWasm } = await import('./chunk-index-db-wasm.js');
    return probeChunkIndexStoreWasm(dbPath);
}

export async function dropChunkIndexStore(dbPath: string): Promise<void> {
    const backend = selectStorageBackend('chunk');
    assertStoreDropUnlocked(dbPath, backend);
    if (backend === 'arkdata') {
        const { dropChunkIndexStoreArkdata } = await import('./chunk-index-db-arkdata.js');
        await dropChunkIndexStoreArkdata(dbPath);
    } else {
        // Explicit desktop resets also remove artifacts from older backends.
        await removePathIfExists(lanceDirOf(dbPath));
        await removeSqliteStoreFiles(dbPath, [`${dbPath}.hnsw.json`]);
    }
    await removeWasmStoreFiles(dbPath, backend, WASM_HNSW_SNAPSHOT_SUFFIXES);
}
