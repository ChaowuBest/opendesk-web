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

/**
 * VectorIndexDB 工厂：根据平台动态加载 ArkData / WASM / Node 原生实现。
 *
 * native 档（非 openharmony / 非 win-arm64）：默认 LanceDB 后端
 * （vector-index-db-lancedb.ts，macOS / win-x64 / linux 统一）。
 * 原生包不可用时（主包未安装，或本平台没有分发二进制——如 opendesk-cli 在鸿蒙、linux x64）
 * 走旧 sqlite-vec 实现（含 wasm 降级链），与引入 LanceDB 之前的行为一致。
 * forceBackend:'sqlite' 强制走旧实现（迁移回退路径）；forceBackend:'lancedb' 不回落，
 * 原生包缺失直接报错（测试/迁移需要确定路径）。
 */
import type { IVectorIndexDB } from './vector-indexer.js';
import type { BaseIndexStoreProbeResult } from './base-indexer.js';
import { createWithNativeSqliteFallback, preferredSemanticBackend, shouldUseArkData } from './platform.js';
import type { RetainStorageInitializationCleanup } from './platform.js';
import { assertWasmStoresUnlocked, removePathIfExists, removeSqliteStoreFiles } from './drop-utils.js';
import { toWasmDbPath } from './wasm-path.js';

export interface CreateVectorIndexDBOptions {
    /** 显式选择 native 档实现（测试/迁移用；缺省为 'lancedb'，原生包不可用时回落 sqlite 链路） */
    forceBackend?: 'lancedb' | 'sqlite';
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
    const backend = preferredSemanticBackend();
    if (backend === 'arkdata') {
        const { VectorIndexDBArkdata } = await import('./vector-index-db-arkdata.js');
        return new VectorIndexDBArkdata(dbPath, dimension);
    }
    if (backend === 'wasm') {
        const { VectorIndexDBWasm } = await import('./vector-index-db-wasm.js');
        return new VectorIndexDBWasm(dbPath, dimension, retainCleanup);
    }
    // native 档：LanceDB 为主。原生包不可用的环境不走本分支，回落到下方的 sqlite/wasm 链路
    // （显式 forceBackend:'lancedb' 除外——缺依赖直接报错，测试需要确定路径）；
    // 原生包已安装却加载失败（缺系统库等）同样直接抛错，不静默降级。
    // 线程池默认值在原生模块首次加载前设置，统一见 lance-maintenance-core 的 loadLanceSdk。
    const forced = options?.forceBackend;
    if (forced === 'lancedb' || (forced !== 'sqlite' && backend === 'lancedb')) {
        const { VectorIndexDBLancedb } = await import('./vector-index-db-lancedb.js');
        return new VectorIndexDBLancedb(dbPath, dimension, {
            warnSuggestRows: options?.warnSuggestRows,
            warnUrgeRows: options?.warnUrgeRows
        });
    }
    return createWithNativeSqliteFallback(
        async () => {
            const { VectorIndexDB } = await import('./vector-index-db.js');
            return new VectorIndexDB(dbPath, dimension, retainCleanup);
        },
        async () => {
            const { VectorIndexDBWasm } = await import('./vector-index-db-wasm.js');
            return new VectorIndexDBWasm(dbPath, dimension, retainCleanup);
        }
    );
}

export async function probeVectorIndexStore(dbPath: string): Promise<BaseIndexStoreProbeResult> {
    const backend = preferredSemanticBackend();
    if (backend === 'arkdata') {
        const { probeVectorIndexStoreArkdata } = await import('./vector-index-db-arkdata.js');
        return probeVectorIndexStoreArkdata(dbPath);
    }
    if (backend === 'lancedb') {
        const { probeVectorIndexStoreLancedb } = await import('./vector-index-db-lancedb.js');
        return probeVectorIndexStoreLancedb(dbPath);
    }
    if (backend === 'wasm') {
        const { probeVectorIndexStoreWasm } = await import('./vector-index-db-wasm.js');
        return probeVectorIndexStoreWasm(dbPath);
    }
    return createWithNativeSqliteFallback(
        async () => {
            const { probeVectorIndexStoreNative } = await import('./vector-index-db.js');
            return probeVectorIndexStoreNative(dbPath);
        },
        async () => {
            const { probeVectorIndexStoreWasm } = await import('./vector-index-db-wasm.js');
            return probeVectorIndexStoreWasm(dbPath);
        }
    );
}

export async function dropVectorIndexStore(dbPath: string): Promise<void> {
    assertWasmStoresUnlocked([dbPath]);
    if (shouldUseArkData()) {
        const { dropVectorIndexStoreArkdata } = await import('./vector-index-db-arkdata.js');
        await dropVectorIndexStoreArkdata(dbPath);
        return;
    }
    // LanceDB 目录与旧 sqlite 文件族一并清理（迁移过渡期两者可能共存）
    const { lanceDirOf } = await import('./vector-index-db-lancedb.js');
    removePathIfExists(lanceDirOf(dbPath));
    removeSqliteStoreFiles(dbPath, [`${dbPath}.hnsw.json`]);
    removePathIfExists(`${toWasmDbPath(dbPath)}.hnsw.json`);
    // A previous attempt may already have removed the main file before failing on a sidecar.
    removeSqliteStoreFiles(toWasmDbPath(dbPath));
}
