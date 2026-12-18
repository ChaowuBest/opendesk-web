import { describe, expect, test } from '@jest/globals';
import type { DatabaseKit } from '../../../../platforms/bridges/common.js';
import { setArkdataDatabaseKit } from '../../../../main/services/storage/arkdata-bridge.js';
import { BaseIndexDBArkdata } from '../../../../main/services/storage/base-index-db-arkdata.js';
import { ChunkIndexDBArkdata } from '../../../../main/services/storage/chunk-index-db-arkdata.js';
import { VectorIndexDBArkdata } from '../../../../main/services/storage/vector-index-db-arkdata.js';

type QueryCall = { sql: string; params: any[]; opts?: any };

function createFakeKit(
    handlers: {
        queryPrepared?: (storeId: string, sql: string, params: any[], opts?: any) => Promise<any[]>;
        executePrepared?: (
            storeId: string,
            sql: string,
            params: any[],
            opts?: any
        ) => Promise<{ affectedRows?: number }>;
    } = {}
): DatabaseKit {
    return {
        available: async () => true,
        execSql: async () => {},
        execSqlParams: async () => {},
        querySqlShort: async () => [],
        deleteStore: async () => {},
        openStore: async () => {},
        closeStore: async () => {},
        executePrepared: async (storeId, sql, params, opts) => {
            if (handlers.executePrepared) return await handlers.executePrepared(storeId, sql, params, opts);
            return { affectedRows: 0 };
        },
        executePreparedMany: async () => ({ affectedRows: 0 }),
        executePreparedManyBatched: async () => ({ affectedRows: 0 }),
        queryPrepared: async (storeId, sql, params, opts) => {
            if (handlers.queryPrepared) return await handlers.queryPrepared(storeId, sql, params, opts);
            return [];
        },
        beginTransaction: async () => ({ id: 'tx-1' }),
        commitTransaction: async () => {},
        rollbackTransaction: async () => {},
        transaction: async (_storeId, fn) => await fn({ id: 'tx-1' }),
        bm25Query: async () => ({ hits: [] }) as any
    } as DatabaseKit;
}

function scalarValues(params: any[]): any[] {
    return params.filter((param) => param?.t === 'scalar').map((param) => param.v);
}

describe('ArkData query safety', () => {
    test('BaseIndexDBArkdata deleteMany keeps count queries in the transaction context', async () => {
        const queryCalls: QueryCall[] = [];
        const execCalls: QueryCall[] = [];
        const kit = createFakeKit({
            queryPrepared: async (_storeId, sql, params, opts) => {
                queryCalls.push({ sql, params, opts });
                if (/COUNT\(\*\)/i.test(sql)) return [{ count: scalarValues(params).length }];
                return [];
            },
            executePrepared: async (_storeId, sql, params, opts) => {
                execCalls.push({ sql, params, opts });
                return { affectedRows: 1 };
            }
        });
        const previous = setArkdataDatabaseKit(kit);
        try {
            const db = new BaseIndexDBArkdata('/tmp/arkdata-delete-tx.db', {
                columns: { item_id: { type: 'TEXT' }, item_type: { type: 'TEXT' }, size: { type: 'INTEGER' } },
                needIndexers: {}
            });
            await db.initialize();
            queryCalls.length = 0;
            execCalls.length = 0;

            const removed = await db.deleteMany(['a', 'b']);

            expect(removed).toBe(2);
            const countCall = queryCalls.find((call) => /SELECT COUNT\(\*\) AS count/i.test(call.sql));
            expect(countCall).toBeDefined();
            expect(countCall?.opts?.txId).toBe('tx-1');
            const deleteCall = execCalls.find((call) => /^DELETE FROM base_index WHERE item_id IN/.test(call.sql));
            expect(deleteCall?.opts?.txId).toBe('tx-1');
            await db.close();
        } finally {
            setArkdataDatabaseKit(previous);
        }
    });

    test('BaseIndexDBArkdata updateMany rejects non-finite values before issuing UPDATE', async () => {
        const execCalls: QueryCall[] = [];
        const kit = createFakeKit({
            queryPrepared: async (_storeId, sql) => {
                if (/^\s*SELECT\s+\*\s+FROM\s+base_index\b/i.test(sql)) {
                    return [
                        { item_id: 'a', item_type: 'file', size: 1 },
                        { item_id: 'b', item_type: 'file', size: 2 }
                    ];
                }
                return [];
            },
            executePrepared: async (_storeId, sql, params, opts) => {
                execCalls.push({ sql, params, opts });
                return { affectedRows: 1 };
            }
        });
        const previous = setArkdataDatabaseKit(kit);
        try {
            const db = new BaseIndexDBArkdata('/tmp/arkdata-update-invalid.db', {
                columns: { item_id: { type: 'TEXT' }, item_type: { type: 'TEXT' }, size: { type: 'INTEGER' } },
                needIndexers: {}
            });
            await db.initialize();
            execCalls.length = 0;

            await expect(
                db.updateMany([
                    { item_id: 'a', size: null },
                    { item_id: 'b', size: Number.NaN }
                ])
            ).rejects.toThrow(/non-finite/);
            expect(execCalls.filter((call) => /^UPDATE\s+base_index\b/i.test(call.sql))).toHaveLength(0);
            await db.close();
        } finally {
            setArkdataDatabaseKit(previous);
        }
    });

    test('ChunkIndexDBArkdata batches large filter lists and merges topK results', async () => {
        const queryCalls: QueryCall[] = [];
        const kit = createFakeKit({
            queryPrepared: async (_storeId, sql, params) => {
                queryCalls.push({ sql, params });
                const scalars = scalarValues(params);
                if (/SELECT DISTINCT item_id/i.test(sql)) {
                    return scalars.slice(0, 1).map((itemId) => ({ item_id: itemId }));
                }
                if (scalars.includes('id-899')) {
                    return [
                        {
                            chunk_pk: 'pk-899',
                            item_id: 'id-899',
                            chunk_id: 'c-899',
                            chunk_text: 'b',
                            distance: 0.1
                        }
                    ];
                }
                return [{ chunk_pk: 'pk-0', item_id: 'id-0', chunk_id: 'c-0', chunk_text: 'a', distance: 0.9 }];
            }
        });
        const previous = setArkdataDatabaseKit(kit);
        try {
            const db = new ChunkIndexDBArkdata('/tmp/arkdata-chunk-search.db', 2);
            const ids = Array.from({ length: 900 }, (_, index) => `id-${index}`);
            const results = await db.search([1, 0], { topK: 1 }, ids);

            expect(queryCalls).toHaveLength(2);
            expect(queryCalls.every((call) => call.params.length <= 900)).toBe(true);
            expect(results).toHaveLength(1);
            expect(results[0]?.item_id).toBe('id-899');

            queryCalls.length = 0;
            const existing = await db.existingItemIds(Array.from({ length: 1000 }, (_, index) => `e-${index}`));
            expect(queryCalls).toHaveLength(2);
            expect(queryCalls.every((call) => call.params.length <= 900)).toBe(true);
            expect(existing.size).toBe(2);
            await db.close();
        } finally {
            setArkdataDatabaseKit(previous);
        }
    });

    test('VectorIndexDBArkdata batches filter lists, searchMeta and enforces literal limits', async () => {
        const queryCalls: QueryCall[] = [];
        const kit = createFakeKit({
            queryPrepared: async (_storeId, sql, params) => {
                queryCalls.push({ sql, params });
                if (/SELECT DISTINCT item_id, item_type/i.test(sql)) return [];
                const scalars = scalarValues(params);
                if (scalars.includes('id-999')) {
                    return [{ vector_id: 'v-999', item_id: 'id-999', item_type: 'file', distance: 0.1 }];
                }
                return [{ vector_id: 'v-0', item_id: 'id-0', item_type: 'file', distance: 0.9 }];
            }
        });
        const previous = setArkdataDatabaseKit(kit);
        try {
            const db = new VectorIndexDBArkdata('/tmp/arkdata-vector-search.db', 2);
            const ids = Array.from({ length: 1000 }, (_, index) => `id-${index}`);
            const results = await db.search([1, 0], { topK: 1, columnName: 'file' }, ids);

            expect(queryCalls).toHaveLength(2);
            expect(queryCalls.every((call) => call.params.length <= 900)).toBe(true);
            expect(results).toHaveLength(1);
            expect(results[0]?.item_id).toBe('id-999');

            queryCalls.length = 0;
            await db.searchMeta([{ operator: 'in', field: 'item_id', value: ids }]);
            expect(queryCalls).toHaveLength(1);
            expect(queryCalls[0]?.params.length).toBe(900);
            expect(queryCalls[0]?.sql.match(/\?/g) ?? []).toHaveLength(900);
            expect(queryCalls[0]?.sql).toContain("'id-900'");
            expect(queryCalls[0]?.sql).toContain("'id-999'");

            const nuls = [...ids.slice(0, 900), 'bad\0value'];
            await expect(db.searchMeta([{ operator: 'in', field: 'item_id', value: nuls }])).rejects.toThrow(/NUL/);

            queryCalls.length = 0;
            await (db as any).existingVectorIds(Array.from({ length: 1000 }, (_, index) => `v-${index}`));
            expect(queryCalls).toHaveLength(2);
            expect(queryCalls.every((call) => call.params.length <= 900)).toBe(true);
            await db.close();
        } finally {
            setArkdataDatabaseKit(previous);
        }
    });
});
