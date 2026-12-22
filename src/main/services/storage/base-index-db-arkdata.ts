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

import type { BaseCountGroup } from './grouped-count.js';
import { createHash } from 'node:crypto';
import { setImmediate as yieldToWorker } from 'node:timers/promises';
import { ColumnSchema, validateColumnSchema, type ColumnConstraint } from './abstract-storage.js';
import {
    assertFlatOrConditions,
    literalContainsPattern,
    type BaseIndexStoreProbeResult,
    type BaseQueryCondition,
    type BaseQueryOptions,
    type BaseQueryOperator,
    type IBaseIndexDB
} from './base-indexer.js';
import type {
    ArkDataBatchOptions,
    ArkDataExecOptions,
    ArkDataRow,
    ArkDataValueType,
    DatabaseKit
} from '../../../platforms/bridges/common.js';
import { ArkDataStoreSession, getArkdataDatabaseKit, retryArkdataStoreReleases } from './arkdata-bridge.js';
import { logger } from '../../utils/logger.js';
import { recordStorageInitializationFailure, recordStorageCleanupFailure } from './platform.js';
import { createArkDataStoreId, toArkDataDbPath } from './arkdata-path.js';
import { getArkDataTxId, hasArkDataTx, runWithArkDataTx } from './arkdata-tx-context.js';
import {
    ARKDATA_MAX_RESULT_ROWS,
    arkDataNonNegativeIntegerLiteral,
    normalizeArkDataResultLimit
} from './arkdata-result-limit.js';
import { normalizePathDescendantOrSelfValues, pathDescendantOrSelfSqlValues } from './path-scope.js';
import {
    ARKDATA_MAX_IN_VARIABLES,
    arkDataSqlLiteral,
    arkDataValueBatches,
    createArkDataInlineSqlBudget
} from './arkdata-query-limits.js';

const ARKDATA_SELECT_PAGE_ROWS = ARKDATA_MAX_RESULT_ROWS;

type BaseWriteGroup = { columns: string[]; rows: any[][] };

function describeArkDataError(error: unknown): Record<string, any> {
    const err = error as any;
    return {
        name: err?.name,
        message: err?.message ?? String(error),
        code: err?.code,
        category: err?.category,
        details: err?.details ?? null,
        stack: typeof err?.stack === 'string' ? err.stack.split('\n').slice(0, 5).join('\n') : undefined
    };
}

function isMissingArkDataTableError(error: unknown): boolean {
    const err = error as any;
    const text = [
        err?.message,
        err?.code,
        err?.category,
        err?.details?.sdkMessage,
        err?.details?.message,
        err?.details ? JSON.stringify(err.details) : ''
    ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
    return text.includes('no such table') || text.includes('does not exist') || text.includes('not exist');
}

export async function probeBaseIndexStoreArkdata(dbPath: string): Promise<BaseIndexStoreProbeResult> {
    const formalDbPath = toArkDataDbPath(dbPath);
    const storeId = createArkDataStoreId('arkdata-base', formalDbPath);
    const dbKit = getArkdataDatabaseKit();
    const session = new ArkDataStoreSession(dbKit, storeId, { path: formalDbPath, vector: true }, true);
    logger.info(`[arkdata-probe] base start logicalDbPath=${dbPath} formalDbPath=${formalDbPath} storeId=${storeId}`);
    try {
        await session.open();
        try {
            await dbKit.querySqlShort(storeId, 'SELECT item_id FROM base_index LIMIT 1');
            logger.info(`[arkdata-probe] base exists storeId=${storeId}`);
            return 'exists';
        } catch (error) {
            if (isMissingArkDataTableError(error)) {
                logger.info(`[arkdata-probe] base missing storeId=${storeId} reason=missing_table`);
                return 'missing';
            }
            logger.warn(`[arkdata-probe] base open_failed storeId=${storeId}`, describeArkDataError(error));
            return 'open_failed';
        }
    } catch (error) {
        logger.warn(`[arkdata-probe] base open_failed storeId=${storeId}`, describeArkDataError(error));
        return 'open_failed';
    } finally {
        await session
            .close()
            .catch((error) =>
                logger.warn(`[arkdata-probe] base close failed storeId=${storeId}`, describeArkDataError(error))
            );
    }
}

export async function dropBaseIndexStoreArkdata(dbPath: string): Promise<void> {
    const formalDbPath = toArkDataDbPath(dbPath);
    const storeId = createArkDataStoreId('arkdata-base', formalDbPath);
    await retryArkdataStoreReleases([formalDbPath]);
    try {
        await getArkdataDatabaseKit().deleteStore(storeId, { path: formalDbPath, vector: true });
    } catch (error) {
        recordStorageInitializationFailure(error, { indexer: 'BaseIndexer', backend: 'arkdata', operation: 'delete' });
        throw error;
    }
}

export class BaseIndexDBArkdata implements IBaseIndexDB {
    private readonly dbPath: string;
    private readonly tableName = 'base_index';
    private readonly schemaMetaTableName = '__schema_meta_safe';
    private readonly schemaHashMetaName = 'base_schema_hash';
    private readonly schemaProbeItemId = '__schema_probe__';
    private readonly schema: ColumnSchema;
    private readonly validFields: string[];
    private readonly storeId: string;

    private dbKit: DatabaseKit | null = null;
    private isInitialized = false;
    private initializationPromise: Promise<void> | null = null;
    private closingPromise: Promise<void> | null = null;
    private storeSession: ArkDataStoreSession | null = null;
    private initializationGeneration = 0;

    constructor(dbPath: string, schema: ColumnSchema) {
        validateColumnSchema(schema);
        this.dbPath = toArkDataDbPath(dbPath);
        this.schema = schema;
        this.validFields = Object.keys(schema.columns);
        this.storeId = createArkDataStoreId('arkdata-base', this.dbPath);
        logger.info(
            `[BaseIndexDBArkdata] constructor logicalDbPath=${dbPath} formalDbPath=${this.dbPath} storeId=${this.storeId}`
        );
    }

    async initialize(): Promise<void> {
        await this.ensureInitialized();
    }

    private async ensureInitialized(): Promise<void> {
        if (this.closingPromise) await this.closingPromise;
        if (this.isInitialized) return;
        const generation = this.initializationGeneration;
        const initialization = this.initializationPromise ?? this.initializeStore(generation);
        this.initializationPromise = initialization;
        try {
            await initialization;
            this.assertInitializationActive(generation);
        } finally {
            if (this.initializationPromise === initialization) this.initializationPromise = null;
        }
    }

    private async initializeStore(generation: number): Promise<void> {
        let operation: 'initialize' | 'close' = 'close';
        try {
            if (this.storeSession?.needsReplacement()) await this.releaseStoreReference();
            operation = 'initialize';
            if (!this.storeSession) {
                this.dbKit = getArkdataDatabaseKit();
                // Retain the acquisition identity before awaiting a possibly late result.
                this.storeSession = new ArkDataStoreSession(this.dbKit, this.storeId, {
                    path: this.dbPath,
                    vector: true
                });
            }
            await this.storeSession.open();
            this.assertInitializationActive(generation);
            await this.initializeTable();
            this.assertInitializationActive(generation);
            this.isInitialized = true;
        } catch (error) {
            recordStorageInitializationFailure(error, { indexer: 'BaseIndexer', backend: 'arkdata', operation });
            if (this.storeSession) {
                await this.releaseStoreReference().catch((e) => {
                    recordStorageCleanupFailure(error, e, 'BaseIndexer');
                    logger.warn('closeStore failed', e);
                });
            } else {
                this.dbKit = null;
            }
            throw error;
        }
    }

    private assertInitializationActive(generation: number): void {
        if (generation !== this.initializationGeneration) {
            throw new Error('BaseIndexDBArkdata closed during initialization');
        }
    }

    private async releaseStoreReference(): Promise<void> {
        if (!this.storeSession) return;
        await this.storeSession.close();
        this.storeSession = null;
        this.dbKit = null;
    }

    private kit(): DatabaseKit {
        if (!this.dbKit) throw new Error('BaseIndexDBArkdata not initialized');
        return this.dbKit;
    }

    private opts(): ArkDataExecOptions | undefined {
        const txId = getArkDataTxId(this.storeId);
        return txId ? { txId } : undefined;
    }

    private scalar(value: any): ArkDataValueType {
        if (value === undefined) throw new Error('Cannot bind undefined ArkData scalar');
        if (value === null) return { t: 'scalar', v: null };
        if (typeof value === 'number') {
            if (!Number.isFinite(value)) throw new Error(`Cannot bind non-finite number: ${value}`);
            return { t: 'scalar', v: value };
        }
        if (typeof value === 'string' || typeof value === 'boolean') return { t: 'scalar', v: value };
        throw new Error(`Unsupported ArkData scalar type: ${Object.prototype.toString.call(value)}`);
    }

    private params(values: any[]): ArkDataValueType[] {
        return values.map((value) => this.scalar(value));
    }

    private hasDuplicateItemIds(records: Record<string, any>[]): boolean {
        const seen = new Set<string>();
        for (const record of records) {
            const itemId = String(record.item_id);
            if (seen.has(itemId)) return true;
            seen.add(itemId);
        }
        return false;
    }

    private addWriteGroupRow(groups: Map<string, BaseWriteGroup>, columns: string[], values: any[]): void {
        const key = columns.join('\0');
        let group = groups.get(key);
        if (!group) {
            group = { columns, rows: [] };
            groups.set(key, group);
        }
        group.rows.push(values);
    }

    private async executeMany(sql: string, rows: any[][]): Promise<void> {
        if (rows.length === 0) return;
        const opts: ArkDataBatchOptions = { ...(this.opts() ?? {}), maxRows: 1000 };
        await this.kit().executePreparedManyBatched(
            this.storeId,
            sql,
            rows.map((row) => this.params(row)),
            opts
        );
    }

    /**
     * ArkData 的批量 UPDATE 是逐行准备执行；把 SET 值完全相同的行合并成
     * 一条 `UPDATE ... WHERE item_id IN (...)`，按绑定变量上限分块。
     */
    private async executeUpdateGroups(groups: Map<string, BaseWriteGroup>): Promise<void> {
        for (const group of groups.values()) await this.executeUpdateGroup(group);
    }

    private async executeUpdateGroup(group: BaseWriteGroup): Promise<void> {
        const columnCount = group.columns.length;
        const setClause = group.columns.map((field) => `${field} = ?`).join(', ');
        const buckets = new Map<string, { values: any[]; itemIds: string[] }>();
        for (const row of group.rows) {
            const values = row.slice(0, columnCount);
            const itemId = String(row[columnCount]);
            // 与旧逐行绑定保持一致的校验：非有限数/对象等必须在任何 UPDATE 前拒绝，
            // 同时类型标记让 null 与 NaN 等不会在 JSON key 中碰撞。
            for (const value of values) this.scalar(value);
            const key = JSON.stringify(values.map((value) => [typeof value, value]));
            let bucket = buckets.get(key);
            if (bucket === undefined) {
                bucket = { values, itemIds: [] };
                buckets.set(key, bucket);
            }
            bucket.itemIds.push(itemId);
        }
        const singles: any[][] = [];
        for (const bucket of buckets.values()) {
            if (bucket.itemIds.length === 1) {
                singles.push([...bucket.values, bucket.itemIds[0]]);
                continue;
            }
            const maxIds = Math.max(1, ARKDATA_MAX_IN_VARIABLES - columnCount);
            for (const ids of arkDataValueBatches(bucket.itemIds, maxIds)) {
                const placeholders = ids.map(() => '?').join(', ');
                await this.runExec(`UPDATE ${this.tableName} SET ${setClause} WHERE item_id IN (${placeholders})`, [
                    ...bucket.values,
                    ...ids
                ]);
            }
        }
        if (singles.length > 0) {
            await this.executeMany(`UPDATE ${this.tableName} SET ${setClause} WHERE item_id = ?`, singles);
        }
    }

    private sqlLimitLiteral(value: unknown): string {
        return String(normalizeArkDataResultLimit('limit', value, 5000, 'BaseIndexDBArkdata.findAll'));
    }

    private sqlOffsetLiteral(value: unknown): string {
        return arkDataNonNegativeIntegerLiteral('offset', value, 'BaseIndexDBArkdata.findAll');
    }

    private logicalLimit(value: unknown): number | undefined {
        if (value === undefined) return undefined;
        if (!Number.isSafeInteger(value) || (value as number) < 0) {
            throw new Error(`BaseIndexDBArkdata.findAll: invalid limit=${String(value)}`);
        }
        return value as number;
    }

    private buildOrderClause(orderBy?: BaseQueryOptions['orderBy'], forceStableOrder = false): string {
        if (!orderBy) {
            return forceStableOrder ? ' ORDER BY item_id ASC' : '';
        }
        this.validateField(orderBy.field);
        const direction = orderBy.direction === 'DESC' ? 'DESC' : 'ASC';
        if (orderBy.field === 'item_id') {
            return ` ORDER BY item_id ${direction}`;
        }
        return ` ORDER BY ${orderBy.field} ${direction}, item_id ASC`;
    }

    private buildSelectSql(
        options?: BaseQueryOptions,
        pageLimit?: number,
        pageOffset?: number,
        forceStableOrder = false
    ): { sql: string; params: any[] } {
        for (const field of options?.fields ?? []) this.validateField(field);
        let sql = `SELECT ${options?.fields?.join(', ') || '*'} FROM ${this.tableName}`;
        const params: any[] = [];
        if (options?.conditions && options.conditions.length > 0) {
            const { whereClause, params: whereParams } = this.buildWhereClause(options.conditions);
            sql += ` WHERE ${whereClause}`;
            params.push(...whereParams);
        }
        sql += this.buildOrderClause(options?.orderBy, forceStableOrder);
        sql += ` LIMIT ${this.sqlLimitLiteral(pageLimit ?? options?.limit ?? ARKDATA_SELECT_PAGE_ROWS)}`;
        if (pageOffset !== undefined) {
            sql += ` OFFSET ${this.sqlOffsetLiteral(pageOffset)}`;
        }
        return { sql, params };
    }

    private async runSelect(sql: string, params: any[] = []): Promise<ArkDataRow[]> {
        return await this.kit().queryPrepared(this.storeId, sql, this.params(params), this.opts());
    }

    private async runExec(sql: string, params: any[] = []): Promise<number> {
        const txId = getArkDataTxId(this.storeId);
        const bound = this.params(params);
        if (txId !== null) {
            const res = await this.kit().executePrepared(this.storeId, sql, bound, this.opts());
            return res.affectedRows ?? 0;
        }
        if (bound.length === 0) {
            await this.kit().execSql(this.storeId, sql);
            return 0;
        }
        const res = await this.kit().executePrepared(this.storeId, sql, bound);
        return res.affectedRows ?? 0;
    }

    private async initializeTable(): Promise<void> {
        const columnDefs = Object.entries(this.schema.columns).map(([columnName, def]) =>
            this.buildColumnDef(columnName, def)
        );
        await this.kit().execSql(
            this.storeId,
            `CREATE TABLE IF NOT EXISTS ${this.tableName} (${columnDefs.join(', ')})`
        );
        await this.kit().execSql(
            this.storeId,
            `CREATE TABLE IF NOT EXISTS ${this.schemaMetaTableName} (
                meta_name  TEXT PRIMARY KEY,
                meta_value TEXT NOT NULL
            )`
        );
        await this.ensureColumns();
    }

    private async ensureColumns(): Promise<void> {
        const schemaHash = this.computeSchemaHash();
        const recordedHash = await this.readSchemaMetaValue(this.schemaHashMetaName);
        if (recordedHash === schemaHash) return;

        try {
            await this.probeFullSchemaDml();
            await this.writeSchemaMeta(schemaHash);
            return;
        } catch (error) {
            logger.info(
                `[BaseIndexDBArkdata] schema probe failed before ALTER reconciliation; ` +
                    `storeId=${this.storeId} error=${JSON.stringify(describeArkDataError(error))}`
            );
        }

        for (const [columnName, def] of Object.entries(this.schema.columns)) {
            if (columnName === 'item_id') continue;
            const sql = `ALTER TABLE ${this.tableName} ADD COLUMN ${this.buildColumnDef(columnName, def)}`;
            try {
                await this.kit().execSql(this.storeId, sql);
                logger.info(`[BaseIndexDBArkdata] schema ALTER applied column=${columnName} storeId=${this.storeId}`);
            } catch (error) {
                logger.warn(
                    `[BaseIndexDBArkdata] schema ALTER reconciliation skipped column=${columnName} ` +
                        `storeId=${this.storeId} error=${JSON.stringify(describeArkDataError(error))}`
                );
            }
        }

        try {
            await this.probeFullSchemaDml();
            await this.writeSchemaMeta(schemaHash);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const wrapped = new Error(`ArkData base schema upgrade failed: ${message}`);
            (wrapped as any).cause = error;
            throw wrapped;
        }
    }

    private computeSchemaHash(): string {
        const columnDefs = Object.entries(this.schema.columns)
            .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
            .map(([columnName, def]) => [columnName, this.buildColumnDef(columnName, def)]);
        return createHash('sha256').update(JSON.stringify(columnDefs)).digest('hex');
    }

    private async readSchemaMetaValue(metaName: string): Promise<string | null> {
        const rows = await this.runSelect(
            `SELECT meta_value FROM ${this.schemaMetaTableName} WHERE meta_name = ? LIMIT 1`,
            [metaName]
        );
        if (rows.length === 0) return null;
        return String(rows[0].meta_value);
    }

    private async writeSchemaMeta(schemaHash: string): Promise<void> {
        await this.kit().transaction(this.storeId, async (tx) => {
            await runWithArkDataTx(this.storeId, tx.id, async () => {
                await this.runExec(`DELETE FROM ${this.schemaMetaTableName} WHERE meta_name = ? OR meta_name LIKE ?`, [
                    this.schemaHashMetaName,
                    'base_column:%'
                ]);
                for (const [columnName, def] of Object.entries(this.schema.columns).sort(([left], [right]) =>
                    left < right ? -1 : left > right ? 1 : 0
                )) {
                    await this.runExec(
                        `INSERT OR REPLACE INTO ${this.schemaMetaTableName} (meta_name, meta_value) VALUES (?, ?)`,
                        [`base_column:${columnName}`, this.buildColumnDef(columnName, def)]
                    );
                }
                await this.runExec(
                    `INSERT OR REPLACE INTO ${this.schemaMetaTableName} (meta_name, meta_value) VALUES (?, ?)`,
                    [this.schemaHashMetaName, schemaHash]
                );
            });
        });
    }

    private async probeFullSchemaDml(): Promise<void> {
        await this.runExec(`DELETE FROM ${this.tableName} WHERE item_id = ?`, [this.schemaProbeItemId]).catch((error) =>
            logger.warn(
                `[BaseIndexDBArkdata] schema probe pre-clean failed storeId=${this.storeId}`,
                describeArkDataError(error)
            )
        );

        const columns = Object.keys(this.schema.columns);
        const placeholders = columns.map(() => '?').join(', ');
        const values = columns.map((columnName) => this.schemaProbeValue(columnName, this.schema.columns[columnName]));
        try {
            await this.runExec(
                `INSERT OR REPLACE INTO ${this.tableName} (${columns.join(', ')}) VALUES (${placeholders})`,
                values
            );
        } finally {
            await this.runExec(`DELETE FROM ${this.tableName} WHERE item_id = ?`, [this.schemaProbeItemId]).catch(
                (error) =>
                    logger.warn(
                        `[BaseIndexDBArkdata] schema probe cleanup failed storeId=${this.storeId}`,
                        describeArkDataError(error)
                    )
            );
        }
    }

    private schemaProbeValue(columnName: string, def: ColumnConstraint): string | number {
        if (columnName === 'item_id') return this.schemaProbeItemId;
        if (columnName === 'item_type') return 'file';
        if (def.defaultValue !== undefined && def.defaultValue !== null) return def.defaultValue;
        switch (def.type) {
            case 'INTEGER':
            case 'REAL':
                return 0;
            case 'TEXT':
            case 'BLOB':
                return '';
        }
        throw new Error(`Unsupported ArkData schema probe column type: ${def.type}`);
    }

    private buildColumnDef(columnName: string, def: ColumnConstraint): string {
        let colDef = `${columnName} ${def.type}`;
        if (columnName === 'item_id') {
            colDef += ' PRIMARY KEY';
        } else {
            if (!def.nullable) colDef += ' NOT NULL';
            if (def.defaultValue !== undefined && def.defaultValue !== null) {
                const defaultVal =
                    typeof def.defaultValue === 'string'
                        ? `'${def.defaultValue.replace(/'/g, "''")}'`
                        : def.defaultValue;
                colDef += ` DEFAULT ${defaultVal}`;
            }
        }
        return colDef;
    }

    private validateField(field: string): void {
        if (!this.validFields.includes(field)) {
            throw new Error(`Invalid field name: ${field}. Valid fields: ${this.validFields.join(', ')}`);
        }
    }

    private getRecordColumns(record: Record<string, any>): string[] {
        return this.validFields.filter((col) => record[col] !== undefined);
    }

    private async selectRowsByIds(itemIds: string[]): Promise<Record<string, any>[]> {
        const uniqueIds = [...new Set(itemIds)];
        if (uniqueIds.length === 0) return [];
        const rows: Record<string, any>[] = [];
        for (const chunk of arkDataValueBatches(uniqueIds)) {
            const placeholders = chunk.map(() => '?').join(', ');
            rows.push(
                ...((await this.runSelect(
                    `SELECT * FROM ${this.tableName} WHERE item_id IN (${placeholders})`,
                    chunk
                )) as Record<string, any>[])
            );
        }
        return rows;
    }

    private async loadExistingRows(itemIds: string[]): Promise<Map<string, Record<string, any>>> {
        const rows = await this.selectRowsByIds(itemIds);
        return new Map(rows.filter((row) => row.item_id !== undefined).map((row) => [String(row.item_id), row]));
    }

    async insert(record: Record<string, any>): Promise<boolean> {
        await this.ensureInitialized();
        return (await this.insertMany([record])) > 0;
    }

    async insertMany(records: Record<string, any>[]): Promise<number> {
        await this.ensureInitialized();
        if (records.length === 0) return 0;
        const normalizedRecords = records.filter(
            (record) => record.item_id !== undefined && this.getRecordColumns(record).length > 0
        );
        if (normalizedRecords.length === 0) return 0;
        const existingRows = await this.loadExistingRows(normalizedRecords.map((record) => String(record.item_id)));
        if (this.hasDuplicateItemIds(normalizedRecords)) {
            return await this.insertManySequentialForArkData(normalizedRecords, existingRows);
        }
        return await this.transaction(async () => {
            let count = 0;
            const seenItemIds = new Set(existingRows.keys());
            const insertGroups = new Map<string, BaseWriteGroup>();
            for (const record of normalizedRecords) {
                const itemId = String(record.item_id);
                if (seenItemIds.has(itemId)) continue;
                seenItemIds.add(itemId);
                const columns = this.getRecordColumns(record);
                if (columns.length === 0) continue;
                const values = columns.map((col) => record[col]);
                this.addWriteGroupRow(insertGroups, columns, values);
                count++;
            }
            for (const group of insertGroups.values()) {
                const placeholders = group.columns.map(() => '?').join(', ');
                await this.executeMany(
                    `INSERT INTO ${this.tableName} (${group.columns.join(', ')}) VALUES (${placeholders})`,
                    group.rows
                );
            }
            return count;
        });
    }

    private async insertManySequentialForArkData(
        normalizedRecords: Record<string, any>[],
        existingRows: Map<string, Record<string, any>>
    ): Promise<number> {
        return await this.transaction(async () => {
            let count = 0;
            const seenItemIds = new Set(existingRows.keys());
            for (const record of normalizedRecords) {
                const itemId = String(record.item_id);
                if (seenItemIds.has(itemId)) continue;
                seenItemIds.add(itemId);
                const columns = this.getRecordColumns(record);
                if (columns.length === 0) continue;
                const placeholders = columns.map(() => '?').join(', ');
                const values = columns.map((col) => record[col]);
                await this.runExec(
                    `INSERT INTO ${this.tableName} (${columns.join(', ')}) VALUES (${placeholders})`,
                    values
                );
                count++;
            }
            return count;
        });
    }

    async upsert(record: Record<string, any>): Promise<boolean> {
        await this.ensureInitialized();
        return (await this.upsertMany([record])) > 0;
    }

    async upsertMany(records: Record<string, any>[]): Promise<number> {
        await this.ensureInitialized();
        if (records.length === 0) return 0;
        const normalizedRecords = records.filter(
            (record) => record.item_id !== undefined && this.getRecordColumns(record).length > 0
        );
        if (normalizedRecords.length === 0) return 0;
        const existingRows = await this.loadExistingRows(normalizedRecords.map((record) => String(record.item_id)));
        if (this.hasDuplicateItemIds(normalizedRecords)) {
            return await this.upsertManySequentialForArkData(normalizedRecords, existingRows);
        }
        return await this.transaction(async () => {
            let count = 0;
            const currentRows = new Map(existingRows);
            const insertGroups = new Map<string, BaseWriteGroup>();
            const updateGroups = new Map<string, BaseWriteGroup>();
            for (const record of normalizedRecords) {
                const itemId = String(record.item_id);
                const columns = this.getRecordColumns(record);
                if (columns.length === 0) continue;
                const updateColumns = columns.filter((col) => col !== 'item_id');
                const existing = currentRows.get(itemId);
                if (!existing) {
                    const values = columns.map((col) => record[col]);
                    this.addWriteGroupRow(insertGroups, columns, values);
                    count++;
                    currentRows.set(itemId, { ...record });
                    continue;
                }
                if (updateColumns.length === 0) continue;
                const hasChanges = updateColumns.some((col) => !Object.is(existing[col], record[col]));
                if (!hasChanges) continue;
                const values = [...updateColumns.map((col) => record[col]), itemId];
                this.addWriteGroupRow(updateGroups, updateColumns, values);
                count++;
                currentRows.set(itemId, { ...existing, ...record });
            }
            for (const group of insertGroups.values()) {
                const placeholders = group.columns.map(() => '?').join(', ');
                await this.executeMany(
                    `INSERT INTO ${this.tableName} (${group.columns.join(', ')}) VALUES (${placeholders})`,
                    group.rows
                );
            }
            await this.executeUpdateGroups(updateGroups);
            return count;
        });
    }

    private async upsertManySequentialForArkData(
        normalizedRecords: Record<string, any>[],
        existingRows: Map<string, Record<string, any>>
    ): Promise<number> {
        return await this.transaction(async () => {
            let count = 0;
            const currentRows = new Map(existingRows);
            for (const record of normalizedRecords) {
                const itemId = String(record.item_id);
                const columns = this.getRecordColumns(record);
                if (columns.length === 0) continue;
                const updateColumns = columns.filter((col) => col !== 'item_id');
                const existing = currentRows.get(itemId);
                if (!existing) {
                    const placeholders = columns.map(() => '?').join(', ');
                    const values = columns.map((col) => record[col]);
                    await this.runExec(
                        `INSERT INTO ${this.tableName} (${columns.join(', ')}) VALUES (${placeholders})`,
                        values
                    );
                    count++;
                    currentRows.set(itemId, { ...record });
                    continue;
                }
                if (updateColumns.length === 0) continue;
                const hasChanges = updateColumns.some((col) => !Object.is(existing[col], record[col]));
                if (!hasChanges) continue;
                const setClause = updateColumns.map((col) => `${col} = ?`).join(', ');
                const values = [...updateColumns.map((col) => record[col]), itemId];
                await this.runExec(`UPDATE ${this.tableName} SET ${setClause} WHERE item_id = ?`, values);
                count++;
                currentRows.set(itemId, { ...existing, ...record });
            }
            return count;
        });
    }

    async delete(itemId: string): Promise<boolean> {
        await this.ensureInitialized();
        const existsBefore = await this.exists(itemId);
        if (!existsBefore) return false;
        await this.runExec(`DELETE FROM ${this.tableName} WHERE item_id = ?`, [itemId]);
        return true;
    }

    async deleteMany(itemIds: string[]): Promise<number> {
        await this.ensureInitialized();
        if (itemIds.length === 0) return 0;
        const uniqueIds = [...new Set(itemIds)];
        return await this.transaction(async () => {
            let countBefore = 0;
            for (const chunk of arkDataValueBatches(uniqueIds)) {
                countBefore += await this.count([{ field: 'item_id', operator: 'in', value: chunk }]);
                const placeholders = chunk.map(() => '?').join(', ');
                await this.runExec(`DELETE FROM ${this.tableName} WHERE item_id IN (${placeholders})`, chunk);
            }
            return countBefore;
        });
    }

    async deleteByConditions(conditions: BaseQueryCondition[]): Promise<number> {
        await this.ensureInitialized();
        if (conditions.length === 0) throw new Error('At least one condition is required for deleteByConditions');
        const countBefore = await this.count(conditions);
        const { whereClause, params } = this.buildWhereClause(conditions);
        await this.runExec(`DELETE FROM ${this.tableName} WHERE ${whereClause}`, params);
        return countBefore;
    }

    async update(itemId: string, data: Record<string, any>): Promise<boolean> {
        await this.ensureInitialized();
        const fields = Object.keys(data).filter(
            (key) => this.validFields.includes(key) && key !== 'item_id' && data[key] !== undefined
        );
        if (fields.length === 0) throw new Error('No valid fields to update');
        const updated = await this.updateMany([{ ...data, item_id: itemId }]);
        return updated > 0;
    }

    async updateMany(records: Record<string, any>[]): Promise<number> {
        await this.ensureInitialized();
        if (records.length === 0) return 0;
        const normalizedRecords = records.filter(
            (record) => record.item_id !== undefined && this.getRecordColumns(record).some((col) => col !== 'item_id')
        );
        if (normalizedRecords.length === 0) return 0;
        const existingRows = await this.loadExistingRows(normalizedRecords.map((record) => String(record.item_id)));
        if (this.hasDuplicateItemIds(normalizedRecords)) {
            return await this.updateManySequentialForArkData(normalizedRecords, existingRows);
        }
        return await this.transaction(async () => {
            let count = 0;
            const currentRows = new Map(existingRows);
            const updateGroups = new Map<string, BaseWriteGroup>();
            for (const record of normalizedRecords) {
                const itemId = String(record.item_id);
                const columns = this.getRecordColumns(record).filter((col) => col !== 'item_id');
                if (columns.length === 0) continue;
                const existing = currentRows.get(itemId);
                if (!existing) continue;
                const hasChanges = columns.some((col) => !Object.is(existing[col], record[col]));
                if (!hasChanges) continue;
                const values = [...columns.map((field) => record[field]), itemId];
                this.addWriteGroupRow(updateGroups, columns, values);
                count++;
                currentRows.set(itemId, { ...existing, ...record });
            }
            await this.executeUpdateGroups(updateGroups);
            return count;
        });
    }

    private async updateManySequentialForArkData(
        normalizedRecords: Record<string, any>[],
        existingRows: Map<string, Record<string, any>>
    ): Promise<number> {
        return await this.transaction(async () => {
            let count = 0;
            const currentRows = new Map(existingRows);
            for (const record of normalizedRecords) {
                const itemId = String(record.item_id);
                const columns = this.getRecordColumns(record).filter((col) => col !== 'item_id');
                if (columns.length === 0) continue;
                const existing = currentRows.get(itemId);
                if (!existing) continue;
                const hasChanges = columns.some((col) => !Object.is(existing[col], record[col]));
                if (!hasChanges) continue;
                const setClause = columns.map((field) => `${field} = ?`).join(', ');
                const values = [...columns.map((field) => record[field]), itemId];
                await this.runExec(`UPDATE ${this.tableName} SET ${setClause} WHERE item_id = ?`, values);
                count++;
                currentRows.set(itemId, { ...existing, ...record });
            }
            return count;
        });
    }

    async updateWhere(field: string, value: any, conditions: BaseQueryCondition[]): Promise<number> {
        await this.ensureInitialized();
        this.validateField(field);
        const countBefore = await this.count(conditions);
        const { whereClause, params } = this.buildWhereClause(conditions, ARKDATA_MAX_IN_VARIABLES - 1);
        await this.runExec(`UPDATE ${this.tableName} SET ${field} = ? WHERE ${whereClause}`, [value, ...params]);
        return countBefore;
    }

    async findById(itemId: string): Promise<Record<string, any> | undefined> {
        await this.ensureInitialized();
        return (await this.queryOneSql(`SELECT * FROM ${this.tableName} WHERE item_id = ?`, [itemId])) as
            Record<string, any> | undefined;
    }

    async findByIds(itemIds: string[]): Promise<Record<string, any>[]> {
        await this.ensureInitialized();
        return await this.selectRowsByIds(itemIds);
    }

    async findAll(options?: BaseQueryOptions): Promise<Record<string, any>[]> {
        await this.ensureInitialized();
        const explicitLimit = this.logicalLimit(options?.limit);
        if (explicitLimit === 0) return [];

        const requiresTransparentPaging =
            explicitLimit === undefined || explicitLimit > ARKDATA_SELECT_PAGE_ROWS || options?.offset !== undefined;
        if (!requiresTransparentPaging) {
            const { sql, params } = this.buildSelectSql(options, explicitLimit, undefined, false);
            return (await this.queryAllSql(sql, params)) as Record<string, any>[];
        }

        const targetLimit = explicitLimit ?? Infinity;
        const startOffset = options?.offset ?? 0;
        const rows: Record<string, any>[] = [];
        let fetched = 0;
        while (rows.length < targetLimit) {
            const remaining = targetLimit - rows.length;
            const pageLimit = Math.min(ARKDATA_SELECT_PAGE_ROWS, remaining);
            const pageOffset = startOffset + fetched;
            const { sql, params } = this.buildSelectSql(options, pageLimit, pageOffset, true);
            const page = (await this.queryAllSql(sql, params)) as Record<string, any>[];
            rows.push(...page);
            fetched += page.length;
            if (page.length < pageLimit) break;
        }
        return rows;
    }

    async search(
        conditions: BaseQueryCondition[],
        options?: Omit<BaseQueryOptions, 'conditions'>
    ): Promise<Record<string, any>[]> {
        return await this.findAll({ ...options, conditions });
    }

    async countGrouped(fields: string[], conditions: BaseQueryCondition[] = []): Promise<BaseCountGroup[]> {
        await this.ensureInitialized();
        if (fields.length === 0 || new Set(fields).size !== fields.length) {
            throw new Error('Grouped counts require distinct fields');
        }
        for (const field of fields) {
            this.validateField(field);
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(field)) throw new Error(`Invalid group field: ${field}`);
        }
        const { whereClause, params } =
            conditions.length > 0 ? this.buildWhereClause(conditions) : { whereClause: '', params: [] };
        // The device vector store rejects the quoted/aliased group-field form used by SQLite.
        // Keep schema-validated fields bare and only alias the aggregate, without name collisions.
        const names = new Set(fields.map((field) => field.toLowerCase()));
        let countAlias = 'group_count';
        for (let suffix = 1; names.has(countAlias); suffix++) countAlias = `group_count_${suffix}`;
        const columns = fields.join(', ');
        const sql = `SELECT ${columns}, COUNT(*) AS ${countAlias} FROM ${this.tableName}${whereClause ? ` WHERE ${whereClause}` : ''} GROUP BY ${columns} ORDER BY ${columns}`;
        const groups: BaseCountGroup[] = [];
        // Page groups, not source records: common counts fit in a single bridge response.
        for (let offset = 0; ; offset += ARKDATA_SELECT_PAGE_ROWS) {
            const page = await this.queryAllSql(`${sql} LIMIT ${ARKDATA_SELECT_PAGE_ROWS} OFFSET ${offset}`, params);
            for (const row of page) {
                const rawCount = row[countAlias];
                const count = Number(rawCount);
                if (
                    (typeof rawCount !== 'number' && typeof rawCount !== 'string') ||
                    !Number.isSafeInteger(count) ||
                    count <= 0
                ) {
                    throw new Error('Invalid grouped count returned by ArkData');
                }
                if (fields.some((field) => !Object.hasOwn(row, field))) {
                    throw new Error('Missing group field in ArkData result');
                }
                groups.push({ values: Object.fromEntries(fields.map((field) => [field, row[field]])), count });
            }
            if (page.length < ARKDATA_SELECT_PAGE_ROWS) break;
            await yieldToWorker();
        }
        return groups;
    }

    async count(conditions?: BaseQueryCondition[]): Promise<number> {
        await this.ensureInitialized();
        let sql = `SELECT COUNT(*) AS count FROM ${this.tableName}`;
        const params: any[] = [];
        if (conditions && conditions.length > 0) {
            const { whereClause, params: whereParams } = this.buildWhereClause(conditions);
            sql += ` WHERE ${whereClause}`;
            params.push(...whereParams);
        }
        const row = (await this.queryOneSql(sql, params)) as { count?: number } | undefined;
        return Number(row?.count ?? 0);
    }

    async exists(itemId: string): Promise<boolean> {
        await this.ensureInitialized();
        const row = await this.queryOneSql(`SELECT 1 AS present FROM ${this.tableName} WHERE item_id = ? LIMIT 1`, [
            itemId
        ]);
        return row !== undefined;
    }

    async clear(): Promise<number> {
        await this.ensureInitialized();
        const countBefore = await this.count();
        await this.runExec(`DELETE FROM ${this.tableName}`);
        return countBefore;
    }

    async dropStorage(): Promise<void> {
        await this.close();
        await dropBaseIndexStoreArkdata(this.dbPath);
    }

    async transaction<T>(fn: () => Promise<T>): Promise<T> {
        await this.ensureInitialized();
        if (hasArkDataTx(this.storeId)) return await fn();
        return await this.kit().transaction(this.storeId, async (tx) => {
            return await runWithArkDataTx(this.storeId, tx.id, fn);
        });
    }

    close(): Promise<void> {
        if (this.closingPromise) return this.closingPromise;
        this.initializationGeneration++;
        this.isInitialized = false;
        const initialization = this.initializationPromise;
        if (!initialization && !this.storeSession) {
            this.dbKit = null;
            return Promise.resolve();
        }
        // Let an in-flight open finish before releasing this object's reference.
        const closing = (async () => {
            if (initialization) await initialization.catch(() => {});
            await this.releaseStoreReference();
        })().finally(() => {
            this.isInitialized = false;
            if (this.closingPromise === closing) this.closingPromise = null;
        });
        this.closingPromise = closing;
        return closing;
    }

    getSchema(): ColumnSchema {
        return this.schema;
    }

    getValidFields(): string[] {
        return [...this.validFields];
    }

    async getStats(): Promise<{ totalRecords: number; dbSize: number }> {
        await this.ensureInitialized();
        const totalRecords = await this.count();
        return { totalRecords, dbSize: 0 };
    }

    private async queryAllSql(sql: string, params: any[] = []): Promise<ArkDataRow[]> {
        return await this.runSelect(sql, params);
    }

    private async queryOneSql(sql: string, params: any[] = []): Promise<ArkDataRow | undefined> {
        const rows = await this.queryAllSql(sql, params);
        return rows[0];
    }

    private buildLiteralLikeClause(field: string, pattern: string, bind: (value: any) => string): string {
        // The vector SDK mishandles bound patterns and doubled escape characters.
        // Use an absent ASCII escape so literal characters never need doubling.
        if (pattern.includes('\\') && !pattern.includes('\0')) {
            const comparablePattern = pattern.toLowerCase();
            for (let code = 32; code <= 126; code++) {
                const escape = String.fromCharCode(code);
                if ("'\\%_".includes(escape) || comparablePattern.includes(escape.toLowerCase())) continue;
                const sdkPattern = pattern.replace(/\\([\\%_])/g, (_match, escaped: string) =>
                    escaped === '\\' ? escaped : `${escape}${escaped}`
                );
                return `${field} LIKE '${sdkPattern.replaceAll("'", "''")}' ESCAPE '${escape}'`;
            }
        }
        // Keep NUL and patterns without an available SDK escape on the original path.
        return `${field} LIKE ${bind(pattern)} ESCAPE '\\'`;
    }

    private buildWhereClause(
        conditions: BaseQueryCondition[],
        maxVariables: number = ARKDATA_MAX_IN_VARIABLES
    ): { whereClause: string; params: any[] } {
        const params: any[] = [];
        let remainingVariables = Math.max(0, maxVariables);
        const inlineBudget = createArkDataInlineSqlBudget();
        const bind = (value: any): string => {
            if (remainingVariables > 0) {
                remainingVariables--;
                params.push(value);
                return '?';
            }
            return arkDataSqlLiteral(value, inlineBudget);
        };
        const whereClause = this.compileWhereClause(conditions, bind);
        return { whereClause, params };
    }

    private compileWhereClause(conditions: BaseQueryCondition[], bind: (value: any) => string): string {
        const clauses: string[] = [];
        for (const condition of conditions) {
            if ('or' in condition) {
                assertFlatOrConditions(condition.or);
                const branches = condition.or.map((child) => this.compileWhereClause([child], bind));
                clauses.push(`(${branches.join(' OR ')})`);
                continue;
            }
            const { field, operator, value } = condition;
            const op = operator.toLowerCase() as BaseQueryOperator;
            this.validateField(field);
            if (op === '=' && value === null) {
                clauses.push(`${field} IS NULL`);
                continue;
            }
            if (op === 'path_descendant_or_self') {
                const pathClauses = normalizePathDescendantOrSelfValues(value).map((pathValue) => {
                    const [normalizedPath, descendantPattern] = pathDescendantOrSelfSqlValues(pathValue);
                    return `(${field} = ${bind(normalizedPath)} OR ${this.buildLiteralLikeClause(field, descendantPattern, bind)})`;
                });
                clauses.push(pathClauses.length === 1 ? pathClauses[0] : `(${pathClauses.join(' OR ')})`);
            } else if (op === 'in' || op === 'notin') {
                if (!Array.isArray(value)) throw new Error(`${operator} requires array`);
                if (value.length === 0) {
                    clauses.push(op === 'in' ? '1 = 0' : '1 = 1');
                } else {
                    const placeholders = value.map((entry) => bind(entry)).join(', ');
                    clauses.push(`${field} ${op === 'in' ? 'IN' : 'NOT IN'} (${placeholders})`);
                }
            } else if (op === 'between' || op === 'notbetween') {
                if (!Array.isArray(value) || value.length !== 2) throw new Error(`${operator} requires [min, max]`);
                clauses.push(
                    `${field} ${op === 'between' ? 'BETWEEN' : 'NOT BETWEEN'} ${bind(value[0])} AND ${bind(value[1])}`
                );
            } else if (op === '!=') {
                clauses.push(`${field} <> ${bind(value)}`);
            } else if (op === 'contains_literal') {
                clauses.push(this.buildLiteralLikeClause(field, literalContainsPattern(value), bind));
            } else if (op === 'like') {
                clauses.push(`${field} LIKE ${bind(value)}`);
            } else if (op === 'notlike') {
                clauses.push(`${field} NOT LIKE ${bind(value)}`);
            } else {
                clauses.push(`${field} ${op} ${bind(value)}`);
            }
        }
        return clauses.length > 0 ? clauses.join(' AND ') : '1=1';
    }
}

export default BaseIndexDBArkdata;
