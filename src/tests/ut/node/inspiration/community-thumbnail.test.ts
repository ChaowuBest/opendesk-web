import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, test } from 'node:test';
import {
    INSPIRATION_COMMUNITY_CATALOG_PATH_ENV,
    loadCommunityCatalog,
    resetCommunityCatalogCache,
    resolveInspirationThumbnailUrl
} from '../../../../main/applications/inspiration/community.js';

/**
 * 社区案例卡片的缩略图：主进程下载清单里的 thumbnailUrl 并内联为 data URL。
 * - 相对地址按清单地址解析；非 http(s) 与解析不了的值按未声明处理；
 * - 内存缓存 + 磁盘缓存（清单缓存文件旁的 catalog-thumbnails/，24 小时内直接复用，
 *   过期后重新下载，下载失败沿用旧图）；
 * - 并发不超过 3，单张不超过 512 KB，仅接受 png/jpeg/webp/gif；
 * - 拿不到缩略图的卡片不带 thumbnail 字段，由渲染层显示默认图标。
 */

const CATALOG_URL = 'https://gitcode.example.com/releases/download/inspiration/catalog.json';

function entry(id: string, thumbnailUrl?: string): Record<string, unknown> {
    return {
        id,
        version: 1,
        title: { 'zh-CN': `案例 ${id}` },
        description: { 'zh-CN': '社区灵感案例。' },
        category: 'productivity',
        thumbnailUrl,
        downloadUrl: `https://gitcode.example.com/releases/download/inspiration/${id}.zip`,
        sha256: 'a'.repeat(64)
    };
}

function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' }
    });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface ImageBehavior {
    status?: number;
    contentType?: string;
    bytes?: Buffer;
    delayMs?: number;
    offline?: boolean;
}

/**
 * 可编排的 fetch 桩：清单请求返回给定条目，图片请求按路径后缀（slow / big / html / broken …）给出不同行为。
 * 记录图片请求的并发峰值，用来断言并发上限。
 */
function makeFetch(
    cases: Record<string, unknown>[],
    behaviorFor: (name: string) => ImageBehavior = () => ({})
): { fetchImpl: typeof fetch; imageCalls: string[]; maxActive: () => number } {
    const imageCalls: string[] = [];
    let active = 0;
    let maxActive = 0;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === CATALOG_URL) return jsonResponse({ schemaVersion: 1, cases });
        const name = path.posix.basename(new URL(url).pathname);
        imageCalls.push(name);
        const behavior = behaviorFor(name);
        active += 1;
        maxActive = Math.max(maxActive, active);
        try {
            if (behavior.delayMs) {
                await new Promise<void>((resolve, reject) => {
                    const timer = setTimeout(resolve, behavior.delayMs);
                    init?.signal?.addEventListener('abort', () => {
                        clearTimeout(timer);
                        reject(new DOMException('The operation was aborted', 'AbortError'));
                    });
                });
            }
            if (behavior.offline) throw new TypeError('fetch failed');
            const status = behavior.status ?? 200;
            if (status >= 400) return new Response('unavailable', { status });
            return new Response(new Uint8Array(behavior.bytes ?? Buffer.from('png-bytes')), {
                headers: { 'content-type': behavior.contentType ?? 'image/png' }
            });
        } finally {
            active -= 1;
        }
    }) as unknown as typeof fetch;
    return { fetchImpl, imageCalls, maxActive: () => maxActive };
}

function thumbnailFile(cacheFile: string | undefined, directory: string | undefined, url: string): string {
    const base = directory ?? path.join(path.dirname(cacheFile!), 'catalog-thumbnails');
    return path.join(base, `${createHash('sha256').update(url).digest('hex')}.json`);
}

const roots: string[] = [];
const originalEnv = process.env[INSPIRATION_COMMUNITY_CATALOG_PATH_ENV];

async function tempDir(): Promise<string> {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'opendesk-inspiration-thumbnail-'));
    roots.push(root);
    return root;
}

beforeEach(() => {
    resetCommunityCatalogCache();
    delete process.env[INSPIRATION_COMMUNITY_CATALOG_PATH_ENV];
});

afterEach(() => {
    resetCommunityCatalogCache();
    if (originalEnv === undefined) delete process.env[INSPIRATION_COMMUNITY_CATALOG_PATH_ENV];
    else process.env[INSPIRATION_COMMUNITY_CATALOG_PATH_ENV] = originalEnv;
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

// ── 地址解析 ─────────────────────────────────────────────────────────────

test('resolveInspirationThumbnailUrl accepts absolute and catalog-relative http(s) urls', () => {
    assert.equal(
        resolveInspirationThumbnailUrl('https://cdn.example.com/a.png', CATALOG_URL),
        'https://cdn.example.com/a.png'
    );
    assert.equal(
        resolveInspirationThumbnailUrl('thumbnails/a.png', CATALOG_URL),
        'https://gitcode.example.com/releases/download/inspiration/thumbnails/a.png'
    );
    assert.equal(resolveInspirationThumbnailUrl('/root/a.png', CATALOG_URL), 'https://gitcode.example.com/root/a.png');
    // 未声明、非 http(s) 协议与无法解析的值一律按没有缩略图处理
    for (const invalid of [
        undefined,
        '',
        'javascript:alert(1)',
        'data:image/png;base64,AAAA',
        'file:///C:/a.png',
        'http://'
    ]) {
        assert.equal(resolveInspirationThumbnailUrl(invalid, CATALOG_URL), null, String(invalid));
    }
});

// ── 下载与内联 ───────────────────────────────────────────────────────────

test('cards carry downloaded thumbnails as data urls while entries without one stay plain', async () => {
    const { fetchImpl, imageCalls } = makeFetch([
        entry('a', 'thumbnails/a.png'),
        entry('b', 'https://cdn.example.com/b.jpg'),
        entry('c')
    ]);

    const cards = await loadCommunityCatalog({ fetchImpl, catalogUrl: CATALOG_URL });

    assert.deepEqual(imageCalls, ['a.png', 'b.jpg']);
    assert.equal(cards[0].thumbnail, 'data:image/png;base64,' + Buffer.from('png-bytes').toString('base64'));
    assert.equal(cards[1].thumbnail, 'data:image/png;base64,' + Buffer.from('png-bytes').toString('base64'));
    assert.equal('thumbnail' in cards[2], false);
    assert.equal(cards[2].thumbnail, undefined);
});

test('content type parameters are tolerated and non-image responses are rejected', async () => {
    const { fetchImpl } = makeFetch(
        [entry('a', 'thumbnails/a.png'), entry('b', 'thumbnails/b.png'), entry('c', 'thumbnails/c.png')],
        (name) => {
            if (name === 'a.png') return { contentType: 'image/webp; charset=utf-8' };
            if (name === 'b.png') return { contentType: 'text/html' };
            return { contentType: 'application/octet-stream' };
        }
    );

    const cards = await loadCommunityCatalog({ fetchImpl, catalogUrl: CATALOG_URL });

    assert.equal(cards[0].thumbnail, 'data:image/webp;base64,' + Buffer.from('png-bytes').toString('base64'));
    // html 与二进制流不是可内联的图片类型：卡片不带缩略图
    assert.equal('thumbnail' in cards[1], false);
    assert.equal('thumbnail' in cards[2], false);
});

test('thumbnails larger than 512 KB and empty responses are dropped', async () => {
    const { fetchImpl } = makeFetch(
        [entry('a', 'thumbnails/limit.png'), entry('b', 'thumbnails/big.png'), entry('c', 'thumbnails/empty.png')],
        (name) => {
            if (name === 'limit.png') return { bytes: Buffer.alloc(512 * 1024, 1) };
            if (name === 'big.png') return { bytes: Buffer.alloc(512 * 1024 + 1, 1) };
            return { bytes: Buffer.alloc(0) };
        }
    );

    const cards = await loadCommunityCatalog({ fetchImpl, catalogUrl: CATALOG_URL });

    assert.ok(cards[0].thumbnail);
    assert.equal('thumbnail' in cards[1], false);
    assert.equal('thumbnail' in cards[2], false);
});

test('failed thumbnail downloads leave the card without a thumbnail', async () => {
    const { fetchImpl } = makeFetch(
        [entry('a', 'thumbnails/http.png'), entry('b', 'thumbnails/offline.png'), entry('c', 'thumbnails/slow.png')],
        (name) => {
            if (name === 'http.png') return { status: 500 };
            if (name === 'offline.png') return { offline: true };
            return { delayMs: 2000 };
        }
    );

    const cards = await loadCommunityCatalog({ fetchImpl, catalogUrl: CATALOG_URL, thumbnailTimeoutMs: 100 });

    assert.equal(cards.length, 3);
    assert.equal(
        cards.every((card) => !('thumbnail' in card)),
        true
    );
});

test('thumbnail downloads are limited to three concurrent requests', async () => {
    const cases = Array.from({ length: 7 }, (_, index) => entry(`case-${index}`, `thumbnails/case-${index}.png`));
    const { fetchImpl, imageCalls, maxActive } = makeFetch(cases, () => ({ delayMs: 40 }));

    const cards = await loadCommunityCatalog({ fetchImpl, catalogUrl: CATALOG_URL });

    assert.equal(imageCalls.length, 7);
    assert.equal(maxActive(), 3);
    assert.equal(cards.filter((card) => card.thumbnail).length, 7);
});

// ── 缓存 ─────────────────────────────────────────────────────────────────

test('downloaded thumbnails are reused from memory, even across a forced catalog refresh', async () => {
    const { fetchImpl, imageCalls } = makeFetch([
        entry('a', 'thumbnails/a.png'),
        entry('b', 'https://cdn.example.com/b.png')
    ]);

    await loadCommunityCatalog({ fetchImpl, catalogUrl: CATALOG_URL });
    await loadCommunityCatalog({ fetchImpl, catalogUrl: CATALOG_URL });
    await loadCommunityCatalog({ fetchImpl, catalogUrl: CATALOG_URL, forceRefresh: true });

    // 第二次读取命中清单内存缓存，强制刷新会重新拉清单；三种情况下图片都只下载一次
    assert.deepEqual(imageCalls, ['a.png', 'b.png']);
});

test('thumbnails are cached on disk next to the catalog cache file and survive a restart', async () => {
    const root = await tempDir();
    const cacheFile = path.join(root, 'catalog-cache.json');
    const first = makeFetch([entry('a', 'thumbnails/a.png')]);
    const [card] = await loadCommunityCatalog({ fetchImpl: first.fetchImpl, catalogUrl: CATALOG_URL, cacheFile });
    assert.ok(card.thumbnail);

    const file = thumbnailFile(
        cacheFile,
        undefined,
        'https://gitcode.example.com/releases/download/inspiration/thumbnails/a.png'
    );
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { dataUrl: card.thumbnail });

    // 进程重启后内存缓存为空：命中磁盘缓存，即使清单被强制刷新也不再请求图片
    resetCommunityCatalogCache();
    const second = makeFetch([entry('a', 'thumbnails/a.png')]);
    const [cached] = await loadCommunityCatalog({
        fetchImpl: second.fetchImpl,
        catalogUrl: CATALOG_URL,
        cacheFile,
        forceRefresh: true
    });
    assert.equal(cached.thumbnail, card.thumbnail);
    assert.deepEqual(second.imageCalls, []);
});

test('a stale disk cache is refreshed and kept as a fallback when the refresh fails', async () => {
    const root = await tempDir();
    const cacheFile = path.join(root, 'catalog-cache.json');
    const url = 'https://gitcode.example.com/releases/download/inspiration/thumbnails/a.png';
    const first = makeFetch([entry('a', 'thumbnails/a.png')], () => ({ bytes: Buffer.from('first') }));
    await loadCommunityCatalog({ fetchImpl: first.fetchImpl, catalogUrl: CATALOG_URL, cacheFile });
    const file = thumbnailFile(cacheFile, undefined, url);

    // 缓存超过 24 小时：重新下载并覆盖磁盘缓存
    const stale = new Date(Date.now() - 25 * 60 * 60 * 1000);
    fs.utimesSync(file, stale, stale);
    resetCommunityCatalogCache();
    const refreshed = makeFetch([entry('a', 'thumbnails/a.png')], () => ({ bytes: Buffer.from('renewed') }));
    const [fresh] = await loadCommunityCatalog({ fetchImpl: refreshed.fetchImpl, catalogUrl: CATALOG_URL, cacheFile });
    assert.equal(fresh.thumbnail, 'data:image/png;base64,' + Buffer.from('renewed').toString('base64'));
    assert.deepEqual(refreshed.imageCalls, ['a.png']);

    // 过期且重新下载失败：沿用旧图，不让卡片突然缺图
    fs.utimesSync(file, stale, stale);
    resetCommunityCatalogCache();
    const broken = makeFetch([entry('a', 'thumbnails/a.png')], () => ({ status: 503 }));
    const [fallback] = await loadCommunityCatalog({ fetchImpl: broken.fetchImpl, catalogUrl: CATALOG_URL, cacheFile });
    assert.equal(fallback.thumbnail, fresh.thumbnail);
    assert.deepEqual(broken.imageCalls, ['a.png']);
});

test('a corrupted disk cache entry is ignored and the thumbnail is downloaded again', async () => {
    const root = await tempDir();
    const cacheFile = path.join(root, 'catalog-cache.json');
    const file = thumbnailFile(
        cacheFile,
        undefined,
        'https://gitcode.example.com/releases/download/inspiration/thumbnails/a.png'
    );
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'not json');
    const { fetchImpl, imageCalls } = makeFetch([entry('a', ' thumbnails/a.png ')]);

    const [card] = await loadCommunityCatalog({ fetchImpl, catalogUrl: CATALOG_URL, cacheFile });

    assert.ok(card.thumbnail);
    assert.deepEqual(imageCalls, ['a.png']);
});

test('thumbnailCacheDirectory overrides the default cache location', async () => {
    const root = await tempDir();
    const directory = path.join(root, 'thumbs');
    const { fetchImpl } = makeFetch([entry('a', 'thumbnails/a.png')]);

    const [card] = await loadCommunityCatalog({
        fetchImpl,
        catalogUrl: CATALOG_URL,
        thumbnailCacheDirectory: directory
    });

    assert.ok(card.thumbnail);
    assert.equal(fs.readdirSync(directory).length, 1);
    // 没有清单缓存文件时缺省不落盘，只有显式指定目录才会写磁盘缓存
    assert.deepEqual(fs.readdirSync(root), ['thumbs']);
});

test('the local debug catalog only resolves absolute thumbnail urls', async () => {
    const root = await tempDir();
    const localCatalog = path.join(root, 'catalog.json');
    fs.writeFileSync(
        localCatalog,
        JSON.stringify({
            schemaVersion: 1,
            cases: [entry('a', 'thumbnails/a.png'), entry('b', 'https://cdn.example.com/b.png')]
        })
    );
    process.env[INSPIRATION_COMMUNITY_CATALOG_PATH_ENV] = localCatalog;
    const { fetchImpl, imageCalls } = makeFetch([]);

    const cards = await loadCommunityCatalog({ fetchImpl });

    // 本地清单没有网络基址：相对路径无法解析；绝对地址照常下载
    assert.equal('thumbnail' in cards[0], false);
    assert.ok(cards[1].thumbnail);
    assert.deepEqual(imageCalls, ['b.png']);
});
