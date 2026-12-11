import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import AdmZip from 'adm-zip';
import {
    CommunityInspirationStore,
    type CommunityDownloadState
} from '../../../../main/applications/inspiration/community.js';
import type { InspirationCommunityCaseEntry } from '../../../../main/applications/inspiration/common.js';
import { RateLimitedError } from '../../../../utils/rate-limit.js';

/**
 * 社区灵感案例的下载与安装：
 * - 下载走注入的 fetchImpl（不需要真实网络），压缩包用 AdmZip 现场构造；
 * - 落位前先做 sha256 校验与 zip-slip 防护，坏包绝不污染已安装案例；
 * - 同一案例重复下载互斥，更新时覆盖目录并沿用案例 id。
 */

const MANIFEST = {
    schemaVersion: 1,
    id: 'weekly-insight',
    version: 1,
    title: { 'zh-CN': '让数据变成下一步行动', 'en-US': 'Turn your data into a next step' },
    description: {
        'zh-CN': '把一份 CSV 变成清晰的经营周报。',
        'en-US': 'Turn a CSV into a clear weekly report.'
    },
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
        { path: 'report.html', type: 'html' },
        { path: 'report.md', type: 'markdown' }
    ]
};

function manifestVersion(version: number): object {
    return { ...structuredClone(MANIFEST), version };
}

function buildCaseZip(manifest: object, files: Record<string, string> = {}): Buffer {
    const zip = new AdmZip();
    zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest)));
    zip.addFile('assets/report.html', Buffer.from('<html>weekly report</html>'));
    zip.addFile('assets/sample.csv', Buffer.from('week,revenue\n1,100\n'));
    for (const [name, content] of Object.entries(files)) {
        zip.addFile(name, Buffer.from(content));
    }
    return zip.toBuffer();
}

function sha256(buffer: Buffer): string {
    return createHash('sha256').update(buffer).digest('hex');
}

function makeZipFetch(body: Buffer, status = 200): { fetchImpl: typeof fetch; calls: string[] } {
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return new Response(new Uint8Array(body), {
            status,
            headers: { 'content-length': String(body.byteLength), 'content-type': 'application/zip' }
        });
    }) as unknown as typeof fetch;
    return { fetchImpl, calls };
}

function makeEntry(zip: Buffer, patch: Partial<InspirationCommunityCaseEntry> = {}): InspirationCommunityCaseEntry {
    return {
        id: 'weekly-insight',
        version: 1,
        title: { 'zh-CN': '让数据变成下一步行动', 'en-US': 'Turn your data into a next step' },
        description: { 'zh-CN': '把一份 CSV 变成清晰的经营周报。', 'en-US': 'Turn a CSV into a clear weekly report.' },
        category: 'analysis',
        // 真实流程中清单条目经 schema 解析后必带 languages（缺省兜底 zh-CN），与包内 manifest 兜底一致
        languages: ['zh-CN'],
        downloadUrl:
            'https://gitcode.com/openharmony-robot/OpenDesk/releases/download/inspiration/weekly-insight-v1.zip',
        sha256: sha256(zip),
        ...patch
    };
}

function makeStore(): { store: CommunityInspirationStore; root: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-inspiration-community-store-'));
    const store = new CommunityInspirationStore(root);
    store.init();
    return { store, root };
}

function casesRoot(root: string): string {
    return path.join(root, 'cases');
}

async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
    const start = Date.now();
    while (!condition()) {
        if (Date.now() - start > timeoutMs) throw new Error('condition not met in time');
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

const stores: Array<{ root: string }> = [];

beforeEach(() => {
    stores.length = 0;
});

afterEach(() => {
    for (const item of stores) {
        fs.rmSync(item.root, { recursive: true, force: true });
    }
});

function track(root: string): string {
    stores.push({ root });
    return root;
}

// ── 下载安装 ─────────────────────────────────────────────────────────────

test('records the installation channel next to the manifest', async () => {
    const zip = buildCaseZip(MANIFEST);
    const { store, root } = makeStore();
    track(root);
    const { fetchImpl } = makeZipFetch(zip);

    // 从某个渠道下载安装：案例目录里记录来源渠道，渠道页签据此过滤展示
    const manifest = await store.downloadCase(makeEntry(zip), { fetchImpl, channelId: 'channel-1' });

    const channelPath = path.join(casesRoot(root), manifest.id, 'channel.json');
    const record = JSON.parse(fs.readFileSync(channelPath, 'utf8')) as { channelId?: string };
    assert.equal(record.channelId, 'channel-1');
    const installed = store.listInstalledCases();
    assert.equal(installed.find((item) => item.manifest.id === manifest.id)?.channelId, 'channel-1');
});

test('replacing a case updates its recorded channel to the latest download', async () => {
    const v1 = buildCaseZip(MANIFEST);
    const { store, root } = makeStore();
    track(root);
    await store.downloadCase(makeEntry(v1), { fetchImpl: makeZipFetch(v1).fetchImpl, channelId: 'channel-1' });

    // 从另一个渠道更新同一案例：渠道归属跟随最新一次下载
    const v2 = buildCaseZip(manifestVersion(2));
    const manifest = await store.downloadCase(makeEntry(v2, { version: 2, sha256: sha256(v2) }), {
        fetchImpl: makeZipFetch(v2).fetchImpl,
        channelId: 'channel-2'
    });

    const installed = store.listInstalledCases();
    assert.equal(installed.find((item) => item.manifest.id === manifest.id)?.channelId, 'channel-2');
});

test('downloads and installs a case into the store directory', async () => {
    const zip = buildCaseZip(MANIFEST);
    const { store, root } = makeStore();
    track(root);
    const { fetchImpl } = makeZipFetch(zip);

    const manifest = await store.downloadCase(makeEntry(zip), { fetchImpl });

    assert.equal(manifest.id, 'weekly-insight');
    assert.equal(manifest.version, 1);
    assert.equal(
        fs.readFileSync(path.join(casesRoot(root), 'weekly-insight', 'assets', 'report.html'), 'utf8'),
        '<html>weekly report</html>'
    );
    assert.equal(store.isInstalled('weekly-insight'), true);
    assert.equal(store.isInstalled('other-case'), false);
    // 下载压缩包与解压临时目录都已清理
    assert.deepEqual(fs.readdirSync(path.join(root, 'tmp')), []);
    assert.deepEqual(fs.readdirSync(casesRoot(root)), ['weekly-insight']);
});

test('rejects an archive whose checksum does not match the catalog', async () => {
    const zip = buildCaseZip(MANIFEST);
    const { store, root } = makeStore();
    track(root);
    const { fetchImpl } = makeZipFetch(zip);

    await assert.rejects(store.downloadCase(makeEntry(zip, { sha256: '0'.repeat(64) }), { fetchImpl }), /checksum/i);
    assert.equal(fs.existsSync(casesRoot(root)), false);
    assert.equal(store.listDownloads()[0]?.status, 'failed');
});

test('rejects zip-slip entries and leaves nothing behind', async () => {
    const zip = buildCaseZip(MANIFEST);
    const hostile = new AdmZip();
    hostile.addFile('manifest.json', Buffer.from(JSON.stringify(MANIFEST)));
    hostile.addFile('evil.txt', Buffer.from('escaped'));
    // AdmZip 写入时会清洗 `../` 前缀，绕过 addFile 用原始 setter 造出真正的越界条目
    const slip = hostile.getEntries().find((entry) => entry.entryName === 'evil.txt');
    assert.ok(slip);
    slip.entryName = '../evil.txt';
    const hostileBytes = hostile.toBuffer();
    const { store, root } = makeStore();
    track(root);
    const { fetchImpl } = makeZipFetch(hostileBytes);

    await assert.rejects(
        store.downloadCase(makeEntry(hostileBytes, { sha256: sha256(hostileBytes) }), { fetchImpl }),
        /illegal path/i
    );
    assert.equal(fs.existsSync(casesRoot(root)), false);
    assert.equal(fs.existsSync(path.join(root, 'evil.txt')), false);
    assert.deepEqual(fs.readdirSync(path.join(root, 'tmp')), []);
});

test('reports download progress and the final installed state', async () => {
    const zip = buildCaseZip(MANIFEST);
    const { store } = makeStore();
    const snapshots: CommunityDownloadState[][] = [];
    store.onDownloadChange(() => snapshots.push(store.listDownloads()));

    await store.downloadCase(makeEntry(zip), { fetchImpl: makeZipFetch(zip).fetchImpl });

    const states = snapshots.at(-1) ?? [];
    assert.equal(states[0]?.status, 'done');
    assert.equal(states[0]?.receivedBytes, zip.byteLength);
    assert.equal(states[0]?.totalBytes, zip.byteLength);
    // 下载过程至少上报过一次进行中状态
    assert.ok(snapshots.some((batch) => batch[0]?.status === 'downloading'));
});

test('rejects concurrent downloads of the same case', async () => {
    const zip = buildCaseZip(MANIFEST);
    const { store } = makeStore();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const slowFetch = (async () => {
        await gate;
        return new Response(new Uint8Array(zip), {
            headers: { 'content-length': String(zip.byteLength), 'content-type': 'application/zip' }
        });
    }) as unknown as typeof fetch;

    const entry = makeEntry(zip);
    const first = store.downloadCase(entry, { fetchImpl: slowFetch });
    await waitFor(() => store.listDownloads()[0]?.status === 'downloading');
    await assert.rejects(store.downloadCase(entry, { fetchImpl: slowFetch }), /already being downloaded/i);
    release();
    await first;
    assert.equal(store.isInstalled('weekly-insight'), true);
});

test('replaces an installed case with a newer version', async () => {
    const v1 = buildCaseZip(MANIFEST, { 'assets/only-in-v1.txt': 'old' });
    const v2 = buildCaseZip(manifestVersion(2));
    const { store, root } = makeStore();
    track(root);
    await store.downloadCase(makeEntry(v1), { fetchImpl: makeZipFetch(v1).fetchImpl });

    const manifest = await store.downloadCase(makeEntry(v2, { version: 2, sha256: sha256(v2) }), {
        fetchImpl: makeZipFetch(v2).fetchImpl
    });

    assert.equal(manifest.version, 2);
    assert.equal(store.isInstalled('weekly-insight'), true);
    assert.equal(fs.existsSync(path.join(casesRoot(root), 'weekly-insight', 'assets', 'only-in-v1.txt')), false);
    assert.deepEqual(fs.readdirSync(casesRoot(root)), ['weekly-insight']);
});

test('keeps the installed version when a newer download fails', async () => {
    const v1 = buildCaseZip(MANIFEST);
    const v2 = buildCaseZip(manifestVersion(2));
    const { store } = makeStore();
    await store.downloadCase(makeEntry(v1), { fetchImpl: makeZipFetch(v1).fetchImpl });

    await assert.rejects(
        store.downloadCase(makeEntry(v2, { version: 2, sha256: 'f'.repeat(64) }), {
            fetchImpl: makeZipFetch(v2).fetchImpl
        }),
        /checksum/i
    );
    const installed = store.readInstalledManifest('weekly-insight');
    assert.equal(installed?.version, 1);
});

test('rejects a manifest that does not match the catalog entry', async () => {
    const mismatchedId = buildCaseZip({ ...structuredClone(MANIFEST), id: 'other-case' });
    const mismatchedVersion = buildCaseZip(manifestVersion(2));
    const { store } = makeStore();

    await assert.rejects(
        store.downloadCase(makeEntry(mismatchedId, { sha256: sha256(mismatchedId) }), {
            fetchImpl: makeZipFetch(mismatchedId).fetchImpl
        }),
        /does not match/i
    );
    await assert.rejects(
        // 清单条目还是 v1，包内 manifest 却声称 v2：对不上就不要装
        store.downloadCase(makeEntry(mismatchedVersion, { sha256: sha256(mismatchedVersion) }), {
            fetchImpl: makeZipFetch(mismatchedVersion).fetchImpl
        }),
        /does not match/i
    );
    assert.equal(store.isInstalled('weekly-insight'), false);
});

test('rejects a manifest whose languages drift from the catalog entry', async () => {
    const bilingual = buildCaseZip({ ...structuredClone(MANIFEST), languages: ['zh-CN', 'en-US'] });
    const reversed = buildCaseZip({ ...structuredClone(MANIFEST), languages: ['en-US', 'zh-CN'] });
    const { store } = makeStore();

    // 包内 manifest 声明双语，清单条目只兜底中文：镜像漂移即拦截
    await assert.rejects(
        store.downloadCase(makeEntry(bilingual, { sha256: sha256(bilingual) }), {
            fetchImpl: makeZipFetch(bilingual).fetchImpl
        }),
        /languages/i
    );
    // 声明顺序即展示顺序：顺序不同也算漂移
    await assert.rejects(
        store.downloadCase(makeEntry(reversed, { sha256: sha256(reversed), languages: ['zh-CN', 'en-US'] }), {
            fetchImpl: makeZipFetch(reversed).fetchImpl
        }),
        /languages/i
    );
    assert.equal(store.isInstalled('weekly-insight'), false);
});

test('installs bilingual cases when the languages mirror matches', async () => {
    const zip = buildCaseZip({ ...structuredClone(MANIFEST), languages: ['zh-CN', 'en-US'] });
    const { store, root } = makeStore();
    track(root);

    const manifest = await store.downloadCase(makeEntry(zip, { sha256: sha256(zip), languages: ['zh-CN', 'en-US'] }), {
        fetchImpl: makeZipFetch(zip).fetchImpl
    });

    assert.deepEqual(manifest.languages, ['zh-CN', 'en-US']);
});

test('rejects archives without a valid manifest', async () => {
    const noManifest = new AdmZip();
    noManifest.addFile('assets/report.html', Buffer.from('<html></html>'));
    const noManifestBytes = noManifest.toBuffer();

    const brokenManifest = new AdmZip();
    brokenManifest.addFile('manifest.json', Buffer.from('not json'));
    const brokenBytes = brokenManifest.toBuffer();

    const { store } = makeStore();
    await assert.rejects(
        store.downloadCase(makeEntry(noManifestBytes, { sha256: sha256(noManifestBytes) }), {
            fetchImpl: makeZipFetch(noManifestBytes).fetchImpl
        }),
        /manifest/i
    );
    await assert.rejects(
        store.downloadCase(makeEntry(brokenBytes, { sha256: sha256(brokenBytes) }), {
            fetchImpl: makeZipFetch(brokenBytes).fetchImpl
        }),
        /manifest/i
    );
});

test('rejects oversized downloads', async () => {
    const zip = buildCaseZip(MANIFEST);
    const { store } = makeStore();
    await assert.rejects(
        store.downloadCase(makeEntry(zip), { fetchImpl: makeZipFetch(zip).fetchImpl, maxBytes: 16 }),
        /size limit/i
    );
});

test('rejects http failure status', async () => {
    const zip = buildCaseZip(MANIFEST);
    const { store } = makeStore();
    await assert.rejects(store.downloadCase(makeEntry(zip), { fetchImpl: makeZipFetch(zip, 404).fetchImpl }), /404/);
});

test('aborts stalled downloads', async () => {
    const zip = buildCaseZip(MANIFEST);
    const { store } = makeStore();
    const stalledFetch = (async () =>
        new Response(new ReadableStream({ start() {} }), {
            headers: { 'content-length': String(zip.byteLength), 'content-type': 'application/zip' }
        })) as unknown as typeof fetch;
    await assert.rejects(
        store.downloadCase(makeEntry(zip), { fetchImpl: stalledFetch, stallTimeoutMs: 50 }),
        /stalled/i
    );
    await waitFor(() => store.listDownloads()[0]?.status === 'failed');
});

// ── 限流退避与使用记录 ───────────────────────────────────────────────────

/** 网关限流响应：Retry-After 为 0，测试不必真的等待退避 */
function rateLimitedResponse(body: string): Response {
    return new Response(body, { status: 429, headers: { 'retry-after': '0' } });
}

test('retries rate-limited archive downloads before succeeding', async () => {
    const zip = buildCaseZip(MANIFEST);
    const { store, root } = makeStore();
    track(root);
    let attempt = 0;
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
        calls.push(String(input));
        attempt += 1;
        return attempt === 1
            ? rateLimitedResponse('Threshold: 50 times per user per Minute.')
            : new Response(new Uint8Array(zip), {
                  headers: { 'content-length': String(zip.byteLength), 'content-type': 'application/zip' }
              });
    }) as unknown as typeof fetch;

    const manifest = await store.downloadCase(makeEntry(zip), { fetchImpl });
    assert.equal(manifest.version, 1);
    // 退避后重试命中同一个下载地址
    assert.equal(calls.length, 2);
    assert.equal(new Set(calls).size, 1);
    assert.equal(store.listDownloads()[0]?.status, 'done');
});

test('hour-level quota stops the archive download without retrying', async () => {
    const zip = buildCaseZip(MANIFEST);
    const { store, root } = makeStore();
    track(root);
    let calls = 0;
    const fetchImpl = (async () => {
        calls += 1;
        return new Response('Threshold: 100000 times per user per Hour.', {
            status: 429,
            headers: { 'retry-after': '3600' }
        });
    }) as unknown as typeof fetch;

    await assert.rejects(
        store.downloadCase(makeEntry(zip), { fetchImpl }),
        (error: unknown) => error instanceof RateLimitedError && error.scope === 'hour'
    );
    assert.equal(calls, 1);
    assert.equal(store.isInstalled('weekly-insight'), false);
    assert.equal(store.listDownloads()[0]?.status, 'failed');
});

test('records the download timestamp of an installed community case', async () => {
    const v1 = buildCaseZip(MANIFEST);
    const v2 = buildCaseZip(manifestVersion(2));
    const { store, root } = makeStore();
    track(root);
    const usageFile = path.join(root, 'usage.json');

    // 安装失败的下载不留下任何使用记录
    await assert.rejects(
        store.downloadCase(makeEntry(v1, { sha256: '0'.repeat(64) }), { fetchImpl: makeZipFetch(v1).fetchImpl }),
        /checksum/i
    );
    assert.equal(fs.existsSync(usageFile), false);

    const startedAt = Date.now();
    await store.downloadCase(makeEntry(v1), { fetchImpl: makeZipFetch(v1).fetchImpl });
    const downloadedAt = store.readCaseUsage('weekly-insight')?.downloadedAt;
    assert.ok(downloadedAt);
    assert.ok(Date.parse(downloadedAt) >= startedAt);
    assert.deepEqual(JSON.parse(fs.readFileSync(usageFile, 'utf8')), {
        schemaVersion: 1,
        cases: { 'weekly-insight': { downloadedAt } }
    });
    // 重新下载更新版本时刷新下载时间
    await store.downloadCase(makeEntry(v2, { version: 2, sha256: sha256(v2) }), {
        fetchImpl: makeZipFetch(v2).fetchImpl
    });
    const updated = store.readCaseUsage('weekly-insight')?.downloadedAt ?? '';
    assert.ok(Date.parse(updated) >= Date.parse(downloadedAt));
});
