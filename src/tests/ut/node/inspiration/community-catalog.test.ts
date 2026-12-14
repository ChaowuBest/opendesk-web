import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import {
    InspirationCommunityCaseCardSchema,
    InspirationCommunityCaseEntrySchema,
    InspirationCommunityCatalogSchema,
    localizeInspirationText,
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
 * - schema 对齐归档基线 catalog.json（id/version/title/description/category/languages/downloadUrl/sha256），
 *   可选 thumbnailUrl；
 * - 加载策略与测评集清单一致：内存缓存 + 并发去重、单条容错、断网回退磁盘缓存、
 *   线上强制 https、OPENDESK_INSPIRATION_COMMUNITY_CATALOG 指向本地文件时跳过网络。
 */

const ENTRY: InspirationCommunityCaseEntry = {
    id: 'weekly-insight',
    version: 1,
    title: { 'zh-CN': '让数据变成下一步行动', 'en-US': 'Turn your data into a next step' },
    description: {
        'zh-CN': '把一份 CSV 变成清晰的经营周报，发现增长来源、风险和下一步行动。',
        'en-US': 'Turn a CSV into a clear weekly business report with growth drivers, risks, and next steps.'
    },
    category: 'analysis',
    languages: ['zh-CN'],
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

/** 网关限流响应：Retry-After 为 0，测试不必真的等待退避 */
function rateLimitedResponse(body = 'Threshold: 50 times per user per Minute.'): Response {
    return new Response(body, { status: 429, headers: { 'retry-after': '0' } });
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
        documentOf(ENTRY, entry({ id: 'landing-page', version: 1, category: 'website' }))
    );
    assert.equal(parsed.cases.length, 2);
    assert.equal(InspirationCommunityCaseEntrySchema.parse(ENTRY).id, 'weekly-insight');
});

test('community catalog schema accepts an optional thumbnail url', () => {
    assert.equal(InspirationCommunityCaseEntrySchema.safeParse(entry({ thumbnailUrl: undefined })).success, true);
    assert.equal(
        InspirationCommunityCaseEntrySchema.parse(entry({ thumbnailUrl: ' thumbnails/a.png ' })).thumbnailUrl,
        'thumbnails/a.png'
    );
    for (const thumbnailUrl of ['', '   ', 42, 'x'.repeat(2001)]) {
        assert.equal(InspirationCommunityCaseEntrySchema.safeParse({ ...entry(), thumbnailUrl }).success, false);
    }
});

test('community catalog cards add an optional inline thumbnail to the entry', () => {
    const thumbnail = 'data:image/png;base64,iVBORw0KGgo=';
    assert.equal(InspirationCommunityCaseCardSchema.parse({ ...ENTRY, thumbnail }).thumbnail, thumbnail);
    // 拿不到缩略图的条目不带该字段，由渲染层显示默认图标
    assert.equal('thumbnail' in InspirationCommunityCaseCardSchema.parse(ENTRY), false);
    // 缩略图随清单数据发给渲染层，体积有上限，避免单张图拖垮整页
    assert.equal(
        InspirationCommunityCaseCardSchema.safeParse({
            ...ENTRY,
            thumbnail: `data:image/png;base64,${'A'.repeat(1_500_000)}`
        }).success,
        false
    );
    // 缩略图由主进程补上，清单条目本身不能自带
    assert.equal(InspirationCommunityCaseEntrySchema.safeParse({ ...ENTRY, thumbnail }).success, false);
});

test('community catalog schema rejects malformed entries', () => {
    // category / languages 缺省或非法时由 schema 兜底，不再算破损，单独用例覆盖
    const required: Array<keyof InspirationCommunityCaseEntry> = [
        'id',
        'version',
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
    // 旧格式的 kind 已移除
    assert.equal(InspirationCommunityCaseEntrySchema.safeParse({ ...entry(), kind: 'recipe' }).success, false);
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
    const undeclared = entry();
    delete (undeclared as Record<string, unknown>).languages;
    // 缺省仅支持中文：存量清单条目无需迁移
    assert.deepEqual(InspirationCommunityCaseEntrySchema.parse(undeclared).languages, ['zh-CN']);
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
    assert.equal(InspirationCommunityCatalogSchema.safeParse(documentOf(ENTRY, entry())).success, false);
    const many = Array.from({ length: 1001 }, (_, index) => entry({ id: `case-${index}` }));
    assert.equal(InspirationCommunityCatalogSchema.safeParse({ schemaVersion: 1, cases: many }).success, false);
});

// ── 清单解析 ─────────────────────────────────────────────────────────────

test('parser skips broken entries and duplicate ids while keeping usable ones', () => {
    const entries = parseCommunityCatalogDocument(
        documentOf(
            entry({ sha256: 'nothex' }),
            entry({ id: 'meeting-follow-up' }),
            entry({ id: 'meeting-follow-up' }),
            entry({ id: 'landing-page', category: 'website', downloadUrl: 'http://example.com/landing.zip' })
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
            parseCommunityCatalogDocument(
                documentOf(entry({ downloadUrl: 'http://example.com/landing.zip' })),
                'fixture'
            ),
        /https/
    );
    assert.throws(
        () => parseCommunityCatalogDocument(documentOf(ENTRY, entry()), 'fixture'),
        /duplicate case id weekly-insight/
    );
});

test('parser allows insecure download urls only for local catalogs', () => {
    const insecure = documentOf(entry({ downloadUrl: 'http://example.com/landing.zip' }));
    assert.deepEqual(
        parseCommunityCatalogDocument(insecure, 'fixture', { lenient: true, allowInsecureDownloadUrl: true }).map(
            (item) => item.id
        ),
        ['weekly-insight']
    );
    // 线上清单必须走 https：明文下载地址在容错模式下被跳过；一条都不剩时整份清单按坏处理
    assert.throws(() => parseCommunityCatalogDocument(insecure, 'fixture', { lenient: true }), /https/);
});

test('parser rejects documents that are not a version 1 catalog', () => {
    assert.throws(() => parseCommunityCatalogDocument([ENTRY], 'fixture'), /JSON object/);
    assert.throws(() => parseCommunityCatalogDocument({ nope: true }, 'fixture'), /schemaVersion/);
    assert.throws(() => parseCommunityCatalogDocument({ schemaVersion: 1, cases: 'nope' }, 'fixture'), /cases/);
});

// ── 清单加载 ─────────────────────────────────────────────────────────────

test('loads the community catalog from the remote url and reuses it in memory', async () => {
    const { fetchImpl, calls } = makeFetch(documentOf(ENTRY));
    const cards = await loadCommunityCatalog({ fetchImpl });

    assert.deepEqual(calls, [INSPIRATION_COMMUNITY_CATALOG_URL]);
    assert.equal(cards.length, 1);
    assert.equal(cards[0].id, 'weekly-insight');
    assert.equal(cards[0].version, 1);
    assert.equal(localizeInspirationText(cards[0].title, ['zh-CN'], 'zh-CN'), '让数据变成下一步行动');
    assert.equal(
        localizeInspirationText(cards[0].description, ['zh-CN'], 'en-US'),
        'Turn a CSV into a clear weekly business report with growth drivers, risks, and next steps.'
    );
    // 没有声明缩略图的条目不带 thumbnail 字段
    assert.equal('thumbnail' in cards[0], false);

    // TTL 内复用内存缓存，不再发请求
    await loadCommunityCatalog({ fetchImpl });
    assert.equal(calls.length, 1);

    // forceRefresh 绕过内存缓存
    await loadCommunityCatalog({ fetchImpl, forceRefresh: true });
    assert.equal(calls.length, 2);

    // 并发调用（手动刷新 + 普通读取）共用同一次在途请求
    await Promise.all([loadCommunityCatalog({ fetchImpl, forceRefresh: true }), loadCommunityCatalog({ fetchImpl })]);
    assert.equal(calls.length, 3);
});

test('memory ttl expiry triggers a refetch', async () => {
    const { fetchImpl, calls } = makeFetch(documentOf(ENTRY));
    await loadCommunityCatalog({ fetchImpl, memoryTtlMs: 0 });
    assert.equal(calls.length, 1);
    await loadCommunityCatalog({ fetchImpl, memoryTtlMs: 0 });
    assert.equal(calls.length, 2);
});

test('returned cards are not aliased to the memory cache', async () => {
    const { fetchImpl } = makeFetch(documentOf(ENTRY));
    const cards = await loadCommunityCatalog({ fetchImpl });
    cards[0].id = 'mutated';
    (cards[0].title as Record<string, string>)['zh-CN'] = 'mutated';

    const again = await loadCommunityCatalog({ fetchImpl });
    assert.equal(again[0].id, 'weekly-insight');
    assert.equal(localizeInspirationText(again[0].title, ['zh-CN'], 'zh-CN'), '让数据变成下一步行动');
});

test('skips broken entries from the remote catalog without losing usable ones', async () => {
    const { fetchImpl } = makeFetch(
        documentOf(
            entry({ sha256: 'nothex' }),
            entry({ id: 'meeting-follow-up' }),
            entry({ id: 'landing-page', category: 'website', downloadUrl: 'http://example.com/landing.zip' })
        )
    );
    const cards = await loadCommunityCatalog({ fetchImpl });
    assert.deepEqual(
        cards.map((item) => item.id),
        ['meeting-follow-up']
    );
});

test('falls back to the disk cache when the catalog cannot be fetched', async () => {
    const root = await tempDir('opendesk-inspiration-community-cache-');
    const cacheFile = path.join(root, 'catalog-cache.json');
    try {
        const good = makeFetch(documentOf(ENTRY));
        await loadCommunityCatalog({ fetchImpl: good.fetchImpl, cacheFile });
        const written = JSON.parse(await fs.readFile(cacheFile, 'utf8'));
        assert.deepEqual(written, documentOf(ENTRY));

        const offline = await loadCommunityCatalog({ fetchImpl: makeOfflineFetch(), cacheFile });
        assert.deepEqual(
            offline.map((item) => item.id),
            ['weekly-insight']
        );
        // 既没有网络也没有缓存时报告原始失败
        const bareRoot = await tempDir('opendesk-inspiration-community-empty-');
        try {
            await assert.rejects(
                loadCommunityCatalog({ fetchImpl: makeOfflineFetch(), cacheFile: path.join(bareRoot, 'none.json') }),
                /Failed to fetch community case catalog from .*ENOTFOUND/
            );
        } finally {
            await fs.rm(bareRoot, { recursive: true, force: true });
        }
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('rejects malformed remote documents with the source url', async () => {
    const broken = makeFetch({ nope: true }, 500);
    await assert.rejects(loadCommunityCatalog({ fetchImpl: broken.fetchImpl }), /HTTP 500/);
    const wrongVersion = makeFetch({ nope: true });
    await assert.rejects(loadCommunityCatalog({ fetchImpl: wrongVersion.fetchImpl }), /schemaVersion 1/);
    const allBroken = makeFetch(documentOf(entry({ sha256: 'nothex' })));
    await assert.rejects(loadCommunityCatalog({ fetchImpl: allBroken.fetchImpl }), /entry #1/);
});

// ── 本地调试覆盖 ─────────────────────────────────────────────────────────

test('environment override loads a local catalog without touching the network', async () => {
    const root = await tempDir('opendesk-inspiration-community-local-');
    try {
        const localPath = path.join(root, 'catalog.json');
        await fs.writeFile(
            localPath,
            JSON.stringify(
                documentOf(
                    entry({ id: 'local-note', downloadUrl: 'http://127.0.0.1:8000/local-note.zip' }),
                    entry({ sha256: 'nothex' })
                )
            )
        );
        process.env[INSPIRATION_COMMUNITY_CATALOG_PATH_ENV] = localPath;

        // 本地清单允许明文下载地址，坏条目照常跳过；全程不发网络请求
        const cards = await loadCommunityCatalog({ fetchImpl: makeOfflineFetch() });
        assert.deepEqual(
            cards.map((card) => card.id),
            ['local-note']
        );
        assert.equal(cards[0].downloadUrl, 'http://127.0.0.1:8000/local-note.zip');
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('environment override reports unreadable or malformed local catalogs', async () => {
    const root = await tempDir('opendesk-inspiration-community-local-');
    try {
        process.env[INSPIRATION_COMMUNITY_CATALOG_PATH_ENV] = path.join(root, 'missing.json');
        await assert.rejects(loadCommunityCatalog(), /Failed to read community case catalog file/);

        process.env[INSPIRATION_COMMUNITY_CATALOG_PATH_ENV] = path.join(root, 'catalog.json');
        await fs.writeFile(path.join(root, 'catalog.json'), '{ nope');
        await assert.rejects(loadCommunityCatalog(), /Failed to read community case catalog file/);

        await fs.writeFile(path.join(root, 'catalog.json'), JSON.stringify({ schemaVersion: 2, cases: [] }));
        await assert.rejects(loadCommunityCatalog(), /schemaVersion 1/);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

// ── 限流退避 ─────────────────────────────────────────────────────────────

test('retries rate-limited catalog fetches before succeeding', async () => {
    let attempt = 0;
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
        calls.push(String(input));
        attempt += 1;
        return attempt === 1 ? rateLimitedResponse() : jsonResponse(documentOf(ENTRY));
    }) as unknown as typeof fetch;

    const cards = await loadCommunityCatalog({ fetchImpl });
    assert.deepEqual(
        cards.map((card) => card.id),
        ['weekly-insight']
    );
    assert.deepEqual(calls, [INSPIRATION_COMMUNITY_CATALOG_URL, INSPIRATION_COMMUNITY_CATALOG_URL]);
});

test('catalog fetch retries at most twice while rate limited', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
        calls += 1;
        return rateLimitedResponse();
    }) as unknown as typeof fetch;

    await assert.rejects(loadCommunityCatalog({ fetchImpl }), /rate limited: minute/);
    assert.equal(calls, 3);
});

test('hour-level quota gives up immediately and falls back to the disk cache', async () => {
    const root = await tempDir('opendesk-inspiration-community-cache-');
    const cacheFile = path.join(root, 'catalog-cache.json');
    try {
        const good = makeFetch(documentOf(ENTRY));
        await loadCommunityCatalog({ fetchImpl: good.fetchImpl, cacheFile });
        resetCommunityCatalogCache();

        let calls = 0;
        const limited = (async () => {
            calls += 1;
            return rateLimitedResponse('Threshold: 100000 times per user per Hour.');
        }) as unknown as typeof fetch;
        const cards = await loadCommunityCatalog({ fetchImpl: limited, cacheFile });
        // 小时级配额等几秒也恢复不了：不重试，直接退回上次成功拉到的清单
        assert.equal(calls, 1);
        assert.deepEqual(
            cards.map((card) => card.id),
            ['weekly-insight']
        );

        resetCommunityCatalogCache();
        await assert.rejects(loadCommunityCatalog({ fetchImpl: limited }), /rate limited: hour/);
        assert.equal(calls, 2);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('GitHub style quota exhaustion is retried like a 429', async () => {
    let attempt = 0;
    const fetchImpl = (async () => {
        attempt += 1;
        if (attempt === 1) {
            return new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
                status: 403,
                headers: {
                    'content-type': 'application/json',
                    'x-ratelimit-remaining': '0',
                    'x-ratelimit-reset': String(Math.floor(Date.now() / 1000))
                }
            });
        }
        return jsonResponse(documentOf(ENTRY));
    }) as unknown as typeof fetch;

    const cards = await loadCommunityCatalog({ fetchImpl });
    assert.equal(cards[0].id, 'weekly-insight');
    assert.equal(attempt, 2);
});
