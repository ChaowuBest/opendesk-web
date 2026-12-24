import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AbstractPlatform, setPlatform } from '../../../platforms/base.js';
import { setRuntimeLocale } from '../../../locale/index.js';
import { Setting, setCustomOpendeskDirectory } from '../../../main/utils/setting.js';
import {
    CommunityInspirationStore,
    customCommunityChannelCacheFile,
    resetCommunityCatalogCache
} from '../../../main/applications/inspiration/community.js';
import { InspirationApplication } from '../../../main/applications/inspiration/app.js';
import { registerInspirationHandlers } from '../../../main/applications/inspiration/electron.js';
import { getPluginHost } from '../../../main/applications/pluginmgr/runtime/host.js';
import {
    initializePluginRegistryProvider,
    disposePluginRegistryProvider
} from '../../../main/applications/pluginmgr/runtime/registry-providers.js';
import {
    INSPIRATION_COMMUNITY_CATALOG_URL,
    MAX_INSPIRATION_CHANNELS,
    OFFICIAL_INSPIRATION_CHANNEL_ID
} from '../../../main/applications/inspiration/channels.js';

/**
 * 灵感社区来源（渠道）的主进程接口（设置面板通过 callMainWorld 调的那一批）。
 *
 * 覆盖：官方来源排第一且只可启停 / 新增联网校验 / 名称地址冲突 / 数量上限 /
 * 编辑换地址删旧缓存 / 删除同步删缓存 / 配置变更广播 channelsChanged。
 * 网络一律走注入的平台 fetch，避免测试真的联网。
 */

const CUSTOM_CATALOG_URL = 'https://community.example.com/inspiration/catalog.json';

const CATALOG = {
    schemaVersion: 1,
    cases: [
        {
            id: 'community-case',
            version: 1,
            title: { 'zh-CN': '社区案例', 'en-US': 'Community case' },
            description: { 'zh-CN': '社区描述', 'en-US': 'Community description' },
            category: 'analysis',
            languages: ['zh-CN'],
            downloadUrl: 'https://community.example.com/community-case-1.zip',
            sha256: 'a'.repeat(64)
        }
    ]
};

class CommunityTestPlatform extends AbstractPlatform {
    readonly fetchMock = jest.fn(async (input: string | URL, _init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('https://community.example.com/') && !url.endsWith('.zip')) {
            return new Response(JSON.stringify(CATALOG), { status: 200 });
        }
        return new Response('not found', { status: 404 });
    });

    getName(): string {
        return 'test';
    }

    getEffectiveWorkspace(): string {
        return process.cwd();
    }

    async initPlatformHarness(): Promise<void> {
        /* 测试平台不需要任务交互 UI */
    }

    async fetch(input: string | URL, init?: RequestInit): Promise<Response> {
        return this.fetchMock(input, init);
    }
}

describe('inspiration community channels (main process application)', () => {
    let configDirectory: string;
    let platform: CommunityTestPlatform;
    let app: InspirationApplication;

    /**
     * 把应用注册进 Setting 的应用配置 schema。
     *
     * 生产环境由 ApplicationRegistry 在启动时完成（Setting.registerApplicationSettings）：
     * 它既让 `applications.inspiration` 的 schema 生效（未注册时 zod 会把整块配置裁掉），
     * 也把「配置变更 → onConfigChanged」的回调接上。测试里必须显式补上这一步，
     * 否则来源写进 Setting 后会被 schema 直接丢掉。
     */
    function registerApp(): void {
        Setting.registerApplicationSettings(app, () => app.onConfigChanged());
    }

    async function addCustomChannel(name = '精选社区', url = CUSTOM_CATALOG_URL): Promise<string> {
        const [custom] = (await app.addInspirationChannel({ name, url })).filter((channel) => !channel.isDefault);
        return custom.id;
    }

    /** 应用数据目录（宿主 getDataDirectory 的落点），自定义渠道缓存就放在它下面 */
    function appDataDirectory(): string {
        return path.join(configDirectory, 'apps', 'inspiration');
    }

    /** 手工落一个自定义渠道的清单缓存文件，用于断言编辑/删除时会清掉它 */
    function createChannelCache(channelId: string, url: string): string {
        const cacheFile = customCommunityChannelCacheFile(appDataDirectory(), channelId, url);
        fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
        fs.writeFileSync(cacheFile, JSON.stringify(CATALOG));
        return cacheFile;
    }

    beforeEach(() => {
        setRuntimeLocale('zh-CN');
        configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-inspiration-app-'));
        setCustomOpendeskDirectory(configDirectory);
        Setting.clearCache();
        resetCommunityCatalogCache();
        platform = new CommunityTestPlatform();
        setPlatform(platform);
        app = new InspirationApplication();
        registerApp();
    });

    afterEach(() => {
        Setting.clearCache();
        setCustomOpendeskDirectory(undefined);
        setRuntimeLocale(null);
        resetCommunityCatalogCache();
        fs.rmSync(configDirectory, { recursive: true, force: true });
    });

    test('a plugin registry feeds the community catalog and is withdrawn after deactivation', async () => {
        const host = getPluginHost();
        const handlers = new Map<string, (...args: any[]) => any>();
        const store = new CommunityInspirationStore(path.join(configDirectory, 'inspiration', 'community'));
        store.init();
        registerInspirationHandlers({
            ipcMain: { handle: (name, handler) => void handlers.set(name, handler) },
            catalogDirectory: path.join(configDirectory, 'catalog'),
            runsDirectory: path.join(configDirectory, 'runs'),
            getTaskWorkspace: () => configDirectory,
            locale: () => 'zh-CN',
            taskManager: { tasks: [], getTask: () => undefined },
            createTask: async () => undefined,
            communityStore: store,
            communityFetch: (input, init) => platform.fetch(String(input), init)
        });
        initializePluginRegistryProvider();
        try {
            const plugin = await host.activate(
                {
                    id: 'inspiration-demo',
                    capabilities: ['registry'],
                    setup(ctx) {
                        ctx.registry.registerInspirationRegistry({
                            id: 'examples',
                            label: '插件案例',
                            catalogUrl: CUSTOM_CATALOG_URL
                        });
                    }
                },
                { origin: 'test:inspiration-demo', system: true }
            );
            expect(plugin.status).toBe('active');
            const channels = await app.listInspirationChannels();
            expect(channels.map(({ name }) => name)).toEqual(['官方灵感社区', '插件案例']);
            expect(await app.listConfiguredInspirationChannels()).toEqual(channels.slice(0, 1));
            const catalog = handlers.get('inspiration:getCommunityCatalog')!;
            const loaded = await catalog(undefined, channels[1].id);
            expect(loaded).toMatchObject({ status: 'ok', data: [{ id: 'community-case' }] });
            expect(platform.fetchMock).toHaveBeenCalledWith(CUSTOM_CATALOG_URL, expect.anything());

            await host.deactivate(plugin.id);
            expect(await app.listInspirationChannels()).toEqual(channels.slice(0, 1));
            await expect(catalog(undefined, channels[1].id)).resolves.toEqual({
                status: 'error',
                code: 'invalidRequest'
            });
            await expect(
                handlers.get('inspiration:downloadCase')!(undefined, loaded.data[0], channels[1].id)
            ).resolves.toEqual({ status: 'error', code: 'invalidRequest' });
        } finally {
            await host.deactivate('inspiration-demo');
            disposePluginRegistryProvider();
        }
    });

    test('caps plugin-provided inspiration channels at five', async () => {
        const host = getPluginHost();
        initializePluginRegistryProvider();
        try {
            const plugin = await host.activate(
                {
                    id: 'inspiration-cap',
                    capabilities: ['registry'],
                    setup(ctx) {
                        for (let i = 1; i <= 7; i += 1) {
                            ctx.registry.registerInspirationRegistry({
                                id: `repo-${i}`,
                                label: `Repo ${i}`,
                                catalogUrl: `https://community.example.com/repo-${i}/catalog.json`
                            });
                        }
                    }
                },
                { origin: 'test:inspiration-cap', system: true }
            );
            expect(plugin.status).toBe('active');
            const channels = (await app.listInspirationChannels()).filter((channel) => !channel.isDefault);
            expect(channels.map((channel) => channel.id)).toEqual([
                'plugin:inspiration-cap:repo-1',
                'plugin:inspiration-cap:repo-2',
                'plugin:inspiration-cap:repo-3',
                'plugin:inspiration-cap:repo-4',
                'plugin:inspiration-cap:repo-5'
            ]);
        } finally {
            await host.deactivate('inspiration-cap');
            disposePluginRegistryProvider();
        }
    });

    test('the official channel is listed first and can only be toggled', async () => {
        const channels = await app.listInspirationChannels();

        expect(channels).toHaveLength(1);
        expect(channels[0]).toMatchObject({
            id: OFFICIAL_INSPIRATION_CHANNEL_ID,
            name: '官方灵感社区',
            url: INSPIRATION_COMMUNITY_CATALOG_URL,
            isEnabled: true,
            isDefault: true
        });

        await expect(
            app.updateInspirationChannel(OFFICIAL_INSPIRATION_CHANNEL_ID, { name: 'x', url: CUSTOM_CATALOG_URL })
        ).rejects.toThrow(/官方灵感社区/);
        await expect(app.deleteInspirationChannel(OFFICIAL_INSPIRATION_CHANNEL_ID)).rejects.toThrow(/官方灵感社区/);

        await app.setInspirationChannelEnabled(OFFICIAL_INSPIRATION_CHANNEL_ID, false);
        expect((await app.listInspirationChannels())[0]).toMatchObject({ isEnabled: false, isDefault: true });
    });

    test('the official channel name follows the UI language', async () => {
        setRuntimeLocale('zh-CN');
        expect((await app.listInspirationChannels())[0].name).toBe('官方灵感社区');

        setRuntimeLocale('en-US');
        expect((await app.listInspirationChannels())[0].name).toBe('Official community');
    });

    test('adds a custom channel after verifying the catalog online and persists it', async () => {
        const channels = await app.addInspirationChannel({ name: '精选社区', url: CUSTOM_CATALOG_URL });

        // 联网校验确实请求过新来源的清单地址
        expect(platform.fetchMock).toHaveBeenCalledWith(CUSTOM_CATALOG_URL, expect.anything());
        expect(channels).toHaveLength(2);
        expect(channels[1]).toMatchObject({
            name: '精选社区',
            url: CUSTOM_CATALOG_URL,
            isEnabled: true,
            isDefault: false
        });

        // 配置真的落了盘（官方来源也在持久化列表里，读回后依旧官方排第一）
        const persisted = (Setting.getInstance().getData() as { applications?: Record<string, { channels?: unknown }> })
            .applications?.inspiration?.channels;
        expect(Array.isArray(persisted)).toBe(true);
        expect((persisted as Array<{ id: string }>)[0].id).toBe(OFFICIAL_INSPIRATION_CHANNEL_ID);
    });

    test('a failed catalog verification leaves the config untouched', async () => {
        await expect(
            app.addInspirationChannel({ name: '坏社区', url: 'https://broken.example.com/catalog.json' })
        ).rejects.toThrow(/验证失败/);

        expect(await app.listInspirationChannels()).toHaveLength(1);
    });

    test('rejects duplicate names and urls (including the official url)', async () => {
        await addCustomChannel();

        await expect(
            app.addInspirationChannel({ name: '精选社区', url: 'https://other.example.com/catalog.json' })
        ).rejects.toThrow(/已被使用/);
        await expect(app.addInspirationChannel({ name: '别的名字', url: CUSTOM_CATALOG_URL })).rejects.toThrow(
            /已被其它灵感社区使用/
        );
        await expect(
            app.addInspirationChannel({ name: '别的名字', url: INSPIRATION_COMMUNITY_CATALOG_URL })
        ).rejects.toThrow(/已被其它灵感社区使用/);
    });

    test('caps custom channels at the documented limit', async () => {
        for (let i = 0; i < MAX_INSPIRATION_CHANNELS; i++) {
            await addCustomChannel(`社区 ${i}`, `https://community.example.com/${i}/catalog.json`);
        }

        await expect(
            app.addInspirationChannel({ name: '超限', url: 'https://community.example.com/extra/catalog.json' })
        ).rejects.toThrow(new RegExp(`最多 ${MAX_INSPIRATION_CHANNELS}`));
        expect((await app.listInspirationChannels()).filter((channel) => !channel.isDefault)).toHaveLength(
            MAX_INSPIRATION_CHANNELS
        );
    });

    test('updating a channel keeps its id and drops the old cache file when the url changes', async () => {
        const channelId = await addCustomChannel();
        const oldCache = createChannelCache(channelId, CUSTOM_CATALOG_URL);

        const channels = await app.updateInspirationChannel(channelId, {
            name: '精选 v2',
            url: 'https://community.example.com/v2/catalog.json'
        });

        expect(channels.find((channel) => channel.id === channelId)).toMatchObject({
            name: '精选 v2',
            url: 'https://community.example.com/v2/catalog.json'
        });
        expect(fs.existsSync(oldCache)).toBe(false);
    });

    test('updating an unknown channel fails', async () => {
        await expect(
            app.updateInspirationChannel('channel-nope', { name: 'x', url: CUSTOM_CATALOG_URL })
        ).rejects.toThrow(/找不到/);
    });

    test('deleting a channel removes its config entry and cache file', async () => {
        const channelId = await addCustomChannel();
        const cacheFile = createChannelCache(channelId, CUSTOM_CATALOG_URL);

        const channels = await app.deleteInspirationChannel(channelId);

        expect(channels).toHaveLength(1);
        expect(channels[0].isDefault).toBe(true);
        expect(fs.existsSync(cacheFile)).toBe(false);
    });

    test('toggling a custom channel writes back to the setting', async () => {
        const channelId = await addCustomChannel();

        await app.setInspirationChannelEnabled(channelId, false);

        const custom = (await app.listInspirationChannels()).find((channel) => channel.id === channelId);
        expect(custom?.isEnabled).toBe(false);
    });

    test('toggling an unknown channel fails', async () => {
        await expect(app.setInspirationChannelEnabled('channel-nope', false)).rejects.toThrow(/找不到/);
    });

    test('channel changes broadcast a channelsChanged event', async () => {
        const emitSpy = jest.spyOn(app, 'emitEvent').mockResolvedValue(undefined);

        await addCustomChannel();

        expect(emitSpy).toHaveBeenCalledWith('channelsChanged');
        emitSpy.mockRestore();
    });
});
