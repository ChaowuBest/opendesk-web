import { afterEach, beforeAll, expect, jest, test } from '@jest/globals';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { InspirationCommunityCaseEntry } from '../../../main/applications/inspiration/common.js';

jest.unstable_mockModule('../../../main/applications/registry.js', () => ({ ApplicationRegistry: {} }));
jest.unstable_mockModule('../../../main/aikernel/agents/registry.js', () => ({ AgentRegistry: {} }));
jest.unstable_mockModule('../../../main/aikernel/skill.js', () => ({ SkillRegistry: {} }));

type InspirationElectronOptions = Parameters<
    typeof import('../../../main/applications/inspiration/electron.js').registerInspirationHandlers
>[0];

let registerInspirationHandlers: typeof import('../../../main/applications/inspiration/electron.js').registerInspirationHandlers;
let resetCommunityCatalogCache: typeof import('../../../main/applications/inspiration/community.js').resetCommunityCatalogCache;
let CommunityInspirationStore: typeof import('../../../main/applications/inspiration/community.js').CommunityInspirationStore;

beforeAll(async () => {
    ({ registerInspirationHandlers } = await import('../../../main/applications/inspiration/electron.js'));
    ({ resetCommunityCatalogCache, CommunityInspirationStore } =
        await import('../../../main/applications/inspiration/community.js'));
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
    kind: 'recipe',
    title: { 'zh-CN': '让数据变成下一步行动', 'en-US': 'Turn your data into a next step' },
    description: { 'zh-CN': '把一份 CSV 变成清晰的经营周报。', 'en-US': 'Turn a CSV into a clear weekly report.' },
    category: 'analysis',
    author: { name: 'OpenDesk Team', source: 'remote' },
    preview: {
        files: [
            {
                path: 'assets/report.html',
                type: 'html',
                title: { 'zh-CN': '可视化周报', 'en-US': 'Visual weekly report' }
            }
        ]
    },
    recipe: {
        prompt: { 'zh-CN': '生成经营周报。', 'en-US': 'Create a weekly business report.' },
        agentRef: null,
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
    outputs: [
        { path: 'report.html', type: 'html', preview: 'browser' },
        { path: 'report.md', type: 'markdown' }
    ]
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
        kind: 'recipe',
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

function makeStore(root: string): InstanceType<typeof CommunityInspirationStore> {
    const store = new CommunityInspirationStore(path.join(root, 'community'));
    store.init();
    return store;
}

interface Registered {
    handlers: Map<string, (...args: any[]) => any>;
    options: InspirationElectronOptions;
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
    registerInspirationHandlers(options);
    return { handlers, options };
}

async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
    const start = Date.now();
    while (!condition()) {
        if (Date.now() - start > timeoutMs) throw new Error('condition not met within timeout');
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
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

test('downloadCase installs the case, pushes progress, notifies and refreshes the merged catalog', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-community-electron-'));
    try {
        const zip = buildCaseZip(MANIFEST);
        const entry = makeEntry({ sha256: sha256(zip) });
        const { fetchImpl } = makeZipFetch(zip);
        const changed = jest.fn();
        const finished = jest.fn();
        const { handlers } = register(root, {
            communityStore: makeStore(root),
            communityFetch: fetchImpl,
            onCommunityDownloadsChanged: changed,
            onCommunityDownloadFinished: finished
        });
        const listCases = handlers.get('inspiration:listCases')!;
        const before = await listCases(undefined);
        expect(before.status).toBe('ok');
        expect(before.data.some((c: any) => c.id === 'community-weekly-insight')).toBe(false);

        const reply = await handlers.get('inspiration:downloadCase')!(undefined, entry);
        // 下载是后台进行的，通道立即返回，进度靠 downloadsChanged 推送
        expect(reply).toEqual({ status: 'ok', data: { caseId: 'community-weekly-insight' } });

        await waitFor(() => finished.mock.calls.length > 0);
        expect(finished).toHaveBeenCalledWith({
            caseId: 'community-weekly-insight',
            title: 'Turn your data into a next step',
            success: true,
            error: ''
        });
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
        const finished = jest.fn();
        const { handlers } = register(root, {
            communityStore: makeStore(root),
            communityFetch: fetchImpl,
            onCommunityDownloadFinished: finished
        });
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
        await waitFor(() => finished.mock.calls.length > 0);
        expect(finished.mock.calls[0][0]).toMatchObject({ caseId: 'community-weekly-insight', success: false });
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
