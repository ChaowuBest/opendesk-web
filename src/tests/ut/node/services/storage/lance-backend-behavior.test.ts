import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    lanceDiskCoordinator,
    lancedbNativeAvailable,
    lanceDirOf,
    type CompactionStageOpts,
    type MaintenanceMode,
    type TableMaintenanceApi
} from '../../../../../main/services/storage/lance-maintenance-core.js';
import { VectorIndexDBLancedb } from '../../../../../main/services/storage/vector-index-db-lancedb.js';
import { ChunkIndexDBLancedb } from '../../../../../main/services/storage/chunk-index-db-lancedb.js';

// 落库行为必须加载原生模块：本平台没有原生包（如 CI 的 linux x64）时整文件跳过，不加载。
const NATIVE = lancedbNativeAvailable();
const skipIfNoNative = NATIVE ? false : 'LanceDB native package is not available on this platform';

const DIM = 64;

/** one-hot 向量：同一条完全相同（相似度 1），不同条正交（相似度 0.5），便于断言"留下的是哪一条" */
function oneHot(i: number): Float32Array {
    const v = new Float32Array(DIM);
    v[i % DIM] = 1;
    return v;
}
const vectorRecord = (item: number, seed: number, itemType = 'w') => ({
    vector_id: `it${item}_title`,
    item_id: `it${item}`,
    item_type: itemType,
    repr: oneHot(seed)
});
const chunkRecord = (pk: number, item: number, seed: number, text: string) => ({
    chunk_pk: `c${pk}`,
    item_id: `it${item}`,
    chunk_id: `chunk-${pk}`,
    chunk_text: text,
    repr: oneHot(seed)
});

/** 测试需要观测后端的内部状态（核心实例），生产代码没有对应的公开入口 */
interface BackendInternals {
    core: {
        maintenanceApi(): TableMaintenanceApi;
        executeMaintenance(mode: MaintenanceMode): Promise<unknown>;
        clearTail(): Promise<void>;
        getTable(): unknown;
        lastMaintenanceAborted: boolean;
        estimateMaintenanceNeed(mode?: MaintenanceMode, force?: boolean): Promise<unknown>;
    };
}
const internals = (db: unknown): BackendInternals => db as BackendInternals;

/**
 * 记录核心发出的 compactFiles / planCompaction 调用（时间、来自 clear 的收尾还是维护），
 * 并可以把第一个符合条件的调用停住。表句柄被维护重开更换后，新句柄在下一次取用时自动加上记录。
 * 另外记下维护执行体返回的时刻：它是"维护的工作何时结束"的准确时点
 * （调用方拿到结果的时刻还要晚几个微任务，不能用来比较先后）。
 */
interface EngineCall {
    method: 'compactFiles' | 'planCompaction';
    caller: 'clear' | 'maint';
    at: number;
}
function instrumentEngineCalls(db: unknown): {
    calls: EngineCall[];
    maintenanceWorkEnd(): number;
    holdFirst: (
        method: EngineCall['method'],
        match: (caller: EngineCall['caller']) => boolean
    ) => { entered: Promise<void>; release: () => void };
} {
    const core = internals(db).core;
    const calls: EngineCall[] = [];
    let maintenanceWorkEnd = 0;
    const executeMaintenance = core.executeMaintenance.bind(core);
    core.executeMaintenance = async (mode) => {
        const result = await executeMaintenance(mode);
        maintenanceWorkEnd = performance.now();
        return result;
    };
    const holds: Array<{
        method: EngineCall['method'];
        match: (caller: EngineCall['caller']) => boolean;
        enter: () => void;
        released: Promise<void>;
    }> = [];
    const instrumented = new WeakSet<object>();
    const maintenanceApi = core.maintenanceApi.bind(core);
    core.maintenanceApi = () => {
        const table = maintenanceApi();
        if (!instrumented.has(table)) {
            instrumented.add(table);
            for (const method of ['compactFiles', 'planCompaction'] as const) {
                const target = table as unknown as Record<string, (opts?: unknown) => Promise<unknown>>;
                const original = target[method].bind(table);
                target[method] = async (opts?: unknown) => {
                    // 收尾的调用栈里有核心的 clearTail()（此前它在后端里、更早内联在 clear() 里，这几种写法都认）
                    const caller: EngineCall['caller'] = /\.clear(Tail)? \(/.test(new Error().stack ?? '')
                        ? 'clear'
                        : 'maint';
                    calls.push({ method, caller, at: performance.now() });
                    const index = holds.findIndex((h) => h.method === method && h.match(caller));
                    if (index >= 0) {
                        const [hold] = holds.splice(index, 1);
                        hold.enter();
                        await hold.released;
                    }
                    return await original(opts);
                };
            }
        }
        return table;
    };
    return {
        calls,
        maintenanceWorkEnd: () => maintenanceWorkEnd,
        holdFirst(method, match) {
            let enter!: () => void;
            let release!: () => void;
            const entered = new Promise<void>((resolve) => {
                enter = resolve;
            });
            const released = new Promise<void>((resolve) => {
                release = resolve;
            });
            holds.push({ method, match, enter, released });
            return { entered, release };
        }
    };
}

/** 分多批写入，造出一批过小的数据块：维护才有合并可做 */
async function fillSmallFragments<R>(
    db: { insertMany(records: R[]): Promise<number> },
    recordsOf: (i: number) => R[]
): Promise<number> {
    let total = 0;
    for (let i = 0; i < 20; i++) total += await db.insertMany(recordsOf(i));
    return total;
}

function makeDbPath(tag: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `opendesk-lance-behavior-${tag}-`));
    return path.join(dir, 'index.sqlite');
}
const removeDb = (dbPath: string): void => {
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
};

async function withVectorDb(fn: (db: VectorIndexDBLancedb, dbPath: string) => Promise<void>): Promise<void> {
    const dbPath = makeDbPath('vector');
    const db = new VectorIndexDBLancedb(dbPath, DIM);
    try {
        await fn(db, dbPath);
    } finally {
        await db.close();
        removeDb(dbPath);
    }
}

async function withChunkDb(fn: (db: ChunkIndexDBLancedb, dbPath: string) => Promise<void>): Promise<void> {
    const dbPath = makeDbPath('chunk');
    const db = new ChunkIndexDBLancedb(dbPath, DIM);
    try {
        await fn(db, dbPath);
    } finally {
        await db.close();
        removeDb(dbPath);
    }
}

/** 按向量检索一条，返回相似度（过滤到一个对象上，看它存的是哪条向量） */
async function similarityOf(db: VectorIndexDBLancedb, item: number, seed: number): Promise<number> {
    const hits = await db.search(oneHot(seed), { columnName: 'w', topK: 1 }, [`it${item}`]);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].item_id, `it${item}`);
    return hits[0].similarity;
}

// ─── 同批重复主键：首条胜出（与 sqlite 版 INSERT OR IGNORE 一致） ───

test(
    'LanceDB vector backend: insertMany with duplicate keys in one batch inserts each key once, first record wins',
    { skip: skipIfNoNative },
    async () => {
        await withVectorDb(async (db) => {
            const inserted = await db.insertMany([
                vectorRecord(1, 1),
                vectorRecord(2, 2),
                vectorRecord(1, 11),
                vectorRecord(3, 3),
                vectorRecord(1, 12)
            ]);
            assert.equal(inserted, 3);
            assert.equal(await db.count(), 3);
            assert.equal(await similarityOf(db, 1, 1), 1);
            assert.ok((await similarityOf(db, 1, 11)) < 0.6);
        });
    }
);

test(
    'LanceDB vector backend: upsertMany with duplicate keys in one batch does not fail and counts each key once',
    { skip: skipIfNoNative },
    async () => {
        await withVectorDb(async (db) => {
            await db.insertMany([vectorRecord(1, 50), vectorRecord(2, 2)]);
            const handled = await db.upsertMany([vectorRecord(1, 1), vectorRecord(3, 3), vectorRecord(1, 11)]);
            assert.equal(handled, 2);
            assert.equal(await db.count(), 3);
            assert.equal(await similarityOf(db, 1, 1), 1);
            assert.ok((await similarityOf(db, 1, 11)) < 0.6);
        });
    }
);

test(
    'LanceDB vector backend: updateMany with duplicate keys in one batch updates existing keys once and skips missing ones',
    { skip: skipIfNoNative },
    async () => {
        await withVectorDb(async (db) => {
            await db.insertMany([vectorRecord(1, 50), vectorRecord(2, 2)]);
            const updated = await db.updateMany([vectorRecord(1, 1), vectorRecord(9, 9), vectorRecord(1, 11)]);
            assert.equal(updated, 1);
            assert.equal(await db.count(), 2);
            assert.equal(await db.exists('it9'), false);
            assert.equal(await similarityOf(db, 1, 1), 1);
            assert.ok((await similarityOf(db, 1, 11)) < 0.6);
        });
    }
);

test(
    'LanceDB chunk backend: insertMany with duplicate keys in one batch inserts each key once, first record wins',
    { skip: skipIfNoNative },
    async () => {
        await withChunkDb(async (db) => {
            const inserted = await db.insertMany([
                chunkRecord(1, 1, 1, 'first'),
                chunkRecord(2, 2, 2, 'other'),
                chunkRecord(1, 1, 11, 'second')
            ]);
            assert.equal(inserted, 2);
            assert.equal(await db.count(), 2);
            const hits = await db.search(oneHot(1), { topK: 1 });
            assert.equal(hits[0].chunk_text, 'first');
        });
    }
);

// ─── IN 谓词分批 ───

test(
    'LanceDB vector backend: deleteMany deletes more ids than one IN batch and counts the objects',
    { skip: skipIfNoNative },
    async () => {
        await withVectorDb(async (db) => {
            const total = 1200;
            const records = Array.from({ length: total }, (_, i) => vectorRecord(i, i));
            const inserted = await db.insertMany(records);
            assert.equal(inserted, total);
            const deleted = await db.deleteMany(records.map((r) => r.item_id));
            assert.equal(deleted, total);
            assert.equal(await db.count(), 0);
            assert.equal(db.maintainerMetrics.deleteCountMismatches, 0);
        });
    }
);

test(
    'LanceDB vector backend: searchMeta handles IN lists longer than one batch, alone and combined with other conditions',
    { skip: skipIfNoNative },
    async () => {
        await withVectorDb(async (db) => {
            const total = 1200;
            const records = Array.from({ length: total }, (_, i) => vectorRecord(i, i, i % 2 === 0 ? 'w' : 'x'));
            // 对象 0 有两条向量（不同字段）：searchMeta 只返回一项
            records.push({ ...vectorRecord(0, 1), vector_id: 'it0_summary' });
            await db.insertMany(records);
            const itemIds = Array.from({ length: total }, (_, i) => `it${i}`);
            const inItems = (ids: string[]) => ({ field: 'item_id' as const, operator: 'in' as const, value: ids });

            const meta = await db.searchMeta();
            assert.equal(meta.length, total);
            assert.equal((await db.searchMeta([inItems(itemIds)])).length, total);

            // 超长 IN + 等值条件
            const onlyX = await db.searchMeta([inItems(itemIds), { field: 'item_type', operator: '=', value: 'x' }]);
            assert.equal(onlyX.length, total / 2);
            assert.ok(onlyX.every((m) => m.item_type === 'x'));

            // 两个超长 IN：各批两两组合后的并集等于原谓词（同字段的两个 IN 是交集）
            const firstHalf = itemIds.slice(0, 600);
            const secondHalf = itemIds.slice(300, 900);
            const both = await db.searchMeta([inItems(firstHalf), inItems(secondHalf)]);
            assert.equal(both.length, 300);
            assert.deepEqual(both.map((m) => m.item_id).sort(), itemIds.slice(300, 600).sort());

            // 超长 IN + 短 IN
            const types = await db.searchMeta([
                inItems(firstHalf),
                { field: 'item_type', operator: 'in', value: ['w'] }
            ]);
            assert.equal(types.length, 300);
            assert.ok(types.every((m) => m.item_type === 'w'));
        });
    }
);

// ─── clear() 收尾的合并登记为引擎写入 ───

test(
    'LanceDB backends: clear() registers its compaction as an engine write, so no cleanup deletes uncommitted files meanwhile',
    { skip: skipIfNoNative },
    async () => {
        const observe = (db: unknown, dbPath: string): Array<number> => {
            const depths: Array<number> = [];
            const table = internals(db).core.maintenanceApi();
            const compactFiles = table.compactFiles.bind(table);
            table.compactFiles = async (opts?: CompactionStageOpts) => {
                depths.push(lanceDiskCoordinator.engineWriteDepth(fs.statSync(lanceDirOf(dbPath)).dev));
                return await compactFiles(opts);
            };
            return depths;
        };
        await withVectorDb(async (db, dbPath) => {
            await db.insertMany(Array.from({ length: 20 }, (_, i) => vectorRecord(i, i)));
            const depths = observe(db, dbPath);
            assert.equal(await db.clear(), 20);
            assert.equal(depths.length, 1);
            assert.equal(depths[0], 1);
            assert.equal(lanceDiskCoordinator.engineWriteDepth(fs.statSync(lanceDirOf(dbPath)).dev), 0);
        });
        await withChunkDb(async (db, dbPath) => {
            await db.insertMany(Array.from({ length: 20 }, (_, i) => chunkRecord(i, i, i, 't')));
            const depths = observe(db, dbPath);
            assert.equal(await db.clear(), 20);
            assert.equal(depths.length, 1);
            assert.equal(depths[0], 1);
        });
    }
);

// ─── clear() 的收尾与本表维护互斥 ───
// 收尾的回收会删旧版本的文件，维护的规划 / 合并 / 建索引按快照读这些文件。两个方向都用时间戳断言先后。

test(
    'LanceDB vector backend: clear() called while this table is maintaining runs its cleanup only after the maintenance ends',
    { skip: skipIfNoNative },
    async () => {
        await withVectorDb(async (db) => {
            const total = await fillSmallFragments(db, (i) => [vectorRecord(i, i), vectorRecord(100 + i, 100 + i)]);
            const engine = instrumentEngineCalls(db);
            const round = engine.holdFirst('compactFiles', (caller) => caller === 'maint');
            const maintenance = db.triggerMaintenance();
            await round.entered; // 维护停在一轮合并里（持有写入互斥）
            const clearing = db.clear(); // 删行在等写入互斥；收尾必须排在这次维护之后
            round.release();
            const [result, cleared] = await Promise.all([maintenance, clearing]);
            assert.equal(cleared, total);
            assert.equal(result.error, null);
            assert.equal(await db.count(), 0);
            const tail = engine.calls.filter((c) => c.caller === 'clear' && c.method === 'compactFiles');
            assert.equal(tail.length, 1);
            const ended = engine.maintenanceWorkEnd();
            assert.ok(ended > 0, 'maintenance never ran');
            assert.ok(tail[0].at >= ended, `clear cleanup ran at ${tail[0].at}, maintenance work ended at ${ended}`);
        });
    }
);

test(
    'LanceDB chunk backend: clear() called while this table is maintaining runs its cleanup only after the maintenance ends',
    { skip: skipIfNoNative },
    async () => {
        await withChunkDb(async (db) => {
            const total = await fillSmallFragments(db, (i) => [
                chunkRecord(i, i, i, 't'),
                chunkRecord(100 + i, 1, 1, 'u')
            ]);
            const engine = instrumentEngineCalls(db);
            const round = engine.holdFirst('compactFiles', (caller) => caller === 'maint');
            const maintenance = db.triggerMaintenance();
            await round.entered;
            const clearing = db.clear();
            round.release();
            const [result, cleared] = await Promise.all([maintenance, clearing]);
            assert.equal(cleared, total);
            assert.equal(result.error, null);
            assert.equal(await db.count(), 0);
            const tail = engine.calls.filter((c) => c.caller === 'clear' && c.method === 'compactFiles');
            assert.equal(tail.length, 1);
            const ended = engine.maintenanceWorkEnd();
            assert.ok(ended > 0, 'maintenance never ran');
            assert.ok(tail[0].at >= ended, `clear cleanup ran at ${tail[0].at}, maintenance work ended at ${ended}`);
        });
    }
);

test(
    'LanceDB vector backend: a maintenance triggered while clear() is cleaning up starts only after the cleanup ends',
    { skip: skipIfNoNative },
    async () => {
        await withVectorDb(async (db) => {
            await fillSmallFragments(db, (i) => [vectorRecord(i, i), vectorRecord(100 + i, 100 + i)]);
            const engine = instrumentEngineCalls(db);
            const tail = engine.holdFirst('compactFiles', (caller) => caller === 'clear');
            // 队列在 clearTail 返回时释放，外层 clear() 的回调可能晚于下一次维护。
            const core = internals(db).core;
            const clearTail = core.clearTail.bind(core);
            let cleanupEnd = 0;
            core.clearTail = async () => {
                await clearTail();
                cleanupEnd = performance.now();
            };
            const clearing = db.clear();
            await tail.entered; // 收尾停在合并里
            const maintenance = db.triggerMaintenance(); // 必须排在收尾后面
            tail.release();
            const [result, cleared] = await Promise.all([maintenance, clearing]);
            assert.ok(cleanupEnd > 0, 'clear cleanup never finished');
            assert.equal(cleared, 40);
            assert.equal(result.error, null);
            assert.equal(await db.count(), 0);
            const firstPlan = engine.calls.find((c) => c.caller === 'maint');
            assert.ok(firstPlan, 'maintenance never reached the engine');
            assert.ok(
                firstPlan.at >= cleanupEnd,
                `maintenance reached the engine at ${firstPlan.at}, clear cleanup ended at ${cleanupEnd}`
            );
        });
    }
);

// ─── 维护结果 ───

test(
    'LanceDB vector backend: a trigger that is refused for insufficient disk keeps the "last maintenance incomplete" warning',
    { skip: skipIfNoNative },
    async () => {
        await withVectorDb(async (db) => {
            await db.insertMany(Array.from({ length: 10 }, (_, i) => vectorRecord(i, i)));
            const core = internals(db).core;
            core.lastMaintenanceAborted = true;
            // 预检恒为"余量不足"：真实磁盘余量不受测试控制
            const realEstimate = core.estimateMaintenanceNeed.bind(core);
            core.estimateMaintenanceNeed = async () => ({
                availBytes: 0,
                armCompact: 1,
                armTrigger: 1,
                armRebuild: 1,
                neededBytes: 3,
                estTotalWriteBytes: 0,
                tier: 'block',
                remapReserve: 0
            });
            const refused = await db.triggerMaintenance();
            assert.equal(refused.code, 'INSUFFICIENT_DISK');
            assert.equal(refused.ran, 'none');
            let warnings = (await db.getMaintenanceStatus()).warnings.map((w) => w.code);
            assert.ok(warnings.includes('maintenanceIncomplete'), `warnings: ${warnings.join(',')}`);

            // 真正执行成功的一次才清除标记
            core.estimateMaintenanceNeed = realEstimate;
            const done = await db.triggerMaintenance();
            assert.equal(done.code, 'OK');
            assert.equal(done.error, null);
            warnings = (await db.getMaintenanceStatus()).warnings.map((w) => w.code);
            assert.ok(!warnings.includes('maintenanceIncomplete'), `warnings: ${warnings.join(',')}`);
        });
    }
);

// ─── 关闭与清理 ───

test(
    'LanceDB backends: close() during the first initialization closes the handles that initialization attaches afterwards',
    { skip: skipIfNoNative },
    async () => {
        const dbPath = makeDbPath('close-init');
        const db = new VectorIndexDBLancedb(dbPath, DIM);
        // 不等初始化完成就关闭
        const writing = db.insertMany([vectorRecord(1, 1)]);
        await db.close();
        await writing.catch(() => undefined);
        assert.throws(() => internals(db).core.getTable(), /not initialized/);
        await assert.rejects(db.count(), /is closed/);
        await db.dropStorage();
        assert.equal(fs.existsSync(lanceDirOf(dbPath)), false);
        removeDb(dbPath);

        const chunkPath = makeDbPath('close-init');
        const chunkDb = new ChunkIndexDBLancedb(chunkPath, DIM);
        const counting = chunkDb.count();
        await chunkDb.close();
        await counting.catch(() => undefined);
        assert.throws(() => internals(chunkDb).core.getTable(), /not initialized/);
        await assert.rejects(chunkDb.count(), /is closed/);
        await chunkDb.dropStorage();
        assert.equal(fs.existsSync(lanceDirOf(chunkPath)), false);
        removeDb(chunkPath);
    }
);

test('LanceDB backends: dropStorage() removes the store directory', { skip: skipIfNoNative }, async () => {
    const dbPath = makeDbPath('drop');
    const db = new VectorIndexDBLancedb(dbPath, DIM);
    await db.insertMany([vectorRecord(1, 1)]);
    assert.equal(fs.existsSync(lanceDirOf(dbPath)), true);
    await db.dropStorage();
    assert.equal(fs.existsSync(lanceDirOf(dbPath)), false);
    removeDb(dbPath);

    const chunkPath = makeDbPath('drop');
    const chunkDb = new ChunkIndexDBLancedb(chunkPath, DIM);
    await chunkDb.insertMany([chunkRecord(1, 1, 1, 't')]);
    assert.equal(fs.existsSync(lanceDirOf(chunkPath)), true);
    await chunkDb.dropStorage();
    assert.equal(fs.existsSync(lanceDirOf(chunkPath)), false);
    removeDb(chunkPath);
});

// ─── 抛错信息 ───

test(
    'LanceDB backends: the unsupported-metric error is in English like the other backend errors',
    { skip: skipIfNoNative },
    async () => {
        await withVectorDb(async (db) => {
            await assert.rejects(
                db.search(oneHot(1), { columnName: 'w', topK: 1, metric: 'manhattan' }),
                /LanceDB backend does not support metric: manhattan/
            );
        });
        await withChunkDb(async (db) => {
            await assert.rejects(db.search(oneHot(1), { metric: 'manhattan' }), /does not support metric: manhattan/);
        });
    }
);
