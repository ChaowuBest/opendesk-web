/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 */

import fs from 'fs';
import path from 'path';
import { createHash } from 'node:crypto';
import AdmZip from 'adm-zip';
import { extract as extractTar } from 'tar';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
    validateOpenDeskPluginDirectory,
    validateOpenDeskPluginPackage,
    type ValidatedOpenDeskPluginPackage
} from '../../../../../packages/plugin-sdk/src/package.js';
import { getOpendeskDirectory } from '../../../utils/setting.js';
import { logger } from '../../../utils/logger.js';
import { copyTree } from '../../../../utils/path.js';
import { getPlatform } from '../../../../platforms/base.js';
import type { PluginPlatform } from '../../../../../packages/plugin-sdk/src/index.js';
import {
    discoverPlugins,
    resolvePluginRecordPath,
    verifyPluginRecord,
    type PluginVerification
} from '../discovery/discovery.js';
import { resolvePluginEntry } from '../discovery/loader.js';
import { readPluginManifest, readStaticOnlyPluginManifest } from '../discovery/manifest.js';
import { computePluginIntegrity } from '../discovery/integrity.js';
import { defaultNpmRunner, installPluginDependencies } from './dependencies.js';
import {
    ensurePluginDirectories,
    getPluginCacheDirectory,
    getPluginDataDirectory,
    getPluginRecordRoot,
    getPluginsDirectory,
    getPluginStagingDirectory,
    getPluginTrashDirectory,
    toPluginRecordPath
} from './paths.js';
import {
    getPluginRecord,
    isStalePluginRecord,
    listPluginRecords,
    removePluginRecord,
    upsertPluginRecord,
    type PluginRegistryRecord
} from './registry.js';
import { classifyPluginInstallError, type PluginInstallResult, type PluginInstallStage } from './errors.js';
import { toErrorMessage } from '../../../../common/utils/error.js';
import {
    DEFAULT_RATE_LIMIT_RETRY_DELAYS_MS,
    fetchWithRateLimitRetry,
    RateLimitedError
} from '../../../../utils/rate-limit.js';
import {
    normalizeGitDownloadUrl,
    LFS_BATCH_TIMEOUT_MS,
    resolveLfsBatchUrl,
    resolveLfsDownloadHref,
    resolveResponseLfs
} from '../../../../utils/git-lfs.js';
import { describeHostVersionIssue, PluginHostVersionError } from '../catalog-common.js';
import { OPENDESK_RUNTIME_VERSION } from '../../../utils/version.js';

export { resolveNpmInvocation, type NpmInvocation } from './dependencies.js';

/** 归档包内容摘要与字节数（清单声明的那一对值，Git LFS 的 oid 就是内容 SHA-256） */
interface PluginArchiveDigest {
    sha256: string;
    size: number;
}

export interface PluginInstallOptions {
    configDirectory?: string;
    runNpm?: (args: string[], cwd: string) => Promise<void>;
    fetch?: typeof globalThis.fetch;
    /**
     * 远程归档包下载进度（字节）。
     *
     * total 来自响应的 content-length；服务端没给长度时为 null，此时只能显示「已下载多少」。
     * 本地目录 / 本地归档包 / npm 源都不会回调。
     */
    onDownloadProgress?: (receivedBytes: number, totalBytes: number | null) => void;
    /**
     * 清单声明的归档包内容 SHA-256 与字节数。
     *
     * 官方插件仓库用 Git LFS 托管归档包，而拿 pointer 的 api/v5 raw 端点对匿名访问
     * 共享 50 次/分钟的配额（触发后整段 429，换网络也没用）。Git LFS 的 oid 就是内容
     * SHA-256，所以有这对值就能直接向 batch 端点换 CDN 直链下载，完全不碰 api/v5。
     *
     * 两个值必须同时提供：batch 协议要求 size，缺一个就走常规流程。
     */
    archiveIntegrity?: PluginArchiveDigest;
    /**
     * 下载链路上遇到限流时的退避间隔（毫秒），按顺序消费；耗尽后按限流失败上报。
     *
     * 实测分钟级配额（50 次/分钟）停止请求 5~6 秒即恢复，默认两次退避足够跨过；
     * 命中小时级配额或服务端要求等太久时不等，直接上报（见 `fetchWithRateLimitRetry`）。
     * 单独暴露是为了让单元测试把等待压到 0。
     */
    rateLimitRetryDelaysMs?: number[];
    /**
     * 落盘前的最后一道校验：插件已经下载/解压到暂存目录、还没注册进 `plugins/` 之前调用。
     *
     * 抛错即中止安装——磁盘上不会留下这一版，已安装的旧版本保持原样。市场安装用它核对
     * 「市场条目 vs 包内清单」：对不上时宁可整单失败，也不要装进一个与上架信息不符的包。
     */
    verifyStaged?: (staged: { id: string; directory: string }) => void;
}

type PluginArchiveFormat = 'tgz' | 'zip';

function pluginArchiveFormat(spec: string): PluginArchiveFormat | undefined {
    const value = spec.split(/[?#]/, 1)[0] ?? spec;
    const lowerCaseValue = value.toLowerCase();
    if (lowerCaseValue.endsWith('.zip')) return 'zip';
    if (lowerCaseValue.endsWith('.tgz') || lowerCaseValue.endsWith('.tar.gz')) return 'tgz';
    return undefined;
}

function isPluginRoot(directory: string): boolean {
    return (
        fs.existsSync(path.join(directory, 'opendesk.plugin.json')) ||
        fs.existsSync(path.join(directory, 'package.json')) ||
        fs.existsSync(path.join(directory, 'index.js')) ||
        fs.existsSync(path.join(directory, 'index.mjs')) ||
        fs.existsSync(path.join(directory, 'index.cjs'))
    );
}

function assertSafeArchiveEntry(destinationRoot: string, entryName: string): void {
    const entryPath = path.resolve(destinationRoot, entryName);
    if (entryPath !== destinationRoot && !entryPath.startsWith(`${destinationRoot}${path.sep}`)) {
        throw new Error('plugin.install_archive_unsafe_path');
    }
}

function findExtractedPluginRoot(destinationRoot: string): string {
    if (isPluginRoot(destinationRoot)) return destinationRoot;
    const children = fs
        .readdirSync(destinationRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'));
    if (children.length === 1) {
        const nested = path.join(destinationRoot, children[0].name);
        if (isPluginRoot(nested)) return nested;
    }
    throw new Error('plugin.install_archive_root_not_found');
}

async function extractPluginArchive(
    archivePath: string,
    destination: string,
    format: PluginArchiveFormat
): Promise<string> {
    const destinationRoot = path.resolve(destination);
    if (format === 'zip') {
        const archive = new AdmZip(archivePath);
        for (const entry of archive.getEntries()) {
            assertSafeArchiveEntry(destinationRoot, entry.entryName);
        }
        archive.extractAllTo(destinationRoot, true);
    } else {
        await extractTar({
            file: archivePath,
            cwd: destinationRoot,
            strict: true,
            preservePaths: false,
            filter: (entryName) => {
                assertSafeArchiveEntry(destinationRoot, entryName);
                return true;
            }
        });
    }
    return findExtractedPluginRoot(destinationRoot);
}

async function copyPluginContents(sourceDirectory: string, destinationDirectory: string): Promise<void> {
    for (const entry of fs.readdirSync(sourceDirectory)) {
        // 逐条目复制以保留 cpSync 的「顶层目标可已存在」语义（stagingDirectory 是已建好的
        // 空目录）；copyTree 的选型原因见其注释。子目录层级上若已存在同名空目录，这里会抛
        // ERR_FS_CP_EEXIST 而 cpSync 会静默通过——本函数只在全新暂存目录上用，不涉及该情况。
        await copyTree(path.join(sourceDirectory, entry), path.join(destinationDirectory, entry), {
            force: false,
            errorOnExist: true
        });
    }
}

/**
 * 归档包响应里可用的总字节数。
 *
 * content-length 是「传输编码之后」的字节数：响应被 gzip / br 压缩时它和解压后的流长度对不上，
 * 拿它算进度会一路冲过 100% 还继续涨（并让「末块优先发」退化成每块都发）。这种响应只能报
 * 「已下载多少」，界面退化成不定进度条。
 */
function archiveTotalBytes(response: Response): number | null {
    const contentEncoding = (response.headers.get('content-encoding') ?? 'identity').trim().toLowerCase();
    const declaredSize = Number(response.headers.get('content-length'));
    return (contentEncoding === '' || contentEncoding === 'identity') &&
        Number.isFinite(declaredSize) &&
        declaredSize > 0
        ? declaredSize
        : null;
}

/**
 * 落盘内容与清单声明的一致性校验：摘要与字节数都对上才算数。
 *
 * 字节数单独比一次是为了错误信息更有指向性——换包必然摘要不同，而清单把大小抄错只是
 * 长度不对（实测 GitCode 的 batch 端点根本不看 size，抄错的 size 只能靠这里兜住）。
 * 两者都归到同一个错误码，界面文案不区分，但诊断串里带上到底是哪一项不符，
 * 日志与工单能直接看出方向。
 */
function assertArchiveIntegrity(
    actualSha256: string | undefined,
    actualSize: number,
    expected: PluginArchiveDigest | undefined
): void {
    if (!expected || actualSha256 === undefined) return;
    const digestMatches = actualSha256 === expected.sha256;
    if (digestMatches && actualSize === expected.size) return;
    logger.warn(
        `[pluginmgr] archive integrity mismatch (${digestMatches ? 'size' : 'sha256'}): ` +
            `expected sha256=${expected.sha256} size=${expected.size}, ` +
            `actual sha256=${actualSha256} size=${actualSize}`
    );
    // 诊断串只带结论与摘要前缀：完整值已记进日志，而这条消息会被拼进界面提示
    // （`error.installFailedDetail`），64 位十六进制对用户没有意义
    const kind = digestMatches ? 'size' : 'sha256';
    throw new Error(`plugin.install_archive_integrity:${kind}:${actualSha256.slice(0, 12)}`);
}

/** 本地归档（调试清单里的相对地址）也按清单声明校验；流式读，不把整包塞进内存 */
async function verifyArchiveFile(archivePath: string, expected: PluginArchiveDigest): Promise<void> {
    const hash = createHash('sha256');
    await pipeline(fs.createReadStream(archivePath), hash);
    assertArchiveIntegrity(hash.digest('hex'), fs.statSync(archivePath).size, expected);
}

interface WriteArchiveOptions {
    onProgress?: (receivedBytes: number, totalBytes: number | null) => void;
    /** 清单声明的内容摘要与字节数：给了就边写边算，写完即验（不再多读一遍盘） */
    expect?: PluginArchiveDigest;
}

/**
 * 把归档包响应写到临时文件，边写边回调进度（两条下载路径共用）。
 *
 * 声明了内容摘要时在同一个 Transform 里顺手算哈希：几十兆的包不该为了校验再整包读一遍盘，
 * 更不该整包进内存——主进程同步读几十兆会把界面一起卡住。
 */
async function writeArchiveResponse(
    response: Response,
    stream: ReadableStream<Uint8Array> | null,
    archivePath: string,
    options: WriteArchiveOptions = {}
): Promise<void> {
    const { onProgress, expect } = options;
    const totalBytes = archiveTotalBytes(response);
    const hash = expect ? createHash('sha256') : null;
    if (!stream) {
        const buffer = Buffer.from(await response.arrayBuffer());
        fs.writeFileSync(archivePath, buffer);
        hash?.update(buffer);
        onProgress?.(buffer.byteLength, totalBytes);
    } else {
        let receivedBytes = 0;
        onProgress?.(0, totalBytes);
        try {
            await pipeline(
                Readable.fromWeb(stream as never),
                new Transform({
                    transform(chunk: Buffer, _encoding, callback) {
                        receivedBytes += chunk.length;
                        hash?.update(chunk);
                        onProgress?.(receivedBytes, totalBytes);
                        callback(null, chunk);
                    }
                }),
                fs.createWriteStream(archivePath)
            );
        } catch (error) {
            // 半截归档包留在临时目录里没有意义，下次安装也不会复用。删不掉（Windows 上句柄
            // 偶尔还没释放）也不能盖掉真正的失败原因，否则用户只看到一句删除失败
            try {
                fs.rmSync(archivePath, { force: true });
            } catch {
                /* 清理失败忽略：临时目录随安装流程一起回收 */
            }
            throw error;
        }
    }
    assertArchiveIntegrity(hash?.digest('hex'), fs.statSync(archivePath).size, expect);
}

interface DownloadArchiveOptions {
    fetchArchive: (input: string, init?: RequestInit) => Promise<Response>;
    onProgress?: (receivedBytes: number, totalBytes: number | null) => void;
    /** 清单声明的内容 SHA-256 与字节数：有它就走 LFS batch 直取，绕开受限的 api/v5 */
    integrity?: PluginArchiveDigest;
    rateLimitRetryDelaysMs: number[];
}

/**
 * 沿 `cause` 链找回被包裹的限流错误。
 *
 * batch 解引用会把底层异常包成 `LfsResolveError`，而配额档位只存在
 * `RateLimitedError.scope` 里——认不出来就只能给出「稍后重试」，把小时级配额
 * 耗尽误报成等一会儿就好。
 */
function findRateLimitedCause(error: unknown): RateLimitedError | undefined {
    let current: unknown = error;
    while (current instanceof Error) {
        if (current instanceof RateLimitedError) return current;
        current = current.cause;
    }
    return undefined;
}

/**
 * 用清单声明的内容 SHA-256 直接向 LFS batch 端点换取 CDN 直链并下载。
 *
 * 返回 false 表示这条路走不通（不是 LFS 文件、仓库没开 LFS、batch 端点暂时不可用、
 * CDN 直链拿不到内容），调用方回落常规流程——那里会给出真正的失败原因。
 *
 * 限流不走回落：batch 端点被限流时回落打的是同一个仓库的受限通道，只会把配额打得更空，
 * 所以直接把限流上报给用户。
 */
async function downloadViaLfsBatch(
    spec: string,
    archivePath: string,
    options: DownloadArchiveOptions
): Promise<boolean> {
    const integrity = options.integrity;
    if (!integrity) return false;
    const batchUrl = resolveLfsBatchUrl(spec);
    if (!batchUrl) return false;
    const pointer = { oid: integrity.sha256, size: integrity.size };
    // batch 自己也会被限流（它和 raw 端点在同一个网关后面），走同一套退避：
    // 分钟级等一轮就过去，小时级立刻上报，别让用户对着进度条干等
    const retryingFetch = (input: string, init?: RequestInit) =>
        fetchWithRateLimitRetry(() => options.fetchArchive(input, init), options.rateLimitRetryDelaysMs);
    const resolved = await resolveLfsDownloadHref(
        batchUrl,
        pointer,
        retryingFetch,
        // 解引用只在入口建一个超时信号，重试会复用它：预算要覆盖全部尝试与退避，
        // 否则首跳慢一点就会让后续重试落在同一个已超时的信号上
        LFS_BATCH_TIMEOUT_MS * (options.rateLimitRetryDelaysMs.length + 1)
    ).catch((error: unknown) => {
        const rateLimited = findRateLimitedCause(error);
        if (rateLimited) throw rateLimited;
        // 「不是 LFS 文件」是最常见的正常回落（zip 直接提交在仓库里），不该刷警告；
        // 其余原因要留痕：batch 说「对象不存在」通常意味着清单的 sha256 与仓库里的包对不上
        // （改了包没改摘要），而回落路径最后往往以限流收场，根因就查不到了
        const reason = toErrorMessage(error);
        if (!reason.includes('no download href')) {
            logger.warn(`[pluginmgr] LFS batch unavailable (${reason}), falling back to raw: ${spec}`);
        }
        return undefined;
    });
    if (!resolved) return false;
    const response = await fetchWithRateLimitRetry(
        () => options.fetchArchive(resolved.href, { headers: resolved.headers }),
        options.rateLimitRetryDelaysMs
    );
    if (!response.ok) {
        // CDN 抖动、签名过期、自建 LFS 给了个坏 href：这条通道走不通不代表包不可用。
        // 回落到常规流程再试一次，别把它变成一次硬失败（那是改动前的行为都没有的失败面）
        await response.body?.cancel().catch(() => undefined);
        logger.warn(`[pluginmgr] LFS CDN download failed with HTTP ${response.status}, falling back: ${spec}`);
        return false;
    }
    await writeArchiveResponse(response, response.body, archivePath, {
        onProgress: options.onProgress,
        expect: integrity
    });
    return true;
}

/**
 * 下载远程插件归档包。
 *
 * 边下边写到临时目录：归档包可能几十兆，先整包读进内存既费内存又没法显示进度。
 * 进度按响应体分块回调，调用方（插件市场）据此更新界面。
 *
 * 两条路径：
 * - 清单给了内容 SHA-256 → 走 Git LFS batch（官方仓库用 LFS 托管归档包），直接拿
 *   CDN 直链，完全不碰共享 50 次/分钟配额的 api/v5 raw 端点；
 * - 其余情况 → raw 直链归一 + pointer 解引用，LFS 文件会多一次 api/v5 请求（遇 429 退避）。
 */
async function downloadPluginArchive(
    spec: string,
    destination: string,
    format: PluginArchiveFormat,
    options: DownloadArchiveOptions
): Promise<string> {
    const archivePath = path.join(destination, `plugin.${format}`);
    if (await downloadViaLfsBatch(spec, archivePath, options)) return archivePath;
    // GitCode 的 raw.gitcode.com 预览端点对 LFS 二进制直接 403、GitHub 的 blob 是网页：
    // 先归一成能拿到内容（或 pointer）的直链形态（非 git 托管地址原样保留）
    const target = normalizeGitDownloadUrl(spec);
    const firstResponse = await fetchWithRateLimitRetry(
        () => options.fetchArchive(target),
        options.rateLimitRetryDelaysMs
    );
    if (!firstResponse.ok) {
        // 取消未消费的响应体，连接立刻回到连接池；重试安装不会等 GC 才释放
        await firstResponse.body?.cancel().catch(() => undefined);
        throw new Error(`plugin.install_archive_download_failed:${firstResponse.status}`);
    }
    // LFS 托管的归档包拿到的是 pointer 文本而不是内容：解引用成 CDN 直链重新下载。
    // 解引用自己的两次请求（batch + 重下载）也走同一套退避，否则「任何一跳都被限流覆盖」
    // 这条约定会在最后一段漏水；超时预算同样要放大到覆盖全部尝试
    const lfs = await resolveResponseLfs(
        firstResponse,
        target,
        (input, init) =>
            fetchWithRateLimitRetry(() => options.fetchArchive(input, init), options.rateLimitRetryDelaysMs),
        {},
        LFS_BATCH_TIMEOUT_MS * (options.rateLimitRetryDelaysMs.length + 1)
    ).catch((error: unknown) => {
        const rateLimited = findRateLimitedCause(error);
        if (rateLimited) throw rateLimited;
        throw new Error(`plugin.install_lfs_unresolvable:${toErrorMessage(error)}`);
    });
    await writeArchiveResponse(lfs.response, lfs.stream, archivePath, {
        onProgress: options.onProgress,
        expect: options.integrity
    });
    return archivePath;
}

export interface SetPluginEnabledOptions {
    configDirectory?: string;
}

function readJson(file: string): Record<string, unknown> {
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<string, unknown>;
}

function installedPackageName(stagingDirectory: string): string {
    const packageJson = readJson(path.join(stagingDirectory, 'package.json'));
    const dependencies = packageJson.dependencies;
    if (!dependencies || typeof dependencies !== 'object' || Array.isArray(dependencies)) {
        throw new Error('plugin.install_package_not_found');
    }
    const names = Object.keys(dependencies);
    if (names.length !== 1) throw new Error('plugin.install_package_ambiguous');
    return names[0];
}

function packageDirectory(prefix: string, packageName: string): string {
    return path.join(prefix, 'node_modules', ...packageName.split('/'));
}

function relativeManagedPath(pluginId: string, packageName: string): string {
    return path.join(pluginId, 'node_modules', ...packageName.split('/'));
}

function directManagedPath(pluginId: string): string {
    return pluginId;
}

function directPluginDirectory(spec: string): string | undefined {
    const resolved = path.resolve(spec);
    return fs.existsSync(resolved) && fs.statSync(resolved).isDirectory() ? resolved : undefined;
}

function assertSafePluginId(id: string): void {
    if (!/^[a-zA-Z][a-zA-Z0-9._-]*$/.test(id)) throw new Error('plugin.install_invalid_id');
}

const MOVE_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/**
 * 安装期的宿主版本闸门：包内清单声明的 minOpenDeskVersion / maxOpenDeskVersion
 * 不满足当前宿主时，在落盘之前直接拒绝。三种来源（本地目录 / 压缩包 / npm）都只在
 * 暂存目录里落过内容，失败后由上层统一清理，用户插件目录里不留任何残留。
 *
 * 调用点在上架信息核对之后：市场条目与包内清单声明对不上时先报「信息不一致」，
 * 两者一致时才按包内真身给出版本引导。
 *
 * 与市场条目的下载前预检（app.ts installFromPluginRegistry）同一判定口径
 * （describeHostVersionIssue），只是数据源不同：条目校验的是市场上架信息，
 * 这里校验的是包内清单真身——条目没声明而包内声明的场景由这道闸兜住。
 */
function assertHostVersionCompatible(validated: ValidatedOpenDeskPluginPackage): void {
    const issue = describeHostVersionIssue(validated);
    if (issue) throw new PluginHostVersionError(issue.direction, issue.range, OPENDESK_RUNTIME_VERSION);
}

/**
 * 安装期平台闸门：清单声明了 platforms 且不含当前平台时拒绝安装。
 *
 * 没有这道闸时安装会「成功」，但插件随即被已装列表的平台过滤挡住，
 * 用户看到的是「安装成功却不显示」。市场路径在 installFromPluginRegistry
 * 有对应预检（isSupportedOnCurrentPlatform），这里补齐本地安装路径。
 */
function assertPlatformSupported(validated: ValidatedOpenDeskPluginPackage): void {
    const platforms = validated.platforms;
    if (platforms?.length && !platforms.includes(process.platform)) {
        // 结构化串带插件 id 与平台列表：渲染层模态与 formatPluginInstallError 都要从它取参数。
        // id 由 assertSafePluginId 限制为 [a-zA-Z][a-zA-Z0-9._-]*，不含冒号，可安全作分隔
        throw new Error(`plugin.install_platform_unsupported:${validated.id}:${platforms.join(', ')}`);
    }
}

function waitForMoveRetry(delay: number): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, delay);
        timer.unref?.();
    });
}

async function moveToTrash(source: string, configDirectory: string): Promise<void> {
    if (!fs.existsSync(source)) return;
    const trash = path.join(getPluginTrashDirectory(configDirectory), `${path.basename(source)}-${Date.now()}`);
    for (let attempt = 0; ; attempt += 1) {
        try {
            await fs.promises.rename(source, trash);
            return;
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (!code || !MOVE_RETRY_CODES.has(code) || attempt >= 4) throw error;
            await waitForMoveRetry(50 * 2 ** attempt);
        }
    }
}

export async function installPlugin(spec: string, options: PluginInstallOptions = {}): Promise<PluginInstallResult> {
    const configDirectory = options.configDirectory ?? getOpendeskDirectory();
    ensurePluginDirectories(configDirectory);
    const stagingDirectory = fs.mkdtempSync(path.join(getPluginStagingDirectory(configDirectory), 'install-'));
    const runNpm =
        options.runNpm ??
        ((args: string[], cwd: string) => defaultNpmRunner(args, cwd, getPluginCacheDirectory(configDirectory)));
    let stage: PluginInstallStage = 'install';
    let temporarySourceDirectory: string | undefined;
    try {
        const sourceDirectory = directPluginDirectory(spec);
        const archiveFormat = sourceDirectory ? undefined : pluginArchiveFormat(spec);
        let validated: ValidatedOpenDeskPluginPackage;
        let pluginDirectory: string;
        let managedPath: string;
        if (sourceDirectory || archiveFormat) {
            stage = 'validate';
            let extractedDirectory = sourceDirectory;
            if (archiveFormat) {
                stage = 'install';
                temporarySourceDirectory = fs.mkdtempSync(
                    path.join(getPluginStagingDirectory(configDirectory), 'archive-')
                );
                const extractionDirectory = path.join(temporarySourceDirectory, 'contents');
                fs.mkdirSync(extractionDirectory);
                const resolvedSpec = path.resolve(spec);
                let archivePath: string;
                if (fs.existsSync(resolvedSpec)) {
                    // 本地归档（调试清单里的相对地址）也按清单声明校验，否则这对值在本地调试下
                    // 会静默失效——那正是校验最容易被跳过的场景
                    archivePath = resolvedSpec;
                    if (options.archiveIntegrity) await verifyArchiveFile(archivePath, options.archiveIntegrity);
                } else {
                    archivePath = await downloadPluginArchive(spec, temporarySourceDirectory, archiveFormat, {
                        fetchArchive: options.fetch ?? ((input, init) => getPlatform().fetch(input, init)),
                        onProgress: options.onDownloadProgress,
                        integrity: options.archiveIntegrity,
                        rateLimitRetryDelaysMs: options.rateLimitRetryDelaysMs ?? DEFAULT_RATE_LIMIT_RETRY_DELAYS_MS
                    });
                }
                extractedDirectory = await extractPluginArchive(archivePath, extractionDirectory, archiveFormat);
                stage = 'validate';
            }
            if (!extractedDirectory) throw new Error('plugin.install_archive_root_not_found');
            // 先做结构校验：连插件都不是的包不必白拷贝一份到暂存目录
            validateOpenDeskPluginDirectory(extractedDirectory);
            stage = 'commit';
            pluginDirectory = stagingDirectory;
            await copyPluginContents(extractedDirectory, pluginDirectory);
            stage = 'validate';
            validated = validateOpenDeskPluginDirectory(pluginDirectory);
            stage = 'install';
            await installPluginDependencies(pluginDirectory, runNpm);
            stage = 'validate';
            managedPath = directManagedPath(validated.id);
        } else {
            fs.writeFileSync(
                path.join(stagingDirectory, 'package.json'),
                `${JSON.stringify({ name: 'opendesk-plugin-staging', private: true, version: '1.0.0' }, null, 2)}\n`,
                'utf-8'
            );
            const args = [
                'install',
                '--prefix',
                stagingDirectory,
                '--save-exact',
                '--install-links=true',
                '--no-bin-links',
                '--omit=dev',
                '--no-optional',
                '--audit=false',
                '--ignore-scripts',
                spec
            ];
            await runNpm(args, stagingDirectory);

            stage = 'resolve';
            const packageName = installedPackageName(stagingDirectory);
            pluginDirectory = packageDirectory(stagingDirectory, packageName);
            stage = 'validate';
            validated = validateOpenDeskPluginPackage(pluginDirectory);
            managedPath = relativeManagedPath(validated.id, packageName);
        }
        assertSafePluginId(validated.id);
        if (isBuiltinPluginId(validated.id, configDirectory)) {
            throw new Error(`plugin.install_builtin_conflict:${validated.id}`);
        }
        // 覆盖安装沿用旧记录的启停/选项/授权；上一版被内置插件顶掉时也保留用户的选择
        const previous = getPluginRecord(validated.id, configDirectory);
        // 落盘前的最后一道校验（市场安装用来核对上架信息与包内清单）：抛错就整单失败，
        // 此时 destination 还没被挪走，旧版本原样留在磁盘上
        options.verifyStaged?.({ id: validated.id, directory: pluginDirectory });
        // 宿主版本闸门放在上架信息核对之后：条目与包内清单的声明对不上时先报「信息不一致」
        // （那才是根因），两者一致时才按包内真身给出版本引导
        assertHostVersionCompatible(validated);
        // 平台闸门与市场路径同一时机：落盘前拒绝，避免「安装成功却不显示」
        assertPlatformSupported(validated);
        stage = 'commit';
        const integrity = computePluginIntegrity(pluginDirectory);
        const destination = path.join(getPluginsDirectory(configDirectory), validated.id);
        await moveToTrash(destination, configDirectory);
        fs.renameSync(stagingDirectory, destination);

        const record: PluginRegistryRecord = {
            id: validated.id,
            source: 'local',
            path: managedPath,
            spec,
            enabled: previous?.enabled ?? true,
            installedAt: new Date().toISOString(),
            integrity,
            options: previous?.options ?? {},
            grantedCapabilities: previous?.grantedCapabilities
        };
        upsertPluginRecord(record, configDirectory);
        logger.info(`Installed plugin: ${validated.id}`);
        return { success: true, id: validated.id };
    } catch (error) {
        if (fs.existsSync(stagingDirectory)) fs.rmSync(stagingDirectory, { recursive: true, force: true });
        const message = error instanceof Error ? error.message : String(error);
        logger.error(`Plugin install failed: ${spec}`, error);
        return {
            success: false,
            // 限流的诊断串统一成既有形态 `<前缀>:<档位>`：这句会被拼进界面提示，
            // 换成英文短语只会让人以为是自己填错了地址
            error: error instanceof RateLimitedError ? `plugin.install_rate_limited:${error.scope}` : message,
            errorCode: classifyPluginInstallError(error, stage)
        };
    } finally {
        if (temporarySourceDirectory && fs.existsSync(temporarySourceDirectory)) {
            fs.rmSync(temporarySourceDirectory, { recursive: true, force: true });
        }
    }
}

export interface UninstallPluginOptions {
    configDirectory?: string;
    /**
     * 是否同时删除插件的私有数据目录（`plugins/.pluginmgr/data/<id>`）。
     * 默认 false：保留数据，重新安装同一插件 id 后可继续使用。
     */
    removeData?: boolean;
}

export type UninstallTargetResolution = { ok: true; target: string } | { ok: false; error: string };

/**
 * 解析卸载要删除的磁盘目标，或在不能卸载时给出拒绝原因。
 *
 * 单独暴露出来是为了让宿主在**释放插件运行实例之前**先做检查：内置与附加插件目录里的
 * 插件、以及已不存在的插件都不该被 deactivate，否则会白白拆掉一个正在运行的内置渠道
 * 插件再装回来。
 */
export function resolveUninstallTarget(
    id: string,
    configDirectory: string = getOpendeskDirectory()
): UninstallTargetResolution {
    const pluginsRoot = path.resolve(getPluginsDirectory(configDirectory));
    const record = getPluginRecord(id, configDirectory);
    // 内置记录（含附加插件目录）与运行状态无关：即使插件当前被禁用，也不该报「找不到插件」
    if (record?.source === 'builtin') return { ok: false, error: 'plugin.uninstall_builtin' };
    if (record && !path.isAbsolute(record.path)) {
        // Registry records for plugins inside the plugins directory always start
        // with the container entry (directory or single plugin file).
        const target = path.resolve(pluginsRoot, record.path.split(/[\\/]/)[0]);
        if (!target.startsWith(`${pluginsRoot}${path.sep}`)) {
            return { ok: false, error: 'plugin.uninstall_invalid_path' };
        }
        return { ok: true, target };
    }
    const candidate = discoverPlugins({ configDirectory }).candidates.find((entry) => entry.id === id);
    if (!candidate) return { ok: false, error: `Plugin not found: ${id}` };
    if (candidate.source === 'builtin') return { ok: false, error: 'plugin.uninstall_builtin' };
    const spec = path.resolve(candidate.spec);
    if (!spec.startsWith(`${pluginsRoot}${path.sep}`)) {
        return { ok: false, error: 'plugin.uninstall_invalid_path' };
    }
    return { ok: true, target: spec };
}

export async function uninstallPlugin(
    id: string,
    configDirectoryOrOptions: string | UninstallPluginOptions = getOpendeskDirectory()
): Promise<{ success: boolean; error?: string }> {
    const options =
        typeof configDirectoryOrOptions === 'string'
            ? { configDirectory: configDirectoryOrOptions }
            : configDirectoryOrOptions;
    const configDirectory = options.configDirectory ?? getOpendeskDirectory();
    const resolution = resolveUninstallTarget(id, configDirectory);
    if (!resolution.ok) return { success: false, error: resolution.error };
    try {
        ensurePluginDirectories(configDirectory);
        await moveToTrash(resolution.target, configDirectory);
        // 数据目录按插件 id 拼接（不是磁盘容器目录名，两者未必一致）
        if (options.removeData) removePluginDataDirectory(id, configDirectory);
        removePluginRecord(id, configDirectory);
        return { success: true };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.error(`Plugin uninstall failed: ${id}`, error);
        return { success: false, error: message };
    }
}

/**
 * 删除插件私有数据目录。
 *
 * 数据目录不进回收站：它只是插件的运行态数据，没有代码可恢复的价值；而 `moveToTrash`
 * 用 `<basename>-<timestamp>` 命名，插件目录与数据目录 basename 相同时会在同一毫秒撞名，
 * 导致卸载"半成功"（代码目录已进 trash、数据目录报错、注册表记录残留）。
 *
 * `maxRetries` 走 Node 内置的 EPERM/EBUSY 重试：插件的 sqlite、缓存文件常被刚释放的
 * MCP 子进程短暂占用，一次失败就放弃会让"已删除数据"的提示变成谎报。
 *
 * 重试后仍失败只记录警告：此时插件代码目录已经移走，把已完成卸载判为失败会让运行时、
 * 磁盘与注册表三者不一致，用户也无法重试。
 */
function removePluginDataDirectory(pluginId: string, configDirectory: string): void {
    const directory = getPluginDataDirectory(pluginId, configDirectory);
    try {
        fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error) {
        logger.warn(`Plugin data directory removal failed: ${pluginId}`, error);
    }
}

export function listInstalledPlugins(configDirectory?: string): PluginRegistryRecord[] {
    return listPluginRecords(configDirectory);
}

/**
 * 展示口径的插件记录：比 registry 多一个「启停由清单固定」标记。
 * CLI/TUI 列表据此标明固定启停的原因，与 GUI 插件中心的系统标记保持一致。
 */
export interface VisiblePluginRecord extends PluginRegistryRecord {
    system?: boolean;
}

/**
 * 该 id 是否已经被内置级插件占用（默认内置目录 + 附加插件目录）。
 *
 * 内置插件的 ID 具有最高优先级：同 ID 的本地/市场插件装上去也只会被盖掉，因此一律拒绝安装。
 * 被禁用的内置插件不在发现结果里，所以再看一眼注册表记录；但只在记录指向的插件仍在磁盘上时
 * 才算冲突——附加目录撤掉后留下的残留记录不该永久堵住同名插件的安装。
 *
 * 安装流程与插件市场的下载前预检共用这一判定，避免「市场显示能装、装完才报冲突」。
 */
export function isBuiltinPluginId(id: string, configDirectory: string = getOpendeskDirectory()): boolean {
    const record = getPluginRecord(id, configDirectory);
    if (record?.source === 'builtin' && fs.existsSync(resolvePluginRecordPath(record, configDirectory))) return true;
    return discoverPlugins({ configDirectory }).candidates.some(
        (candidate) => candidate.source === 'builtin' && candidate.id === id
    );
}

/**
 * 对外展示口径的插件列表：registry 记录与 discovery 候选合并，与 GUI 插件
 * 管理页（PluginMgrApplication.list）保持一致，内置、附加插件目录与本地散装
 * 插件均可见。平台不匹配的插件（如鸿蒙专属插件）不出现在列表中。
 */
export function listVisiblePlugins(options: { configDirectory?: string } = {}): VisiblePluginRecord[] {
    const resolvedConfigDirectory = options.configDirectory ?? getOpendeskDirectory();
    const records = listPluginRecords(resolvedConfigDirectory);
    const discovery = discoverPlugins({ configDirectory: resolvedConfigDirectory });
    const candidatesById = new Map(discovery.candidates.map((candidate) => [candidate.id, candidate]));
    const merged = new Map<string, VisiblePluginRecord>(
        records
            // 与 pluginmgr 列表同口径：记录指向的插件已经不在磁盘上（不再内置、目录被删、
            // 外部目录被撤）时不再展示——那是一个既不能启用也不能卸载的幽灵条目。
            .filter((record) => !isStalePluginRecord(record, resolvedConfigDirectory))
            .map((record) => [record.id, record])
    );
    for (const candidate of discovery.candidates) {
        if (merged.has(candidate.id)) continue;
        merged.set(candidate.id, {
            id: candidate.id,
            source: candidate.source,
            path: candidate.spec,
            enabled: candidate.enabled,
            system: candidate.system,
            options: candidate.options ?? {},
            grantedCapabilities: candidate.grantedCapabilities
        });
    }
    // 展示路径与 GUI 列表对齐（candidate?.spec ?? record?.path）：registry 记录
    // （启停/安装策略会写相对路径）优先采用 discovery 的绝对 spec，未被
    // discovery 覆盖的记录（如被禁用插件）按来源解析为绝对路径。
    // 启停状态同样以 discovery 为准：清单固定启停（system）的内置插件不采信 registry。
    const platformFiltered: VisiblePluginRecord[] = [];
    for (const [id, record] of merged) {
        const candidate = candidatesById.get(id);
        // 有候选时整条记录都采用 discovery 口径（来源、路径、启停、system）：只取部分字段
        // 会出现「路径指向内置目录、来源却写着 local」这类自相矛盾的展示。
        const displayRecord = candidate
            ? {
                  ...record,
                  source: candidate.source,
                  path: candidate.spec,
                  enabled: candidate.enabled,
                  system: candidate.system
              }
            : { ...record, path: resolvePluginRecordPath(record, resolvedConfigDirectory) };
        // 平台过滤与 GUI 列表对齐：对所有条目生效（含 registry 记录），
        // 清单缺失或损坏时保持展示。
        try {
            const spec = candidate?.spec ?? displayRecord.path;
            const resolved = resolvePluginEntry(spec, resolvedConfigDirectory);
            const manifest = resolved
                ? readPluginManifest(resolved.entry, resolved.rootDir)
                : readStaticOnlyPluginManifest(spec);
            if (manifest?.platforms?.length && !manifest.platforms.includes(process.platform as PluginPlatform)) {
                continue;
            }
        } catch {
            // keep displaying
        }
        platformFiltered.push(displayRecord);
    }
    return platformFiltered.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * 插件是否由清单固定启停（内置插件在清单里声明了 `system: true`）。
 *
 * 固定后 pluginmgr 不再允许切换开关，实际状态直接沿用清单里的 `enabled`：
 * `true`（或缺省）恒启用，`false` 恒禁用。
 */
export function isPluginEnabledFixed(id: string, options: SetPluginEnabledOptions = {}): boolean {
    const candidate = discoverPlugins({ configDirectory: options.configDirectory }).candidates.find(
        (entry) => entry.id === id
    );
    return candidate?.system === true;
}

export function setPluginEnabled(
    id: string,
    enabled: boolean,
    configDirectoryOrOptions?: string | SetPluginEnabledOptions
): boolean {
    const options =
        typeof configDirectoryOrOptions === 'string'
            ? { configDirectory: configDirectoryOrOptions }
            : (configDirectoryOrOptions ?? {});
    const resolvedConfigDirectory = options.configDirectory ?? getOpendeskDirectory();
    // 一次发现同时给出「能否改开关」与「候选记录」：清单固定启停的插件写注册表也不会生效
    //（发现阶段始终以清单为准），直接拒绝，避免留下「注册表说启用、运行时仍然禁用」的假状态。
    const candidate = discoverPlugins({ configDirectory: resolvedConfigDirectory }).candidates.find(
        (entry) => entry.id === id
    );
    if (candidate?.system) return false;
    let record = getPluginRecord(id, resolvedConfigDirectory);
    if (!record) {
        if (!candidate) return false;
        record = {
            id,
            source: candidate.source,
            path: toPluginRecordPath(candidate.spec, getPluginRecordRoot(candidate.source, resolvedConfigDirectory)),
            enabled: true,
            options: candidate.options ?? {},
            grantedCapabilities: candidate.grantedCapabilities
        };
    }
    upsertPluginRecord({ ...record, enabled }, resolvedConfigDirectory);
    return true;
}

export function verifyInstalledPlugin(id: string, configDirectory?: string): PluginVerification | undefined {
    const record = getPluginRecord(id, configDirectory);
    return record ? verifyPluginRecord(record, configDirectory) : undefined;
}
