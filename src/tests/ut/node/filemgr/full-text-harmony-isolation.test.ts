import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { fork } from 'node:child_process';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { BaseWorker } from '../../../../../packages/app-sdk/src/index.js';
import { WorkerDatabaseKitProxy } from '../../../../platforms/bridges/worker.js';
import { LLM } from '../../../../main/aikernel/llm.js';
import { parseHTML } from 'linkedom';
import { FSStorage, makeSchema, CODES } from '../../../../main/applications/filemgr/storage.js';
import { isFullTextPlatformSupported } from '../../../../main/applications/filemgr/document-retrieval/common/full-text-state.js';
import FileManagerWorker from '../../../../main/applications/filemgr/worker.js';
import { Setting } from '../../../../main/utils/setting.js';
import { createSources } from '../../../../main/applications/filemgr/renderer/sources.js';
import { __resetForTesting, setEntries, setSnapshot } from '../../../../main/applications/filemgr/renderer/state.js';

import { BaseStorage } from '../../../../main/services/storage/abstract-storage.js';
import { selectStorageBackend } from '../../../../main/services/storage/platform.js';
import { setArkdataDatabaseKit } from '../../../../main/services/storage/arkdata-bridge.js';
import { arkDataFixture, registryWorkers } from '../services/storage/fixtures/arkdata-fixture.js';

async function platform(value: string, run: () => Promise<void>) {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value });
    try {
        await run();
    } finally {
        Object.defineProperty(process, 'platform', original);
    }
}

async function harmonyFixture(t: any, run: (f: any) => Promise<void>) {
    // Load the host SDK substitute before overriding process.platform for the application factories.
    const Sqlite = createRequire(import.meta.url)('better-sqlite3');
    new Sqlite(':memory:').close();
    const f = arkDataFixture();
    const directory = path.join(f.directory, 'filemgr');
    fs.mkdirSync(directory);
    const previousKit = setArkdataDatabaseKit(f.proxy().proxy);
    t.mock.method(
        Setting,
        'getInstance',
        () =>
            ({
                getData: () => ({}),
                getDefaultEmbeddingModelInstance: () => null
            }) as any
    );
    try {
        await platform('openharmony', async () => {
            const owner = new FSStorage(directory);
            try {
                await run({ ...f, owner, directory });
            } finally {
                await owner.close();
            }
        });
    } finally {
        setArkdataDatabaseKit(previousKit);
        f.cleanup();
        __resetForTesting();
    }
}

if (isMainThread && !process.env.FILEMGR_BM25_RESTART_CHILD) {
    const hostOptions = {
        skip:
            !process.env.OPENDESK_ARKDATA_ADAPTER_DIR &&
            'Harmony cross-repository tests require OPENDESK_ARKDATA_ADAPTER_DIR'
    };
    test('Harmony read-only contender opens base retrieval without touching the BM25 store', hostOptions, async (t) => {
        await harmonyFixture(t, async ({ owner, directory, calls }) => {
            await owner.initialize({ syncEmbedding: false });
            const reader = new FSStorage(directory);
            try {
                const previousOpens = calls.filter(
                    (call: any) => call.operation === 'open' && call.config.name.includes('bm25')
                ).length;
                await reader.initializeReadonly();
                assert.ok(reader.storage);
                assert.deepEqual((await reader.storage.search([])).items, []);
                assert.equal(reader.getFullTextState().available, false);
                assert.equal(owner.getFullTextState().available, true);
                assert.equal(
                    calls.filter((call: any) => call.operation === 'open' && call.config.name.includes('bm25')).length,
                    previousOpens
                );
            } finally {
                await reader.close();
            }
        });
    });

    test(
        'Harmony opens base and BM25 through ArkData without consulting a startup availability flag',
        hostOptions,
        async (t) => {
            await harmonyFixture(t, async ({ owner, directory, calls }) => {
                assert.equal(isFullTextPlatformSupported(), true);
                const schema = makeSchema(4, { mode: 'base-only', fullText: true });
                for (const key of ['bm25', 'bm25_generation', 'bm25_modified', 'full_text'])
                    assert.ok(schema.columns[key]);
                assert.deepEqual(schema.needIndexers, { full_text: [{ indexer: 'BM25Indexer' }] });
                await owner.initialize({ syncEmbedding: false });
                assert.deepEqual(owner.getFullTextState(), { available: true });
                const file = path.join(directory, 'query.txt');
                fs.writeFileSync(file, 'harmonycontent');
                const stat = fs.statSync(file);
                await owner.saveFiles(
                    [
                        {
                            path: file,
                            filename: 'query.txt',
                            type: 'file',
                            size: stat.size,
                            modified: Math.floor(stat.mtimeMs)
                        }
                    ],
                    directory
                );
                assert.deepEqual(await owner.processFullTextQueue(() => false, { activeRoots: [directory] }), {
                    outcome: 'completed',
                    processed: 1
                });
                assert.equal((await owner.searchFullText('harmonycontent'))[0]?.item_id, file);
                assert.equal((await owner.storage.getStatus()).BM25Indexer.tokenizer, 'harmonyos-intl');
                assert.ok(!calls.some((call: any) => call.operation === 'nlp-segment'));
                const state = JSON.parse(fs.readFileSync(owner._scannerStatePath, 'utf8'));
                assert.equal(state.bm25_rule_version, 1);
                assert.equal(state.bm25_reset_pending, false);
                assert.equal(owner.storage.baseIndexer.db.constructor.name, 'BaseIndexDBArkdata');
            });
        }
    );

    test('Harmony Intl keeps BM25 and keyword search available without NLP', hostOptions, async (t) => {
        await harmonyFixture(t, async ({ owner, directory, calls }) => {
            await owner.initialize({ syncEmbedding: false });
            assert.deepEqual(owner.getFullTextState(), { available: true });
            assert.equal(owner.scannerState.bm25_reset_pending, false);
            const file = path.join(directory, 'query.txt');
            fs.writeFileSync(file, 'text');
            const stat = fs.statSync(file);
            await owner.saveFiles(
                [
                    {
                        path: file,
                        filename: 'query.txt',
                        type: 'file',
                        size: stat.size,
                        modified: Math.floor(stat.mtimeMs)
                    }
                ],
                directory
            );
            assert.equal((await owner.processFullTextQueue(() => false, { activeRoots: [directory] })).processed, 1);
            assert.equal((await owner.searchFullText('text'))[0]?.item_id, file);
            assert.ok(!calls.some((call: any) => call.operation === 'nlp-segment'));
            const worker = new FileManagerWorker('wf2.harmony', directory);
            worker.storage = owner;
            worker.status = 'running';
            worker.config = { entries: [{ root: directory, include_patterns: ['**/*'], exclude_patterns: [] }] };
            worker._lastConfig = worker.config;
            const result = await worker.searchIndexedFiles('query');
            assert.equal(result.results.length, 1);
            assert.deepEqual(result.results[0].matchTypes, ['keyword']);
            assert.equal(result.fullTextAvailable, true);
            assert.equal(result.code, CODES.EMBED_UNAVAILABLE);
            await worker.getFileSystemStatus();
            await owner._perRootCountsCache.get(directory)?.inFlight;
            const snapshot = await worker.getFileSystemStatus();
            assert.equal(snapshot.full_text.available, true);
            assert.equal(snapshot.sources[0].full_text.done, 1);
            __resetForTesting();
            setEntries(worker.config.entries);
            setSnapshot(snapshot);
            const { document } = parseHTML('<html><head></head><body></body></html>');
            const sources = createSources({ document });
            document.body.append(sources.element);
            assert.equal(document.querySelectorAll('.fill.full-text').length, 1);
            sources.destroy();
        });
    });

    test('Harmony keeps the persisted BM25 generation when opening its state', async (t) => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wf2-harmony-state-'));
        t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
        await platform('openharmony', async () => {
            const owner = new FSStorage(directory);
            fs.writeFileSync(
                owner._scannerStatePath,
                JSON.stringify({
                    version: 1,
                    roots: {},
                    unavailable_roots: {},
                    bm25_generation: 4,
                    bm25_rule_version: 1,
                    bm25_reset_pending: false
                })
            );
            owner._loadScannerState();
            assert.equal(owner.scannerState.bm25_generation, 4);
            await owner.saveScannerState();
            assert.equal(JSON.parse(fs.readFileSync(owner._scannerStatePath, 'utf8')).bm25_generation, 4);
        });
    });

    test('worker cannot use startup availability to decide which database to open', async () => {
        const worker = new FileManagerWorker('filemgr', process.env.OPENDESK_CONFIG_DIRECTORY!);
        await assert.rejects(new WorkerDatabaseKitProxy(worker).available(), /probed in the main process/);
    });

    test('Harmony cannot open an explicitly enabled tag index', async (t) => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'filemgr-harmony-tag-'));
        t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
        await platform('openharmony', async () => {
            assert.equal(selectStorageBackend('tag'), 'arkdata');
            const owner = new BaseStorage(
                'tag-fixture',
                {
                    columns: { item_id: { type: 'TEXT' }, item_type: { type: 'TEXT' }, tag: { type: 'TEXT' } },
                    needIndexers: { tag: [{ indexer: 'TagIndexer' }] }
                },
                directory
            );
            try {
                await assert.rejects(owner.initialize(), { code: 'tag_arkdata_unsupported' });
                assert.ok(!fs.existsSync(path.join(directory, 'tag-index.wasm.db')));
            } finally {
                await owner.close();
            }
        });
    });

    test('Harmony bridge open failure preserves existing indexes and does not try WASM', hostOptions, async (t) => {
        await harmonyFixture(t, async ({ owner, directory, calls, control }) => {
            await owner.initialize({ syncEmbedding: false });
            await owner.close();
            const failure = Object.assign(new Error('fixture ArkData unavailable'), { code: 14800000 });
            let attempts = 0;
            const before = control.before;
            control.before = async (operation, detail) => {
                await before(operation, detail);
                if (operation === 'open' && detail.name.includes('base')) {
                    attempts++;
                    throw failure;
                }
            };
            const failed = new FSStorage(directory);
            const deletes = calls.filter((call) => call.operation === 'delete').length;
            try {
                await assert.rejects(failed.initialize({ syncEmbedding: false }));
                assert.ok(attempts > 0);
                assert.equal(calls.filter((call) => call.operation === 'delete').length, deletes);
                assert.ok(!fs.existsSync(path.join(failed._storageDir, 'base-index.wasm.db')));
            } finally {
                control.before = before;
                await failed.close();
            }
            const restored = new FSStorage(directory);
            try {
                await restored.initialize({ syncEmbedding: false });
                assert.equal(restored.storage.baseIndexer.db.constructor.name, 'BaseIndexDBArkdata');
            } finally {
                await restored.close();
            }
        });
    });

    test('Harmony model reset clears both ArkData vector stores', hostOptions, async (t) => {
        await harmonyFixture(t, async ({ owner, calls }) => {
            let model = 'old-model';
            // Reuse a single settings view for each refresh of this isolated owner.
            const settings = Setting.getInstance();
            settings.getDefaultEmbeddingModelInstance = () => ({ model_name: model });
            t.mock.method(Setting, 'getInstance', () => settings);
            owner.retrieval._probeEmbedding = async () => ({ ok: true, dim: 2, model_name: model });
            await owner.initialize();
            const targets = ['vector', 'chunk'];
            assert.deepEqual(owner.storage.getSemanticBackends(), { vector: 'arkdata', chunk: 'arkdata' });
            fs.mkdirSync(owner._storageDir, { recursive: true });
            const historical = targets.map((target) => path.join(owner._storageDir, target + '-index.wasm.db'));
            for (const file of historical) fs.writeFileSync(file, 'historical WASM index');
            const staleLock = historical[1] + '.lock';
            fs.mkdirSync(staleLock);
            const unrelated = path.join(owner._storageDir, 'base-index.wasm.db');
            fs.writeFileSync(unrelated, 'unrelated WASM index');
            fs.mkdirSync(unrelated + '.lock');
            await owner.storage.vectorIndexer.db.upsertMany([
                { vector_id: 'old-vector', item_id: 'old', item_type: 'filename', repr: [1, 0] }
            ]);
            await owner.storage.chunkIndexer.db.insertMany([
                { chunk_pk: 'old-chunk', item_id: 'old', chunk_id: '1', chunk_text: 'old content', repr: [1, 0] }
            ]);
            assert.equal(await owner.storage.vectorIndexer.db.count(), 1);
            assert.equal(await owner.storage.chunkIndexer.db.count(), 1);
            model = 'new-model';
            await owner.retrieval._syncMode('updated model');
            assert.equal(owner.scannerState.embedding_model, model);
            assert.equal(owner.scannerState.semantic_reset_pending, false);
            assert.equal(await owner.storage.vectorIndexer.db.count(), 0);
            assert.equal(await owner.storage.chunkIndexer.db.count(), 0);
            for (const target of targets)
                assert.ok(calls.some((call) => call.operation === 'delete' && call.config.name.includes(target)));
            for (const file of historical) assert.ok(!fs.existsSync(file));
            assert.ok(!fs.existsSync(staleLock));
            assert.equal(fs.readFileSync(unrelated, 'utf8'), 'unrelated WASM index');
            assert.ok(fs.statSync(unrelated + '.lock').isDirectory());
        });
    });

    for (const availability of ['terminal', 'unsupported']) {
        test(
            `complete process restart after ${availability} and failed SDK close`,
            { ...hostOptions, timeout: 90_000 },
            async () => {
                const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'filemgr-bm25-restart-'));
                async function launch(stage: string) {
                    const child = fork(new URL(import.meta.url), [], {
                        execArgv: [
                            '--import',
                            'tsx',
                            '--import',
                            // fileURLToPath 而非 URL.pathname：后者百分号编码空格，路径含空格的 CI 工作目录会加载失败
                            fileURLToPath(new URL('../../../test-env.ts', import.meta.url))
                        ],
                        env: {
                            ...process.env,
                            FILEMGR_BM25_RESTART_CHILD: JSON.stringify({
                                directory,
                                stage,
                                availability
                            }),
                            OPENDESK_CONFIG_DIRECTORY: path.join(directory, 'profile')
                        },
                        timeout: 40_000,
                        stdio: ['ignore', 'pipe', 'pipe', 'ipc']
                    });
                    let report: any;
                    let output = '';
                    child.stdout!.on('data', (data) => {
                        output += data;
                    });
                    child.stderr!.on('data', (data) => {
                        output += data;
                    });
                    child.on('message', (message: any) => {
                        if (message.type === 'restart-report') report = message;
                    });
                    const exit = await new Promise((resolve, reject) => {
                        child.once('error', reject);
                        child.once('exit', resolve);
                    });
                    assert.equal(exit, 0, output);
                    assert.ok(report, 'child must execute every restart assertion: ' + output);
                    return report;
                }
                try {
                    const first = await launch('blocked');
                    const second = await launch('reopened');
                    assert.notEqual(first.pid, second.pid);
                    assert.equal(first.generation, second.generation);
                    assert.equal(first.embeddingGeneration, second.embeddingGeneration);
                    assert.equal(second.embedded, 1);
                    assert.ok(first.closeFailures > 0, 'Failure must reach an actual SDK close in the fixture');
                    assert.equal(second.bm25Available, true);
                    assert.ok(second.routes.includes('keyword'));
                    assert.ok(second.routes.includes('name_semantic'));
                } finally {
                    fs.rmSync(directory, { recursive: true, force: true });
                }
            }
        );
    }
} else if (isMainThread) {
    await restartHost(JSON.parse(process.env.FILEMGR_BM25_RESTART_CHILD!));
} else if (workerData?.filemgrRestart) {
    await restartWorker(workerData.filemgrRestart);
}

async function restartHost(scenario: any) {
    const f = arkDataFixture({ directory: scenario.directory });
    const before = f.control.before;
    let closeFailures = 0;
    const runtime = registryWorkers(f.kit, scenario.directory, {
        filename: new URL(import.meta.url),
        options: {
            execArgv: [
                '--import',
                'data:text/javascript,' +
                    encodeURIComponent(`import { register } from '${import.meta.resolve('tsx/esm/api')}'; register();`)
            ],
            workerData: {
                filemgrRestart: scenario,
                paths: { opendeskDirectory: path.join(scenario.directory, 'profile') }
            }
        }
    });
    const worker = runtime.registry.globalWorker!;
    try {
        const report: any = await new Promise((resolve, reject) => {
            worker.once('error', reject);
            worker.once('exit', (code) => reject(new Error('restart worker exited before report: ' + code)));
            worker.on('message', (message) => {
                if (message.type === 'fail-release') {
                    f.control.before = async (operation: string, detail: any) => {
                        await before(operation, detail);
                        if (operation === 'close' && detail?.name.includes('bm25')) {
                            closeFailures++;
                            throw Object.assign(new Error('isolated persistent SDK close failure'), { code: 14800000 });
                        }
                    };
                    worker.postMessage({ type: 'release-failure-ready' });
                }
                if (message.type === 'restart-result') {
                    f.control.before = before;
                    resolve({ ...message, closeFailures });
                }
            });
        });
        await runtime.close();
        f.cleanup();
        process.send!({ ...report, type: 'restart-report', pid: process.pid });
        process.disconnect();
    } catch (error) {
        f.control.before = before;
        await runtime.close();
        f.cleanup();
        throw error;
    }
}

async function restartWorker(scenario: any) {
    const profile = path.join(scenario.directory, 'profile');
    process.env.OPENDESK_CONFIG_DIRECTORY = profile;
    Object.defineProperty(process, 'platform', { value: 'openharmony' });
    const vector = [1, ...Array(1023).fill(0)];
    (LLM as any).embed = async () => vector;
    (LLM as any).batchEmbed = async (texts: string[]) => texts.map(() => vector);
    (LLM as any).rerank = async (_query: string, rows: any[]) => rows;
    (Setting as any).getInstance = () => ({
        getData: () => ({}),
        getDefaultEmbeddingModelInstance: () => ({ model_name: 'restart-model', getTimeoutMs: () => 1000 })
    });
    const directory = path.join(scenario.directory, 'app');
    const root = path.join(directory, 'docs');
    const file = path.join(root, 'retained.txt');
    const worker = new FileManagerWorker('filemgr-restart', directory);
    parentPort!.on('message', (message) => {
        if (message.type === 'response') BaseWorker.handleAppResponse(message);
    });
    const proxy = new WorkerDatabaseKitProxy(worker);
    setArkdataDatabaseKit(proxy);
    const owner = new FSStorage(directory);
    await owner.initialize({ syncEmbedding: false });
    await owner.retrieval.prepare({ context: {}, reason: 'restart-test', role: 'write' });
    worker.storage = owner;
    worker.status = 'running';
    worker.config = { entries: [{ root, include_patterns: ['**/*'], exclude_patterns: [] }] };
    worker._lastConfig = worker.config;
    if (scenario.stage === 'blocked') {
        fs.mkdirSync(root, { recursive: true });
        fs.writeFileSync(file, 'harmonycontent retained');
        const stat = fs.statSync(file);
        await owner.saveFiles(
            [
                {
                    path: file,
                    filename: 'retained.txt',
                    type: 'file',
                    size: stat.size,
                    modified: Math.floor(stat.mtimeMs)
                }
            ],
            root
        );
        await owner.processFullTextQueue(() => false, { activeRoots: [root] });
        await owner.processEmbeddingQueue(() => false, { activeRoots: [root] });
        const failure = Object.assign(new Error('isolated runtime tokenizer failure'), {
            code: 'bm25_tokenizer_unavailable',
            details: { availability: scenario.availability }
        });
        owner.storage.searchBM25 = async () => {
            throw failure;
        };
        await assert.rejects(owner.searchFullText('harmonycontent'), (error) => error === failure);
        assert.equal(owner.getFullTextState().available, false);
        const healthy = await worker.searchIndexedFiles('retained');
        assert.ok(healthy.results[0].matchTypes.includes('name_semantic'));
        const ready = new Promise<void>((resolve) =>
            parentPort!.on('message', (message) => {
                if (message.type === 'release-failure-ready') resolve();
            })
        );
        parentPort!.postMessage({ type: 'fail-release' });
        await ready;
        const old = owner.storage;
        // Intl owns no NLP session; replacement only releases a shared BM25 store reference.
        // The final holder must still retain ownership when the actual SDK close fails.
        await owner._replaceRetrievalStorage({ dim: 1024, mode: 'base-only' });
        await assert.rejects(owner.close());
        assert.ok(owner._pendingStorageClosures.size > 0);
        assert.equal(owner.storage, null);
        await assert.rejects(old.search([]));
        parentPort!.postMessage({
            type: 'restart-result',
            generation: owner.scannerState.bm25_generation,
            embeddingGeneration: owner.scannerState.embedding_generation
        });
    } else {
        const row = (await owner.storage.search([])).items.find((hit: any) => hit.item.item_id === file)!.item;
        assert.equal(row.embedded, 1);
        assert.equal(row.root_refs, JSON.stringify([root]));
        const healthy = await worker.searchIndexedFiles('retained');
        assert.equal(healthy.results[0].path, file);
        assert.equal(owner.getFullTextState().available, true);
        assert.equal((await owner.searchFullText('harmonycontent'))[0].item_id, file);
        assert.equal((await owner.storage.getStatus()).BM25Indexer.tokenizer, 'harmonyos-intl');
        parentPort!.postMessage({
            type: 'restart-result',
            generation: owner.scannerState.bm25_generation,
            embeddingGeneration: owner.scannerState.embedding_generation,
            embedded: row.embedded,
            bm25Available: owner.getFullTextState().available,
            routes: healthy.results[0].matchTypes
        });
        await owner.close();
    }
}
