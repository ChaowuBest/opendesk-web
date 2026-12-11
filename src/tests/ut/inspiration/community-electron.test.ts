import { afterEach, beforeAll, expect, jest, test } from '@jest/globals';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { InspirationCommunityCaseEntry } from '../../../main/applications/inspiration/common.js';
import type { InspirationPreviewManager } from '../../../main/applications/inspiration/preview-manager.js';

jest.unstable_mockModule('../../../main/applications/registry.js', () => ({ ApplicationRegistry: {} }));
jest.unstable_mockModule('../../../main/aikernel/agents/registry.js', () => ({ AgentRegistry: {} }));
jest.unstable_mockModule('../../../main/aikernel/skill.js', () => ({ SkillRegistry: {} }));

type InspirationElectronOptions = Parameters<
    typeof import('../../../main/applications/inspiration/electron.js').registerInspirationHandlers
>[0];

let registerInspirationHandlers: typeof import('../../../main/applications/inspiration/electron.js').registerInspirationHandlers;
let resetCommunityCatalogCache: typeof import('../../../main/applications/inspiration/community.js').resetCommunityCatalogCache;
let CommunityInspirationStore: typeof import('../../../main/applications/inspiration/community.js').CommunityInspirationStore;
let InspirationError: typeof import('../../../main/applications/inspiration/prepare.js').InspirationError;

beforeAll(async () => {
    ({ registerInspirationHandlers } = await import('../../../main/applications/inspiration/electron.js'));
    ({ resetCommunityCatalogCache, CommunityInspirationStore } =
        await import('../../../main/applications/inspiration/community.js'));
    ({ InspirationError } = await import('../../../main/applications/inspiration/prepare.js'));
});

afterEach(() => {
    delete process.env.OPENDESK_INSPIRATION_COMMUNITY_CATALOG;
    resetCommunityCatalogCache();
});

// 与社区安装测试同源的案例 manifest：包内 id/version 必须与清单条目一致才能通过安装校验
// 案例id 不能与内置案例（weekly-insight）撞名，否则合并目录会去重掉社区案例
const MANIFEST = {
    schemaVersion: 1,
    id: 'community-weekly-insight',
    version: 1,
    title: { 'zh-CN': '让数据变成下一步行动', 'en-US': 'Turn your data into a next step' },
    description: { 'zh-CN': '把一份 CSV 变成清晰的经营周报。', 'en-US': 'Turn a CSV into a clear weekly report.' },
    category: 'analysis',
    author: { name: 'OpenDesk Team' },
    previewEntries: [
        {
            type: 'file',
            path: 'assets/report.html',
            title: { 'zh-CN': '可视化周报', 'en-US': 'Visual weekly report' },
            description: { 'zh-CN': '案例生成的可视化周报示例', 'en-US': 'Sample visual weekly report' }
        }
    ],
    recipe: {
        prompt: { 'zh-CN': '生成经营周报。', 'en-US': 'Create a weekly business report.' },
        skills: []
    },
    inputs: [
        {
            id: 'source-csv',
            type: 'file',
            label: { 'zh-CN': '经营数据 CSV', 'en-US': 'Business data CSV' },
            required: true,
            accept: ['.csv'],
            samplePath: 'assets/sample.csv'
        }
    ],
    outputs: ['report.html', 'report.md']
};

function buildCaseZip(manifest: object): Buffer {
    const zip = new AdmZip();
    zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest)));
    zip.addFile('assets/report.html', Buffer.from('<html>weekly report</html>'));
    zip.addFile('assets/sample.csv', Buffer.from('week,revenue\n1,100\n'));
    return zip.toBuffer();
}

function sha256(buffer: Buffer): string {
    return createHash('sha256').update(buffer).digest('hex');
}

function makeEntry(patch: Partial<InspirationCommunityCaseEntry> = {}): InspirationCommunityCaseEntry {
    return {
        id: 'community-weekly-insight',
        version: 1,
        title: { 'zh-CN': '让数据变成下一步行动', 'en-US': 'Turn your data into a next step' },
        description: { 'zh-CN': '把一份 CSV 变成清晰的经营周报。', 'en-US': 'Turn a CSV into a clear weekly report.' },
        category: 'analysis',
        // 真实加载器经 schema 解析后必带 languages（缺省兜底 zh-CN），工厂对齐解析后的数据
        languages: ['zh-CN'],
        downloadUrl:
            'https://gitcode.com/openharmony-robot/OpenDesk/releases/download/inspiration/weekly-insight-v1.zip',
        sha256: 'a'.repeat(64),
        ...patch
    };
}

function makeZipFetch(body: Buffer): { fetchImpl: typeof fetch } {
    const fetchImpl = (async () =>
        new Response(body, {
            status: 200,
            headers: { 'content-length': String(body.byteLength), 'content-type': 'application/zip' }
        })) as unknown as typeof fetch;
    return { fetchImpl };
}

/** v2 归档的下载地址：与默认 v1 地址不同，供按 URL 路由的 fetch 分发两个版本的包 */
const DOWNLOAD_URL_V2 =
    'https://gitcode.com/openharmony-robot/OpenDesk/releases/download/inspiration/weekly-insight-v2.zip';

/** 按下载地址路由归档的 fetch：一次注册里先后下载不同版本的包（安装→更新场景） */
function makeUrlZipFetch(archives: Array<[string, Buffer]>): typeof fetch {
    const byUrl = new Map(archives);
    return (async (url: string | URL | Request) => {
        const body = byUrl.get(String(url));
        if (!body) throw new Error(`unexpected download url: ${String(url)}`);
        return new Response(body, {
            status: 200,
            headers: { 'content-length': String(body.byteLength), 'content-type': 'application/zip' }
        });
    }) as unknown as typeof fetch;
}

function makeStore(root: string): InstanceType<typeof CommunityInspirationStore> {
    const store = new CommunityInspirationStore(path.join(root, 'community'));
    store.init();
    return store;
}

interface Registered {
    handlers: Map<string, (...args: any[]) => any>;
    options: InspirationElectronOptions;
    handle: ReturnType<typeof registerInspirationHandlers>;
}

function register(root: string, overrides: Partial<InspirationElectronOptions> = {}): Registered {
    const handlers = new Map<string, (...args: any[]) => any>();
    const options: InspirationElectronOptions = {
        ipcMain: {
            handle: (channel: string, handler: (...args: any[]) => any) => {
                handlers.set(channel, handler);
            }
        },
        catalogDirectory: path.resolve('src/tests/ut/inspiration/fixtures'),
        runsDirectory: path.join(root, 'runs'),
        getTaskWorkspace: () => root,
        locale: () => 'en-US',
        taskManager: { tasks: [], getTask: () => undefined } as InspirationElectronOptions['taskManager'],
        createTask: async () => undefined,
        ...overrides
    };
    const handle = registerInspirationHandlers(options);
    return { handlers, options, handle };
}

async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
    const start = Date.now();
    while (!condition()) {
        if (Date.now() - start > timeoutMs) throw new Error('condition not met within timeout');
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}

/** 下载收尾没有独立的完成回调：按存储里的下载状态判定指定条目是否已结束（成功或失败） */
async function waitForDownload(
    store: InstanceType<typeof CommunityInspirationStore>,
    status: 'done' | 'failed',
    count = 1
): Promise<void> {
    await waitFor(() => store.listDownloads().filter((state) => state.status === status).length >= count);
}

/** 预览管理器桩：只记录调用，不启动任何解释器进程 */
function makePreviewManager() {
    // 形参与真实管理器一致（caseId, entryIndex）：断言调用参数时才有类型约束
    const manager = {
        start: jest.fn(async (_caseId: string, _entryIndex: number) => ({ url: 'http://127.0.0.1:4173/' })),
        heartbeat: jest.fn(async (_caseId: string, _entryIndex: number) => undefined),
        runCommand: jest.fn(async (_caseId: string, _entryIndex: number) => undefined),
        stopCase: jest.fn((_caseId: string) => undefined),
        stopAll: jest.fn()
    };
    return { manager, injected: manager as unknown as InspirationPreviewManager };
}

test('community catalog channels return entries and pass forceRefresh through', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const entries = [makeEntry()];
        const loader = jest.fn(async () => entries);
        const { handlers } = register(root, {
            communityStore: makeStore(root),
            communityCatalogCacheFile: path.join(root, 'cache.json'),
            communityCatalogLoader: loader
        });
        const first = await handlers.get('inspiration:getCommunityCatalog')!(undefined);
        expect(first.status).toBe('ok');
        expect(first.data).toEqual(entries);
        expect(loader.mock.calls[0][0]).toMatchObject({
            cacheFile: path.join(root, 'cache.json'),
            forceRefresh: false
        });
        const refreshed = await handlers.get('inspiration:refreshCommunityCatalog')!(undefined);
        expect(refreshed.status).toBe('ok');
        expect(refreshed.data).toEqual(entries);
        expect(loader.mock.calls[1][0]).toMatchObject({ forceRefresh: true });
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('community catalog channels route the loader to the resolved channel source', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const entries = [makeEntry()];
        const loader = jest.fn(async () => entries);
        const sources = new Map<string, { url: string; cacheFile: string }>([
            [
                'official',
                { url: 'https://official.example.com/catalog.json', cacheFile: path.join(root, 'official.json') }
            ],
            [
                'channel-1',
                { url: 'https://community.example.com/catalog.json', cacheFile: path.join(root, 'channel-1.json') }
            ]
        ]);
        const { handlers } = register(root, {
            communityStore: makeStore(root),
            communityCatalogLoader: loader,
            resolveChannelSource: (channelId) => sources.get(channelId ?? 'official')
        });
        // 未指定渠道（旧渲染层/CLI）：按官方渠道解析
        const officialDefault = await handlers.get('inspiration:getCommunityCatalog')!(undefined);
        expect(officialDefault.status).toBe('ok');
        expect(loader.mock.calls[0][0]).toMatchObject({
            catalogUrl: 'https://official.example.com/catalog.json',
            cacheFile: path.join(root, 'official.json'),
            forceRefresh: false
        });
        // 显式传官方渠道 id：同一来源
        const official = await handlers.get('inspiration:getCommunityCatalog')!(undefined, 'official');
        expect(official.status).toBe('ok');
        expect(loader.mock.calls[1][0]).toMatchObject({
            catalogUrl: 'https://official.example.com/catalog.json'
        });
        // 自定义渠道：用自己的地址与缓存文件
        const custom = await handlers.get('inspiration:getCommunityCatalog')!(undefined, 'channel-1');
        expect(custom.status).toBe('ok');
        expect(loader.mock.calls[2][0]).toMatchObject({
            catalogUrl: 'https://community.example.com/catalog.json',
            cacheFile: path.join(root, 'channel-1.json')
        });
        // 手动刷新也按渠道路由，且带 forceRefresh
        const refreshed = await handlers.get('inspiration:refreshCommunityCatalog')!(undefined, 'channel-1');
        expect(refreshed.status).toBe('ok');
        expect(loader.mock.calls[3][0]).toMatchObject({
            catalogUrl: 'https://community.example.com/catalog.json',
            forceRefresh: true
        });
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('community catalog channels fail explicitly when the channel source is unavailable', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const loader = jest.fn(async () => [makeEntry()]);
        const { handlers } = register(root, {
            communityStore: makeStore(root),
            communityCatalogLoader: loader,
            // 渠道被删除/禁用时解析不到来源
            resolveChannelSource: () => undefined
        });
        // 渲染层可能还握着旧页签：明确报错而不是悄悄回落官方清单
        const reply = await handlers.get('inspiration:getCommunityCatalog')!(undefined, 'gone');
        expect(reply).toEqual({ status: 'error', code: 'invalidRequest' });
        expect(loader).not.toHaveBeenCalled();
        const refresh = await handlers.get('inspiration:refreshCommunityCatalog')!(undefined, 'gone');
        expect(refresh).toEqual({ status: 'error', code: 'invalidRequest' });
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('community catalog loads through the real loader with the local override file', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const file = path.join(root, 'catalog.json');
        await fs.writeFile(file, JSON.stringify({ schemaVersion: 1, cases: [makeEntry()] }));
        process.env.OPENDESK_INSPIRATION_COMMUNITY_CATALOG = file;
        const { handlers } = register(root, { communityStore: makeStore(root) });
        const result = await handlers.get('inspiration:getCommunityCatalog')!(undefined);
        expect(result.status).toBe('ok');
        expect(result.data).toEqual([makeEntry()]);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('community channels report communityUnavailable when no store is wired', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const { handlers } = register(root, {});
        for (const channel of [
            'inspiration:getCommunityCatalog',
            'inspiration:refreshCommunityCatalog',
            'inspiration:downloadCase',
            'inspiration:deleteCase',
            'inspiration:listCommunityDownloads'
        ]) {
            const result = await handlers.get(channel)!(
                undefined,
                channel === 'inspiration:downloadCase' ? makeEntry() : undefined
            );
            expect(result).toEqual({ status: 'error', code: 'communityUnavailable' });
        }
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('openPreviewExternal resolves the preview asset and opens it with the platform opener', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const openPath = jest.fn(async () => undefined);
        const { handlers } = register(root, { openPath });
        const reply = await handlers.get('inspiration:openPreviewExternal')!(
            undefined,
            'weekly-insight',
            'assets/report.html'
        );
        expect(reply.status).toBe('ok');
        // 打开的是预览资源的真实绝对路径，且只触发一次系统调用
        expect(openPath).toHaveBeenCalledTimes(1);
        expect(openPath.mock.calls[0][0]).toBe(
            await fs.realpath(path.resolve('src/tests/ut/inspiration/fixtures/cases/weekly-insight/assets/report.html'))
        );
        // 与 getPreview 共用资源解析规则：未声明的资源拒绝外部打开
        const invalid = await handlers.get('inspiration:openPreviewExternal')!(
            undefined,
            'weekly-insight',
            'assets/missing.html'
        );
        expect(invalid).toEqual({ status: 'error', code: 'invalidAsset' });
        // 未接线平台打开能力时通道显式报错而不是静默失败
        const { handlers: bare } = register(root, {});
        const failed = await bare.get('inspiration:openPreviewExternal')!(
            undefined,
            'weekly-insight',
            'assets/report.html'
        );
        expect(failed).toEqual({ status: 'error', code: 'openUnavailable' });
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

/** 已完成下载的推送次数：每次下载收尾都会带一次 done 状态的 downloadsChanged 推送 */
const donePushes = (changed: jest.Mock) =>
    changed.mock.calls.filter((call) => call[0].some((state: any) => state.status === 'done')).length;

test('downloadCase installs the case, pushes progress and refreshes the merged catalog without a notification', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const zip = buildCaseZip(MANIFEST);
        const entry = makeEntry({ sha256: sha256(zip) });
        const { fetchImpl } = makeZipFetch(zip);
        const changed = jest.fn();
        // 旧版的下载完成回调已随系统通知一起移除：即使调用方仍传入也不会被触发
        const finished = jest.fn();
        const { handlers } = register(root, {
            communityStore: makeStore(root),
            communityFetch: fetchImpl,
            onCommunityDownloadsChanged: changed,
            onCommunityDownloadFinished: finished
        } as Partial<InspirationElectronOptions>);
        const listCases = handlers.get('inspiration:listCases')!;
        const before = await listCases(undefined);
        expect(before.status).toBe('ok');
        expect(before.data.some((c: any) => c.id === 'community-weekly-insight')).toBe(false);

        const reply = await handlers.get('inspiration:downloadCase')!(undefined, entry);
        // 下载是后台进行的，通道立即返回，进度靠 downloadsChanged 推送
        expect(reply).toEqual({ status: 'ok', data: { caseId: 'community-weekly-insight' } });

        await waitFor(() => donePushes(changed) >= 1);
        // 下载完成只推送状态，不再有独立的结果通知
        expect(finished).not.toHaveBeenCalled();
        expect(changed.mock.calls.length).toBeGreaterThanOrEqual(2);
        const states = changed.mock.calls[changed.mock.calls.length - 1][0];
        expect(states[0]).toMatchObject({ caseId: 'community-weekly-insight', status: 'done' });

        const downloads = await handlers.get('inspiration:listCommunityDownloads')!(undefined);
        expect(downloads.status).toBe('ok');
        expect(downloads.data[0]).toMatchObject({ caseId: 'community-weekly-insight', status: 'done' });

        // 下载成功后合并目录刷新，社区案例出现在案例列表里
        const after = await listCases(undefined);
        expect(after.status).toBe('ok');
        expect(after.data.some((c: any) => c.id === 'community-weekly-insight')).toBe(true);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('downloadCase rejects a duplicate while downloading and exposes the progress state', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        // 用不结束的流挂起下载，保证第二个请求撞上互斥
        let closeStream: (() => void) | undefined;
        const fetchImpl = (async () =>
            new Response(
                new ReadableStream<Uint8Array>({
                    start(controller) {
                        closeStream = () => controller.close();
                    }
                }),
                { status: 200, headers: { 'content-length': '128', 'content-type': 'application/zip' } }
            )) as unknown as typeof fetch;
        const store = makeStore(root);
        const { handlers } = register(root, { communityStore: store, communityFetch: fetchImpl });
        const entry = makeEntry();
        const download = handlers.get('inspiration:downloadCase')!;
        expect(await download(undefined, entry)).toEqual({
            status: 'ok',
            data: { caseId: 'community-weekly-insight' }
        });
        expect(await download(undefined, entry)).toEqual({ status: 'error', code: 'downloadInProgress' });

        const downloads = await handlers.get('inspiration:listCommunityDownloads')!(undefined);
        expect(downloads.status).toBe('ok');
        // 挂起的流没有 enqueue 任何字节，onProgress 一次未触发，totalBytes 保持初始 null
        expect(downloads.data).toEqual([
            { caseId: 'community-weekly-insight', status: 'downloading', receivedBytes: 0, totalBytes: null, error: '' }
        ]);

        // 收尾：结束流让挂起的下载以校验失败告终，进程不悬挂
        closeStream?.();
        await waitForDownload(store, 'failed');
        expect(store.listDownloads()).toEqual([
            expect.objectContaining({ caseId: 'community-weekly-insight', status: 'failed' })
        ]);
        // 失败原因保留在下载状态里，供渲染层展示
        expect(store.listDownloads()[0].error.length).toBeGreaterThan(0);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('downloadCase rejects entries that do not match the catalog schema', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const { handlers } = register(root, { communityStore: makeStore(root) });
        const download = handlers.get('inspiration:downloadCase')!;
        const reply = await download(undefined, { id: 'weekly-insight', version: 1 });
        expect(reply).toEqual({ status: 'error', code: 'invalidRequest' });
        const downloads = await handlers.get('inspiration:listCommunityDownloads')!(undefined);
        expect(downloads.data).toEqual([]);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('downloadCase accepts renderer-shaped cards carrying thumbnail and channelId extras', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const zip = buildCaseZip(MANIFEST);
        const entry = makeEntry({ sha256: sha256(zip) });
        // 融合目录给卡片注入来源渠道（channelId）与内联缩略图（thumbnail）后随下载回传；
        // 两个附加字段都不是清单内容，strict 校验必须放行并在转发前剥掉（否则自动下载全部被拒）
        const card = { ...entry, thumbnail: 'data:image/png;base64,AA', channelId: 'official' };
        const store = makeStore(root);
        const downloadSpy = jest.spyOn(store, 'downloadCase');
        const fetchSpy: typeof fetch = jest.fn(makeZipFetch(zip).fetchImpl);
        const { handlers } = register(root, { communityStore: store, communityFetch: fetchSpy });
        const download = handlers.get('inspiration:downloadCase')!;
        expect(await download(undefined, card, 'official')).toEqual({
            status: 'ok',
            data: { caseId: 'community-weekly-insight' }
        });
        // 转发给 store 的是纯清单条目；来源归属走独立参数
        expect(downloadSpy.mock.calls[0][0]).toEqual(entry);
        expect(downloadSpy.mock.calls[0][1]).toEqual({ fetchImpl: expect.any(Function), channelId: 'official' });
        await waitForDownload(store, 'done');
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('downloadCase refuses to re-download the installed version', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const zip = buildCaseZip(MANIFEST);
        const entry = makeEntry({ sha256: sha256(zip) });
        const fetchSpy: typeof fetch = jest.fn(makeZipFetch(zip).fetchImpl);
        const store = makeStore(root);
        const { handlers } = register(root, { communityStore: store, communityFetch: fetchSpy });
        const download = handlers.get('inspiration:downloadCase')!;
        expect(await download(undefined, entry)).toEqual({
            status: 'ok',
            data: { caseId: 'community-weekly-insight' }
        });
        await waitForDownload(store, 'done');

        // 已安装同版本再点下载：同步拒绝（不发起第二次下载，下载状态也没有新增）
        expect(await download(undefined, entry)).toEqual({ status: 'error', code: 'alreadyInstalled' });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(store.listDownloads()).toHaveLength(1);
        // 闸门在登记下载状态前就拒绝了：上一次的 done 状态没有被失败态覆盖
        const downloads = await handlers.get('inspiration:listCommunityDownloads')!(undefined);
        expect(downloads.data).toHaveLength(1);
        expect(downloads.data[0]).toMatchObject({ caseId: 'community-weekly-insight', status: 'done' });
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('downloadCase refuses to downgrade an installed case to an older catalog entry', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        // 先装 v2（模拟已更新过的案例）
        const zip2 = buildCaseZip({ ...MANIFEST, version: 2 });
        const entry2 = makeEntry({ version: 2, downloadUrl: DOWNLOAD_URL_V2, sha256: sha256(zip2) });
        const fetchSpy: typeof fetch = jest.fn(makeZipFetch(zip2).fetchImpl);
        const store = makeStore(root);
        const { handlers } = register(root, { communityStore: store, communityFetch: fetchSpy });
        const download = handlers.get('inspiration:downloadCase')!;
        expect(await download(undefined, entry2)).toEqual({
            status: 'ok',
            data: { caseId: 'community-weekly-insight' }
        });
        await waitForDownload(store, 'done');

        // 另一渠道清单还挂着同 id 的 v1 条目：拒绝降级覆盖（本地版本被劫走）
        const zip1 = buildCaseZip(MANIFEST);
        const entry1 = makeEntry({ sha256: sha256(zip1) });
        expect(await download(undefined, entry1)).toEqual({ status: 'error', code: 'versionNotNewer' });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(store.listDownloads()).toHaveLength(1);
        // 本地 v2 原样未动
        const cases = await handlers.get('inspiration:listCases')!(undefined);
        expect(cases.data.find((c: any) => c.id === 'community-weekly-insight').version).toBe(2);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('downloadCase updates an installed case when the catalog version is newer', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const zip1 = buildCaseZip(MANIFEST);
        const zip2 = buildCaseZip({ ...MANIFEST, version: 2 });
        const entry1 = makeEntry({ sha256: sha256(zip1) });
        const entry2 = makeEntry({ version: 2, downloadUrl: DOWNLOAD_URL_V2, sha256: sha256(zip2) });
        const fetchSpy: typeof fetch = jest.fn(
            makeUrlZipFetch([
                [entry1.downloadUrl, zip1],
                [entry2.downloadUrl, zip2]
            ])
        );
        const changed = jest.fn();
        const store = makeStore(root);
        const { handlers } = register(root, {
            communityStore: store,
            communityFetch: fetchSpy,
            onCommunityDownloadsChanged: changed
        });
        const download = handlers.get('inspiration:downloadCase')!;
        expect(await download(undefined, entry1)).toEqual({
            status: 'ok',
            data: { caseId: 'community-weekly-insight' }
        });
        await waitFor(() => donePushes(changed) >= 1);

        // 本地 v1、清单 v2：放行，作为更新覆盖安装
        expect(await download(undefined, entry2)).toEqual({
            status: 'ok',
            data: { caseId: 'community-weekly-insight' }
        });
        // 同一案例的下载状态按 id 覆盖，收尾以第二次 done 推送为准
        await waitFor(() => donePushes(changed) >= 2);
        expect(store.listDownloads()).toEqual([
            expect.objectContaining({ caseId: 'community-weekly-insight', status: 'done' })
        ]);
        const cases = await handlers.get('inspiration:listCases')!(undefined);
        expect(cases.data.find((c: any) => c.id === 'community-weekly-insight').version).toBe(2);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('the store gate also applies to direct downloadCase callers and allows repairing a broken install', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const zip = buildCaseZip(MANIFEST);
        const entry = makeEntry({ sha256: sha256(zip) });
        const { fetchImpl } = makeZipFetch(zip);
        const store = makeStore(root);
        const { handlers } = register(root, { communityStore: store, communityFetch: fetchImpl });
        await handlers.get('inspiration:downloadCase')!(undefined, entry);
        await waitFor(() => store.listDownloads().some((state) => state.status === 'done'));

        // 绕过处理器直接调存储：同版重装同样被拦（渲染层与处理器判定只是省请求的优化，闸门在主进程）
        await expect(store.downloadCase(entry, { fetchImpl })).rejects.toThrow(/already installed/i);
        expect(store.listDownloads().some((state) => state.status === 'failed')).toBe(false);

        // 本地 manifest 损坏读不出版本：放行下载，修复后恢复到清单版本
        const manifestPath = path.join(root, 'community', 'cases', 'community-weekly-insight', 'manifest.json');
        await fs.writeFile(manifestPath, '{broken json', 'utf8');
        const repaired = await store.downloadCase(entry, { fetchImpl });
        expect(repaired).toMatchObject({ id: 'community-weekly-insight', version: 1 });
        expect(store.readInstalledManifest('community-weekly-insight')).toMatchObject({ version: 1 });
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

/** 目录是否仍存在：删除语义的断言用（fs/promises 没有 existsSync） */
async function dirExists(dir: string): Promise<boolean> {
    try {
        await fs.stat(dir);
        return true;
    } catch {
        return false;
    }
}

test('deleteCase removes an installed community case from disk, the merged catalog and the download states', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const zip = buildCaseZip(MANIFEST);
        const entry = makeEntry({ sha256: sha256(zip) });
        const changed = jest.fn();
        const store = makeStore(root);
        const { handlers } = register(root, {
            communityStore: store,
            communityFetch: makeZipFetch(zip).fetchImpl,
            onCommunityDownloadsChanged: changed
        });
        const download = handlers.get('inspiration:downloadCase')!;
        expect(await download(undefined, entry)).toEqual({
            status: 'ok',
            data: { caseId: 'community-weekly-insight' }
        });
        await waitForDownload(store, 'done');
        const caseDir = path.join(root, 'community', 'cases', 'community-weekly-insight');
        expect(await dirExists(caseDir)).toBe(true);

        const reply = await handlers.get('inspiration:deleteCase')!(undefined, 'community-weekly-insight');
        expect(reply).toEqual({ status: 'ok', data: { caseId: 'community-weekly-insight' } });
        // 案例目录真的被移除，合并目录立即刷新，案例列表不再包含它
        expect(await dirExists(caseDir)).toBe(false);
        const cases = await handlers.get('inspiration:listCases')!(undefined);
        expect(cases.status).toBe('ok');
        expect(cases.data.some((c: any) => c.id === 'community-weekly-insight')).toBe(false);
        // 下载状态一并清空并推送：社区卡片回到「下载」而不是残留「已安装」
        const downloads = await handlers.get('inspiration:listCommunityDownloads')!(undefined);
        expect(downloads.data).toEqual([]);
        await waitFor(() => changed.mock.calls.length > 0);
        // 删完还能重新下载：互斥与版本闸门都不再拦这条 id
        expect(await download(undefined, entry)).toEqual({
            status: 'ok',
            data: { caseId: 'community-weekly-insight' }
        });
        await waitForDownload(store, 'done');
        const restored = await handlers.get('inspiration:listCases')!(undefined);
        expect(restored.data.some((c: any) => c.id === 'community-weekly-insight')).toBe(true);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('deleteCase refuses to remove a case that is still downloading', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        // 用不结束的流挂起下载：安装还在往目标目录写，删一半会留下残缺状态
        let closeStream: (() => void) | undefined;
        const fetchImpl = (async () =>
            new Response(
                new ReadableStream<Uint8Array>({
                    start(controller) {
                        closeStream = () => controller.close();
                    }
                }),
                { status: 200, headers: { 'content-length': '128', 'content-type': 'application/zip' } }
            )) as unknown as typeof fetch;
        const store = makeStore(root);
        const { handlers } = register(root, { communityStore: store, communityFetch: fetchImpl });
        const entry = makeEntry();
        const download = handlers.get('inspiration:downloadCase')!;
        expect(await download(undefined, entry)).toEqual({
            status: 'ok',
            data: { caseId: 'community-weekly-insight' }
        });
        expect(await handlers.get('inspiration:deleteCase')!(undefined, 'community-weekly-insight')).toEqual({
            status: 'error',
            code: 'downloadInProgress'
        });

        // 收尾：结束流让挂起的下载以校验失败告终，进程不悬挂
        closeStream?.();
        await waitForDownload(store, 'failed');
        expect(store.listDownloads()[0]).toMatchObject({ caseId: 'community-weekly-insight', status: 'failed' });
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('deleteCase rejects path traversal, absolute paths and unknown or builtin ids', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const { handlers } = register(root, { communityStore: makeStore(root) });
        // 社区目录的兄弟目录：删除绝不能蔓延到它
        const outside = path.join(root, 'outside');
        await fs.mkdir(outside);
        await fs.writeFile(path.join(outside, 'keep.txt'), 'keep');
        const del = handlers.get('inspiration:deleteCase')!;
        // 相对路径逃逸与绝对路径都在处理器入口被白名单拦下
        expect(await del(undefined, '../../outside')).toEqual({ status: 'error', code: 'invalidRequest' });
        expect(await del(undefined, outside)).toEqual({ status: 'error', code: 'invalidRequest' });
        expect(await dirExists(path.join(outside, 'keep.txt'))).toBe(true);
        // 未安装的 id（含内置案例 weekly-insight——它不在社区目录里）：明确报 notInstalled
        expect(await del(undefined, 'weekly-insight')).toEqual({ status: 'error', code: 'notInstalled' });
        expect(await del(undefined, 'missing-case')).toEqual({ status: 'error', code: 'notInstalled' });
        // 被拒绝的请求不在下载列表里留痕迹
        const downloads = await handlers.get('inspiration:listCommunityDownloads')!(undefined);
        expect(downloads.data).toEqual([]);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('the store deleteCase applies the same rules to direct callers', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const zip = buildCaseZip(MANIFEST);
        const entry = makeEntry({ sha256: sha256(zip) });
        const { fetchImpl } = makeZipFetch(zip);
        const store = makeStore(root);
        const { handlers } = register(root, { communityStore: store, communityFetch: fetchImpl });
        await handlers.get('inspiration:downloadCase')!(undefined, entry);
        await waitFor(() => store.listDownloads().some((state) => state.status === 'done'));

        const caseDir = path.join(root, 'community', 'cases', 'community-weekly-insight');
        // 越界 id 在存储层就被拒（处理器预检只是省一次注定失败的调用，真正的闸门在存储）
        expect(() => store.deleteCase('../../outside')).toThrow(/escapes the community case directory/i);
        // 未安装 id（内置案例不在社区目录）同样拒绝
        expect(() => store.deleteCase('weekly-insight')).toThrow(/not installed/i);
        // 已安装的社区案例：目录移除、下载状态清空、isInstalled 立刻为否
        store.deleteCase('community-weekly-insight');
        expect(await dirExists(caseDir)).toBe(false);
        expect(store.listDownloads()).toEqual([]);
        expect(store.isInstalled('community-weekly-insight')).toBe(false);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

/** 读取社区使用记录（usage.json 尚未生成时视为空） */
async function readUsage(root: string): Promise<Record<string, Record<string, string>>> {
    const raw = await fs.readFile(path.join(root, 'community', 'usage.json'), 'utf8').catch(() => '{"cases":{}}');
    return JSON.parse(raw).cases;
}

test('preview channels delegate to the preview manager with validated arguments', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const { manager, injected } = makePreviewManager();
        const { handlers } = register(root, { previewManager: injected });
        // startWebPreview 把本地预览地址回给渲染层，由 webview 加载
        expect(await handlers.get('inspiration:startWebPreview')!(undefined, 'weekly-insight', 0)).toEqual({
            status: 'ok',
            data: { url: 'http://127.0.0.1:4173/' }
        });
        expect(manager.start).toHaveBeenCalledWith('weekly-insight', 0);
        expect((await handlers.get('inspiration:heartbeatWebPreview')!(undefined, 'weekly-insight', 0)).status).toBe(
            'ok'
        );
        expect(manager.heartbeat).toHaveBeenCalledWith('weekly-insight', 0);
        expect((await handlers.get('inspiration:runPreviewCommand')!(undefined, 'weekly-insight', 1)).status).toBe(
            'ok'
        );
        expect(manager.runCommand).toHaveBeenCalledWith('weekly-insight', 1);

        // 非法参数在进入预览管理器之前就被拒绝：不会按未校验的 id 或越界索引启动进程
        const rejected: Array<[string, unknown[]]> = [
            ['inspiration:startWebPreview', ['../weekly-insight', 0]],
            ['inspiration:startWebPreview', ['Weekly_Insight', 0]],
            ['inspiration:startWebPreview', ['weekly-insight', '0']],
            ['inspiration:heartbeatWebPreview', ['weekly-insight', 20]],
            ['inspiration:runPreviewCommand', ['weekly-insight', -1]]
        ];
        for (const [channel, args] of rejected) {
            expect(await handlers.get(channel)!(undefined, ...args)).toEqual({
                status: 'error',
                code: 'invalidRequest'
            });
        }
        expect(manager.start).toHaveBeenCalledTimes(1);
        expect(manager.heartbeat).toHaveBeenCalledTimes(1);
        expect(manager.runCommand).toHaveBeenCalledTimes(1);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('preview channels report invalidRequest for malformed ipc arguments without touching the preview manager', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const { manager, injected } = makePreviewManager();
        const { handlers } = register(root, { previewManager: injected });
        // 非法 case id 与越界条目索引在入参校验处被拦下：错误码是 invalidRequest，
        // 而不是笼统的 prepareFailed（会让渲染层误以为是案例准备出了问题）
        const channels = [
            'inspiration:startWebPreview',
            'inspiration:heartbeatWebPreview',
            'inspiration:runPreviewCommand'
        ];
        for (const channel of channels) {
            for (const args of [
                ['../evil', 0],
                ['Bad_ID', 0],
                ['weekly-insight', 20]
            ]) {
                expect(await handlers.get(channel)!(undefined, ...args)).toEqual({
                    status: 'error',
                    code: 'invalidRequest'
                });
            }
        }
        // 校验失败发生在进入预览管理器之前：没有拉起任何解释器进程
        expect(manager.start).not.toHaveBeenCalled();
        expect(manager.heartbeat).not.toHaveBeenCalled();
        expect(manager.runCommand).not.toHaveBeenCalled();
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('preview channels surface the error codes raised by the preview manager', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const { manager, injected } = makePreviewManager();
        manager.start.mockRejectedValueOnce(new InspirationError('interpreterNotFound'));
        manager.runCommand.mockRejectedValueOnce(new InspirationError('commandStartFailed'));
        const { handlers } = register(root, { previewManager: injected });
        // 渲染层按错误码挑选提示文案（解释器缺失 / 命令启动失败）
        expect(await handlers.get('inspiration:startWebPreview')!(undefined, 'weekly-insight', 0)).toEqual({
            status: 'error',
            code: 'interpreterNotFound'
        });
        expect(await handlers.get('inspiration:runPreviewCommand')!(undefined, 'weekly-insight', 0)).toEqual({
            status: 'error',
            code: 'commandStartFailed'
        });
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('a finished download stops the previews of that case and dispose stops all of them', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const zip = buildCaseZip(MANIFEST);
        const entry = makeEntry({ sha256: sha256(zip) });
        const changed = jest.fn();
        const store = makeStore(root);
        const { manager, injected } = makePreviewManager();
        const { handlers, handle } = register(root, {
            communityStore: store,
            communityFetch: makeZipFetch(zip).fetchImpl,
            onCommunityDownloadsChanged: changed,
            previewManager: injected
        });
        expect((await handlers.get('inspiration:downloadCase')!(undefined, entry)).status).toBe('ok');
        await waitFor(() => donePushes(changed) >= 1);
        // 安装（更新/重装）覆盖案例目录之前，先停掉该案例仍在运行的预览进程
        expect(manager.stopCase).toHaveBeenCalledWith('community-weekly-insight');
        expect(manager.stopCase).toHaveBeenCalledTimes(1);
        // 应用退出：回收所有仍在运行的预览服务
        handle.dispose();
        expect(manager.stopAll).toHaveBeenCalledTimes(1);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('markCaseViewed records the open timestamp only for installed community cases', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const zip = buildCaseZip(MANIFEST);
        const store = makeStore(root);
        const { handlers } = register(root, {
            communityStore: store,
            communityFetch: makeZipFetch(zip).fetchImpl
        });
        // 未安装的 id 与内置案例都不记录
        expect((await handlers.get('inspiration:markCaseViewed')!(undefined, 'community-weekly-insight')).status).toBe(
            'ok'
        );
        expect((await handlers.get('inspiration:markCaseViewed')!(undefined, 'weekly-insight')).status).toBe('ok');
        expect(await readUsage(root)).toEqual({});

        expect(
            (await handlers.get('inspiration:downloadCase')!(undefined, makeEntry({ sha256: sha256(zip) }))).status
        ).toBe('ok');
        await waitForDownload(store, 'done');
        expect((await handlers.get('inspiration:markCaseViewed')!(undefined, 'community-weekly-insight')).status).toBe(
            'ok'
        );
        const record = (await readUsage(root))['community-weekly-insight'];
        expect(record.downloadedAt).toEqual(expect.any(String));
        expect(record.openedAt).toEqual(expect.any(String));
        expect(Date.parse(record.openedAt)).not.toBeNaN();
        // 打开详情不等于「做同款」
        expect(record.reproducedAt).toBeUndefined();
        // 非法 id 直接拒绝，不落到存储层
        expect((await handlers.get('inspiration:markCaseViewed')!(undefined, '../escape')).status).toBe('error');
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('a successful prepare records the reproduced timestamp for community-installed cases only', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const zip = buildCaseZip(MANIFEST);
        const store = makeStore(root);
        const { handlers } = register(root, {
            communityStore: store,
            communityFetch: makeZipFetch(zip).fetchImpl,
            createTask: async () => 'task-1'
        });
        const entry = makeEntry({ sha256: sha256(zip) });
        expect((await handlers.get('inspiration:downloadCase')!(undefined, entry)).status).toBe('ok');
        await waitForDownload(store, 'done');

        // 内置案例「做同款」成功：没有使用记录
        const builtin = await handlers.get('inspiration:prepare')!(undefined, {
            caseId: 'weekly-insight',
            requestId: randomUUID(),
            action: 'task',
            useSampleInputs: true
        });
        expect(builtin.status).toBe('ok');
        expect((await readUsage(root))['weekly-insight']).toBeUndefined();

        // 社区安装案例「做同款」成功：写入 reproducedAt
        const community = await handlers.get('inspiration:prepare')!(undefined, {
            caseId: 'community-weekly-insight',
            requestId: randomUUID(),
            action: 'task',
            useSampleInputs: true
        });
        expect(community.status).toBe('ok');
        const record = (await readUsage(root))['community-weekly-insight'];
        expect(record.downloadedAt).toEqual(expect.any(String));
        expect(record.reproducedAt).toEqual(expect.any(String));
        expect(Date.parse(record.reproducedAt)).not.toBeNaN();
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});
