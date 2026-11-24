import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import {
    InspirationCommunityCaseEntrySchema,
    InspirationCommunityCatalogSchema,
    type InspirationCommunityCaseEntry
} from '../../../../main/applications/inspiration/common.js';
import {
    INSPIRATION_COMMUNITY_CATALOG_PATH_ENV,
    INSPIRATION_COMMUNITY_CATALOG_URL,
    loadCommunityCatalog,
    parseCommunityCatalogDocument,
    resetCommunityCatalogCache
} from '../../../../main/applications/inspiration/community.js';

/**
 * 社区灵感案例清单：
 * - schema 对齐归档基线 catalog.json（id/version/kind/title/description/category/downloadUrl/sha256）；
 * - 加载策略与测评集清单一致：内存缓存 + 并发去重、单条容错、断网回退磁盘缓存、
 *   线上强制 https、OPENDESK_INSPIRATION_COMMUNITY_CATALOG 指向本地文件时跳过网络。
 */

const ENTRY: InspirationCommunityCaseEntry = {
    id: 'weekly-insight',
    version: 1,
    kind: 'recipe',
    title: { 'zh-CN': '让数据变成下一步行动', 'en-US': 'Turn your data into a next step' },
    description: {
        'zh-CN': '把一份 CSV 变成清晰的经营周报，发现增长来源、风险和下一步行动。',
        'en-US': 'Turn a CSV into a clear weekly business report with growth drivers, risks, and next steps.'
    },
    category: 'analysis',
    downloadUrl: 'https://gitcode.com/openharmony-robot/OpenDesk/releases/download/inspiration/weekly-insight-v1.zip',
    sha256: '0e39534d68c7f7ed67dd19733c6fef75ed894e19a68811534ea350be1248e162'
};

function entry(patch: Partial<InspirationCommunityCaseEntry> = {}): InspirationCommunityCaseEntry {
    return { ...structuredClone(ENTRY), ...patch };
}

function documentOf(...cases: InspirationCommunityCaseEntry[]): {
    schemaVersion: 1;
    cases: InspirationCommunityCaseEntry[];
} {
    return { schemaVersion: 1, cases };
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' }
    });
}

function makeFetch(body: unknown, status = 200): { fetchImpl: typeof fetch; calls: string[] } {
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return jsonResponse(body, status);
    }) as unknown as typeof fetch;
    return { fetchImpl, calls };
}

function makeOfflineFetch(): typeof fetch {
    return (async () => {
        throw new Error('getaddrinfo ENOTFOUND gitcode.com');
    }) as unknown as typeof fetch;
}

async function tempDir(prefix: string): Promise<string> {
    return await fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

const originalEnv = process.env[INSPIRATION_COMMUNITY_CATALOG_PATH_ENV];

beforeEach(() => {
    resetCommunityCatalogCache();
    delete process.env[INSPIRATION_COMMUNITY_CATALOG_PATH_ENV];
});

afterEach(() => {
    resetCommunityCatalogCache();
    if (originalEnv === undefined) delete process.env[INSPIRATION_COMMUNITY_CATALOG_PATH_ENV];
    else process.env[INSPIRATION_COMMUNITY_CATALOG_PATH_ENV] = originalEnv;
});

// ── schema ───────────────────────────────────────────────────────────────

test('community catalog schema accepts archive baseline entries', () => {
    const parsed = InspirationCommunityCatalogSchema.parse(
        documentOf(ENTRY, entry({ id: 'landing-page', version: 1, kind: 'template', category: 'website' }))
    );
    assert.equal(parsed.cases.length, 2);
    assert.equal(InspirationCommunityCaseEntrySchema.parse(ENTRY).id, 'weekly-insight');
});

test('community catalog schema rejects malformed entries', () => {
    // category 缺省或非法时由 schema 兜底为 other，不再算破损，单独用例覆盖
    const required: Array<keyof InspirationCommunityCaseEntry> = [
        'id',
        'version',
        'kind',
        'title',
        'description',
        'downloadUrl',
        'sha256'
    ];
    for (const field of required) {
        const broken = entry();
        delete (broken as Record<string, unknown>)[field];
        assert.equal(InspirationCommunityCaseEntrySchema.safeParse(broken).success, false, field);
    }
    assert.equal(InspirationCommunityCaseEntrySchema.safeParse({ ...entry(), extra: true }).success, false);
    assert.equal(InspirationCommunityCaseEntrySchema.safeParse({ ...entry(), schemaVersion: 1 }).success, false);
    assert.equal(InspirationCommunityCaseEntrySchema.safeParse(entry({ kind: 'plugin' })).success, false);
    assert.equal(InspirationCommunityCaseEntrySchema.safeParse(entry({ id: 'Bad_Id' })).success, false);
    assert.equal(InspirationCommunityCaseEntrySchema.safeParse(entry({ version: 0 })).success, false);
    assert.equal(InspirationCommunityCaseEntrySchema.safeParse(entry({ version: 1.5 })).success, false);
});

test('community catalog schema defaults missing or unknown categories to other', () => {
    const missing = entry();
    delete (missing as Record<string, unknown>).category;
    assert.equal(InspirationCommunityCaseEntrySchema.parse(missing).category, 'other');

    const unknown = entry();
    (unknown as Record<string, unknown>).category = 'not-a-category';
    assert.equal(InspirationCommunityCaseEntrySchema.parse(unknown).category, 'other');

    for (const category of ['games', 'image', 'video', 'music', '3d-model', 'other'] as const) {
        assert.equal(InspirationCommunityCaseEntrySchema.parse(entry({ category })).category, category);
    }
});

test('community catalog schema defaults missing languages to Chinese only and validates declared ones', () => {
    // 缺省仅支持中文：存量清单条目无需迁移
    assert.deepEqual(InspirationCommunityCaseEntrySchema.parse(ENTRY).languages, ['zh-CN']);
    // 作者可声明多语言并保留声明顺序；未收录的语言码原样保留，不做白名单
    assert.deepEqual(InspirationCommunityCaseEntrySchema.parse(entry({ languages: ['en-US', 'zh-CN'] })).languages, [
        'en-US',
        'zh-CN'
    ]);
    assert.deepEqual(InspirationCommunityCaseEntrySchema.parse(entry({ languages: ['th-TH'] })).languages, ['th-TH']);
    // 声明了但内容非法：空数组 / 重复 / 超过 10 项 / 简式语言码 / 非数组
    assert.equal(InspirationCommunityCaseEntrySchema.safeParse(entry({ languages: [] })).success, false);
    assert.equal(
        InspirationCommunityCaseEntrySchema.safeParse(entry({ languages: ['zh-CN', 'zh-CN'] })).success,
        false
    );
    const eleven = ['zh-CN', 'en-US', 'ja-JP', 'ko-KR', 'fr-FR', 'de-DE', 'es-ES', 'pt-BR', 'ru-RU', 'it-IT', 'th-TH'];
    assert.equal(InspirationCommunityCaseEntrySchema.safeParse(entry({ languages: eleven })).success, false);
    assert.equal(InspirationCommunityCaseEntrySchema.safeParse(entry({ languages: ['en'] })).success, false);
    const nonArray = entry();
    (nonArray as Record<string, unknown>).languages = 'zh-CN';
    assert.equal(InspirationCommunityCaseEntrySchema.safeParse(nonArray).success, false);
});

test('community catalog schema requires lowercase sha256 and a well-formed download url', () => {
    assert.equal(
        InspirationCommunityCaseEntrySchema.safeParse(entry({ sha256: ENTRY.sha256.slice(1) })).success,
        false
    );
    assert.equal(
        InspirationCommunityCaseEntrySchema.safeParse(entry({ sha256: ENTRY.sha256.toUpperCase() })).success,
        false
    );
    assert.equal(InspirationCommunityCaseEntrySchema.safeParse(entry({ sha256: 'g'.repeat(64) })).success, false);
    assert.equal(InspirationCommunityCaseEntrySchema.safeParse(entry({ downloadUrl: 'not a url' })).success, false);
    // 协议合法性（线上强制 https）由加载层负责，schema 只管形状
    assert.equal(
        InspirationCommunityCaseEntrySchema.parse(entry({ downloadUrl: 'http://127.0.0.1:8000/x.zip' })).downloadUrl,
        'http://127.0.0.1:8000/x.zip'
    );
});

test('community catalog document must declare schemaVersion 1 and bounded cases', () => {
    assert.equal(InspirationCommunityCatalogSchema.safeParse({ schemaVersion: 2, cases: [ENTRY] }).success, false);
    assert.equal(
        InspirationCommunityCatalogSchema.safeParse({ schemaVersion: 1, cases: [ENTRY], extra: 1 }).success,
        false
    );
    assert.equal(InspirationCommunityCatalogSchema.safeParse({ schemaVersion: 1, cases: [] }).success, true);
    const many = Array.from({ length: 1001 }, (_, index) => entry({ id: `case-${index}` }));
    assert.equal(InspirationCommunityCatalogSchema.safeParse({ schemaVersion: 1, cases: many }).success, false);
});

// ── 清单解析 ─────────────────────────────────────────────────────────────

test('parser skips broken entries and duplicate ids while keeping usable ones', () => {
    const entries = parseCommunityCatalogDocument(
        documentOf(
            entry({ sha256: 'nothex' }),
            entry({ id: 'meeting-follow-up' }),
            entry({ id: 'meeting-follow-up', title: { 'zh-CN': '重复', 'en-US': 'duplicate' } }),
            entry({
                id: 'landing-page',
                kind: 'template',
                category: 'website',
                downloadUrl: 'http://example.com/x.zip'
            })
        ),
        'fixture',
        { lenient: true }
    );
    assert.deepEqual(
        entries.map((item) => item.id),
        ['meeting-follow-up']
    );
});

test('parser in strict mode reports the first invalid entry', () => {
    assert.throws(() => parseCommunityCatalogDocument(documentOf(entry({ sha256: 'nothex' })), 'fixture'), /entry #1/);
    assert.throws(
        () =>
            parseCommunityCatalogDocument(documentOf(entry({ downloadUrl: 'http://example.com/x.zip' })), 'fixture', {
                lenient: false
            }),
        /https/
    );
});

test('parser rejects documents that are not a version 1 catalog', () => {
    assert.throws(() => parseCommunityCatalogDocument([ENTRY], 'fixture'), /JSON object/);
    assert.throws(() => parseCommunityCatalogDocument({ nope: true }, 'fixture'), /schemaVersion/);
    assert.throws(() => parseCommunityCatalogDocument({ schemaVersion: 1, cases: 'nope' }, 'fixture'), /cases/);
});

// ── 清单加载 ─────────────────────────────────────────────────────────────

test('loads the community catalog from the remote url and reuses it in memory', async () => {
    const { fetchImpl, calls } = makeFetch(documentOf(ENTRY));
    const entries = await loadCommunityCatalog({ fetchImpl });

    assert.deepEqual(calls, [INSPIRATION_COMMUNITY_CATALOG_URL]);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].id, 'weekly-insight');
    assert.equal(entries[0].title['zh-CN'], '让数据变成下一步行动');
    assert.equal(entries[0].description['en-US'], ENTRY.description['en-US']);

    // TTL 内复用内存缓存，不再发请求
    await loadCommunityCatalog({ fetchImpl });
    assert.equal(calls.length, 1);

    // forceRefresh 绕过内存缓存
    await loadCommunityCatalog({ fetchImpl, forceRefresh: true });
    assert.equal(calls.length, 2);

    // 并发调用（刷新 + 普通读取）共用同一次请求
    const [first, second] = await Promise.all([
        loadCommunityCatalog({ fetchImpl, forceRefresh: true }),
        loadCommunityCatalog({ fetchImpl })
    ]);
    assert.equal(calls.length, 3);
    assert.deepEqual(first, second);
});

test('memory ttl expiry triggers a refetch', async () => {
    const { fetchImpl, calls } = makeFetch(documentOf(ENTRY));
    await loadCommunityCatalog({ fetchImpl, memoryTtlMs: 0 });
    await loadCommunityCatalog({ fetchImpl, memoryTtlMs: 0 });
    assert.equal(calls.length, 2);
});

test('returned entries are not aliased to the memory cache', async () => {
    const { fetchImpl } = makeFetch(documentOf(ENTRY));
    const entries = await loadCommunityCatalog({ fetchImpl });
    entries[0].id = 'mutated';
    entries[0].title['zh-CN'] = 'mutated';

    const again = await loadCommunityCatalog({ fetchImpl });
    assert.equal(again[0].id, 'weekly-insight');
    assert.equal(again[0].title['zh-CN'], '让数据变成下一步行动');
});

test('skips broken entries from the remote catalog without losing usable ones', async () => {
    const { fetchImpl } = makeFetch(
        documentOf(
            entry({ sha256: 'nothex' }),
            entry({ id: 'meeting-follow-up' }),
            entry({
                id: 'landing-page',
                kind: 'template',
                category: 'website',
                downloadUrl: 'http://example.com/x.zip'
            })
        )
    );
    const entries = await loadCommunityCatalog({ fetchImpl });
    assert.deepEqual(
        entries.map((item) => item.id),
        ['meeting-follow-up']
    );
});

test('reports the first failure when no remote entry is usable', async () => {
    const { fetchImpl } = makeFetch(documentOf(entry({ sha256: 'nothex' })));
    await assert.rejects(loadCommunityCatalog({ fetchImpl }), /entry #1/);
});

test('rejects malformed remote documents with the source url', async () => {
    const { fetchImpl } = makeFetch({ nope: true });
    await assert.rejects(loadCommunityCatalog({ fetchImpl }), /schemaVersion/);

    const nonJson = (async () => new Response('<html>oops</html>')) as unknown as typeof fetch;
    await assert.rejects(loadCommunityCatalog({ fetchImpl: nonJson }), /community case catalog/);
    await assert.rejects(loadCommunityCatalog({ fetchImpl: makeFetch(ENTRY, 503).fetchImpl }), /503/);
});

test('environment override reads a local file, skips the network and allows http', async () => {
    const dir = await tempDir('opendesk-inspiration-community-');
    try {
        const file = path.join(dir, 'catalog.json');
        await fs.writeFile(
            file,
            JSON.stringify(documentOf(entry({ downloadUrl: 'http://127.0.0.1:8000/weekly-insight-v1.zip' })))
        );
        process.env[INSPIRATION_COMMUNITY_CATALOG_PATH_ENV] = file;
        const { fetchImpl, calls } = makeFetch(documentOf(ENTRY));

        const entries = await loadCommunityCatalog({ fetchImpl });

        assert.equal(calls.length, 0);
        assert.equal(entries[0].downloadUrl, 'http://127.0.0.1:8000/weekly-insight-v1.zip');
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test('environment override reports missing or broken local files', async () => {
    process.env[INSPIRATION_COMMUNITY_CATALOG_PATH_ENV] = path.join(os.tmpdir(), 'not-exist', 'catalog.json');
    await assert.rejects(loadCommunityCatalog(), /catalog\.json/);

    const dir = await tempDir('opendesk-inspiration-community-');
    try {
        const file = path.join(dir, 'catalog.json');
        await fs.writeFile(file, 'not json');
        process.env[INSPIRATION_COMMUNITY_CATALOG_PATH_ENV] = file;
        await assert.rejects(loadCommunityCatalog(), /catalog\.json/);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

// ── 磁盘缓存兜底 ─────────────────────────────────────────────────────────

test('writes the fetched catalog to the cache file without leaving temp files', async () => {
    const dir = await tempDir('opendesk-inspiration-community-cache-');
    try {
        const cacheFile = path.join(dir, 'nested', 'catalog-cache.json');
        await loadCommunityCatalog({ fetchImpl: makeFetch(documentOf(ENTRY)).fetchImpl, cacheFile });

        const cached = JSON.parse(await fs.readFile(cacheFile, 'utf8'));
        assert.deepEqual(
            cached.cases.map((item: InspirationCommunityCaseEntry) => item.id),
            ['weekly-insight']
        );
        assert.deepEqual(await fs.readdir(path.join(dir, 'nested')), ['catalog-cache.json']);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test('falls back to the disk cache when the remote catalog is unreachable', async () => {
    const dir = await tempDir('opendesk-inspiration-community-cache-');
    try {
        const cacheFile = path.join(dir, 'catalog-cache.json');
        await loadCommunityCatalog({ fetchImpl: makeFetch(documentOf(ENTRY)).fetchImpl, cacheFile });
        resetCommunityCatalogCache();

        const entries = await loadCommunityCatalog({ fetchImpl: makeOfflineFetch(), cacheFile });
        assert.deepEqual(
            entries.map((item) => item.id),
            ['weekly-insight']
        );
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test('falls back to the disk cache when the remote catalog is broken', async () => {
    const dir = await tempDir('opendesk-inspiration-community-cache-');
    try {
        const cacheFile = path.join(dir, 'catalog-cache.json');
        await loadCommunityCatalog({ fetchImpl: makeFetch(documentOf(ENTRY)).fetchImpl, cacheFile });
        resetCommunityCatalogCache();

        const entries = await loadCommunityCatalog({ fetchImpl: makeFetch({ nope: true }).fetchImpl, cacheFile });
        assert.deepEqual(
            entries.map((item) => item.id),
            ['weekly-insight']
        );
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test('keeps the original error when there is no usable cache', async () => {
    const dir = await tempDir('opendesk-inspiration-community-cache-');
    try {
        const cacheFile = path.join(dir, 'catalog-cache.json');
        await assert.rejects(loadCommunityCatalog({ fetchImpl: makeOfflineFetch(), cacheFile }), /ENOTFOUND/);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test('keeps the original fetch error when the cache file is corrupted', async () => {
    const dir = await tempDir('opendesk-inspiration-community-cache-');
    try {
        const cacheFile = path.join(dir, 'catalog-cache.json');
        await fs.writeFile(cacheFile, 'not json');
        await assert.rejects(
            loadCommunityCatalog({ fetchImpl: makeFetch(documentOf(ENTRY), 503).fetchImpl, cacheFile }),
            /503/
        );
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test('cache write failures do not break the load', async () => {
    const dir = await tempDir('opendesk-inspiration-community-cache-');
    try {
        // 把目录本身当缓存文件：写入必失败，但本次加载仍然可用
        const entries = await loadCommunityCatalog({
            fetchImpl: makeFetch(documentOf(ENTRY)).fetchImpl,
            cacheFile: dir
        });
        assert.deepEqual(
            entries.map((item) => item.id),
            ['weekly-insight']
        );
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test('does not write the cache for environment overrides', async () => {
    const dir = await tempDir('opendesk-inspiration-community-cache-');
    try {
        const file = path.join(dir, 'catalog.json');
        const cacheFile = path.join(dir, 'catalog-cache.json');
        await fs.writeFile(file, JSON.stringify(documentOf(ENTRY)));
        process.env[INSPIRATION_COMMUNITY_CATALOG_PATH_ENV] = file;

        await loadCommunityCatalog({ cacheFile });

        assert.equal(await fs.readdir(dir).then((names) => names.length === 1 && names[0] === 'catalog.json'), true);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});
