/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

/**
 * 社区灵感案例清单的加载。
 *
 * 清单不打进包里，从 GitCode 预发布 release 的静态资产拉取（独立 inspiration tag），
 * 社区新增或更新灵感案例不需要发版。本地调试时把
 * `OPENDESK_INSPIRATION_COMMUNITY_CATALOG` 指向一个本地 JSON 文件即可跳过网络
 * （仅调试用，发布环境不要设置）。
 *
 * 清单是远程数据，因此按下面的策略取用（与测评集清单一致）：
 * - 内存缓存 + 并发去重：5 分钟内多次打开灵感页不再各自重新请求，
 *   手动刷新通过 `forceRefresh` 绕过；
 * - 单条容错：某一条清单项写坏只跳过它并告警，不让整份清单作废
 *   （只有整份清单一条都用不了才报错，好让调用方回退到缓存）；
 * - 断网兜底：拉取失败时回退到上次成功拉到的清单（原文缓存到应用数据目录）。
 *   界面不区分「线上清单」和「离线缓存」：缓存里那条清单项的版本号就是实际能装到的版本，
 *   只有拉取彻底失败（连缓存都没有）时才会报错。
 */

import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createHash, randomUUID } from 'node:crypto';
import AdmZip from 'adm-zip';
import {
    InspirationCommunityCaseEntrySchema,
    parseInspirationCase,
    OFFICIAL_INSPIRATION_CHANNEL_ID,
    type InspirationCase,
    type InspirationCommunityCaseEntry
} from './common.js';
import type { LoadedInspirationCase } from './catalog.js';
import { resolveInspirationDownloadBlock } from './catalog-common.js';
import { toErrorMessage } from '../../../common/utils/error.js';
import { logger } from '../../utils/logger.js';

/** 线上清单地址（GitCode 预发布 release 的静态资产） */
export const INSPIRATION_COMMUNITY_CATALOG_URL =
    'https://gitcode.com/openharmony-robot/OpenDesk/releases/download/inspiration/catalog.json';

/**
 * 系统默认（官方）灵感社区来源的稳定 id，定义见 common.ts。
 * 此处 re-export：安装记录与扫描的兜底逻辑（历史已安装案例无记录时按官方展示）在本文件，就近引用。
 */
export { OFFICIAL_INSPIRATION_CHANNEL_ID };

/** 案例目录内记录安装来源渠道的文件名（下载安装时写入，供渠道页签过滤展示） */
export const INSPIRATION_INSTALL_CHANNEL_FILE = 'channel.json';

/** 本地调试：把清单换成该环境变量指向的本地 JSON 文件 */
export const INSPIRATION_COMMUNITY_CATALOG_PATH_ENV = 'OPENDESK_INSPIRATION_COMMUNITY_CATALOG';

/** 断网兜底用的缓存文件名（放在应用数据目录下）；官方来源沿用，见 wiring.ts */
export const INSPIRATION_COMMUNITY_CATALOG_CACHE_FILE = 'catalog-cache.json';

/**
 * 自定义灵感社区来源的清单缓存文件：文件名带上清单地址的短哈希。
 *
 * 用户改掉来源地址后，旧地址的缓存文件仍然「新鲜」（5 分钟内），若继续复用同一个
 * 文件名，改完地址后的几分钟里灵感页显示的还是旧来源的案例。把地址纳入文件名，
 * 换地址就等于换缓存，不需要额外失效逻辑。
 */
export function customCommunityChannelCacheFile(dataDirectory: string, channelId: string, url: string): string {
    // 渠道 id 来自用户配置，收敛到安全字符集，避免被当成路径分隔符用
    const safeName = channelId.replaceAll(/[^A-Za-z0-9._-]+/g, '_') || 'channel';
    const digest = createHash('sha1').update(url).digest('hex').slice(0, 8);
    return path.join(dataDirectory, 'community-catalog-cache', `${safeName}-${digest}.json`);
}

const FETCH_TIMEOUT_MS = 15000;

/** 清单内存缓存有效期：避免切页签、点下载各自再拉一遍远程清单 */
const MEMORY_CACHE_TTL_MS = 5 * 60 * 1000;

export interface LoadCommunityCatalogOptions {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    /** 清单地址；缺省为官方 GitCode 归档，自定义灵感社区来源传入它自己的清单地址 */
    catalogUrl?: string;
    /** 清单缓存文件；拉取成功时写入，拉取失败时回退读取 */
    cacheFile?: string;
    /** 跳过内存缓存，强制重新拉取一次（手动刷新用） */
    forceRefresh?: boolean;
    /** 内存缓存有效期，默认 5 分钟 */
    memoryTtlMs?: number;
}

export interface ParseCommunityCatalogOptions {
    /**
     * 单条清单项无效时跳过并告警，而不是整份清单报错。
     * 加载线上/缓存清单时应当开启：远程 JSON 是人手编辑的，一条写坏不该让所有灵感案例都消失。
     */
    lenient?: boolean;
    /** 是否允许 http 下载地址；只有本地调试清单允许（线上清单必须走 https） */
    allowInsecureDownloadUrl?: boolean;
}

interface MemoryCache {
    /** 缓存归属（远程清单 + 缓存文件路径），配置变了不会误用旧缓存 */
    key: string;
    entries: InspirationCommunityCaseEntry[];
    fetchedAt: number;
}

let memoryCache: MemoryCache | null = null;
let inFlight: { key: string; promise: Promise<InspirationCommunityCaseEntry[]> } | null = null;

/** 清空内存缓存（换配置或测试用） */
export function resetCommunityCatalogCache(): void {
    memoryCache = null;
    inFlight = null;
}

/** 加载社区案例清单：环境变量指定了本地文件时读文件，否则请求线上清单 */
export async function loadCommunityCatalog(
    options: LoadCommunityCatalogOptions = {}
): Promise<InspirationCommunityCaseEntry[]> {
    const localPath = (process.env[INSPIRATION_COMMUNITY_CATALOG_PATH_ENV] ?? '').trim();
    if (localPath) {
        logger.warn(
            `[inspiration] community catalog is overridden by ${INSPIRATION_COMMUNITY_CATALOG_PATH_ENV}: ${localPath}`
        );
        return parseCommunityCatalogDocument(await readLocalCatalog(localPath), localPath, {
            lenient: true,
            allowInsecureDownloadUrl: true
        });
    }

    const catalogUrl = options.catalogUrl ?? INSPIRATION_COMMUNITY_CATALOG_URL;
    const key = `remote|${catalogUrl}|${options.cacheFile ?? ''}`;
    const ttl = options.memoryTtlMs ?? MEMORY_CACHE_TTL_MS;
    if (!options.forceRefresh) {
        if (memoryCache && memoryCache.key === key && Date.now() - memoryCache.fetchedAt < ttl) {
            return cloneEntries(memoryCache.entries);
        }
        // 并发调用（首屏 + 切页签 + 点下载）共用同一次请求，避免弱网下越等越慢
        if (inFlight && inFlight.key === key) {
            return cloneEntries(await inFlight.promise);
        }
    }

    const promise = loadRemoteCatalog(options, catalogUrl, key);
    inFlight = { key, promise };
    try {
        return cloneEntries(await promise);
    } finally {
        if (inFlight?.promise === promise) inFlight = null;
    }
}

/** 解析清单文档（顶层为 { schemaVersion, cases }） */
export function parseCommunityCatalogDocument(
    raw: unknown,
    source: string,
    options: ParseCommunityCatalogOptions = {}
): InspirationCommunityCaseEntry[] {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error(`Community case catalog ${source} must be a JSON object`);
    }
    const document = raw as { schemaVersion?: unknown; cases?: unknown };
    if (document.schemaVersion !== 1) {
        throw new Error(`Community case catalog ${source} must declare schemaVersion 1`);
    }
    if (!Array.isArray(document.cases)) {
        throw new Error(`Community case catalog ${source} must contain a cases array`);
    }

    const entries: InspirationCommunityCaseEntry[] = [];
    const seen = new Set<string>();
    let firstFailure: Error | null = null;

    document.cases.forEach((item, index) => {
        const position = index + 1;
        const fail = (message: string): Error =>
            new Error(`Community case catalog ${source} entry #${position}: ${message}`);
        let entry: InspirationCommunityCaseEntry;
        try {
            entry = InspirationCommunityCaseEntrySchema.parse(item);
        } catch (error) {
            const failure = fail(`invalid entry (${toErrorMessage(error)})`);
            if (!options.lenient) throw failure;
            firstFailure ??= failure;
            logger.warn(`[inspiration] skip invalid community catalog entry #${position} from ${source}`);
            return;
        }
        if (!isDownloadUrlAllowed(entry.downloadUrl, options.allowInsecureDownloadUrl === true)) {
            const failure = fail(`download url must use https: ${entry.downloadUrl}`);
            if (!options.lenient) throw failure;
            firstFailure ??= failure;
            logger.warn(
                `[inspiration] skip community catalog entry #${position} from ${source}: insecure download url`
            );
            return;
        }
        if (seen.has(entry.id)) {
            const failure = fail(`duplicate case id ${entry.id}`);
            if (!options.lenient) throw failure;
            firstFailure ??= failure;
            logger.warn(
                `[inspiration] skip duplicate community catalog entry #${position} from ${source}: id ${entry.id}`
            );
            return;
        }
        seen.add(entry.id);
        entries.push(entry);
    });

    // 一条都用不了说明这份清单是坏的：报出第一条错误，调用方好回退到缓存
    if (entries.length === 0 && document.cases.length > 0 && firstFailure) {
        throw firstFailure;
    }
    return entries;
}

async function loadRemoteCatalog(
    options: LoadCommunityCatalogOptions,
    catalogUrl: string,
    key: string
): Promise<InspirationCommunityCaseEntry[]> {
    try {
        const raw = await fetchRemoteCatalog(options, catalogUrl);
        const entries = parseCommunityCatalogDocument(raw, catalogUrl, {
            lenient: true,
            // 与取清单时同一套安全边界：非 https 来源才放行明文 http 下载地址
            allowInsecureDownloadUrl: !/^https:\/\//i.test(catalogUrl)
        });
        memoryCache = { key, entries, fetchedAt: Date.now() };
        await writeCatalogCache(options.cacheFile, raw);
        return entries;
    } catch (error) {
        const failure = asError(error);
        logger.warn(
            `[inspiration] failed to load community catalog from ${catalogUrl}, ` +
                `falling back to cache: ${toErrorMessage(failure)}`
        );
        // 线上拉不到（断网 / 清单写坏）时退回上次成功拉到的清单
        const cached = await readCatalogCache(options.cacheFile);
        if (cached) {
            try {
                const entries = parseCommunityCatalogDocument(cached, options.cacheFile ?? catalogUrl, {
                    lenient: true
                });
                memoryCache = { key, entries, fetchedAt: Date.now() };
                return entries;
            } catch (cacheError) {
                // 缓存也坏了就别拿它的错误盖住真正的原因
                logger.warn(
                    `[inspiration] community catalog cache ${options.cacheFile ?? ''} is unusable: ${toErrorMessage(cacheError)}`
                );
            }
        }
        throw failure;
    }
}

async function readLocalCatalog(localPath: string): Promise<unknown> {
    try {
        const text = await fs.promises.readFile(localPath, 'utf8');
        return JSON.parse(text);
    } catch (error) {
        throw new Error(`Failed to read community case catalog file ${localPath}: ${toErrorMessage(error)}`);
    }
}

/** 缓存线上清单原文；写失败不影响本次使用 */
async function writeCatalogCache(cacheFile: string | undefined, raw: unknown): Promise<void> {
    if (!cacheFile) return;
    const tempFile = `${cacheFile}.${process.pid}-${randomUUID()}.tmp`;
    try {
        await fs.promises.mkdir(path.dirname(cacheFile), { recursive: true });
        await fs.promises.writeFile(tempFile, JSON.stringify(raw, null, 2), 'utf8');
        // 先写临时文件再改名：并发写/进程被杀都不会留下半截 JSON，断网兜底才不会跟着一起失效
        await fs.promises.rename(tempFile, cacheFile);
    } catch (error) {
        logger.warn(`[inspiration] failed to write community catalog cache ${cacheFile}: ${toErrorMessage(error)}`);
        await fs.promises.rm(tempFile, { force: true }).catch(() => undefined);
    }
}

async function readCatalogCache(cacheFile: string | undefined): Promise<unknown> {
    if (!cacheFile) return null;
    try {
        return JSON.parse(await fs.promises.readFile(cacheFile, 'utf8'));
    } catch (error) {
        // 首次运行本来就没有缓存，不必刷一条告警
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
            logger.warn(`[inspiration] failed to read community catalog cache ${cacheFile}: ${toErrorMessage(error)}`);
        }
        return null;
    }
}

async function fetchRemoteCatalog(options: LoadCommunityCatalogOptions, catalogUrl: string): Promise<unknown> {
    const fetchImpl = options.fetchImpl ?? globalThis.fetch;
    let text: string;
    try {
        const response = await fetchImpl(catalogUrl, {
            signal: AbortSignal.timeout(options.timeoutMs ?? FETCH_TIMEOUT_MS)
        });
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        text = await response.text();
    } catch (error) {
        throw new Error(`Failed to fetch community case catalog from ${catalogUrl}: ${toErrorMessage(error)}`);
    }
    try {
        return JSON.parse(text);
    } catch (error) {
        throw new Error(`Failed to fetch community case catalog from ${catalogUrl}: ${toErrorMessage(error)}`);
    }
}

function cloneEntries(entries: InspirationCommunityCaseEntry[]): InspirationCommunityCaseEntry[] {
    // title / description 是嵌套对象，structuredClone 避免调用方污染内存缓存
    return structuredClone(entries);
}

function asError(error: unknown): Error {
    return error instanceof Error ? error : new Error(toErrorMessage(error));
}

/**
 * 下载地址校验。
 *
 * 清单是远程数据，下载又是主进程直接落盘解压，所以线上清单只接受 https；
 * `file://` 之类的协议、以及明文 http 一律拒绝（本地调试清单才放行 http）。
 */
function isDownloadUrlAllowed(value: string, allowInsecure: boolean): boolean {
    if (!value) return false;
    try {
        const protocol = new URL(value).protocol;
        if (protocol === 'https:') return true;
        return allowInsecure && protocol === 'http:';
    } catch {
        return false;
    }
}

// ── 社区案例下载安装 ─────────────────────────────────────────────────────

/** 单个案例压缩包的默认体积上限 */
const DOWNLOAD_MAX_BYTES = 4 * 1024 * 1024 * 1024;

/** 下载停滞看门狗的默认超时：连接假死时不能让任务永远挂在 downloading */
const DOWNLOAD_STALL_TIMEOUT_MS = 60_000;

/** 单个社区案例的下载任务状态（渲染层据此画进度条） */
export interface CommunityDownloadState {
    caseId: string;
    status: 'downloading' | 'installing' | 'done' | 'failed';
    receivedBytes: number;
    totalBytes: number | null;
    error: string;
}

export interface DownloadCommunityCaseOptions {
    fetchImpl?: typeof fetch;
    /** 压缩包体积上限，超过即拒绝（防止恶意清单把磁盘塞满） */
    maxBytes?: number;
    /** 下载停滞看门狗超时；流上超过该时长没有任何新数据就中止 */
    stallTimeoutMs?: number;
    /** 本次下载来自哪个灵感社区来源（渠道 id）；安装后记录在案例目录，渠道页签据此过滤展示 */
    channelId?: string;
}

/**
 * 社区灵感案例的本地存储：下载、校验、安装到 `{root}/cases/{caseId}`。
 *
 * 坏包绝不污染已安装案例：先下载到临时目录，sha256 与清单比对通过、包内
 * manifest 与清单条目一致后才整体换位；更新覆盖时先备份旧目录，rename 失败
 * 原样还回（Windows 下 rename 非空目录会失败）。
 */
export class CommunityInspirationStore {
    private readonly casesDir: string;
    private readonly tmpDir: string;
    private readonly downloads = new Map<string, CommunityDownloadState>();
    private readonly downloadListeners = new Set<() => void>();
    private downloadNotifyTimer: NodeJS.Timeout | null = null;

    constructor(root: string) {
        this.casesDir = path.join(root, 'cases');
        this.tmpDir = path.join(root, 'tmp');
    }

    /** 创建存储根目录；cases 目录留到首次安装时再落盘，空目录会让「是否装过」的判断变模糊 */
    init(): void {
        fs.mkdirSync(this.tmpDir, { recursive: true });
    }

    isInstalled(caseId: string): boolean {
        return fs.existsSync(path.join(this.casesDir, caseId, 'manifest.json'));
    }

    readInstalledManifest(caseId: string): InspirationCase | null {
        try {
            const raw = JSON.parse(fs.readFileSync(path.join(this.casesDir, caseId, 'manifest.json'), 'utf8'));
            return parseInspirationCase(raw);
        } catch {
            return null;
        }
    }

    /** 扫描已安装的社区案例；单个 manifest 坏掉只跳过它，不让整个列表打不开 */
    listInstalledCases(): LoadedInspirationCase[] {
        const cases: LoadedInspirationCase[] = [];
        for (const name of this.safeReadDir(this.casesDir)) {
            const directory = path.join(this.casesDir, name);
            try {
                if (!fs.statSync(directory).isDirectory()) continue;
                const manifest = parseInspirationCase(
                    JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'))
                );
                cases.push({ manifest, directory, channelId: this.readInstallChannel(directory) });
            } catch (error) {
                logger.warn(`[inspiration] skip unusable community case ${name}: ${toErrorMessage(error)}`);
            }
        }
        // 按 id 排序，保证列表顺序稳定
        return cases.sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
    }

    /** 安装落位后记录来源渠道；写失败不影响安装结果（列表侧按官方渠道兜底展示） */
    private recordInstallChannel(targetDir: string, channelId?: string): void {
        try {
            fs.writeFileSync(
                path.join(targetDir, INSPIRATION_INSTALL_CHANNEL_FILE),
                JSON.stringify({ channelId: channelId?.trim() || OFFICIAL_INSPIRATION_CHANNEL_ID })
            );
        } catch (error) {
            logger.warn(
                `[inspiration] failed to record install channel for ${path.basename(targetDir)}: ${toErrorMessage(error)}`
            );
        }
    }

    /**
     * 读取案例的安装来源渠道。渠道归属功能上线前安装的历史案例没有记录、
     * 或记录被写坏：按官方来源兜底，不能让整个列表打不开。
     */
    private readInstallChannel(directory: string): string {
        try {
            const raw = JSON.parse(fs.readFileSync(path.join(directory, INSPIRATION_INSTALL_CHANNEL_FILE), 'utf8')) as {
                channelId?: unknown;
            };
            const channelId = typeof raw.channelId === 'string' ? raw.channelId.trim() : '';
            return channelId || OFFICIAL_INSPIRATION_CHANNEL_ID;
        } catch {
            return OFFICIAL_INSPIRATION_CHANNEL_ID;
        }
    }

    /** 当前所有下载任务的状态快照 */
    listDownloads(): CommunityDownloadState[] {
        return [...this.downloads.values()].map((state) => ({ ...state }));
    }

    /** 订阅下载状态变化（节流推送），返回取消订阅函数 */
    onDownloadChange(listener: () => void): () => void {
        this.downloadListeners.add(listener);
        return () => this.downloadListeners.delete(listener);
    }

    /**
     * 卸载社区案例：移除案例目录并清掉它的下载状态。
     *
     * caseId 来自渲染层，先确认解析结果落在社区案例目录内再碰文件系统；
     * 下载/安装中的案例拒绝删除（安装流程还在往目录里写，删一半会留下残缺状态）。
     */
    deleteCase(caseId: string): void {
        const target = path.resolve(this.casesDir, caseId);
        if (!isInside(this.casesDir, target)) {
            throw new Error(`Case id ${caseId} escapes the community case directory, refusing to delete`);
        }
        const current = this.downloads.get(caseId);
        if (current && (current.status === 'downloading' || current.status === 'installing')) {
            throw new Error(`Case ${caseId} is already being downloaded`);
        }
        if (!fs.existsSync(path.join(target, 'manifest.json'))) {
            throw new Error(`Case ${caseId} is not installed`);
        }
        fs.rmSync(target, { recursive: true, force: true });
        // 清掉下载状态并推送：社区卡片回到「下载」而不是残留「已安装」
        if (this.downloads.delete(caseId)) this.notifyDownloadsSoon();
    }

    /**
     * 从清单条目的下载地址拉取压缩包并安装。
     *
     * 同一案例已在下载/安装中时直接拒绝；本地已有该案例时按「更新」处理，
     * 沿用案例 id 整体覆盖。只有清单版本比本地新才放行覆盖（与渲染层三态
     * 判定同口径）：同版重装、旧清单条目降级都会被拒，坏 manifest 除外
     * （那是修复路径，见 resolveInspirationDownloadBlock）。
     */
    async downloadCase(
        entry: InspirationCommunityCaseEntry,
        options: DownloadCommunityCaseOptions = {}
    ): Promise<InspirationCase> {
        const current = this.downloads.get(entry.id);
        if (current && (current.status === 'downloading' || current.status === 'installing')) {
            throw new Error(`Case ${entry.id} is already being downloaded`);
        }
        // 版本闸门放在登记下载状态之前：被拒绝的请求不会在下载列表里留下痕迹
        const block = resolveInspirationDownloadBlock(
            this.isInstalled(entry.id),
            this.readInstalledManifest(entry.id)?.version,
            entry.version
        );
        if (block) {
            const reason =
                block === 'alreadyInstalled'
                    ? `version ${entry.version} is already installed`
                    : `installed version is newer than ${entry.version}`;
            throw new Error(`Case ${entry.id} ${reason}, refusing to download`);
        }
        const fetchImpl = options.fetchImpl ?? globalThis.fetch;
        const state: CommunityDownloadState = {
            caseId: entry.id,
            status: 'downloading',
            receivedBytes: 0,
            totalBytes: null,
            error: ''
        };
        this.downloads.set(entry.id, state);
        this.notifyDownloadsNow();

        const archivePath = path.join(this.tmpDir, `download-${randomUUID()}.zip`);
        try {
            await this.downloadArchive(
                entry.downloadUrl,
                archivePath,
                fetchImpl,
                (receivedBytes, totalBytes) => {
                    state.receivedBytes = receivedBytes;
                    state.totalBytes = totalBytes;
                    // 自带节流，进度刷新不会把主进程刷爆
                    this.notifyDownloadsSoon();
                },
                options.stallTimeoutMs,
                options.maxBytes
            );
            await verifyChecksum(archivePath, entry.sha256);
            state.status = 'installing';
            state.receivedBytes = state.totalBytes ?? state.receivedBytes;
            this.notifyDownloadsNow();

            const manifest = await this.installArchive(archivePath, entry, options.channelId);
            state.status = 'done';
            this.notifyDownloadsNow();
            return manifest;
        } catch (error) {
            state.status = 'failed';
            state.error = toErrorMessage(error);
            this.notifyDownloadsNow();
            logger.warn(`[inspiration] download case ${entry.id} from ${entry.downloadUrl} failed: ${state.error}`);
            throw error;
        } finally {
            try {
                fs.rmSync(archivePath, { force: true });
            } catch (error) {
                logger.warn(
                    `[inspiration] failed to remove downloaded archive ${archivePath}: ${toErrorMessage(error)}`
                );
            }
        }
    }

    /**
     * 把下载好的压缩包安装进 cases 目录。
     *
     * 解压与校验都在 tmp 里完成，全部通过后才换位到正式目录：
     * 清单写坏、zip-slip、id/版本不符的包都进不了已安装案例。
     */
    private async installArchive(
        archivePath: string,
        entry: InspirationCommunityCaseEntry,
        channelId?: string
    ): Promise<InspirationCase> {
        const tempRoot = path.join(this.tmpDir, `import-${randomUUID()}`);
        fs.mkdirSync(tempRoot, { recursive: true });
        try {
            this.extractZip(archivePath, tempRoot);
            const caseRoot = this.findCaseRoot(tempRoot);
            if (!caseRoot) {
                throw new Error(`Downloaded archive for case ${entry.id} does not contain a manifest.json`);
            }
            let manifest: InspirationCase;
            try {
                manifest = parseInspirationCase(
                    JSON.parse(fs.readFileSync(path.join(caseRoot, 'manifest.json'), 'utf8'))
                );
            } catch (error) {
                throw new Error(`Invalid case manifest in downloaded archive: ${toErrorMessage(error)}`);
            }
            // 下载地址可能被替换或镜像配错：包内 manifest 与清单条目对不上就不要污染本地案例
            if (manifest.id !== entry.id) {
                throw new Error(`Case manifest id ${manifest.id} does not match catalog entry id ${entry.id}`);
            }
            if (manifest.version !== entry.version) {
                throw new Error(
                    `Case manifest version ${manifest.version} does not match catalog entry version ${entry.version}`
                );
            }
            // languages 是清单条目的冗余镜像（列表页不下载 manifest 即可筛选）：
            // 镜像漂移会导致列表页语言筛选结果与实际内容不符，安装时一并拦截
            if (JSON.stringify(manifest.languages) !== JSON.stringify(entry.languages)) {
                throw new Error(
                    `Case manifest languages ${JSON.stringify(manifest.languages)} do not match catalog entry languages ${JSON.stringify(entry.languages)}`
                );
            }
            const targetDir = path.join(this.casesDir, manifest.id);
            fs.mkdirSync(path.dirname(targetDir), { recursive: true });
            this.replaceCaseDir(caseRoot, targetDir);
            this.recordInstallChannel(targetDir, channelId);
            return manifest;
        } finally {
            try {
                fs.rmSync(tempRoot, { recursive: true, force: true });
            } catch (error) {
                logger.warn(`[inspiration] failed to remove temp dir ${tempRoot}: ${toErrorMessage(error)}`);
            }
        }
    }

    /** 流式下载到临时文件，边写边回调进度 */
    private async downloadArchive(
        url: string,
        destination: string,
        fetchImpl: typeof fetch,
        onProgress: (receivedBytes: number, totalBytes: number | null) => void,
        stallTimeoutMs = DOWNLOAD_STALL_TIMEOUT_MS,
        maxBytes = DOWNLOAD_MAX_BYTES
    ): Promise<void> {
        const controller = new AbortController();
        // 停滞看门狗同时罩住「等响应头」和「等数据」两段：连接假死时 for await 会一直等下去，
        // 下载状态就永久停在 downloading，界面既不会失败也重试不了。
        let stallReject: ((error: Error) => void) | undefined;
        const stalled = new Promise<never>((_, reject) => {
            stallReject = reject;
        });
        /** 正在读取的响应流：看门狗触发时要主动销毁，否则下载任务会一直挂在 for-await 上 */
        let activeBody: Readable | null = null;
        let stallTimer: NodeJS.Timeout | undefined;
        const resetStallWatchdog = () => {
            if (stallTimeoutMs <= 0) return;
            clearTimeout(stallTimer);
            stallTimer = setTimeout(() => {
                controller.abort();
                // 假死的连接未必响应 abort（自定义 fetch、已半关闭的 socket 都可能不响应），
                // 主动销毁读取流，让 for-await 抛出、finally 关掉文件句柄。
                activeBody?.destroy(new Error(`Download stalled: no data received for ${stallTimeoutMs}ms`));
                stallReject?.(new Error(`Download stalled: no data received for ${stallTimeoutMs}ms`));
            }, stallTimeoutMs);
            stallTimer.unref?.();
        };

        const download = async () => {
            const response = await fetchImpl(url, {
                redirect: 'follow',
                headers: { accept: 'application/octet-stream' },
                signal: controller.signal
            });
            if (!response.ok) {
                throw new Error(`Download failed with HTTP ${response.status} for ${url}`);
            }
            const declaredSize = Number(response.headers.get('content-length'));
            const totalBytes = Number.isFinite(declaredSize) && declaredSize > 0 ? declaredSize : null;
            if (totalBytes && totalBytes > maxBytes) {
                throw new Error(`Download exceeds the size limit of ${maxBytes} bytes: ${url}`);
            }

            fs.mkdirSync(path.dirname(destination), { recursive: true });
            const handle = await fs.promises.open(destination, 'w');
            try {
                if (!response.body) {
                    const buffer = Buffer.from(await response.arrayBuffer());
                    if (buffer.byteLength > maxBytes) {
                        throw new Error(`Download exceeds the size limit of ${maxBytes} bytes: ${url}`);
                    }
                    await handle.write(buffer);
                    onProgress(buffer.byteLength, totalBytes ?? buffer.byteLength);
                    return;
                }
                let receivedBytes = 0;
                const body = Readable.fromWeb(response.body as never);
                activeBody = body;
                try {
                    for await (const chunk of body) {
                        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
                        receivedBytes += buffer.length;
                        if (receivedBytes > maxBytes) {
                            throw new Error(`Download exceeds the size limit of ${maxBytes} bytes: ${url}`);
                        }
                        await handle.write(buffer);
                        resetStallWatchdog();
                        onProgress(receivedBytes, totalBytes);
                    }
                } finally {
                    if (activeBody === body) activeBody = null;
                }
            } finally {
                await handle.close().catch(() => undefined);
            }
        };

        resetStallWatchdog();
        const task = download();
        try {
            await Promise.race([task, stalled]);
        } finally {
            clearTimeout(stallTimer);
            // 看门狗先到时不留下未处理的下载拒绝
            task.catch(() => undefined);
        }
    }

    private extractZip(zipPath: string, targetDir: string): void {
        const zip = new AdmZip(zipPath);
        for (const entry of zip.getEntries()) {
            const entryName = entry.entryName.replaceAll('\\', '/');
            if (!entryName || entryName.startsWith('__MACOSX/')) continue;
            const targetPath = path.join(targetDir, entryName);
            if (!isInside(targetDir, targetPath)) {
                throw new Error(`Archive contains an illegal path: ${entryName}`);
            }
            if (entry.isDirectory) {
                fs.mkdirSync(targetPath, { recursive: true });
                continue;
            }
            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            fs.writeFileSync(targetPath, entry.getData());
        }
    }

    /** 定位压缩包内 manifest.json 所在目录：兼容根目录平铺与套了一层目录两种打包方式 */
    private findCaseRoot(dir: string): string | null {
        if (fs.existsSync(path.join(dir, 'manifest.json'))) return dir;
        const children = this.safeReadDir(dir)
            .map((child) => path.join(dir, child))
            .filter((child) => {
                try {
                    return fs.statSync(child).isDirectory();
                } catch {
                    return false;
                }
            });
        if (children.length === 1) {
            return this.findCaseRoot(children[0]);
        }
        return null;
    }

    private safeReadDir(dir: string): string[] {
        try {
            return fs.readdirSync(dir);
        } catch {
            return [];
        }
    }

    /**
     * 把解压好的案例目录换到 cases/ 下的目标位置。
     *
     * Windows 下目标目录非空时 rename 会失败，所以「更新」必须先挪走旧目录；挪到 tmp 备份
     * 而不是直接删，rename 失败时把旧案例原样还回去，不让一次失败把已装的案例弄丢。
     */
    private replaceCaseDir(sourceDir: string, targetDir: string): void {
        if (!fs.existsSync(targetDir)) {
            fs.renameSync(sourceDir, targetDir);
            return;
        }
        const backupDir = path.join(this.tmpDir, `replace-${randomUUID()}`);
        fs.renameSync(targetDir, backupDir);
        try {
            fs.renameSync(sourceDir, targetDir);
        } catch (error) {
            fs.renameSync(backupDir, targetDir);
            throw error;
        }
        try {
            fs.rmSync(backupDir, { recursive: true, force: true });
        } catch (error) {
            logger.warn(`[inspiration] failed to remove case backup ${backupDir}: ${toErrorMessage(error)}`);
        }
    }

    private notifyDownloadsNow(): void {
        const pending = this.downloadNotifyTimer;
        this.downloadNotifyTimer = null;
        this.flushListeners(this.downloadListeners, pending, 'download');
    }

    private notifyDownloadsSoon(): void {
        this.downloadNotifyTimer = this.scheduleFlush(this.downloadNotifyTimer, 400, () => this.notifyDownloadsNow());
    }

    /** 立刻通知一路订阅者，顺带清掉这一路挂起的节流定时器 */
    private flushListeners(listeners: Set<() => void>, pending: NodeJS.Timeout | null, label: string): void {
        if (pending) clearTimeout(pending);
        for (const listener of listeners) {
            try {
                listener();
            } catch (error) {
                logger.warn(`[inspiration] ${label} listener failed: ${toErrorMessage(error)}`);
            }
        }
    }

    /** 节流：同一路通知在 intervalMs 内只发一次 */
    private scheduleFlush(pending: NodeJS.Timeout | null, intervalMs: number, run: () => void): NodeJS.Timeout {
        if (pending) return pending;
        const timer = setTimeout(run, intervalMs);
        // 事件通知只是 UI 刷新节流，不该拖住进程退出
        timer.unref?.();
        return timer;
    }
}

/** 下载完成后流式计算 sha256 并与清单条目比对，防止镜像/网络层被替换内容 */
function verifyChecksum(archivePath: string, expected: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const hash = createHash('sha256');
        const stream = fs.createReadStream(archivePath);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('error', reject);
        stream.on('end', () => {
            const actual = hash.digest('hex');
            if (actual !== expected.toLowerCase()) {
                reject(new Error(`Downloaded archive checksum mismatch: expected ${expected}, got ${actual}`));
                return;
            }
            resolve();
        });
    });
}

function isInside(baseDir: string, targetPath: string): boolean {
    const base = path.resolve(baseDir);
    const target = path.resolve(targetPath);
    return target === base || target.startsWith(`${base}${path.sep}`);
}
