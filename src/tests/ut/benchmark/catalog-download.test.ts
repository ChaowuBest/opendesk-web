import { jest } from '@jest/globals';

/**
 * 测评集下载中心：
 * - 版本比较与「未安装 / 可更新 / 已是最新」判定是纯函数；
 * - 下载走本地 http 服务，验证进度、安装、同名覆盖更新与失败清理。
 */

jest.unstable_mockModule('../../../main/aikernel/states/global.js', () => ({
    GlobalState: { getInstance: () => ({ taskManagerState: { createTask: jest.fn(), initHarness: jest.fn() } }) }
}));
jest.unstable_mockModule('../../../main/aikernel/agents/registry.js', () => ({
    AgentRegistry: { getMainAgent: () => ({ supportedModes: () => [{ id: 'unlimited' }] }) }
}));
jest.unstable_mockModule('../../../main/aikernel/planning/harness.js', () => ({
    extractAttemptCompletionResult: () => ({ success: true, result: '{}' })
}));
jest.unstable_mockModule('../../../main/utils/logger.js', () => ({
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined }
}));
jest.unstable_mockModule('../../../main/applications/benchmark/script-runtime.js', () => ({
    runScript: async () => ({ ok: true, code: 0, error: '', logError: '' }),
    ScriptExecutionError: class extends Error {
        readonly logError = '';
    }
}));

const { BenchmarkManager } = await import('../../../main/applications/benchmark/manager.js');
const { compareVersions, resolveCatalogInstallState, findLocalDatasetByName } =
    await import('../../../main/applications/benchmark/catalog-common.js');
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import AdmZip from 'adm-zip';
import { setRuntimeLocale } from '../../../locale/index.js';
import type { BenchmarkSummary, InstalledBenchmarkSummary } from '../../../main/applications/benchmark/common.js';

beforeEach(() => {
    setRuntimeLocale('zh-CN');
});

afterEach(() => {
    setRuntimeLocale(null);
});

// ── 纯函数 ───────────────────────────────────────────────────────────────

function makeSummary(patch: Partial<InstalledBenchmarkSummary>): InstalledBenchmarkSummary {
    return {
        id: 'local-1',
        name: 'WorkBuddy Bench',
        description: '',
        homepage: '',
        version: '1.0.0',
        importedAt: 0,
        caseCount: 2,
        tracks: [],
        ...patch
    };
}

describe('compareVersions', () => {
    test('按 SemVer 优先级比较', () => {
        expect(compareVersions('1.0.0', '1.1.0')).toBe(-1);
        expect(compareVersions('1.1.0', '1.0.0')).toBe(1);
        expect(compareVersions('1.10.0', '1.9.0')).toBe(1);
        expect(compareVersions('1.0.1', '1.0.0')).toBe(1);
        expect(compareVersions('v1.2.3', '1.2.3')).toBe(0);
        expect(compareVersions('2.0.0', '2.0.0')).toBe(0);
        // 构建元数据不参与优先级
        expect(compareVersions('1.2.3+build.5', '1.2.3')).toBe(0);
    });

    test('预发布版本低于同号正式版', () => {
        expect(compareVersions('1.2.3-beta', '1.2.3')).toBe(-1);
        expect(compareVersions('1.2.3-alpha', '1.2.3-beta')).toBe(-1);
        expect(compareVersions('1.2.3-rc.1', '1.2.4')).toBe(-1);
    });

    test('无法解析成版本的字符串视为最低优先级', () => {
        // 历史数据里的自由文本版本（如 2024-09）不再参与数值切段比较
        expect(compareVersions('2024-09', '1.0.0')).toBe(-1);
        expect(compareVersions('1.0.0', '2024-09')).toBe(1);
        expect(compareVersions('', '1.0.0')).toBe(-1);
        expect(compareVersions('', '')).toBe(0);
    });
});

describe('resolveCatalogInstallState', () => {
    const entry = { name: 'WorkBuddy Bench', version: '1.1.0' };

    test('本地没有同名测评集时是未安装', () => {
        expect(resolveCatalogInstallState(entry, [])).toBe('not-installed');
        expect(resolveCatalogInstallState(entry, [makeSummary({ name: 'Other' })])).toBe('not-installed');
    });

    test('本地版本更低时可更新', () => {
        expect(resolveCatalogInstallState(entry, [makeSummary({ version: '1.0.0' })])).toBe('update-available');
    });

    test('本地版本不低于清单版本时已是最新', () => {
        expect(resolveCatalogInstallState(entry, [makeSummary({ version: '1.1.0' })])).toBe('installed');
        expect(resolveCatalogInstallState(entry, [makeSummary({ version: '2.0.0' })])).toBe('installed');
    });

    test('按名称匹配时忽略大小写与首尾空白', () => {
        const local = makeSummary({ name: '  workbuddy bench ' });
        expect(findLocalDatasetByName([local], 'WorkBuddy Bench')).toBe(local);
        expect(resolveCatalogInstallState(entry, [local])).toBe('update-available');
    });
});

// ── 下载与安装 ───────────────────────────────────────────────────────────

function writeDataset(rootDir: string, options: { name: string; version: string; cases?: number }): void {
    const trackId = 'track-a';
    const caseCount = options.cases ?? 2;
    fs.mkdirSync(path.join(rootDir, 'tracks', trackId), { recursive: true });
    fs.writeFileSync(
        path.join(rootDir, 'dataset.json'),
        JSON.stringify({
            name: options.name,
            description: 'fixture',
            homepage: 'https://example.com',
            version: options.version,
            tracks: [{ id: trackId, name: trackId }]
        })
    );
    fs.writeFileSync(path.join(rootDir, 'tracks', trackId, 'track.json'), '{}');
    for (let index = 1; index <= caseCount; index += 1) {
        const caseDir = path.join(rootDir, 'tracks', trackId, `case-${index}`);
        fs.mkdirSync(caseDir, { recursive: true });
        fs.writeFileSync(path.join(caseDir, 'case.json'), JSON.stringify({ name: `case-${index}` }));
        fs.writeFileSync(path.join(caseDir, 'run.md'), 'run instruction');
        fs.writeFileSync(path.join(caseDir, 'verify.md'), 'verify instruction');
    }
}

function zipDir(sourceDir: string, rootName: string): Buffer {
    const zip = new AdmZip();
    zip.addLocalFolder(sourceDir, rootName);
    return zip.toBuffer();
}

interface StaticServer {
    baseUrl: string;
    close: () => Promise<void>;
}

async function startServer(routes: Record<string, Buffer | null>): Promise<StaticServer> {
    const server = http.createServer((request, response) => {
        const body = routes[request.url ?? ''];
        if (!body) {
            response.writeHead(404, { 'content-type': 'text/plain' });
            response.end('not found');
            return;
        }
        response.writeHead(200, { 'content-length': String(body.length), 'content-type': 'application/zip' });
        response.end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    return {
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((resolve) => server.close(() => resolve()))
    };
}

function makeEntry(baseUrl: string, options: { version: string; fileName?: string }): BenchmarkSummary {
    return {
        id: 'workbuddy-bench',
        name: 'WorkBuddy Bench',
        description: 'fixture dataset',
        homepage: 'https://example.com',
        version: options.version,
        downloadUrl: `${baseUrl}/${options.fileName ?? 'workbuddy-bench.zip'}`,
        tracks: [{ id: 'track-a', name: 'track-a' }]
    };
}

function makeManager(): { manager: InstanceType<typeof BenchmarkManager>; dataDir: string } {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'benchmark-download-'));
    const manager = new BenchmarkManager(dataDir);
    manager.init();
    return { manager, dataDir };
}

function tmpFiles(dataDir: string): string[] {
    return fs.readdirSync(path.join(dataDir, 'tmp'));
}

/** 清单项 id 只在同一 registry 内唯一，下载一律带上 registry 名 */
function download(
    manager: InstanceType<typeof BenchmarkManager>,
    entry: BenchmarkSummary,
    options: { fetchImpl?: typeof fetch; stallTimeoutMs?: number } = {}
) {
    return manager.downloadDataset(entry, { registryName: 'official', ...options });
}

async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<void> {
    const start = Date.now();
    while (!condition()) {
        if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

describe('BenchmarkManager 测评集下载', () => {
    test.each([
        ['BZIP2', '不支持此 ZIP 压缩方式'],
        ['encrypted', '不支持加密的 ZIP 文件']
    ])('ZIP 条目使用 %s 时给出具体原因，不误报文件损坏', async (kind, message) => {
        const { manager, dataDir } = makeManager();
        try {
            const archive = path.join(dataDir, 'unsupported.zip');
            const zip = new AdmZip();
            zip.addFile('dataset.json', Buffer.from('{}'));
            const { header } = zip.getEntry('dataset.json')!;
            if (kind === 'BZIP2') header.method = 12;
            else header.flags |= 1;
            zip.writeZip(archive);
            await expect(manager.importDataset(archive)).rejects.toThrow(message);
            expect(tmpFiles(dataDir)).toEqual([]);
        } finally {
            fs.rmSync(dataDir, { recursive: true, force: true });
        }
    });

    test('损坏的 ZIP 返回本地化错误且清理临时目录', async () => {
        const { manager, dataDir } = makeManager();
        try {
            const archive = path.join(dataDir, 'bad.zip');
            fs.writeFileSync(archive, 'invalid');
            await expect(manager.importDataset(archive)).rejects.toThrow('无效或损坏的 ZIP 文件');
            expect(tmpFiles(dataDir)).toEqual([]);
        } finally {
            fs.rmSync(dataDir, { recursive: true, force: true });
        }
    });

    test('下载 zip 后自动安装，并实时上报进度', async () => {
        const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'benchmark-src-'));
        writeDataset(path.join(fixtureDir, 'workbuddy-bench'), { name: 'WorkBuddy Bench', version: '1.0.0' });
        const archive = zipDir(fixtureDir, 'workbuddy-bench');
        const server = await startServer({ '/workbuddy-bench.zip': archive });

        const { manager, dataDir } = makeManager();
        const snapshots: Array<{ status: string; received: number; total: number | null }> = [];
        let datasetChangeCount = 0;
        manager.onChange(() => {
            datasetChangeCount += 1;
        });
        // 下载进度走独立一路：混进 onChange 会让渲染层整页重建（打散卡片 hover）
        manager.onDownloadChange(() => {
            for (const state of manager.listDownloads()) {
                snapshots.push({ status: state.status, received: state.receivedBytes, total: state.totalBytes });
            }
        });
        const datasetChangesBeforeDownload = datasetChangeCount;

        try {
            const summary = await download(manager, makeEntry(server.baseUrl, { version: '1.0.0' }));
            expect(summary.name).toBe('WorkBuddy Bench');
            expect(summary.version).toBe('1.0.0');
            expect(summary.caseCount).toBe(2);

            const datasets = manager.listDatasets();
            expect(datasets).toHaveLength(1);
            expect(datasets[0].id).toBe(summary.id);
            expect(fs.existsSync(path.join(dataDir, 'datasets', summary.id, 'dataset.json'))).toBe(true);

            // 进度：下载 → 安装 → 完成，每个阶段都对外发过通知
            const states = manager.listDownloads();
            expect(states).toHaveLength(1);
            expect(states[0]).toMatchObject({
                registryName: 'official',
                catalogId: 'workbuddy-bench',
                status: 'done',
                totalBytes: archive.length
            });
            expect(states[0].receivedBytes).toBe(archive.length);
            expect(snapshots.some((item) => item.status === 'installing')).toBe(true);
            expect(snapshots.some((item) => item.status === 'done')).toBe(true);
            // 装完之后才通知「测评集变了」，进度本身不算
            expect(datasetChangeCount).toBe(datasetChangesBeforeDownload + 1);

            // 下载用的临时压缩包不残留
            expect(tmpFiles(dataDir).filter((name) => name.startsWith('download-'))).toEqual([]);
        } finally {
            await server.close();
        }
    });

    test('下载过程中按已接收字节上报进度', async () => {
        const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'benchmark-src-'));
        writeDataset(path.join(fixtureDir, 'workbuddy-bench'), { name: 'WorkBuddy Bench', version: '1.0.0' });
        const archive = zipDir(fixtureDir, 'workbuddy-bench');
        const half = Math.floor(archive.length / 2);

        // 用可控的流模拟慢速下载：推完前半段后停下来检查主进程里的进度状态
        let push: ((chunk: Uint8Array | null) => void) | null = null;
        const fetchImpl = (async () =>
            new Response(
                new ReadableStream<Uint8Array>({
                    start(controller) {
                        push = (chunk) => {
                            if (chunk) controller.enqueue(chunk);
                            else controller.close();
                        };
                        controller.enqueue(new Uint8Array(archive.subarray(0, half)));
                    }
                }),
                { status: 200, headers: { 'content-length': String(archive.length) } }
            )) as unknown as typeof fetch;

        const { manager } = makeManager();
        const pending = download(manager, makeEntry('http://127.0.0.1/mock.zip', { version: '1.0.0' }), {
            fetchImpl
        });

        await waitFor(() => manager.listDownloads()[0]?.receivedBytes === half);
        expect(manager.listDownloads()[0]).toMatchObject({
            status: 'downloading',
            receivedBytes: half,
            totalBytes: archive.length,
            error: ''
        });

        push!(new Uint8Array(archive.subarray(half)));
        push!(null);
        const summary = await pending;
        expect(summary.caseCount).toBe(2);
        expect(manager.listDatasets()).toHaveLength(1);
        expect(manager.listDownloads()[0]).toMatchObject({
            status: 'done',
            receivedBytes: archive.length,
            totalBytes: archive.length
        });
    });

    test('已安装同名测评集时按更新覆盖，沿用原 datasetId', async () => {
        const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'benchmark-src-'));
        writeDataset(path.join(fixtureDir, 'v1'), { name: 'WorkBuddy Bench', version: '1.0.0' });
        writeDataset(path.join(fixtureDir, 'v2'), { name: 'WorkBuddy Bench', version: '1.1.0', cases: 3 });
        const server = await startServer({
            '/workbuddy-bench-1.0.zip': zipDir(path.join(fixtureDir, 'v1'), 'workbuddy-bench'),
            '/workbuddy-bench-1.1.zip': zipDir(path.join(fixtureDir, 'v2'), 'workbuddy-bench')
        });
        const { manager } = makeManager();

        try {
            const first = await download(
                manager,
                makeEntry(server.baseUrl, { version: '1.0.0', fileName: 'workbuddy-bench-1.0.zip' })
            );
            expect(manager.listDatasets()[0]).toMatchObject({ id: first.id, version: '1.0.0' });

            // 清单版本更高 → 界面会给「更新」
            const listBefore = manager.listDatasets();
            expect(resolveCatalogInstallState({ name: 'WorkBuddy Bench', version: '1.1.0' }, listBefore)).toBe(
                'update-available'
            );

            const updated = await download(
                manager,
                makeEntry(server.baseUrl, { version: '1.1.0', fileName: 'workbuddy-bench-1.1.zip' })
            );
            expect(updated.id).toBe(first.id);
            expect(updated.version).toBe('1.1.0');
            expect(updated.caseCount).toBe(3);
            const datasets = manager.listDatasets();
            expect(datasets).toHaveLength(1);
            expect(datasets[0]).toMatchObject({ id: first.id, version: '1.1.0', caseCount: 3 });
        } finally {
            await server.close();
        }
    });

    test('下载失败时记录失败状态且不安装', async () => {
        const server = await startServer({});
        const { manager, dataDir } = makeManager();

        try {
            await expect(download(manager, makeEntry(server.baseUrl, { version: '1.0.0' }))).rejects.toThrow();
            expect(manager.listDatasets()).toEqual([]);
            const state = manager.listDownloads()[0];
            expect(state.status).toBe('failed');
            expect(state.error).toContain('404');
            expect(tmpFiles(dataDir).filter((name) => name.startsWith('download-'))).toEqual([]);
        } finally {
            await server.close();
        }
    });

    test('压缩包内的测评集与清单名称不一致时拒绝安装', async () => {
        const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'benchmark-src-'));
        writeDataset(path.join(fixtureDir, 'other'), { name: 'Somebody Else Bench', version: '1.0.0' });
        const server = await startServer({ '/workbuddy-bench.zip': zipDir(fixtureDir, 'other') });
        const { manager } = makeManager();

        try {
            await expect(download(manager, makeEntry(server.baseUrl, { version: '1.0.0' }))).rejects.toThrow(
                'WorkBuddy Bench'
            );
            expect(manager.listDatasets()).toEqual([]);
        } finally {
            await server.close();
        }
    });

    test('压缩包内版本号不是 SemVer 时拒绝安装', async () => {
        const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'benchmark-src-'));
        writeDataset(path.join(fixtureDir, 'legacy'), { name: 'WorkBuddy Bench', version: '2024-09' });
        const server = await startServer({
            '/workbuddy-bench.zip': zipDir(path.join(fixtureDir, 'legacy'), 'workbuddy-bench')
        });
        const { manager } = makeManager();

        try {
            // 自由文本版本一旦装进本地，就永远比清单里的 SemVer 版本低、每次都提示更新，
            // 所以在安装入口就拦住（历史已装数据只在读取时放行）
            await expect(download(manager, makeEntry(server.baseUrl, { version: '1.0.0' }))).rejects.toThrow('SemVer');
            expect(manager.listDatasets()).toEqual([]);
        } finally {
            await server.close();
        }
    });

    test('更新失败时不破坏本地已安装的测评集', async () => {
        const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'benchmark-src-'));
        writeDataset(path.join(fixtureDir, 'v1'), { name: 'WorkBuddy Bench', version: '1.0.0' });
        writeDataset(path.join(fixtureDir, 'broken'), { name: 'WorkBuddy Bench', version: '1.1.0', cases: 0 });
        const server = await startServer({
            '/workbuddy-bench-1.0.zip': zipDir(path.join(fixtureDir, 'v1'), 'workbuddy-bench'),
            '/workbuddy-bench-1.1.zip': zipDir(path.join(fixtureDir, 'broken'), 'workbuddy-bench')
        });
        const { manager, dataDir } = makeManager();

        try {
            const first = await download(
                manager,
                makeEntry(server.baseUrl, { version: '1.0.0', fileName: 'workbuddy-bench-1.0.zip' })
            );
            // 新包一个用例都没有 → 安装失败，旧版本必须原地还在
            await expect(
                download(manager, makeEntry(server.baseUrl, { version: '1.1.0', fileName: 'workbuddy-bench-1.1.zip' }))
            ).rejects.toThrow();

            const datasets = manager.listDatasets();
            expect(datasets).toHaveLength(1);
            expect(datasets[0]).toMatchObject({ id: first.id, version: '1.0.0', caseCount: 2 });
            expect(fs.existsSync(path.join(dataDir, 'datasets', first.id, 'dataset.json'))).toBe(true);
        } finally {
            await server.close();
        }
    });

    test('更新时新目录换位失败会回滚，旧测评集不会丢', async () => {
        const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'benchmark-src-'));
        writeDataset(path.join(fixtureDir, 'v1'), { name: 'WorkBuddy Bench', version: '1.0.0' });
        writeDataset(path.join(fixtureDir, 'v2'), { name: 'WorkBuddy Bench', version: '1.1.0', cases: 3 });
        const server = await startServer({
            '/workbuddy-bench-1.0.zip': zipDir(path.join(fixtureDir, 'v1'), 'workbuddy-bench'),
            '/workbuddy-bench-1.1.zip': zipDir(path.join(fixtureDir, 'v2'), 'workbuddy-bench')
        });
        const { manager, dataDir } = makeManager();

        try {
            const first = await download(
                manager,
                makeEntry(server.baseUrl, { version: '1.0.0', fileName: 'workbuddy-bench-1.0.zip' })
            );
            // Windows 上杀毒/索引进程短暂占用目标目录时 rename 会失败，模拟这一步
            const realRenameSync = fs.renameSync;
            let armed = true;
            (fs as any).renameSync = (from: string, to: string) => {
                if (armed && path.dirname(to) === path.join(dataDir, 'datasets')) {
                    armed = false;
                    throw new Error('EPERM: 目标被占用');
                }
                return realRenameSync(from, to);
            };
            try {
                await expect(
                    download(
                        manager,
                        makeEntry(server.baseUrl, { version: '1.1.0', fileName: 'workbuddy-bench-1.1.zip' })
                    )
                ).rejects.toThrow();
            } finally {
                (fs as any).renameSync = realRenameSync;
            }

            const datasets = manager.listDatasets();
            expect(datasets).toHaveLength(1);
            expect(datasets[0]).toMatchObject({ id: first.id, version: '1.0.0', caseCount: 2 });
            expect(fs.existsSync(path.join(dataDir, 'datasets', first.id, 'dataset.json'))).toBe(true);
            // 回滚用的备份目录不能留在 tmp 里
            expect(tmpFiles(dataDir).filter((name) => name.startsWith('replace-'))).toEqual([]);
        } finally {
            await server.close();
        }
    });

    test('传输停滞时按超时失败，不把下载状态永久卡在 downloading', async () => {
        // 推完一个 chunk 后既不 close 也不 error，模拟连接假死
        const fetchImpl = (async () =>
            new Response(
                new ReadableStream<Uint8Array>({
                    start(controller) {
                        controller.enqueue(new Uint8Array([1, 2, 3]));
                    }
                }),
                { status: 200 }
            )) as unknown as typeof fetch;

        const { manager, dataDir } = makeManager();
        await expect(
            download(manager, makeEntry('http://127.0.0.1/mock.zip', { version: '1.0.0' }), {
                fetchImpl,
                stallTimeoutMs: 80
            })
        ).rejects.toThrow('下载连接长时间没有响应');

        expect(manager.listDatasets()).toEqual([]);
        const state = manager.listDownloads()[0];
        expect(state.status).toBe('failed');
        // 失败后能重试：状态没有停在 downloading
        expect(state.receivedBytes).toBe(3);
        expect(tmpFiles(dataDir).filter((name) => name.startsWith('download-'))).toEqual([]);
    });

    test('传输停滞时关掉下载文件的句柄，不把句柄留到 GC 才释放', async () => {
        // 假死连接：推一个 chunk 后既不 close 也不 error，且忽略 abort 信号
        const fetchImpl = (async () =>
            new Response(
                new ReadableStream<Uint8Array>({
                    start(controller) {
                        controller.enqueue(new Uint8Array([1, 2, 3]));
                    }
                }),
                { status: 200 }
            )) as unknown as typeof fetch;

        const { manager } = makeManager();
        const realOpen = fs.promises.open.bind(fs.promises);
        const opened: Array<{ stat: () => Promise<unknown> }> = [];
        const openSpy = jest.spyOn(fs.promises, 'open').mockImplementation((async (...args: unknown[]) => {
            const handle = await (realOpen as any)(...args);
            opened.push(handle);
            return handle;
        }) as unknown as typeof fs.promises.open);

        try {
            await expect(
                download(manager, makeEntry('http://127.0.0.1/mock.zip', { version: '1.0.0' }), {
                    fetchImpl,
                    stallTimeoutMs: 80
                })
            ).rejects.toThrow('下载连接长时间没有响应');
        } finally {
            openSpy.mockRestore();
        }

        // 下载任务挂在 for-await 上等一个永远不会来的 chunk：看门狗要主动关掉句柄，
        // 否则它要等到 GC 才被关闭（Node 会报 "FileHandle object was closed during
        // garbage collection"，在 CI 上表现为随机某个文件随机失败）
        expect(opened).toHaveLength(1);
        const isClosed = async () => {
            try {
                await opened[0].stat();
                return false;
            } catch {
                return true;
            }
        };
        const deadline = Date.now() + 1000;
        while (!(await isClosed()) && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(await isClosed()).toBe(true);
    });

    test('连响应头都拿不到时也会超时失败', async () => {
        // 连接建起来但服务端一直不回响应头，fetch 永远不 settle
        const fetchImpl = (() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
        const { manager } = makeManager();

        await expect(
            download(manager, makeEntry('http://127.0.0.1/mock.zip', { version: '1.0.0' }), {
                fetchImpl,
                stallTimeoutMs: 60
            })
        ).rejects.toThrow('下载连接长时间没有响应');
        expect(manager.listDownloads()[0].status).toBe('failed');
    });

    test('Git LFS 仓库的 raw 直链返回 pointer 时解引用后照常下载', async () => {
        const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'benchmark-src-'));
        writeDataset(path.join(fixtureDir, 'workbuddy-bench'), { name: 'WorkBuddy Bench', version: '1.0.0' });
        const archive = zipDir(fixtureDir, 'workbuddy-bench');
        const pointer = [
            'version https://git-lfs.github.com/spec/v1',
            'oid sha256:28042189c69e9905ec5daa27496170f7651d6d7d1b769b4af2a7640dab6a0012',
            `size ${archive.length}`,
            ''
        ].join('\n');

        // 模拟 Git LFS 托管三件套：raw 直链给 pointer、batch 端点给 CDN 直链、CDN 给真身
        let batchRequests = 0;
        let port = 0;
        const server = http.createServer((request, response) => {
            const url = request.url ?? '';
            if (url === '/org/repo/raw/main/workbuddy-bench.zip') {
                response.writeHead(200, { 'content-type': 'text/plain;charset=utf-8' });
                response.end(pointer);
                return;
            }
            if (url === '/org/repo.git/info/lfs/objects/batch' && request.method === 'POST') {
                batchRequests += 1;
                request.resume();
                response.writeHead(200, { 'content-type': 'application/vnd.git-lfs+json' });
                response.end(
                    JSON.stringify({
                        objects: [{ actions: { download: { href: `http://127.0.0.1:${port}/lfs-object` } } }]
                    })
                );
                return;
            }
            if (url === '/lfs-object') {
                response.writeHead(200, {
                    'content-length': String(archive.length),
                    'content-type': 'application/zip'
                });
                response.end(archive);
                return;
            }
            response.writeHead(404, { 'content-type': 'text/plain' });
            response.end('not found');
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        port = typeof address === 'object' && address ? address.port : 0;
        const baseUrl = `http://127.0.0.1:${port}`;

        const { manager, dataDir } = makeManager();
        try {
            const summary = await download(
                manager,
                makeEntry(`${baseUrl}/org/repo/raw/main`, { version: '1.0.0', fileName: 'workbuddy-bench.zip' })
            );
            expect(summary.name).toBe('WorkBuddy Bench');
            expect(summary.caseCount).toBe(2);
            expect(manager.listDatasets()).toHaveLength(1);
            expect(batchRequests).toBe(1);
            expect(tmpFiles(dataDir).filter((name) => name.startsWith('download-'))).toEqual([]);
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });
});
