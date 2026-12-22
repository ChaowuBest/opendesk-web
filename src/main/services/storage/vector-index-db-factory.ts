/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import type { IVectorIndexDB } from './vector-indexer.js';
import type { BaseIndexStoreProbeResult } from './base-indexer.js';
import { selectStorageBackend } from './platform.js';
import type { RetainStorageInitializationCleanup } from './platform.js';
import {
    assertStoreDropUnlocked,
    removePathIfExists,
    removeSqliteStoreFiles,
    removeWasmStoreFiles,
    WASM_HNSW_SNAPSHOT_SUFFIXES
} from './drop-utils.js';
import { lanceDirOf } from './lance-maintenance-core.js';

export interface CreateVectorIndexDBOptions {
    /** 警告阈值覆盖（评测/冒烟用；缺省 100k/300k。维护触发权归上层，引擎只提醒） */
    warnSuggestRows?: number;
    warnUrgeRows?: number;
}

export async function createVectorIndexDB(
    dbPath: string,
    dimension: number = 1024,
    retainCleanup?: RetainStorageInitializationCleanup,
    options?: CreateVectorIndexDBOptions
): Promise<IVectorIndexDB> {
    const backend = selectStorageBackend('vector');
    if (backend === 'arkdata') {
        const { VectorIndexDBArkdata } = await import('./vector-index-db-arkdata.js');
        return new VectorIndexDBArkdata(dbPath, dimension);
    }
    if (backend === 'wasm') {
        const { VectorIndexDBWasm } = await import('./vector-index-db-wasm.js');
        return new VectorIndexDBWasm(dbPath, dimension, retainCleanup);
    }
    // 线程池默认值在原生模块首次加载前设置，统一见 lance-maintenance-core 的 loadLanceSdk。
    const { VectorIndexDBLancedb } = await import('./vector-index-db-lancedb.js');
    return new VectorIndexDBLancedb(dbPath, dimension, {
        warnSuggestRows: options?.warnSuggestRows,
        warnUrgeRows: options?.warnUrgeRows
    });
}

export async function probeVectorIndexStore(dbPath: string): Promise<BaseIndexStoreProbeResult> {
    const backend = selectStorageBackend('vector');
    if (backend === 'arkdata') {
        const { probeVectorIndexStoreArkdata } = await import('./vector-index-db-arkdata.js');
        return probeVectorIndexStoreArkdata(dbPath);
    }
    if (backend === 'lancedb') {
        const { probeVectorIndexStoreLancedb } = await import('./vector-index-db-lancedb.js');
        return probeVectorIndexStoreLancedb(dbPath);
    }
    const { probeVectorIndexStoreWasm } = await import('./vector-index-db-wasm.js');
    return probeVectorIndexStoreWasm(dbPath);
}

export async function dropVectorIndexStore(dbPath: string): Promise<void> {
    const backend = selectStorageBackend('vector');
    assertStoreDropUnlocked(dbPath, backend);
    if (backend === 'arkdata') {
        const { dropVectorIndexStoreArkdata } = await import('./vector-index-db-arkdata.js');
        await dropVectorIndexStoreArkdata(dbPath);
    } else {
        // Explicit desktop resets also remove artifacts from older backends.
        await removePathIfExists(lanceDirOf(dbPath));
        await removeSqliteStoreFiles(dbPath, [`${dbPath}.hnsw.json`]);
    }
    await removeWasmStoreFiles(dbPath, backend, WASM_HNSW_SNAPSHOT_SUFFIXES);
}
