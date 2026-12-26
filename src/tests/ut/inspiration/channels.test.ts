import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setRuntimeLocale } from '../../../locale/index.js';
import {
    customCommunityChannelCacheFile,
    loadCommunityCatalog,
    pluginCommunityChannelCacheFile,
    prunePluginCommunityChannelCaches,
    resetCommunityCatalogCache
} from '../../../main/applications/inspiration/community.js';
import {
    assertInspirationChannelNameAvailable,
    assertInspirationChannelUrlAvailable,
    fetchInspirationChannelCatalog,
    INSPIRATION_COMMUNITY_CATALOG_URL,
    MAX_INSPIRATION_CHANNELS,
    normalizeInspirationChannelName,
    normalizeInspirationChannelUrl,
    normalizeInspirationChannels,
    OFFICIAL_INSPIRATION_CHANNEL_ID
} from '../../../main/applications/inspiration/channels.js';

// 断言的是 zh-CN 文案：CI 机器多为英文系统，探测出的 locale 是 en-US，
// 固定运行时语言让测试与宿主环境解耦
beforeAll(() => setRuntimeLocale('zh-CN'));
afterAll(() => setRuntimeLocale(null));

/**
 * 灵感社区来源（渠道）的归一化与校验。
 *
 * 关键约定：
 * - 官方灵感社区永远排第一，地址取自常量（GitCode 归档 catalog.json），用户只能启停；
 * - 自定义来源缺 id / 缺地址的直接丢弃，id 重复保留先出现的；
 * - 新增/编辑来源时严格解析清单（任何一条写坏都要报错），避免存下不可用的来源。
 */

function entry(overrides: Record<string, unknown> = {}) {
    return {
        id: 'hello-case',
        version: 1,
        title: { 'zh-CN': '示例案例', 'en-US': 'Sample case' },
        description: { 'zh-CN': '示例描述', 'en-US': 'Sample description' },
        category: 'analysis',
        languages: ['zh-CN'],
        downloadUrl: 'https://example.com/hello-case-1.zip',
        sha256: 'a'.repeat(64),
        ...overrides
    };
}

function jsonResponse(body: unknown, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
    } as unknown as Response;
}

describe('normalizeInspirationChannels', () => {
    test('always puts the official channel first and enabled by default', () => {
        const channels = normalizeInspirationChannels(undefined);

        expect(channels).toHaveLength(1);
        expect(channels[0]).toMatchObject({
            id: OFFICIAL_INSPIRATION_CHANNEL_ID,
            name: '',
            url: INSPIRATION_COMMUNITY_CATALOG_URL,
            isEnabled: true
        });
    });

    test('keeps custom channels after the official one, in configured order', () => {
        const channels = normalizeInspirationChannels([
            { id: 'a', name: 'Alpha', url: 'https://alpha.example.com/catalog.json', isEnabled: true },
            { id: 'b', name: 'Beta', url: 'https://beta.example.com/catalog.json', isEnabled: false }
        ]);

        expect(channels.map((channel) => channel.id)).toEqual([OFFICIAL_INSPIRATION_CHANNEL_ID, 'a', 'b']);
        expect(channels[2].isEnabled).toBe(false);
    });

    test('drops channels without id or url and dedupes ids', () => {
        const channels = normalizeInspirationChannels([
            { id: 'a', name: 'Alpha', url: 'https://alpha.example.com/catalog.json' },
            { id: 'a', name: 'Alpha again', url: 'https://alpha2.example.com/catalog.json' },
            { id: 'no-url', name: 'Broken' },
            { name: 'no-id', url: 'https://example.com/catalog.json' }
        ]);

        expect(channels.map((channel) => channel.id)).toEqual([OFFICIAL_INSPIRATION_CHANNEL_ID, 'a']);
        expect(channels[1].name).toBe('Alpha');
    });

    test('honours a disabled official channel but keeps the constant url', () => {
        const channels = normalizeInspirationChannels([
            { id: OFFICIAL_INSPIRATION_CHANNEL_ID, url: 'https://stale.example.com/catalog.json', isEnabled: false }
        ]);

        expect(channels[0]).toMatchObject({ isEnabled: false, url: INSPIRATION_COMMUNITY_CATALOG_URL });
    });
});

describe('channel name / url validation', () => {
    test('normalizes a valid name and url', () => {
        expect(normalizeInspirationChannelName('  社区精选  ')).toBe('社区精选');
        expect(normalizeInspirationChannelUrl('https://example.com/inspiration/catalog.json')).toBe(
            'https://example.com/inspiration/catalog.json'
        );
    });

    test('rejects empty / overlong names and non-http urls', () => {
        expect(() => normalizeInspirationChannelName('   ')).toThrow(/请填写灵感社区名称/);
        expect(() => normalizeInspirationChannelName('x'.repeat(81))).toThrow(/80/);
        expect(() => normalizeInspirationChannelUrl('')).toThrow(/请填写灵感社区清单地址/);
        expect(() => normalizeInspirationChannelUrl('file:///etc/passwd')).toThrow(/不合法/);
        expect(() => normalizeInspirationChannelUrl('not-a-url')).toThrow(/不合法/);
    });

    test('blocks duplicate names and urls, skipping the edited channel', () => {
        const channels = normalizeInspirationChannels([
            { id: 'a', name: 'Alpha', url: 'https://alpha.example.com/catalog.json' }
        ]);

        expect(() => assertInspirationChannelNameAvailable(channels, 'alpha', '官方灵感社区')).toThrow(/已被使用/);
        expect(() => assertInspirationChannelNameAvailable(channels, '官方灵感社区', '官方灵感社区')).toThrow(
            /已被使用/
        );
        expect(() => assertInspirationChannelNameAvailable(channels, 'Alpha', '官方灵感社区', 'a')).not.toThrow();

        expect(() => assertInspirationChannelUrlAvailable(channels, 'https://alpha.example.com/catalog.json')).toThrow(
            /已被其它灵感社区使用/
        );
        expect(() =>
            assertInspirationChannelUrlAvailable(channels, 'https://alpha.example.com/catalog.json', 'a')
        ).not.toThrow();
    });

    test('exposes the documented custom channel limit', () => {
        expect(MAX_INSPIRATION_CHANNELS).toBeGreaterThan(0);
    });
});

describe('fetchInspirationChannelCatalog', () => {
    test('returns the parsed entries of a reachable catalog', async () => {
        const fetchImpl = jest.fn(async () =>
            jsonResponse({ schemaVersion: 1, cases: [entry(), entry({ id: 'second' })] })
        );

        const entries = await fetchInspirationChannelCatalog('https://example.com/catalog.json', {
            fetchImpl: fetchImpl as unknown as typeof fetch
        });

        expect(entries.map((item) => item.id)).toEqual(['hello-case', 'second']);
    });

    test('rejects a catalog with a broken entry', async () => {
        const fetchImpl = jest.fn(async () =>
            jsonResponse({ schemaVersion: 1, cases: [entry(), entry({ id: 'broken', downloadUrl: 'not a url' })] })
        );

        await expect(
            fetchInspirationChannelCatalog('https://example.com/catalog.json', {
                fetchImpl: fetchImpl as unknown as typeof fetch
            })
        ).rejects.toThrow(/灵感社区清单验证失败/);
    });

    test('rejects an empty catalog, an HTTP error and invalid JSON', async () => {
        const empty = jest.fn(async () => jsonResponse({ schemaVersion: 1, cases: [] }));
        const failing = jest.fn(async () => jsonResponse({}, 500));
        const broken = jest.fn(async () => jsonResponse('{ not json'));

        await expect(
            fetchInspirationChannelCatalog('https://example.com/catalog.json', {
                fetchImpl: empty as unknown as typeof fetch
            })
        ).rejects.toThrow(/没有任何灵感案例/);
        await expect(
            fetchInspirationChannelCatalog('https://example.com/catalog.json', {
                fetchImpl: failing as unknown as typeof fetch
            })
        ).rejects.toThrow(/灵感社区清单验证失败/);
        await expect(
            fetchInspirationChannelCatalog('https://example.com/catalog.json', {
                fetchImpl: broken as unknown as typeof fetch
            })
        ).rejects.toThrow(/灵感社区清单验证失败/);
    });

    test('allows http download urls only for non-https channels', async () => {
        const body = {
            schemaVersion: 1,
            cases: [entry({ downloadUrl: 'http://127.0.0.1:8080/cases/hello.zip' })]
        };
        const fetchImpl = jest.fn(async () => jsonResponse(body));

        await expect(
            fetchInspirationChannelCatalog('https://example.com/catalog.json', {
                fetchImpl: fetchImpl as unknown as typeof fetch
            })
        ).rejects.toThrow(/https/);

        await expect(
            fetchInspirationChannelCatalog('http://127.0.0.1:8080/catalog.json', {
                fetchImpl: fetchImpl as unknown as typeof fetch
            })
        ).resolves.toHaveLength(1);
    });
});

describe('loadCommunityCatalog per-channel catalogs', () => {
    test('fetches the given catalogUrl instead of the official one', async () => {
        resetCommunityCatalogCache();
        const fetchImpl = jest.fn(async () => jsonResponse({ schemaVersion: 1, cases: [entry()] }));

        const entries = await loadCommunityCatalog({
            catalogUrl: 'https://mirror.example.com/catalog.json',
            fetchImpl: fetchImpl as unknown as typeof fetch
        });

        expect(fetchImpl).toHaveBeenCalledWith('https://mirror.example.com/catalog.json', expect.anything());
        expect(entries.map((item) => item.id)).toEqual(['hello-case']);
    });

    test('keeps the memory cache separate per catalog url', async () => {
        resetCommunityCatalogCache();
        const first = jest.fn(async () => jsonResponse({ schemaVersion: 1, cases: [entry()] }));
        const second = jest.fn(async () => jsonResponse({ schemaVersion: 1, cases: [entry({ id: 'mirror' })] }));

        await loadCommunityCatalog({
            catalogUrl: 'https://one.example.com/catalog.json',
            fetchImpl: first as unknown as typeof fetch
        });
        const entries = await loadCommunityCatalog({
            catalogUrl: 'https://two.example.com/catalog.json',
            fetchImpl: second as unknown as typeof fetch
        });

        // 两个地址各拉各的：第二个调用不该命中第一个地址的内存缓存
        expect(first).toHaveBeenCalledTimes(1);
        expect(second).toHaveBeenCalledTimes(1);
        expect(entries.map((item) => item.id)).toEqual(['mirror']);
    });

    test('derives a per-channel cache file from the channel id and url digest', () => {
        const alpha = customCommunityChannelCacheFile('data', 'alpha', 'https://alpha.example.com/catalog.json');
        const moved = customCommunityChannelCacheFile('data', 'alpha', 'https://beta.example.com/catalog.json');
        const unsafe = customCommunityChannelCacheFile('data', '../evil', 'https://alpha.example.com/catalog.json');

        expect(alpha).toMatch(/community-catalog-cache[\\/]alpha-[0-9a-f]{8}\.json$/);
        // 换地址就等于换缓存文件，旧地址的缓存不会继续被误用
        expect(alpha).not.toBe(moved);
        // 渠道 id 收敛到安全字符集，不能带出目录
        expect(unsafe).toMatch(/community-catalog-cache[\\/]/);
        const base = unsafe.replaceAll('\\', '/').split('/').pop()!;
        expect(base).toMatch(/^[A-Za-z0-9._-]+-[0-9a-f]{8}\.json$/);
        expect(base).not.toBe('..');
    });

    test('prunes stale plugin channel caches while keeping active and user caches', () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-inspiration-cache-'));
        try {
            const activePlugin = pluginCommunityChannelCacheFile(
                directory,
                'plugin:team:active',
                'https://plugin.example.com/active.json'
            );
            const stalePlugin = pluginCommunityChannelCacheFile(
                directory,
                'plugin:team:stale',
                'https://plugin.example.com/old.json'
            );
            const userChannel = customCommunityChannelCacheFile(
                directory,
                'channel-user',
                'https://user.example.com/catalog.json'
            );
            // 用户自配渠道的 id 恰好是 64 位十六进制：不能因为形态相似被插件缓存清理误删
            const hexUserChannel = customCommunityChannelCacheFile(
                directory,
                'c'.repeat(64),
                'https://user.example.com/hex-catalog.json'
            );
            fs.mkdirSync(path.dirname(activePlugin), { recursive: true });
            for (const file of [activePlugin, stalePlugin, userChannel, hexUserChannel]) {
                fs.writeFileSync(file, '{}');
            }

            prunePluginCommunityChannelCaches(directory, [activePlugin]);

            expect(fs.existsSync(activePlugin)).toBe(true);
            expect(fs.existsSync(stalePlugin)).toBe(false);
            // 用户渠道缓存不归插件清理逻辑管
            expect(fs.existsSync(userChannel)).toBe(true);
            expect(fs.existsSync(hexUserChannel)).toBe(true);
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });
});
