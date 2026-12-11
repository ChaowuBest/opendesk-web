import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { Worker, workerData, parentPort } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test as nodeTest } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type DatabaseType from 'better-sqlite3';
import { Field, FixedSizeList, Schema, tableFromIPC, tableToIPC, type Table as ArrowTable } from 'apache-arrow';
import { loadSqliteVec, selectStorageBackend } from '../../../../main/services/storage/platform.js';
import {
    getLanceSdk,
    lanceDirOf,
    lancedbNativeAvailable
} from '../../../../main/services/storage/lance-maintenance-core.js';

import { BaseStorage } from '../../../../main/services/storage/abstract-storage.js';
import { VectorIndexDBLancedb } from '../../../../main/services/storage/vector-index-db-lancedb.js';
import { ChunkIndexDBLancedb } from '../../../../main/services/storage/chunk-index-db-lancedb.js';
import {
    canLoadSourceExtension,
    inspectMigration,
    MigrationSession,
    copyNativeVectors,
    verifyMigrationTargets,
    cleanNativeSource
} from '../../../../main/services/storage/migrations/sqlite-vec-to-lancedb.js';

import { parseHTML } from 'linkedom';
import FileManagerWorker from '../../../../main/applications/filemgr/worker.js';
import { FSStorage } from '../../../../main/applications/filemgr/storage.js';
import { LLM } from '../../../../main/aikernel/llm.js';
import { Setting, setCustomOpendeskDirectory } from '../../../../main/utils/setting.js';
import { setSnapshot } from '../../../../main/applications/filemgr/renderer/state.js';
import { createBanner } from '../../../../main/applications/filemgr/renderer/banner.js';
import { applyIndexUpgrade } from '../../../../main/applications/filemgr/renderer/adapter.js';

const require = createRequire(import.meta.url);
let supported = false;
try {
    supported =
        !process.env.FILEMGR_UPGRADE_FAULT &&
        selectStorageBackend('vector') === 'lancedb' &&
        lancedbNativeAvailable() &&
        (await canLoadSourceExtension());
} catch {
    /* Optional native dependencies. */
}
const test = supported ? nodeTest : nodeTest.skip;
const child = fileURLToPath(new URL('./backend-switch.test.ts', import.meta.url));
const targets = ['vector', 'chunk'] as const;

function nativeLanceSdk() {
    return createRequire(require.resolve('@opendesk-community/lancedb'))('./native.js');
}

const nanAppendError = 'lance error: LanceError(Arrow): Compute error: Vector column contains NaN or null values';

function vectorBytes(repr: { toArray(): Float32Array }) {
    const values = repr.toArray();
    return Buffer.from(values.buffer, values.byteOffset, values.byteLength);
}

// Fault switches and observations are shared with the real migration thread.
enum Fault {
    denySpace,
    cleanupSnapshotBlocked,
    cleanupAttempts,
    appendErrors,
    badEmptyCreations,
    verificationWrites
}

function installMigrationFaults(phase: string, dir: string, flags: Int32Array) {
    if (phase === 'disk-unreadable') {
        const lstat = fs.lstatSync;
        fs.lstatSync = ((file, ...args) => {
            if (String(file) === path.join(dir, 'chunk-index.wasm.db-wal'))
                throw Object.assign(new Error('cannot inspect sidecar'), { code: 'EACCES' });
            return lstat(file, ...args);
        }) as typeof lstat;
    }
    const statfs = fs.statfsSync;
    if (phase === 'space' || phase === 'stale-button' || phase === 'manual-upgrade-rebuild')
        fs.statfsSync = ((file, ...args) => {
            if (Atomics.load(flags, Fault.denySpace) && String(file) === dir) return { bsize: 4096, bavail: 1 };
            return statfs(file, ...args);
        }) as typeof statfs;
    if (phase === 'busy-cleanup' || phase === 'cleanup-snapshot') {
        const unlink = fs.unlinkSync;
        fs.unlinkSync = (file) => {
            if (
                (phase === 'busy-cleanup' && String(file) === path.join(dir, 'chunk-index.db')) ||
                (Atomics.load(flags, Fault.cleanupSnapshotBlocked) &&
                    String(file) === path.join(dir, 'vector-index.db'))
            ) {
                Atomics.add(flags, Fault.cleanupAttempts, 1);
                throw Object.assign(new Error('test busy old chunk index'), { code: 'EBUSY' });
            }
            return unlink(file);
        };
    }
    if (phase === 'append-commit-error') {
        const { Table } = nativeLanceSdk();
        const add = Table.prototype.add;
        Table.prototype.add = async function (ipc: Buffer, mode: string) {
            const result = await add.call(this, ipc, mode);
            if (this.name === 'chunks') {
                Atomics.add(flags, Fault.appendErrors, 1);
                throw Error('retryable error after native append committed');
            }
            return result;
        };
    }
    const badEmptyTable = phase.startsWith('empty-target-dimension-') ? phase.split('-').at(-1) : undefined;
    if (badEmptyTable) {
        const sdk = getLanceSdk();
        const connect = sdk.connect;
        sdk.connect = (async (uri: string, options) => {
            const db = await connect(uri, options);
            const createTable = db.createTable.bind(db);
            db.createTable = ((name: string, data: ArrowTable) => {
                if (name === badEmptyTable) {
                    assert.equal(data.numRows, 0);
                    const schema = new Schema(
                        data.schema.fields.map((field) =>
                            field.name === 'repr' && 'children' in field.type
                                ? new Field(field.name, new FixedSizeList(3, field.type.children[0]), field.nullable)
                                : field
                        )
                    );
                    data = sdk.makeArrowTable([], { schema });
                    Atomics.add(flags, Fault.badEmptyCreations, 1);
                }
                return createTable(name, data);
            }) as typeof db.createTable;
            return db;
        }) as typeof sdk.connect;
    }
    const sampleFailure =
        phase === 'sample-failure' ||
        phase === 'sample-byte-failure' ||
        phase === 'manual-upgrade-rebuild' ||
        phase === 'manual-upgrade-discard-interrupted';
    if (phase === 'sample-retry' || sampleFailure) {
        const write = ChunkIndexDBLancedb.prototype.appendMigrationBatch;
        ChunkIndexDBLancedb.prototype.appendMigrationBatch = async function (rows) {
            Atomics.add(flags, Fault.verificationWrites, 1);
            if (phase === 'sample-byte-failure') {
                const repr = new Float32Array(rows[0].repr);
                new Uint32Array(repr.buffer)[0] ^= 1;
                return write.call(this, [{ ...rows[0], repr }, ...rows.slice(1)]);
            }
            return write.call(
                this,
                sampleFailure || Atomics.load(flags, Fault.verificationWrites) === 1
                    ? rows.map((row) => ({ ...row, item_id: 'wrong owner' }))
                    : rows
            );
        };
    }
    if (phase === 'one-copied' || phase === 'thread-exit') {
        const close = VectorIndexDBLancedb.prototype.close;
        VectorIndexDBLancedb.prototype.close = async function () {
            await close.call(this);
            process.exit(78);
        };
    }
}

if (workerData?.migrationFault) {
    installMigrationFaults(workerData.migrationFault, workerData.directory, workerData.flags);
    const closed = once(parentPort!, 'close');
    await import('../../../../main/services/storage/migrations/worker.js');
    await closed;
    process.exit(0);
}

if (process.env.FILEMGR_UPGRADE_FAULT) {
    await failureChild(process.env.OPENDESK_CONFIG_DIRECTORY!, process.env.FILEMGR_UPGRADE_FAULT);
    process.exit(0);
}

function restart(profile: string, backend: 'native' | 'lancedb') {
    const result = spawnSync(process.execPath, ['--import', 'tsx', child], {
        env: { ...process.env, OPENDESK_CONFIG_DIRECTORY: profile, FILEMGR_SWITCH_TEST_BACKEND: backend },
        timeout: 60000,
        encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return JSON.parse(
        result.stdout
            .split('\n')
            .find((line) => line.startsWith('RESULT '))!
            .slice(7)
    );
}

function sourceRows(file: string, target: 'vector' | 'chunk') {
    const key = target === 'vector' ? 'vector_id' : 'chunk_pk';
    const Database = require('better-sqlite3') as typeof DatabaseType;
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
        loadSqliteVec(db);
        return db
            .prepare(
                `SELECT m.*, v.repr FROM ${target}_index_meta m
            JOIN ${target}_index_vec v USING (${key}) ORDER BY m.${key}`
            )
            .all() as Record<string, any>[];
    } finally {
        db.close();
    }
}

test('held-lock desktop worker migrates both native stores and reopens the same generation and rows', async () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'filemgr-native-upgrade-'));
    const root = path.join(profile, 'files');
    const files = ['a', 'b'].map((dir) => path.join(root, dir, 'same.md'));
    for (const [i, file] of files.entries()) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, '# File ' + i + '\n\nUnique test body ' + (i ? 'planetarium' : 'observatory'));
    }
    const digests = () => files.map((file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
    const before = digests();
    const initial = restart(profile, 'native');
    const dir = path.join(profile, 'filemgr', 'storage');
    const src = (target: string) => path.join(dir, target + '-index.db');
    const expected = targets.map((target) => sourceRows(src(target), target));
    for (const rows of expected) assert.ok(rows.length >= 2);
    for (let start = 0; start < 2; start++) {
        const migrated = restart(profile, 'lancedb');
        assert.equal(migrated.generation, initial.generation, profile);
        assert.equal(migrated.embeddedFiles, 0);
        assert.deepEqual(digests(), before);
        for (const [i, target] of targets.entries()) {
            const key = target === 'vector' ? 'vector_id' : 'chunk_pk';
            const db = await getLanceSdk().connect(lanceDirOf(src(target)));
            try {
                const table = await db.openTable(target === 'vector' ? 'vectors' : 'chunks');
                try {
                    const rows = await table.query().limit(100).toArray();
                    assert.equal(rows.length, expected[i].length);
                    for (const old of expected[i]) {
                        const row = rows.find((item) => item[key] === old[key]);
                        assert.ok(row);
                        for (const field of Object.keys(old)) {
                            if (field === 'repr') assert.deepEqual(vectorBytes(row.repr), old.repr);
                            else assert.equal(row[field], old[field], field);
                        }
                    }
                } finally {
                    table.close();
                }
            } finally {
                db.close();
            }
            assert.equal(fs.existsSync(src(target)), false);
        }
    }
    fs.rmSync(profile, { recursive: true, force: true });
});

test('native append commits in order, aborts on an uncertain commit and preserves every original byte on retry', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filemgr-native-copy-'));
    const file = (target: string) => path.join(dir, target + '-index.db');
    const backends = { vector: 'native', chunk: 'native' };
    assert.equal((await inspectMigration(dir, { vector: null, chunk: null })).kind, 'absent');
    assert.equal((await inspectMigration(dir, backends)).kind, 'rebuild');
    const { VectorIndexDB } = await import('../../../../main/services/storage/vector-index-db.js');
    const { ChunkIndexDB } = await import('../../../../main/services/storage/chunk-index-db.js');
    const v = new VectorIndexDB(file('vector'), 2);
    const c = new ChunkIndexDB(file('chunk'), 2);
    t.after(async () => {
        await Promise.all([v.close(), c.close()]);
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const names = ["a/同名's.md", "b/同名's.md", 'name.png'];
    const raw = new Float32Array(Uint32Array.of(0x80000000, 0x00000001).buffer);
    for (const [i, item_id] of names.entries()) {
        await v.upsertMany([
            { vector_id: 'name-' + i, item_id, item_type: 'filename', repr: i === 0 ? raw : [i + 1, -i - 0.5] }
        ]);
        if (i === 2) continue;
        await c.insertMany(
            [0, 1, 2].map((n) => ({
                chunk_pk: 'key-' + i + n,
                item_id,
                chunk_id: String(n),
                chunk_text: item_id + n,
                repr: i === 0 && n === 0 ? raw : [i + 0.25, n + 0.5]
            }))
        );
    }
    assert.equal((await inspectMigration(dir, { ...backends, chunk: null })).kind, 'rebuild');
    for (const suffix of ['', '-wal', '-journal', '.hnsw.json.tmp']) {
        const conflict = path.join(dir, 'chunk-index.wasm.db' + suffix);
        fs.writeFileSync(conflict, '');
        assert.equal((await inspectMigration(dir, backends)).kind, 'rebuild');
        fs.unlinkSync(conflict);
    }
    const source = await inspectMigration(dir, backends);
    assert.equal(source.kind, 'native');
    if (source.kind !== 'native') return;
    assert.deepEqual(source.counts, { vector: 3, chunk: 6 });
    const rows = targets.map((target) => sourceRows(file(target), target));
    const sourceFiles = () =>
        targets.flatMap((target) => ['', '-wal'].map((suffix) => fs.readFileSync(file(target) + suffix)));
    const sourceBefore = sourceFiles();
    for (const size of [0, -1, 0.5, Infinity]) {
        await assert.rejects(
            copyNativeVectors(dir, 2, source.counts, () => {}, size),
            RangeError
        );
    }
    for (const records of rows) assert.ok(records[0].repr.equals(Buffer.from(raw.buffer)));

    const sdk = getLanceSdk();
    const native = nativeLanceSdk();
    const { Table } = native;
    const Session: typeof sdk.Session = native.Session;
    const cacheLimits = new Map<InstanceType<typeof Session>, [bigint, bigint]>();
    t.mock.method(
        native,
        'Session',
        class extends Session {
            constructor(indexCache: bigint, metadataCache: bigint) {
                super(indexCache, metadataCache);
                cacheLimits.set(this, [indexCache, metadataCache]);
            }
        }
    );
    const connect = sdk.connect;
    const sessions = new Set<InstanceType<typeof Session>>();
    const connections = t.mock.method(
        sdk,
        'connect',
        (uri: string, options: { session?: InstanceType<typeof Session> }) => {
            assert.ok(options.session);
            assert.deepEqual(cacheLimits.get(options.session), [0n, 0n]);
            sessions.add(options.session);
            return connect(uri, options);
        }
    );
    const add = Table.prototype.add;
    const commits: Array<[string, number]> = [];
    let active = 0;
    let failAfterCommit = true;
    t.mock.method(Table.prototype, 'mergeInsert', () => assert.fail('migration must not match primary keys'));
    t.mock.method(Table.prototype, 'add', async function (this: { name: string }, ipc: Buffer, mode: string) {
        assert.equal(mode, 'append');
        assert.equal(active++, 0);
        try {
            const result = await add.call(this, ipc, mode);
            commits.push([this.name, tableFromIPC(ipc).numRows]);
            if (failAfterCommit && commits.length === 4) throw Error('retryable error after native append committed');
            return result;
        } finally {
            active--;
        }
    });
    const progress: number[] = [];
    const copy = () => copyNativeVectors(dir, 2, source.counts, (n) => progress.push(n), 2);
    const expectedCommits = [
        ['vectors', 2],
        ['vectors', 1],
        ['chunks', 3],
        ['chunks', 3]
    ];
    await assert.rejects(copy(), /retryable error after native append committed/);
    assert.deepEqual(commits, expectedCommits);
    assert.deepEqual(progress, [2, 3, 6]);
    assert.deepEqual(sourceFiles(), sourceBefore);
    assert.deepEqual(
        targets.map((target) => sourceRows(file(target), target)),
        rows
    );
    commits.length = 0;
    progress.length = 0;
    failAfterCommit = false;
    await copy();
    assert.deepEqual(commits, expectedCommits);
    assert.deepEqual(progress, [2, 3, 6, 9]);
    connections.mock.restore();
    assert.equal(sessions.size, 4);
    assert.deepEqual(sourceFiles(), sourceBefore);
    assert.ok(await verifyMigrationTargets(dir, 2));
    for (const [i, target] of targets.entries()) {
        const db = await getLanceSdk().connect(lanceDirOf(file(target)));
        try {
            const table = await db.openTable(target === 'vector' ? 'vectors' : 'chunks');
            try {
                const saved = await table.query().toArray();
                assert.equal(saved.length, rows[i].length);
                const key = target === 'vector' ? 'vector_id' : 'chunk_pk';
                for (const row of rows[i]) {
                    const actual = saved.find((r) => r[key] === row[key]);
                    for (const field of Object.keys(row))
                        assert.deepEqual(field === 'repr' ? vectorBytes(actual.repr) : actual[field], row[field]);
                }
            } finally {
                table.close();
            }
        } finally {
            db.close();
        }
    }
});

test('NaN fallback preserves raw bytes in both stores and refuses to replay a committed append', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filemgr-native-nan-'));
    const file = (target: string) => path.join(dir, target + '-index.db');
    const { VectorIndexDB } = await import('../../../../main/services/storage/vector-index-db.js');
    const { ChunkIndexDB } = await import('../../../../main/services/storage/chunk-index-db.js');
    const v = new VectorIndexDB(file('vector'), 2);
    const c = new ChunkIndexDB(file('chunk'), 2);
    t.after(async () => {
        await Promise.all([v.close(), c.close()]);
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const vectors = [
        Float32Array.of(1, 0),
        new Float32Array(Uint32Array.of(0x7fc00000, 0x80000000).buffer),
        new Float32Array(Uint32Array.of(0x7f800001, 0x00000001).buffer)
    ];
    for (const [i, repr] of vectors.entries()) {
        await v.upsertMany([{ vector_id: '' + i, item_id: '' + i, item_type: 'filename', repr }]);
        await c.insertMany([{ chunk_pk: '' + i, item_id: '' + i, chunk_id: '0', chunk_text: 'file ' + i, repr }]);
    }

    const counts = { vector: 3, chunk: 3 };
    const sourceBefore = targets.map((target) => sourceRows(file(target), target));
    const { Table } = nativeLanceSdk();
    const add = Table.prototype.add;
    const merge = Table.prototype.mergeInsert;
    const operations: string[] = [];
    let injectCommit = true;
    t.mock.method(Table.prototype, 'mergeInsert', function (this: { name: string }, ...args: unknown[]) {
        operations.push(this.name + ' merge');
        return merge.apply(this, args);
    });
    t.mock.method(Table.prototype, 'add', async function (this: { name: string }, ipc: Buffer, mode: string) {
        operations.push(this.name + ' ' + mode);
        const table = tableFromIPC(ipc);
        if (injectCommit && this.name === 'vectors' && table.numRows === 2) {
            // Commit this slice with finite bytes and return a NaN-shaped error. The version must prevent replay.
            table.getChild('repr')!.data[0].children[0].values.fill(1);
            await add.call(this, Buffer.from(tableToIPC(table, 'file')), mode);
            throw Object.assign(new Error(nanAppendError), { code: 'GenericFailure' });
        }
        return add.call(this, ipc, mode);
    });
    const progress: number[] = [];
    const copy = () => copyNativeVectors(dir, 2, counts, (n) => progress.push(n), 2);
    await assert.rejects(copy(), /Vector column contains NaN/);
    assert.deepEqual(operations, ['vectors append']);
    assert.deepEqual(progress, []);
    assert.deepEqual(
        targets.map((target) => sourceRows(file(target), target)),
        sourceBefore
    );

    injectCommit = false;
    operations.length = 0;
    await copy();
    assert.deepEqual(operations, [
        'vectors append',
        'vectors merge',
        'vectors append',
        'vectors merge',
        'chunks append',
        'chunks merge',
        'chunks append',
        'chunks merge'
    ]);
    assert.deepEqual(progress, [2, 3, 5, 6]);
    for (const [i, target] of targets.entries()) {
        // Open a fresh connection after the writer has been released.
        const db = await getLanceSdk().connect(lanceDirOf(file(target)));
        try {
            const table = await db.openTable(i === 0 ? 'vectors' : 'chunks');
            try {
                const key = i === 0 ? 'vector_id' : 'chunk_pk';
                const saved = await table.query().toArray();
                assert.equal(saved.length, 3);
                for (const row of sourceBefore[i]) {
                    const actual = saved.find((candidate) => candidate[key] === row[key]);
                    for (const field of Object.keys(row)) {
                        assert.deepEqual(field === 'repr' ? vectorBytes(actual.repr) : actual[field], row[field]);
                    }
                }
            } finally {
                table.close();
            }
        } finally {
            db.close();
        }
    }
});

test('default migration copies both stores in batches of 500 at the WAL-inclusive disk threshold', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filemgr-migration-defaults-'));
    const file = (target: string) => path.join(dir, target + '-index.db');
    const { VectorIndexDB } = await import('../../../../main/services/storage/vector-index-db.js');
    const { ChunkIndexDB } = await import('../../../../main/services/storage/chunk-index-db.js');
    const names = new VectorIndexDB(file('vector'), 2);
    const bodies = new ChunkIndexDB(file('chunk'), 2);
    try {
        const items = Array.from({ length: 501 }, (_, i) => 'file-' + i);
        await names.upsertMany(
            items.map((id) => ({ vector_id: id, item_id: id, item_type: 'filename', repr: [0, 1] }))
        );
        await bodies.insertMany(
            items.map((id) => ({ chunk_pk: id, item_id: id, chunk_id: '0', chunk_text: id, repr: [1, 0] }))
        );
        const bytes = targets.reduce(
            (sum, target) => sum + fs.statSync(file(target)).size + fs.statSync(file(target) + '-wal').size,
            0
        );
        const required = 1024 ** 3 + Math.ceil(bytes * 1.2);
        const counts = { vector: items.length, chunk: items.length };
        let available = required - 1;
        const statfs = fs.statfsSync;
        t.mock.method(fs, 'statfsSync', (directory, ...args) =>
            directory === dir ? { bavail: available, bsize: 1 } : statfs(directory, ...args)
        );
        const progress: number[] = [];
        const copy = () => copyNativeVectors(dir, 2, counts, (n) => progress.push(n));
        await assert.rejects(copy(), { requiredBytes: required, availableBytes: available });
        assert.deepEqual(progress, []);
        available = required;
        await copy();
        assert.deepEqual(progress, [500, 501, 1001, 1002]);
        assert.ok(await verifyMigrationTargets(dir, 2));
        const writers = [
            new VectorIndexDBLancedb(file('vector'), 2, { migrationWriter: true }),
            new ChunkIndexDBLancedb(file('chunk'), 2, { migrationWriter: true })
        ];
        for (const writer of writers) {
            try {
                await assert.rejects(writer.getStoredDim(), /Migration requires a new LanceDB table/);
            } finally {
                await writer.close();
            }
        }
    } finally {
        await names.close();
        await bodies.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('readonly source checks leave the main file and WAL unchanged and retain a failed close', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filemgr-source-wal-'));
    const { VectorIndexDB } = await import('../../../../main/services/storage/vector-index-db.js');
    const { ChunkIndexDB } = await import('../../../../main/services/storage/chunk-index-db.js');
    const v = new VectorIndexDB(path.join(dir, 'vector-index.db'), 2);
    const c = new ChunkIndexDB(path.join(dir, 'chunk-index.db'), 2);
    const Database = require('better-sqlite3') as typeof DatabaseType;
    const original = Database.prototype.close;
    const retained: Array<{ close(): void | Promise<void> }> = [];
    let blocked = true;
    try {
        await v.upsertMany([{ item_id: 'a', vector_id: 'v', item_type: 'filename', repr: [0, 1] }]);
        await c.insertMany([{ item_id: 'a', chunk_pk: 'c', chunk_id: '0', chunk_text: 'hello', repr: [1, 0] }]);
        const files = targets.flatMap((target) =>
            ['', '-wal'].map((suffix) => path.join(dir, target + '-index.db' + suffix))
        );
        const digest = () =>
            files.map((file) => [
                fs.statSync(file).mtimeMs,
                createHash('sha256').update(fs.readFileSync(file)).digest('hex')
            ]);
        const before = digest();
        const backends = { vector: 'native', chunk: 'native' };
        t.mock.method(Database.prototype, 'close', function (this: DatabaseType.Database) {
            if (blocked && this.readonly && this.name.endsWith('vector-index.db')) throw Error('test source close');
            return original.call(this);
        });
        await assert.rejects(
            inspectMigration(dir, backends, (cleanup) => retained.push(cleanup)),
            /test source close/
        );
        assert.equal(retained.length, 1);
        blocked = false;
        await retained[0].close();
        assert.deepEqual(await inspectMigration(dir, backends), { kind: 'native', counts: { vector: 1, chunk: 1 } });
        await copyNativeVectors(dir, 2, { vector: 1, chunk: 1 }, () => {});
        assert.deepEqual(digest(), before);
    } finally {
        blocked = false;
        await v.close();
        await c.close();
    }
    fs.rmSync(dir, { recursive: true, force: true });
});

async function holdWasmTransaction(file: string) {
    const transaction = `
        const db = new (require('node-sqlite3-wasm').Database)(process.argv[1]);
        db.run('BEGIN IMMEDIATE');
        db.run('CREATE TABLE lock_test (id INTEGER)');
        process.send('locked');
        process.on('disconnect', () => { db.run('COMMIT'); db.close(); });
    `;
    const writer = spawn(process.execPath, ['-e', transaction, file], {
        stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    });
    const exit = once(writer, 'exit');
    assert.equal(await Promise.race([once(writer, 'message').then(([signal]) => signal), exit]), 'locked');
    return async () => {
        writer.disconnect();
        assert.deepEqual(await exit, [0, null]);
    };
}

async function failureChild(profile: string, phase: string) {
    setCustomOpendeskDirectory(profile);
    Setting.updateInstanceData(JSON.parse(fs.readFileSync(path.join(profile, 'setting.json'), 'utf8')));
    LLM.rerank = async (_query, items) => items;
    LLM.embed = async () => {
        if (phase === 'offline-model-search') throw Object.assign(new Error('model offline'), { status: 422 });
        return [1, 0];
    };
    LLM.batchEmbed = async (texts) => texts.map(() => [1, 0]);
    let modelEnabled = phase !== 'known-fulltext' && phase !== 'inflight-replace';
    const getModel = Setting.prototype.getDefaultEmbeddingModelInstance;
    Setting.prototype.getDefaultEmbeddingModelInstance = function () {
        return modelEnabled ? getModel.call(this) : null;
    };
    const app = path.join(profile, 'filemgr');
    const dir = path.join(app, 'storage');
    const root = path.join(profile, 'files');
    const owner = new FileManagerWorker('filemgr', app);
    owner.config = { entries: [{ root, include_patterns: ['**/*'], exclude_patterns: [] }] };
    if (phase === 'empty-lance') owner.config.entries = [];
    if (phase === 'remove-offline' || phase === 'online-with-offline') {
        for (const suffix of ['.offline', '.also-offline'])
            owner.config.entries.push({ ...owner.config.entries[0], root: root + suffix });
    }
    if (phase.startsWith('occupied-')) {
        const product = phase.slice('occupied-'.length);
        const isLock = product.startsWith('wasm');
        const fullTextBlocked = product === 'bm25' || product === 'wasm-bm25';
        const target = fullTextBlocked ? 'bm25' : 'chunk';
        const oldFile = path.join(dir, target + '-index.db');
        const lock = path.join(dir, target + '-index.wasm.db.lock');
        const rm = fs.promises.rm;
        let busy = true;
        let attempts = 0;
        fs.promises.rm = (file, options) => {
            if (!isLock && busy && String(file) === oldFile) {
                attempts++;
                throw Object.assign(new Error('index file in use'), { code: 'EBUSY', path: oldFile });
            }
            return rm(file, options);
        };
        const wasmFile = lock.slice(0, -'.lock'.length);
        const switchModel = product === 'wasm-model-change';
        const releaseWriter = isLock && product !== 'wasm-stale' ? await holdWasmTransaction(wasmFile) : null;
        let newModelBatches = 0;
        if (switchModel) {
            const usingNewModel = () => getModel.call(Setting.getInstance())?.model_name === 'model-b';
            const vector = () => (usingNewModel() ? [0, 1] : [1, 0]);
            LLM.embed = async () => vector();
            LLM.batchEmbed = async (texts) => {
                if (usingNewModel()) newModelBatches++;
                return texts.map(vector);
            };
        }
        if (product === 'wasm-stale') {
            const crashed = spawnSync(process.execPath, [
                '-e',
                "const db = new (require('node-sqlite3-wasm').Database)(process.argv[1]); " +
                    "db.run('BEGIN IMMEDIATE'); process.exit(78)",
                wasmFile
            ]);
            assert.equal(crashed.status, 78);
        }
        const refresh = async () => {
            await owner.forceRefreshScan();
            await owner.taskQueue.onIdle();
        };
        const finds = async (name: string, route: string) => {
            const result = await owner.searchIndexedFiles(name, { routes: [route], topK: 10 });
            return result.results.some((row) => row.path === path.join(root, name + '.md'));
        };
        let pendingGeneration: number | undefined;
        for (const name of ['firstaddition', 'secondaddition']) {
            await owner.initialize();
            await owner.taskQueue.onIdle();
            if (switchModel && name === 'firstaddition') {
                assert.equal((await owner.getFileSystemStatus()).alerts[0]?.data?.path, lock);
                const settingsFile = path.join(profile, 'setting.json');
                const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
                settings.models[0].model_name = 'model-b';
                fs.writeFileSync(settingsFile, JSON.stringify(settings));
                Setting.updateInstanceData(settings);
                pendingGeneration = owner.storage.scannerState.embedding_generation + 1;
                await owner.embeddingConfigChanged();
                await owner.taskQueue.onIdle();
                assert.ok(
                    fs.existsSync(wasmFile) && fs.existsSync(lock),
                    'model change must preserve the active writer'
                );
            }
            fs.writeFileSync(path.join(root, name + '.md'), name + ' body');
            await refresh();
            await refresh();
            assert.equal(await finds(name, 'keyword'), true, 'scan during ' + phase + ': ' + name);
            assert.equal(await finds(name, fullTextBlocked ? 'content_semantic' : 'bm25'), true);
            const state = owner.storage.scannerState;
            assert.ok(fullTextBlocked ? state.bm25_reset_pending : state.semantic_reset_pending);
            pendingGeneration ??= state.embedding_generation;
            assert.equal(state.embedding_generation, pendingGeneration);
            const alert = (await owner.getFileSystemStatus()).alerts[0];
            if (isLock) {
                assert.equal(alert.code, 'index_recovery_lock');
                assert.equal(alert.data.path, lock);
                assert.ok(fs.existsSync(lock));
                if (switchModel) assert.equal(state.embedding_model, 'model-b');
                if (!fullTextBlocked)
                    assert.ok(fs.existsSync(path.join(dir, 'vector-index.db')), 'preflight both semantic stores');
            } else {
                assert.equal(alert.code, 'index_recovery_wait');
                assert.ok(attempts > 0);
            }
            assert.ok(!fs.readdirSync(dir).some((entry) => entry.startsWith('retained-')));
            if (name === 'firstaddition') await owner.finalize();
        }
        busy = false;
        assert.equal(newModelBatches, 0);
        if (releaseWriter) await releaseWriter();
        if (product === 'wasm-stale') fs.renameSync(lock, lock + '.released');
        await refresh();
        for (const name of ['firstaddition', 'secondaddition']) {
            assert.equal(await finds(name, 'bm25'), true);
            assert.equal(await finds(name, 'content_semantic'), true);
        }
        assert.equal(owner.storage.scannerState.embedding_generation, pendingGeneration);
        if (switchModel) {
            assert.equal(owner.storage.scannerState.embedding_model, 'model-b');
            assert.ok(newModelBatches > 0);
        }
        assert.ok(!owner.storage.scannerState.semantic_reset_pending);
        assert.ok(!owner.storage.scannerState.bm25_reset_pending);
        await owner.finalize();
        return;
    }
    let upgradeEvents = 0;
    owner.callApp = async (method, event) => {
        if (method === 'publishStatusChanged' && event.reason === 'index-upgrade-started') upgradeEvents++;
    };
    if (phase === 'extension-signal') {
        const Database = require('better-sqlite3') as typeof DatabaseType;
        const crashOnLoad = function (this: DatabaseType.Database) {
            process.kill(process.pid, 'SIGILL');
            return this;
        };
        Database.prototype.loadExtension = crashOnLoad;
        const preload = `import { createRequire } from 'node:module';
            createRequire(${JSON.stringify(import.meta.url)})('better-sqlite3').prototype.loadExtension = ${crashOnLoad};`;
        process.env.NODE_OPTIONS = [
            process.env.NODE_OPTIONS,
            '--import=data:text/javascript,' + encodeURIComponent(preload)
        ]
            .filter(Boolean)
            .join(' ');
    }
    if (phase === 'probe-exited-early') {
        process.env.NODE_OPTIONS = [process.env.NODE_OPTIONS, '--import=data:text/javascript,process.exit(0)']
            .filter(Boolean)
            .join(' ');
    }
    if (phase === 'readonly-creating') {
        const storage = new FSStorage(app);
        await storage.initializeReadonly();
        assert.equal(storage.mode, 'base-only');
        await storage.close();
        return;
    }
    let stateBlocked = phase === 'state-read';
    const read = fs.readFileSync;
    const statePath = path.join(app, 'scanner_state.json');
    const before = fs.existsSync(statePath) ? read(statePath, 'utf8') : null;
    if (stateBlocked)
        fs.readFileSync = ((file, ...args) => {
            if (stateBlocked && String(file) === statePath)
                throw Object.assign(Error('state temporarily unavailable'), { code: 'EACCES' });
            return read(file, ...args);
        }) as typeof read;
    let copies = 0;
    if (phase === 'recovery-without-copy') {
        const copy = fs.promises.cp;
        fs.promises.cp = async (from, to, options) => {
            if (String(to).startsWith(path.join(dir, 'retained-'))) copies++;
            return copy(from, to, options);
        };
    }
    const flags = new Int32Array(new SharedArrayBuffer(6 * Int32Array.BYTES_PER_ELEMENT));
    Atomics.store(flags, Fault.denySpace, Number(phase === 'space' || phase === 'stale-button'));
    Atomics.store(flags, Fault.cleanupSnapshotBlocked, Number(phase === 'cleanup-snapshot'));
    const badEmptyTable = phase.startsWith('empty-target-dimension-') ? phase.split('-').at(-1) : undefined;
    const sampleFailure =
        phase === 'sample-failure' ||
        phase === 'sample-byte-failure' ||
        phase === 'manual-upgrade-rebuild' ||
        phase === 'manual-upgrade-discard-interrupted';
    installMigrationFaults(phase, dir, flags);
    if (
        [
            'space',
            'stale-button',
            'cleanup-snapshot',
            'busy-cleanup',
            'append-commit-error',
            'one-copied',
            'thread-exit',
            'disk-unreadable',
            'sample-retry'
        ].includes(phase) ||
        sampleFailure ||
        badEmptyTable
    ) {
        MigrationSession.prototype['startWorker'] = function () {
            const worker = new Worker(fileURLToPath(import.meta.url), {
                execArgv: ['--import', 'tsx'],
                workerData: { migrationFault: phase, directory: dir, flags, paths: { opendeskDirectory: profile } }
            });
            if (phase === 'one-copied')
                worker.on('exit', (code) => {
                    if (code === 78) process.exit(78);
                });
            return worker;
        };
    }
    if (phase === 'empty-reconciled') {
        const update = BaseStorage.prototype.update;
        BaseStorage.prototype.update = async function (items, opts) {
            await update.call(this, items, opts);
            if (
                items.length === 500 &&
                items.every((row) => row.embedded === 0 && Number.isSafeInteger(row.embedding_generation))
            )
                process.exit(78);
        };
    }
    if (phase === 'empty-half') {
        const dim = VectorIndexDBLancedb.prototype.getStoredDim;
        VectorIndexDBLancedb.prototype.getStoredDim = async function () {
            await dim.call(this);
            process.exit(78);
        };
    }
    if (phase === 'published-open') {
        const open = FSStorage.prototype._newStorageHolder;
        let failOnce = true;
        FSStorage.prototype._newStorageHolder = async function (options) {
            if (
                failOnce &&
                options.mode === 'full' &&
                this.scannerState.vector_backend === 'lancedb' &&
                !this.scannerState.semantic_migration
            ) {
                failOnce = false;
                throw Object.assign(Error('fresh connection temporarily unavailable'), { code: 'EIO' });
            }
            return open.call(this, options);
        };
    }
    const snapshot = FSStorage.prototype._writeScannerStateSnapshot;
    FSStorage.prototype._writeScannerStateSnapshot = async function (next, commit) {
        if (Atomics.load(flags, Fault.cleanupSnapshotBlocked) && next.semantic_migration?.pending_cleanup?.length === 1)
            throw Object.assign(Error('cannot save remaining cleanup list'), { code: 'EIO' });
        if (next.semantic_migration === null && next.vector_backend === 'lancedb' && phase === 'empty-final')
            process.exit(78);
        if (next.semantic_migration?.creating && phase === 'before-empty-record') process.exit(78);
        if (next.semantic_migration?.pending_cleanup?.length === 2 && phase === 'verified') process.exit(78);
        await snapshot.call(this, next, commit);
        if (next.semantic_migration?.creating && phase === 'empty-record') process.exit(78);
        if (next.semantic_migration?.pending_cleanup?.length === 2 && phase === 'switched') process.exit(78);
        if (next.semantic_migration?.pending_cleanup?.length === 1 && phase === 'one-cleaned') process.exit(78);
    };
    if (phase === 'auto-reset') {
        const drop = FSStorage.prototype._dropFilemgrStores;
        FSStorage.prototype._dropFilemgrStores = async function (...args) {
            await drop.apply(this, args);
            process.exit(78);
        };
    }
    const allowBuild = owner._enqueueBuildWork.bind(owner);
    const allowFullText = owner._enqueueFullTextQueue.bind(owner);
    if (phase === 'preserve-fulltext') {
        owner._enqueueBuildWork = () => {};
        owner._enqueueFullTextQueue = () => {};
    }
    await owner.initialize();
    await owner.taskQueue.onIdle();
    if (phase === 'state-read') {
        assert.equal(owner._initError?.code, 'EACCES');
        assert.equal(read(statePath, 'utf8'), before);
        for (const t of targets) assert.ok(sourceRows(path.join(dir, t + '-index.db'), t).length);
        assert.equal(owner.scanners.size, 0);
        stateBlocked = false;
        await owner.forceRefreshScan();
        await owner.taskQueue.onIdle();
        assert.equal((await owner.searchIndexedFiles('same', { routes: ['keyword'] })).results.length, 2);
    }
    assert.equal(owner._initError, null);
    if (phase === 'recovery-without-copy') {
        assert.equal(copies, 0);
        assert.equal(owner.storage.mode, 'full');
        assert.equal((await owner.searchIndexedFiles('planetarium', { routes: ['bm25'] })).results.length, 1);
        assert.ok(!fs.readdirSync(dir).some((name) => name.startsWith('retained-')));
    }
    if (phase === 'legacy-backups') {
        const backup = path.join(dir, 'retained-bm25-aBC123');
        assert.ok(!fs.existsSync(backup));
        assert.equal((await owner.setSourcePaused({ root, paused: true })).status, 'ok');
        fs.mkdirSync(backup);
        fs.writeFileSync(path.join(backup, 'bm25-index.db'), 'previous indexed text');
        assert.equal((await owner.reconcileConfig({ entries: [] })).status, 'ok');
        assert.ok(!fs.existsSync(backup));
        assert.ok(fs.existsSync(path.join(dir, 'retained-bm25-user')));
    }
    if (['disk-unreadable', 'extension-signal', 'probe-exited-early'].includes(phase)) {
        assert.equal((await owner.getFileSystemStatus()).upgrade, null);
        assert.equal((await owner.searchIndexedFiles('same', { routes: ['keyword'] })).results.length, 2);
        assert.equal(owner.storage.mode, 'base-only');
        assert.equal(owner.scanners.size, 1);
    }
    if (phase === 'published-open') {
        const paused = (await owner.getFileSystemStatus()).upgrade;
        assert.equal(paused.kind, 'retry');
        assert.ok(!owner.storage.scannerState.semantic_migration);
        const gen = owner.storage.scannerState.embedding_generation;
        for (const t of targets) assert.ok(!fs.existsSync(path.join(dir, t + '-index.db')));
        await owner.applyIndexUpgrade('retry', paused.requestId);
        await owner.taskQueue.onIdle();
        assert.ok(
            !(await owner.getFileSystemStatus()).upgrade,
            'published targets must reopen after a transient failure'
        );
        assert.equal(owner.storage.scannerState.embedding_generation, gen);
        assert.equal((await owner.searchIndexedFiles('same', { routes: ['content_semantic'] })).results.length, 2);
    }
    if (phase === 'stale-button') {
        const previous = (await owner.getFileSystemStatus()).upgrade;
        assert.equal(previous.kind, 'space');
        await owner.initialize();
        await owner.taskQueue.onIdle();
        const current = (await owner.getFileSystemStatus()).upgrade;
        assert.equal(current.kind, 'space');
        Atomics.store(flags, Fault.denySpace, 0);
        await owner.applyIndexUpgrade('retry', previous.requestId);
        await owner.taskQueue.onIdle();
        for (const t of targets) assert.ok(fs.existsSync(path.join(dir, t + '-index.db')), 'late button cannot delete');
        await owner.applyIndexUpgrade('retry', current.requestId);
        await owner.taskQueue.onIdle();
        assert.equal((await owner.searchIndexedFiles('same', { routes: ['keyword'] })).results.length, 2);
    }
    if (phase === 'cleanup-snapshot') {
        assert.equal((await owner.getFileSystemStatus()).upgrade.kind, 'retry');
        assert.deepEqual(owner.storage.scannerState.semantic_migration, { pending_cleanup: ['vector', 'chunk'] });
        assert.ok(fs.existsSync(path.join(dir, 'vector-index.db')));
        Atomics.store(flags, Fault.cleanupSnapshotBlocked, 0);
        await owner.applyIndexUpgrade('retry', (await owner.getFileSystemStatus()).upgrade.requestId);
        await owner.taskQueue.onIdle();
        assert.ok(!owner.storage.scannerState.semantic_migration);
        assert.equal(fs.existsSync(path.join(dir, 'vector-index.db')), false);
        assert.equal((await owner.searchIndexedFiles('same', { routes: ['keyword'] })).results.length, 2);
    }
    if (phase === 'inflight-replace') {
        const { promise: entered, resolve: enter } = Promise.withResolvers<void>();
        const { promise: hold, resolve: release } = Promise.withResolvers<void>();
        const keyword = owner._runKeywordRoute.bind(owner);
        let oldHits = 0;
        owner._runKeywordRoute = async (context) => {
            const previous = await keyword(context);
            oldHits = previous.results.length;
            enter();
            await hold;
            return previous;
        };
        const stale = owner.searchIndexedFiles('same', { routes: ['keyword'] });
        await entered;
        assert.equal(oldHits, 2);
        modelEnabled = true;
        await owner.initialize();
        await owner.taskQueue.onIdle();
        release();
        const result = await stale;
        assert.deepEqual(result.results, []);
        assert.equal(result.code, 'INDEX_UPGRADING');
        owner._runKeywordRoute = keyword;
        assert.equal((await owner.searchIndexedFiles('same', { routes: ['keyword'] })).results.length, 2);
    }
    if (phase === 'append-commit-error') assert.equal(Atomics.load(flags, Fault.appendErrors), 1);
    if (phase === 'thread-exit' || phase === 'append-commit-error' || phase === 'source-dimension-failure') {
        assert.equal((await owner.getFileSystemStatus()).upgrade?.kind, 'retry');
        assert.equal(owner.scanners.size, 0);
    }
    if (badEmptyTable) {
        assert.equal(Atomics.load(flags, Fault.badEmptyCreations), 2);
        assert.equal((await owner.getFileSystemStatus()).upgrade?.kind, 'retry');
        assert.equal(owner.scanners.size, 0);
    }
    if (phase === 'sample-retry' || sampleFailure) {
        assert.equal(Atomics.load(flags, Fault.verificationWrites), 2);
        const status = await owner.getFileSystemStatus();
        if (sampleFailure) {
            assert.equal(status.upgrade.kind, 'retry');
            assert.equal(owner.scanners.size, 0);
            for (const t of targets) assert.ok(sourceRows(path.join(dir, t + '-index.db'), t).length);
        } else {
            assert.ok(!status.upgrade);
            assert.equal((await owner.searchIndexedFiles('same', { routes: ['name_semantic'] })).results.length, 2);
        }
    }
    if (phase === 'manual-upgrade-rebuild' || phase === 'manual-upgrade-discard-interrupted') {
        const source = (target: string) => path.join(dir, target + '-index.db');
        const sources = () => targets.map((target) => sourceRows(source(target), target));
        const beforeSources = sources();
        const original = path.join(root, 'b', 'same.md');
        const originalBytes = fs.readFileSync(original);
        const generation = owner.storage.scannerState.embedding_generation;
        const requestId = (await owner.getFileSystemStatus()).upgrade.requestId;
        await owner.applyIndexUpgrade('rebuild', requestId + '-expired');
        assert.deepEqual(sources(), beforeSources);

        if (phase === 'manual-upgrade-discard-interrupted') {
            const unlink = fs.unlinkSync;
            fs.unlinkSync = (file) => {
                unlink(file);
                if (String(file) === source('vector')) process.exit(78);
            };
            await owner.applyIndexUpgrade('rebuild', requestId);
            assert.fail('the fixture must exit after clearing the first SQLite store');
        }

        // Hold off ordinary initialization until the cleanup API has returned.
        const { promise: initialize, resolve: continueInitializing } = Promise.withResolvers<void>();
        const continuation = owner._continueInitializeAfterProbe.bind(owner);
        owner._continueInitializeAfterProbe = async (...args) => {
            await initialize;
            return continuation(...args);
        };
        modelEnabled = false;
        Atomics.store(flags, Fault.denySpace, 1);
        try {
            const result = await owner.applyIndexUpgrade('rebuild', requestId);
            assert.equal(result.data.upgrade, null);
            assert.equal(owner.storage.scannerState.embedding_generation, generation);
            assert.ok(!owner.storage.scannerState.semantic_reset_pending);
            for (const target of targets) {
                assert.equal(fs.existsSync(source(target)), false);
                assert.equal(fs.existsSync(lanceDirOf(source(target))), false);
            }
            assert.deepEqual(fs.readFileSync(original), originalBytes);
        } finally {
            modelEnabled = true;
            Atomics.store(flags, Fault.denySpace, 0);
            continueInitializing();
            await owner.taskQueue.onIdle();
        }
        assert.equal((await owner.getFileSystemStatus()).upgrade, null);
        assert.equal(owner.storage.scannerState.embedding_generation, generation + 1);
        assert.equal((await owner.searchIndexedFiles('same', { routes: ['name_semantic'] })).results.length, 2);
        assert.equal((await owner.searchIndexedFiles('planetarium', { routes: ['bm25'] })).results.length, 1);
    }
    if (['offline-root', 'remove-offline', 'remount', 'online-with-offline'].includes(phase)) {
        const status = await owner.getFileSystemStatus();
        assert.equal(status.upgrade, null);
        assert.equal(owner.storage.mode, 'full');
        if (phase === 'online-with-offline') {
            assert.equal((await owner.searchIndexedFiles('planetarium', { routes: ['bm25'] })).results.length, 1);
            assert.equal((await owner.searchIndexedFiles('same', { routes: ['name_semantic'] })).results.length, 2);
        }
        if (phase === 'remount') {
            fs.renameSync(root + '.offline', root);
            await owner.forceRefreshScan();
            await owner.taskQueue.onIdle();
            assert.equal((await owner.searchIndexedFiles('planetarium', { routes: ['bm25'] })).results.length, 1);
            assert.equal((await owner.searchIndexedFiles('same', { routes: ['name_semantic'] })).results.length, 2);
            assert.equal(owner.storage.mode, 'full');
        }
        if (phase === 'remove-offline') {
            const stillWaiting = await owner.reconcileConfig({ entries: owner.config.entries.slice(0, 2) });
            assert.equal(stillWaiting.status, 'ok');
            assert.equal(owner.storage.mode, 'full');
            const next = { entries: owner.config.entries.slice(0, 1) };
            const result = await owner.reconcileConfig(next);
            assert.equal(result.status, 'ok');
            await owner.taskQueue.onIdle();
            assert.deepEqual(
                owner._lastConfig.entries.map((e) => e.root),
                [root]
            );
            assert.equal(owner.storage.mode, 'full');
        }
    }
    if (phase === 'check-generation') {
        assert.ok(!(await owner.getFileSystemStatus()).upgrade);
        assert.equal(owner.scanners.size, 1);
        assert.equal((await owner.searchIndexedFiles('same', { routes: ['keyword'] })).results.length, 2);
    }
    if (phase === 'space') {
        const state = await owner.getFileSystemStatus();
        assert.equal(state.upgrade.kind, 'space');
        for (const target of targets) assert.ok(sourceRows(path.join(dir, target + '-index.db'), target).length);
        await owner.forceRefreshScan();
        assert.equal(owner.scanners.size, 0);
        assert.equal((await owner.resetFileSystemStorage()).status, 'error');
        assert.equal((await owner.searchIndexedFiles('same')).code, 'INDEX_UPGRADING');
        assert.match(await owner.extractFileText(path.join(root, 'b', 'same.md')), /planetarium/);
        Atomics.store(flags, Fault.denySpace, 0);
        const { window, document } = parseHTML('<html><head></head><body></body></html>');
        Object.assign(globalThis, { window });
        window.applicationAPI = { call: (method, ...args) => owner[method](...args) };
        setSnapshot(state);
        let pressed;
        const banner = createBanner({
            document,
            onForceRefresh: () => assert.fail(),
            onUpgrade: (action, requestId) => {
                pressed = applyIndexUpgrade(action, requestId);
                return pressed;
            }
        });
        banner.element.querySelector('.fs-refresh-btn').click();
        await pressed;
        await owner.taskQueue.onIdle();
        assert.ok(owner.scanners.size);
        assert.equal((await owner.searchIndexedFiles('same', { routes: ['keyword'] })).results.length, 2);
    }
    if (phase === 'busy-cleanup') {
        for (let i = 0; i < 2; i++) {
            await owner.forceRefreshScan();
            await owner.taskQueue.onIdle();
            assert.equal(Atomics.load(flags, Fault.cleanupAttempts), 1);
            assert.equal(owner.scanners.size, 1);
            assert.equal((await owner.searchIndexedFiles('same', { routes: ['keyword'] })).results.length, 2);
        }
        assert.deepEqual(owner.storage.scannerState.semantic_migration, { pending_cleanup: ['chunk'] });
    }
    if (['preserve-fulltext', 'known-fulltext', 'offline-model-search'].includes(phase)) {
        assert.equal((await owner.searchIndexedFiles('same', { routes: ['keyword'] })).results.length, 2);
        const file = path.join(root, 'b', 'same.md');
        const hits = await owner.storage.storage.searchBM25('planetarium', { field: 'full_text', topK: 3 });
        assert.deepEqual(
            hits.map((hit) => hit.item_id),
            [file]
        );
        const query = await owner.searchIndexedFiles('planetarium', { routes: ['bm25'], topK: 3 });
        assert.deepEqual(
            query.results.map((r) => r.path),
            [path.join(root, 'b', 'same.md')]
        );
    }
    if (phase === 'empty-lance') {
        assert.equal(owner.storage.mode, 'full');
        assert.equal(owner.scanners.size, 0);
        assert.equal(upgradeEvents, 0);
        for (const target of targets) {
            const db = await getLanceSdk().connect(lanceDirOf(path.join(dir, target + '-index.db')));
            try {
                const table = await db.openTable(target === 'vector' ? 'vectors' : 'chunks');
                try {
                    assert.equal(await table.countRows(), 0);
                } finally {
                    table.close();
                }
            } finally {
                db.close();
            }
        }
    }
    if (phase === 'original-hits') {
        for (const route of ['name_semantic', 'content_semantic']) {
            const found = await owner.searchIndexedFiles('same', { routes: [route] });
            assert.deepEqual(
                found.results.map((row) => row.path).sort(),
                ['a', 'b'].map((dir) => path.join(root, dir, 'same.md'))
            );
        }
    }
    if (phase.startsWith('verify-write')) {
        const file = path.join(root, 'b', 'same.md');
        assert.match(await owner.extractFileText(file), /planetarium/);
        for (const route of ['name_semantic', 'content_semantic']) {
            const old = await owner.searchIndexedFiles('same', { routes: [route], topK: 5 });
            const originallyEmpty =
                phase === (route === 'name_semantic' ? 'verify-write-empty-vector' : 'verify-write-empty-chunk');
            assert.equal(
                old.results.some((row) => row.path === file),
                !originallyEmpty
            );
        }
        fs.writeFileSync(file, 'postrecoverytuning acoustic content');
        await owner.forceRefreshScan();
        await owner.taskQueue.onIdle();
        const found = await owner.searchIndexedFiles('postrecoverytuning', { routes: ['bm25'], topK: 5 });
        assert.deepEqual(
            found.results.map((row) => row.path),
            [file]
        );
        const semantic = await owner.searchIndexedFiles('acoustic', { routes: ['content_semantic'], topK: 5 });
        assert.match(semantic.results.find((row) => row.path === file)?.snippet ?? '', /postrecoverytuning/);
        const names = await owner.searchIndexedFiles('same', { routes: ['name_semantic'], topK: 5 });
        assert.ok(names.results.some((row) => row.path === file));
    }
    if (
        [
            'known-fulltext',
            'offline-model-search',
            'check-generation',
            'offline-root',
            'remove-offline',
            'verify-write'
        ].includes(phase) &&
        !before?.includes('"native"')
    )
        assert.equal(upgradeEvents, 0);
    owner._enqueueBuildWork = allowBuild;
    owner._enqueueFullTextQueue = allowFullText;
    await owner.finalize();
}

function fault(profile: string, phase: string, expected = 78) {
    const r = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url)], {
        env: { ...process.env, OPENDESK_CONFIG_DIRECTORY: profile, FILEMGR_UPGRADE_FAULT: phase },
        encoding: 'utf8',
        timeout: 45000
    });
    assert.equal(r.status, expected, profile + '\n' + r.stdout + r.stderr);
}

function forgetSemanticState(profile: string) {
    const file = path.join(profile, 'filemgr', 'scanner_state.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const key of ['vec_dim', 'chunk_level', 'embedding_model', 'vector_backend', 'chunk_backend'])
        saved[key] = null;
    fs.writeFileSync(file, JSON.stringify(saved));
}

function nativeFixture() {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'filemgr-upgrade-interrupt-'));
    const root = path.join(profile, 'files');
    for (const name of ['a', 'b']) {
        fs.mkdirSync(path.join(root, name), { recursive: true });
        fs.writeFileSync(path.join(root, name, 'same.md'), name === 'a' ? 'observatory' : 'planetarium');
    }
    restart(profile, 'native');
    const statePath = path.join(profile, 'filemgr', 'scanner_state.json');
    const state = () => JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const source = (t: string) => path.join(profile, 'filemgr', 'storage', t + '-index.db');
    return { profile, statePath, state, source };
}

test(
    'locked startup survives a native instruction fault while probing the old vector extension',
    { skip: process.platform === 'win32' },
    () => {
        const { profile, state, source } = nativeFixture();
        const old = state();
        const sources = () => targets.map((t) => sourceRows(source(t), t));
        const before = sources();
        fault(profile, 'extension-signal', 0);
        assert.deepEqual(sources(), before);
        assert.equal(state().embedding_generation, old.embedding_generation);
        assert.equal(restart(profile, 'lancedb').generation, old.embedding_generation);
        fault(profile, 'verify-write', 0);
        fs.rmSync(profile, { recursive: true, force: true });
    }
);

test('an interrupted probe that exits normally without testing the extension leaves the upgrade retryable', () => {
    const { profile, state, source } = nativeFixture();
    const generation = state().embedding_generation;
    const before = targets.map((t) => sourceRows(source(t), t));
    fault(profile, 'probe-exited-early', 0);
    assert.deepEqual(
        targets.map((t) => sourceRows(source(t), t)),
        before
    );
    assert.equal(restart(profile, 'lancedb').generation, generation);
    fs.rmSync(profile, { recursive: true, force: true });
});

for (const phase of ['one-copied', 'verified', 'switched', 'one-cleaned']) {
    test('locked startup recovers when interrupted at ' + phase, () => {
        const { profile, state, source } = nativeFixture();
        const generation = state().embedding_generation;
        fault(profile, phase);
        assert.equal(fs.existsSync(source('vector')), phase !== 'one-cleaned');
        assert.ok(fs.existsSync(source('chunk')));
        if (phase === 'one-copied') {
            assert.ok(fs.existsSync(lanceDirOf(source('vector'))));
            assert.equal(fs.existsSync(lanceDirOf(source('chunk'))), false);
        }
        assert.equal(state().vector_backend, ['one-copied', 'verified'].includes(phase) ? 'native' : 'lancedb');
        assert.equal(restart(profile, 'lancedb').generation, generation);
        assert.equal(restart(profile, 'lancedb').embeddedFiles, 0);
        assert.ok(!state().semantic_migration);
        fault(profile, 'verify-write', 0);
        fs.rmSync(profile, { recursive: true, force: true });
    });
}

for (const corrupt of [true, false]) {
    test('automatic recovery resumes its generation with ' + (corrupt ? 'corrupt state' : 'valid full text'), () => {
        const { profile, state, statePath, source } = nativeFixture();
        const old = state();
        if (corrupt) fs.writeFileSync(statePath, '{broken');
        else {
            fault(profile, 'known-fulltext', 0);
            fs.writeFileSync(statePath, JSON.stringify({ ...old, chunk_backend: null }));
        }
        fault(profile, 'auto-reset');
        const pending = state();
        assert.ok(pending.semantic_reset_pending);
        assert.equal(pending.embedding_model, 'model-a');
        assert.equal(pending.vec_dim, 2);
        assert.equal(pending.chunk_level, 'structured');
        assert.ok(!pending.semantic_migration);
        for (const t of targets) assert.equal(fs.existsSync(source(t)), false);
        if (!corrupt) fault(profile, 'preserve-fulltext', 0);
        const dir = path.dirname(source('vector'));
        assert.ok(!fs.readdirSync(dir).some((name) => name.startsWith('retained-')));
        const recovered = restart(profile, 'lancedb');
        assert.equal(recovered.generation, pending.embedding_generation);
        assert.ok(!state().semantic_reset_pending);
        assert.equal(state().bm25_generation, corrupt ? pending.bm25_generation : old.bm25_generation);
        fault(profile, 'verify-write', 0);
        fs.rmSync(profile, { recursive: true, force: true });
    });
}

for (const phase of ['before-empty-record', 'empty-record', 'empty-half', 'empty-final']) {
    test('first empty target resumes once after ' + phase, () => {
        const { profile, state, source } = nativeFixture();
        const generation = state().embedding_generation;
        for (const t of targets) cleanNativeSource(path.dirname(source(t)), t);
        forgetSemanticState(profile);
        fault(profile, phase);
        assert.equal(state().embedding_generation, generation);
        if (phase === 'before-empty-record' || phase === 'empty-record')
            for (const t of targets) assert.equal(fs.existsSync(lanceDirOf(source(t))), false);
        if (phase !== 'before-empty-record') assert.deepEqual(state().semantic_migration, { creating: true });
        assert.equal(restart(profile, 'lancedb').generation, generation + 1);
        assert.equal(restart(profile, 'lancedb').embeddedFiles, 0);
        fault(profile, 'verify-write', 0);
        fs.rmSync(profile, { recursive: true, force: true });
    });
}

for (const phase of ['space', 'busy-cleanup']) {
    test('locked worker resumes scanning after ' + phase, () => {
        const { profile, state, source } = nativeFixture();
        fault(profile, phase, 0);
        assert.equal(fs.existsSync(source('chunk')), phase === 'busy-cleanup');
        assert.equal(restart(profile, 'lancedb').embeddedFiles, 0);
        assert.equal(fs.existsSync(source('chunk')), false);
        assert.ok(!state().semantic_migration);
        fault(profile, 'verify-write', 0);
        fs.rmSync(profile, { recursive: true, force: true });
    });
}

for (const phase of ['sample-retry', 'sample-failure', 'sample-byte-failure', 'append-commit-error']) {
    test('locked startup recovers after ' + phase, (t) => {
        const { profile, state, source } = nativeFixture();
        t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
        const generation = state().embedding_generation;
        const sources = () => targets.map((target) => sourceRows(source(target), target));
        const before = sources();
        fault(profile, phase, 0);
        if (phase !== 'sample-retry') {
            assert.deepEqual(sources(), before);
            assert.equal(state().vector_backend, 'native');
            assert.equal(state().chunk_backend, 'native');
            assert.ok(!state().semantic_migration);
        }
        assert.equal(restart(profile, 'lancedb').generation, generation);
        fault(profile, 'verify-write', 0);
    });
}

test('a confirmed rebuild recovers a failed upgrade and preserves original files and full-text search', (t) => {
    const { profile, state } = nativeFixture();
    t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
    const generation = state().embedding_generation;
    fault(profile, 'manual-upgrade-rebuild', 0);
    assert.equal(restart(profile, 'lancedb').generation, generation + 1);
});

test('locked startup finishes a confirmed migration discard interrupted during SQLite cleanup', (t) => {
    const { profile, state, source } = nativeFixture();
    t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
    const generation = state().embedding_generation;
    fault(profile, 'manual-upgrade-discard-interrupted');
    assert.equal(fs.existsSync(source('vector')), false);
    assert.ok(sourceRows(source('chunk'), 'chunk').length);
    assert.deepEqual(state().semantic_migration, { discarding: true });
    assert.equal(state().embedding_generation, generation);
    assert.equal(restart(profile, 'lancedb').generation, generation + 1);
    assert.equal(fs.existsSync(source('chunk')), false);
    assert.equal(state().semantic_migration, null);
});

test('a source dimension mismatch during copy leaves both native stores readable', (t) => {
    const { profile, state, source } = nativeFixture();
    t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
    const generation = state().embedding_generation;
    const sources = () => targets.map((target) => sourceRows(source(target), target));
    const originalChunks = sourceRows(source('chunk'), 'chunk');

    function replaceChunkVectors(dim: number) {
        const Database = require('better-sqlite3') as typeof DatabaseType;
        const db = new Database(source('chunk'));
        try {
            loadSqliteVec(db);
            db.transaction(() => {
                db.exec('DROP TABLE chunk_index_vec');
                db.exec(
                    `CREATE VIRTUAL TABLE chunk_index_vec USING vec0(chunk_pk TEXT PRIMARY KEY, repr float[${dim}])`
                );
                const insert = db.prepare('INSERT INTO chunk_index_vec VALUES (?, ?)');
                for (const row of originalChunks) {
                    insert.run(row.chunk_pk, dim === 2 ? row.repr : Float32Array.of(1, 0, 0));
                }
            })();
        } finally {
            db.close();
        }
    }

    replaceChunkVectors(3);
    const before = sources();
    fault(profile, 'source-dimension-failure', 0);
    assert.deepEqual(sources(), before);
    assert.equal(state().vector_backend, 'native');
    assert.equal(state().chunk_backend, 'native');
    assert.ok(!state().semantic_migration);
    assert.ok(fs.existsSync(lanceDirOf(source('vector'))));
    replaceChunkVectors(2);
    assert.equal(restart(profile, 'lancedb').generation, generation);
});

test('a target lost after verified migration is rebuilt from original files', (t) => {
    const { profile, state, source } = nativeFixture();
    t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
    fault(profile, 'switched');
    assert.deepEqual(state().semantic_migration, { pending_cleanup: ['vector', 'chunk'] });
    for (const target of targets) assert.equal(sourceRows(source(target), target).length, 2);
    fs.rmSync(lanceDirOf(source('vector')), { recursive: true });
    fault(profile, 'original-hits', 0);
    assert.equal(state().last_rebuild_event.reason, 'index_recovery');
    fault(profile, 'verify-write', 0);
});

for (const empty of [['vector'], ['chunk'], ['vector', 'chunk']] as const) {
    test('native migration with zero rows in ' + empty.join(' and '), () => {
        const { profile, state, source } = nativeFixture();
        const generation = state().embedding_generation;
        const Database = require('better-sqlite3') as typeof DatabaseType;
        for (const target of empty) {
            const db = new Database(source(target));
            try {
                loadSqliteVec(db);
                db.exec('DELETE FROM ' + target + '_index_meta; DELETE FROM ' + target + '_index_vec');
            } finally {
                db.close();
            }
        }
        const emptyTable = empty[0] === 'vector' ? 'vectors' : 'chunks';
        const before = targets.map((target) => sourceRows(source(target), target));
        fault(profile, 'empty-target-dimension-' + emptyTable, 0);
        assert.deepEqual(
            targets.map((target) => sourceRows(source(target), target)),
            before
        );
        assert.equal(state().vector_backend, 'native');
        assert.equal(state().chunk_backend, 'native');
        assert.equal(state().semantic_migration ?? null, null);
        fault(profile, 'verified');
        assert.equal(state().semantic_migration ?? null, null);
        fault(profile, 'check-generation', 0);
        assert.equal(state().embedding_generation, generation + (empty.length === 2 ? 1 : 0));
        assert.ok(!state().semantic_migration);
        fault(profile, empty.length === 1 ? 'verify-write-empty-' + empty[0] : 'verify-write', 0);
        fs.rmSync(profile, { recursive: true, force: true });
    });
}

for (const product of ['semantic', 'bm25', 'wasm', 'wasm-stale', 'wasm-bm25', 'wasm-model-change']) {
    test('occupied recovery keeps scanning across restart: ' + product, (t) => {
        const { profile, statePath } = nativeFixture();
        t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
        fs.unlinkSync(statePath);
        fault(profile, 'occupied-' + product, 0);
    });
}

test('state read denied before startup preserves source data and a refresh can recover', () => {
    const { profile } = nativeFixture();
    fault(profile, 'state-read', 0);
    fault(profile, 'verify-write', 0);
    fs.rmSync(profile, { recursive: true, force: true });
});

test('readonly startup with unpublished new tables reads only the base store', () => {
    const { profile, state, statePath, source } = nativeFixture();
    for (const t of targets) cleanNativeSource(path.dirname(source(t)), t);
    forgetSemanticState(profile);
    fault(profile, 'empty-final');
    fs.writeFileSync(statePath, JSON.stringify({ ...state(), vector_backend: null, chunk_backend: null }));
    const saved = fs.readFileSync(statePath);
    fault(profile, 'readonly-creating', 0);
    assert.deepEqual(fs.readFileSync(statePath), saved);
    assert.ok(state().semantic_migration.creating);
    fs.rmSync(profile, { recursive: true, force: true });
});

for (const layout of ['unknown', 'mixed', 'missing-tables', 'missing-lance', 'damaged-manifest']) {
    test('worker rebuilds ' + layout + ' sources from files', (t) => {
        const { profile, state, statePath, source } = nativeFixture();
        t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
        const old = state();
        if (layout === 'unknown') {
            delete old.vector_backend;
            delete old.chunk_backend;
            fs.writeFileSync(statePath, JSON.stringify(old));
        }
        if (layout === 'mixed') fs.writeFileSync(source('chunk').replace('.db', '.wasm.db'), '');
        if (layout === 'missing-tables')
            for (const target of targets) cleanNativeSource(path.dirname(source(target)), target);
        if (layout === 'missing-lance' || layout === 'damaged-manifest') {
            restart(profile, 'lancedb');
            const dir = lanceDirOf(source('chunk'));
            if (layout === 'missing-lance') fs.rmSync(dir, { recursive: true });
            else {
                const manifests = fs
                    .readdirSync(dir, { recursive: true, encoding: 'utf8' })
                    .filter((name) => name.endsWith('.manifest'));
                assert.ok(manifests.length);
                for (const name of manifests) fs.writeFileSync(path.join(dir, name), 'damaged fixture');
            }
        }
        assert.equal(restart(profile, 'lancedb').embeddedFiles, 2);
        assert.equal(state().last_rebuild_event.reason, 'index_recovery');
        fault(profile, 'verify-write', 0);
    });
}

test('aggregation drops in-flight keyword hits after replacement owner finishes migration', () => {
    const { profile } = nativeFixture();
    fault(profile, 'inflight-replace', 0);
    fs.rmSync(profile, { recursive: true, force: true });
});

test('failed cleanup snapshot is retried even if a different old file was busy', () => {
    const { profile } = nativeFixture();
    fault(profile, 'cleanup-snapshot', 0);
    fs.rmSync(profile, { recursive: true, force: true });
});

test('missing state rebuilds without offline sources and indexes them after remount', (t) => {
    const { profile, statePath, source } = nativeFixture();
    t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
    const root = path.join(profile, 'files');
    fs.unlinkSync(statePath);
    fs.renameSync(root, root + '.offline');
    for (let start = 0; start < 2; start++) {
        fault(profile, 'offline-root', 0);
        for (const target of targets) assert.ok(!fs.existsSync(source(target)));
    }
    fault(profile, 'remount', 0);
    fault(profile, 'verify-write', 0);
});

for (const phase of ['published-open', 'stale-button']) {
    test('recovery control uses only the current published state: ' + phase, () => {
        const { profile, statePath } = nativeFixture();
        fault(profile, phase, 0);
        fs.rmSync(profile, { recursive: true, force: true });
    });
}

for (const patch of [{ vec_dim: -1 }, { embedding_model: null }, { chunk_backend: null }]) {
    test(
        'incomplete legacy metadata rebuilds online sources alongside offline roots: ' + JSON.stringify(patch),
        (t) => {
            const { profile, state, statePath, source } = nativeFixture();
            t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
            fs.writeFileSync(statePath, JSON.stringify({ ...state(), ...patch }));
            fault(profile, 'online-with-offline', 0);
            for (const target of targets) assert.ok(!fs.existsSync(source(target)));
            assert.equal(state().vector_backend, 'lancedb');
            fault(profile, 'remove-offline', 0);
            fault(profile, 'verify-write', 0);
        }
    );
}

test('published empty stores finish the remaining base rows after one committed reconciliation batch', () => {
    const { profile, state, source } = nativeFixture();
    const generation = state().embedding_generation;
    const Database = require('better-sqlite3') as typeof DatabaseType;
    const baseFile = path.join(path.dirname(source('vector')), 'base-index.db');
    const base = new Database(baseFile);
    try {
        const original = base.prepare("SELECT * FROM base_index WHERE type = 'file' LIMIT 1").get() as Record<
            string,
            unknown
        >;
        const fields = Object.keys(original);
        const insert = base.prepare(
            'INSERT INTO base_index (' + fields.join(',') + ') VALUES (' + fields.map((f) => '@' + f).join(',') + ')'
        );
        base.transaction(() => {
            for (let i = 0; i < 501; i++) {
                const file = path.join(profile, 'unreferenced', String(i));
                insert.run({ ...original, item_id: file, path: file, root_refs: '[]', ref_count: 0 });
            }
        })();
    } finally {
        base.close();
    }
    for (const t of targets) cleanNativeSource(path.dirname(source(t)), t);
    forgetSemanticState(profile);
    fault(profile, 'empty-reconciled');
    assert.equal(state().embedding_generation, generation + 1);
    assert.ok(!state().semantic_migration);
    function counts() {
        const db = new Database(baseFile, { readonly: true });
        try {
            return db
                .prepare(
                    "SELECT embedding_generation, count(*) AS n FROM base_index WHERE type='file' GROUP BY embedding_generation ORDER BY embedding_generation"
                )
                .all();
        } finally {
            db.close();
        }
    }
    assert.deepEqual(counts(), [
        { embedding_generation: generation, n: 3 },
        { embedding_generation: generation + 1, n: 500 }
    ]);
    fault(profile, 'check-generation', 0);
    assert.equal(state().embedding_generation, generation + 1);
    assert.deepEqual(counts(), [{ embedding_generation: generation + 1, n: 503 }]);
    fault(profile, 'verify-write', 0);
    fs.rmSync(profile, { recursive: true, force: true });
});

for (const fullText of [true, false]) {
    for (const vectors of [true, false]) {
        test('missing state recovers across model-offline restarts: bm25=' + fullText + ', vectors=' + vectors, (t) => {
            const { profile, state, statePath, source } = nativeFixture();
            t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
            if (!fullText) fs.unlinkSync(source('bm25'));
            if (!vectors) for (const target of targets) cleanNativeSource(path.dirname(source(target)), target);
            fs.unlinkSync(statePath);
            for (let start = 0; start < 2; start++) {
                fault(profile, 'offline-model-search', 0);
                assert.equal(state().embedding_model, null);
                assert.equal(state().vector_backend, null);
                if (vectors) for (const target of targets) assert.equal(sourceRows(source(target), target).length, 2);
            }
            assert.equal(restart(profile, 'lancedb').embeddedFiles, 2);
            assert.equal(state().last_rebuild_event?.reason === 'index_recovery', vectors);
            fault(profile, 'verify-write', 0);
        });
    }
}

test('single-field native state migrates existing filename and content vectors while paused', (t) => {
    const { profile, statePath, state } = nativeFixture();
    t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
    const old = state();
    delete old.chunk_backend;
    old.roots[path.join(profile, 'files')].paused = true;
    fs.writeFileSync(statePath, JSON.stringify(old));
    const migrated = restart(profile, 'lancedb');
    assert.equal(migrated.embeddedFiles, 0);
    assert.equal(migrated.generation, old.embedding_generation);
    assert.ok(state().roots[path.join(profile, 'files')].paused);
    fault(profile, 'original-hits', 0);
});

test('an unreadable sidecar path leaves the native databases and generation intact', (t) => {
    const { profile, source, state } = nativeFixture();
    t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
    const before = targets.map((target) => sourceRows(source(target), target));
    const generation = state().embedding_generation;
    fault(profile, 'disk-unreadable', 0);
    assert.deepEqual(
        targets.map((target) => sourceRows(source(target), target)),
        before
    );
    assert.equal(state().embedding_generation, generation);
    assert.equal(restart(profile, 'lancedb').embeddedFiles, 0);
});

test('a worker without roots creates and reopens two published empty Lance tables', (t) => {
    const { profile, statePath, state } = nativeFixture();
    t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
    fs.rmSync(path.dirname(statePath), { recursive: true });
    fault(profile, 'empty-lance', 0);
    const generation = state().embedding_generation;
    fault(profile, 'empty-lance', 0);
    assert.equal(state().embedding_generation, generation);
    assert.ok(!state().last_rebuild_event);
});

test('automatic recovery creates no index backup for either product', (t) => {
    const { profile, statePath } = nativeFixture();
    t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
    fs.unlinkSync(statePath);
    fault(profile, 'recovery-without-copy', 0);
    fault(profile, 'verify-write', 0);
});

test('legacy recovery backups are cleaned at startup and on removal of the last source', (t) => {
    const { profile, source } = nativeFixture();
    t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
    const dir = path.dirname(source('bm25'));
    for (const name of ['retained-bm25-aBC123', 'retained-bm25-user']) fs.mkdirSync(path.join(dir, name));
    fault(profile, 'legacy-backups', 0);
});

test('a migration thread exit before cutover preserves both native stores for a real restart', (t) => {
    const { profile, source, state } = nativeFixture();
    t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
    const generation = state().embedding_generation;
    const old = targets.map((target) => sourceRows(source(target), target));
    fault(profile, 'thread-exit', 0);
    assert.equal(state().vector_backend, 'native');
    assert.equal(state().chunk_backend, 'native');
    assert.deepEqual(
        targets.map((target) => sourceRows(source(target), target)),
        old
    );
    assert.equal(restart(profile, 'lancedb').generation, generation);
});
