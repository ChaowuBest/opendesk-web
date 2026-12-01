import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { setRuntimeLocale } from '../../../locale/index.js';

/**
 * 市场安装的 LFS 直取快路径与限流退避。
 *
 * 背景：官方插件仓库用 Git LFS 托管归档包，取 pointer 的 api/v5 raw 端点对匿名访问
 * 共享 50 次/分钟配额（实测触顶后整段 429，换网络无效）。清单声明了内容 SHA-256 与
 * 字节数后，安装可以直接向 LFS batch 端点换 CDN 直链下载，完全不碰 api/v5。
 *
 * 关键约定：
 * - 有 sha256+size → 只发 batch + CDN 两次请求，任一次都不落到 api/v5；
 * - batch 拿不到 href（非 LFS 文件 / 仓库没开 LFS）→ 回落常规 raw + pointer 流程；
 * - batch 自己被限流时**不**回落：回落只会把同一家仓库的配额打得更空；
 * - 下载后按清单声明的摘要与字节数校验，对不上整单失败，磁盘上不留这一版；
 * - 429 按退避间隔重试，命中小时级配额或等太久（Retry-After）时直接上报，
 *   文案能区分「等一会」与「改用本地包」。
 */

const { installPlugin } = await import('../../../main/applications/pluginmgr/management/manager.js');

const tempDirs: string[] = [];

beforeEach(() => {
    setRuntimeLocale('zh-CN');
});

afterEach(() => {
    setRuntimeLocale(null);
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

function tempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-plugin-lfs-'));
    tempDirs.push(dir);
    return dir;
}

/** 造一个最小可安装的插件归档包 */
function buildPluginArchive(pluginId: string): Buffer {
    const zip = new AdmZip();
    zip.addFile(
        'package.json',
        Buffer.from(JSON.stringify({ name: pluginId, version: '1.2.3', type: 'module' }, null, 2))
    );
    zip.addFile(
        'opendesk.plugin.json',
        Buffer.from(
            JSON.stringify({
                entry: 'index.js',
                apiVersion: 1,
                capabilities: [],
                category: ['开发工具']
            })
        )
    );
    zip.addFile('index.js', Buffer.from(`export default { id: "${pluginId}", setup: () => ({}) };\n`));
    return zip.toBuffer();
}

function sha256(buffer: Buffer): string {
    return createHash('sha256').update(buffer).digest('hex');
}

function archiveResponse(archive: Buffer): Response {
    return new Response(archive, {
        status: 200,
        headers: { 'content-type': 'application/zip', 'content-length': String(archive.byteLength) }
    });
}

function batchResponse(payload: unknown): Response {
    return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/vnd.git-lfs+json' }
    });
}

function rateLimitResponse(scope: 'minute' | 'hour'): Response {
    const threshold = scope === 'hour' ? '10W times per user per hour' : '50 times per user per Minute';
    return new Response(
        JSON.stringify({
            error_code: 429,
            error_message: `429 The number of times the user invokes this API is too large. Threshold: ${threshold}.`
        }),
        { status: 429, headers: { 'content-type': 'application/json' } }
    );
}

describe('market install through the Git LFS batch endpoint', () => {
    test('清单给了 sha256/size 时直接走 batch + CDN，不请求 api/v5', async () => {
        const configDirectory = tempDir();
        const archive = buildPluginArchive('lfs-direct');
        const digest = sha256(archive);
        const calls: string[] = [];

        const fetchMock = jest.fn(async (input: unknown) => {
            const url = String(input);
            calls.push(url);
            if (url === 'https://gitcode.com/owner/repo.git/info/lfs/objects/batch') {
                return batchResponse({
                    transfer: 'basic',
                    objects: [
                        {
                            oid: digest,
                            size: archive.byteLength,
                            actions: { download: { href: 'https://lfs-cdn.example.com/objects/abc' } }
                        }
                    ]
                });
            }
            if (url === 'https://lfs-cdn.example.com/objects/abc') return archiveResponse(archive);
            throw new Error(`unexpected fetch: ${url}`);
        });

        const result = await installPlugin('https://raw.gitcode.com/owner/repo/raw/main/plugins/lfs-direct.zip', {
            configDirectory,
            fetch: fetchMock as never,
            runNpm: async () => undefined,
            archiveIntegrity: { sha256: digest, size: archive.byteLength }
        });

        expect(result).toEqual({ success: true, id: 'lfs-direct' });
        // 全程只碰 batch 与 CDN：api/v5 那 50 次/分钟的共享配额一次都没用上
        expect(calls).toHaveLength(2);
        expect(calls.some((url) => url.includes('/api/v5/'))).toBe(false);
        expect(fs.existsSync(path.join(configDirectory, 'plugins', 'lfs-direct', 'index.js'))).toBe(true);
    });

    test('batch 没有给出下载地址时回落到常规 raw + pointer 流程', async () => {
        const configDirectory = tempDir();
        const archive = buildPluginArchive('lfs-fallback');
        const digest = sha256(archive);
        const calls: string[] = [];

        const fetchMock = jest.fn(async (input: unknown) => {
            const url = String(input);
            calls.push(url);
            if (url === 'https://gitcode.com/owner/repo.git/info/lfs/objects/batch') {
                // 该文件不是 LFS 对象：batch 只回 oid/size，没有 actions
                return batchResponse({ transfer: 'basic', objects: [{ oid: digest, size: archive.byteLength }] });
            }
            if (url.startsWith('https://gitcode.com/api/v5/repos/owner/repo/raw/')) return archiveResponse(archive);
            throw new Error(`unexpected fetch: ${url}`);
        });

        const result = await installPlugin('https://raw.gitcode.com/owner/repo/raw/main/plugins/lfs-fallback.zip', {
            configDirectory,
            fetch: fetchMock as never,
            runNpm: async () => undefined,
            archiveIntegrity: { sha256: digest, size: archive.byteLength }
        });

        expect(result).toEqual({ success: true, id: 'lfs-fallback' });
        expect(calls).toHaveLength(2);
        expect(calls[1]).toContain('/api/v5/repos/owner/repo/raw/plugins/lfs-fallback.zip');
    });

    test('CDN 内容与清单声明的 SHA-256 不一致时整单失败', async () => {
        const configDirectory = tempDir();
        const archive = buildPluginArchive('lfs-corrupt');
        const expected = 'f'.repeat(64);

        const fetchMock = jest.fn(async (input: unknown) => {
            const url = String(input);
            if (url === 'https://gitcode.com/owner/repo.git/info/lfs/objects/batch') {
                return batchResponse({
                    transfer: 'basic',
                    objects: [
                        {
                            oid: expected,
                            size: archive.byteLength,
                            actions: { download: { href: 'https://lfs-cdn.example.com/objects/corrupt' } }
                        }
                    ]
                });
            }
            if (url === 'https://lfs-cdn.example.com/objects/corrupt') return archiveResponse(archive);
            throw new Error(`unexpected fetch: ${url}`);
        });

        const result = await installPlugin('https://raw.gitcode.com/owner/repo/raw/main/plugins/lfs-corrupt.zip', {
            configDirectory,
            fetch: fetchMock as never,
            runNpm: async () => undefined,
            // 摘要取一个必然对不上的值，模拟 CDN 换包
            archiveIntegrity: { sha256: expected, size: archive.byteLength }
        });

        expect(result.success).toBe(false);
        expect(result.errorCode).toBe('integrity_mismatch');
        // 校验失败不留残留：暂存目录清干净，插件目录里没有半装状态
        expect(fs.existsSync(path.join(configDirectory, 'plugins', 'lfs-corrupt'))).toBe(false);
    });
});

describe('market install rate limit handling', () => {
    test('分钟级 429 退避一次后安装成功', async () => {
        const configDirectory = tempDir();
        const archive = buildPluginArchive('rate-limit-retry');
        const calls: string[] = [];

        const fetchMock = jest.fn(async (input: unknown) => {
            calls.push(String(input));
            if (calls.length === 1) return rateLimitResponse('minute');
            return archiveResponse(archive);
        });

        const result = await installPlugin('https://example.com/rate-limit-retry.zip', {
            configDirectory,
            fetch: fetchMock as never,
            runNpm: async () => undefined,
            rateLimitRetryDelaysMs: [0]
        });

        expect(result).toEqual({ success: true, id: 'rate-limit-retry' });
        expect(calls).toHaveLength(2);
    });

    test('小时级 429 不退避：配额整段耗尽，等几秒改变不了结果', async () => {
        const configDirectory = tempDir();
        const calls: string[] = [];
        const fetchMock = jest.fn(async (input: unknown) => {
            calls.push(String(input));
            return rateLimitResponse('hour');
        });

        const result = await installPlugin('https://example.com/rate-limit-exhausted.zip', {
            configDirectory,
            fetch: fetchMock as never,
            runNpm: async () => undefined,
            rateLimitRetryDelaysMs: [0, 0]
        });

        expect(result.success).toBe(false);
        expect(result.errorCode).toBe('rate_limited_heavy');
        // 重档配额不会在几秒内恢复：不做无意义的重试，也不让用户白等两轮
        expect(calls).toHaveLength(1);
    });

    test('Retry-After 要求等太久时直接按限流失败', async () => {
        const configDirectory = tempDir();
        const calls: string[] = [];
        const fetchMock = jest.fn(async (input: unknown) => {
            calls.push(String(input));
            return new Response('{}', { status: 429, headers: { 'retry-after': '120' } });
        });

        const result = await installPlugin('https://example.com/rate-limit-retry-after.zip', {
            configDirectory,
            fetch: fetchMock as never,
            runNpm: async () => undefined,
            rateLimitRetryDelaysMs: [0]
        });

        expect(result.success).toBe(false);
        expect(result.errorCode).toBe('rate_limited');
        // 等不起就不等：退避上限内才值得重试
        expect(calls).toHaveLength(1);
    });

    test('分钟级 429 退避耗尽后按轻档限流上报', async () => {
        const configDirectory = tempDir();
        const fetchMock = jest.fn(async () => rateLimitResponse('minute'));

        const result = await installPlugin('https://example.com/rate-limit-minute.zip', {
            configDirectory,
            fetch: fetchMock as never,
            runNpm: async () => undefined,
            rateLimitRetryDelaysMs: [0]
        });

        expect(result.success).toBe(false);
        expect(result.errorCode).toBe('rate_limited');
    });

    test('GitHub 形态的 403 + x-ratelimit-remaining: 0 也按限流退避', async () => {
        const configDirectory = tempDir();
        const archive = buildPluginArchive('github-403');
        const calls: string[] = [];

        const fetchMock = jest.fn(async (input: unknown) => {
            calls.push(String(input));
            if (calls.length === 1) {
                // GitHub 的匿名配额耗尽走 403，不是 429；漏判会被报成「地址写错了」
                return new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
                    status: 403,
                    headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': '0' }
                });
            }
            return archiveResponse(archive);
        });

        const result = await installPlugin('https://example.com/github-403.zip', {
            configDirectory,
            fetch: fetchMock as never,
            runNpm: async () => undefined,
            rateLimitRetryDelaysMs: [0]
        });

        expect(result).toEqual({ success: true, id: 'github-403' });
        expect(calls).toHaveLength(2);
    });

    test('503 + Retry-After 也算限流：按它给的时间退避后重试', async () => {
        const configDirectory = tempDir();
        const archive = buildPluginArchive('cdn-503');
        const calls: string[] = [];

        const fetchMock = jest.fn(async (input: unknown) => {
            calls.push(String(input));
            if (calls.length === 1) {
                return new Response('busy', { status: 503, headers: { 'retry-after': '0' } });
            }
            return archiveResponse(archive);
        });

        const result = await installPlugin('https://example.com/cdn-503.zip', {
            configDirectory,
            fetch: fetchMock as never,
            runNpm: async () => undefined,
            rateLimitRetryDelaysMs: [0]
        });

        expect(result).toEqual({ success: true, id: 'cdn-503' });
        expect(calls).toHaveLength(2);
    });

    test('响应体同时写着两档配额时按分钟级退避，不误报重档', async () => {
        const configDirectory = tempDir();
        const archive = buildPluginArchive('both-thresholds');
        const calls: string[] = [];

        const fetchMock = jest.fn(async (input: unknown) => {
            calls.push(String(input));
            if (calls.length === 1) {
                return new Response(
                    JSON.stringify({
                        error_code: 429,
                        // 有的网关把两档都列出来，被击穿的其实是分钟级
                        error_message: 'Threshold: 50 times per user per Minute. Also 10W times per user per hour.'
                    }),
                    { status: 429, headers: { 'content-type': 'application/json' } }
                );
            }
            return archiveResponse(archive);
        });

        const result = await installPlugin('https://example.com/both-thresholds.zip', {
            configDirectory,
            fetch: fetchMock as never,
            runNpm: async () => undefined,
            rateLimitRetryDelaysMs: [0]
        });

        expect(result).toEqual({ success: true, id: 'both-thresholds' });
        expect(calls).toHaveLength(2);
    });

    test('Retry-After 的 HTTP-date 形态同样能读懂（等太久照样立刻失败）', async () => {
        const configDirectory = tempDir();
        const calls: string[] = [];
        // 一小时后才恢复：超过退避上限，应当立刻按限流上报而不是等满一轮
        const retryAt = new Date(Date.now() + 60 * 60 * 1000).toUTCString();

        const fetchMock = jest.fn(async (input: unknown) => {
            calls.push(String(input));
            return new Response('busy', { status: 503, headers: { 'retry-after': retryAt } });
        });

        const result = await installPlugin('https://example.com/retry-after-date.zip', {
            configDirectory,
            fetch: fetchMock as never,
            runNpm: async () => undefined,
            rateLimitRetryDelaysMs: [0]
        });

        expect(result.success).toBe(false);
        expect(result.errorCode).toBe('rate_limited');
        expect(calls).toHaveLength(1);
    });
});

describe('快路径（LFS batch 直取）的限流处理', () => {
    test('CDN 直链 429 同样退避重试，与常规路径口径一致', async () => {
        const configDirectory = tempDir();
        const archive = buildPluginArchive('lfs-cdn-429');
        const digest = sha256(archive);
        const calls: string[] = [];
        let cdnHits = 0;

        const fetchMock = jest.fn(async (input: unknown) => {
            const url = String(input);
            calls.push(url);
            if (url === 'https://gitcode.com/owner/repo.git/info/lfs/objects/batch') {
                return batchResponse({
                    transfer: 'basic',
                    objects: [
                        {
                            oid: digest,
                            size: archive.byteLength,
                            actions: { download: { href: 'https://lfs-cdn.example.com/objects/retry' } }
                        }
                    ]
                });
            }
            if (url === 'https://lfs-cdn.example.com/objects/retry') {
                cdnHits += 1;
                return cdnHits === 1 ? rateLimitResponse('minute') : archiveResponse(archive);
            }
            throw new Error(`unexpected fetch: ${url}`);
        });

        const result = await installPlugin('https://raw.gitcode.com/owner/repo/raw/main/plugins/lfs-cdn-429.zip', {
            configDirectory,
            fetch: fetchMock as never,
            runNpm: async () => undefined,
            archiveIntegrity: { sha256: digest, size: archive.byteLength },
            rateLimitRetryDelaysMs: [0]
        });

        expect(result).toEqual({ success: true, id: 'lfs-cdn-429' });
        // batch + CDN 429 + CDN 重取，全程不碰 api/v5
        expect(calls).toEqual([
            'https://gitcode.com/owner/repo.git/info/lfs/objects/batch',
            'https://lfs-cdn.example.com/objects/retry',
            'https://lfs-cdn.example.com/objects/retry'
        ]);
    });

    test('CDN 一直 429 时按限流上报，不会退化成「无法获取插件包」', async () => {
        const configDirectory = tempDir();
        const archive = buildPluginArchive('lfs-cdn-exhausted');
        const digest = sha256(archive);

        const fetchMock = jest.fn(async (input: unknown) => {
            const url = String(input);
            if (url === 'https://gitcode.com/owner/repo.git/info/lfs/objects/batch') {
                return batchResponse({
                    transfer: 'basic',
                    objects: [
                        {
                            oid: digest,
                            size: archive.byteLength,
                            actions: { download: { href: 'https://lfs-cdn.example.com/objects/exhausted' } }
                        }
                    ]
                });
            }
            return rateLimitResponse('minute');
        });

        const result = await installPlugin(
            'https://raw.gitcode.com/owner/repo/raw/main/plugins/lfs-cdn-exhausted.zip',
            {
                configDirectory,
                fetch: fetchMock as never,
                runNpm: async () => undefined,
                archiveIntegrity: { sha256: digest, size: archive.byteLength },
                rateLimitRetryDelaysMs: [0]
            }
        );

        expect(result.success).toBe(false);
        expect(result.errorCode).toBe('rate_limited');
    });

    test('batch 端点自己被限流时按档位退避，且始终不回落常规路径', async () => {
        const configDirectory = tempDir();
        const archive = buildPluginArchive('lfs-batch-429');
        const digest = sha256(archive);
        const calls: string[] = [];

        const fetchMock = jest.fn(async (input: unknown) => {
            const url = String(input);
            calls.push(url);
            if (url === 'https://gitcode.com/owner/repo.git/info/lfs/objects/batch') return rateLimitResponse('minute');
            return archiveResponse(archive);
        });

        const result = await installPlugin('https://raw.gitcode.com/owner/repo/raw/main/plugins/lfs-batch-429.zip', {
            configDirectory,
            fetch: fetchMock as never,
            runNpm: async () => undefined,
            archiveIntegrity: { sha256: digest, size: archive.byteLength },
            rateLimitRetryDelaysMs: [0]
        });

        expect(result.success).toBe(false);
        expect(result.errorCode).toBe('rate_limited');
        // 分钟级配额退避后仍 429：两次都打在 batch 上，绝不回落常规路径——
        // 回落只会打同一家仓库的受限通道，把配额打得更空
        expect(calls).toEqual([
            'https://gitcode.com/owner/repo.git/info/lfs/objects/batch',
            'https://gitcode.com/owner/repo.git/info/lfs/objects/batch'
        ]);
    });

    test('batch 命中分钟级 429 时退避一次就能过去，之后照常直取 CDN', async () => {
        const configDirectory = tempDir();
        const archive = buildPluginArchive('lfs-batch-retry');
        const digest = sha256(archive);
        const calls: string[] = [];
        let batchHits = 0;

        const fetchMock = jest.fn(async (input: unknown) => {
            const url = String(input);
            calls.push(url);
            if (url === 'https://gitcode.com/owner/repo.git/info/lfs/objects/batch') {
                batchHits += 1;
                if (batchHits === 1) return rateLimitResponse('minute');
                return batchResponse({
                    transfer: 'basic',
                    objects: [
                        {
                            oid: digest,
                            size: archive.byteLength,
                            actions: { download: { href: 'https://lfs-cdn.example.com/objects/retry' } }
                        }
                    ]
                });
            }
            if (url === 'https://lfs-cdn.example.com/objects/retry') return archiveResponse(archive);
            throw new Error(`unexpected fetch: ${url}`);
        });

        const result = await installPlugin('https://raw.gitcode.com/owner/repo/raw/main/plugins/lfs-batch-retry.zip', {
            configDirectory,
            fetch: fetchMock as never,
            runNpm: async () => undefined,
            archiveIntegrity: { sha256: digest, size: archive.byteLength },
            rateLimitRetryDelaysMs: [0]
        });

        expect(result).toEqual({ success: true, id: 'lfs-batch-retry' });
        expect(calls.filter((url) => url.includes('/api/v5/'))).toHaveLength(0);
    });

    test('batch 命中小时级 429 时立刻按重档上报，不白等也不回落', async () => {
        const configDirectory = tempDir();
        const archive = buildPluginArchive('lfs-batch-hour');
        const digest = sha256(archive);
        const calls: string[] = [];

        const fetchMock = jest.fn(async (input: unknown) => {
            calls.push(String(input));
            return rateLimitResponse('hour');
        });

        const result = await installPlugin('https://raw.gitcode.com/owner/repo/raw/main/plugins/lfs-batch-hour.zip', {
            configDirectory,
            fetch: fetchMock as never,
            runNpm: async () => undefined,
            archiveIntegrity: { sha256: digest, size: archive.byteLength },
            rateLimitRetryDelaysMs: [0, 0]
        });

        expect(result.success).toBe(false);
        // 档位必须穿过 LfsResolveError 的包装带回来：报成轻档会让用户对着进度条反复重试
        expect(result.errorCode).toBe('rate_limited_heavy');
        // 界面会把 error 拼进提示条，所以它得保持内部串形态而不是英文短语
        expect(result.error).toBe('plugin.install_rate_limited:hour');
        expect(calls).toHaveLength(1);
    });

    test('CDN 直链非 429 失败时回落到常规流程，而不是把安装判死', async () => {
        const configDirectory = tempDir();
        const archive = buildPluginArchive('lfs-cdn-broken');
        const digest = sha256(archive);
        const calls: string[] = [];

        const fetchMock = jest.fn(async (input: unknown) => {
            const url = String(input);
            calls.push(url);
            if (url === 'https://gitcode.com/owner/repo.git/info/lfs/objects/batch') {
                return batchResponse({
                    transfer: 'basic',
                    objects: [
                        {
                            oid: digest,
                            size: archive.byteLength,
                            actions: { download: { href: 'https://lfs-cdn.example.com/objects/expired' } }
                        }
                    ]
                });
            }
            // 签名过期 / CDN 故障：这条通道走不通不代表包不可用
            if (url === 'https://lfs-cdn.example.com/objects/expired') return new Response('gone', { status: 403 });
            if (url.startsWith('https://gitcode.com/api/v5/repos/owner/repo/raw/')) return archiveResponse(archive);
            throw new Error(`unexpected fetch: ${url}`);
        });

        const result = await installPlugin('https://raw.gitcode.com/owner/repo/raw/main/plugins/lfs-cdn-broken.zip', {
            configDirectory,
            fetch: fetchMock as never,
            runNpm: async () => undefined,
            archiveIntegrity: { sha256: digest, size: archive.byteLength }
        });

        expect(result).toEqual({ success: true, id: 'lfs-cdn-broken' });
        expect(calls.some((url) => url.includes('/api/v5/repos/owner/repo/raw/'))).toBe(true);
    });
});

describe('归档内容校验', () => {
    test('常规路径（无 batch 可用）也按声明摘要校验', async () => {
        const configDirectory = tempDir();
        const archive = buildPluginArchive('plain-digest-mismatch');

        const fetchMock = jest.fn(async () => archiveResponse(archive));

        const result = await installPlugin('https://example.com/plain-digest-mismatch.zip', {
            configDirectory,
            fetch: fetchMock as never,
            runNpm: async () => undefined,
            archiveIntegrity: { sha256: 'a'.repeat(64), size: archive.byteLength }
        });

        expect(result.success).toBe(false);
        expect(result.errorCode).toBe('integrity_mismatch');
        expect(fs.existsSync(path.join(configDirectory, 'plugins', 'plain-digest-mismatch'))).toBe(false);
    });

    test('摘要对得上但声明字节数不符时同样失败', async () => {
        const configDirectory = tempDir();
        const archive = buildPluginArchive('size-mismatch');
        const digest = sha256(archive);

        const fetchMock = jest.fn(async () => archiveResponse(archive));

        const result = await installPlugin('https://example.com/size-mismatch.zip', {
            configDirectory,
            fetch: fetchMock as never,
            runNpm: async () => undefined,
            // 摘要正确、大小多一字节：传输截断/清单写错都该被拦下，而不是只比摘要
            archiveIntegrity: { sha256: digest, size: archive.byteLength + 1 }
        });

        expect(result.success).toBe(false);
        expect(result.errorCode).toBe('integrity_mismatch');
        // 诊断串要能看出是哪一项不符：摘要明明对上了，报「摘要不符」会把人引到错误的排查方向
        expect(result.error).toContain('plugin.install_archive_integrity:size:');
    });

    test('本地归档文件也按清单声明校验（调试清单的相对地址）', async () => {
        const configDirectory = tempDir();
        const archiveDirectory = tempDir();
        const archive = buildPluginArchive('local-digest');
        const archivePath = path.join(archiveDirectory, 'local-digest.zip');
        fs.writeFileSync(archivePath, archive);

        const ok = await installPlugin(archivePath, {
            configDirectory,
            runNpm: async () => undefined,
            archiveIntegrity: { sha256: sha256(archive), size: archive.byteLength }
        });
        expect(ok).toEqual({ success: true, id: 'local-digest' });

        const bad = await installPlugin(archivePath, {
            configDirectory: tempDir(),
            runNpm: async () => undefined,
            archiveIntegrity: { sha256: 'b'.repeat(64), size: archive.byteLength }
        });
        expect(bad.success).toBe(false);
        expect(bad.errorCode).toBe('integrity_mismatch');
    });
});
