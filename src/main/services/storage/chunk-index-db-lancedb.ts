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
 * LanceDB 分块向量索引后端（native 档）——智能文件系统正文表。
 *
 * 存储模型：单表（chunk_pk / item_id / chunk_id / chunk_text utf8 + repr FixedSizeList<f32, dim>）
 * ——与标题表（vector-index-db-lancedb.ts）分目录分表，维数可不同，不混存。
 *
 * 与标题表的接口差异及映射：
 *  - insertMany 为"只插不更"语义（已有 chunk_pk 忽略，返回新插入数）→ mergeInsert 只挂
 *    insert 分支（不配 whenMatchedUpdate）；新插入计数取提交返回的实际插入行数；
 *    同一批里重复的 chunk_pk 首条胜出、其余丢弃（引擎不去重：同一片里两条同主键会落两行，
 *    见 dedupeByPk）；
 *  - 删除按 item_id 级联（deleteByItemId / deleteManyByItemId）→ 谓词删除；
 *  - 查询随行返回 chunk_text 全文（不能沿用标题表"只取 id+距离"的优化）。
 *
 * 维护/磁盘安全/读写锁与标题表共用 lance-maintenance-core.ts（含跨实例同盘协调：
 * 两表维护 FIFO 互斥、错误码 INSUFFICIENT_DISK、写入前余量检查（计入本批与在途批次））。
 *
 * chunk 表行宽 = 向量 + 正文文本（默认按 3000B/行估 = 1000 字符 CJK），由构造参数
 * chunkTextAvgBytes 覆盖——分片、预算、需求估算全部以此为口径；分片受行数与字节
 * 双维度限制（先到先切），防长文本批次造出超大 fragment。
 *
 * 与标题表一样自包含：运行时仅依赖 @opendesk-community/lancedb / apache-arrow / node
 * 内置模块；两个外部包都在第一次打开表时才加载（见 getLanceSdk / arrow）。
 * （例外：drop-utils 的 removePathIfExists，它只用 node:fs，不带入其他运行时。）
 *
 * 本地化边界：本文件抛出的错误与返回的说明文字（维护结果的 skippedReason / error、
 * 警告的 message）都是诊断信息，只进日志；需要给用户看的文案由上层按 code 选择本地化资源。
 */
import fs from 'fs';
import { createRequire } from 'module';
import type { Schema as ArrowSchema } from 'apache-arrow';
import type { VectorQuery } from '@opendesk-community/lancedb';
import type { IChunkIndexDB, ChunkIndexRecord, ChunkSearchResult, ChunkSearchOptions } from './chunk-indexer.js';
import type { SemanticWriteAvailability } from './abstract-storage.js';
import type { BaseIndexStoreProbeResult } from './base-indexer.js';
import { removePathIfExists } from './drop-utils.js';
import { recordStorageCleanupFailure } from './platform.js';
import {
    LanceMaintenanceCore,
    QUERY_NPROBES,
    QUERY_REFINE,
    SESSION_INDEX_CACHE,
    SESSION_META_CACHE,
    dedupeByPk,
    getLanceSdk,
    lanceDirOf,
    probeLanceTable,
    readLanceStoredDim,
    retryOnStaleRead,
    verifyLanceTable,
    type LanceStoreVerification,
    type MaintenanceMode,
    type MaintenanceResult,
    type MaintenanceStatus,
    type MaintenanceStatusDetails,
    type MaintenanceStatusOptions,
    type MaintenanceStatusResult
} from './lance-maintenance-core.js';

// createRequire keeps resolution lazy — see base-index-db.ts for context.
const require = createRequire(import.meta.url);

/** apache-arrow 随 @opendesk-community/lancedb 一起安装（它的 peer 依赖），只在建表时用到 */
function arrow(): typeof import('apache-arrow') {
    return require('apache-arrow') as typeof import('apache-arrow');
}

const TABLE_NAME = 'chunks';
/** 单片提交的行数/字节双维度上限（先到先切；行数上限取核心 compactTargetRows） */
const CHUNK_BATCH_BYTES_CAP = 64 * 1024 * 1024;
/** SQL IN 谓词的分批大小（防超长 SQL） */
const IN_BATCH = 500;
/** chunk 正文文本的缺省行宽估算（≈1000 字符 CJK UTF-8；上层可按实测覆盖） */
const DEFAULT_CHUNK_TEXT_AVG_BYTES = 3000;

function sqlQuote(v: string): string {
    return `'${v.replace(/'/g, "''")}'`;
}

/** 构造选项（factory 透传） */
export interface LancedbChunkOptions {
    /** chunk 正文文本的平均字节数（行宽估算用；缺省 3000 = 1000 字符 CJK） */
    chunkTextAvgBytes?: number;
    /** 警告阈值覆盖（chunk 量级通常远大于标题表，建议上层按业务覆盖） */
    warnSuggestRows?: number;
    warnUrgeRows?: number;
    /** 迁移写入只顺序遍历旧库，无需保留向量索引和分片元数据缓存。 */
    migrationWriter?: boolean;
}

export class ChunkIndexDBLancedb implements IChunkIndexDB {
    readonly backend = 'lancedb' as const;

    private readonly lanceDir: string;
    private readonly dimension: number;
    private readonly migrationWriter: boolean;
    /** 行宽估算（向量 + 正文文本均长）——分片/预算/需求估算的统一口径 */
    private readonly rowBytes: number;
    private schema: ArrowSchema | null = null;
    private readyPromise: Promise<void> | null = null;
    private closed = false;
    /** 共享维护核心（与标题表同款；表句柄唯一持有者） */
    private readonly core: LanceMaintenanceCore;

    constructor(dbPath: string, dimension: number = 1024, opts?: LancedbChunkOptions) {
        this.dimension = dimension;
        this.migrationWriter = opts?.migrationWriter ?? false;
        this.lanceDir = lanceDirOf(dbPath);
        this.rowBytes = dimension * 4 + (opts?.chunkTextAvgBytes ?? DEFAULT_CHUNK_TEXT_AVG_BYTES);
        this.core = new LanceMaintenanceCore({
            dir: this.lanceDir,
            tableName: TABLE_NAME,
            dimension,
            rowBytes: this.rowBytes,
            warnSuggestRows: opts?.warnSuggestRows,
            warnUrgeRows: opts?.warnUrgeRows,
            // 迁移期间不自动回收旧版本（迁移留下的旧版本由迁移结束后第一次维护或回收处理）；
            // 平常实例用核心的缺省值
            cleanupEveryCommits: this.migrationWriter ? 0 : undefined
        });
    }

    // ─── 生命周期 ───

    private ensureReady(): Promise<void> {
        if (this.closed) throw new Error('ChunkIndexDBLancedb is closed');
        if (!this.readyPromise) {
            this.readyPromise = this.core
                .runExclusive(() => this.initInternal())
                .catch((err) => {
                    this.readyPromise = null;
                    throw err;
                });
        }
        return this.readyPromise;
    }

    private async initInternal(): Promise<void> {
        if (this.closed) throw new Error('ChunkIndexDBLancedb is closed');
        this.core.assertNoOpenHandles();
        fs.mkdirSync(this.lanceDir, { recursive: true });
        const { Session, connect, makeArrowTable } = getLanceSdk();
        const { Field, FixedSizeList, Float32, Schema, Utf8 } = arrow();
        const session = new Session(
            this.migrationWriter ? 0n : BigInt(SESSION_INDEX_CACHE),
            this.migrationWriter ? 0n : BigInt(SESSION_META_CACHE)
        );
        // readConsistencyInterval 0：每次查询读最新提交的版本（与 sqlite 行为一致）
        const db = await connect(this.lanceDir, { readConsistencyInterval: 0, session });

        // 先接管已打开的句柄，失败时按表、连接的顺序释放。
        this.core.attachConnection(session, db);
        try {
            if ((await db.tableNames()).includes(TABLE_NAME)) {
                if (this.migrationWriter) throw new Error('Migration requires a new LanceDB table: ' + TABLE_NAME);
                const table = await db.openTable(TABLE_NAME);
                this.core.attachTable(table);
                this.schema = (await table.schema()) as unknown as ArrowSchema;
            } else {
                this.schema = new Schema([
                    new Field('chunk_pk', new Utf8(), true),
                    new Field('item_id', new Utf8(), true),
                    new Field('chunk_id', new Utf8(), true),
                    new Field('chunk_text', new Utf8(), true),
                    new Field('repr', new FixedSizeList(this.dimension, new Field('item', new Float32(), true)), true)
                ]);
                this.core.attachTable(await db.createTable(TABLE_NAME, makeArrowTable([], { schema: this.schema })));
            }

            // 查询确认表可读；维度比较由索引器执行。
            await this.probeStoredDim();
        } catch (error) {
            try {
                await this.core.closeHandles();
            } catch (cleanupError) {
                recordStorageCleanupFailure(error, cleanupError);
            }
            throw error;
        }
    }

    private probeStoredDim(): Promise<number | null> {
        return readLanceStoredDim(this.core.getTable());
    }

    // ─── IChunkIndexDB：写入（只插不更；返回新插入数） ───

    /** 与 sqlite 版同款的前置维度校验（消息格式一致），写入前逐条检查 */
    private validateDimension(repr: Float32Array | number[]): void {
        if (repr.length !== this.dimension) {
            throw new Error(`Vector dimension mismatch: expected ${this.dimension}, got ${repr.length}`);
        }
    }

    /**
     * 批量插入 chunk 记录（sqlite 版语义：已有 chunk_pk 忽略，返回新插入数）。
     * 计数取自各片提交返回的实际插入行数（引擎在提交事务内计算，准确）。
     * 分片提交：行数 ≤ 核心 compactTargetRows 或字节 ≤ 64MB，先到先切（长文本批次
     * 不会造出超大 fragment，见核心分片说明）。
     */
    async insertMany(records: ChunkIndexRecord[]): Promise<number> {
        return this.writeRecords(records, 'insert');
    }

    async appendMigrationBatch(records: ChunkIndexRecord[]): Promise<void> {
        if (!this.migrationWriter) throw new Error('LanceDB append requires a migration writer');
        await this.writeRecords(records, 'append');
    }

    private async writeRecords(records: ChunkIndexRecord[], mode: 'insert' | 'append'): Promise<number> {
        if (records.length === 0) return 0;
        await this.ensureReady();
        for (const r of records) this.validateDimension(r.repr);
        return await this.writeRecordSlices(mode === 'append' ? records : dedupeByPk(records, (r) => r.chunk_pk), mode);
    }

    /**
     * 只插不更的 mergeInsert（不配更新分支：已存在主键不覆盖）+ 双维度分片，返回实际插入行数。
     * 普通写入须已按主键去重（见 writeRecords）。
     * 每片独立走"余量检查（锁外，可等待可自救）→ 写入互斥+共享锁内提交 → 出账"：
     * 在途账目按片登记/出账，且 chunk 片的门票用切片时的实际字节（正文文本主导行宽，
     * 实际值比构造时的均值估算更准）；即使均值参数配置失真，每片提交前都会重新确认余量。
     */
    private async writeRecordSlices(records: ChunkIndexRecord[], mode: 'insert' | 'append'): Promise<number> {
        let inserted = 0;
        for (const slice of this.sliceByRowsAndBytes(records)) {
            await this.core.admitWrite(slice.bytes);
            try {
                inserted += await this.core.withWriteCriticalSection(() =>
                    this.core.runShared(async () => {
                        if (mode === 'append') {
                            await this.core.appendMigrationSlice(this.toArrow(slice.rows), 'chunk_pk', slice.rows);
                            return slice.rows.length;
                        }
                        const t = this.core.getTable();
                        const result = await this.core.retryOnConflict(() =>
                            t.mergeInsert('chunk_pk').whenNotMatchedInsertAll().execute(this.toArrow(slice.rows))
                        );
                        if (result.numInsertedRows > 0) this.core.noteOwnCommit(); // 没有行变化时引擎不提交
                        return result.numInsertedRows;
                    })
                );
            } finally {
                this.core.finishWrite(slice.bytes);
            }
        }
        return inserted;
    }

    /** 行数 ≤ compactTargetRows 或累计字节 ≤ 64MB，先到先切；同时返回每片实际字节（供余量检查用） */
    private sliceByRowsAndBytes(records: ChunkIndexRecord[]): Array<{ rows: ChunkIndexRecord[]; bytes: number }> {
        const out: Array<{ rows: ChunkIndexRecord[]; bytes: number }> = [];
        let cur: ChunkIndexRecord[] = [];
        let bytes = 0;
        for (const r of records) {
            const est = this.dimension * 4 + Math.max(64, Buffer.byteLength(r.chunk_text ?? '', 'utf8'));
            if (cur.length > 0 && (cur.length >= this.core.compactTargetRows || bytes + est > CHUNK_BATCH_BYTES_CAP)) {
                out.push({ rows: cur, bytes });
                cur = [];
                bytes = 0;
            }
            cur.push(r);
            bytes += est;
        }
        if (cur.length > 0) out.push({ rows: cur, bytes });
        return out;
    }

    private toArrow(records: ChunkIndexRecord[]) {
        if (!this.schema) throw new Error('schema not initialized');
        return getLanceSdk().makeArrowTable(
            records.map((r) => ({
                chunk_pk: r.chunk_pk,
                item_id: r.item_id,
                chunk_id: r.chunk_id,
                chunk_text: r.chunk_text,
                repr: r.repr
            })),
            { schema: this.schema }
        );
    }

    // ─── IChunkIndexDB：按 item 级联删除 ───
    // sqlite 版语义：返回删除的 chunk 行数（逐对象行数之和）；提交返回的删除行数
    // 就是准确总和，无需删除前查询。

    // 与标题表同款走写入互斥：合并轮次在这个互斥内执行，删除若在合并提交前落地会让整轮合并作废
    async deleteByItemId(itemId: string): Promise<number> {
        await this.ensureReady();
        return this.core.withWriteCriticalSection(() =>
            this.core.runShared(async () => {
                const result = await this.core.retryOnConflict(() =>
                    this.core.getTable().delete(`item_id = ${sqlQuote(itemId)}`)
                );
                if (result.numDeletedRows > 0) this.core.noteOwnCommit();
                return result.numDeletedRows;
            })
        );
    }

    async deleteManyByItemId(itemIds: string[]): Promise<number> {
        if (itemIds.length === 0) return 0;
        await this.ensureReady();
        let total = 0;
        await this.core.withWriteCriticalSection(() =>
            (async () => {
                for (let i = 0; i < itemIds.length; i += IN_BATCH) {
                    const pred = `item_id IN (${itemIds
                        .slice(i, i + IN_BATCH)
                        .map(sqlQuote)
                        .join(',')})`;
                    total += await this.core.runShared(async () => {
                        const result = await this.core.retryOnConflict(() => this.core.getTable().delete(pred));
                        if (result.numDeletedRows > 0) this.core.noteOwnCommit();
                        return result.numDeletedRows;
                    });
                }
            })()
        );
        return total;
    }

    // ─── IChunkIndexDB：查询（随行返回 chunk_text 全文） ───

    async search(
        queryVector: Float32Array | number[],
        options?: ChunkSearchOptions,
        filterItemIds?: string[]
    ): Promise<ChunkSearchResult[]> {
        await this.ensureReady();
        return this.core.runShared(() =>
            retryOnStaleRead(
                () => this.searchInternal(queryVector, options, filterItemIds),
                () => {
                    this.core.maintainerMetrics.staleReadRetries++;
                }
            )
        );
    }

    private async searchInternal(
        queryVector: Float32Array | number[],
        options: ChunkSearchOptions | undefined,
        filterItemIds: string[] | undefined
    ): Promise<ChunkSearchResult[]> {
        const metric = options?.metric ?? 'cosine';
        let distanceType: 'cosine' | 'l2';
        switch (metric) {
            case 'cosine':
            case 'dot_product': // 归一化口径下等价，与 sqlite 版行为一致
                distanceType = 'cosine';
                break;
            case 'euclidean':
                distanceType = 'l2';
                break;
            case 'manhattan':
                throw new Error('LanceDB chunk backend does not support metric: manhattan');
            default:
                throw new Error(`LanceDB chunk backend does not support metric: ${metric}`);
        }

        const qv = queryVector instanceof Float32Array ? queryVector : new Float32Array(queryVector);
        if (qv.length !== this.dimension) {
            const err = new Error(`Vector dimension mismatch: expected ${this.dimension}, got ${qv.length}`);
            err.name = 'DimMismatchError';
            throw err;
        }

        const t = this.core.getTable();
        let q: VectorQuery = t.search(qv) as VectorQuery;
        q = q
            .column('repr')
            .distanceType(distanceType)
            .limit(options?.topK || 10);
        if (filterItemIds && filterItemIds.length > 0) {
            // 全部候选必须合成一条谓词：分批后用 OR 连接（引擎的多次 where() 调用
            // 是 AND 语义，不能分批传），任意长度候选都完整生效
            const batches: string[] = [];
            for (let i = 0; i < filterItemIds.length; i += IN_BATCH) {
                batches.push(
                    `item_id IN (${filterItemIds
                        .slice(i, i + IN_BATCH)
                        .map(sqlQuote)
                        .join(',')})`
                );
            }
            q = q.where(batches.join(' OR '));
        }
        q = q.nprobes(QUERY_NPROBES).refineFactor(QUERY_REFINE);
        // 正文表接口要求随行返回 chunk_text（不可沿用标题表"只取 id+距离"的优化）
        q = q.select(['item_id', 'chunk_id', 'chunk_text', '_distance']);
        const rows = (await q.toArray()) as Array<{
            item_id: string;
            chunk_id: string;
            chunk_text: string;
            _distance: number;
        }>;
        const results: ChunkSearchResult[] = rows.map((row) => {
            // 引擎的 euclidean 查询返回的是距离的平方，开方后与 sqlite 版口径一致
            const distance = distanceType === 'l2' ? Math.sqrt(row._distance) : row._distance;
            const similarity = distanceType === 'l2' ? 1 / (1 + distance) : Math.max(0, Math.min(1, 1 - distance / 2));
            return { item_id: row.item_id, chunk_id: row.chunk_id, chunk_text: row.chunk_text, similarity, distance };
        });
        const threshold = options?.threshold;
        return threshold !== undefined ? results.filter((r) => r.similarity >= threshold) : results;
    }

    // ─── IChunkIndexDB：元数据 ───

    async existingItemIds(ids: string[]): Promise<Set<string>> {
        if (ids.length === 0) return new Set();
        await this.ensureReady();
        const out = new Set<string>();
        await this.core.runShared(() =>
            retryOnStaleRead(async () => {
                const t = this.core.getTable();
                for (let i = 0; i < ids.length; i += IN_BATCH) {
                    const pred = `item_id IN (${ids
                        .slice(i, i + IN_BATCH)
                        .map(sqlQuote)
                        .join(',')})`;
                    const rows = (await t.query().select(['item_id']).where(pred).toArray()) as Array<{
                        item_id: string;
                    }>;
                    for (const r of rows) out.add(r.item_id);
                }
            })
        );
        return out;
    }

    async count(): Promise<number> {
        await this.ensureReady();
        return this.core.runShared(() =>
            retryOnStaleRead(
                () => this.core.getTable().countRows(),
                () => {
                    this.core.maintainerMetrics.staleReadRetries++;
                }
            )
        );
    }

    async clear(): Promise<number> {
        await this.ensureReady();
        const n = await this.core.withWriteCriticalSection(() =>
            this.core.runShared(async () => {
                const t = this.core.getTable();
                const before = await t.countRows();
                if (before > 0) {
                    const result = await this.core.retryOnConflict(() => t.delete('chunk_pk IS NOT NULL'));
                    if (result.numDeletedRows > 0) this.core.noteOwnCommit();
                }
                return before;
            })
        );
        // 与标题表同款零写回收路径（失败不阻塞，残留由下次维护清理）。
        // 收尾在本表队列里执行：本表有维护在途时等它结束，期间触发的维护排在后面（见核心的 cleanupAfterClear）。
        try {
            await this.core.cleanupAfterClear();
        } catch (err) {
            this.core.maintainerMetrics.lastError = `clear cleanup skipped: ${String(err)}`;
        }
        return n;
    }

    getDimension(): number {
        return this.dimension;
    }

    async getStoredDim(): Promise<number | null> {
        await this.ensureReady();
        return this.core.runShared(async () => this.probeStoredDim());
    }

    async getWriteState(): Promise<SemanticWriteAvailability> {
        return this.core.getWriteState();
    }

    // ─── 关闭与清理 ───

    close(): Promise<void> {
        return this.closeAsync();
    }

    private async closeAsync(): Promise<void> {
        // 先标记关闭：之后进来的调用在 ensureReady 处被拒，不会再发起一轮初始化。
        // 初始化进行中时要等它结束——否则它完成后挂上的连接没人关（Windows 上文件被进程持有，会挡住删目录）
        this.closed = true;
        const ready = this.readyPromise;
        if (ready) await ready.catch(() => undefined);
        await this.waitIdle();
        await this.core.runExclusive(() => this.closeInternal());
    }

    private async closeInternal(): Promise<void> {
        this.closed = true;
        await this.core.closeHandles();
    }

    async dropStorage(): Promise<void> {
        await this.closeAsync();
        await removePathIfExists(this.lanceDir);
    }

    // ─── 维护接口（转发共享核心；与标题表同盘互斥、错误码语义一致） ───

    async triggerMaintenance(mode?: MaintenanceMode): Promise<MaintenanceResult> {
        await this.ensureReady();
        return this.core.triggerMaintenance(mode);
    }

    getMaintenanceStatus(opts?: { only?: undefined }): Promise<MaintenanceStatus>;
    getMaintenanceStatus<Only extends keyof MaintenanceStatusDetails>(opts: {
        only: Only;
    }): Promise<MaintenanceStatusDetails[Only]>;
    getMaintenanceStatus(opts?: MaintenanceStatusOptions): Promise<MaintenanceStatusResult>;
    async getMaintenanceStatus(opts?: MaintenanceStatusOptions): Promise<MaintenanceStatusResult> {
        await this.ensureReady();
        // 在共享通道内探测：不与维护收尾的"关旧句柄、开新句柄"交错；跨进程的文件清理靠重试
        return this.core.runShared(() =>
            retryOnStaleRead(
                () => this.core.getMaintenanceStatus(opts),
                () => {
                    this.core.maintainerMetrics.staleReadRetries++;
                }
            )
        );
    }

    get isMaintaining(): boolean {
        return this.core.isMaintaining;
    }

    async waitIdle(): Promise<void> {
        await this.core.waitIdle();
    }

    get maintainerMetrics(): LanceMaintenanceCore['maintainerMetrics'] {
        return this.core.maintainerMetrics;
    }
}

export function probeChunkIndexStoreLancedb(dbPath: string): Promise<BaseIndexStoreProbeResult> {
    return probeLanceTable(dbPath, TABLE_NAME);
}

export function verifyChunkIndexStoreLancedb(dbPath: string): Promise<LanceStoreVerification | null> {
    return verifyLanceTable(dbPath, TABLE_NAME);
}
