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

/**
 * ChunkIndexDB 工厂：根据平台动态加载 ArkData / WASM / Node 原生实现
 * （native 档默认 LanceDB；原生包不可用时走旧 sqlite-vec 实现，含 wasm 降级链，
 * 与 vector-index-db-factory 同款规则）
 */
import type { IChunkIndexDB } from './chunk-indexer.js';
import type { BaseIndexStoreProbeResult } from './base-indexer.js';
import fs from 'fs';
import { createWithNativeSqliteFallback, shouldUseArkData, shouldUseWasm } from './platform.js';
import type { RetainStorageInitializationCleanup } from './platform.js';
import { lancedbNativeAvailable, lanceDirOf } from './lance-maintenance-core.js';
import { assertWasmStoresUnlocked, removePathIfExists, removeSqliteStoreFiles } from './drop-utils.js';
import { toWasmDbPath } from './wasm-path.js';

export async function createChunkIndexDB(
    dbPath: string,
    dimension: number = 1024,
    retainCleanup?: RetainStorageInitializationCleanup
): Promise<IChunkIndexDB> {
    if (shouldUseArkData()) {
        const { ChunkIndexDBArkdata } = await import('./chunk-index-db-arkdata.js');
        return new ChunkIndexDBArkdata(dbPath, dimension);
    }
    // native 档：LanceDB 为主（与 vector factory 同款）。
    // 线程池默认值在原生模块首次加载前设置，统一见 lance-maintenance-core 的 loadLanceSdk。
    if (!shouldUseWasm() && lancedbNativeAvailable()) {
        const { ChunkIndexDBLancedb } = await import('./chunk-index-db-lancedb.js');
        return new ChunkIndexDBLancedb(dbPath, dimension);
    }
    return createWithNativeSqliteFallback(
        async () => {
            const { ChunkIndexDB } = await import('./chunk-index-db.js');
            return new ChunkIndexDB(dbPath, dimension, retainCleanup);
        },
        async () => {
            const { ChunkIndexDBWasm } = await import('./chunk-index-db-wasm.js');
            return new ChunkIndexDBWasm(dbPath, dimension, retainCleanup);
        }
    );
}

export async function probeChunkIndexStore(dbPath: string): Promise<BaseIndexStoreProbeResult> {
    if (shouldUseArkData()) {
        const { probeChunkIndexStoreArkdata } = await import('./chunk-index-db-arkdata.js');
        return probeChunkIndexStoreArkdata(dbPath);
    }
    // LanceDB 目录形态优先探测（存在即用；缺失回退 sqlite/wasm 探测——两者可并存迁移）。
    // 原生包不可用的环境不认它；先看目录再判可用性，目录不存在时不必加载原生模块。
    if (!shouldUseWasm()) {
        if (fs.existsSync(lanceDirOf(dbPath)) && lancedbNativeAvailable()) {
            const { probeChunkIndexStoreLancedb } = await import('./chunk-index-db-lancedb.js');
            const lance = probeChunkIndexStoreLancedb(dbPath);
            if (lance !== 'missing') return lance;
        }
    }
    return createWithNativeSqliteFallback(
        async () => {
            const { probeChunkIndexStoreNative } = await import('./chunk-index-db.js');
            return probeChunkIndexStoreNative(dbPath);
        },
        async () => {
            const { probeChunkIndexStoreWasm } = await import('./chunk-index-db-wasm.js');
            return probeChunkIndexStoreWasm(dbPath);
        }
    );
}

export async function dropChunkIndexStore(dbPath: string): Promise<void> {
    assertWasmStoresUnlocked([dbPath]);
    // LanceDB 目录形态（存在即删；与 sqlite 文件不冲突）
    removePathIfExists(lanceDirOf(dbPath));
    if (shouldUseArkData()) {
        const { dropChunkIndexStoreArkdata } = await import('./chunk-index-db-arkdata.js');
        await dropChunkIndexStoreArkdata(dbPath);
        return;
    }
    removeSqliteStoreFiles(dbPath, [`${dbPath}.hnsw.json`]);
    removePathIfExists(`${toWasmDbPath(dbPath)}.hnsw.json`);
    // A previous attempt may already have removed the main file before failing on a sidecar.
    removeSqliteStoreFiles(toWasmDbPath(dbPath));
}
