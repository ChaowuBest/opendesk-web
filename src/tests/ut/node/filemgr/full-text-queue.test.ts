import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FSStorage } from '../../../../main/applications/filemgr/storage.js';
import { MAX_EXTRACT_FILE_SIZE } from '../../../../main/applications/filemgr/parser/extract.js';

async function fixture(t: TestContext, algorithm: 'bm25' | 'embedding', count: number, sources = 1) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bounded-build-'));
    const owner = new FSStorage(directory);
    await owner.initialize({ syncEmbedding: false });
    t.after(async () => {
        await owner.close();
        fs.rmSync(directory, { recursive: true, force: true });
    });
    const roots = Array.from({ length: sources }, (_, i) => path.join(directory, `source-${i}`));
    const rows = Array.from({ length: count }, (_, i) => {
        const root = roots[i % sources];
        fs.mkdirSync(root, { recursive: true });
        const file = path.join(root, `${String(i).padStart(5, '0')}.txt`);
        fs.writeFileSync(file, '');
        const stat = fs.statSync(file);
        return {
            item_id: file,
            item_type: 'file',
            type: 'file',
            ext: '.txt',
            filename: path.basename(file),
            modified: Math.floor(stat.mtimeMs),
            size: 0,
            root_refs: JSON.stringify([root]),
            ref_count: 1,
            embedded: 0,
            embedding_generation: owner.scannerState.embedding_generation,
            bm25: 0,
            bm25_generation: owner.scannerState.bm25_generation
        };
    });
    await owner.storage.upsert(rows, { indexers: ['BaseIndexer'] });
    const built: string[] = [];
    if (algorithm === 'embedding') {
        const rules = owner.retrieval.getFileRules();
        t.mock.method(owner.retrieval, 'getFileRules', () => ({
            ...rules,
            canBuild: () => true,
            pendingConditions: (state: number) => [
                { indexer: 'BaseIndexer', field: 'embedded', operator: '=', value: state }
            ]
        }));
        t.mock.method(owner.retrieval, 'buildStep', async (row: any) => {
            built.push(row.item_id);
            await owner.storage.update([{ ...row, embedded: 1 }], { indexers: ['BaseIndexer'] });
            return { kind: 'completed' };
        });
    } else {
        const update = owner.storage.update.bind(owner.storage);
        t.mock.method(owner.storage, 'update', async (items: any[], options: any) => {
            built.push(...items.filter((row) => row.bm25 === 1).map((row) => row.item_id));
            return update(items, options);
        });
    }
    const queries: any[] = [];
    const search = owner.storage.search.bind(owner.storage);
    t.mock.method(owner.storage, 'search', async (conditions: any[], options: any) => {
        if (conditions.some((c) => ['bm25', 'bm25_generation', 'embedded'].includes(c.field))) {
            if (algorithm === 'bm25') {
                assert.deepEqual(options?.orderBy, { field: 'item_id', direction: 'ASC' });
                assert.ok(options.limit > 0 && options.limit <= 10000);
            } else {
                assert.equal(options?.limit, undefined);
            }
            assert.equal(options?.offset, undefined);
            queries.push({ conditions, options });
        }
        return search(conditions, options);
    });
    const readPage = owner.storage.readBasePage.bind(owner.storage);
    t.mock.method(owner.storage, 'readBasePage', async (conditions, limit, after) => {
        assert.ok(limit > 0 && limit <= 50);
        queries.push({ conditions, limit, after });
        return readPage(conditions, limit, after);
    });
    const run = (yielding = () => false, options: any = {}) =>
        algorithm === 'bm25'
            ? owner.processFullTextQueue(yielding, { activeRoots: roots, ...options })
            : owner.processEmbeddingQueue(yielding, { activeRoots: roots, ...options });
    return { directory, owner, roots, rows, built, queries, run };
}

for (const algorithm of ['bm25', 'embedding'] as const) {
    const prefetchLimit = algorithm === 'bm25' ? 10000 : 500;
    test(`R01/R02 ${algorithm}: candidate queries retain a shared bounded cache and drain all files`, async (t) => {
        const f = await fixture(t, algorithm, 613);
        await f.run();
        assert.equal(f.built.length, 613);
        assert.equal(new Set(f.built).size, 613);
        assert.ok(f.queries.length < 15, 'prefetched rows must be consumed before rereading candidates');
    });
    test(`R01/R02 ${algorithm}: ten sources share ${prefetchLimit} cached slots and preserve weighted ownership`, async (t) => {
        const f = await fixture(t, algorithm, 710, 10);
        const create = (f.owner as any)._createBuildCandidateQueue.bind(f.owner);
        t.mock.method(f.owner as any, '_createBuildCandidateQueue', (...args: any[]) => {
            const queue = create(...args);
            const next = queue.next;
            queue.next = async () => {
                const rows = await next();
                assert.ok(queue.buffer.length - queue.cursor + rows.length <= prefetchLimit);
                assert.ok(rows.length <= 50);
                return rows;
            };
            return queue;
        });
        const shared = f.rows[0];
        await f.owner.storage.update([{ ...shared, root_refs: JSON.stringify([f.roots[1], f.roots[0]]) }], {
            indexers: ['BaseIndexer']
        });
        await f.run(() => false, { currentWorkspace: f.roots[1] });
        assert.equal(f.built.length, 710);
        assert.equal(new Set(f.built).size, 710);
        const first = f.built.slice(0, 11);
        const refs = (id: string) =>
            id === shared.item_id
                ? [f.roots[1], f.roots[0]]
                : JSON.parse(f.rows.find((r) => r.item_id === id)!.root_refs);
        const assigned = first.map((id) => (refs(id).includes(f.roots[1]) ? f.roots[1] : refs(id)[0]));
        if (algorithm === 'bm25') assert.deepEqual(assigned, [f.roots[1], f.roots[1], f.roots[0], ...f.roots.slice(2)]);
        else
            assert.deepEqual(
                first.map((id) => path.dirname(id)),
                [...f.roots, f.roots[0]]
            );
    });
    test(`R01/R02 ${algorithm}: inactive roots in the complete group cannot hide runnable roots or retries`, async (t) => {
        const f = await fixture(t, algorithm, 525, 2);
        await f.run(() => false, { activeRoots: [f.roots[1]], limit: 20 });
        assert.equal(f.built.length, 262);
        assert.ok(f.built.every((id) => id.startsWith(f.roots[1] + '/')));
    });
    test(`R01/R02 ${algorithm}: generic callers keep the cache bounded and never mix priority groups`, async (t) => {
        const f = await fixture(t, algorithm, 24);
        const state = algorithm === 'bm25' ? 'bm25' : 'embedded';
        await f.owner.storage.update(
            f.rows.slice(20).map((row) => ({ ...row, [state]: -1 })),
            { indexers: ['BaseIndexer'] }
        );
        const create = (f.owner as any)._createBuildCandidateQueue.bind(f.owner);
        const sizes: number[] = [];
        t.mock.method(f.owner as any, '_createBuildCandidateQueue', (...args: any[]) => {
            const queue = create(...args);
            const next = queue.next;
            queue.next = async () => {
                const selected = await next();
                sizes.push(selected.length);
                return selected;
            };
            return queue;
        });
        await f.run(() => false, { activeRoots: [] });
        assert.deepEqual(sizes, [20, 4, 0]);
        assert.equal(f.built.length, 24);
    });
    for (const change of ['yield', 'holder', 'generation'] as const) {
        test(`R01/R02 ${algorithm}: ${change} invalidates prefetched work before the next file`, async (t) => {
            const f = await fixture(t, algorithm, 64);
            let yielding = false;
            const method = algorithm === 'bm25' ? 'search' : 'readBasePage';
            const search = f.owner.storage[method].bind(f.owner.storage);
            const holder = f.owner.storage;
            t.mock.method(holder, method, async (...args: any[]) => {
                const result = await search(...args);
                if (change === 'yield') yielding = true;
                if (change === 'holder') f.owner.storage = null;
                if (change === 'generation')
                    f.owner.scannerState[algorithm === 'bm25' ? 'bm25_generation' : 'embedding_generation']++;
                return result;
            });
            try {
                await f.run(() => yielding);
                assert.equal(f.built.length, 0);
            } finally {
                f.owner.storage = holder;
            }
        });
    }
}

test('R01/R02 BM25: skipped first page is exhausted before switching to old/retry groups', async (t) => {
    const f = await fixture(t, 'bm25', 526);
    for (const row of f.rows.slice(0, 520)) fs.unlinkSync(row.item_id);
    await f.owner.storage.update(
        [{ ...f.rows[525], bm25: -1, bm25_generation: f.owner.scannerState.bm25_generation }],
        { indexers: ['BaseIndexer'] }
    );
    await f.run();
    assert.deepEqual(
        f.built,
        f.rows.slice(520).map((row) => row.item_id)
    );
});

for (const algorithm of ['bm25', 'embedding'] as const) {
    test(`R02 ${algorithm}: prefetch capacity is independent of the per-batch limit`, async (t) => {
        const f = await fixture(t, algorithm, 163, 3);
        const create = (f.owner as any)._createBuildCandidateQueue.bind(f.owner);
        const batchSizes: number[] = [];
        t.mock.method(
            f.owner as any,
            '_createBuildCandidateQueue',
            (holder: any, groups: any, options: any, current: any) => {
                assert.equal(options.prefetchLimit, algorithm === 'bm25' ? 10000 : 500);
                const queue = create(holder, groups, { ...options, prefetchLimit: 73 }, current);
                const next = queue.next;
                queue.next = async () => {
                    const rows = await next();
                    assert.ok(rows.length <= 10);
                    assert.ok(rows.length + queue.buffer.length - queue.cursor <= 73);
                    if (rows.length) batchSizes.push(rows.length);
                    return rows;
                };
                return queue;
            }
        );
        await f.run(() => false, { limit: 10 });
        assert.equal(f.built.length, 163);
        assert.equal(new Set(f.built).size, 163);
        assert.ok(f.queries.length < batchSizes.length, 'consume retained cache before fetching again');
    });

    test(`R02 ${algorithm}: source-clustered input follows the algorithm’s scheduling scope`, async (t) => {
        const f = await fixture(t, algorithm, 140, 2);
        const create = (f.owner as any)._createBuildCandidateQueue.bind(f.owner);
        t.mock.method(
            f.owner as any,
            '_createBuildCandidateQueue',
            (holder: any, groups: any, options: any, current: any) =>
                create(holder, groups, { ...options, prefetchLimit: 50 }, current)
        );
        await f.run(() => false);
        const first = f.built.slice(0, 50);
        assert.equal(
            first.filter((id) => JSON.parse(f.rows.find((r) => r.item_id === id)!.root_refs)[0] === f.roots[0]).length,
            algorithm === 'bm25' ? 50 : 25
        );
        assert.equal(
            first.filter((id) => JSON.parse(f.rows.find((r) => r.item_id === id)!.root_refs)[0] === f.roots[1]).length,
            algorithm === 'bm25' ? 0 : 25
        );
        assert.equal(new Set(f.built).size, 140);
    });
}

test('R02 BM25 entry retains at most 10000 candidates across ten sources', async (t) => {
    const f = await fixture(t, 'bm25', 0, 10);
    const items = Array.from({ length: 10137 }, (_, i) => ({
        item: {
            item_id: path.join(f.roots[i % f.roots.length], `${i}.txt`),
            root_refs: JSON.stringify([f.roots[i % f.roots.length]])
        }
    }));
    let stop = false;
    let reads = 0;
    let retained = 0;
    const create = (f.owner as any)._createBuildCandidateQueue.bind(f.owner);
    t.mock.method(
        f.owner as any,
        '_createBuildCandidateQueue',
        (_holder: any, groups: any, options: any, current: any) => {
            assert.equal(options.prefetchLimit, 10000);
            const queue = create(
                {
                    search: async (_conditions: any, sqlOptions?: any) => {
                        assert.deepEqual(sqlOptions, { orderBy: { field: 'item_id', direction: 'ASC' }, limit: 10000 });
                        reads++;
                        return { items: items.slice(0, sqlOptions.limit) };
                    }
                },
                groups,
                options,
                current
            );
            const next = queue.next.bind(queue);
            queue.next = async () => {
                const selected = await next();
                assert.equal(selected.length, 50);
                retained = selected.length + queue.buffer.length - queue.cursor;
                stop = true;
                return selected;
            };
            return queue;
        }
    );
    const result = await f.run(() => stop);
    assert.deepEqual(result, { outcome: 'yielded', processed: 0 });
    assert.equal(reads, 1);
    assert.equal(retained, 10000);
});
for (const algorithm of ['bm25', 'embedding'] as const) {
    test(`R02 ${algorithm}: every fifty-file batch preserves workspace weights throughout one cache`, async (t) => {
        const f = await fixture(t, algorithm, 1100, 10);
        const group = t.mock.method(f.owner as any, '_selectPendingEmbeddingCandidates');
        await f.run(() => f.built.length >= 500, { currentWorkspace: f.roots[1] });
        assert.equal(f.built.length, 500);
        assert.equal(group.mock.callCount(), algorithm === 'bm25' ? 1 : 0);
        assert.equal(f.queries.length, algorithm === 'bm25' ? 1 : 10);
        for (let offset = 0; offset < 500; offset += 50) {
            const counts = new Map(f.roots.map((root) => [root, 0]));
            for (const id of f.built.slice(offset, offset + 50)) {
                const root = JSON.parse(f.rows.find((row) => row.item_id === id)!.root_refs)[0];
                counts.set(root, counts.get(root)! + 1);
            }
            assert.deepEqual(
                f.roots.map((root) => counts.get(root)),
                algorithm === 'bm25' ? [5, 10, 5, 5, 5, 4, 4, 4, 4, 4] : Array(10).fill(5)
            );
        }
    });
}

test('BM25 keyset paging advances past inactive pages and restarts each priority group at the first ID', async (t) => {
    const f = await fixture(t, 'bm25', 24, 2);
    const generation = f.owner.scannerState.bm25_generation;
    const runnable = f.rows.filter((r) => r.item_id.startsWith(f.roots[1] + '/'));
    await f.owner.storage.update(
        [
            { ...runnable[0], bm25: 1, bm25_generation: generation - 1 },
            { ...runnable[1], bm25: -1, bm25_generation: generation }
        ],
        { indexers: ['BaseIndexer'] }
    );
    f.built.length = 0;
    const create = (f.owner as any)._createBuildCandidateQueue.bind(f.owner);
    t.mock.method(
        f.owner as any,
        '_createBuildCandidateQueue',
        (holder: any, groups: any, options: any, current: any) =>
            create(holder, groups, { ...options, prefetchLimit: 3 }, current)
    );
    assert.equal((await f.run(() => false, { activeRoots: [f.roots[1]] })).processed, runnable.length);
    assert.deepEqual(
        f.built,
        [...runnable.slice(2), runnable[0], runnable[1]].map((r) => r.item_id)
    );
    const cursor = f.queries[1].conditions.find((c: any) => c.field === 'item_id' && c.operator === '>');
    assert.equal(cursor.value, f.rows[4].item_id);
});

test('oversized files are excluded from BM25 progress and become buildable after shrinking', async (t) => {
    const f = await fixture(t, 'bm25', 2);
    const row = f.rows[0];
    const largeSize = MAX_EXTRACT_FILE_SIZE + 1;
    const modifiedAt = new Date(1700000000000);
    fs.truncateSync(row.item_id, largeSize);
    fs.utimesSync(row.item_id, modifiedAt, modifiedAt);
    await f.owner.storage.update(
        [{ ...row, size: largeSize, modified: Math.floor(fs.statSync(row.item_id).mtimeMs) }],
        {
            indexers: ['BaseIndexer']
        }
    );
    await f.run();
    assert.deepEqual(f.built, [f.rows[1].item_id]);
    const found = await f.owner.storage.search([
        { indexer: 'BaseIndexer', field: 'item_id', operator: '=', value: row.item_id }
    ]);
    assert.equal(found.items[0].item.bm25, 0);
    const progress = async () => (await f.owner.getPerRootCounts(f.roots)).get(f.roots[0]);
    const counts = await progress();
    assert.equal(counts.total_files, 2);
    assert.deepEqual(counts.full_text, { indexable: 1, done: 1, pending: 0, failed: 0 });

    fs.writeFileSync(row.item_id, 'small again');
    fs.utimesSync(row.item_id, modifiedAt, modifiedAt);
    const stat = fs.statSync(row.item_id);
    await f.owner.saveFiles(
        [
            {
                path: row.item_id,
                filename: row.filename,
                type: 'file',
                size: stat.size,
                modified: Math.floor(stat.mtimeMs)
            }
        ],
        f.roots[0]
    );
    assert.deepEqual((await progress()).full_text, { indexable: 2, done: 1, pending: 1, failed: 0 });
    await f.run();
    assert.deepEqual((await progress()).full_text, { indexable: 2, done: 2, pending: 0, failed: 0 });
});

test('BM25 progress includes the exact size limit and keeps legacy files eligible until their size is scanned', async (t) => {
    const f = await fixture(t, 'bm25', 2);
    const [boundary, legacy] = f.rows;
    await f.owner.storage.update(
        [
            { ...boundary, size: MAX_EXTRACT_FILE_SIZE },
            { ...legacy, size: null }
        ],
        { indexers: ['BaseIndexer'] }
    );
    const progress = async () => (await f.owner.getPerRootCounts(f.roots)).get(f.roots[0]).full_text;
    assert.deepEqual(await progress(), { indexable: 2, done: 0, pending: 2, failed: 0 });
    await f.owner.saveFiles(
        [
            {
                path: legacy.item_id,
                filename: legacy.filename,
                type: 'file',
                size: MAX_EXTRACT_FILE_SIZE + 1,
                modified: legacy.modified
            }
        ],
        f.roots[0]
    );
    assert.deepEqual(await progress(), { indexable: 1, done: 0, pending: 1, failed: 0 });
});

test('oversized former BM25 hits cannot crowd a valid file out of unscoped search', async (t) => {
    const f = await fixture(t, 'bm25', 3);
    const files = f.rows.map((row) => row.item_id);
    const save = async (paths: string[]) => {
        const entries = paths.map((file) => {
            const stat = fs.statSync(file);
            return {
                path: file,
                filename: path.basename(file),
                type: 'file',
                size: stat.size,
                modified: Math.floor(stat.mtimeMs)
            };
        });
        assert.equal((await f.owner.saveFiles(entries, f.roots[0])).failed, 0);
    };
    const query = 'orchard';
    const rawHits = async () =>
        (await f.owner.storage.searchBM25(query, { field: 'full_text', topK: 3 })).map((hit) => hit.item_id);
    const topHit = async () => (await f.owner.searchFullText(query, { topK: 1 })).map((hit) => hit.item_id);
    for (const [i, file] of files.entries()) {
        fs.writeFileSync(file, query + (i === 2 ? ' meadow'.repeat(150) : ' orchard'.repeat(5 - i)));
    }
    await save(files);
    await f.run();
    assert.deepEqual(await rawHits(), files);

    for (const file of files.slice(0, 2)) fs.truncateSync(file, MAX_EXTRACT_FILE_SIZE + 1);
    await save(files.slice(0, 2));
    assert.deepEqual(await topHit(), []);
    const clear = t.mock.method(f.owner.storage, 'clearIndexerForItem');
    await f.run();
    assert.deepEqual(await topHit(), [files[2]]);
    assert.deepEqual(await rawHits(), [files[2]]);
    const rows = (
        await f.owner.storage.search([
            { indexer: 'BaseIndexer', field: 'item_id', operator: 'in', value: files.slice(0, 2) }
        ])
    ).items;
    assert.equal(rows.length, 2);
    for (const { item } of rows) {
        assert.equal(item.bm25, 0);
        assert.equal(item.bm25_modified, null);
    }
    await f.run();
    assert.deepEqual(
        clear.mock.calls.map((call) => call.arguments),
        files.slice(0, 2).map((id) => [id, 'BM25Indexer'])
    );
});

test('oversized cleanup respects active sources, retries failures, and yields after each cleared marker', async (t) => {
    const f = await fixture(t, 'bm25', 5, 2);
    const activeRoot = f.roots[0];
    const active = f.rows.filter((row) => path.dirname(row.item_id) === activeRoot);
    for (const row of f.rows) {
        fs.truncateSync(row.item_id, MAX_EXTRACT_FILE_SIZE + 1);
    }
    // A terminal failure from the old build is also eligible; zero is a valid recorded timestamp.
    await f.owner.storage.update(
        f.rows.map((row) => ({ ...row, size: MAX_EXTRACT_FILE_SIZE + 1, bm25: -2, bm25_modified: 0 })),
        { indexers: ['BaseIndexer'] }
    );
    const run = (pause = () => false) => f.run(pause, { activeRoots: [activeRoot] });
    const holder = f.owner.storage;
    const clear = t.mock.method(holder, 'clearIndexerForItem');
    clear.mock.mockImplementationOnce(async () => {
        throw new Error('injected cleanup failure');
    });
    assert.equal((await run()).outcome, 'stopped');
    const read = async (id: string) =>
        (await holder.search([{ indexer: 'BaseIndexer', field: 'item_id', operator: '=', value: id }])).items[0].item;
    assert.equal((await read(active[0].item_id)).bm25_modified, 0);

    const failWriteback = t.mock.method(holder, 'update');
    failWriteback.mock.mockImplementationOnce(async () => {
        throw new Error('injected marker write failure');
    });
    assert.equal((await run()).outcome, 'stopped');
    assert.equal((await read(active[0].item_id)).bm25_modified, 0);
    failWriteback.mock.restore();

    let pauseRequested = false;
    const update = holder.update.bind(holder);
    const observe = t.mock.method(holder, 'update', async (...args: Parameters<typeof update>) => {
        await update(...args);
        setImmediate(() => {
            pauseRequested = true;
        });
    });
    assert.equal((await run(() => pauseRequested)).outcome, 'yielded');
    assert.equal(observe.mock.callCount(), 1);
    assert.equal((await read(active[0].item_id)).bm25_modified, null);
    assert.equal((await read(active[1].item_id)).bm25_modified, 0);
    observe.mock.restore();
    await run();
    assert.deepEqual(
        clear.mock.calls.map((call) => call.arguments[0]),
        [active[0].item_id, active[0].item_id, ...active.map((row) => row.item_id)]
    );
    for (const row of f.rows) {
        const stored = await read(row.item_id);
        const wasActive = active.includes(row);
        assert.equal(stored.bm25, wasActive ? 0 : -2);
        assert.equal(stored.bm25_modified, wasActive ? null : 0);
    }
});

test('embedding pages advance past a full page belonging to a paused parent and retry skips next run', async (t) => {
    const f = await fixture(t, 'embedding', 122);
    const foreign = path.dirname(f.roots[0]);
    await f.owner.storage.update(
        f.rows.slice(0, 100).map((row) => ({ ...row, root_refs: JSON.stringify([foreign]) })),
        { indexers: ['BaseIndexer'] }
    );
    const attempted = [];
    t.mock.method(f.owner.retrieval, 'buildStep', async (row) => {
        attempted.push(row.item_id);
        return { kind: 'skipped' };
    });
    const expected = f.rows.slice(100).map((row) => row.item_id);
    await f.run();
    assert.deepEqual(attempted.splice(0), expected);
    await f.run();
    assert.deepEqual(attempted, expected);
});
