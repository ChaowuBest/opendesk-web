import { describe, expect, test } from '@jest/globals';
import os from 'os';
import path from 'path';
import fs from 'fs';
import {
    ARKDATA_SCOPED_SEARCH_BATCH_SIZE,
    BaseStorage,
    ColumnSchema,
    Item
} from '../../../../main/services/storage/abstract-storage.js';
import { BaseIndexDBArkdata } from '../../../../main/services/storage/base-index-db-arkdata.js';
import { BaseIndexDBWasm } from '../../../../main/services/storage/base-index-db-wasm.js';
import { VectorIndexDBArkdata } from '../../../../main/services/storage/vector-index-db-arkdata.js';
import { ChunkIndexDBArkdata } from '../../../../main/services/storage/chunk-index-db-arkdata.js';
import { createBaseIndexDB, probeBaseIndexStore } from '../../../../main/services/storage/base-index-db-factory.js';
import {
    LanceDbLoadError,
    lancedbNativeAvailable,
    lanceDirOf
} from '../../../../main/services/storage/lance-maintenance-core.js';
import { selectStorageBackend } from '../../../../main/services/storage/platform.js';
import { setArkdataDatabaseKit } from '../../../../main/services/storage/arkdata-bridge.js';
import { VectorIndexDBHm } from '../../../../main/services/storage/vector-index-db-hm.js';
import { ChunkIndexDBHm } from '../../../../main/services/storage/chunk-index-db-hm.js';
import {
    escapeSqlLikePattern,
    normalizePathDescendantOrSelfValue,
    normalizePathDescendantOrSelfValues,
    pathDescendantOrSelfSqlValues
} from '../../../../main/services/storage/path-scope.js';
import { toArkDataDbPath } from '../../../../main/services/storage/arkdata-path.js';
import { toWasmDbPath } from '../../../../main/services/storage/wasm-path.js';
import type { DatabaseKit } from '../../../../platforms/bridges/common.js';

function sortRowsForSql(rows: Record<string, any>[], sql: string): Record<string, any>[] {
    const sorted = rows.map((row) => ({ ...row }));
    const normalized = sql.replace(/\s+/g, ' ').toUpperCase();
    if (normalized.includes('ORDER BY FILENAME ASC, ITEM_ID ASC')) {
        return sorted.sort((left, right) => {
            const byFilename = String(left.filename).localeCompare(String(right.filename));
            return byFilename !== 0 ? byFilename : String(left.item_id).localeCompare(String(right.item_id));
        });
    }
    if (normalized.includes('ORDER BY ITEM_ID ASC')) {
        return sorted.sort((left, right) => String(left.item_id).localeCompare(String(right.item_id)));
    }
    return sorted;
}

type PreparedCall = {
    sql: string;
    params: any[];
    opts?: any;
};

type PreparedManyBatchedCall = {
    sql: string;
    rows: any[][];
    opts?: any;
};

type FakeArkDataContext = {
    queries: string[];
    executePreparedCalls: PreparedCall[];
    executePreparedManyBatchedCalls: PreparedManyBatchedCall[];
    rows: Record<string, any>[];
};

function arkParamValue(param: any): any {
    if (param && typeof param === 'object' && param.t === 'scalar') return param.v;
    return param;
}

function arkParamValues(params: any[] | undefined): any[] {
    return (params ?? []).map((param) => arkParamValue(param));
}

function cloneRows(rows: Record<string, any>[]): Record<string, any>[] {
    return rows.map((row) => ({ ...row }));
}

function applyInsertSql(rows: Record<string, any>[], sql: string, values: any[]): number {
    const match = /^\s*INSERT\s+INTO\s+base_index\s+\(([^)]+)\)\s+VALUES\s+\(([^)]+)\)\s*$/i.exec(sql);
    if (!match) throw new Error(`fake ArkData INSERT only supports fixed base_index shape: ${sql}`);
    const columns = match[1].split(',').map((column) => column.trim());
    const row: Record<string, any> = {};
    columns.forEach((column, index) => {
        row[column] = values[index];
    });
    const itemId = String(row.item_id);
    if (rows.some((existing) => String(existing.item_id) === itemId)) return 0;
    rows.push(row);
    return 1;
}

function applyUpdateSql(rows: Record<string, any>[], sql: string, values: any[]): number {
    const equalMatch = /^\s*UPDATE\s+base_index\s+SET\s+(.+)\s+WHERE\s+item_id\s*=\s*\?\s*$/i.exec(sql);
    const inMatch = /^\s*UPDATE\s+base_index\s+SET\s+(.+)\s+WHERE\s+item_id\s+IN\s*\(([^)]+)\)\s*$/i.exec(sql);
    const match = equalMatch ?? inMatch;
    if (!match) throw new Error(`fake ArkData UPDATE only supports base_index UPDATE by item_id: ${sql}`);
    const assignments = match[1].split(',').map((assignment) => {
        const assignmentMatch = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\?\s*$/.exec(assignment);
        if (!assignmentMatch) throw new Error(`fake ArkData UPDATE assignment needs "column = ?": ${assignment}`);
        return assignmentMatch[1];
    });
    const idCount = equalMatch ? 1 : inMatch![2].split(',').length;
    if (!equalMatch && !inMatch![2].split(',').every((placeholder) => placeholder.trim() === '?')) {
        throw new Error(`fake ArkData IN clause expects placeholders: ${sql}`);
    }
    if (values.length !== assignments.length + idCount) {
        throw new Error(`fake ArkData UPDATE param count mismatch: ${sql}`);
    }
    const ids = new Set(Array.from({ length: idCount }, (_, index) => String(values[assignments.length + index])));
    let count = 0;
    for (const row of rows) {
        if (!ids.has(String(row.item_id))) continue;
        assignments.forEach((column, index) => {
            row[column] = values[index];
        });
        count++;
    }
    return count;
}

function applyDeleteSql(rows: Record<string, any>[], sql: string, values: any[]): number {
    const match = /^\s*DELETE\s+FROM\s+base_index\s+WHERE\s+item_id\s+IN\s*\(([^)]+)\)\s*$/i.exec(sql);
    if (!match) throw new Error(`fake ArkData DELETE only supports base_index DELETE by item_id: ${sql}`);
    const idCount = match[1].split(',').length;
    if (!match[1].split(',').every((placeholder) => placeholder.trim() === '?')) {
        throw new Error(`fake ArkData DELETE IN clause expects placeholders: ${sql}`);
    }
    if (values.length !== idCount) {
        throw new Error(`fake ArkData DELETE param count mismatch: ${sql}`);
    }
    const ids = new Set(values.map((value) => String(value)));
    const before = rows.length;
    for (let index = rows.length - 1; index >= 0; index--) {
        if (ids.has(String(rows[index].item_id))) rows.splice(index, 1);
    }
    return before - rows.length;
}

function applyPreparedSql(rows: Record<string, any>[], sql: string, params: any[]): number {
    if (/^\s*INSERT\s+INTO\s+base_index\b/i.test(sql)) {
        return applyInsertSql(rows, sql, params);
    }
    if (/^\s*UPDATE\s+base_index\s+SET\b/i.test(sql)) {
        return applyUpdateSql(rows, sql, params);
    }
    if (/^\s*DELETE\s+FROM\s+base_index\s+WHERE\s+item_id\s+IN\b/i.test(sql)) {
        return applyDeleteSql(rows, sql, params);
    }
    return 0;
}

function selectBaseIndexRows(rows: Record<string, any>[], sql: string, params: any[] = []): Record<string, any>[] {
    let selected = cloneRows(rows);
    if (/\bWHERE\s+item_id\s+IN\s*\(/i.test(sql)) {
        const ids = new Set(params.map((value) => String(value)));
        selected = selected.filter((row) => ids.has(String(row.item_id)));
    } else if (/\bWHERE\s+item_id\s*=\s*\?/i.test(sql)) {
        selected = selected.filter((row) => String(row.item_id) === String(params[0]));
    }
    const limit = /\bLIMIT\s+(\d+)\b/i.exec(sql);
    const offset = /\bOFFSET\s+(\d+)\b/i.exec(sql);
    if (!limit) return sortRowsForSql(selected, sql);
    const limitValue = Number(limit[1]);
    const offsetValue = offset ? Number(offset[1]) : 0;
    return sortRowsForSql(selected, sql).slice(offsetValue, offsetValue + limitValue);
}

async function withFakeArkDataKit<T>(
    seedRows: Record<string, any>[],
    fn: (context: FakeArkDataContext) => Promise<T>
): Promise<T> {
    const context: FakeArkDataContext = {
        queries: [],
        executePreparedCalls: [],
        executePreparedManyBatchedCalls: [],
        rows: cloneRows(seedRows)
    };
    const fakeKit = {
        available: async () => true,
        execSql: async () => {},
        execSqlParams: async () => {},
        querySqlShort: async (_storeId: string, sql: string) => {
            context.queries.push(sql);
            return [];
        },
        openStore: async () => {},
        closeStore: async () => {},
        executePrepared: async (_storeId: string, sql: string, params: any[], opts?: any) => {
            const values = arkParamValues(params);
            context.executePreparedCalls.push({ sql, params: values, opts });
            return { affectedRows: applyPreparedSql(context.rows, sql, values) };
        },
        executePreparedMany: async () => ({ affectedRows: 0 }),
        executePreparedManyBatched: async (_storeId: string, sql: string, rowParams: any[][], opts?: any) => {
            const valueRows = rowParams.map((params) => arkParamValues(params));
            context.executePreparedManyBatchedCalls.push({ sql, rows: valueRows, opts });
            const affectedRows = valueRows.reduce(
                (count, values) => count + applyPreparedSql(context.rows, sql, values),
                0
            );
            return { affectedRows };
        },
        queryPrepared: async (_storeId: string, sql: string, params: any[] = []) => {
            context.queries.push(sql);
            if (/^\s*SELECT\s+meta_value\s+FROM\s+__schema_meta_safe\b/i.test(sql)) {
                return [];
            }
            if (/^\s*SELECT\s+\*\s+FROM\s+base_index\b/i.test(sql)) {
                return selectBaseIndexRows(context.rows, sql, arkParamValues(params));
            }
            if (/^\s*SELECT\s+COUNT\(\*\)\s+AS\s+count\s+FROM\s+base_index\b/i.test(sql)) {
                return [{ count: selectBaseIndexRows(context.rows, sql, arkParamValues(params)).length }];
            }
            return [];
        },
        beginTransaction: async () => ({ id: 'fake-tx' }),
        commitTransaction: async () => {},
        rollbackTransaction: async () => {},
        transaction: async (_storeId: string, txFn: (tx: { id: string }) => Promise<any>) => txFn({ id: 'fake-tx' }),
        bm25Query: async () => ({ hits: [] })
    } as unknown as DatabaseKit;
    const previous = setArkdataDatabaseKit(fakeKit);
    try {
        return await fn(context);
    } finally {
        setArkdataDatabaseKit(previous);
    }
}

function createFakeArkDataBaseIndexDB(name: string): BaseIndexDBArkdata {
    return new BaseIndexDBArkdata(`/tmp/${name}.db`, {
        columns: {
            item_id: { type: 'TEXT' },
            item_type: { type: 'TEXT' },
            filename: { type: 'TEXT' },
            size: { type: 'INTEGER' },
            mtime: { type: 'INTEGER' }
        },
        needIndexers: {}
    });
}

function rowById(context: FakeArkDataContext, itemId: string): Record<string, any> {
    const row = context.rows.find((candidate) => String(candidate.item_id) === itemId);
    if (!row) throw new Error(`expected fake base_index row for item_id=${itemId}`);
    return row;
}

function preparedBaseIndexWrites(context: FakeArkDataContext): PreparedCall[] {
    return context.executePreparedCalls.filter((call) =>
        /^\s*(INSERT\s+INTO\s+base_index|UPDATE\s+base_index\s+SET)\b/i.test(call.sql)
    );
}

function expectBatchedBaseIndexWritesUseFakeTx(calls: PreparedManyBatchedCall[]): void {
    for (const call of calls.filter((candidate) =>
        /^\s*(INSERT\s+INTO\s+base_index|UPDATE\s+base_index\s+SET)\b/i.test(candidate.sql)
    )) {
        expect(call.opts?.txId).toBe('fake-tx');
        expect(call.opts?.maxRows).toBe(1000);
    }
}

const pathScopeSchema: ColumnSchema = {
    columns: { item_id: { type: 'TEXT' }, item_type: { type: 'TEXT' } },
    needIndexers: {}
};

const pathScopeRows: Item[] = [
    { item_id: '/a/b', item_type: 'file' },
    { item_id: '/a/b/file.txt', item_type: 'file' },
    { item_id: '/a/bb/file.txt', item_type: 'file' },
    { item_id: '/a/%_dir', item_type: 'file' },
    { item_id: '/a/%_dir/child.txt', item_type: 'file' },
    { item_id: '/a/xxdir/child.txt', item_type: 'file' },
    { item_id: '/a/dir\\name', item_type: 'file' },
    { item_id: '/a/dir\\name/child.txt', item_type: 'file' },
    { item_id: '/a/dirname/child.txt', item_type: 'file' },
    { item_id: 'C:/', item_type: 'file' },
    { item_id: 'C:/folder/file.txt', item_type: 'file' },
    { item_id: '/union/file.txt', item_type: 'file' },
    { item_id: '/union/memory.txt', item_type: 'memory' }
];

async function expectPathOperator(db: {
    insertMany(records: Record<string, any>[]): Promise<number>;
    search(conditions: any[]): Promise<Record<string, any>[]>;
    count(conditions?: any[]): Promise<number>;
    close(): void;
}) {
    await db.insertMany(pathScopeRows);
    const condition = (value: unknown) => [{ field: 'item_id', operator: 'path_descendant_or_self', value }];

    expect((await db.search(condition('/a/b/'))).map((row) => row.item_id).sort()).toEqual(['/a/b', '/a/b/file.txt']);
    expect((await db.search(condition('/a/%_dir'))).map((row) => row.item_id).sort()).toEqual([
        '/a/%_dir',
        '/a/%_dir/child.txt'
    ]);
    expect((await db.search(condition('/a/dir\\name'))).map((row) => row.item_id).sort()).toEqual([
        '/a/dir\\name',
        '/a/dir\\name/child.txt'
    ]);
    expect(await db.count(condition('C:/'))).toBe(2);
    await expect(db.search(condition(''))).rejects.toThrow(/non-empty string/);
    await expect(db.search(condition(42))).rejects.toThrow(/non-empty string/);

    expect((await db.search(condition(['/a/b/', 'C:/']))).map((row) => row.item_id).sort()).toEqual(
        ['/a/b', '/a/b/file.txt', 'C:/', 'C:/folder/file.txt'].sort()
    );

    expect((await db.search(condition(['/a/%_dir', '/a/dir\\name']))).map((row) => row.item_id).sort()).toEqual(
        ['/a/%_dir', '/a/%_dir/child.txt', '/a/dir\\name', '/a/dir\\name/child.txt'].sort()
    );

    const grouped = await db.search([
        {
            field: 'item_id',
            operator: 'path_descendant_or_self',
            value: ['/a/b', '/union']
        },
        { field: 'item_type', operator: '=', value: 'file' }
    ]);
    expect(grouped.map((row) => row.item_id).sort()).toEqual(['/a/b', '/a/b/file.txt', '/union/file.txt']);

    await expect(db.search(condition([]))).rejects.toThrow(/non-empty string/);
    await expect(db.search(condition(['/a/b', '']))).rejects.toThrow(/non-empty string/);
    await expect(db.search(condition(['/a/b', 42]))).rejects.toThrow(/non-empty string/);
    await expect(db.search(condition('///'))).rejects.toThrow(/non-empty string/);
    await expect(db.search(condition('C:////'))).rejects.toThrow(/non-empty string/);
}

describe('storage backends', () => {
    test('storage backend metadata flags', () => {
        expect(ARKDATA_SCOPED_SEARCH_BATCH_SIZE).toBe(5000);
        expect((VectorIndexDBHm as any).backend).toBe('native');
        expect((ChunkIndexDBHm as any).backend).toBe('native');
    });

    test('BaseStorage columns are reconciled with missing columns and is idempotent', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ensurecols-'));
        const dbPath = path.join(dir, 'b.db');
        try {
            const v1 = await createBaseIndexDB(dbPath, {
                columns: { item_id: { type: 'TEXT' }, item_type: { type: 'TEXT' } },
                needIndexers: {}
            });
            await v1.insert({ item_id: 'a', item_type: 'file' });
            await v1.close();

            const v2 = await createBaseIndexDB(dbPath, {
                columns: {
                    item_id: { type: 'TEXT' },
                    item_type: { type: 'TEXT' },
                    embedded: { type: 'INTEGER', nullable: false, defaultValue: 0 }
                },
                needIndexers: {}
            });
            const row = await v2.findById('a');
            expect(row?.embedded).toBe(0);
            await v2.close();

            // idempotent — opening a third time must not throw
            const v3 = await createBaseIndexDB(dbPath, {
                columns: {
                    item_id: { type: 'TEXT' },
                    item_type: { type: 'TEXT' },
                    embedded: { type: 'INTEGER', nullable: false, defaultValue: 0 }
                },
                needIndexers: {}
            });
            expect(v3).toBeTruthy();
            await v3.close();
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('BaseStorage search respects limit and order', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basestorage-search-limit-'));
        const schema: ColumnSchema = {
            columns: {
                item_id: { type: 'TEXT' },
                item_type: { type: 'TEXT' },
                filename: { type: 'TEXT' }
            },
            needIndexers: {
                filename: [{ indexer: 'BaseIndexer' }]
            }
        };
        const storage = new BaseStorage('search-limit', schema, dir);
        await storage.initialize();
        try {
            const items: Item[] = Array.from({ length: 5 }, (_, i) => ({
                item_id: `file-${i + 1}`,
                item_type: 'file',
                filename: `file-${i + 1}.txt`
            }));
            await storage.insert(items);

            const result = await storage.search(
                [{ indexer: 'BaseIndexer', field: 'filename', operator: 'like', value: '%file%' }],
                { limit: 2, orderBy: { field: 'filename', direction: 'ASC' } }
            );

            expect(result.items.length).toBe(2);
            expect(result.items.map((it) => it.item.filename)).toEqual(['file-1.txt', 'file-2.txt']);
        } finally {
            await storage.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('path scope helpers normalize and escape paths', () => {
        expect(normalizePathDescendantOrSelfValue('/')).toBe('/');
        expect(normalizePathDescendantOrSelfValue('C:/')).toBe('C:/');
        expect(normalizePathDescendantOrSelfValue('//server/share/')).toBe('//server/share');
        expect(normalizePathDescendantOrSelfValue('/a/b///')).toBe('/a/b');
        expect(escapeSqlLikePattern('/a/%_dir\\name')).toBe('/a/\\%\\_dir\\\\name');
        expect(pathDescendantOrSelfSqlValues('/')).toEqual(['/', '/%']);
        expect(pathDescendantOrSelfSqlValues('C:/')).toEqual(['C:/', 'C:/%']);
        expect(() => normalizePathDescendantOrSelfValue('')).toThrow(/non-empty string/);
        expect(() => normalizePathDescendantOrSelfValue(1)).toThrow(/non-empty string/);
        expect(normalizePathDescendantOrSelfValues('/a/b///')).toEqual(['/a/b']);
        expect(normalizePathDescendantOrSelfValues(['/a/b///', 'C:/'])).toEqual(['/a/b', 'C:/']);
        expect(() => normalizePathDescendantOrSelfValues([])).toThrow(/non-empty string/);
        expect(() => normalizePathDescendantOrSelfValues(['/a', ''])).toThrow(/non-empty string/);
        expect(() => normalizePathDescendantOrSelfValues(['/a', 42])).toThrow(/non-empty string/);
        expect(() => normalizePathDescendantOrSelfValues('///')).toThrow(/non-empty string/);
        expect(() => normalizePathDescendantOrSelfValues('C:////')).toThrow(/non-empty string/);
    });

    test('BaseIndexDB factory path descendant_or_self operator', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-path-scope-'));
        const db = await createBaseIndexDB(path.join(dir, 'base-index.db'), pathScopeSchema);
        try {
            await expectPathOperator(db as any);
        } finally {
            await db.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('BaseIndexDBWasm path descendant_or_self operator', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wasm-path-scope-'));
        const db = new BaseIndexDBWasm(path.join(dir, 'base-index.db'), pathScopeSchema);
        try {
            await expectPathOperator(db as any);
        } finally {
            db.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('BaseIndexDBArkdata path descendant_or_self bindings', async () => {
        const calls: Array<{ sql: string; params: unknown[] }> = [];
        const fakeKit = {
            available: async () => true,
            execSql: async () => {},
            execSqlParams: async () => {},
            querySqlShort: async () => [],
            openStore: async () => {},
            closeStore: async () => {},
            executePrepared: async () => ({ affectedRows: 0 }),
            executePreparedMany: async () => ({ affectedRows: 0 }),
            executePreparedManyBatched: async () => ({ affectedRows: 0 }),
            queryPrepared: async (_storeId: string, sql: string, params: any[] = []) => {
                calls.push({ sql, params });
                if (/COUNT\(\*\)/i.test(sql)) return [{ count: 0 }];
                return [];
            },
            beginTransaction: async () => ({ id: 'fake-tx' }),
            commitTransaction: async () => {},
            rollbackTransaction: async () => {},
            transaction: async (_storeId: string, txFn: (tx: { id: string }) => Promise<any>) => txFn({ id: 'fake-tx' })
        } as unknown as DatabaseKit;
        const previous = setArkdataDatabaseKit(fakeKit);
        const db = new BaseIndexDBArkdata('/tmp/fake-arkdata-path-scope.db', pathScopeSchema);
        try {
            const condition = [
                {
                    field: 'item_id',
                    operator: 'path_descendant_or_self' as const,
                    value: ['/a/%_dir/', '/b/_root/']
                }
            ];

            await db.search(condition);
            await db.count(condition);

            const scopedCalls = calls.filter((call) => call.sql.includes('ESCAPE'));
            expect(scopedCalls.length).toBeGreaterThanOrEqual(2);
            for (const call of scopedCalls) {
                // The vector SDK needs escaped wildcards in a literal pattern. Equality still binds each root.
                expect(call.sql).toContain(
                    "((item_id = ? OR item_id LIKE '/a/ % _dir/%' ESCAPE ' ') OR (item_id = ? OR item_id LIKE '/b/ _root/%' ESCAPE ' '))"
                );
                expect(call.params.slice(0, 2)).toEqual([
                    { t: 'scalar', v: '/a/%_dir' },
                    { t: 'scalar', v: '/b/_root' }
                ]);
            }

            const manyRoots = Array.from({ length: 64 }, (_, index) => `/root-${index}`);
            await db.search([
                {
                    field: 'item_id',
                    operator: 'path_descendant_or_self' as const,
                    value: manyRoots
                }
            ]);
            const manyCall = calls.filter((call) => call.sql.includes('ESCAPE')).at(-1);
            expect(manyCall).toBeDefined();
            expect(manyCall!.sql.match(/item_id = \?/g) ?? []).toHaveLength(64);
            expect(manyCall!.params).toHaveLength(128);

            const queryCountBeforeInvalid = calls.length;
            for (const value of [[], '///', 'C:////']) {
                await expect(
                    db.search([
                        {
                            field: 'item_id',
                            operator: 'path_descendant_or_self' as const,
                            value
                        }
                    ])
                ).rejects.toThrow(/non-empty string/);
            }
            expect(calls.length).toBe(queryCountBeforeInvalid);
        } finally {
            await db.close();
            setArkdataDatabaseKit(previous);
        }
    });

    test('base index store probe reports missing without creating a sqlite file', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'base-probe-missing-'));
        const dbPath = path.join(dir, 'base-index.db');
        try {
            const result = await probeBaseIndexStore(dbPath);

            expect(result).toBe('missing');
            expect(fs.existsSync(dbPath)).toBe(false);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('base index store probe reports existing store', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'base-probe-existing-'));
        const dbPath = path.join(dir, 'base-index.db');
        try {
            const db = await createBaseIndexDB(dbPath, {
                columns: { item_id: { type: 'TEXT' }, item_type: { type: 'TEXT' } },
                needIndexers: {}
            });
            await db.close();

            expect(await probeBaseIndexStore(dbPath)).toBe('exists');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    const semanticSchema: ColumnSchema = {
        columns: {
            item_id: { type: 'TEXT' },
            item_type: { type: 'TEXT' },
            filename: { type: 'TEXT' },
            chunk_text: { type: 'TEXT' }
        },
        needIndexers: {
            filename: [{ indexer: 'VectorIndexer', options: { dim: 4 } }],
            chunk_text: [{ indexer: 'ChunkIndexer', options: { dim: 4 } }]
        }
    };

    test('BaseStorage probeIndexers tracks semantic index initialization and removal', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-probe-indexers-'));
        const storage = new BaseStorage('probe-indexers', semanticSchema, dir);
        try {
            expect(await storage.probeBaseIndexStore()).toBe('missing');
            expect(await storage.probeIndexers(['VectorIndexer', 'ChunkIndexer'])).toEqual({
                VectorIndexer: 'missing',
                ChunkIndexer: 'missing'
            });

            if (selectStorageBackend('vector') === 'lancedb' && !lancedbNativeAvailable()) {
                await expect(storage.initialize()).rejects.toBeInstanceOf(LanceDbLoadError);
                return;
            }

            await storage.initialize();
            expect(await storage.probeBaseIndexStore()).toBe('exists');
            expect(await storage.probeIndexers(['VectorIndexer', 'ChunkIndexer'])).toEqual({
                VectorIndexer: 'exists',
                ChunkIndexer: 'exists'
            });

            await storage.dropIndexers(['VectorIndexer', 'ChunkIndexer']);
            expect(await storage.probeIndexers(['VectorIndexer', 'ChunkIndexer'])).toEqual({
                VectorIndexer: 'missing',
                ChunkIndexer: 'missing'
            });
            expect(await storage.probeBaseIndexStore()).toBe('exists');
        } finally {
            await storage.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('ArkData Db path uses the formal database suffix', () => {
        expect(toArkDataDbPath('/tmp/base-index.db')).toBe('/tmp/base-index-arkdata-database.db');
        expect(toArkDataDbPath('/tmp/vector-index.db')).toBe('/tmp/vector-index-arkdata-database.db');
        expect(toArkDataDbPath('/tmp/chunk-index.db')).toBe('/tmp/chunk-index-arkdata-database.db');
        expect(toArkDataDbPath('/tmp/base-index-arkdata-database.db')).toBe('/tmp/base-index-arkdata-database.db');
    });

    test('ArkData findAll paginates unbounded search', async () => {
        const rows = Array.from({ length: 12001 }, (_, index) => {
            const itemNumber = 12001 - index;
            return {
                item_id: `file-${String(itemNumber).padStart(5, '0')}`,
                item_type: 'file',
                filename: `file-${index + 1}.txt`
            };
        });

        await withFakeArkDataKit(rows, async (context) => {
            const db = new BaseIndexDBArkdata('/tmp/fake-arkdata-unbounded.db', {
                columns: {
                    item_id: { type: 'TEXT' },
                    item_type: { type: 'TEXT' },
                    filename: { type: 'TEXT' }
                },
                needIndexers: {}
            });

            try {
                const result = await db.search([]);

                expect(result).toHaveLength(12001);
                expect(result[0].item_id).toBe('file-00001');
                expect(result[12000].item_id).toBe('file-12001');
                expect(context.queries.some((sql) => /ORDER BY\s+item_id\s+ASC/i.test(sql))).toBe(true);
                expect(context.queries.some((sql) => /\bOFFSET\s+0\b/i.test(sql))).toBe(true);
                expect(context.queries.some((sql) => /\bOFFSET\s+5000\b/i.test(sql))).toBe(true);
                expect(context.queries.some((sql) => /\bOFFSET\s+10000\b/i.test(sql))).toBe(true);
            } finally {
                await db.close();
            }
        });
    });

    test('ArkData findAll preserves small explicit limit SQL shape', async () => {
        const rows = Array.from({ length: 3000 }, (_, index) => ({
            item_id: `small-${String(index + 1).padStart(5, '0')}`,
            item_type: 'file',
            filename: `small-${index + 1}.txt`
        }));

        await withFakeArkDataKit(rows, async (context) => {
            const db = new BaseIndexDBArkdata('/tmp/fake-arkdata-small-limit.db', {
                columns: {
                    item_id: { type: 'TEXT' },
                    item_type: { type: 'TEXT' },
                    filename: { type: 'TEXT' }
                },
                needIndexers: {}
            });

            try {
                const result = await db.search([], { limit: 1200 });
                const dataQueries = context.queries.filter((sql) => /\bFROM\s+base_index\b/i.test(sql));

                expect(result).toHaveLength(1200);
                expect(dataQueries).toHaveLength(1);
                expect(dataQueries[0]).toMatch(/\bLIMIT\s+1200\b/i);
                expect(dataQueries[0]).not.toMatch(/\bORDER\s+BY\b/i);
            } finally {
                await db.close();
            }
        });
    });

    test('ArkData findAll paginates explicit limit greater than the cap', async () => {
        const rows = Array.from({ length: 13000 }, (_, index) => {
            const itemNumber = 13000 - index;
            return {
                item_id: `large-${String(itemNumber).padStart(5, '0')}`,
                item_type: 'file',
                filename: `large-${index + 1}.txt`
            };
        });

        await withFakeArkDataKit(rows, async (context) => {
            const db = new BaseIndexDBArkdata('/tmp/fake-arkdata-large-limit.db', {
                columns: {
                    item_id: { type: 'TEXT' },
                    item_type: { type: 'TEXT' },
                    filename: { type: 'TEXT' }
                },
                needIndexers: {}
            });

            try {
                const result = await db.search([], { limit: 12000 });

                expect(result).toHaveLength(12000);
                expect(result[0].item_id).toBe('large-00001');
                expect(result[11999].item_id).toBe('large-12000');
                expect(context.queries.some((sql) => /\bLIMIT\s+5000\s+OFFSET\s+0\b/i.test(sql))).toBe(true);
                expect(context.queries.some((sql) => /\bLIMIT\s+5000\s+OFFSET\s+5000\b/i.test(sql))).toBe(true);
                expect(context.queries.some((sql) => /\bLIMIT\s+2000\s+OFFSET\s+10000\b/i.test(sql))).toBe(true);
            } finally {
                await db.close();
            }
        });
    });

    test('ArkData findAll paginates explicit offset', async () => {
        const rows = Array.from({ length: 9000 }, (_, index) => {
            const itemNumber = 9000 - index;
            return {
                item_id: `offset-${String(itemNumber).padStart(5, '0')}`,
                item_type: 'file',
                filename: `offset-${index + 1}.txt`
            };
        });

        await withFakeArkDataKit(rows, async (context) => {
            const db = new BaseIndexDBArkdata('/tmp/fake-arkdata-offset.db', {
                columns: {
                    item_id: { type: 'TEXT' },
                    item_type: { type: 'TEXT' },
                    filename: { type: 'TEXT' }
                },
                needIndexers: {}
            });

            try {
                const result = await db.search([], { limit: 1200, offset: 6000 });

                expect(result).toHaveLength(1200);
                expect(result[0].item_id).toBe('offset-06001');
                expect(result[1199].item_id).toBe('offset-07200');
                expect(context.queries.some((sql) => /ORDER BY\s+item_id\s+ASC/i.test(sql))).toBe(true);
                expect(context.queries.some((sql) => /\bLIMIT\s+1200\b/i.test(sql))).toBe(true);
                expect(context.queries.some((sql) => /\bOFFSET\s+6000\b/i.test(sql))).toBe(true);
            } finally {
                await db.close();
            }
        });
    });

    test('ArkData semantic filters use exact IN SQL', async () => {
        const queries: Array<{ sql: string; params: any[] }> = [];
        const fakeKit = {
            available: async () => true,
            execSql: async () => {},
            execSqlParams: async () => {},
            querySqlShort: async () => [],
            openStore: async () => {},
            closeStore: async () => {},
            executePrepared: async () => ({ affectedRows: 0 }),
            executePreparedMany: async () => ({ affectedRows: 0 }),
            executePreparedManyBatched: async () => ({ affectedRows: 0 }),
            queryPrepared: async (_storeId: string, sql: string, params: any[] = []) => {
                queries.push({ sql, params });
                return [];
            },
            beginTransaction: async () => ({ id: 'fake-tx' }),
            commitTransaction: async () => {},
            rollbackTransaction: async () => {},
            transaction: async (_storeId: string, txFn: (tx: { id: string }) => Promise<any>) => txFn({ id: 'fake-tx' })
        } as unknown as DatabaseKit;
        const previous = setArkdataDatabaseKit(fakeKit);
        try {
            await new VectorIndexDBArkdata('/tmp/scoped-vector-sql.db', 4).search(
                [1, 0, 0, 0],
                { columnName: 'filename', topK: 2 },
                ['a', 'b']
            );
            await new ChunkIndexDBArkdata('/tmp/scoped-chunk-sql.db', 4).search([1, 0, 0, 0], { topK: 2 }, ['a', 'b']);
        } finally {
            setArkdataDatabaseKit(previous);
        }
        const [vector, chunk] = queries;
        expect(vector.sql).toMatch(/WHERE item_type = \? AND item_id IN \(\?, ?\?\)/);
        expect(vector.params).toHaveLength(5);
        expect(chunk.sql).toMatch(/WHERE item_id IN \(\?, ?\?\)/);
        expect(chunk.params).toHaveLength(4);
    });

    test('ArkData insertMany batches same shape', async () => {
        await withFakeArkDataKit([], async (context) => {
            const db = createFakeArkDataBaseIndexDB('fake-arkdata-insert-many-same-shape');
            try {
                const inserted = await db.insertMany([
                    { item_id: 'a', item_type: 'file', filename: 'a.txt', size: 10 },
                    { item_id: 'b', item_type: 'file', filename: 'b.txt', size: 20 }
                ]);

                expect(inserted).toBe(2);
                expect(context.executePreparedManyBatchedCalls).toHaveLength(1);
                expectBatchedBaseIndexWritesUseFakeTx(context.executePreparedManyBatchedCalls);
                expect(preparedBaseIndexWrites(context)).toHaveLength(0);
                expect(context.executePreparedManyBatchedCalls[0].sql).toMatch(
                    /^INSERT INTO base_index \(item_id, item_type, filename, size\) VALUES \(\?, \?, \?, \?\)$/
                );
                expect(context.executePreparedManyBatchedCalls[0].rows).toEqual([
                    ['a', 'file', 'a.txt', 10],
                    ['b', 'file', 'b.txt', 20]
                ]);
                expect(rowById(context, 'a')).toEqual({
                    item_id: 'a',
                    item_type: 'file',
                    filename: 'a.txt',
                    size: 10
                });
                expect(rowById(context, 'b')).toEqual({
                    item_id: 'b',
                    item_type: 'file',
                    filename: 'b.txt',
                    size: 20
                });
            } finally {
                await db.close();
            }
        });
    });

    test('ArkData insertMany splits different insert shapes', async () => {
        await withFakeArkDataKit([], async (context) => {
            const db = createFakeArkDataBaseIndexDB('fake-arkdata-insert-many-split-shapes');
            try {
                const inserted = await db.insertMany([
                    { item_id: 'a', item_type: 'file', filename: 'a.txt' },
                    { item_id: 'b', item_type: 'file', filename: 'b.txt', size: 20 },
                    { item_id: 'c', item_type: 'file', filename: 'c.txt' }
                ]);

                expect(inserted).toBe(3);
                expect(context.executePreparedManyBatchedCalls).toHaveLength(2);
                expectBatchedBaseIndexWritesUseFakeTx(context.executePreparedManyBatchedCalls);
                expect(preparedBaseIndexWrites(context)).toHaveLength(0);
                expect(
                    context.executePreparedManyBatchedCalls
                        .map((call) => call.rows.length)
                        .sort((left, right) => left - right)
                ).toEqual([1, 2]);
                expect(
                    context.executePreparedManyBatchedCalls.some(
                        (call) =>
                            call.sql === 'INSERT INTO base_index (item_id, item_type, filename) VALUES (?, ?, ?)' &&
                            call.rows.length === 2
                    )
                ).toBe(true);
                expect(
                    context.executePreparedManyBatchedCalls.some(
                        (call) =>
                            call.sql ===
                                'INSERT INTO base_index (item_id, item_type, filename, size) VALUES (?, ?, ?, ?)' &&
                            call.rows.length === 1
                    )
                ).toBe(true);
                expect(rowById(context, 'b').size).toBe(20);
            } finally {
                await db.close();
            }
        });
    });

    test('ArkData upsertMany handles mixed insert, update and noop rows', async () => {
        await withFakeArkDataKit(
            [
                { item_id: 'existing-update', item_type: 'file', filename: 'old.txt', size: 10 },
                { item_id: 'existing-noop', item_type: 'file', filename: 'same.txt', size: 20 }
            ],
            async (context) => {
                const db = createFakeArkDataBaseIndexDB('fake-arkdata-upsert-many-mixed');
                try {
                    const changed = await db.upsertMany([
                        { item_id: 'new-row', item_type: 'file', filename: 'new.txt', size: 30 },
                        { item_id: 'existing-update', item_type: 'file', filename: 'newer.txt', size: 10 },
                        { item_id: 'existing-noop', item_type: 'file', filename: 'same.txt', size: 20 }
                    ]);

                    expect(changed).toBe(2);
                    expect(context.executePreparedManyBatchedCalls).toHaveLength(2);
                    expectBatchedBaseIndexWritesUseFakeTx(context.executePreparedManyBatchedCalls);
                    expect(preparedBaseIndexWrites(context)).toHaveLength(0);
                    const insertCall = context.executePreparedManyBatchedCalls.find(
                        (call) =>
                            call.sql ===
                            'INSERT INTO base_index (item_id, item_type, filename, size) VALUES (?, ?, ?, ?)'
                    );
                    const updateCall = context.executePreparedManyBatchedCalls.find(
                        (call) =>
                            call.sql === 'UPDATE base_index SET item_type = ?, filename = ?, size = ? WHERE item_id = ?'
                    );
                    expect(insertCall).toBeDefined();
                    expect(updateCall).toBeDefined();
                    expect(insertCall!.rows).toEqual([['new-row', 'file', 'new.txt', 30]]);
                    expect(updateCall!.rows).toEqual([['file', 'newer.txt', 10, 'existing-update']]);
                    expect(rowById(context, 'new-row').filename).toBe('new.txt');
                    expect(rowById(context, 'existing-update').filename).toBe('newer.txt');
                    expect(rowById(context, 'existing-noop').filename).toBe('same.txt');
                } finally {
                    await db.close();
                }
            }
        );
    });

    test('ArkData upsertMany updates all provided columns when any changes', async () => {
        await withFakeArkDataKit(
            [{ item_id: 'a', item_type: 'file', filename: 'old.txt', size: 10, mtime: 1 }],
            async (context) => {
                const db = createFakeArkDataBaseIndexDB('fake-arkdata-upsert-many-all-provided-columns');
                try {
                    const changed = await db.upsertMany([{ item_id: 'a', filename: 'new.txt', size: 10, mtime: 2 }]);

                    expect(changed).toBe(1);
                    expect(context.executePreparedManyBatchedCalls).toHaveLength(1);
                    expectBatchedBaseIndexWritesUseFakeTx(context.executePreparedManyBatchedCalls);
                    expect(preparedBaseIndexWrites(context)).toHaveLength(0);
                    expect(context.executePreparedManyBatchedCalls[0].sql).toBe(
                        'UPDATE base_index SET filename = ?, size = ?, mtime = ? WHERE item_id = ?'
                    );
                    expect(context.executePreparedManyBatchedCalls[0].rows).toEqual([['new.txt', 10, 2, 'a']]);
                    expect(rowById(context, 'a')).toEqual({
                        item_id: 'a',
                        item_type: 'file',
                        filename: 'new.txt',
                        size: 10,
                        mtime: 2
                    });
                } finally {
                    await db.close();
                }
            }
        );
    });

    test('ArkData updateMany groups by provided update columns', async () => {
        await withFakeArkDataKit(
            [
                { item_id: 'a', item_type: 'file', filename: 'a-old.txt', size: 1 },
                { item_id: 'b', item_type: 'file', filename: 'b-old.txt', size: 2 },
                { item_id: 'c', item_type: 'file', filename: 'c-old.txt', size: 3 }
            ],
            async (context) => {
                const db = createFakeArkDataBaseIndexDB('fake-arkdata-update-many-groups');
                try {
                    const changed = await db.updateMany([
                        { item_id: 'a', filename: 'a-new.txt', size: 10 },
                        { item_id: 'b', filename: 'b-new.txt', size: 20 },
                        { item_id: 'c', filename: 'c-new.txt' }
                    ]);

                    expect(changed).toBe(3);
                    expect(context.executePreparedManyBatchedCalls).toHaveLength(2);
                    expectBatchedBaseIndexWritesUseFakeTx(context.executePreparedManyBatchedCalls);
                    expect(preparedBaseIndexWrites(context)).toHaveLength(0);
                    const filenameSizeCall = context.executePreparedManyBatchedCalls.find(
                        (call) => call.sql === 'UPDATE base_index SET filename = ?, size = ? WHERE item_id = ?'
                    );
                    const filenameCall = context.executePreparedManyBatchedCalls.find(
                        (call) => call.sql === 'UPDATE base_index SET filename = ? WHERE item_id = ?'
                    );
                    expect(filenameSizeCall).toBeDefined();
                    expect(filenameCall).toBeDefined();
                    expect(filenameSizeCall!.rows).toEqual([
                        ['a-new.txt', 10, 'a'],
                        ['b-new.txt', 20, 'b']
                    ]);
                    expect(filenameCall!.rows).toEqual([['c-new.txt', 'c']]);
                    expect(rowById(context, 'a').size).toBe(10);
                    expect(rowById(context, 'b').filename).toBe('b-new.txt');
                    expect(rowById(context, 'c').filename).toBe('c-new.txt');
                    expect(rowById(context, 'c').size).toBe(3);
                } finally {
                    await db.close();
                }
            }
        );
    });

    test('ArkData duplicate item id uses sequential fallback', async () => {
        await withFakeArkDataKit([], async (context) => {
            const db = createFakeArkDataBaseIndexDB('fake-arkdata-duplicate-sequential-fallback');
            try {
                const changed = await db.upsertMany([
                    { item_id: 'dup', item_type: 'file', filename: 'first.txt' },
                    { item_id: 'dup', item_type: 'file', filename: 'second.txt' }
                ]);

                expect(changed).toBe(2);
                expect(context.executePreparedManyBatchedCalls).toHaveLength(0);
                expect(preparedBaseIndexWrites(context)).toHaveLength(2);
                expect(preparedBaseIndexWrites(context).map((call) => call.sql)).toEqual([
                    'INSERT INTO base_index (item_id, item_type, filename) VALUES (?, ?, ?)',
                    'UPDATE base_index SET item_type = ?, filename = ? WHERE item_id = ?'
                ]);
                expect(rowById(context, 'dup').filename).toBe('second.txt');
            } finally {
                await db.close();
            }
        });
    });

    test('ArkData duplicate detection normalizes item_id to string', async () => {
        await withFakeArkDataKit([], async (context) => {
            const db = createFakeArkDataBaseIndexDB('fake-arkdata-duplicate-string-normalization');
            try {
                const changed = await db.upsertMany([
                    { item_id: 1, item_type: 'file', filename: 'numeric.txt' },
                    { item_id: '1', item_type: 'file', filename: 'string.txt' }
                ]);

                expect(changed).toBe(2);
                expect(context.executePreparedManyBatchedCalls).toHaveLength(0);
                expect(preparedBaseIndexWrites(context)).toHaveLength(2);
                expect(rowById(context, '1').filename).toBe('string.txt');
            } finally {
                await db.close();
            }
        });
    });

    test('ArkData different object key order uses the same insert shape', async () => {
        await withFakeArkDataKit([], async (context) => {
            const db = createFakeArkDataBaseIndexDB('fake-arkdata-key-order-shape');
            try {
                const inserted = await db.insertMany([
                    { filename: 'a.txt', item_type: 'file', item_id: 'a', size: 10 },
                    { size: 20, item_id: 'b', filename: 'b.txt', item_type: 'file' }
                ]);

                expect(inserted).toBe(2);
                expect(context.executePreparedManyBatchedCalls).toHaveLength(1);
                expectBatchedBaseIndexWritesUseFakeTx(context.executePreparedManyBatchedCalls);
                expect(preparedBaseIndexWrites(context)).toHaveLength(0);
                expect(context.executePreparedManyBatchedCalls[0].sql).toBe(
                    'INSERT INTO base_index (item_id, item_type, filename, size) VALUES (?, ?, ?, ?)'
                );
                expect(context.executePreparedManyBatchedCalls[0].rows).toEqual([
                    ['a', 'file', 'a.txt', 10],
                    ['b', 'file', 'b.txt', 20]
                ]);
            } finally {
                await db.close();
            }
        });
    });

    test('ArkData undefined fields are excluded from shape and do not overwrite', async () => {
        await withFakeArkDataKit(
            [{ item_id: 'a', item_type: 'file', filename: 'keep.txt', size: 10, mtime: 1 }],
            async (context) => {
                const db = createFakeArkDataBaseIndexDB('fake-arkdata-undefined-excluded');
                try {
                    const changed = await db.updateMany([{ item_id: 'a', filename: undefined, size: 20 }]);

                    expect(changed).toBe(1);
                    expect(context.executePreparedManyBatchedCalls).toHaveLength(1);
                    expectBatchedBaseIndexWritesUseFakeTx(context.executePreparedManyBatchedCalls);
                    expect(preparedBaseIndexWrites(context)).toHaveLength(0);
                    expect(context.executePreparedManyBatchedCalls[0].sql).toBe(
                        'UPDATE base_index SET size = ? WHERE item_id = ?'
                    );
                    expect(context.executePreparedManyBatchedCalls[0].rows).toEqual([[20, 'a']]);
                    expect(rowById(context, 'a').filename).toBe('keep.txt');
                    expect(rowById(context, 'a').size).toBe(20);
                } finally {
                    await db.close();
                }
            }
        );
    });

    test('ArkData updateMany merges same values into an IN update', async () => {
        await withFakeArkDataKit(
            [
                { item_id: 'a', item_type: 'file', filename: 'a.txt', size: 10 },
                { item_id: 'b', item_type: 'file', filename: 'b.txt', size: 20 },
                { item_id: 'c', item_type: 'file', filename: 'c.txt', size: 30 }
            ],
            async (context) => {
                const db = createFakeArkDataBaseIndexDB('fake-arkdata-update-same-values');
                try {
                    const changed = await db.updateMany([
                        { item_id: 'a', item_type: 'file', size: 10 },
                        { item_id: 'b', item_type: 'file', size: 10 },
                        { item_id: 'c', item_type: 'file', size: 10 }
                    ]);

                    expect(changed).toBe(2);
                    expect(context.executePreparedManyBatchedCalls).toHaveLength(0);
                    const updates = preparedBaseIndexWrites(context);
                    expect(updates).toHaveLength(1);
                    expect(updates[0].sql).toBe(
                        'UPDATE base_index SET item_type = ?, size = ? WHERE item_id IN (?, ?)'
                    );
                    expect(updates[0].params).toEqual(['file', 10, 'b', 'c']);
                    expect(updates[0].opts?.txId).toBe('fake-tx');
                    expect(rowById(context, 'a').size).toBe(10);
                    expect(rowById(context, 'b').size).toBe(10);
                    expect(rowById(context, 'c').size).toBe(10);
                } finally {
                    await db.close();
                }
            }
        );
    });

    test('ArkData upsertMany merges same-value updates', async () => {
        await withFakeArkDataKit(
            [
                { item_id: 'a', item_type: 'file', filename: 'a.txt', size: 1 },
                { item_id: 'b', item_type: 'file', filename: 'b.txt', size: 2 }
            ],
            async (context) => {
                const db = createFakeArkDataBaseIndexDB('fake-arkdata-upsert-same-values');
                try {
                    const changed = await db.upsertMany([
                        { item_id: 'a', size: 9 },
                        { item_id: 'b', size: 9 }
                    ]);

                    expect(changed).toBe(2);
                    expect(context.executePreparedManyBatchedCalls).toHaveLength(0);
                    const updates = preparedBaseIndexWrites(context);
                    expect(updates).toHaveLength(1);
                    expect(updates[0].sql).toBe('UPDATE base_index SET size = ? WHERE item_id IN (?, ?)');
                    expect(updates[0].params).toEqual([9, 'a', 'b']);
                    expect(rowById(context, 'a').size).toBe(9);
                    expect(rowById(context, 'b').size).toBe(9);
                } finally {
                    await db.close();
                }
            }
        );
    });

    test('ArkData merged update splits by the variable limit', async () => {
        const seedRows = Array.from({ length: 1000 }, (_, index) => ({
            item_id: `f${index}`,
            item_type: 'file',
            filename: `f${index}.txt`,
            size: 0
        }));
        await withFakeArkDataKit(seedRows, async (context) => {
            const db = createFakeArkDataBaseIndexDB('fake-arkdata-merged-update-split');
            try {
                const changed = await db.updateMany(
                    seedRows.map((row) => ({ item_id: row.item_id, item_type: 'file', size: 7 }))
                );

                expect(changed).toBe(1000);
                const updates = preparedBaseIndexWrites(context);
                expect(updates).toHaveLength(2);
                expect(updates.every((call) => call.params.length <= 900)).toBe(true);
                expect(updates.every((call) => /^UPDATE base_index SET .+ WHERE item_id IN \(\?/.test(call.sql))).toBe(
                    true
                );
                expect(updates.reduce((total, call) => total + call.params.length - 2, 0)).toBe(1000);
                expect(
                    context.queries
                        .filter((sql) => /^SELECT \* FROM base_index WHERE item_id IN/.test(sql))
                        .map((sql) => (sql.match(/\?/g) ?? []).length)
                ).toEqual([900, 100]);
                expect(rowById(context, 'f0').size).toBe(7);
                expect(rowById(context, 'f999').size).toBe(7);
                expect((await db.findByIds(seedRows.map((row) => row.item_id))).length).toBe(1000);
                expect(
                    context.queries
                        .filter((sql) => /^SELECT \* FROM base_index WHERE item_id IN/.test(sql))
                        .map((sql) => (sql.match(/\?/g) ?? []).length)
                ).toEqual([900, 100, 900, 100]);
            } finally {
                await db.close();
            }
        });
    });

    test('ArkData deleteMany splits IN queries and deletes by the variable limit', async () => {
        const seedRows = Array.from({ length: 1000 }, (_, index) => ({
            item_id: `f${index}`,
            item_type: 'file',
            filename: `f${index}.txt`,
            size: index
        }));
        await withFakeArkDataKit(seedRows, async (context) => {
            const db = createFakeArkDataBaseIndexDB('fake-arkdata-delete-many-split');
            try {
                const ids = seedRows.map((row) => row.item_id);
                const removed = await db.deleteMany([...ids, ...ids.slice(0, 5)]);

                expect(removed).toBe(1000);
                expect(context.rows).toHaveLength(0);
                const countQueries = context.queries.filter((sql) =>
                    /^SELECT COUNT\(\*\) AS count FROM base_index\b/.test(sql)
                );
                expect(countQueries.map((sql) => (sql.match(/\?/g) ?? []).length)).toEqual([900, 100]);
                const deleteCalls = context.executePreparedCalls.filter((call) =>
                    /^DELETE FROM base_index WHERE item_id IN/.test(call.sql)
                );
                expect(deleteCalls.map((call) => (call.sql.match(/\?/g) ?? []).length)).toEqual([900, 100]);
                expect(deleteCalls.every((call) => call.opts?.txId === 'fake-tx')).toBe(true);
            } finally {
                await db.close();
            }
        });
    });

    test('base factory opens only the selected backend', async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'base-index-platform-'));
        const dbPath = path.join(directory, 'base-index.db');
        const schema: ColumnSchema = {
            columns: { item_id: { type: 'TEXT' }, item_type: { type: 'TEXT' } },
            needIndexers: {}
        };
        const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
        const arch = Object.getOwnPropertyDescriptor(process, 'arch')!;
        try {
            Object.defineProperty(process, 'platform', { value: 'win32' });
            Object.defineProperty(process, 'arch', { value: 'arm64' });
            expect(await probeBaseIndexStore(dbPath)).toBe('missing');
            const wasm = await createBaseIndexDB(dbPath, schema);
            try {
                expect(wasm).toBeInstanceOf(BaseIndexDBWasm);
                expect(await probeBaseIndexStore(dbPath)).toBe('exists');
                expect(fs.existsSync(dbPath)).toBe(false);
            } finally {
                await wasm.close();
            }
            Object.defineProperty(process, 'arch', { value: 'x64' });
            expect(await probeBaseIndexStore(dbPath)).toBe('missing');
            const native = await createBaseIndexDB(dbPath, schema);
            try {
                expect(native.constructor.name).toBe('BaseIndexDB');
                expect(await probeBaseIndexStore(dbPath)).toBe('exists');
            } finally {
                await native.close();
            }
        } finally {
            Object.defineProperty(process, 'platform', platform);
            Object.defineProperty(process, 'arch', arch);
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });

    test('dropIndexers deletes owned files and sidecars without opening semantic indexes', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-indexers-files-'));
        const storage = new BaseStorage('drop-indexers-files', semanticSchema, dir);
        try {
            const base = await createBaseIndexDB(path.join(dir, 'base-index.db'), semanticSchema);
            await base.close();
            const paths = ['vector-index.db', 'chunk-index.db'].map((name) => path.join(dir, name));
            const desktopPaths = selectStorageBackend('vector') === 'arkdata' ? [] : paths;
            const lanceDirs = desktopPaths.map(lanceDirOf);
            const files = [...paths.map(toWasmDbPath), ...desktopPaths.flatMap((db) => [db, `${db}-wal`, `${db}-shm`])];
            for (const file of files) fs.writeFileSync(file, '');
            for (const lanceDir of lanceDirs) fs.mkdirSync(lanceDir);

            await storage.dropIndexers(['VectorIndexer', 'ChunkIndexer']);

            expect([...files, ...lanceDirs].filter((file) => fs.existsSync(file))).toEqual([]);
            expect(await storage.probeBaseIndexStore()).toBe('exists');
        } finally {
            await storage.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('dropIndexers noop and post-drop close are safe', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-indexers-noop-'));
        const schema: ColumnSchema = {
            columns: { item_id: { type: 'TEXT' }, item_type: { type: 'TEXT' } },
            needIndexers: {}
        };
        const storage = new BaseStorage('drop-indexers-noop', schema, dir);
        await storage.initialize();

        await storage.dropIndexers([]);
        await storage.dropIndexers(['BaseIndexer']);
        await storage.close();

        expect(fs.existsSync(path.join(dir, 'base-index.db'))).toBe(false);
        expect(fs.existsSync(toWasmDbPath(path.join(dir, 'base-index.db')))).toBe(false);
        fs.rmSync(dir, { recursive: true, force: true });
    });

    test('dropIndexers partial failure poisons storage', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-indexers-poison-'));
        const schema: ColumnSchema = {
            columns: { item_id: { type: 'TEXT' }, item_type: { type: 'TEXT' } },
            needIndexers: {}
        };
        const storage = new BaseStorage('drop-indexers-poison', schema, dir);
        await storage.initialize();

        (storage as any).bm25Indexer = {
            dropStorage: async () => {
                throw new Error('synthetic bm25 drop failure');
            },
            close: () => {},
            getInfo: async () => ({})
        };

        await expect(storage.dropIndexers(['BaseIndexer', 'BM25Indexer'])).rejects.toThrow(
            /synthetic bm25 drop failure/
        );
        await expect(
            storage.search([{ indexer: 'BaseIndexer', field: 'item_id', operator: '=', value: 'x' }])
        ).rejects.toThrow(/partially-dropped state/);

        await storage.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
});
