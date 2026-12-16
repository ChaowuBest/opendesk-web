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
 * LanceDB 向量索引后端（native 档）——标题/概要向量表。
 *
 * 存储模型：单表（vector_id / item_id / item_type utf8 + repr FixedSizeList<f32, dim>），
 * cosine 距离，similarity = 1 - distance/2（与 sqlite-vec 版口径一致）。
 *
 * 架构：schema 与 CRUD 映射在本文件；维护引擎/磁盘安全三防线/读写锁/观测指标
 * 全部在 lance-maintenance-core.ts（与 chunk 正文表共用，行为一致）。
 * 表句柄统一经 core.getTable() 获取（维护收尾的受控 reopen 会换新句柄，后端不持有副本）。
 *
 * 向业务层开放三个入口（详见 IVectorIndexDB 可选方法）：
 *   - triggerMaintenance()：手动执行一次完整维护；余量不足时先自动零写回收复查一次，
 *     仍不足则直接返回 code='INSUFFICIENT_DISK'（不降级执行）；
 *   - getMaintenanceStatus()：只读探测当前状态（neededBytes/tier/未索引行数/警告）；
 *   - getWriteState()：恒为可写。本后端没有长期的容量上限；磁盘暂时不足由写入准入处理
 *     （等待、自救，仍不足抛 DiskFullError），不通过"不可写"上报。
 *
 * 自包含约束：运行时仅依赖 @opendesk-community/lancedb / apache-arrow / node 内置模块，
 * 不引入 platform.js / logger 等 OpenDesk 运行时，保证可被评测框架独立加载
 * （例外：drop-utils 的 removePathIfExists，它只用 node:fs，不带入其他运行时）。
 * 两个外部包都在第一次打开表时才加载（见 getLanceSdk / arrow）：探测函数只读文件系统，
 * 未随安装分发原生包的环境也会加载本模块，不能在模块顶层触发原生模块加载。
 * 类型与错误从核心模块再导出，上层既有 import 路径与名称不变。
 *
 * 本地化边界：本文件抛出的错误与返回的说明文字（维护结果的 skippedReason / error、
 * 警告的 message）都是诊断信息，只进日志；需要给用户看的文案由上层按 code 选择本地化资源。
 */
import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import type { Schema as ArrowSchema } from 'apache-arrow';
import type { Connection, Table, VectorQuery } from '@opendesk-community/lancedb';
import type {
    IVectorIndexDB,
    VectorIndexRecord,
    VectorSearchOptions,
    VectorSearchResult,
    VectorMetaCondition
} from './vector-indexer.js';
import type { SemanticWriteAvailability } from './abstract-storage.js';
import type { BaseIndexStoreProbeResult } from './base-indexer.js';
import { removePathIfExists } from './drop-utils.js';
import {
    LanceMaintenanceCore,
    QUERY_NPROBES,
    QUERY_REFINE,
    SESSION_INDEX_CACHE,
    SESSION_META_CACHE,
    COMPACT_DEAD_THRESHOLD,
    dedupeByPk,
    getLanceSdk,
    lanceDirOf,
    retryOnStaleRead,
    type MaintenanceResult,
    type MaintenanceStatus
} from './lance-maintenance-core.js';

// createRequire keeps resolution lazy — see base-index-db.ts for context.
const require = createRequire(import.meta.url);

/** apache-arrow 随 @opendesk-community/lancedb 一起安装（它的 peer 依赖），只在建表时用到 */
function arrow(): typeof import('apache-arrow') {
    return require('apache-arrow') as typeof import('apache-arrow');
}

// 再导出：上层自本文件的既有 import（类型/错误/工具）零变化
export { DiskFullError, lanceDirOf } from './lance-maintenance-core.js';
export type { MaintenanceResult, MaintenanceStatus, MaintenanceWarning } from './lance-maintenance-core.js';

const TABLE_NAME = 'vectors';
/** SQL IN 谓词的分批大小（防超长 SQL；查询与删除共用） */
const IN_BATCH = 500;

function sqlQuote(v: string): string {
    return `'${v.replace(/'/g, "''")}'`;
}

/**
 * 把 searchMeta 的条件拆成若干组，每组拼出的 SQL 长度都有界：值超过一批的 IN 条件按 IN_BATCH 拆批，
 * 多个 IN 条件时各批两两组合（条件之间是 AND，拆批后的并集与原谓词等价）。调用方对各组结果取并集。
 * 没有超长列表时只有一组，就是原条件。
 */
function metaConditionBatches(conditions?: VectorMetaCondition[]): VectorMetaCondition[][] {
    let combos: VectorMetaCondition[][] = [[]];
    for (const c of conditions ?? []) {
        const vals = c.operator === 'in' ? (Array.isArray(c.value) ? c.value : [c.value]) : null;
        const parts: Array<string | string[]> = vals ? chunkArray(vals, IN_BATCH) : [c.value];
        combos = combos.flatMap((combo) =>
            parts.map((part) => [...combo, { field: c.field, operator: c.operator, value: part }])
        );
    }
    return combos;
}

function chunkArray<T>(items: T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
}

/** 构造选项（factory 透传） */
export interface LancedbBackendOptions {
    /** 警告阈值覆盖（评测/冒烟用；缺省 100k/300k。终版维护触发权归上层，引擎只提醒） */
    warnSuggestRows?: number;
    warnUrgeRows?: number;
}

export class VectorIndexDBLancedb implements IVectorIndexDB {
    readonly backend = 'lancedb' as const;

    private readonly dbPath: string;
    private readonly lanceDir: string;
    private readonly dimension: number;
    /** 行宽估算（标题表：向量 + 三个短 id 列） */
    private readonly rowBytes: number;
    private schema: ArrowSchema | null = null;
    private readyPromise: Promise<void> | null = null;
    private closed = false;
    /** 共享维护核心（维护引擎/读写锁/观测；表句柄的唯一持有者） */
    private readonly core: LanceMaintenanceCore;

    constructor(dbPath: string, dimension: number = 1024, opts?: LancedbBackendOptions) {
        this.dbPath = dbPath;
        this.dimension = dimension;
        this.lanceDir = lanceDirOf(dbPath);
        this.rowBytes = dimension * 4 + 64;
        this.core = new LanceMaintenanceCore({
            dir: this.lanceDir,
            tableName: TABLE_NAME,
            dimension,
            rowBytes: this.rowBytes,
            warnSuggestRows: opts?.warnSuggestRows,
            warnUrgeRows: opts?.warnUrgeRows
        });
    }

    // ─── 生命周期 ───

    /** 惰性初始化：connect + 建表/打开 + 维度探测。启动时不做任何自动维护（触发权归上层）。 */
    private ensureReady(): Promise<void> {
        if (this.closed) throw new Error('VectorIndexDBLancedb is closed');
        if (!this.readyPromise) {
            this.readyPromise = this.initInternal().catch((err) => {
                this.readyPromise = null; // 失败允许重试
                throw err;
            });
        }
        return this.readyPromise;
    }

    private async initInternal(): Promise<void> {
        fs.mkdirSync(this.lanceDir, { recursive: true });
        const { Session, connect, makeArrowTable } = getLanceSdk();
        const { Field, FixedSizeList, Float32, Schema, Utf8 } = arrow();
        const session = new Session(BigInt(SESSION_INDEX_CACHE), BigInt(SESSION_META_CACHE));
        // readConsistencyInterval 0：每次查询读最新提交的版本（与 sqlite 行为一致）；
        // 缺省会在数秒内沿用打开时的旧版本，其他进程/实例提交的变更对本连接不可见
        const db: Connection = await connect(this.lanceDir, { readConsistencyInterval: 0 }, session);

        // 连接建立后的任何一步失败都先关闭连接再抛错，否则每次重试都会泄漏一个
        // 未关闭的连接（Windows 上文件被进程持有时无法删除目录，阻碍重建流程）
        try {
            const hasTable = (await db.tableNames()).includes(TABLE_NAME);
            if (!hasTable) {
                this.schema = new Schema([
                    new Field('vector_id', new Utf8(), true),
                    new Field('item_id', new Utf8(), true),
                    new Field('item_type', new Utf8(), true),
                    new Field('repr', new FixedSizeList(this.dimension, new Field('item', new Float32(), true)), true)
                ]);
                // 空表 + 显式 schema 建表，杜绝按块写入的类型推断漂移
                await db.createTable(TABLE_NAME, makeArrowTable([], { schema: this.schema }));
            }
            const table: Table = await db.openTable(TABLE_NAME);
            if (!this.schema) {
                this.schema = (await table.schema()) as unknown as ArrowSchema;
            }
            this.core.attach(session, db, table);
        } catch (err) {
            try {
                db.close();
            } catch {
                // 关闭失败不掩盖原错误
            }
            throw err;
        }

        // 维度探测仅记录实际维度供 getStoredDim 返回（与 sqlite 版一致：打开时不因
        // 维度不一致报错，由上层 VectorIndexer 比较 getStoredDim 与配置，不一致时抛
        // 项目定义的 DimMismatchError 进入恢复流程）
        await this.probeStoredDim();
    }

    /** 从已有表读 repr 维度；空表返回 null */
    private async probeStoredDim(): Promise<number | null> {
        try {
            const rows = (await this.core.getTable().query().select(['repr']).limit(1).toArray()) as Array<{
                repr: { length?: number } | ArrayLike<unknown> | null;
            }>;
            const v = rows[0]?.repr;
            if (v == null) return null;
            const len = (v as { length?: number }).length;
            return typeof len === 'number' && len > 0 ? len : null;
        } catch {
            return null;
        }
    }

    /** 与 sqlite 版同款的前置维度校验（消息格式一致），写入前逐条检查 */
    private validateDimension(repr: Float32Array | number[]): void {
        if (repr.length !== this.dimension) {
            throw new Error(`Vector dimension mismatch: expected ${this.dimension}, got ${repr.length}`);
        }
    }

    // ─── IVectorIndexDB：写入路径 ───
    // 三种批量写入与 sqlite 版语义一致，返回值取自各次提交返回的实际处理行数：
    //   insertMany：已存在的行保留旧数据不动，只插入新行，返回新插入行数；
    //   updateMany：只更新已存在的行，不存在的跳过，返回更新行数；
    //   upsertMany：已存在整行替换、不存在插入，返回处理行数（全部）。
    // 单条 insert 与 sqlite 版一致为覆盖写（INSERT OR REPLACE），恒返回 true。
    // 同一批里出现重复主键时首条胜出、其余丢弃（与 sqlite 版一致，见 dedupeByPk）。

    /** 单条插入（与 sqlite 版一致：覆盖写，已存在则替换） */
    async insert(record: VectorIndexRecord): Promise<boolean> {
        await this.writeRecords([record], 'upsert');
        return true;
    }

    /** 批量插入：已存在的行不动，只插入新行；返回实际新插入的行数 */
    async insertMany(records: VectorIndexRecord[]): Promise<number> {
        return this.writeRecords(records, 'insert');
    }

    /** 单条覆盖写：已存在则替换，不存在则插入 */
    async upsert(record: VectorIndexRecord): Promise<boolean> {
        return (await this.upsertMany([record])) === 1;
    }

    /** 批量覆盖写：已存在整行替换，不存在插入；返回实际处理的行数 */
    async upsertMany(records: VectorIndexRecord[]): Promise<number> {
        return this.writeRecords(records, 'upsert');
    }

    /** 批量更新：只更新已存在的行，不存在的跳过；返回实际更新的行数 */
    async updateMany(records: VectorIndexRecord[]): Promise<number> {
        return this.writeRecords(records, 'update');
    }

    /**
     * 三种写入的公共外壳：前置维度校验 → 按主键去重（对整批，在分片之前）→ 分片提交
     * （见 mergeInsertRecords）。返回值按去重后的记录计，与 sqlite 版一致。
     */
    private async writeRecords(records: VectorIndexRecord[], mode: 'insert' | 'update' | 'upsert'): Promise<number> {
        if (records.length === 0) return 0;
        await this.ensureReady();
        for (const r of records) this.validateDimension(r.repr);
        return await this.mergeInsertRecords(
            dedupeByPk(records, (r) => r.vector_id),
            mode
        );
    }

    /**
     * 分片提交 mergeInsert，按 mode 配置分支：
     *   insert：只配"不存在则插入"——已存在主键被忽略，不会覆盖旧数据；
     *   update：只配"已存在则更新"——不存在的行跳过，不产生新行；
     *   upsert：两者都配。
     * 入参须已按主键去重（见 writeRecords）：引擎不去重，同一片里两条同主键，insert 会落两行，
     * 配了更新分支则整片报错。
     * 分片提交：每片不超过合并目标行数（核心 compactTargetRows）。两条理由：
     *   ① 引擎的 mergeInsert 写入路径用默认参数（单文件上限 100 万行），不分片会造出
     *      超过 2GB、compaction 因字节预算无法回收的大数据块；
     *   ② 分片大小等于合并目标行数：太小则新块下次维护就被重写（写放大），
     *      太大则可能超过单文件上限。
     * 每片独立走"余量检查（锁外，可等待可自救）→ 写入互斥+共享锁内提交单片 → 出账"：
     *   - 片前余量检查在锁之外（与批级同一原则）：余量不足时等待/自救期间不持任何锁，
     *     自救的排他窗口才能执行；
     *   - 在途账目按片登记/出账（而非整批一次）：每片门票只计入本片估算，
     *     避免已写部分扣减余量后又按整批估算重复计入门槛；
     *   - 即使行宽估算与实际严重偏离（门票严重低估），每片提交前都会重新确认余量，
     *     大批量最多写到地板处暂停，不会把磁盘写穿。
     * 各片提交返回实际插入/更新行数（由引擎在提交事务内计算），求和即为准确返回值。
     */
    private async mergeInsertRecords(
        records: VectorIndexRecord[],
        mode: 'insert' | 'update' | 'upsert'
    ): Promise<number> {
        let handled = 0;
        for (let i = 0; i < records.length; i += this.core.compactTargetRows) {
            const chunk = records.slice(i, i + this.core.compactTargetRows);
            const sliceBytes = chunk.length * this.rowBytes;
            await this.core.admitWrite(sliceBytes);
            try {
                handled += await this.core.withWriteCriticalSection(() =>
                    this.core.runShared(async () => {
                        const t = this.core.getTable();
                        // 注意：各配置方法返回新的 builder（非原地修改），必须接住返回值
                        let builder = t.mergeInsert('vector_id');
                        if (mode !== 'insert') builder = builder.whenMatchedUpdateAll();
                        if (mode !== 'update') builder = builder.whenNotMatchedInsertAll();
                        const result = await this.core.retryOnConflict(() => builder.execute(this.toArrow(chunk)));
                        const changed = result.numInsertedRows + result.numUpdatedRows;
                        if (changed > 0) this.core.noteOwnCommit(); // 没有行变化时引擎不提交
                        return changed;
                    })
                );
            } finally {
                this.core.finishWrite(sliceBytes);
            }
        }
        return handled;
    }

    private toArrow(records: VectorIndexRecord[]) {
        if (!this.schema) throw new Error('schema not initialized');
        return getLanceSdk().makeArrowTable(
            records.map((r) => ({
                vector_id: r.vector_id,
                item_id: r.item_id,
                item_type: r.item_type,
                repr: r.repr
            })),
            { schema: this.schema }
        );
    }

    // ─── IVectorIndexDB：删除 ───

    /** 删除单个对象的全部向量（一个对象可有文件名/标题多条）；是否真删到了行由提交返回值判断。
     *  与批量删除一样走写入互斥：合并轮次在这个互斥内执行，删除若在合并提交前落地会让整轮合并作废 */
    async delete(itemId: string): Promise<boolean> {
        await this.ensureReady();
        return this.core.withWriteCriticalSection(() =>
            this.core.runShared(async () => {
                const result = await this.core.retryOnConflict(() =>
                    this.core.getTable().delete(`item_id = ${sqlQuote(itemId)}`)
                );
                if (result.numDeletedRows > 0) this.core.noteOwnCommit();
                return result.numDeletedRows > 0;
            })
        );
    }

    /**
     * 批量删除（与 sqlite 版语义一致）：删掉这些对象的全部向量，返回实际删到的
     * 对象个数——一个对象多条向量只计 1，不存在的对象不计，重复调用返回 0。
     *
     * 实现：写入互斥内"分批查询存在的对象 → 分批谓词删除"（查询与删除都按 IN_BATCH 拆批，
     * 大目录不会拼出超长 SQL）。
     * 各批提交返回的删除行数之和与查询的预期行数相等时，对象计数准确；不相等说明查询与
     * 提交之间有本进程之外的写入（指标 deleteCountMismatches 计数，正常恒 0），
     * 此时按查询结果尽力返回——数据本身不受影响，删除按提交时刻的真实状态执行。
     */
    async deleteMany(itemIds: string[]): Promise<number> {
        if (itemIds.length === 0) return 0;
        await this.ensureReady();
        return this.core.withWriteCriticalSection(() =>
            this.core.runShared(async () => {
                const t = this.core.getTable();
                // 分批查询命中的对象（去重）与预期删除行数
                const found = new Set<string>();
                let expectedRows = 0;
                for (let i = 0; i < itemIds.length; i += IN_BATCH) {
                    const pred = `item_id IN (${itemIds
                        .slice(i, i + IN_BATCH)
                        .map(sqlQuote)
                        .join(',')})`;
                    const rows = (await t.query().select(['item_id']).where(pred).toArray()) as Array<{
                        item_id: string;
                    }>;
                    for (const r of rows) {
                        found.add(r.item_id);
                        expectedRows++;
                    }
                }
                if (found.size === 0) return 0;
                // 命中的对象同样分批删除：每批独立提交，行数累加
                const foundList = [...found];
                let deletedRows = 0;
                for (let i = 0; i < foundList.length; i += IN_BATCH) {
                    const pred = `item_id IN (${foundList
                        .slice(i, i + IN_BATCH)
                        .map(sqlQuote)
                        .join(',')})`;
                    const result = await this.core.retryOnConflict(() => t.delete(pred));
                    if (result.numDeletedRows > 0) this.core.noteOwnCommit();
                    deletedRows += result.numDeletedRows;
                }
                if (deletedRows !== expectedRows) {
                    this.core.maintainerMetrics.deleteCountMismatches++;
                }
                return found.size;
            })
        );
    }

    // ─── IVectorIndexDB：查询（共享通道，rebuild/prune/reopen 全程可用） ───

    async search(
        queryVector: Float32Array | number[],
        options?: VectorSearchOptions,
        filterItemIds?: string[]
    ): Promise<VectorSearchResult[]> {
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
        options: VectorSearchOptions | undefined,
        filterItemIds: string[] | undefined
    ): Promise<VectorSearchResult[]> {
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
                throw new Error('LanceDB backend does not support metric: manhattan');
            default:
                throw new Error(`LanceDB backend does not support metric: ${metric}`);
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
            .limit(options?.topK || 100);
        // 与 sqlite 版一致：按列名过滤（item_type 即向量来源字段），先过滤再取前 K，
        // 与候选文件 ID 过滤同时生效
        const columnName = options?.columnName || '';
        const predicates: string[] = [`item_type = ${sqlQuote(columnName)}`];
        if (filterItemIds && filterItemIds.length > 0) {
            // 与正文库同款：分批 IN 用 OR 连接成一条谓词（多次 where() 是 AND 语义），
            // 大目录候选（数万 ID）不会因单条 SQL 过长而失败或变慢
            const batches: string[] = [];
            for (let i = 0; i < filterItemIds.length; i += IN_BATCH) {
                batches.push(
                    `item_id IN (${filterItemIds
                        .slice(i, i + IN_BATCH)
                        .map(sqlQuote)
                        .join(',')})`
                );
            }
            predicates.push(`(${batches.join(' OR ')})`);
        }
        q = q.where(predicates.join(' AND '));
        // 检索参数仅作用于已索引部分；未索引区由引擎自动 flat 扫描合并
        q = q.nprobes(QUERY_NPROBES).refineFactor(QUERY_REFINE);
        // 只取 id + 距离，避免 topK 行全向量回传（4096 维）
        q = q.select(['item_id', 'item_type', 'vector_id', '_distance']);
        const rows = (await q.toArray()) as Array<{
            item_id: string;
            item_type: string;
            vector_id: string;
            _distance: number;
        }>;
        const results: VectorSearchResult[] = rows.map((row) => {
            // 引擎的 euclidean 查询返回的是距离的平方，开方后与 sqlite 版口径一致
            const distance = distanceType === 'l2' ? Math.sqrt(row._distance) : row._distance;
            const similarity = distanceType === 'l2' ? 1 / (1 + distance) : Math.max(0, Math.min(1, 1 - distance / 2));
            return { item_id: row.item_id, item_type: row.item_type, similarity, distance };
        });
        const threshold = options?.threshold;
        return threshold !== undefined ? results.filter((r) => r.similarity >= threshold) : results;
    }

    // ─── IVectorIndexDB：元数据 ───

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

    async exists(itemId: string): Promise<boolean> {
        await this.ensureReady();
        return this.core.runShared(() =>
            retryOnStaleRead(
                async () => (await this.core.getTable().countRows(`item_id = ${sqlQuote(itemId)}`)) > 0,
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
                    const result = await this.core.retryOnConflict(() => t.delete('vector_id IS NOT NULL'));
                    if (result.numDeletedRows > 0) this.core.noteOwnCommit();
                }
                return before;
            })
        );
        // 全删后所有数据块整块"全死"：合并阶段会把它们直接从表中摘除（零数据写入），
        // 随后一次物理回收删掉数据文件与旧索引——磁盘回到近空表状态。
        // 失败仅记录不阻塞返回：残留文件由下次任意维护/回收顺带清理（引擎多版本，无损坏风险）。
        try {
            await this.core.runExclusive(async () => {
                const t = this.core.maintenanceApi();
                // 合并会写数据文件：与维护流程一样登记为引擎写入（withEngineWrite），
                // 期间任何回收都不删未提交的文件
                const cm = await this.core.withEngineWrite(() =>
                    t.compactFiles({
                        targetRowsPerFragment: this.core.compactTargetRows,
                        materializeDeletions: true,
                        materializeDeletionsThreshold: COMPACT_DEAD_THRESHOLD
                    })
                );
                // 摘掉了整块全死的数据块才会提交新版本
                if (cm.fragmentsAdded !== 0 || cm.fragmentsRemoved !== 0 || cm.filesRemoved !== 0)
                    this.core.noteOwnCommit();
                // 与核心的清理一致：能否删未验证文件由核心判断（引擎重写在途、或最近有其他进程提交时都不删）
                const st = await t.cleanupOldVersions({
                    beforeTimestampMs: Date.now(),
                    deleteUnverified: await this.core.canDeleteUnverified()
                });
                this.core.maintainerMetrics.lastCleanupBytes = st.bytesRemoved;
                this.core.maintainerMetrics.lastCleanupVersions = st.oldVersionsRemoved;
            });
        } catch (err) {
            this.core.maintainerMetrics.lastError = `clear cleanup skipped: ${String(err)}`;
        }
        return n;
    }

    async searchMeta(conditions?: VectorMetaCondition[]): Promise<Array<{ item_id: string; item_type: string }>> {
        await this.ensureReady();
        return this.core.runShared(() =>
            retryOnStaleRead(async () => {
                const t = this.core.getTable();
                const seen = new Set<string>();
                const out: Array<{ item_id: string; item_type: string }> = [];
                for (const combo of metaConditionBatches(conditions)) {
                    let q = t.query().select(['item_id', 'item_type']);
                    if (combo.length > 0) {
                        const pred = combo
                            .map((c) => {
                                const col = c.field === 'item_id' ? 'item_id' : 'item_type';
                                if (c.operator === '=') return `${col} = ${sqlQuote(String(c.value))}`;
                                const vals = Array.isArray(c.value) ? c.value : [c.value];
                                return `${col} IN (${vals.map((v) => sqlQuote(String(v))).join(',')})`;
                            })
                            .join(' AND ');
                        q = q.where(pred);
                    }
                    const rows = (await q.toArray()) as Array<{ item_id: string; item_type: string }>;
                    for (const r of rows) {
                        // 与 sqlite 版一致：按（对象， 字段）去重——一个对象同一字段多条向量只返回一项
                        const key = `${r.item_id}\u0000${r.item_type}`;
                        if (seen.has(key)) continue;
                        seen.add(key);
                        out.push({ item_id: r.item_id, item_type: r.item_type });
                    }
                }
                return out;
            })
        );
    }

    /**
     * 事务：Lance 无跨语句事务，直通包裹（fn 内多步操作不原子）。
     * 与 wasm/hm 版同为降级语义；fn 内操作各自幂等（mergeInsert）或可重试。
     */
    async transaction<T>(fn: () => Promise<T>): Promise<T> {
        await this.ensureReady();
        return fn();
    }

    getDimension(): number {
        return this.dimension;
    }

    async getStoredDim(): Promise<number | null> {
        await this.ensureReady();
        return this.core.runShared(async () => this.probeStoredDim());
    }

    // ─── 关闭与清理 ───

    /** 等在途维护完成后关闭（应用受控退出路径；先 drain 再关，避免撞上活跃 napi 借用） */
    async close(): Promise<void> {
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
        await this.close();
        removePathIfExists(this.lanceDir);
    }

    // ─── 维护接口（转发共享核心；触发权归上层） ───

    async triggerMaintenance(): Promise<MaintenanceResult> {
        await this.ensureReady();
        return this.core.triggerMaintenance();
    }

    async getMaintenanceStatus(): Promise<MaintenanceStatus> {
        await this.ensureReady();
        // 在共享通道内探测：不与维护收尾的"关旧句柄、开新句柄"交错；跨进程的文件清理靠重试
        return this.core.runShared(() =>
            retryOnStaleRead(
                () => this.core.getMaintenanceStatus(),
                () => {
                    this.core.maintainerMetrics.staleReadRetries++;
                }
            )
        );
    }

    async getWriteState(): Promise<SemanticWriteAvailability> {
        return this.core.getWriteState();
    }

    /** 维护是否进行中（产品监控/评测观测用） */
    get isMaintaining(): boolean {
        return this.core.isMaintaining;
    }

    /** 等在途维护完成（受控退出/评测对账用） */
    async waitIdle(): Promise<void> {
        await this.core.waitIdle();
    }

    /** 维护观测指标（产品监控/评测口径；字段见核心） */
    get maintainerMetrics(): LanceMaintenanceCore['maintainerMetrics'] {
        return this.core.maintainerMetrics;
    }
}

/** 存储探测：目录存在且含 Lance 表即视为有效存储 */
export function probeVectorIndexStoreLancedb(dbPath: string): BaseIndexStoreProbeResult {
    const dir = lanceDirOf(dbPath);
    if (!fs.existsSync(dir)) return 'missing';
    try {
        // Lance 目录以 _versions 子目录（manifest 链）标识
        const versions = path.join(dir, TABLE_NAME, '_versions');
        const tableName = fs.existsSync(versions)
            ? TABLE_NAME
            : fs.readdirSync(dir).find((e) => fs.existsSync(path.join(dir, e, '_versions')));
        return tableName ? 'exists' : 'open_failed';
    } catch {
        return 'open_failed';
    }
}
