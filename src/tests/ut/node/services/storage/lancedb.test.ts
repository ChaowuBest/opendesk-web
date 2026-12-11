import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import type { Connection, Table } from '@opendesk-community/lancedb';
import { LLM } from '../../../../../main/aikernel/llm.js';
import { logger } from '../../../../../main/utils/logger.js';
import { Setting } from '../../../../../main/utils/setting.js';
import { FSStorage, makeSchema } from '../../../../../main/applications/filemgr/storage.js';
import { BaseStorage } from '../../../../../main/services/storage/abstract-storage.js';
import {
    ChunkIndexDBLancedb,
    verifyChunkIndexStoreLancedb
} from '../../../../../main/services/storage/chunk-index-db-lancedb.js';
import { ChunkIndexer } from '../../../../../main/services/storage/chunk-indexer.js';
import {
    VectorIndexDBLancedb,
    verifyVectorIndexStoreLancedb
} from '../../../../../main/services/storage/vector-index-db-lancedb.js';
import { VectorIndexer } from '../../../../../main/services/storage/vector-indexer.js';
import {
    getStorageInitializationFailure,
    selectStorageBackend
} from '../../../../../main/services/storage/platform.js';
import { ChunkIndexDB } from '../../../../../main/services/storage/chunk-index-db.js';
import {
    createChunkIndexDB,
    probeChunkIndexStore
} from '../../../../../main/services/storage/chunk-index-db-factory.js';
import { VectorIndexDB } from '../../../../../main/services/storage/vector-index-db.js';
import {
    getLanceSdk,
    LanceMaintenanceCore,
    lanceDiskCoordinator,
    MIN_ROWS_FOR_IVF_INDEX,
    WRITE_FLOOR_BYTES,
    lanceDirOf,
    lancedbNativeAvailable
} from '../../../../../main/services/storage/lance-maintenance-core.js';
import {
    createVectorIndexDB,
    probeVectorIndexStore
} from '../../../../../main/services/storage/vector-index-db-factory.js';

const sdkName = '@opendesk-community/lancedb';
const nativePackage = `${sdkName}-${process.platform}-${process.arch}${
    process.platform === 'win32' ? '-msvc' : process.platform === 'linux' ? '-gnu' : ''
}`;
const nativePlatform = selectStorageBackend('vector') === 'lancedb';
const nativeAvailable = nativePlatform && lancedbNativeAvailable();
const require = createRequire(import.meta.url);

function runIsolatedTest(name: string, overrides: NodeJS.ProcessEnv = {}): boolean {
    if (process.env.OPENDESK_LANCE_TEST === name) return false;
    const env: NodeJS.ProcessEnv = { ...process.env, ...overrides, OPENDESK_LANCE_TEST: name };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(
        process.execPath,
        [
            '--import',
            'tsx',
            '--import',
            './src/tests/test-env.ts',
            '--test',
            '--test-reporter=tap',
            '--test-name-pattern',
            `^${name}$`,
            fileURLToPath(import.meta.url)
        ],
        { env, encoding: 'utf8', timeout: 30_000 }
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /^# pass 1$/m);
    return true;
}

const stores = [
    {
        file: 'vector-index.db',
        table: 'vectors',
        Indexer: VectorIndexer,
        Lance: VectorIndexDBLancedb,
        verify: verifyVectorIndexStoreLancedb,
        create: createVectorIndexDB,
        probe: probeVectorIndexStore,
        Native: VectorIndexDB
    },
    {
        file: 'chunk-index.db',
        table: 'chunks',
        Indexer: ChunkIndexer,
        Lance: ChunkIndexDBLancedb,
        verify: verifyChunkIndexStoreLancedb,
        create: createChunkIndexDB,
        probe: probeChunkIndexStore,
        Native: ChunkIndexDB
    }
] as const;

function snapshot(directory: string) {
    return fs
        .readdirSync(directory, { recursive: true, withFileTypes: true })
        .map((entry) => {
            const filename = path.join(entry.parentPath, entry.name);
            return [filename, entry.isFile() ? fs.readFileSync(filename) : null] as const;
        })
        .sort(([a], [b]) => a.localeCompare(b));
}

const fixtureDirectories: string[] = [];
after(() => {
    for (const directory of fixtureDirectories) fs.rmSync(directory, { recursive: true, force: true });
});

function fixtureDirectory(): string {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lancedb-test-'));
    fixtureDirectories.push(directory);
    return directory;
}

function missingModule(name: string): Error {
    return Object.assign(new Error(`Cannot find module '${name}'`), { code: 'MODULE_NOT_FOUND' });
}

function assertLoadFailure(error: unknown, cause: unknown): boolean {
    assert.ok(error instanceof Error);
    assert.equal(error.name, 'LanceDbLoadError');
    assert.equal(error.cause, cause);
    return true;
}

for (const explicit of [false, true]) {
    const name =
        'loading a vector store delegates ' + (explicit ? 'explicit' : 'default') + ' thread counts to the SDK';
    test(name, { skip: !nativeAvailable }, async (t) => {
        const configured = explicit ? ['1', '3'] : [undefined, undefined];
        if (runIsolatedTest(name, { RAYON_NUM_THREADS: configured[0], LANCE_CPU_THREADS: configured[1] })) return;
        const threads = () => [process.env.RAYON_NUM_THREADS, process.env.LANCE_CPU_THREADS];
        const loader = Module as unknown as { _load(request: string, ...args: unknown[]): unknown };
        const load = loader._load;
        let atLoad: Array<string | undefined> | undefined;
        t.mock.method(loader, '_load', function (request, ...args) {
            if (request === sdkName) atLoad = threads();
            return load.call(this, request, ...args);
        });
        const db = await createVectorIndexDB(path.join(fixtureDirectory(), 'vectors.db'), 2);
        try {
            assert.equal(await db.getStoredDim(), null);
            assert.deepEqual(atLoad, configured);
        } finally {
            await db.close();
        }
    });
}

const loadScenarios = ['main absent', 'native absent', 'native retry', 'unconfirmed failure'] as const;
for (const scenario of loadScenarios) {
    const name = `C2 load ${scenario}`;
    test(name, { skip: !nativePlatform || (scenario !== 'main absent' && !nativeAvailable) }, async (t) => {
        if (runIsolatedTest(name)) return;

        const dbPath = path.join(fixtureDirectory(), 'vectors.db');
        const loader = Module as unknown as {
            _load: (request: string, ...args: unknown[]) => unknown;
            _resolveFilename: (request: string, ...args: unknown[]) => string;
        };
        const mainAbsent = missingModule(sdkName);
        const nativeAbsent = missingModule(nativePackage);
        const bindingFailure = new Error('isolated native library load failure');
        const ambiguous = new Error('Cannot find native binding. Isolated ambiguous failure');
        let sdkAttempts = 0;
        let bindingAttempts = 0;
        let fail = true;
        let original: unknown;
        const resolve = loader._resolveFilename;
        t.mock.method(loader, '_resolveFilename', function (request, ...args) {
            if (fail && scenario === 'main absent' && request === sdkName) throw mainAbsent;
            if (fail && scenario === 'native absent') {
                if (request === nativePackage) throw nativeAbsent;
                if (request === `${nativePackage}/package.json`) throw missingModule(request);
            }
            return resolve.call(this, request, ...args);
        });
        const load = loader._load;
        t.mock.method(loader, '_load', function (request, ...args) {
            if (request === nativePackage) bindingAttempts++;
            if (request !== sdkName) return load.call(this, request, ...args);
            sdkAttempts++;
            try {
                if (fail && scenario === 'unconfirmed failure') throw ambiguous;
                return load.call(this, request, ...args);
            } catch (error) {
                original = error;
                throw error;
            }
        });
        const dlopen = process.dlopen;
        t.mock.method(process, 'dlopen', function (module, filename, flags) {
            if (fail && scenario === 'native retry' && /lancedb.*\.node$/.test(filename)) throw bindingFailure;
            return dlopen.call(this, module, filename, flags);
        });
        const db = await createVectorIndexDB(dbPath, 2);
        try {
            assert.equal(db.backend, 'lancedb');
            assert.equal(sdkAttempts, 0, 'factory selection does not load the SDK');
            let firstFailure: unknown;
            await assert.rejects(db.getStoredDim(), (error) => {
                firstFailure = error;
                return assertLoadFailure(error, original);
            });
            assert.equal(sdkAttempts, 1);
            if (scenario === 'native retry') {
                assert.ok(bindingAttempts > 0);
                let cause = original;
                while (cause instanceof Error && cause !== bindingFailure) cause = cause.cause;
                assert.equal(cause, bindingFailure);
            }
            fail = false;
            if (scenario === 'main absent' || scenario === 'native absent') {
                await assert.rejects(db.getStoredDim(), (error) => {
                    assert.notEqual(error, firstFailure, 'initialization diagnostics belong to each attempt');
                    return assertLoadFailure(error, original);
                });
                assert.equal(sdkAttempts, 1, 'confirmed absence is remembered until restart');
            } else {
                const before = bindingAttempts;
                assert.equal(await db.getStoredDim(), null);
                assert.equal(sdkAttempts, 2);
                assert.ok(bindingAttempts > before, 'retry went through native package loading');
            }
        } finally {
            await db.close();
        }
    });
}

test('C2 table open and data read errors are not SDK load errors', { skip: !nativeAvailable }, async (t) => {
    const dbPath = path.join(fixtureDirectory(), 'vectors.db');
    const db = await createVectorIndexDB(dbPath, 2);
    await db.getStoredDim();
    await db.close();
    const candidate = await createVectorIndexDB(dbPath, 2);
    t.after(() => candidate.close());
    const { LocalConnection, LocalTable } = sdkClasses();
    const openFailure = new Error('isolated table open failure');
    const readFailure = new Error('isolated count failure');
    const open = t.mock.method(LocalConnection.prototype, 'openTable', async () => {
        throw openFailure;
    });
    await assert.rejects(candidate.getStoredDim(), (error) => error === openFailure);
    open.mock.restore();
    await candidate.getStoredDim();
    t.mock.method(LocalTable.prototype, 'countRows', async () => {
        throw readFailure;
    });
    await assert.rejects(candidate.count(), (error) => error === readFailure);
});

test('C3 probes load SDK only for an existing selected LanceDB directory', { skip: !nativePlatform }, async (t) => {
    if (runIsolatedTest(t.name)) return;
    const directory = fixtureDirectory();
    const loader = Module as unknown as { _load: (request: string, ...args: unknown[]) => unknown };
    const load = loader._load;
    let loads = 0;
    t.mock.method(loader, '_load', function (request, ...args) {
        if (request === sdkName) {
            loads++;
            throw new Error('isolated SDK load failure');
        }
        return load.call(this, request, ...args);
    });
    if (nativeAvailable) {
        assert.equal(
            require.cache[require.resolve(sdkName)],
            undefined,
            'importing the factories leaves the SDK unloaded'
        );
    }
    for (const store of stores) {
        const dbPath = path.join(directory, store.file);
        const lancePath = lanceDirOf(dbPath);
        assert.equal(await store.probe(dbPath), 'missing');
        assert.equal(fs.existsSync(lancePath), false);
    }
    assert.equal(loads, 0, 'missing directories need no SDK load');
    for (const store of stores) {
        const dbPath = path.join(directory, store.file);
        fs.mkdirSync(lanceDirOf(dbPath));
        const before = snapshot(directory);
        assert.equal(await store.probe(dbPath), 'open_failed');
        assert.deepEqual(snapshot(directory), before);
    }
    assert.equal(loads, 2, 'each existing selected directory tries loading the SDK');
});

for (const store of stores) {
    test(`C3 ${store.table} factory probes the same backend it opens`, { skip: !nativeAvailable }, async (t) => {
        const directory = fixtureDirectory();
        const dbPath = path.join(directory, store.file);
        const native = new store.Native(dbPath, 2);
        await native.close();
        assert.equal(await store.probe(dbPath), 'missing', 'SQLite cannot stand in for selected LanceDB');
        const db = await store.create(dbPath, 2);
        try {
            assert.equal(db.backend, 'lancedb');
            await db.getStoredDim();
        } finally {
            await db.close();
        }
        assert.equal(await store.probe(dbPath), 'exists');
        t.mock.property(process, 'platform', 'win32');
        t.mock.property(process, 'arch', 'arm64');
        assert.equal(await store.probe(dbPath), 'missing', 'forced WASM ignores both LanceDB and SQLite');
        const wasm = await store.create(dbPath, 2);
        try {
            assert.equal(wasm.backend, 'wasm');
            await wasm.getStoredDim();
        } finally {
            await wasm.close();
        }
        assert.equal(await store.probe(dbPath), 'exists');
    });

    test(`C3 ${store.table} probes only the named table and closes handles`, { skip: !nativeAvailable }, async (t) => {
        const directory = fixtureDirectory();
        const dbPath = path.join(directory, store.file);
        const lancePath = lanceDirOf(dbPath);
        const sdk = getLanceSdk();
        const seed = await sdk.connect(lancePath);
        (await seed.createTable('unrelated', [{ item_id: 'other' }])).close();
        seed.close();
        const { LocalConnection, LocalTable } = sdkClasses();
        const closeConnection = t.mock.method(LocalConnection.prototype, 'close');
        const closeTable = t.mock.method(LocalTable.prototype, 'close');
        const unrelatedOnly = snapshot(lancePath);
        assert.equal(await store.probe(dbPath), 'missing', 'an unrelated table does not cover the missing target');
        assert.deepEqual(snapshot(lancePath), unrelatedOnly);
        assert.equal(closeConnection.mock.callCount(), 1);
        assert.equal(closeTable.mock.callCount(), 0);

        const db = await store.create(dbPath, 2);
        try {
            assert.equal(await db.getStoredDim(), null);
        } finally {
            await db.close();
        }
        closeConnection.mock.resetCalls();
        closeTable.mock.resetCalls();
        const before = snapshot(lancePath);
        assert.equal(await store.probe(dbPath), 'exists', 'the empty target table is readable');
        assert.deepEqual(snapshot(lancePath), before);
        assert.equal(closeTable.mock.callCount(), 1);
        assert.equal(closeConnection.mock.callCount(), 1);

        const failure = new Error('isolated query failure');
        t.mock.method(LocalTable.prototype, 'query', () => {
            throw failure;
        });
        assert.equal(await store.probe(dbPath), 'open_failed');
        assert.deepEqual(snapshot(lancePath), before);
        assert.equal(closeTable.mock.callCount(), 2);
        assert.equal(closeConnection.mock.callCount(), 2);
        t.mock.restoreAll();

        const warn = t.mock.method(logger, 'warn', () => logger);
        const tableClose = LocalTable.prototype.close;
        const connectionClose = LocalConnection.prototype.close;
        t.mock.method(LocalTable.prototype, 'close', function () {
            tableClose.call(this);
            throw new Error('isolated readonly table close failure');
        });
        t.mock.method(LocalConnection.prototype, 'close', function () {
            connectionClose.call(this);
            throw new Error('isolated readonly connection close failure');
        });
        assert.equal(await store.probe(dbPath), 'exists');
        assert.equal(warn.mock.callCount(), 2, 'both close failures are logged');
        assert.deepEqual(snapshot(lancePath), before);
        t.mock.restoreAll();

        const versions = path.join(lancePath, `${store.table}.lance`, '_versions');
        fs.renameSync(versions, path.join(directory, 'versions'));
        const damaged = await sdk.connectNamespace('dir', { root: lancePath, manifestEnabled: false });
        try {
            assert.ok((await damaged.tableNames()).includes(store.table));
        } finally {
            damaged.close();
        }
        const broken = snapshot(lancePath);
        assert.equal(await store.probe(dbPath), 'open_failed', 'a listed but damaged table cannot be read');
        assert.deepEqual(snapshot(lancePath), broken);
    });

    test(`C3 ${store.table} probe does not recreate a vanished directory`, { skip: !nativeAvailable }, async (t) => {
        const directory = fixtureDirectory();
        const dbPath = path.join(directory, store.file);
        const lancePath = lanceDirOf(dbPath);
        fs.mkdirSync(lancePath);
        const sdk = getLanceSdk();
        const move = () => {
            if (fs.existsSync(lancePath)) fs.renameSync(lancePath, path.join(directory, 'moved'));
        };
        const connect = sdk.connect;
        const connectNamespace = sdk.connectNamespace;
        t.mock.method(sdk, 'connect', function (...args) {
            move();
            return Reflect.apply(connect, this, args);
        });
        t.mock.method(sdk, 'connectNamespace', function (...args) {
            move();
            return Reflect.apply(connectNamespace, this, args);
        });
        assert.equal(await store.probe(dbPath), 'missing');
        assert.equal(fs.existsSync(lancePath), false);
        assert.equal(fs.existsSync(path.join(directory, 'moved')), true, 'connect race was reached');
    });
}

for (const unavailable of [null, 'vectors', 'chunks'] as const) {
    test(`C3 filemgr readonly mode with unavailable table ${unavailable}`, { skip: !nativeAvailable }, async (t) => {
        const directory = fixtureDirectory();
        const reader = new FSStorage(directory);
        t.after(() => reader.close());
        const seed = new BaseStorage('filemgr', makeSchema(2), reader._storageDir);
        try {
            await seed.initialize();
        } finally {
            await seed.close();
        }
        Object.assign(reader.scannerState, {
            embedding_model: 'lance-fixture',
            vec_dim: 2,
            vector_backend: 'lancedb',
            chunk_backend: 'lancedb'
        });
        await reader.saveScannerState();
        if (unavailable) {
            const file = stores.find((store) => store.table === unavailable)!.file;
            const dir = lanceDirOf(path.join(reader._storageDir, file));
            if (unavailable === 'vectors') {
                const db = await getLanceSdk().connect(dir);
                try {
                    await db.dropTable(unavailable);
                } finally {
                    db.close();
                }
            } else {
                fs.renameSync(path.join(dir, 'chunks.lance', '_versions'), path.join(directory, 'versions'));
            }
        }
        await reader.initializeReadonly();
        assert.equal(reader.mode, unavailable ? 'base-only' : 'full');
        assert.ok(reader.storage);
    });
}

function sdkClasses() {
    const sdkRequire = createRequire(require.resolve(sdkName));
    const { LocalTable } = sdkRequire('./table.js') as { LocalTable: { prototype: Table } };
    const { LocalConnection } = sdkRequire('./connection.js') as { LocalConnection: { prototype: Connection } };
    return { LocalConnection, LocalTable };
}

for (const store of stores) {
    test(
        `C5 ${store.table} uses the created handle and closes table before connection on schema failure`,
        { skip: !nativeAvailable },
        async (t) => {
            const dbPath = path.join(fixtureDirectory(), store.file);
            const sdk = getLanceSdk();
            const { LocalConnection, LocalTable } = sdkClasses();
            const open = t.mock.method(LocalConnection.prototype, 'openTable');
            const closeTable = t.mock.method(LocalTable.prototype, 'close');
            const created = t.mock.method(LocalConnection.prototype, 'createTable');
            const db = await store.create(dbPath, 2);
            await db.getStoredDim();
            await db.close();
            assert.equal(created.mock.callCount(), 1);
            assert.equal(open.mock.callCount(), 0, 'initialization should use the createTable handle');
            assert.equal(closeTable.mock.calls[0].this, await created.mock.calls[0].result);
            t.mock.restoreAll();

            const failure = new Error('isolated schema failure');
            const calls: string[] = [];
            const handles = t.mock.method(sdk, 'connect');
            t.mock.method(LocalTable.prototype, 'schema', async () => {
                throw failure;
            });
            const originalTableClose = LocalTable.prototype.close;
            t.mock.method(LocalTable.prototype, 'close', function () {
                calls.push('table');
                return originalTableClose.call(this);
            });
            const originalConnectionClose = LocalConnection.prototype.close;
            t.mock.method(LocalConnection.prototype, 'close', function () {
                calls.push('connection');
                return originalConnectionClose.call(this);
            });
            const existing = await store.create(dbPath, 2);
            t.after(() => existing.close());
            await assert.rejects(existing.getStoredDim(), (error) => error === failure);
            assert.deepEqual(calls, ['table', 'connection']);
            assert.equal((await handles.mock.calls[0].result)?.isOpen(), false);
        }
    );

    for (const failingHandle of ['table', 'connection']) {
        test(
            `C5 ${store.table} retains only handles pending cleanup after ${failingHandle} close failure`,
            { skip: !nativeAvailable },
            async (t) => {
                const dbPath = path.join(fixtureDirectory(), store.file);
                const sdk = getLanceSdk();
                const { LocalConnection, LocalTable } = sdkClasses();
                const indexer = new store.Indexer(makeSchema(2), dbPath, { dim: 2 });
                t.after(() => indexer.close());
                const connects = t.mock.method(sdk, 'connect');
                const primary = new Error('isolated failure after adopting table');
                const cleanup = new Error(`isolated ${failingHandle} close failure`);
                const dim = t.mock.method(
                    store.Lance.prototype as unknown as { probeStoredDim(): Promise<number | null> },
                    'probeStoredDim',
                    async () => {
                        throw primary;
                    }
                );
                const calls: string[] = [];
                let fail = true;
                const tableClose = LocalTable.prototype.close;
                const connectionClose = LocalConnection.prototype.close;
                const table = t.mock.method(LocalTable.prototype, 'close', function () {
                    calls.push('table');
                    if (fail && failingHandle === 'table') throw cleanup;
                    return tableClose.call(this);
                });
                const connection = t.mock.method(LocalConnection.prototype, 'close', function () {
                    calls.push('connection');
                    if (fail && failingHandle === 'connection') throw cleanup;
                    return connectionClose.call(this);
                });
                try {
                    await assert.rejects(indexer.initialize(), (error) => error === primary);
                    assert.equal(dim.mock.callCount(), 1);
                    assert.deepEqual(calls, failingHandle === 'table' ? ['table'] : ['table', 'connection']);
                    assert.equal(getStorageInitializationFailure(primary)?.cleanupFailures[0]?.error, cleanup);
                    const firstTable = table.mock.calls[0].this;
                    const firstConnection = await connects.mock.calls[0].result;
                    assert.equal(firstTable?.isOpen(), failingHandle === 'table');
                    assert.equal(firstConnection?.isOpen(), true);

                    const before = [...calls];
                    await assert.rejects(indexer.initialize(), /pending.*cleanup/i);
                    assert.equal(connects.mock.callCount(), 1);
                    assert.deepEqual(calls, before, 'only close retries cleanup');
                    await assert.rejects(indexer.close(), (error) => error === cleanup);
                    fail = false;
                    await indexer.close();
                    assert.equal(firstTable?.isOpen(), false);
                    assert.equal(firstConnection?.isOpen(), false);
                    assert.equal(table.mock.callCount(), failingHandle === 'table' ? 3 : 1);
                    assert.equal(connection.mock.callCount(), failingHandle === 'table' ? 1 : 3);

                    dim.mock.restore();
                    await indexer.initialize();
                    assert.equal(indexer.getBackend(), 'lancedb');
                    assert.equal(connects.mock.callCount(), 2);
                } finally {
                    fail = false;
                }
            }
        );
    }
}

function lanceRow(table: string, index: number, repr: number[] | null = [1, 0]) {
    const id = String(index);
    return table === 'vectors'
        ? { vector_id: id, item_id: id, item_type: 'file', repr }
        : { chunk_pk: id, item_id: id, chunk_id: id, chunk_text: 'retained', repr };
}

function mockTableReads(
    t: TestContext,
    tableName: string,
    read: (original: () => Promise<unknown[]>) => Promise<unknown[]>
) {
    const { LocalTable } = sdkClasses();
    const original = LocalTable.prototype.query;
    return t.mock.method(LocalTable.prototype, 'query', function () {
        const query = original.call(this);
        if (this.name === tableName) {
            const toArray = query.toArray.bind(query);
            const limit = t.mock.method(query, 'limit');
            t.mock.method(query, 'toArray', () => {
                assert.equal(limit.mock.calls[0]?.arguments[0], 1);
                return read(toArray);
            });
        }
        return query;
    });
}

for (const store of stores) {
    test(
        `C6 ${store.table} stored dimension reads one row and handles unusable lengths`,
        { skip: !nativeAvailable },
        async (t) => {
            const dbPath = path.join(fixtureDirectory(), store.file);
            const db = await store.create(dbPath, 2);
            t.after(() => db.close());
            assert.equal(await db.getStoredDim(), null);
            const connection = await getLanceSdk().connect(lanceDirOf(dbPath));
            try {
                const table = await connection.openTable(store.table);
                try {
                    await table.add([lanceRow(store.table, 0)]);
                } finally {
                    table.close();
                }
            } finally {
                connection.close();
            }
            assert.equal(await db.getStoredDim(), 2);

            for (const repr of [null, undefined, [], {}, { length: Infinity }]) {
                let read = false;
                const mock = mockTableReads(t, store.table, async () => {
                    read = true;
                    return [{ repr }];
                });
                assert.equal(await db.getStoredDim(), null);
                assert.ok(read);
                mock.mock.restore();
            }
        }
    );

    for (const queryNumber of [1, 2]) {
        test(
            `C6 filemgr keeps original base when ${store.table} dimension query ${queryNumber} fails`,
            { skip: !nativeAvailable },
            async (t) => {
                const directory = fixtureDirectory();
                const fss = new FSStorage(directory);
                t.after(() => fss.close());
                t.mock.method(Setting, 'getInstance', () => ({
                    getData: () => ({}),
                    getDefaultEmbeddingModelInstance: () => ({ model_name: 'lance-fixture', getTimeoutMs: () => 1000 })
                }));
                t.mock.method(LLM, 'embed', async () => [1, 0]);
                await fss.initialize({ syncEmbedding: false });
                const previous = fss.storage;
                Object.assign(fss.scannerState, {
                    embedding_model: 'lance-fixture',
                    vec_dim: 2,
                    chunk_level: 'structured',
                    vector_backend: 'lancedb',
                    chunk_backend: 'lancedb'
                });
                const file = path.join(directory, 'retained.md');
                await fss.saveFiles([{ path: file, filename: 'retained.md', type: 'file' }], directory);

                const { LocalTable, LocalConnection } = sdkClasses();
                const connections = t.mock.method(getLanceSdk(), 'connect');
                const tables = t.mock.method(LocalConnection.prototype, 'createTable');
                const closeTable = t.mock.method(LocalTable.prototype, 'close');
                const failure = new Error('isolated dimension read failure');
                let queries = 0;
                mockTableReads(t, store.table, async (original) => {
                    if (++queries === queryNumber) throw failure;
                    return original();
                });
                await assert.rejects(
                    fss.retrieval.prepare({ context: {}, reason: 'dimension read regression', role: 'write' }),
                    (error: unknown) => error === failure
                );
                assert.equal(queries, queryNumber);
                assert.equal(fss.storage, previous);
                assert.equal(fss.mode, 'base-only');
                assert.deepEqual(
                    (await fss.searchFilesByKeyword('retained')).map((row) => row.path),
                    [file]
                );
                assert.equal(fss._pendingStorageClosures.size, 0);
                const opened = store.table === 'vectors' ? 1 : 2;
                assert.equal(connections.mock.callCount(), opened);
                assert.equal(tables.mock.callCount(), opened);
                assert.equal(closeTable.mock.callCount(), opened);
                for (const call of connections.mock.calls) assert.equal((await call.result)?.isOpen(), false);
                for (const call of tables.mock.calls) assert.equal((await call.result)?.isOpen(), false);
            }
        );
    }
}

for (const store of stores) {
    test(
        `C9 ${store.table} detects an existing physical vector index after opening the database`,
        { skip: !nativeAvailable },
        async (t) => {
            const dbPath = path.join(fixtureDirectory(), store.file);
            const first = new store.Indexer(makeSchema(2), dbPath, { dim: 2 });
            await first.initialize();
            await first.close();
            const connection = await getLanceSdk().connect(lanceDirOf(dbPath));
            const table = await connection.openTable(store.table);
            try {
                await table.add(Array.from({ length: 100 }, (_, i) => lanceRow(store.table, i, [i + 1, 1])));
                await table.createIndex('repr', { config: getLanceSdk().Index.ivfFlat({ numPartitions: 1 }) });
                await table.add([lanceRow(store.table, 100)]);
            } finally {
                table.close();
                connection.close();
            }
            const reopened = new store.Indexer(makeSchema(2), dbPath, { dim: 2 });
            t.after(() => reopened.close());
            await reopened.initialize();
            assert.deepEqual(await reopened.getMaintenanceStatus({ only: 'unindexed' }), {
                hasVectorIndex: true,
                totalRows: 101,
                unindexedRows: 1
            });
        }
    );

    test(
        `C9 ${store.table} indexer performs only the requested maintenance queries`,
        { skip: !nativeAvailable },
        async (t) => {
            const dbPath = path.join(fixtureDirectory(), store.file);
            const indexer = new store.Indexer(makeSchema(2), dbPath, { dim: 2 });
            t.after(() => indexer.close());
            await indexer.initialize();
            const connection = await getLanceSdk().connect(lanceDirOf(dbPath));
            t.after(() => connection.close());
            const table = await connection.openTable(store.table);
            try {
                const { LocalTable } = sdkClasses();
                const count = t.mock.method(LocalTable.prototype, 'countRows');
                const plan = t.mock.method(LocalTable.prototype, 'planCompaction');
                const statfs = t.mock.method(fs.promises, 'statfs');
                assert.deepEqual(await indexer.getMaintenanceStatus({ only: 'unindexed' }), {
                    totalRows: 0,
                    unindexedRows: 0,
                    hasVectorIndex: false
                });
                await table.add(Array.from({ length: 100 }, (_, index) => lanceRow(store.table, index)));
                assert.deepEqual(await indexer.getMaintenanceStatus({ only: 'unindexed' }), {
                    totalRows: 100,
                    unindexedRows: 100,
                    hasVectorIndex: false
                });
                assert.equal(count.mock.callCount(), 2);
                assert.equal(plan.mock.callCount(), 0);
                assert.equal(statfs.mock.callCount(), 0);

                for (const removed of [9, 10, 11]) {
                    const ids = Array.from({ length: removed }, (_, index) => `'${index}'`).join(', ');
                    await table.delete(`item_id IN (${ids})`);
                    const before = snapshot(lanceDirOf(dbPath));
                    assert.deepEqual(await indexer.getMaintenanceStatus({ only: 'reclaim' }), {
                        reclaimable: removed > 10
                    });
                    assert.equal(plan.mock.callCount(), removed - 8);
                    assert.equal(count.mock.callCount(), 2);
                    assert.equal(statfs.mock.callCount(), 0);
                    assert.deepEqual(snapshot(lanceDirOf(dbPath)), before, 'the reclaim preview makes no changes');
                }

                const full = await indexer.getMaintenanceStatus();
                assert.deepEqual(
                    Object.keys(full).sort(),
                    [
                        'availBytes',
                        'estTotalWriteBytes',
                        'fragMaxRows',
                        'last',
                        'neededBytes',
                        'neededBytesBreakdown',
                        'numFragments',
                        'tierIfTriggeredNow',
                        'totalRows',
                        'unindexedRows',
                        'warnings'
                    ].sort()
                );
                assert.equal(full.totalRows, 89);
                assert.equal(full.unindexedRows, 89);
                assert.equal(plan.mock.callCount(), 5, 'full status still runs both compaction previews');
                assert.equal(statfs.mock.callCount(), 1);

                const failure = new Error('isolated maintenance read failure');
                count.mock.restore();
                t.mock.method(LocalTable.prototype, 'countRows', async () => {
                    throw failure;
                });
                await assert.rejects(indexer.getMaintenanceStatus({ only: 'unindexed' }), (error) => error === failure);
                assert.equal(plan.mock.callCount(), 5);
                plan.mock.restore();
                t.mock.method(LocalTable.prototype, 'planCompaction', async () => {
                    throw failure;
                });
                await assert.rejects(indexer.getMaintenanceStatus({ only: 'reclaim' }), (error) => error === failure);
                assert.equal(statfs.mock.callCount(), 1);
                assert.equal((await indexer.getMaintenanceStatus()).unindexedRows, -1);
            } finally {
                table.close();
            }
        }
    );
}

test(
    'C9 reclaim preview ignores a fragment rewritten by ordinary maintenance for overlays',
    { skip: !nativeAvailable },
    async (t) => {
        if (runIsolatedTest(t.name, { LANCE_ENABLE_UNSTABLE_DATA_OVERLAY_FILES: '1' })) return;
        const dbPath = path.join(fixtureDirectory(), 'vector-index.db');
        const dir = path.join(lanceDirOf(dbPath), 'vectors.lance');
        // Lance 14.0.2 fixture created using LanceOperation.DataOverlay. One live row
        // has eleven overlays, each covering row 0 with the same post-image.
        const encoded = [
            'H4sIAAAAAAAC/+1WTXOjOBD9L7nO1gZjMxMf5tASMpGxIALbGLb2YHAiPi1POTbYv36FEzupqdRsbcJctqIqoUaIx3vdLTV/',
            'XWlaT1O9dxpON73TTc94+Dq4GeiGsVzGy1i7/5b0bx5uBsbNn+Vyndxf/XFFAVGfpN12ADDB/HK9//YFQ9uK9lK3z9q56+I9',
            'uEJA1zxVV7wY3ClO+0FrA+Yt+dYn+Yn/u3CV6M59SkTrQjj5T7S24q1aVJXb6KHlb7wLl/ym+OPn+LfWXd0y/eh3hC2B2DSl',
            '41U1z1fW8LDQy4LeXb+0mvxAa0dLqnIXHQG5QNv1t8uFV8bz4SZCAv3b+jGi4+f12v0ClRZQ8eqNa/CllfS9wzIw1gzIAISs',
            'ifAO0QIdLGA/r12o+AyiwHtI9PJrNB9ulwtHc6toG+sjzc1pDVOBiNJle3SNs5l9exhuw8DII98o48rZR5bi1mc7rg+3q6C3',
            '89SzWPc2cZX46ttACm6DQEAExVarLxe+I6SGU20fW6NdqM920eWd1ZHlZDezRuto1qT3wbC3QnSKU7LEiFpYtFhCMEGUL0YU',
            'uNyQLLHHXD5M9CZVfMpJNVeYw6LVnxwMM9abXhwYowvXhmIswPeEVBl7C+BRDKkIwacDkoe2A3L1JtaRNpMSpZE+Z+Gi3K8W',
            '3Ce19CwhfKSwsKCUmhS1/vI/5K/QRhRwDSpNBQ0tIJmLqI5zbt/6b2IdmG/wMFiVU2tkxP25RlJmE09SIhQWSIwxHICrXJgJ',
            'hLPCH9eyxOnNm/6fFM4+vp0/xsWLdhU7G9CYYqF2zg2YbSzJKZbSd0Hq/yGWc5yyJS6lcjr1f+a24acjrt2LDZwbCs2zmdRn',
            'C4/hbN+yy9JrONuoBy8Nn40Nv0yVIM7vE3Ke3fLLAnS5gOLEEeMzw/wsR5/l6LeXo6cmzOFnOfosR5/l6LMc/aocybqlqLZE',
            '5lXMGuWsGlUR7lUsmFeTKdeinD+G+ThnvjZwzVHh6OOM6VyPzOUSXScE7zkheWJTLu/iflQmlXKNr9WT6inliFAUODWt55EC',
            'lSpFfTdvqVyYXqw3sJoOsQ4dYh07xNI6xOp1iKV3iNXvEGvQIZbxfixhUyH561xl2Hg60jxV6YFgaOTTeABsA1F/ObK+7ER4',
            'Zbm0PRb+n+X2cTsihWa7JtRsqrpJGtXVeLKf7qfQzvWiPNRckx+c6TwNg3Ea5qh0dHZ0rXDgmLNfx31qbrAPKMiLzs4jC8ZL',
            'l8sUi+FexeWgyoIxmZLdc3lQR76KoGDL51FApvSm9Ovp4L6cvhcrhFIaOCO2qQ/1aDHehovikWXvzBkk8Btaj91q5Z1qdfxO',
            'terdak061eriTrUaH9IqZIZT9DqHP7AnaAi5ZPhuv14/Cou42ar+kWCfIM5HAsJMNpMgrMOAHcIgKpTdREH46Jhe5eBexirW',
            'TKZiwALeDyt6jMyocDJDu7eMH2YtR5cY5ESb5LBja/UtMT/70mTZoNkpNpuavvorojAlI5fX379f/f0PMLNDfDEWAAA='
        ].join('');
        const [baseName, baseData, overlayData, manifest] = JSON.parse(
            gunzipSync(Buffer.from(encoded, 'base64')).toString('utf8')
        ) as [string, string, string, string];
        fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
        fs.mkdirSync(path.join(dir, '_versions'));
        fs.writeFileSync(path.join(dir, 'data', baseName), Buffer.from(baseData, 'base64'));
        for (let i = 0; i < 11; i++) {
            fs.writeFileSync(path.join(dir, 'data', `overlay-${i}.lance`), Buffer.from(overlayData, 'base64'));
        }
        fs.writeFileSync(path.join(dir, '_versions', '2.manifest'), Buffer.from(manifest, 'base64'));

        const connection = await getLanceSdk().connect(lanceDirOf(dbPath));
        t.after(() => connection.close());
        const table = await connection.openTable('vectors');
        try {
            const stats = await table.stats();
            assert.equal(stats.numDeletedRows, 0);
            assert.equal(stats.fragmentStats.numFragments, 1);
            const ordinary = await table.planCompaction({
                targetRowsPerFragment: 0,
                materializeDeletions: true,
                materializeDeletionsThreshold: 0.1
            });
            assert.equal(ordinary.numTasks, 1, 'ordinary preflight selects the fragment with eleven overlays');
            const indexer = new VectorIndexer(makeSchema(2), dbPath, { dim: 2 });
            try {
                await indexer.initialize();
                const before = snapshot(lanceDirOf(dbPath));
                assert.deepEqual(await indexer.getMaintenanceStatus({ only: 'reclaim' }), { reclaimable: false });
                assert.deepEqual(snapshot(lanceDirOf(dbPath)), before);
            } finally {
                await indexer.close();
            }
        } finally {
            table.close();
        }
    }
);

for (const store of stores) {
    test(
        `C10 ${store.table} readonly verification distinguishes missing, empty and nonempty`,
        { skip: !nativeAvailable },
        async (t) => {
            const directory = fixtureDirectory();
            const dbPath = path.join(directory, store.file);
            const lancePath = lanceDirOf(dbPath);
            const { verify } = store;
            assert.equal(await verify(dbPath), null);
            assert.equal(fs.existsSync(lancePath), false);

            const sdk = getLanceSdk();
            const connection = await sdk.connect(lancePath);
            try {
                (await connection.createTable('unrelated', [{ id: 1 }])).close();
                const before = snapshot(lancePath);
                assert.equal(await verify(dbPath), null);
                assert.deepEqual(snapshot(lancePath), before);
            } finally {
                connection.close();
            }

            const db = await store.create(dbPath, 2);
            try {
                assert.equal(await db.getStoredDim(), null);
            } finally {
                await db.close();
            }
            const beforeEmpty = snapshot(lancePath);
            assert.deepEqual(await verify(dbPath), { rows: 0, dim: null });
            assert.deepEqual(snapshot(lancePath), beforeEmpty);

            const reader = await sdk.connectNamespace('dir', { root: lancePath, manifestEnabled: false });
            try {
                const table = await reader.openTable(store.table);
                try {
                    const schema = await table.schema();
                    const arrow = require('apache-arrow') as typeof import('apache-arrow');
                    const columns =
                        store.table === 'vectors'
                            ? ['vector_id', 'item_id', 'item_type']
                            : ['chunk_pk', 'item_id', 'chunk_id', 'chunk_text'];
                    assert.deepEqual(
                        schema.fields.map((field) => field.name),
                        [...columns, 'repr']
                    );
                    for (const field of schema.fields.slice(0, -1)) assert.ok(field.type instanceof arrow.Utf8);
                    const repr = schema.fields.at(-1)?.type;
                    assert.ok(repr instanceof arrow.FixedSizeList);
                    assert.equal(repr.listSize, 2);
                    assert.ok(arrow.DataType.isFloat(repr.valueType));
                    assert.equal(repr.valueType.precision, arrow.Precision.SINGLE);
                } finally {
                    table.close();
                }
            } finally {
                reader.close();
            }

            const writer = await sdk.connect(lancePath);
            try {
                const table = await writer.openTable(store.table);
                try {
                    await table.add([lanceRow(store.table, 0), lanceRow(store.table, 1)]);
                } finally {
                    table.close();
                }
            } finally {
                writer.close();
            }
            const beforeRows = snapshot(lancePath);
            assert.deepEqual(await verify(dbPath), { rows: 2, dim: 2 });
            assert.deepEqual(snapshot(lancePath), beforeRows);

            const failure = new Error('isolated verification query failure');
            const { LocalTable, LocalConnection } = sdkClasses();
            const open = t.mock.method(LocalConnection.prototype, 'openTable');
            const connect = t.mock.method(sdk, 'connectNamespace');
            const count = t.mock.method(LocalTable.prototype, 'countRows');
            const read = mockTableReads(t, store.table, async () => {
                throw failure;
            });
            await assert.rejects(verify(dbPath), (error) => error === failure);
            assert.equal(count.mock.callCount(), 1, 'count succeeds before the dimension read failure');
            assert.equal((await open.mock.calls[0].result)?.isOpen(), false);
            assert.equal((await connect.mock.calls[0].result)?.isOpen(), false);
            read.mock.restore();
            const unusable = mockTableReads(t, store.table, async () => [{ repr: null }]);
            await assert.rejects(verify(dbPath), /dimension/i, 'nonempty tables must have a comparable dimension');
            assert.deepEqual(snapshot(lancePath), beforeRows);
            unusable.mock.restore();

            fs.renameSync(path.join(lancePath, `${store.table}.lance`, '_versions'), path.join(directory, 'versions'));
            const damaged = snapshot(lancePath);
            let verificationError: unknown;
            await assert.rejects(verify(dbPath), (error) => {
                verificationError = error;
                return error instanceof Error;
            });
            const lastOpen = open.mock.calls.at(-1)?.result;
            assert.ok(lastOpen, 'SDK must attempt to open the listed table');
            await assert.rejects(lastOpen, (sdkError) => sdkError === verificationError);
            assert.deepEqual(snapshot(lancePath), damaged);

            connect.mock.restore();
            const connectNamespace = sdk.connectNamespace;
            const moved = path.join(directory, 'moved');
            t.mock.method(sdk, 'connectNamespace', function (...args) {
                fs.renameSync(lancePath, moved);
                return Reflect.apply(connectNamespace, this, args);
            });
            assert.equal(await verify(dbPath), null);
            assert.equal(fs.existsSync(lancePath), false);
            assert.ok(fs.existsSync(moved));
        }
    );
}

test(
    'write refusal at the floor includes this slice and other admitted writes',
    { skip: !nativeAvailable },
    async (t) => {
        const directory = fixtureDirectory();
        const db = new VectorIndexDBLancedb(path.join(directory, 'vectors.db'), 2);
        t.after(() => db.close());
        await db.count();
        const dev = fs.statSync(directory).dev;
        const granted = 321;
        lanceDiskCoordinator.addPendingWrite(dev, granted);
        t.after(() => lanceDiskCoordinator.removePendingWrite(dev, granted));
        const now = Date.now();
        let measured = false;
        t.mock.method(Date, 'now', () => now + (measured ? 60000 : 0));
        t.mock.method(fs.promises, 'statfs', async () => {
            measured = true;
            return { bavail: WRITE_FLOOR_BYTES, bsize: 1 };
        });
        await assert.rejects(
            db.upsertMany([
                { vector_id: 'pending', item_id: 'pending', item_type: 'filename', repr: new Float32Array([1, 0]) }
            ]),
            (error) => {
                assert.equal(error.name, 'DiskFullError');
                assert.equal(error.shortfallBytes, granted + 64 + 2 * 4);
                return true;
            }
        );
        assert.equal(await db.count(), 0);
    }
);

test(
    'maintenance reclaims deleted chunks and skips IVF when the table shrinks during compaction',
    {
        skip: !nativeAvailable
    },
    async (t) => {
        const dbPath = path.join(fixtureDirectory(), 'chunk-index.db');
        const db = new ChunkIndexDBLancedb(dbPath, 8);
        t.after(() => db.close());
        await db.count();
        const connection = await getLanceSdk().connect(lanceDirOf(dbPath), { readConsistencyInterval: 0 });
        t.after(() => connection.close());
        const table = await connection.openTable('chunks');
        t.after(() => table.close());
        await table.add(
            Array.from({ length: 65_536 }, (_, i) => ({
                ...lanceRow(
                    'chunks',
                    i,
                    Array.from({ length: 8 }, (_, axis) => Math.sin((i + 1) * (axis + 1)))
                ),
                item_id: String(i % 64)
            }))
        );
        assert.equal(await db.count(), 65_536);
        const reprIndices = async () => (await table.listIndices()).filter((index) => index.columns.includes('repr'));
        assert.deepEqual(await reprIndices(), []);

        // Let the scanner's deletion reach the same database after preflight and before the first compaction plan.
        const { LocalTable } = sdkClasses();
        const plan = LocalTable.prototype.planCompaction;
        let removed: number | undefined;
        t.mock.method(LocalTable.prototype, 'planCompaction', async function (opts) {
            if (opts?.maxBytesPerFile && opts.materializeDeletions && removed === undefined) {
                removed = await db.deleteManyByItemId(Array.from({ length: 60 }, (_, i) => String(i)));
            }
            return plan.call(this, opts);
        });
        const result = await db.triggerMaintenance();
        assert.equal(result.error, null);
        assert.equal(result.ran, 'full');
        assert.equal(removed, 61_440);
        assert.equal(await db.count(), 4_096);
        assert.equal(result.stages.triggered, true);
        assert.ok(result.cleanedBytes > 0);
        assert.deepEqual(await reprIndices(), []);
        assert.equal(result.stages.rebuild, false);
    }
);

for (const store of stores) {
    test(`maintenance on ${store.table} builds IVF starting at 65,536 rows`, { skip: !nativeAvailable }, async (t) => {
        const db = new store.Lance(path.join(fixtureDirectory(), store.file), 2);
        t.after(() => db.close());
        await db.count();
        const { LocalTable } = sdkClasses();
        let rows = 65_535;
        t.mock.method(LocalTable.prototype, 'countRows', async () => rows);
        const build = t.mock.method(LocalTable.prototype, 'createIndex', async () => {});
        const below = await db.triggerMaintenance();
        assert.equal(below.error, null);
        assert.equal(below.stages.rebuild, false);
        assert.equal(build.mock.callCount(), 0);
        rows = 65_536;
        const cleanup = t.mock.method(LocalTable.prototype, 'cleanupOldVersions');
        const plan = t.mock.method(LocalTable.prototype, 'planCompaction');
        const reclaim = await db.triggerMaintenance('reclaim');
        assert.equal(reclaim.error, null);
        assert.equal(reclaim.stages.rebuild, false);
        assert.equal(build.mock.callCount(), 0);
        assert.ok(cleanup.mock.callCount() > 0);
        assert.ok(plan.mock.callCount() > 0);
        for (const call of plan.mock.calls) {
            assert.equal(call.arguments[0]?.targetRowsPerFragment, 0);
            assert.equal(call.arguments[0]?.maxOverlaysPerFragment, 0xffff_ffff);
        }
        const [anotherReclaim, at, otherFull] = await Promise.all([
            db.triggerMaintenance('reclaim'),
            db.triggerMaintenance(),
            db.triggerMaintenance()
        ]);
        assert.equal(anotherReclaim.stages.rebuild, false);
        assert.deepEqual(otherFull, at);
        assert.equal(at.error, null);
        assert.equal(at.stages.rebuild, true);
        assert.equal(build.mock.callCount(), 1);
        assert.equal(build.mock.calls[0].arguments[0], 'repr');
    });
}

for (const scenario of [
    'preflight',
    'compaction',
    'later stage error',
    'cleanup error',
    'zero progress',
    'ordinary error',
    'rebuild'
]) {
    test('maintenance reports measured disk shortage: ' + scenario, { skip: !nativeAvailable }, async (t) => {
        const db = new VectorIndexDBLancedb(path.join(fixtureDirectory(), 'vectors.db'), 2);
        t.after(() => db.close());
        await db.count();
        const { LocalTable } = sdkClasses();
        const candidate = { numTasks: 1, tasks: [{ fragmentIds: [1], physicalRows: 10 }] };
        const empty = { numTasks: 0, tasks: [] };
        t.mock.method(LocalTable.prototype, 'planCompaction', async (opts) => {
            if (opts.maxBytesPerFile && !opts.materializeDeletions && scenario === 'later stage error')
                throw new Error('later plan failed');
            if (scenario === 'ordinary error') throw new Error('plan failed');
            return opts.materializeDeletions && scenario !== 'rebuild' ? candidate : empty;
        });
        if (scenario === 'cleanup error')
            t.mock.method(LocalTable.prototype, 'cleanupOldVersions', async () => {
                throw new Error('cleanup failed');
            });
        if (scenario === 'rebuild')
            t.mock.method(LocalTable.prototype, 'countRows', async () => MIN_ROWS_FOR_IVF_INDEX);
        let probes = 0;
        t.mock.method(fs.promises, 'statfs', async () => {
            probes++;
            const avail =
                scenario === 'preflight'
                    ? WRITE_FLOOR_BYTES - probes * 50
                    : scenario === 'zero progress' || probes === 1
                      ? 3 * WRITE_FLOOR_BYTES
                      : WRITE_FLOOR_BYTES - 100;
            return { bavail: avail, bsize: 1 };
        });
        const need = scenario === 'rebuild' ? (await db.getMaintenanceStatus()).neededBytes : 0;
        probes = 0;
        const result = await db.triggerMaintenance();
        if (scenario === 'zero progress' || scenario === 'ordinary error') {
            assert.equal(result.shortfallBytes, undefined);
            if (scenario === 'zero progress') {
                assert.equal(result.ran, 'partial');
                assert.equal(result.error, null);
            } else assert.match(result.error ?? '', /plan failed/);
        } else {
            if (scenario === 'preflight') assert.equal(result.code, 'INSUFFICIENT_DISK');
            if (scenario === 'later stage error' || scenario === 'cleanup error')
                assert.match(result.error ?? '', /failed/);
            assert.equal(
                result.shortfallBytes,
                scenario === 'rebuild' ? need - WRITE_FLOOR_BYTES + 100 : 10 * (64 + 2 * 4) + 100
            );
        }
    });
}

test('version scan checks same-disk rewrites before and after asynchronous I/O', async () => {
    const dir = fixtureDirectory();
    const versions = path.join(dir, 'vectors.lance', '_versions');
    fs.mkdirSync(versions, { recursive: true });
    const core = new LanceMaintenanceCore({ dir, tableName: 'vectors', dimension: 2, rowBytes: 72 });
    const dev = fs.statSync(dir).dev;
    const inFlight = core.canDeleteUnverified();
    lanceDiskCoordinator.engineWriteEnter(dev);
    try {
        assert.equal(await inFlight, false);
        assert.equal(await core.canDeleteUnverified(), false);
    } finally {
        lanceDiskCoordinator.engineWriteExit(dev);
    }
    assert.equal(await core.canDeleteUnverified(), true);
    fs.writeFileSync(path.join(versions, '1.manifest'), '');
    assert.equal(await core.canDeleteUnverified(), false);
    core.noteOwnCommit();
    assert.equal(await core.canDeleteUnverified(), true);
});

test('index size awaits nested files and tolerates missing entries', async (t) => {
    const dir = fixtureDirectory();
    const indices = path.join(dir, 'vectors.lance', '_indices');
    const core = new LanceMaintenanceCore({ dir, tableName: 'vectors', dimension: 2, rowBytes: 72 });
    const size = () => core['indexBytesOnDisk']();
    assert.equal(await size(), 0);
    fs.mkdirSync(path.join(indices, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(indices, 'one'), 'abc');
    fs.writeFileSync(path.join(indices, 'nested', 'two'), '12345');
    const vanished = path.join(indices, 'gone');
    fs.writeFileSync(vanished, 'x');
    const stat = fs.promises.stat.bind(fs.promises);
    t.mock.method(fs.promises, 'stat', async (file, ...args) => {
        if (file === vanished) fs.unlinkSync(vanished);
        return stat(file, ...args);
    });
    assert.equal(await size(), 8);
});
