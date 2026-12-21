import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test, type TestContext } from 'node:test';
import type { Table } from '@opendesk-community/lancedb';
import {
    getLanceSdk,
    lancedbNativeAvailable,
    LanceMaintenanceCore,
    type CleanupVersionsResult
} from '../../../../../main/services/storage/lance-maintenance-core.js';

// 维护单步接口：cleanupVersions（只删旧版本，不合并、不重建）。
// 它只在 LanceMaintenanceCore 上提供，后端不透传；这里的用例直接驱动核心：
// 像后端初始化那样连接、建表、挂到核心上，再调用核心的方法。两张表各跑一遍。

const skipIfNoNative = lancedbNativeAvailable() ? false : 'LanceDB native package is not available on this platform';
const require = createRequire(import.meta.url);
/** 向量维数：IVF_RQ 索引要求维数是 8 的倍数 */
const DIMENSION = 8;

type TableName = 'vectors' | 'chunks';
const tables: TableName[] = ['vectors', 'chunks'];

/** 由 id 得到一行记录（与两个后端建表时的列一致） */
function row(table: TableName, id: string): Record<string, unknown> {
    const n = Number.parseInt(id.replace(/\D/g, ''), 10) || 0;
    const repr = [Math.cos(n), Math.sin(n), 0.5, 1, 0.25, -0.5, 0.75, -1];
    return table === 'vectors'
        ? { vector_id: id, item_id: id, item_type: 'file', repr }
        : { chunk_pk: id, item_id: id, chunk_id: id, chunk_text: 'text', repr };
}

const fixtureDirectories: string[] = [];
after(() => {
    for (const directory of fixtureDirectories) fs.rmSync(directory, { recursive: true, force: true });
});

function fixtureDirectory(): string {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lance-maintenance-steps-'));
    fixtureDirectories.push(directory);
    return directory;
}

/** 像后端初始化那样打开一张表并交给核心：连接、建表、attach */
async function openCore(t: TestContext, table: TableName): Promise<LanceMaintenanceCore> {
    const dir = fixtureDirectory();
    const sdk = getLanceSdk();
    const { Field, FixedSizeList, Float32, Schema, Utf8 } = require('apache-arrow') as typeof import('apache-arrow');
    const text = (name: string) => new Field(name, new Utf8(), true);
    const repr = new Field('repr', new FixedSizeList(DIMENSION, new Field('item', new Float32(), true)), true);
    const schema =
        table === 'vectors'
            ? new Schema([text('vector_id'), text('item_id'), text('item_type'), repr])
            : new Schema([text('chunk_pk'), text('item_id'), text('chunk_id'), text('chunk_text'), repr]);
    const session = new sdk.Session(0n, 0n);
    const connection = await sdk.connect(dir, { readConsistencyInterval: 0, session });
    const core = new LanceMaintenanceCore({
        dir,
        tableName: table,
        dimension: DIMENSION,
        rowBytes: DIMENSION * 4 + (table === 'vectors' ? 64 : 3_000)
    });
    core.attachConnection(session, connection);
    core.attachTable(await connection.createTable(table, sdk.makeArrowTable([], { schema })));
    t.after(async () => {
        await core.waitIdle();
        await core.runExclusive(() => core.closeHandles());
    });
    return core;
}

/** 像后端的写入路径：写入互斥 + 共享门内提交，然后登记这次提交（每次调用一个新分片） */
async function commitRows(core: LanceMaintenanceCore, table: TableName, ids: string[]): Promise<void> {
    await core.withWriteCriticalSection(() =>
        core.runShared(async () => {
            await core.getTable().add(ids.map((id) => row(table, id)));
            core.noteOwnCommit();
        })
    );
}

/** 当前表句柄：维护收尾会重开句柄，所以每次现取 */
function currentTable(core: LanceMaintenanceCore): Table {
    return core.getTable();
}

/** 表目录里现存的版本清单份数（每次提交一份） */
async function versionsOnDisk(core: LanceMaintenanceCore): Promise<number> {
    const versions = path.join(await core['tableDir'](), '_versions');
    return fs.readdirSync(versions).filter((name) => name.endsWith('.manifest')).length;
}

/** SDK 里表对象的类（LocalTable）；用例在它的原型上观察、替换引擎调用 */
type CleanupOptions = Parameters<Table['cleanupOldVersions']>[0];
type CompactionOptions = Parameters<Table['planCompaction']>[0];
function localTableClass(): { prototype: Table } {
    const sdkRequire = createRequire(require.resolve('@opendesk-community/lancedb'));
    return (sdkRequire('./table.js') as { LocalTable: { prototype: Table } }).LocalTable;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

for (const table of tables) {
    test(
        `maintenance steps on ${table}: cleanupVersions removes old versions and keeps data`,
        { skip: skipIfNoNative },
        async (t) => {
            const core = await openCore(t, table);
            for (let i = 0; i < 6; i++) await commitRows(core, table, [`a${i}`, `b${i}`]);
            assert.equal(await currentTable(core).countRows(), 12);
            const before = await versionsOnDisk(core);
            assert.ok(before >= 6, 'every commit leaves one version behind');

            // olderThanMs：最近这段时间内的版本保留，没有可删的
            const recent = await core.cleanupVersions({ olderThanMs: 60_000 });
            assert.equal(recent.error, null);
            assert.equal(recent.oldVersionsRemoved, 0);

            const result = await core.cleanupVersions();
            assert.equal(result.error, null);
            assert.ok(result.oldVersionsRemoved > 0);
            assert.equal(before - (await versionsOnDisk(core)), result.oldVersionsRemoved);
            assert.equal(await currentTable(core).countRows(), 12);

            // 没有新提交时再删一次：无事可做
            const again = await core.cleanupVersions();
            assert.equal(again.error, null);
            assert.equal(again.oldVersionsRemoved, 0);
        }
    );

    test(
        `maintenance steps on ${table}: cleanupVersions waits for maintenance running on the same table`,
        { skip: skipIfNoNative },
        async (t) => {
            const core = await openCore(t, table);
            for (let i = 0; i < 4; i++) await commitRows(core, table, [`a${i}`, `b${i}`]);
            const LocalTable = localTableClass();
            const plan = LocalTable.prototype.planCompaction;
            const cleanup = LocalTable.prototype.cleanupOldVersions;
            let engineCleanups = 0;
            t.mock.method(
                LocalTable.prototype,
                'cleanupOldVersions',
                async function (this: Table, opts: CleanupOptions) {
                    engineCleanups++;
                    return cleanup.call(this, opts);
                }
            );
            // 维护的第一次规划：在这里发起一次只删旧版本，并把维护停住，直到用例放行
            let pending: Promise<CleanupVersionsResult> | undefined;
            let release: () => void = () => undefined;
            // 最多停 10 秒后自动放行：用例失败时维护也能走完，清理钩子里的关闭不会一直等它
            let timer: ReturnType<typeof setTimeout> | undefined;
            const held = new Promise<void>((resolve) => {
                release = () => {
                    clearTimeout(timer);
                    resolve();
                };
                timer = setTimeout(release, 10_000);
            });
            t.mock.method(
                LocalTable.prototype,
                'planCompaction',
                async function (this: Table, opts: CompactionOptions) {
                    if (!pending) {
                        pending = core.cleanupVersions();
                        await held;
                    }
                    return plan.call(this, opts);
                }
            );

            const maintenance = core.triggerMaintenance('reclaim');
            await sleep(100);
            assert.ok(pending, 'maintenance reached its first plan');
            // 维护停着没动：这期间它自己还没回收过，只删旧版本也不许抢在它前面删文件
            assert.equal(engineCleanups, 0);
            let idle = false;
            const idleDone = core.waitIdle().then(() => {
                idle = true;
            });
            await sleep(50);
            assert.equal(idle, false, 'waitIdle covers the queued version cleanup');

            release();
            const [result, versions] = await Promise.all([maintenance, pending]);
            await idleDone;
            assert.equal(result.error, null);
            assert.equal(versions.error, null);
            assert.equal(engineCleanups, 2, 'maintenance cleanup first, then the queued version cleanup');
        }
    );
}
