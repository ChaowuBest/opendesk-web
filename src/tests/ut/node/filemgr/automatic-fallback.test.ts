import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { FSStorage } from '../../../../main/applications/filemgr/storage.js';
import FileManagerWorker from '../../../../main/applications/filemgr/worker.js';
import { Setting } from '../../../../main/utils/setting.js';
import { LLM } from '../../../../main/aikernel/llm.js';
import {
    getLanceSdk,
    lanceDirOf,
    lancedbNativeAvailable
} from '../../../../main/services/storage/lance-maintenance-core.js';
import { selectStorageBackend } from '../../../../main/services/storage/platform.js';

const stage = process.env.FILEMGR_NO_FALLBACK_CASE;
const packageName = '@opendesk-community/lancedb';
const targets = ['vector', 'chunk'] as const;
const profile = process.env.OPENDESK_CONFIG_DIRECTORY!;
const app = () => path.join(profile, 'filemgr');
const root = () => path.join(profile, 'files');
const file = () => path.join(root(), 'retained.md').replace(/\\/g, '/');
const dbFile = (target: string) => path.join(app(), 'storage', target + '-index.db');
const vector = { vector_id: 'original-filename', item_type: 'filename', repr: [1, 0] };
const chunk = { chunk_pk: 'original-body', chunk_id: 'body-1', chunk_text: 'uniqueplanetarium', repr: [1, 0] };

function mockModel() {
    const settings = {
        default_embedding_model: 'fixture',
        providers: [{ name: 'test', base_url: 'http://127.0.0.1:1', api_key: 'synthetic' }],
        models: [{ alias: 'fixture', provider_name: 'test', model_name: 'model-a', model_type: 'embedding' }]
    };
    fs.writeFileSync(path.join(profile, 'setting.json'), JSON.stringify(settings));
    Setting.updateInstanceData(settings);
    LLM.embed = async () => [1, 0];
    LLM.batchEmbed = async (texts) => texts.map(() => [1, 0]);
    LLM.rerank = async (_query, rows) => rows;
}

async function seed(legacy: boolean) {
    fs.mkdirSync(root());
    fs.writeFileSync(file(), chunk.chunk_text);
    const storage = new FSStorage(app());
    try {
        await storage.initialize({ syncEmbedding: false });
        Object.assign(storage.scannerState, {
            embedding_model: 'model-a',
            vec_dim: 2,
            chunk_level: 'structured',
            vector_backend: legacy ? 'native' : null,
            chunk_backend: legacy ? 'native' : null,
            embedded_migrated: true,
            _migratedRefCount: true
        });
        const stat = fs.statSync(file());
        const modified = Math.floor(stat.mtimeMs);
        await storage.saveFiles(
            [{ path: file(), filename: 'retained.md', type: 'file', size: stat.size, modified }],
            root()
        );
        await storage.storage.upsert(
            [
                {
                    item_id: file(),
                    item_type: 'file',
                    embedded: 1,
                    embedding_generation: 0,
                    bm25: 1,
                    bm25_generation: storage.scannerState.bm25_generation,
                    bm25_modified: modified,
                    indexer_columns: { BM25Indexer: [{ column: 'full_text', content: chunk.chunk_text }] }
                }
            ],
            { indexers: ['BaseIndexer', 'BM25Indexer'] }
        );
        await storage.saveScannerState();
        const name = { ...vector, item_id: file() };
        const body = { ...chunk, item_id: file() };
        if (legacy) {
            const { VectorIndexDB } = await import('../../../../main/services/storage/vector-index-db.js');
            const { ChunkIndexDB } = await import('../../../../main/services/storage/chunk-index-db.js');
            const legacyNames = new VectorIndexDB(dbFile('vector'), 2);
            const legacyBody = new ChunkIndexDB(dbFile('chunk'), 2);
            try {
                await legacyNames.upsertMany([name]);
                await legacyBody.insertMany([body]);
            } finally {
                await legacyNames.close();
                await legacyBody.close();
            }
        } else {
            // Build a valid target using the normal first-configuration path.
            storage.scannerState.embedding_model = null;
            storage.scannerState.vec_dim = null;
            storage.scannerState.chunk_level = null;
            await storage.retrieval._syncMode('seed fixture');
            await storage.storage.upsert(
                [
                    {
                        item_id: file(),
                        item_type: 'file',
                        embedded: 1,
                        embedding_generation: storage.scannerState.embedding_generation
                    }
                ],
                { indexers: ['BaseIndexer'] }
            );
            await storage.storage.vectorIndexer.db.upsertMany([name]);
            await storage.storage.chunkIndexer.db.insertMany([body]);
        }
    } finally {
        await storage.close();
    }
}

async function verifyOriginalLanceRows() {
    for (const target of targets) {
        const db = await getLanceSdk().connect(lanceDirOf(dbFile(target)));
        try {
            const table = await db.openTable(target === 'vector' ? 'vectors' : 'chunks');
            try {
                const key = target === 'vector' ? 'vector_id' : 'chunk_pk';
                const original = target === 'vector' ? vector.vector_id : chunk.chunk_pk;
                const rows = await table.query().where(`${key} = '${original}'`).toArray();
                assert.equal(rows[0]?.item_id, file());
                assert.deepEqual(Array.from(rows[0].repr), [1, 0]);
            } finally {
                table.close();
            }
        } finally {
            db.close();
        }
    }
}

async function start() {
    const moduleLoader = Module as unknown as { _load: (...args: any[]) => any };
    const load = moduleLoader._load;
    let failures = 0;
    let wasmLoads = 0;
    let legacyExtensionLoads = 0;
    let denyTransient = ['lance-transient', 'fresh-missing', 'online-missing'].includes(stage!);
    const miss = (request: string) =>
        Object.assign(new Error(`Cannot find module '${request}'`), {
            code: 'MODULE_NOT_FOUND'
        });
    moduleLoader._load = function (request, parent, ...args) {
        if (['node-sqlite3-wasm', 'jieba-wasm'].includes(request)) wasmLoads++;
        if (request === 'sqlite-vec') {
            legacyExtensionLoads++;
            if (stage === 'readonly') throw miss(request);
        }
        if (request === packageName) {
            if (
                stage === 'lance-missing' ||
                stage === 'legacy-missing' ||
                stage === 'unknown-missing' ||
                stage === 'readonly'
            ) {
                failures++;
                throw miss(request);
            }
            if (denyTransient) {
                failures++;
                throw Object.assign(new Error('temporary dynamic loader failure'), { code: 'ERR_DLOPEN_FAILED' });
            }
        }
        const bm25 = /bm25-index-db\.[jt]s$/.test(parent?.filename ?? '');
        if (request === 'better-sqlite3' && (stage === 'base' || (stage === 'bm25' && bm25))) {
            failures++;
            throw miss(request);
        }
        if (stage === 'jieba' && request === '@node-rs/jieba') {
            failures++;
            throw miss(request);
        }
        return load.call(this, request, parent, ...args);
    };
    const read = fs.readFileSync;
    let manifestReads = 0;
    if (stage === 'manifest') {
        fs.readFileSync = ((file, ...args) => {
            if (
                String(file)
                    .replace(/\\/g, '/')
                    .endsWith('/' + packageName + '/package.json')
            ) {
                manifestReads++;
                throw Object.assign(new Error('test manifest unavailable'), { code: 'EACCES' });
            }
            return read(file, ...args);
        }) as typeof read;
    }
    const worker = new FileManagerWorker('filemgr', app());
    worker.config = { entries: [{ root: root(), include_patterns: ['**/*'], exclude_patterns: [] }] };
    let upgrades = 0;
    worker.callApp = async (method, event) => {
        if (method === 'publishStatusChanged' && event.reason === 'index-upgrade-started') upgrades++;
    };
    const firstCreation = stage === 'fresh-missing' || stage === 'online-missing';
    const getModel = Setting.prototype.getDefaultEmbeddingModelInstance;
    if (stage === 'online-missing') Setting.prototype.getDefaultEmbeddingModelInstance = () => null;
    if (stage === 'readonly') worker._acquireScanLock = async () => false;
    // Keep the seeded vector IDs observable while the real scanner processes metadata.
    if (!firstCreation && stage !== 'restored-unknown') worker._enqueueBuildWork = () => {};
    const by = async (query: string, route: string) =>
        (await worker.searchIndexedFiles(query, { routes: [route] })).results.map((hit) => hit.path);
    try {
        await worker.initialize();
        await worker.taskQueue.onIdle();
        if (firstCreation) {
            if (stage === 'online-missing') {
                assert.deepEqual(await by('retained', 'keyword'), [file()]);
                Setting.prototype.getDefaultEmbeddingModelInstance = getModel;
                await worker.embeddingConfigChanged();
                await worker.taskQueue.onIdle();
            }
            assert.ok(failures > 0);
            assert.equal((await worker.getFileSystemStatus()).alerts[0].code, 'semantic_storage_unavailable');
            assert.ok(worker.storage.scannerState.semantic_migration.creating);
            const added = path.join(root(), 'after-failure.md').replaceAll(path.sep, '/');
            fs.writeFileSync(added, 'new file after loader failure');
            await worker.forceRefreshScan();
            await worker.taskQueue.onIdle();
            assert.deepEqual(await by('after-failure', 'keyword'), [added]);
            assert.deepEqual(await by('after-failure', 'name_semantic'), []);
            denyTransient = false;
            await worker.forceRefreshScan();
            await worker.taskQueue.onIdle();
            for (const route of ['name_semantic', 'content_semantic'])
                assert.ok((await by('after-failure', route)).includes(added));
            assert.equal(upgrades, 0);
            assert.ok(!worker.storage.scannerState.semantic_migration);
        } else if (stage === 'base') {
            assert.ok(failures > 0);
            assert.equal(worker._initError?.code, 'MODULE_NOT_FOUND');
            assert.equal(worker.status, 'error');
            assert.equal(worker.scanners.size, 0);
        } else if (stage === 'unknown-missing') {
            assert.ok(failures > 0);
            assert.equal((await worker.getFileSystemStatus()).upgrade, null);
            assert.equal((await worker.getFileSystemStatus()).alerts[0].code, 'semantic_storage_unavailable');
            assert.deepEqual(await by('retained', 'keyword'), [file()]);
            assert.equal(worker.storage.mode, 'base-only');
            assert.equal(legacyExtensionLoads, 0);
        } else if (stage === 'legacy-missing') {
            assert.ok(failures > 0);
            assert.equal((await worker.getFileSystemStatus()).upgrade?.kind, 'retry');
            assert.equal(worker.storage.scannerState.vector_backend, 'native');
            assert.equal(worker.storage.scannerState.chunk_backend, 'native');
            assert.equal((await worker.searchIndexedFiles('retained')).code, 'INDEX_UPGRADING');
            assert.equal(worker.scanners.size, 0);
        } else {
            assert.equal(worker._initError, null);
            assert.equal((await worker.getFileSystemStatus()).upgrade, null);
            assert.deepEqual(await by('retained', 'keyword'), [file()]);
            const baseOnly = ['lance-transient', 'lance-missing', 'readonly'].includes(stage!);
            assert.equal(worker.storage.mode, baseOnly ? 'base-only' : 'full');
            assert.deepEqual(await by('retained', 'name_semantic'), baseOnly ? [] : [file()]);
            assert.deepEqual(await by('planet', 'content_semantic'), baseOnly ? [] : [file()]);
            if (stage === 'readonly') {
                assert.equal(worker.status, 'readonly');
                assert.equal(legacyExtensionLoads, 0, 'no attempt to open the old vector stores');
                assert.equal(worker.scanners.size, 0);
            } else {
                assert.equal(worker.scanners.size, 1);
                const bm25Available = stage !== 'bm25' && stage !== 'jieba';
                assert.deepEqual(await by('uniqueplanetarium', 'bm25'), bm25Available ? [file()] : []);
            }
            if (stage === 'bm25' || stage === 'jieba' || stage === 'lance-missing' || stage === 'lance-transient')
                assert.ok(failures > 0);
            if (stage === 'manifest') assert.equal(manifestReads, 0);
            if (stage === 'lance-transient') {
                denyTransient = false;
                await worker.forceRefreshScan();
                await worker.taskQueue.onIdle();
                assert.equal(worker.storage.mode, 'full');
            }
            if (stage === 'restored-unknown')
                assert.equal(worker.storage.scannerState.last_rebuild_event.reason, 'index_recovery');
            else if (worker.storage.mode === 'full') await verifyOriginalLanceRows();
        }
        assert.equal(wasmLoads, 0);
        if (stage === 'legacy-missing' || stage === 'unknown-missing' || stage === 'readonly')
            for (const target of targets) assert.ok(fs.existsSync(dbFile(target)));
        assert.ok(!fs.readdirSync(path.dirname(dbFile('vector'))).some((name) => name.includes('.wasm.db')));
    } finally {
        fs.readFileSync = read;
        moduleLoader._load = load;
        await worker.finalize();
    }
}

if (stage) {
    mockModel();
    if (stage === 'seed-native' || stage === 'seed-lance') await seed(stage === 'seed-native');
    else await start();
    process.exit(0);
} else {
    const require = createRequire(import.meta.url);
    const supported =
        selectStorageBackend('vector') === 'lancedb' &&
        lancedbNativeAvailable() &&
        ['better-sqlite3', 'sqlite-vec'].every((name) => {
            try {
                require.resolve(name);
                return true;
            } catch {
                return false;
            }
        });
    for (const scenario of [
        'fresh-missing',
        'online-missing',
        'base',
        'bm25',
        'jieba',
        'manifest',
        'lance-missing',
        'lance-transient',
        'legacy-missing',
        'unknown-missing',
        'readonly'
    ]) {
        test(`startup selects the platform backend with ${scenario}`, { skip: !supported }, (t) => {
            const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'filemgr-no-fallback-'));
            t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
            const restart = (stage: string) => {
                const child = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url)], {
                    env: { ...process.env, OPENDESK_CONFIG_DIRECTORY: profile, FILEMGR_NO_FALLBACK_CASE: stage },
                    encoding: 'utf8',
                    timeout: 60000
                });
                assert.equal(child.status, 0, `${stage}: ${child.stdout}\n${child.stderr}`);
            };
            if (scenario === 'fresh-missing' || scenario === 'online-missing') {
                fs.mkdirSync(path.join(profile, 'files'));
                fs.writeFileSync(path.join(profile, 'files', 'retained.md'), 'uniqueplanetarium');
                restart(scenario);
                return;
            }
            const legacy = ['legacy-missing', 'unknown-missing', 'readonly'].includes(scenario);
            restart(legacy ? 'seed-native' : 'seed-lance');
            if (scenario === 'unknown-missing') {
                const statePath = path.join(profile, 'filemgr', 'scanner_state.json');
                const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
                delete state.vector_backend;
                delete state.chunk_backend;
                fs.writeFileSync(statePath, JSON.stringify(state));
            }
            const storage = path.join(profile, 'filemgr', 'storage');
            const files = legacy ? ['base', 'bm25', 'vector', 'chunk'] : ['base', 'bm25'];
            const original = files.map((name) => fs.readFileSync(path.join(storage, name + '-index.db')));
            restart(scenario);
            if (['base', 'legacy-missing', 'readonly'].includes(scenario))
                for (const [i, name] of files.entries())
                    assert.deepEqual(fs.readFileSync(path.join(storage, name + '-index.db')), original[i]);
            restart(scenario === 'unknown-missing' ? 'restored-unknown' : 'restored');
            assert.ok(targets.every((target) => !fs.existsSync(path.join(storage, target + '-index.db'))));
        });
    }
}
