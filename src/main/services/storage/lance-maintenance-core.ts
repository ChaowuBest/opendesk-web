/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

/**
 * LanceMaintenanceCore — LanceDB 后端共享维护核心（标题表/正文表共用）。
 *
 * 职责：维护引擎（分轮 compaction + 索引重建 + 空间回收）、磁盘安全三防线
 * （写入前余量检查 / 维护预检与错误码 / 引擎多版本机制兜底）、读写锁（OpGate）与全部观测指标。
 * 后端（vector-index-db-lancedb.ts / chunk-index-db-lancedb.ts）只负责 schema 与 CRUD
 * 映射，各自实例化一个核心（参数：目录、表名、维数、行宽估算）。
 *
 * 磁盘安全模型（与单表版一致，详见各方法注释）：
 *   - 维护侧：预检余量 < 完整维护需求 → 先零写回收复查，仍不足返回 code='INSUFFICIENT_DISK'
 *     （不降级执行）；执行中每轮预算随余量收缩；
 *   - 写入侧：余量 < 1GB 地板 + 本批与在途批次估算 → 暂停写入，超时抛 DiskFullError；
 *   - 引擎侧：多版本机制保证任何中断不损坏数据。
 *
 * SDK 和磁盘操作在此实现。只读探测通过应用日志记录句柄关闭失败。
 *
 * 原生 SDK 的加载时机：本模块不能在顶层加载 SDK。探测/删除路径只借用 lanceDirOf 这类
 * 纯函数，未随安装分发原生包的环境（如 opendesk-cli 在鸿蒙上）同样会加载本模块；
 * SDK 统一经 loadLanceSdk() 在第一次真正用到时才加载。
 */
import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import type { Connection, Session, Table } from '@opendesk-community/lancedb';
import type { Table as ArrowTable } from 'apache-arrow';
import { logger } from '../../utils/logger.js';
import type { RetainStorageInitializationCleanup } from './platform.js';
import type { BaseIndexStoreProbeResult } from './base-indexer.js';
import type { SemanticWriteAvailability } from './abstract-storage.js';

type LanceSdk = typeof import('@opendesk-community/lancedb');

// createRequire keeps resolution lazy — see base-index-db.ts for context.
const require = createRequire(import.meta.url);

const LANCE_PACKAGE = '@opendesk-community/lancedb';

export class LanceDbLoadError extends Error {
    constructor(cause: unknown) {
        super(`Failed to load LanceDB: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
        this.name = 'LanceDbLoadError';
    }
}

// Retain the original cause when a required package is confirmed absent.
let lanceSdkState: { sdk: LanceSdk } | { unavailable: unknown } | null = null;

function missingModuleName(error: unknown): string | undefined {
    const failure = error as { code?: unknown; message?: unknown } | null;
    if (failure?.code !== 'MODULE_NOT_FOUND' || typeof failure.message !== 'string') return undefined;
    return /^Cannot find module '([^']+)'/.exec(failure.message)?.[1];
}

function isNativeNotDistributed(error: unknown): boolean {
    if (missingModuleName(error) === LANCE_PACKAGE) return true;
    if (!(error instanceof Error) || !/^Cannot find native binding\b/.test(error.message)) return false;

    // napi-rs chains its attempts as causes. A failed load of any installed
    // binding, or an unrecognized failure, is grounds for retrying.
    const platformPackage = `${LANCE_PACKAGE}-${process.platform}-${process.arch}`;
    let missingBinding: string | undefined;
    const seen = new Set<Error>();
    for (let cause = error.cause; cause instanceof Error; cause = cause.cause) {
        const missing = missingModuleName(cause);
        if (!missing || seen.has(cause)) return false;
        seen.add(cause);
        if (missing === platformPackage || missing.startsWith(`${platformPackage}-`)) missingBinding = missing;
        if (cause.cause !== undefined && !(cause.cause instanceof Error)) return false;
    }
    if (!missingBinding) return false;

    const manifest = `${missingBinding}/package.json`;
    try {
        createRequire(require.resolve(LANCE_PACKAGE)).resolve(manifest);
        return false;
    } catch (resolveError) {
        return missingModuleName(resolveError) === manifest;
    }
}

/** 按需加载 SDK。发行包在初始化线程池时处理默认线程数及显式覆盖值。 */
export function loadLanceSdk(): LanceSdk {
    if (lanceSdkState) {
        if ('sdk' in lanceSdkState) return lanceSdkState.sdk;
        throw new LanceDbLoadError(lanceSdkState.unavailable);
    }
    try {
        const sdk = require(LANCE_PACKAGE) as LanceSdk;
        lanceSdkState = { sdk };
        return sdk;
    } catch (error) {
        if (isNativeNotDistributed(error)) lanceSdkState = { unavailable: error };
        throw new LanceDbLoadError(error);
    }
}

/**
 * 从包内某个文件的路径读取包根目录的 package.json。
 * 入口通常在子目录（dist/index.js），子目录里还可能有同名的 package.json 垫片
 * （只有 name / type 两个字段），所以按 "node_modules/<包名>/" 这一段定位包根，
 * 不能简单地取入口的上一级目录。
 */
function readPackageManifest(
    entryPath: string,
    packageName: string
): { optionalDependencies?: Record<string, string> } | null {
    const marker = `${path.sep}node_modules${path.sep}${packageName.split('/').join(path.sep)}${path.sep}`;
    const at = entryPath.lastIndexOf(marker);
    if (at === -1) return null;
    const root = entryPath.slice(0, at + marker.length - 1);
    try {
        return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    } catch {
        return null;
    }
}

/**
 * 给定主包入口文件的路径：主包 optionalDependencies 列出的平台包里，是否至少有一个已安装。
 * 平台包各自带 os / cpu / libc 字段，npm 只安装与当前平台匹配的那一个，
 * 所以"有任一平台包在"等价于"当前平台有原生二进制"，无需在这里复刻加载器的平台命名规则。
 */
export function hasInstalledPlatformPackage(mainEntry: string): boolean {
    const manifest = readPackageManifest(mainEntry, LANCE_PACKAGE);
    const platformPackages = Object.keys(manifest?.optionalDependencies ?? {});
    const resolveFromMain = createRequire(mainEntry);
    return platformPackages.some((name) => {
        try {
            resolveFromMain.resolve(`${name}/package.json`);
            return true;
        } catch {
            return false;
        }
    });
}

/** Distribution readiness check used by native integration tests. Backend selection does not consult it. */
export function lancedbNativeAvailable(): boolean {
    if (lanceSdkState) return 'sdk' in lanceSdkState;
    try {
        return hasInstalledPlatformPackage(require.resolve(LANCE_PACKAGE));
    } catch {
        return false; // 主包未安装
    }
}

/** 已确认可用后取 SDK；后端初始化与核心维护路径使用 */
export function getLanceSdk(): LanceSdk {
    return loadLanceSdk();
}

// ─── 基础参数（经 database-experiments 真实分布实验定型） ───

/** 警告阈值缺省（终版：维护触发权完全归上层，引擎只提醒，不自动触发）
 *  100k：查询开始走显著 flat 扫描（延迟可感知上升）；300k：flat 量约为索引前 3 倍（明显劣化） */
const WARN_SUGGEST_ROWS = 100_000;
const WARN_URGE_ROWS = 300_000;
/** 两表共用 64 个分区和 2bit 量化；正文建索引使用更大的训练样本以减轻分区倾斜。 */
const INDEX_BUILD = {
    numPartitions: 64,
    numBits: 2,
    maxIterations: 50,
    distanceType: 'cosine' as const
};
/** 查询参数（后端 search 使用） */
export const QUERY_NPROBES = 64;
export const QUERY_REFINE = 5;
/** 日常每库 Session 缓存上限各为 16 MiB，可用实验环境变量分别覆盖。 */
export const SESSION_INDEX_CACHE = Number(process.env.OPENDESK_LANCE_SESSION_INDEX_CACHE_MB ?? 16) * 1024 * 1024;
export const SESSION_META_CACHE = Number(process.env.OPENDESK_LANCE_SESSION_META_CACHE_MB ?? 16) * 1024 * 1024;
// ─── 维护引擎参数（需 fork 版 SDK，见 maintenanceApi 注释）───

/** 单轮合并允许写入的最大数据量（每轮挑任务时的预算上限）。
 *  字节口径、与向量维数无关。每轮实际上限 = min(本值, 余量 − 预留)，预留 = 安全余量
 *  + 索引重映射副本（约等于索引大小；remap 写入在引擎 maxSourceBytes 封顶之外，
 *  必须单独预留）+ 在途批次（已放行未落盘的写入）。 */
const COMPACT_ROUND_BUDGET_BYTES = 2 * 1024 * 1024 * 1024;
/**
 * 小文件合并的目标行数上限。两条约束决定取值：
 *   上限须小于典型触发量(100k 行)：合并产物达到目标后不再被重复合并，
 *     否则已完成合并的大分片会在下次维护时被反复重写（写放大）；
 *   目标 × 行宽 ≤ 2GB：防止输出文件超过单文件上限被二次切碎，同样导致反复重写。
 * 实际值在构造时按行宽推导：min(95k, floor(2GB/行宽))——高维/长文本行自动缩小。
 */
const COMPACT_SMALL_TARGET_ROWS_CAP = 95_000;
/** 单个输出文件的字节软上限（≥ 目标行数×行宽，防超大方件被二次切碎） */
const COMPACT_MAX_BYTES_PER_FILE = 2 * 1024 * 1024 * 1024;
/** 已删除行占 fragment 物理行数比例超过此值时触发"物化"（把死行从磁盘真正清除）。
 *  官方默认 0.1；调高意味着每轮清除更多死行、但单轮写入更大（索引重映射成本被摊薄）。 */
export const COMPACT_DEAD_THRESHOLD = 0.1;
const TRIGGERED_COMPACTION = {
    targetRowsPerFragment: 0,
    materializeDeletions: true,
    materializeDeletionsThreshold: COMPACT_DEAD_THRESHOLD
};
const DELETION_COMPACTION = {
    ...TRIGGERED_COMPACTION,
    // The SDK has no disable switch for the overlay trigger. Use its u32 upper bound.
    maxOverlaysPerFragment: 0xffff_ffff
};
/** 每个合并阶段的轮数硬上限（正常 1-2 轮即可收敛；防异常状态下的死循环） */
const COMPACT_MAX_ROUNDS_PER_STAGE = 16;
/** 每个合并阶段内因提交冲突重新预演的次数上限（超过则本次维护报错，可再次触发） */
const COMPACT_MAX_CONFLICT_REPLANS = 2;
/** 空间估算的安全余量（吸收估算误差、manifest/事务文件开销）。
 *  取 1GB = 写入地板：写入方承诺不把余量压破地板，维护方预留同等余量，两条防线咬合
 *  （维护轮预算另计入途批次与索引重映射预留，见 runStagedCompaction）。 */
const DISK_TIER_MARGIN_BYTES = 1 * 1024 * 1024 * 1024;
/** 硬地板：低于此值连删除标记/元数据（KB-MB 级）都写不进去——一切维护停止 */
const DISK_HARD_FLOOR_BYTES = 64 * 1024 * 1024;

// ─── 写入余量检查：数据写入的最低磁盘余量防线 ───
// 目标：本组件永不成为把磁盘写满的最后一方。余量跌破写地板时：
// 先尝试零写入回收（清旧文件，空间可能立刻回来）+ 有界等待 → 超时抛 DiskFullError；
// 空间恢复后自动放行，无需人工干预。
// 余量检查在读写锁（OpGate）之外：等待中的写入不进入锁队列，不拖延维护的排他窗口。
/** 数据写入地板（删除/清理不过门——它们是释放空间的方向） */
export const WRITE_FLOOR_BYTES = 1 * 1024 * 1024 * 1024;
/** 磁盘余量查询缓存时长（避免每批写入都发起系统调用）。
 *  缓存期内，本进程已经落盘的写入量会从缓存的余量里扣掉（见 availSince） */
const WRITE_GATE_STATFS_TTL_MS = 2_000;
/** 余量低于地板时的复查间隔 */
const WRITE_GATE_RETRY_INTERVAL_MS = 2_000;
/** 余量低于地板时的最长等待时间（写入按主键覆盖，等待/重试安全） */
const WRITE_GATE_RETRY_TIMEOUT_MS = 30_000;
/** 零写入自救的防抖间隔 */
const WRITE_GATE_RESCUE_DEBOUNCE_MS = 10_000;

// ─── 回收时能否删除"未被任何版本引用、不到 7 天"的文件（见 canDeleteUnverified）───
/** 别的进程最近一次提交距现在不足这么久，就认为它可能还在写 */
const FOREIGN_COMMIT_QUIET_MS = 30_000;
/** 本进程的提交时间记录多保留这么久（避免窗口边界上漏记，只影响保守程度） */
const OWN_COMMIT_KEEP_SLACK_MS = 1_000;
/** 每提交多少次自动回收一次旧版本（LanceCoreOptions.cleanupEveryCommits 的缺省值；0 = 关闭）。
 *  引擎每次提交都留下一个旧版本，每个版本的清单（manifest）都列出全部分片：每提交新增一个分片时，
 *  清单累计占用随提交次数平方增长。每提交 N 次回收一次，旧版本最多攒到约 N 个
 *  （这次回收之后的新提交，以及引擎保留的带标签版本除外）。 */
export const DEFAULT_CLEANUP_EVERY_COMMITS = 20;

/**
 * 写入因磁盘余量不足被拒绝时抛出的错误。上层用 err.name === 'DiskFullError' 识别，
 * 应当作"可重试的暂停信号"处理（转成用户可见提示并退避重试），而非通用错误。
 */
export class DiskFullError extends Error {
    constructor(
        readonly availBytes: number,
        readonly floorBytes: number,
        readonly shortfallBytes = Math.max(0, floorBytes - availBytes)
    ) {
        super(
            `Disk full: vector index writes paused, available ${(availBytes / 1024 ** 3).toFixed(2)}GB` +
                ` < floor ${(floorBytes / 1024 ** 3).toFixed(2)}GB. Cleanup is running; free disk space to resume.`
        );
        this.name = 'DiskFullError';
    }
}

/**
 * 读取时的瞬时错误：本次读取引用的文件已被删除。成因是另一个进程（与本进程共用数据目录的
 * opendesk-cli 或桌面端）在维护收尾时清理了旧版本文件，而本次读取刚开始、还引用着这些文件。
 * 同一进程内的维护与读取由读写锁协调，不会出现；进程之间没有协调。
 */
export function isStaleReadError(error: unknown): boolean {
    const message = String((error as { message?: unknown } | null)?.message ?? error);
    // 引擎对同一种情况有两种措辞："lance error: Not found:" 与 "External error: Not found:"
    return /(?:lance|External) error: Not found:|No such file or directory|os error 2\b/i.test(message);
}

/**
 * 只读操作遇到"文件已被清理"时重试（最多 3 次尝试，退避 50ms、100ms）。重试会读取最新版本，
 * 其引用的文件都是现存的，除非另一次清理恰好同时发生。只用于没有副作用的读操作；
 * 数据目录被整个删除的情形重试也会失败，错误照常抛出。
 */
export async function retryOnStaleRead<T>(read: () => Promise<T>, onRetry?: () => void): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await read();
        } catch (error) {
            if (attempt >= 2 || !isStaleReadError(error)) throw error;
            onRetry?.();
            await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
        }
    }
}

/**
 * 一批记录按主键去重，保留首次出现的那条，其余丢弃（与 sqlite 版一致：INSERT OR IGNORE 是
 * 首条胜出）。引擎的 mergeInsert 不去重：同批里两条同主键，只插不更时会落两行同主键，
 * 配了更新分支时整批报 Ambiguous merge inserts。
 * 没有重复时原样返回入参（不复制）。必须在分片之前对整批调用。
 */
export function dedupeByPk<T>(records: T[], keyOf: (record: T) => string): T[] {
    const seen = new Set<string>();
    let out: T[] | null = null;
    for (let i = 0; i < records.length; i++) {
        const key = keyOf(records[i]);
        if (seen.has(key)) {
            if (!out) out = records.slice(0, i);
            continue;
        }
        seen.add(key);
        out?.push(records[i]);
    }
    return out ?? records;
}

// ─── 终版维护接口契约（业务层可见；触发权完全归上层，引擎只提供能力与状态）───

export type MaintenanceMode = 'full' | 'reclaim';

/** triggerMaintenance 的执行结果：实际做了什么、跳过了什么、为什么 */
export interface MaintenanceResult {
    /**
     * 执行判定。判读顺序：先看 error（意外失败，可重试），再看 code。
     *   'OK' = 正常执行（含执行中因余量收缩的优雅止轮，见 ran/skippedReason）；
     *   'INSUFFICIENT_DISK' = 预检发现余量 < 完整维护需求（已先自动零写回收复查一次），
     *     未执行任何维护步骤（ran 恒为 'none'）；这是容量决策不是故障，不触发
     *     maintenanceIncomplete 警告。旧版降级执行（partial/prune 档）已被此错误码取代。
     */
    code: 'OK' | 'INSUFFICIENT_DISK';
    shortfallBytes?: number;
    /** 实际执行档位：full=两阶段+rebuild / partial=执行中余量收缩只跑部分 / none=未执行 */
    ran: 'full' | 'partial' | 'none';
    /** 各阶段是否执行（partial 档下部分为 false） */
    stages: { triggered: boolean; small: boolean; rebuild: boolean };
    /** 跳过/未执行原因（含所需空间数字；null=完整执行）。诊断信息，不是用户可见文案 */
    skippedReason: string | null;
    /** 总耗时 ms */
    ms: number;
    /** 物理回收字节（含轮间与终窗 cleanup） */
    cleanedBytes: number;
    /** 失败信息（非抛出：维护失败可重试，状态经 maintenanceIncomplete 警告上报）。诊断信息，不是用户可见文案 */
    error: string | null;
}

/** cleanupVersions（只删旧版本，不合并、不重建）的结果；失败不抛出，见 error */
export interface CleanupVersionsResult {
    oldVersionsRemoved: number;
    bytesRemoved: number;
    ms: number;
    error: string | null;
}

/**
 * getMaintenanceStatus 的警告项（非强制，纯信息）。
 *
 * 本地化边界：上层按 code 选择本地化文案，不要把 message 展示给用户。message 是写死的中文诊断
 * 信息（只进日志）；文案里要用的数字都在 MaintenanceStatus 的同名字段里：
 * suggestMaintenance / urgeMaintenance → unindexedRows，insufficientForFull → availBytes 与
 * neededBytes，maintenanceIncomplete 无数字。
 */
export interface MaintenanceWarning {
    code: 'suggestMaintenance' | 'urgeMaintenance' | 'maintenanceIncomplete' | 'insufficientForFull';
    message: string;
}

/** 维护状态 + 容量契约（全部只读探测：plan/statfs/du，零写盘，5s TTL 缓存） */
export interface MaintenanceStatus {
    /** 本次触发的峰值需求（plan 实测 + 索引实测 + margin；保守方向，典型高出实际 10-40%） */
    neededBytes: number;
    neededBytesBreakdown: { compact: number; trigger: number; rebuild: number; margin: number };
    /** 总写入预估（时长/SSD 磨损口径；大尾部只推高此值不推高峰值） */
    estTotalWriteBytes: number;
    availBytes: number | null;
    /** 余量紧张程度分级（对齐接口既有取值）。当前语义下触发维护只有两种结局：
     *  'full' = 可完整执行；任何非 full 值 = 触发将被拒绝（先自动零写回收复查一次，
     *  仍不足返回 code='INSUFFICIENT_DISK'）——tier 值仅作余量紧张程度的分级提示，
     *  不再表示"降级执行到该档位"。 */
    tierIfTriggeredNow: 'full' | 'partial' | 'prune' | 'block';
    unindexedRows: number;
    totalRows: number;
    numFragments: number;
    fragMaxRows: number;
    warnings: MaintenanceWarning[];
    /** 最近一次 triggerMaintenance 的结果（null=从未触发） */
    last: MaintenanceResult | null;
}

/** 分轮 compaction 的阶段参数（全部经 fork 接口 JS 层传入；overlay 阈值用官方默认 10） */
export interface CompactionStageOpts {
    /** 0 = 关闭"过小合并"触发，且 planner 把每个候选切成单 fragment 任务 */
    targetRowsPerFragment: number;
    materializeDeletions: boolean;
    materializeDeletionsThreshold?: number;
    maxOverlaysPerFragment?: number;
    maxBytesPerFile?: number;
    /** 硬兜底：plan→compact 间隙新写入产生的候选不超预算 */
    maxSourceBytes?: number;
    /** 反向排除：只执行选中任务的 fragments */
    excludedFragmentIds?: number[];
}

export interface MaintenanceStatusDetails {
    unindexed: { totalRows: number; unindexedRows: number; hasVectorIndex: boolean };
    reclaim: { reclaimable: boolean };
}

export interface MaintenanceStatusOptions {
    only?: keyof MaintenanceStatusDetails;
}

export type MaintenanceStatusResult = MaintenanceStatus | MaintenanceStatusDetails[keyof MaintenanceStatusDetails];

export interface MaintenanceStatusReader {
    (opts?: { only?: undefined }): Promise<MaintenanceStatus>;
    <Only extends keyof MaintenanceStatusDetails>(opts: { only: Only }): Promise<MaintenanceStatusDetails[Only]>;
    (opts?: MaintenanceStatusOptions): Promise<MaintenanceStatusResult>;
}

/** planCompaction 返回的单个任务明细 */
interface CompactionPlanTask {
    fragmentIds: number[];
    physicalRows: number | null;
}

/** estimateMaintenanceNeed 的内部结构（plan 实测口径，含余量分级判定） */
/** 一次磁盘余量探测的快照：探测时的剩余空间，以及当时的"已落盘量"读数（基准） */
interface DiskSpaceSnapshot {
    at: number;
    avail: number;
    written: number;
}

interface MaintenanceNeed {
    availBytes: number | null;
    /** 小文件合并单轮需求：数据 + 索引重映射副本（含安全余量。planner 判小候选只看
     *  physical_rows、不看是否已进索引，small 阶段同样可能触发 remap） */
    armCompact: number;
    /** 已删除行清理轮需求：数据 + 索引重映射副本（含安全余量） */
    armTrigger: number;
    /** 索引重建需求（含安全余量） */
    armRebuild: number;
    /** 三项需求最大值 = 完整维护峰值需求 */
    neededBytes: number;
    /** 总写入预估（时长/磨损口径；不推高峰值） */
    estTotalWriteBytes: number;
    tier: 'full' | 'partial' | 'prune' | 'block';
    /** 索引重映射预留（磁盘实测索引字节，实测不可得且确有索引时退公式；无索引为 0） */
    remapReserve: number;
}

/**
 * fork SDK（@opendesk-community/lancedb ≥0.1.0）在 Table 上扩展的维护接口面。
 * 维护引擎依赖这三个方法；缺失说明 SDK 未替换为 fork 构建（显式报错而非含糊的 TypeError）。
 */
export interface TableMaintenanceApi {
    cleanupOldVersions(opts?: {
        beforeTimestampMs?: number;
        deleteUnverified?: boolean;
    }): Promise<{ bytesRemoved: number; oldVersionsRemoved: number }>;
    compactFiles(opts?: CompactionStageOpts): Promise<{
        fragmentsRemoved: number;
        fragmentsAdded: number;
        filesRemoved: number;
        filesAdded: number;
    }>;
    planCompaction(opts?: CompactionStageOpts): Promise<{
        numTasks: number;
        totalPlannedPhysicalRows: number;
        readVersion: number;
        tasks: CompactionPlanTask[];
    }>;
}
/** 小表使用 flat 扫描，避免在训练样本较少时使用 IVF 降低召回率。 */
export const MIN_ROWS_FOR_IVF_INDEX = 65_536;
/** LanceDB 存储目录：以 `<dbPath>.lancedb/` 目录形态存在，与旧 sqlite 文件并存不冲突 */
export function lanceDirOf(dbPath: string): string {
    return `${dbPath}.lancedb`;
}

async function lanceDirectoryExists(dir: string): Promise<boolean> {
    try {
        if (!(await fs.promises.stat(dir)).isDirectory()) {
            throw new Error(`LanceDB path is not a directory: ${dir}`);
        }
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
    }
}

export async function releaseLanceHandles(
    close: () => void | Promise<void>,
    retain?: RetainStorageInitializationCleanup
) {
    try {
        await close();
    } catch (error) {
        retain?.({ error, close });
        // A failed release must prevent any deletion, even when the underlying error is ENOSPC.
        throw new Error('Failed to release LanceDB handles', { cause: error });
    }
}

type StrictLanceRead = { retainCleanup?: RetainStorageInitializationCleanup };

/** A directory namespace with manifests disabled does not create a missing root. */
export async function withReadonlyLanceTable<T>(
    dbPath: string,
    tableName: string,
    read: (table: Table) => Promise<T>,
    strict?: StrictLanceRead
): Promise<T | null> {
    const dir = lanceDirOf(dbPath);
    if (!(await lanceDirectoryExists(dir))) return null;
    const { connectNamespace } = getLanceSdk();
    let db: Connection | undefined;
    let table: Table | undefined;
    try {
        let names: string[];
        try {
            db = await connectNamespace('dir', { root: dir, manifestEnabled: false });
            names = await db.tableNames();
        } catch (error) {
            if (!(await lanceDirectoryExists(dir).catch(() => true))) return null;
            throw error;
        }
        // An existing but unreadable table can also raise "table not found"
        // from openTable. Check the catalog separately to distinguish the two.
        if (!names.includes(tableName)) return null;
        table = await db.openTable(tableName);
        return await read(table);
    } finally {
        if (strict) {
            const close = () => {
                table?.close();
                table = undefined;
                db?.close();
                db = undefined;
            };
            await releaseLanceHandles(close, strict.retainCleanup);
        } else
            for (const [kind, handle] of [
                ['table', table],
                ['connection', db]
            ] as const) {
                try {
                    handle?.close();
                } catch (error) {
                    logger.warn(
                        `[storage-backend] failed to close readonly LanceDB ${kind} ${dir}/${tableName}: ${error}`
                    );
                }
            }
    }
}

export async function readLanceStoredDim(table: Table): Promise<number | null> {
    const rows = (await table.query().select(['repr']).limit(1).toArray()) as Array<{
        repr: { length?: number } | null;
    }>;
    const length = rows[0]?.repr?.length;
    return typeof length === 'number' && Number.isSafeInteger(length) && length > 0 ? length : null;
}

export interface LanceStoreVerification {
    rows: number;
    dim: number | null;
}

/** Return null for a missing store and propagate SDK errors unchanged. */
export function verifyLanceTable(
    dbPath: string,
    tableName: string,
    strict?: StrictLanceRead
): Promise<LanceStoreVerification | null> {
    return withReadonlyLanceTable(
        dbPath,
        tableName,
        async (table) => {
            const rows = await table.countRows();
            if (rows === 0) return { rows, dim: null };
            const dim = await readLanceStoredDim(table);
            if (dim === null) {
                throw new Error(`Cannot verify the stored dimension of nonempty LanceDB table '${tableName}'`);
            }
            return { rows, dim };
        },
        strict
    );
}

export async function probeLanceTable(dbPath: string, tableName: string): Promise<BaseIndexStoreProbeResult> {
    try {
        const result = await withReadonlyLanceTable(dbPath, tableName, async (table) => {
            await table.query().limit(1).toArray();
            return true;
        });
        return result === null ? 'missing' : 'exists';
    } catch {
        return 'open_failed';
    }
}

/**
 * 引擎以"可重试的提交冲突"拒绝提交：消息形如
 * "Retryable commit conflict ... This Rewrite transaction was preempted by concurrent transaction ..."
 */
function isRetryableCommitConflict(err: unknown): boolean {
    return /conflict|retryable/i.test(String(err));
}

/**
 * 读写锁（先进先出，防饿死）：
 * - 共享操作（查询/写入）互相并发；
 * - 独占操作（受控 reopen）排到队首后，等在途共享全部排空才执行；
 *   期间新到的共享排在它后面（独占不会被源源不断的共享饿死，窗口有界）。
 */
class OpGate {
    private activeShared = 0;
    private exclusiveRunning = false;
    private queue: Array<{ exclusive: boolean; resolve: () => void }> = [];

    private pump(): void {
        while (this.queue.length > 0 && !this.exclusiveRunning) {
            const head = this.queue[0];
            if (head.exclusive && this.activeShared > 0) return; // 等在途共享排空
            this.queue.shift();
            if (head.exclusive) this.exclusiveRunning = true;
            else this.activeShared++;
            head.resolve();
        }
    }

    private acquire(exclusive: boolean): Promise<void> {
        return new Promise((resolve) => {
            this.queue.push({ exclusive, resolve });
            this.pump();
        });
    }

    async runShared<T>(fn: () => Promise<T>): Promise<T> {
        await this.acquire(false);
        try {
            return await fn();
        } finally {
            this.activeShared--;
            this.pump();
        }
    }

    async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
        await this.acquire(true);
        try {
            return await fn();
        } finally {
            this.exclusiveRunning = false;
            this.pump();
        }
    }
}

/**
 * 跨实例磁盘协调器（模块级单例；同进程所有 LanceDB 后端核心共享）。
 *
 * 三把先进先出的互斥队列，都由 fifo 实现（fn 结束、含报错后释放，前任无论成败后续照常执行）：
 *  - 表级队列（withTableLock，按库目录 + 表名分键）：同一张表的维护、clear 收尾、回收旧版本一次只执行一个。
 *    clear 收尾、cleanupVersions 的回收会删旧版本的文件，而维护的规划 / 合并 / 建索引按各自快照读这些文件，两者不能并发；
 *  - 维护互斥（withMaintenanceSlot，按磁盘分键）：见下；
 *  - 数据写入互斥（withWriteLock，按库目录分键）：见该方法注释。
 * 锁序恒定：表级队列 → 同盘维护互斥 → 写入互斥 / 实例内 OpGate。排在后面的队列的持有者不会去等
 * 另一张表的表级队列，等待图无环。
 *
 * 双表（标题/正文）同盘时的两件事：
 *  - 维护互斥：同盘同一时刻只允许一个核心执行维护（FIFO 排队）。无死锁的结构保证：
 *    跨实例锁的获取顺序固定（先表级队列、后同盘维护互斥、后实例内 OpGate）、排队者入队时不
 *    持任何资源、排到之后的维护不再等其他维护——等待图是简单链，无环。
 *    排到之后由核心用全新数据重做预检（等待期间前任维护可能腾出/吃掉空间）。
 *  - 跨实例账本：同盘在途写入批次字节总和与引擎重写在途计数（余量检查与维护轮预算
 *    共用额度；自救回收读计数决定是否删未验证文件）。均为纯计数非锁，无人等待归零。
 * 纯内存态：崩溃即归零无持久化；按磁盘设备号分键——不同盘的两表互不影响。
 */
class LanceDiskCoordinator {
    private slots = new Map<number, Promise<void>>();
    private tableQueues = new Map<string, Promise<void>>();
    private writeLocks = new Map<string, Promise<void>>();
    private pendingWrites = new Map<number, number>();
    private writtenBytes = new Map<number, number>();
    private engineWrites = new Map<number, number>();

    /** 按 key 分键的先进先出互斥：fn 结束（含报码/异常）后释放（tail 吞掉结果，队列不中断） */
    private fifo<K, T>(queues: Map<K, Promise<void>>, key: K, fn: () => Promise<T>): Promise<T> {
        const run = (queues.get(key) ?? Promise.resolve()).then(fn, fn); // 前任无论成败，后续排队者照常执行
        queues.set(
            key,
            run.then(
                () => undefined,
                () => undefined
            )
        );
        return run;
    }

    /** 同盘维护互斥（按磁盘分键）：同盘同一时刻只允许一个核心执行维护 */
    withMaintenanceSlot<T>(dev: number, fn: () => Promise<T>): Promise<T> {
        return this.fifo(this.slots, dev, fn);
    }

    /**
     * 表级互斥（按库目录 + 表名分键）：同一张表的维护、clear 收尾、回收旧版本在这里排队，一次只执行一个。
     * 只在本表内部排队，不被同盘其他表拖住（那是 withMaintenanceSlot 的范围）。
     * 放在协调器里而不是核心实例上：同一张表被两个核心实例打开时也能互斥。
     */
    withTableLock<T>(dir: string, tableName: string, fn: () => Promise<T>): Promise<T> {
        return this.fifo(this.tableQueues, `${path.resolve(dir)}::${tableName}`, fn);
    }

    /**
     * 数据写入互斥（按库目录分键，先进先出）。
     * 用途一：deleteMany 的"删除前查询 → 一次删除提交"之间不能被本进程的其他写入插进来，
     * 否则按对象计数的口径会失真；因此所有修改数据的方法都经同一把互斥串行。
     * 用途二：维护的合并轮次也在这个互斥内执行（见 runStagedCompaction）——同一批行不能
     * 一边被重写、一边被更新或删除，否则合并提交必被引擎拒绝。
     * 分键是库目录（同盘不同目录是不同的库，互不相干）。
     * 锁序恒定：本互斥 → 实例内共享/排他门。合并只持互斥、不进门；回收与重开只进门、不持互斥。
     */
    withWriteLock<T>(dir: string, fn: () => Promise<T>): Promise<T> {
        return this.fifo(this.writeLocks, path.resolve(dir), fn);
    }

    addPendingWrite(dev: number, bytes: number): void {
        this.pendingWrites.set(dev, (this.pendingWrites.get(dev) ?? 0) + bytes);
    }

    /**
     * 出账的同时把这批记为"已落盘"：余量缓存（2s）是按块盘共享的读数，缓存期内本进程后续的
     * 写入要自己扣掉前面已落盘的量，否则大批量分片提交时 2 秒内的多片都按同一个旧读数放行。
     * 失败的写入没占盘也会被记进来——只是让接下来的写入更保守，下次重新探测即恢复。
     */
    removePendingWrite(dev: number, bytes: number): void {
        this.pendingWrites.set(dev, (this.pendingWrites.get(dev) ?? 0) - bytes);
        this.writtenBytes.set(dev, (this.writtenBytes.get(dev) ?? 0) + bytes);
    }

    pendingWriteBytes(dev: number): number {
        return this.pendingWrites.get(dev) ?? 0;
    }

    /** 本进程在这块盘上累计的已落盘写入量（只增不减，用作余量缓存的基准点） */
    writtenTotal(dev: number): number {
        return this.writtenBytes.get(dev) ?? 0;
    }

    engineWriteEnter(dev: number): void {
        this.engineWrites.set(dev, (this.engineWrites.get(dev) ?? 0) + 1);
    }

    engineWriteExit(dev: number): void {
        this.engineWrites.set(dev, (this.engineWrites.get(dev) ?? 0) - 1);
    }

    engineWriteDepth(dev: number): number {
        return this.engineWrites.get(dev) ?? 0;
    }
}

/** 模块级单例：同进程（Electron 主进程）所有 LanceDB 后端共享 */
export const lanceDiskCoordinator = new LanceDiskCoordinator();

/** 核心构造参数（由后端实例化时提供；两表的差异全部收敛于此） */
export interface LanceCoreOptions {
    /** Lance 存储目录（<dbPath>.lancedb） */
    dir: string;
    /** 表名（'vectors' / 'chunks'） */
    tableName: string;
    /** 向量维数 */
    dimension: number;
    /** 行宽估算（字节）：vector 表 = dim*4+64；chunk 表 = dim*4 + chunk 文本均长。
     *  分片、预算、需求估算全部以此为口径——chunk 表必须计入文本列。 */
    rowBytes: number;
    /** 警告阈值（缺省 100k/300k；chunk 量级更大可由上层覆盖） */
    warnSuggestRows?: number;
    warnUrgeRows?: number;
    /** 每提交多少次自动回收一次旧版本（缺省 20；0 = 关闭，迁移专用的写入实例用） */
    cleanupEveryCommits?: number;
}

/**
 * 共享维护核心：一个后端表实例一份。后端完成 connect/建表/openTable 后 attach 进来；
 * 此后核心持有表句柄并负责全部维护/读写锁/观测，后端经公开方法驱动写入与 CRUD 并发。
 */
export class LanceMaintenanceCore {
    private readonly dir: string;
    private readonly tableName: string;
    private readonly dimension: number;
    /** 维数/文本自适应推导参数（构造时一次；见 COMPACT_SMALL_TARGET_ROWS_CAP 注释） */
    private readonly rowBytes: number;
    readonly compactTargetRows: number;
    /** 每行索引字节估算（numBits/8 × 1.3 开销；b2 实测偏保守 ~40%，仅兜底口径） */
    private readonly indexBytesPerRow: number;
    /** 警告阈值可覆盖（评测/冒烟用；缺省 100k/300k） */
    private readonly warnSuggestRows: number;
    private readonly warnUrgeRows: number;

    private session: Session | null = null;
    private db: Connection | null = null;
    private table: Table | null = null;
    private migrationWriteVersion: number | undefined;

    private readonly gate = new OpGate();
    // ─── 写入余量检查状态 ───
    private writeGateStatfsCache: DiskSpaceSnapshot | null = null;
    /** 本进程最近的提交时间（单调递增，只留最近一个判断窗口内的；见 canDeleteUnverified） */
    private ownCommitTimes: number[] = [];
    /** 每提交多少次自动回收一次旧版本（0 = 关闭）；距上一次回收以来的提交数 */
    private readonly cleanupEveryCommits: number;
    private commitsSinceCleanup = 0;
    private writeGateRescueAt = 0;
    private writeGateRescueInFlight: Promise<void> | null = null;
    // 在途批次/引擎重写计数在 lanceDiskCoordinator（按磁盘设备分键的跨实例总账）
    private maintaining = false;
    private currentMaintenance: { mode: MaintenanceMode; promise: Promise<MaintenanceResult> } | null = null;
    /** 上次触发结果 / 内存态"上次维护未完成"标记 / 需求估算缓存（5s TTL，维护后失效） */
    private lastMaintenanceResult: MaintenanceResult | null = null;
    private lastMaintenanceAborted = false;
    private needCache: { at: number; value: MaintenanceNeed } | null = null;
    private vecIndexName: string | null = null;
    /** 最近一个进入本表队列的操作（维护、clear 收尾或回收旧版本，含仍在排队的）；null = 队列里没有本实例的操作 */
    private lastTableOp: Promise<unknown> | null = null;
    /** 维护观测（产品监控/评测口径） */
    readonly maintainerMetrics = {
        maintenanceRuns: 0,
        lastMaintenanceMs: 0,
        lastRebuildMs: 0,
        lastReopenMs: 0,
        statsCheckCalls: 0,
        statsCheckTotalMs: 0,
        lastError: null as string | null,
        /** 维护观测（产品监控/评测口径）：compaction 轮次/耗时、plan 预报、cleanup 删除量、终态 fragment/覆盖 */
        compactRounds: 0,
        compactStageRounds: { triggered: 0, small: 0 } as Record<string, number>,
        compactTasksRun: 0,
        lastCompactEstBytes: 0,
        compactCleanedBytes: 0,
        /** 合并提交撞上其他进程的写入、重新预演的次数（进程内数据写入被互斥挡在外面，不会撞） */
        compactConflictReplans: 0,
        /** 空间预检：最近一次档位与三项需求（合并/清理死行/重建索引；探测失败为 null=不拦截） */
        lastDiskTier: null as string | null,
        lastDiskNeedCompactBytes: 0,
        lastDiskNeedTriggerBytes: 0,
        /** 余量检查：进入等待的写入次数 / 最终拒绝（超时）次数 */
        writeGateWaits: 0,
        writeGateRejections: 0,
        lastCompactMs: 0,
        lastPlanTasks: 0,
        lastPlanRows: 0,
        lastCleanupBytes: 0,
        lastCleanupVersions: 0,
        lastNumFragments: 0,
        lastFragMaxRows: 0,
        lastUnindexedAfter: -1,
        lastDiskAvailBytes: null as number | null,
        lastDiskNeedBytes: null as number | null,
        /** 跳过/降档原因（最近一次；null=正常执行） */
        lastSkipReason: null as string | null,
        /** 维护跨实例排队等待耗时（同盘多表并发触发时 >0；0=无排队，含触发到预检的全部等待） */
        lastQueueWaitMs: 0,
        /** deleteMany 删除前查询与提交之间检测到外部写入的次数（正常恒 0；
         *  非 0 说明存在本进程之外的写入者，此时计数按删除前查询结果尽力，数据本身不受影响） */
        deleteCountMismatches: 0,
        /** 只读操作遇到"文件已被其他进程清理"而重试的次数（跨进程读取；进程内恒为 0） */
        staleReadRetries: 0
    };

    constructor(opts: LanceCoreOptions) {
        this.dir = opts.dir;
        this.tableName = opts.tableName;
        this.dimension = opts.dimension;
        // 自适应推导（构造时一次）：行宽 → 合并目标行数；量化位数 → 每行索引字节
        this.rowBytes = opts.rowBytes;
        this.compactTargetRows = Math.min(
            COMPACT_SMALL_TARGET_ROWS_CAP,
            Math.floor(COMPACT_MAX_BYTES_PER_FILE / this.rowBytes)
        );
        this.indexBytesPerRow = (INDEX_BUILD.numBits / 8) * 1.3;
        this.warnSuggestRows = opts.warnSuggestRows ?? WARN_SUGGEST_ROWS;
        this.warnUrgeRows = opts.warnUrgeRows ?? WARN_URGE_ROWS;
        this.cleanupEveryCommits = Math.max(0, opts.cleanupEveryCommits ?? DEFAULT_CLEANUP_EVERY_COMMITS);
    }

    // ─── 生命周期（后端驱动：逐步接管连接和表） ───

    assertNoOpenHandles(): void {
        if (this.db || this.table) {
            throw new Error(`LanceDB table '${this.tableName}' has handles pending cleanup`);
        }
    }

    attachConnection(session: Session, db: Connection): void {
        this.session = session;
        this.db = db;
    }

    attachTable(table: Table): void {
        this.table = table;
    }

    /** 当前表句柄（后端 CRUD 用；未初始化报错） */
    getTable(): Table {
        return this.requireTable();
    }

    /** 共享通道（查询/增删改并发）；独占通道（删文件/重开，排空在途后执行） */
    runShared<T>(fn: () => Promise<T>): Promise<T> {
        return this.gate.runShared(fn);
    }

    runExclusive<T>(fn: () => Promise<T>): Promise<T> {
        return this.gate.runExclusive(fn);
    }

    /** 关闭句柄（须在独占通道内调用；后端 close 时经 runExclusive 调用） */
    async closeHandles(): Promise<void> {
        await this.table?.close();
        this.table = null;
        await this.db?.close();
        this.db = null;
        this.session = null;
        this.migrationWriteVersion = undefined;
    }

    /** 磁盘设备号（协调器分键用；目录不存在时退化为 0=全局单键，保守安全） */
    private devKey(): number {
        try {
            return fs.statSync(this.dir).dev;
        } catch {
            return 0;
        }
    }

    private requireTable(): Table {
        if (!this.table) throw new Error(`LanceMaintenanceCore: table '${this.tableName}' not initialized`);
        return this.table;
    }

    // ─── 写入准入（后端 CRUD 调用：admitWrite → 写入 → finally finishWrite） ───

    /** 写盘准入：余量须覆盖写入地板 + 本批估算 + 其他在途批次；不足时自救+有界等待，
     *  超时抛 DiskFullError。放行后须在 finally 调 finishWrite 登记出账。
     *
     *  只有通过检查的写入才登记在途量，而且"读账目、判断、登记"在同一段同步代码里完成（中间没有 await）。
     *  - 先检查、后登记（中间有 await）：并发的多笔会在彼此都还没登记时各自通过检查，合计超出余量。
     *    后面的写入互斥只负责串行提交，不会再查容量。
     *  - 先登记、后检查：等待中的请求被别人算成在途写入。两笔放不下合计时会互相等待，最后全部超时失败
     *    （本该先到的那笔成功）；等待中的请求还会挤占维护预算。
     *  不保证先来先得：大的写入可能被后来的小写入插队，最多等 30 秒后抛 DiskFullError，由上层重试。 */
    async admitWrite(batchBytes: number): Promise<void> {
        await this.awaitWriteGate(batchBytes);
    }

    /** 写入结束（无论成败）出账在途批次 */
    finishWrite(batchBytes: number): void {
        lanceDiskCoordinator.removePendingWrite(this.devKey(), batchBytes);
    }

    /**
     * 数据写入互斥段（本库目录，先进先出）。
     * 锁序恒定：本互斥 → 实例内共享/排他门，回调内不得再获取任何更外层的锁。
     * deleteMany 的删除前查询与提交必须整体在互斥内，计数口径才不受并发写入影响。
     * 注意：磁盘余量检查（可能等待 30 秒）在进入互斥之前完成，不占用互斥。
     */
    withWriteCriticalSection<T>(fn: () => Promise<T>): Promise<T> {
        return lanceDiskCoordinator.withWriteLock(this.dir, fn);
    }

    /** Called under the write lock by a migration writer that owns a newly created table. */
    async appendMigrationSlice(
        data: ArrowTable,
        key: 'vector_id' | 'chunk_pk',
        rows: readonly { repr: Float32Array | number[] }[]
    ): Promise<void> {
        const table = this.requireTable();
        const previousVersion = this.migrationWriteVersion ?? (await table.version());
        try {
            this.migrationWriteVersion = (await table.add(data, { mode: 'append' })).version;
        } catch (error) {
            const failure = error as NodeJS.ErrnoException;
            if (
                failure?.code !== 'GenericFailure' ||
                !failure.message.startsWith(
                    'lance error: LanceError(Arrow): Compute error: Vector column contains NaN or null values'
                ) ||
                !rows.some(({ repr }) => repr.some(Number.isNaN))
            )
                throw error;

            // Read the committed version from a fresh handle. An ambiguous commit ends the migration.
            const reopened = await this.db!.openTable(this.tableName);
            try {
                if ((await reopened.version()) !== previousVersion) throw error;
            } finally {
                reopened.close();
            }

            // Restoring the Float32 buffer avoids quieting signaling NaNs via JS number conversion.
            const values = data.getChild('repr')!.data[0].children[0].values;
            const bytes = new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
            for (const [i, { repr }] of rows.entries()) {
                if (!(repr instanceof Float32Array)) throw new Error('Migration requires raw Float32 vectors');
                bytes.set(new Uint8Array(repr.buffer, repr.byteOffset, repr.byteLength), i * repr.byteLength);
            }
            const result = await table.mergeInsert(key).whenNotMatchedInsertAll().execute(data);
            if (result.numInsertedRows !== rows.length) throw new Error('Migration merge row count mismatch');
            this.migrationWriteVersion = result.version;
        }
        this.noteOwnCommit();
    }

    /**
     * 数据写入提交的重试（最多 2 次、线性退避），两种可重试的情形：
     *  - 提交冲突：引擎错误消息含 conflict / retryable。进程内的合并与数据写入已由写入互斥
     *    错开，这里的冲突只会来自其他进程对同一张表的写入或维护；
     *  - 写入过程中读到的文件被清理掉（"Not found"）：其他进程维护时回收了已被替换的旧文件，
     *    而这次写入正在读它们。这时写入通常没有提交，重试是安全的；即便已经提交，重试也不会多造成损坏。
     * 本方法不记账：调用方确认确实提交了（有行数变化）再调 noteOwnCommit()。
     */
    async retryOnConflict<T>(fn: () => Promise<T>): Promise<T> {
        for (let attempt = 0; ; attempt++) {
            try {
                return await fn();
            } catch (err) {
                if (attempt < 2 && (isRetryableCommitConflict(err) || isStaleReadError(err))) {
                    await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
                    continue;
                }
                throw err;
            }
        }
    }

    // ─── 余量检查（余量探测失败时自动放行，不因探测故障阻断业务写入） ───

    /**
     * 取一份余量快照（结果缓存 2 秒）。只有探测真的失败才返回 null。
     * 缓存为空只说明需要重新探测，不是失败——维护刷新余量时会先清空缓存。
     *
     * 记账基准必须在发起探测之前读：余量是系统在探测内部采样的，而这次调用要等探测返回、
     * 排到执行时才继续。两者之间完成的写入，数据可能没算进采到的余量里；如果基准读到的是
     * 它完成之后的读数，这笔写入就再也不会被扣除，余量被高估。基准取探测之前的读数，
     * 这类写入之后会被扣掉；代价是探测之前刚完成的写入会被重复扣一次（最多持续到下次探测），
     * 只会更保守。
     */
    private async availSnapshot(): Promise<DiskSpaceSnapshot | null> {
        if (this.writeGateStatfsCache && Date.now() - this.writeGateStatfsCache.at < WRITE_GATE_STATFS_TTL_MS) {
            return this.writeGateStatfsCache;
        }
        const writtenBefore = lanceDiskCoordinator.writtenTotal(this.devKey());
        try {
            const st = await fs.promises.statfs(this.dir);
            const snapshot: DiskSpaceSnapshot = {
                at: Date.now(),
                avail: st.bavail * st.bsize,
                written: writtenBefore
            };
            this.writeGateStatfsCache = snapshot;
            return snapshot;
        } catch {
            return null;
        }
    }

    /** 按快照得出当前余量（同步，不探测）：快照值减去快照之后本进程已落盘的量（按估算口径扣，只多不少）。
     *  大批量分片提交时，每一片都要看到前面几片已经占掉的空间。探测失败（快照为 null）返回 null。 */
    private availSince(snapshot: DiskSpaceSnapshot | null): number | null {
        if (!snapshot) return null;
        return snapshot.avail - (lanceDiskCoordinator.writtenTotal(this.devKey()) - snapshot.written);
    }

    /** 强制取一份新的余量快照（绕过 2 秒缓存；探测失败返回 null）。
     *  调用方拿到快照后，必须在同一段同步代码里完成：按快照扣除之后已完成的写入（availSince）、
     *  读在途账目、做判断与登记。中间不能有 await——否则一笔写入可能在"余量已算出、账目还没读"
     *  之间完成并退出在途账目，两边都漏掉它。 */
    private async freshAvailSnapshot(): Promise<DiskSpaceSnapshot | null> {
        this.writeGateStatfsCache = null;
        return this.availSnapshot();
    }

    /**
     * 包裹"引擎会写数据文件"的调用（compactFiles / createIndex）：在途计数 +1/-1。
     * 计数不是锁——没有任何调用方等待它归零，不存在死锁/锁序问题；回收路径只读它来
     * 决定是否删除未验证文件（见 rescueBelowWriteFloor）。单线程事件循环 + 先递增后
     * 调用的次序保证：读到 0 时不存在本计数覆盖的在途写入文件。
     */
    async withEngineWrite<T>(fn: () => Promise<T>): Promise<T> {
        lanceDiskCoordinator.engineWriteEnter(this.devKey());
        try {
            return await fn();
        } finally {
            lanceDiskCoordinator.engineWriteExit(this.devKey());
        }
    }

    /**
     * 本进程刚完成一次提交。调用方须确认确实提交了（写入 / 删除有行数变化、合并轮有进展、建索引完成）：
     * 多记一次会把别的进程的一次提交抵消掉，让 canDeleteUnverified 误判为安全；少记只是让判断更保守。
     * 每提交 cleanupEveryCommits 次自动回收一次旧版本。
     */
    noteOwnCommit(): void {
        const now = Date.now();
        this.ownCommitTimes.push(now);
        // 只保留最近一个判断窗口内的
        const keepAfter = now - FOREIGN_COMMIT_QUIET_MS - OWN_COMMIT_KEEP_SLACK_MS;
        let drop = 0;
        while (drop < this.ownCommitTimes.length && this.ownCommitTimes[drop] < keepAfter) drop++;
        if (drop > 0) this.ownCommitTimes.splice(0, drop);
        // 只排队、不等待：调用方此刻在写入互斥里，回收要进排他门，会等这次写入退出后再执行
        if (this.cleanupEveryCommits > 0 && ++this.commitsSinceCleanup >= this.cleanupEveryCommits) {
            this.commitsSinceCleanup = 0;
            void this.cleanupVersions().catch((err: unknown) => {
                this.maintainerMetrics.lastError = String(err);
            });
        }
    }

    /** 最近一个判断窗口内，表的版本目录里新出现的提交清单（manifest）份数，即所有进程的提交次数；读不到返回 null */
    private async countCommitsRecently(): Promise<number | null> {
        try {
            const versionsDir = path.join(await this.tableDir(), '_versions');
            const cutoff = Date.now() - FOREIGN_COMMIT_QUIET_MS;
            let recent = 0;
            for await (const { name } of await fs.promises.opendir(versionsDir)) {
                if (!name.endsWith('.manifest')) continue;
                try {
                    if ((await fs.promises.stat(path.join(versionsDir, name))).mtimeMs >= cutoff) recent++;
                } catch {
                    /* 与提交（写临时文件再改名）或回收竞态，跳过 */
                }
            }
            return recent;
        } catch {
            return null;
        }
    }

    /**
     * 现在能否删除"没有任何版本引用、不到 7 天"的文件（引擎的 delete_unverified）。
     * 这类文件里混着进行中的写入刚落盘、还没提交的文件——删掉它，那次提交就指向了不存在的文件，
     * 整张表从此读不出来。实测：一个进程连续写入、另一个进程触发维护，5 轮里 2 轮整表读不出来。
     *
     * 两个条件都满足才可以删：
     *  - 本进程没有引擎重写（合并 / 建索引）在途——它可能正在写这种文件；
     *  - 最近没有其他进程提交过——本进程的数据写入由调用方的独占窗口排空，别的进程排不了。
     *    判断办法：数一数最近 30 秒内版本目录里的提交清单份数，再数一数本进程在同一时间窗内的提交次数，
     *    前者大于后者，就是别的进程在写。不能只看"最新的一次提交是不是本进程的"：本进程刚提交完之后，
     *    别的进程完全可能正处在"文件已落盘、还没提交"的状态。
     * 这是保守的近似，不是隔离：别的进程静默超过 30 秒后恰好在本进程回收的几毫秒内恢复写入，
     * 仍可能撞上。所以约定不变——维护只应由负责写入的进程触发（见 triggerMaintenance）；
     * 这里是把违反约定的后果从"整表读不出来"降到"个别文件晚些再回收"。
     * 读不到提交情况时按"不能删"处理。
     */
    async canDeleteUnverified(): Promise<boolean> {
        if (lanceDiskCoordinator.engineWriteDepth(this.devKey()) > 0) return false;
        const recent = await this.countCommitsRecently();
        if (recent === null || lanceDiskCoordinator.engineWriteDepth(this.devKey()) > 0) return false;
        const cutoff = Date.now() - FOREIGN_COMMIT_QUIET_MS;
        let own = 0;
        for (let i = this.ownCommitTimes.length - 1; i >= 0 && this.ownCommitTimes[i] >= cutoff; i--) own++;
        return recent <= own;
    }

    /**
     * 余量低于地板时的自救（带防抖）：在独占窗口做零写入回收（cleanupOldVersions），
     * 清除旧版本文件与孤儿文件——空间可能立刻恢复，等待中的写入随即自动放行。
     * 依赖 fork 接口（官方 optimize 自身要写盘，不能用作自救）；失败静默记录。
     */
    private rescueBelowWriteFloor(): void {
        if (this.writeGateRescueInFlight || Date.now() - this.writeGateRescueAt < WRITE_GATE_RESCUE_DEBOUNCE_MS) return;
        this.writeGateRescueAt = Date.now();
        this.writeGateRescueInFlight = (async () => {
            try {
                // cleanup 纯删除、不写盘，盘满时仍可用；能否删未验证文件由 canDeleteUnverified 判断
                await this.gate.runExclusive(async () =>
                    this.maintenanceApi().cleanupOldVersions({
                        beforeTimestampMs: Date.now(),
                        deleteUnverified: await this.canDeleteUnverified()
                    })
                );
            } catch (err) {
                this.maintainerMetrics.lastError = `write-gate rescue skipped: ${String(err)}`;
            }
        })().finally(() => {
            this.writeGateRescueInFlight = null;
        });
    }

    /**
     * 写入前的磁盘余量检查（写盘准入口径）：余量须 ≥ 写入地板 + 本批估算 + 已获准的在途批次。
     * 不足时先触发自救、再等待（最多 30s，期间每 2s 复查；写入按主键覆盖，
     * 重试安全）；超时抛出 DiskFullError。余量恢复后自动放行，无需任何手动复位。
     */
    private async awaitWriteGate(pendingBytes: number): Promise<void> {
        const deadline = Date.now() + WRITE_GATE_RETRY_TIMEOUT_MS;
        let waited = false;
        for (;;) {
            const snapshot = await this.availSnapshot();
            // ── 同步段开始（中间不能有 await）：读账目、判断、登记，对并发请求是一步完成的 ──
            // 余量用上面这次探测拿到的快照，不回头读共享缓存：维护刷新余量时会先把缓存清空，
            // 那只是"正在刷新"，不是探测失败。只有探测确实失败（快照为 null）才放行。
            const avail = this.availSince(snapshot);
            const granted = lanceDiskCoordinator.pendingWriteBytes(this.devKey());
            if (avail === null || avail >= WRITE_FLOOR_BYTES + pendingBytes + granted) {
                lanceDiskCoordinator.addPendingWrite(this.devKey(), pendingBytes);
                return;
            }
            // ── 同步段结束：没通过检查的请求不登记，不占任何额度；每次复查重新竞争 ──
            if (!waited) {
                waited = true;
                this.maintainerMetrics.writeGateWaits++;
            }
            this.maintainerMetrics.lastSkipReason = `write gate: avail ${(avail / 1024 ** 3).toFixed(2)}GB < floor`;
            this.rescueBelowWriteFloor();
            if (Date.now() >= deadline) {
                this.maintainerMetrics.writeGateRejections++;
                throw new DiskFullError(avail, WRITE_FLOOR_BYTES, WRITE_FLOOR_BYTES + pendingBytes + granted - avail);
            }
            await new Promise((r) => setTimeout(r, WRITE_GATE_RETRY_INTERVAL_MS));
            this.writeGateStatfsCache = null; // 复查时强制刷新
        }
    }

    /**
     * 容量状态上报。LanceDB 后端没有长期的容量上限，所以恒为"可写"。
     *
     * 上层把"不可写"理解为长期的容量到顶（wasm 后端的点数上限就是这个语义），收到后会把文件
     * 直接标成已嵌入、不再重试。磁盘余量暂时低于地板是另一回事，空间恢复后这些文件应当补上向量，
     * 所以不走这个信号，而是交给写入准入：写入先等待并自动回收空间，仍不够再抛出可重试的
     * DiskFullError，上层按失败处理、之后重试。
     * （此前余量低于地板时这里也报"不可写"，那段时间扫描到的文件会永久漏建向量。）
     */
    async getWriteState(): Promise<SemanticWriteAvailability> {
        return { acceptingWrites: true };
    }

    // ─── 维护引擎（对外入口 triggerMaintenance / getMaintenanceStatus，由后端转发） ───

    /** 未索引行数：有索引读官方 indexStats（含新增与 upsert、忽略删除）；无索引以 count 兜底 */
    private async unindexedStatus(totalRows?: number) {
        const t0 = performance.now();
        try {
            const t = this.requireTable();
            if (!this.vecIndexName) {
                const indices = await t.listIndices();
                const vecIdx = indices.find((i) => i.columns.includes('repr'));
                if (!vecIdx) return { unindexedRows: totalRows ?? (await t.countRows()), hasVectorIndex: false };
                this.vecIndexName = vecIdx.name;
            }
            const stats = (await t.indexStats(this.vecIndexName)) as { numUnindexedRows?: number } | null;
            return {
                unindexedRows: stats?.numUnindexedRows ?? totalRows ?? (await t.countRows()),
                hasVectorIndex: true
            };
        } finally {
            this.maintainerMetrics.statsCheckCalls++;
            this.maintainerMetrics.statsCheckTotalMs += performance.now() - t0;
        }
    }

    /**
     * 默认触发完整维护；仅因删除回收触发时，上层传入 reclaim。
     * 同一模式的并发请求合并。完整维护覆盖回收请求；若仅回收已在途，完整维护排在它之后。
     * 与读取真并发；每轮合并期间本进程的数据写入排队等待（等待时长 = 该轮合并的耗时），
     * 建索引期间写入照常；失败不抛出——结果经 MaintenanceResult.error + maintenanceIncomplete
     * 警告上报（可重试）。
     *
     * 多进程约定：同一数据目录只能由负责写入的那个进程触发维护（桌面端与 CLI 共用数据目录时，
     * 即持有 scan.lock 的一方；触发时应像写数据一样先拿到锁）。回收旧文件会删掉"没有任何版本引用、
     * 不到 7 天"的文件——本进程的在途写入此时已排空，别的进程却没有：另一个进程刚落盘、还没提交的
     * 文件同样没有任何版本引用，会被一并删掉，它随后的提交就指向了不存在的文件
     * （引擎对 delete_unverified 的说明：仅在确定没有其他进行中的操作时使用）。
     */
    async triggerMaintenance(mode: MaintenanceMode = 'full'): Promise<MaintenanceResult> {
        const current = this.currentMaintenance;
        if (current && (current.mode === 'full' || mode === 'reclaim')) return current.promise;
        const tCall = performance.now();
        // 先进本表队列（见 runBetweenMaintenance），再取同盘维护互斥。
        // 跨实例互斥（同盘 FIFO）：并发触发的两表维护错峰执行；预检在 slot 内执行
        // ——排到之后用全新数据判定（等待期间前任维护可能腾出/吃掉空间），
        // 报码/异常路径随 fn 返回即释放锁（withMaintenanceSlot 的 tail 吞结果保证队列不中断）。
        const p = this.enqueueTableOp(() =>
            lanceDiskCoordinator.withMaintenanceSlot(this.devKey(), async () => {
                this.maintainerMetrics.lastQueueWaitMs = Math.round(performance.now() - tCall);
                return await this.executeMaintenance(mode);
            })
        ).finally(() => {
            if (this.currentMaintenance?.promise === p) this.currentMaintenance = null;
        });
        this.currentMaintenance = { mode, promise: p };
        return p;
    }

    /**
     * 只删旧版本：回收只被旧版本引用的数据文件、索引文件和版本清单，不合并、不重建、不重开句柄。
     * 纯删除不写盘，不需要磁盘预算，适合在写入过程中频繁调用（例如每提交若干次调一次），
     * 避免旧版本随提交次数累积。olderThanMs > 0 时保留最近这段时间内的版本。
     * 进本表队列并走排他门：排在本表在途的维护、clear 收尾之后，等本实例在途的读写结束再删文件。
     * 不删“没有被任何清单引用的近期文件”（deleteUnverified 恒为 false）：回收掉旧清单之后，
     * canDeleteUnverified 的计数判断排除不了别的写入者，而别的写入者已落盘、未提交的文件正属于这一类，
     * 删掉它，那次提交就指向不存在的文件。这类文件留给维护里的回收和引擎的 7 天规则。
     * 暂不向后端和业务层透传，只在核心内使用。
     */
    async cleanupVersions(opts: { olderThanMs?: number } = {}): Promise<CleanupVersionsResult> {
        const t0 = performance.now();
        const result = (
            oldVersionsRemoved: number,
            bytesRemoved: number,
            error: string | null
        ): CleanupVersionsResult => ({
            oldVersionsRemoved,
            bytesRemoved,
            ms: Math.round(performance.now() - t0),
            error
        });
        return this.enqueueTableOp(() =>
            this.gate.runExclusive(async () => {
                try {
                    const st = await this.maintenanceApi().cleanupOldVersions({
                        beforeTimestampMs: Date.now() - (opts.olderThanMs ?? 0),
                        // 恒为 false，不走 canDeleteUnverified()：自动回收刚删掉旧清单时，版本目录里近 30 秒的
                        // 清单份数会小于本进程的提交数，那个计数判断排除不了别的写入者；别的写入者已落盘、
                        // 未提交的文件也“没有被任何清单引用”，只能靠引擎对近期文件的 7 天保护留下来。
                        deleteUnverified: false
                    });
                    this.maintainerMetrics.lastCleanupBytes = st.bytesRemoved;
                    this.maintainerMetrics.lastCleanupVersions = st.oldVersionsRemoved;
                    this.commitsSinceCleanup = 0; // 刚回收过：自动回收重新计数
                    return result(st.oldVersionsRemoved, st.bytesRemoved, null);
                } catch (err) {
                    this.maintainerMetrics.lastError = String(err);
                    return result(0, 0, String(err));
                }
            })
        );
    }

    /** 进本表队列：排在本表前一个操作结束后执行 fn；执行期间后进来的操作排队（见 withTableLock） */
    private enqueueTableOp<T>(fn: () => Promise<T>): Promise<T> {
        const p = lanceDiskCoordinator.withTableLock(this.dir, this.tableName, fn).finally(() => {
            if (this.lastTableOp === p) this.lastTableOp = null;
        });
        this.lastTableOp = p;
        return p;
    }

    /**
     * 在本表队列里执行一段维护性质的操作（clear 的收尾：合并 + 回收），与 triggerMaintenance 互斥。
     *
     * 收尾的回收会删掉只被旧版本引用的文件，而维护的规划、合并轮次、建索引都按调用开始时取的快照
     * 读这些文件，并且不受排他门保护（合并只持写入互斥、不进门）。两者同表并发时，维护会读到
     * 已被删掉的文件而以 Not found 失败。所以：
     *   - 本表有维护在途或在排队时，收尾等它结束再执行；
     *   - 收尾执行期间触发的维护排在收尾后面（收尾只有几毫秒）。
     * 不等待同盘其他表的维护（那是同盘维护互斥管的）。clear 的删行那一步不放进这里：
     * 它是普通的数据写入，由写入互斥与维护的合并轮次错开；放进来只会让删行白等一次在途的维护。
     */
    private runBetweenMaintenance<T>(fn: () => Promise<T>): Promise<T> {
        return this.enqueueTableOp(fn);
    }

    /**
     * clear() 的收尾（后端删完全部行之后调用）：在本表队列里摘掉全死的数据块并物理回收旧文件。
     * 排队规则与原因见 runBetweenMaintenance。
     */
    cleanupAfterClear(): Promise<void> {
        return this.runBetweenMaintenance(() => this.clearTail());
    }

    /** clear 收尾的执行体（须在本表队列内执行）：合并摘掉全死的数据块，随后物理回收旧文件 */
    private async clearTail(): Promise<void> {
        await this.runExclusive(async () => {
            const t = this.maintenanceApi();
            // 合并会写数据文件：与维护流程一样登记为引擎写入（withEngineWrite），
            // 期间任何回收都不删未提交的文件
            const cm = await this.withEngineWrite(() =>
                t.compactFiles({
                    targetRowsPerFragment: this.compactTargetRows,
                    materializeDeletions: true,
                    materializeDeletionsThreshold: COMPACT_DEAD_THRESHOLD
                })
            );
            // 摘掉了整块全死的数据块才会提交新版本
            if (cm.fragmentsAdded !== 0 || cm.fragmentsRemoved !== 0 || cm.filesRemoved !== 0) this.noteOwnCommit();
            // 与维护流程的清理一致：能否删未验证文件由 canDeleteUnverified 判断（引擎重写在途、或最近有其他进程提交时都不删）
            const st = await t.cleanupOldVersions({
                beforeTimestampMs: Date.now(),
                deleteUnverified: await this.canDeleteUnverified()
            });
            this.maintainerMetrics.lastCleanupBytes = st.bytesRemoved;
            this.maintainerMetrics.lastCleanupVersions = st.oldVersionsRemoved;
        });
    }

    /**
     * 维护执行体（步骤顺序"先合并→再重建→最后回收"，相比反向顺序可省去一份索引重写）：
     *
     *   0. 空间预检（estimateMaintenanceNeed 实测三项需求）：余量 < 完整维护需求时
     *      先做一次零写回收（可能腾出空间）再复查，仍不足则直接返回
     *      code='INSUFFICIENT_DISK'（不降级执行；上层据此提示用户清理磁盘）
     *   1. 分阶段合并（runStagedCompaction）：先处理需整块重写的数据
     *      （附加文件过多/死行过多），再合并过小的数据块；每轮按预算挑任务
     *      （随余量收缩、上限 2GB；保底轮单任务与索引重映射写入可超，已计入三项需求估算），
     *      轮后在独占窗口物理回收旧文件（先排空在途查询再删文件）。
     *      每轮合并在数据写入互斥内执行：这一轮合并期间本进程的数据写入排队等待，
     *      等待时长就是这一轮合并的耗时；检索照常
     *   2. 重建索引：createIndex(replace)——旧索引与未索引区逐行扫描继续服务查询，
     *      不把新数据并入旧索引（保召回率）
     *   3. 收尾独占窗口：物理回收旧数据文件与旧索引 + 重开表句柄（释放内存）
     */
    private async executeMaintenance(mode: MaintenanceMode): Promise<MaintenanceResult> {
        if (this.maintaining) {
            // 并发兜底（正常路径由 currentMaintenance 合并并发调用；此处防御重入）
            return {
                ...(this.lastMaintenanceResult ?? {
                    code: 'OK',
                    ran: 'none',
                    stages: { triggered: false, small: false, rebuild: false },
                    skippedReason: 'maintenance already running',
                    ms: 0,
                    cleanedBytes: 0,
                    error: null
                })
            };
        }
        this.maintaining = true;
        const t0 = performance.now();
        let cleanedTotal = 0;
        const ranStages = { triggered: false, small: false, rebuild: false };
        let ran: MaintenanceResult['ran'] = 'none';
        let skippedReason: string | null = null;
        let shortfallBytes = 0;
        const recordShortfall = (bytes: number) => {
            shortfallBytes = Math.max(shortfallBytes, bytes);
        };
        try {
            const t = this.maintenanceApi();

            // 0. 空间预检（触发时强制刷新缓存，不用 TTL 旧值）
            let guard = await this.estimateMaintenanceNeed(mode, true);
            this.maintainerMetrics.lastDiskTier = guard.tier;
            this.maintainerMetrics.lastDiskNeedCompactBytes = guard.armCompact;
            this.maintainerMetrics.lastDiskNeedTriggerBytes = guard.armTrigger;
            this.maintainerMetrics.lastDiskNeedBytes = Math.ceil(guard.neededBytes);
            const gb = (b: number) => (b / 1024 ** 3).toFixed(2);
            if (guard.tier !== 'full') {
                // 余量 < 完整维护需求：先零写回收自救（独占窗删旧版本，纯删除不写盘，
                // 可能腾出空间），复查仍不足 → 直接返回错误码，不降级执行（上层语义）
                const st = await this.gate.runExclusive(async () =>
                    this.maintenanceApi().cleanupOldVersions({
                        beforeTimestampMs: Date.now(),
                        deleteUnverified: await this.canDeleteUnverified()
                    })
                );
                cleanedTotal += st.bytesRemoved;
                this.maintainerMetrics.lastCleanupBytes = st.bytesRemoved;
                this.maintainerMetrics.lastCleanupVersions = st.oldVersionsRemoved;
                const recheck = await this.estimateMaintenanceNeed(mode, true);
                if (recheck.tier !== 'full') {
                    skippedReason =
                        `INSUFFICIENT_DISK: 余量 ${gb(recheck.availBytes ?? 0)}GB < 本次维护需 ${gb(recheck.neededBytes)}GB` +
                        `（已先回收 ${Math.round(cleanedTotal / 1024 ** 2)}MB，仍不足）`;
                    this.maintainerMetrics.lastSkipReason = skippedReason;
                    return this.finishMaintenance(
                        t0,
                        cleanedTotal,
                        ranStages,
                        'none',
                        skippedReason,
                        null,
                        'INSUFFICIENT_DISK',
                        recheck.availBytes === null ? undefined : recheck.neededBytes - recheck.availBytes
                    );
                }
                // 回收后空间恢复 → 按复查结果继续完整执行
                guard = recheck;
            }

            // 1. 按本次维护模式选择合并阶段，按预算挑任务并在轮间回收。
            const tc = performance.now();
            const summary = await this.runStagedCompaction(t, mode, guard.remapReserve, recordShortfall);
            if (summary.skipReason) {
                // 合并预算耗尽、保底轮准入失败、引擎返回空计划：余量不足导致的提前止轮，如实记入返回值
                skippedReason = summary.skipReason;
                this.maintainerMetrics.lastSkipReason = summary.skipReason;
            }
            cleanedTotal += summary.cleanedBytes;
            ranStages.triggered = summary.byStage.triggered > 0;
            ranStages.small = summary.byStage.small > 0;
            this.maintainerMetrics.lastCompactMs = performance.now() - tc;
            this.maintainerMetrics.compactRounds = summary.rounds;
            this.maintainerMetrics.compactStageRounds = summary.byStage;
            this.maintainerMetrics.compactTasksRun = summary.tasks;
            this.maintainerMetrics.lastCompactEstBytes = summary.estBytes;
            this.maintainerMetrics.compactCleanedBytes = summary.cleanedBytes;
            this.maintainerMetrics.lastPlanTasks = summary.tasks;
            this.maintainerMetrics.lastPlanRows = summary.plannedRows;

            // 2. 重建索引（期间查询走旧索引+逐行扫描兜底，写入照常）
            const tb = performance.now();
            // 重建前复查：预检至今余量可能被并发写入吃掉（重建写入在 compaction 封顶之外）
            const table = this.requireTable();
            // 整理期间扫描可以删除文件，按此刻的有效行数决定是否为这张表建索引。
            if (mode === 'full' && (await table.countRows()) >= MIN_ROWS_FOR_IVF_INDEX) {
                const snapshot = await this.freshAvailSnapshot();
                // 同步段：按快照扣除之后已完成的写入、读在途账目、判断，登记也在这一段里（见下）
                const availNow = this.availSince(snapshot);
                const required = guard.armRebuild + lanceDiskCoordinator.pendingWriteBytes(this.devKey());
                if (availNow !== null && availNow < required) {
                    recordShortfall(required - availNow);
                    const reason = `rebuild skipped: avail ${(availNow / 1024 ** 3).toFixed(2)}GB < 重建需求（含余量）`;
                    skippedReason = skippedReason === null ? reason : `${skippedReason}；${reason}`;
                    this.maintainerMetrics.lastSkipReason = reason;
                } else {
                    // 与合并同理：重建索引的写入量登记进在途账目（armRebuild 含安全余量，这里只登记写入部分）
                    const dev = this.devKey();
                    const rebuildWriteBytes = Math.max(0, guard.armRebuild - DISK_TIER_MARGIN_BYTES);
                    lanceDiskCoordinator.addPendingWrite(dev, rebuildWriteBytes);
                    try {
                        await this.withEngineWrite(() =>
                            table.createIndex('repr', {
                                config: getLanceSdk().Index.ivfRq({
                                    ...INDEX_BUILD,
                                    sampleRate: this.tableName === 'vectors' ? 8 : 128
                                })
                            })
                        );
                    } finally {
                        lanceDiskCoordinator.removePendingWrite(dev, rebuildWriteBytes);
                    }
                    this.vecIndexName = null; // 索引代际更替，重新解析名字
                    this.noteOwnCommit();
                    ranStages.rebuild = true;
                }
            }
            this.maintainerMetrics.lastRebuildMs = ranStages.rebuild ? performance.now() - tb : 0;

            // 3. 收尾独占窗口：物理回收旧文件 + 重开表句柄（排空在途操作后执行，无中断）
            const tr = performance.now();
            await this.gate.runExclusive(async () => {
                const st = await this.maintenanceApi().cleanupOldVersions({
                    beforeTimestampMs: Date.now(),
                    deleteUnverified: await this.canDeleteUnverified()
                });
                cleanedTotal += st.bytesRemoved;
                this.maintainerMetrics.lastCleanupBytes = st.bytesRemoved;
                this.maintainerMetrics.lastCleanupVersions = st.oldVersionsRemoved;
                this.commitsSinceCleanup = 0; // 刚回收过：自动回收重新计数
                await this.reopenInternal();
            });
            this.maintainerMetrics.lastReopenMs = performance.now() - tr;

            // 终态 fragment 形态（观测：fragment 数 / 最大行数，验证 ≤ target）
            const st = (await this.requireTable().stats()) as {
                fragmentStats?: { numFragments: number; lengths?: { max?: number } };
            };
            this.maintainerMetrics.lastNumFragments = st.fragmentStats?.numFragments ?? -1;
            this.maintainerMetrics.lastFragMaxRows = st.fragmentStats?.lengths?.max ?? -1;

            this.maintainerMetrics.lastUnindexedAfter = (await this.unindexedStatus()).unindexedRows;
            this.maintainerMetrics.maintenanceRuns++;
            this.maintainerMetrics.lastMaintenanceMs = performance.now() - t0;
            this.maintainerMetrics.lastError = null;
            // 有步骤因余量不足被跳过时如实报告 partial 与原因；没有跳过才是 full。
            ran = skippedReason === null ? 'full' : 'partial';
            return this.finishMaintenance(t0, cleanedTotal, ranStages, ran, skippedReason, null, 'OK', shortfallBytes);
        } catch (err) {
            // 维护失败不伤数据（引擎多版本机制）：旧索引仍在，可重试；内存标记 → maintenanceIncomplete 警告上报
            this.maintainerMetrics.lastError = String(err);
            this.lastMaintenanceAborted = true;
            // 失败的合并/建索引尝试可能已经把产物写在盘上，没有任何版本引用它们。补一次回收，
            // 不让它们占着磁盘等下一次成功的维护（磁盘紧张时这正是最需要空间的时候）。
            // 回收失败只记录，不掩盖维护本身的原错误。
            try {
                cleanedTotal += await this.gate.runExclusive(async () => {
                    const st = await this.maintenanceApi().cleanupOldVersions({
                        beforeTimestampMs: Date.now(),
                        deleteUnverified: await this.canDeleteUnverified()
                    });
                    this.maintainerMetrics.lastCleanupBytes = st.bytesRemoved;
                    this.maintainerMetrics.lastCleanupVersions = st.oldVersionsRemoved;
                    return st.bytesRemoved;
                });
            } catch (cleanupErr) {
                this.maintainerMetrics.lastError = `${String(err)}（失败后回收未执行：${String(cleanupErr)}）`;
            }
            return this.finishMaintenance(
                t0,
                cleanedTotal,
                ranStages,
                'none',
                skippedReason,
                String(err),
                'OK',
                shortfallBytes
            );
        } finally {
            this.maintaining = false;
            this.needCache = null; // 状态已变，需求缓存失效
        }
    }

    /** 维护收尾：记结果 + 清除"上次未完成"标记（仅真正执行过的成功路径） */
    private finishMaintenance(
        t0: number,
        cleanedBytes: number,
        stages: MaintenanceResult['stages'],
        ran: MaintenanceResult['ran'],
        skippedReason: string | null,
        error: string | null,
        code: MaintenanceResult['code'] = 'OK',
        shortfallBytes?: number
    ): MaintenanceResult {
        const result: MaintenanceResult = {
            code,
            ran,
            ...(shortfallBytes && shortfallBytes > 0 ? { shortfallBytes: Math.ceil(shortfallBytes) } : {}),
            stages: { ...stages },
            skippedReason,
            ms: Math.round(performance.now() - t0),
            cleanedBytes,
            error
        };
        this.lastMaintenanceResult = result;
        // INSUFFICIENT_DISK 没有执行任何维护步骤：上次失败留下的未完成状态仍在，标记不能清
        if (error === null && code === 'OK') this.lastMaintenanceAborted = false;
        return result;
    }

    /**
     * 维护状态 + 容量契约（终版接口：上层据此决定触发时机与用户提示）。
     * 全部只读探测（plan/statfs/du 零写盘）。仅完整状态的空间估算缓存 5 秒。
     */
    getMaintenanceStatus(opts?: { only?: undefined }): Promise<MaintenanceStatus>;
    getMaintenanceStatus<Only extends keyof MaintenanceStatusDetails>(opts: {
        only: Only;
    }): Promise<MaintenanceStatusDetails[Only]>;
    getMaintenanceStatus(opts?: MaintenanceStatusOptions): Promise<MaintenanceStatusResult>;
    async getMaintenanceStatus(opts?: MaintenanceStatusOptions): Promise<MaintenanceStatusResult> {
        if (opts?.only === 'unindexed') {
            const totalRows = await this.requireTable().countRows();
            return { totalRows, ...(await this.unindexedStatus(totalRows)) };
        }
        if (opts?.only === 'reclaim') {
            const plan = await this.maintenanceApi().planCompaction(DELETION_COMPACTION);
            return { reclaimable: plan.numTasks > 0 };
        }

        const need = await this.estimateMaintenanceNeed();
        let unindexed = -1;
        let totalRows = -1;
        let numFragments = -1;
        let fragMaxRows = -1;
        try {
            unindexed = (await this.unindexedStatus()).unindexedRows;
        } catch {
            /* 保留 -1 */
        }
        try {
            totalRows = await this.requireTable().countRows();
            const st = (await this.requireTable().stats()) as {
                fragmentStats?: { numFragments: number; lengths?: { max?: number } };
            };
            numFragments = st.fragmentStats?.numFragments ?? -1;
            fragMaxRows = st.fragmentStats?.lengths?.max ?? -1;
        } catch {
            /* 保留 -1 */
        }

        const gb = (b: number) => (b / 1024 ** 3).toFixed(2);
        const warnings: MaintenanceWarning[] = [];
        if (unindexed >= this.warnUrgeRows) {
            warnings.push({
                code: 'urgeMaintenance',
                message: `未索引 ${unindexed} 行（≥${this.warnUrgeRows}）：flat 扫描量约为索引期 3 倍，查询延迟明显劣化，建议尽快触发维护`
            });
        } else if (unindexed >= this.warnSuggestRows) {
            warnings.push({
                code: 'suggestMaintenance',
                message: `未索引 ${unindexed} 行（≥${this.warnSuggestRows}）：查询延迟可感知上升，建议触发维护`
            });
        }
        if (this.lastMaintenanceAborted) {
            warnings.push({ code: 'maintenanceIncomplete', message: '上次维护未完成，建议触发维护' });
        }
        if (need.availBytes !== null && need.availBytes < need.neededBytes) {
            warnings.push({
                code: 'insufficientForFull',
                message: `余量 ${gb(need.availBytes)}GB < 完整维护所需 ${gb(need.neededBytes)}GB：触发将先自动回收复查，仍不足则返回 INSUFFICIENT_DISK`
            });
        }
        return {
            neededBytes: need.neededBytes,
            neededBytesBreakdown: {
                compact: need.armCompact,
                trigger: need.armTrigger,
                rebuild: need.armRebuild,
                margin: DISK_TIER_MARGIN_BYTES
            },
            estTotalWriteBytes: need.estTotalWriteBytes,
            availBytes: need.availBytes,
            tierIfTriggeredNow: need.tier,
            unindexedRows: unindexed,
            totalRows,
            numFragments,
            fragMaxRows,
            warnings,
            last: this.lastMaintenanceResult
        };
    }

    /**
     * 实测一次完整维护需要多少磁盘空间（零写入；结果缓存 5 秒，维护完成后失效）。
     *
     * 三项需求（各含安全余量），取最大值即为完整维护的峰值需求 neededBytes：
     *   armCompact（合并）：单轮合并写入 + 索引重映射预留；单项任务超 2GB 时不截断
     *     （保底轮会放行该单任务，见 runStagedCompaction）；
     *   armTrigger（清理已删除行）：单轮写入 + 一份索引重映射副本（磁盘实测索引大小，
     *     实测不可得且确有索引时退公式）；
     *   armRebuild（重建索引）：新索引大小——有旧索引时按行数比例放大实测值，
     *     首次建索引用公式（公式偏保守约 40%）。
     *
     * 估算方向刻意保守（按物理行数算，实际写入只会更少——compaction 重写只输出活行），
     * 因此 neededBytes 不会低估真实需求（实测：200k 场景高出 23%，1M 单次触发高出 46%）。
     *
     * 档位判定（只是余量紧张程度的分级，不决定执行内容——非 full 一律不执行，见
     * executeMaintenance）：余量 ≥ max(三项) → full；≥ min(三项) → partial；
     * ≥ 64MB → prune；否则 block。
     */
    private async estimateMaintenanceNeed(mode: MaintenanceMode = 'full', force = false): Promise<MaintenanceNeed> {
        if (mode === 'full' && !force && this.needCache && Date.now() - this.needCache.at < 5_000) {
            return this.needCache.value;
        }
        const t = this.maintenanceApi();
        // plan 实测（零写盘；est ≥ 实际写入，见方法注释）
        const planOf = async (opts: CompactionStageOpts) => {
            const plan = await t.planCompaction(opts);
            let sum = 0;
            let max = 0;
            for (const task of plan.tasks) {
                const est = (task.physicalRows ?? 0) * this.rowBytes;
                sum += est;
                if (est > max) max = est;
            }
            return { sum, max, tasks: plan.numTasks };
        };
        const full = mode === 'full';
        const trig = await planOf(full ? TRIGGERED_COMPACTION : DELETION_COMPACTION);
        const small = full
            ? await planOf({ targetRowsPerFragment: this.compactTargetRows, materializeDeletions: false })
            : { sum: 0, max: 0, tasks: 0 };

        // 索引字节：磁盘实测优先（walk _indices 目录），公式兜底
        const rows = await this.requireTable().countRows();
        let indexedRows = 0;
        try {
            if (!this.vecIndexName) {
                const indices = await this.requireTable().listIndices();
                const vecIdx = indices.find((i) => i.columns.includes('repr'));
                this.vecIndexName = vecIdx?.name ?? null;
            }
            if (this.vecIndexName) {
                const ist = (await this.requireTable().indexStats(this.vecIndexName)) as {
                    numIndexedRows?: number;
                } | null;
                indexedRows = ist?.numIndexedRows ?? 0;
            }
        } catch {
            /* 索引信息不可得时按无索引处理 */
        }
        const idxOnDisk = await this.indexBytesOnDisk();
        const idxFormula = Math.ceil(rows * this.dimension * this.indexBytesPerRow);
        const rebuildBytes =
            idxOnDisk > 0 && indexedRows > 0
                ? Math.ceil(idxOnDisk * (rows / indexedRows)) // 实测口径：按行数比例放大
                : idxFormula; // 首次建索引 / 实测不可得：公式（保守 ~40%）

        // 索引重映射预留：磁盘实测索引字节优先；实测不可得但确有索引时退公式；无索引为 0
        // （无索引即无重映射对象）。两臂同口径计入：planner 判定小候选只看 physical_rows、
        // 不看是否已进索引，索引集相同的已索引小块同样会被合并并在提交时触发 remap
        // （remap 写入在引擎 maxSourceBytes 封顶之外，估算与轮预算都必须单独计入）。
        const hasIndex = idxOnDisk > 0 || indexedRows > 0 || this.vecIndexName !== null;
        const remapReserve = idxOnDisk > 0 ? idxOnDisk : hasIndex ? idxFormula : 0;
        // 单项超预算不截断（保底轮会放行该单任务，见 runStagedCompaction 的准入与放大封顶）
        const wCompact =
            (small.max > COMPACT_ROUND_BUDGET_BYTES
                ? small.max // 保底放行场景：最大单任务本身就超预算时，按它估算
                : Math.min(COMPACT_ROUND_BUDGET_BYTES, small.sum)) + remapReserve;
        const wTrigger =
            (trig.max > COMPACT_ROUND_BUDGET_BYTES ? trig.max : Math.min(COMPACT_ROUND_BUDGET_BYTES, trig.sum)) +
            remapReserve;
        const armCompact = full ? wCompact + DISK_TIER_MARGIN_BYTES : 0;
        const armTrigger = wTrigger + DISK_TIER_MARGIN_BYTES;
        const armRebuild = full ? rebuildBytes + DISK_TIER_MARGIN_BYTES : 0;
        const diskRequirements = full ? [armCompact, armTrigger, armRebuild] : [armTrigger];
        const neededBytes = Math.max(...diskRequirements);
        const estTotalWriteBytes =
            small.sum + trig.sum + (trig.tasks > 0 ? remapReserve : 0) + (full ? rebuildBytes : 0);

        let availBytes: number | null = null;
        try {
            const st = await fs.promises.statfs(this.dir);
            availBytes = st.bavail * st.bsize;
            this.maintainerMetrics.lastDiskAvailBytes = availBytes;
        } catch {
            // 探测失败不拦（沿用护栏原则）：按 full 放行
        }
        let tier: MaintenanceNeed['tier'] = 'full';
        if (availBytes !== null) {
            const minArm = Math.min(...diskRequirements);
            if (availBytes >= neededBytes) tier = 'full';
            else if (availBytes >= minArm) tier = 'partial';
            else if (availBytes >= DISK_HARD_FLOOR_BYTES) tier = 'prune';
            else tier = 'block';
        }
        const value: MaintenanceNeed = {
            availBytes,
            armCompact,
            armTrigger,
            armRebuild,
            neededBytes,
            estTotalWriteBytes,
            tier,
            remapReserve
        };
        if (full) this.needCache = { at: Date.now(), value };
        return value;
    }

    /** 索引文件在磁盘上的实际总字节（遍历表的 _indices 目录；失败或不存在返回 -1，调用方改用公式估算） */
    /** 表在磁盘上的目录。核心里的表名不带后缀，LanceDB 的布局是 <库目录>/<表名>.lance
     *  （此前写成 <库目录>/<表名>，路径不存在，"索引大小磁盘实测优先"一直没有生效，全靠公式兜底） */
    private async tableDir(): Promise<string> {
        const dir = path.join(this.dir, `${this.tableName}.lance`);
        try {
            await fs.promises.access(dir);
            return dir;
        } catch {
            return path.join(this.dir, this.tableName);
        }
    }

    private async indexBytesOnDisk(): Promise<number> {
        let bytes = 0;
        const walk = async (directory: string): Promise<void> => {
            for await (const entry of await fs.promises.opendir(directory)) {
                const file = path.join(directory, entry.name);
                try {
                    if (entry.isDirectory()) await walk(file);
                    else bytes += (await fs.promises.stat(file)).size;
                } catch {
                    // 与提交（.tmp 原子 rename）竞态属正常，跳过
                }
            }
        };
        try {
            await walk(path.join(await this.tableDir(), '_indices'));
            return bytes;
        } catch (error) {
            return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 0 : -1;
        }
    }

    /**
     * 获取 fork 版 SDK 在 Table 上扩展的维护接口（合并/回收/预演三个方法）。
     * 官方 @lancedb/lancedb 没有这些方法——若检测不到，说明依赖被替换成了官方版
     * （应为 @opendesk-community/lancedb ≥0.1.0），显式报错提示，而非抛出难排查的 TypeError。
     */
    maintenanceApi(): TableMaintenanceApi {
        const t = this.requireTable() as unknown as Partial<TableMaintenanceApi>;
        if (typeof t.compactFiles !== 'function' || typeof t.planCompaction !== 'function') {
            throw new Error(
                'Maintenance requires the fork SDK (@opendesk-community/lancedb >= 0.1.0 with compactFiles/planCompaction/cleanupOldVersions); the installed package is the official @lancedb/lancedb, switch the dependency back to @opendesk-community/lancedb'
            );
        }
        return t as TableMaintenanceApi;
    }

    /**
     * 分阶段合并（staged compaction）：把三类待整理的数据分成两个独立阶段处理，
     * 每个阶段内部按"预算装包"分轮执行。
     *
     * 两个阶段（顺序执行，前者清理完后者只剩碎片）：
     *   triggered 阶段：处理"需要整块重写"的数据——附加文件过多（overlay >10）或
     *     已删除行占比过高（>10%）的数据块。每个待重写块单独成任务，任务大小
     *     天然不超过单个数据块，不受预算参数影响；
     *   small 阶段：处理"过小"的数据块（物理行数 < 目标行数），把它们合并成大块。
     *     合并产物达到目标行数后不再被重复合并（防止每次维护都重写已完成的部分）。
     *
     * 每轮的执行流程：
     *   planCompaction 获取全部待办任务（零写入的预演）→ 强制刷新磁盘余量，本轮预算
     *   = min(2GB, 余量 − 预留)，预留 = 安全余量 + 索引重映射 + 在途批次 → 按"估算
     *   写入量"把任务装进预算（装不下的跳过、继续尝试后面更小的）→ 用
     *   excludedFragmentIds 排除未选中的任务 → 一次 compactFiles 提交（引擎侧
     *   maxSourceBytes 是规划期硬截断、按源字节累加，对整轮再封顶一次，防止预演与
     *   执行之间有新数据写入）→ 独占窗口零写入回收被替换的旧文件——因此磁盘峰值
     *   ≈ 表当前大小 + 单轮预算，与积压量无关。余量装不下最小任务时优雅结束本阶段
     *   （非失败，原因记入 skipReason；后续阶段与收尾回收照走，空间恢复后自愈）。
     *
     *   保底轮：预算装不下任何任务（单个任务本身超预算，重写不可拆分——多见于迁移
     *   表的大数据块）时，对第一个任务做准入检查（估算 ≤ 可用余量）后放行它。
     *   引擎封顶按任务估算 ×1.5 放大而非移除：lance 14.0.2 的 max_source_bytes 是
     *   规划期硬截断（首任务超限 → 空计划），固定传 2GB 会让保底轮永远空转（旧代码
     *   的实际行为）；×1.5 吸收估算偏差，偏差超 50% 时引擎返回空计划、一个字节都不写。
     *
     * 索引重映射（remap）说明：被现有索引覆盖的数据块重写时，同一次提交必须重写
     * 受影响的索引段（约等于整份索引大小）。planner 判定小候选只看物理行数、不看
     * 是否已进索引，且只把索引集相同的块分到同一组——因此 small 阶段同样可能重写
     * 已索引的块并触发 remap；remap 写入在 maxSourceBytes 封顶之外，故两项需求
     * 估算与每轮预留都必须单独计入这份成本。
     */
    private async runStagedCompaction(
        t: TableMaintenanceApi,
        mode: MaintenanceMode,
        remapReserve: number,
        recordShortfall: (bytes: number) => void
    ): Promise<{
        rounds: number;
        tasks: number;
        plannedRows: number;
        estBytes: number;
        cleanedBytes: number;
        byStage: Record<string, number>;
        /** 非失败原因的提前止轮说明（余量不足/封顶拦截；null=正常跑完） */
        skipReason: string | null;
    }> {
        const rowBytes = this.rowBytes;
        // 两阶段定义（targetRowsPerFragment 的两种取值决定各自行为）：
        //   triggered：target=0 → 关闭"过小合并"，只留 overlay/死行触发，
        //     且每个待重写块单独成任务（一次提交共担一份索引重映射）；
        //   small：target=行宽推导值 → 只留"过小"候选，产物达标后不再重复。
        const stages: Array<{ name: 'triggered' | 'small'; opts: CompactionStageOpts }> = [
            { name: 'triggered', opts: mode === 'full' ? TRIGGERED_COMPACTION : DELETION_COMPACTION }
        ];
        if (mode === 'full') {
            stages.push({
                name: 'small',
                opts: { targetRowsPerFragment: this.compactTargetRows, materializeDeletions: false }
            });
        }
        const summary = {
            rounds: 0,
            tasks: 0,
            plannedRows: 0,
            estBytes: 0,
            cleanedBytes: 0,
            byStage: { triggered: 0, small: 0 } as Record<string, number>,
            skipReason: null as string | null
        };

        const gb = (b: number) => (b / 1024 ** 3).toFixed(2);
        for (const stage of stages) {
            const base: CompactionStageOpts = { ...stage.opts, maxBytesPerFile: COMPACT_MAX_BYTES_PER_FILE };
            // 本阶段因提交冲突重新预演的次数（不计入轮数）
            let replans = 0;
            for (let round = 0; round < COMPACT_MAX_ROUNDS_PER_STAGE; round++) {
                // 全量任务清单（不设预算 → planner 返回所有任务，供装包决策）
                const plan = await t.planCompaction(base);
                if (plan.numTasks === 0) break; // 本阶段完成（无候选任务）

                // 本轮预算随余量收缩，每轮重查（轮间回收可能腾出空间、并发写入可能吃掉）。
                // room ≤ 0：优雅结束本阶段（非失败——后续阶段与收尾回收照走，空间恢复
                // 后自愈），绝不产生负预算。
                // 同步段从这里开始，一直到下面登记预留（addPendingWrite）为止中间不能有 await：
                // 按快照扣除之后已完成的写入、读在途账目、算预算、登记，一气呵成
                const snapshot = await this.freshAvailSnapshot();
                const avail = this.availSince(snapshot);
                const reserve =
                    DISK_TIER_MARGIN_BYTES + remapReserve + lanceDiskCoordinator.pendingWriteBytes(this.devKey());
                const room = avail === null ? COMPACT_ROUND_BUDGET_BYTES : avail - reserve;
                if (room <= 0) {
                    const taskBytes = (plan.tasks[0]?.physicalRows ?? 0) * rowBytes;
                    recordShortfall(taskBytes - room);
                    summary.skipReason = `compaction 预算耗尽：avail ${gb(avail ?? 0)}GB ≤ 预留 ${gb(reserve)}GB`;
                    break;
                }
                const budget = Math.min(COMPACT_ROUND_BUDGET_BYTES, room);

                // 按预算挑任务：能装进本轮就装，装不下的跳过、继续尝试后面更小的
                const selected: number[] = [];
                let acc = 0;
                let plannedRows = 0;
                plan.tasks.forEach((task, i) => {
                    const rows = task.physicalRows ?? 0;
                    const est = rows * rowBytes;
                    if (acc + est <= budget) {
                        selected.push(i);
                        acc += est;
                        plannedRows += rows;
                    }
                });

                // 保底轮：预算装不下任何任务（单任务本身超预算，重写不可拆分）。
                // 准入检查 + 按任务估算 ×1.5 放大的引擎封顶（引擎按真实文件字节判定，
                // 估算偏差超 50% 时返回空计划 → 一个字节都不写，见下方空轮识别）。
                let cap = budget;
                if (selected.length === 0) {
                    const est0 = (plan.tasks[0].physicalRows ?? 0) * rowBytes;
                    if (room < est0) {
                        recordShortfall(est0 - room);
                        summary.skipReason = `保底轮准入失败：任务估算 ${gb(est0)}GB > 可用 ${gb(room)}GB`;
                        break;
                    }
                    selected.push(0);
                    plannedRows = plan.tasks[0].physicalRows ?? 0;
                    acc = est0;
                    cap = Math.max(COMPACT_ROUND_BUDGET_BYTES, Math.ceil(est0 * 1.5));
                }

                // 反向排除：未选中任务的 fragments 全部排除，本轮只执行选中集（一次 commit）
                const selectedSet = new Set(selected);
                const excluded: number[] = [];
                plan.tasks.forEach((task, i) => {
                    if (!selectedSet.has(i)) excluded.push(...task.fragmentIds);
                });

                // 本轮的产出登记进在途写入账目：期间放行的数据写入要为它留出空间。否则并发的
                // 大批量写入可以按当时余量一路放行，而本轮还没写完的部分会把磁盘写满
                // （极端场景：磁盘很紧，GB 级写入与合并在同一时刻进行）。
                // 重写已建索引的数据块时，引擎还会在同一次提交里重写受影响的索引段（上限 remapReserve）。
                // 这部分在数据量之外：本轮自己的预算已经扣掉它，但另一张表的并发写入只看这本账，所以一并登记。
                const dev = this.devKey();
                const roundWriteBytes = acc + remapReserve;
                lanceDiskCoordinator.addPendingWrite(dev, roundWriteBytes);
                const opts: CompactionStageOpts = {
                    ...base,
                    maxSourceBytes: cap,
                    ...(excluded.length > 0 ? { excludedFragmentIds: excluded } : {})
                };
                // 合并在数据写入互斥内执行。引擎规定同一批行不能一边被重写、一边被更新或删除：
                // 写入若在合并提交前落地，合并整轮作废（产物留在盘上等回收），写入不停时重试也
                // 整不过来——实测持续写入下维护几乎每次都失败。互斥先进先出，合并不会被饿死；
                // 等待的写入只延后这一轮合并的耗时（检索不受影响，建索引阶段写入照常）。
                // 本进程的写入被互斥挡住后，可重试的提交冲突只可能来自其他进程。
                let cm: Awaited<ReturnType<TableMaintenanceApi['compactFiles']>> | null;
                try {
                    try {
                        cm = await this.withWriteCriticalSection(() =>
                            this.withEngineWrite(() => this.compactFilesWithFallback(t, opts))
                        );
                    } catch (err) {
                        if (replans >= COMPACT_MAX_CONFLICT_REPLANS || !isRetryableCommitConflict(err)) throw err;
                        cm = null;
                    }
                } finally {
                    lanceDiskCoordinator.removePendingWrite(dev, roundWriteBytes);
                }
                if (cm === null) {
                    // 作废的那次尝试已经把产物写在盘上，所以必须重新预演、按当时的余量重新装预算，
                    // 不能沿用本轮的额度
                    replans++;
                    this.maintainerMetrics.compactConflictReplans++;
                    await new Promise((r) => setTimeout(r, 200 * replans));
                    round--;
                    continue;
                }

                // 止轮判定：三项指标全 0 才停。全死数据块的纯删除轮 fragmentsAdded=0
                // 但 filesRemoved>0，是真实进展（回收死数据恰是磁盘紧张时最需要的），
                // 不能误判为无进展；plan 有任务而指标全 0 = 引擎空计划（多为封顶拦截）。
                if (cm.fragmentsAdded === 0 && cm.fragmentsRemoved === 0 && cm.filesRemoved === 0) {
                    if (summary.skipReason === null) {
                        summary.skipReason = '引擎返回空计划（多为字节封顶拦截或无尺寸元数据）';
                    }
                    break;
                }
                this.noteOwnCommit(); // 有进展才会产生新版本；空计划不提交

                // 轮间回收：被替换源文件物理删除，峰值 = 表 + 单轮预算。
                // 必须走排他锁——先排空在途查询再删文件：lance cleanup 不为
                // 在途读者 pin 版本，若与并发查询同跑，可能删掉仍在途查询还要
                // 读的旧版本文件（每轮一次"恰好一个查询报错"的根因）。
                const st = await this.gate.runExclusive(() => t.cleanupOldVersions({ beforeTimestampMs: Date.now() }));
                summary.rounds++;
                summary.tasks += selected.length;
                summary.plannedRows += plannedRows;
                summary.estBytes += acc;
                summary.cleanedBytes += st.bytesRemoved;
                summary.byStage[stage.name]++;
            }
        }
        return summary;
    }

    /**
     * compactFiles 的错误兜底（旧表 manifest 未记录文件尺寸时，引擎拒绝带 maxSourceBytes 的规划：
     * "no size recorded in the manifest; unset max_source_bytes"）→ 去掉预算重跑一次，
     * 该轮由装包准入兜底（估算 ≥ 真实写入：compaction 重写只输出活行）。
     * 提交冲突不在这里重试：见 runStagedCompaction（每次重试都要重新预演、重新装预算）。
     */
    private async compactFilesWithFallback(t: TableMaintenanceApi, opts: CompactionStageOpts) {
        const current: CompactionStageOpts = { ...opts };
        for (;;) {
            try {
                return await t.compactFiles(current);
            } catch (err) {
                if (
                    current.maxSourceBytes !== undefined &&
                    /no size recorded.*manifest|unset max_source_bytes/i.test(String(err))
                ) {
                    delete current.maxSourceBytes; // 旧表兼容：去掉预算重跑（准入已兜底）
                    continue;
                }
                throw err;
            }
        }
    }

    /** 受控重开（须在排他锁内调用）：释放表句柄缓冲，RSS 无跨周期累积 */
    private async reopenInternal(): Promise<void> {
        // 先开新的、成功后再关旧的：新连接或新句柄打不开时，旧句柄保持可用。
        // 此前是先关后开，一旦打开失败句柄就停在空状态，之后的读写全部报"未初始化"，
        // 直到进程重启才恢复。
        // readConsistencyInterval 0：每次查询读最新提交的版本（与 sqlite 行为一致；
        // 缺省会在数秒内沿用打开时的旧版本，其他进程/实例提交的变更对本连接不可见）
        const nextDb = await getLanceSdk().connect(this.dir, {
            readConsistencyInterval: 0,
            session: this.session ?? undefined
        });
        let nextTable: Table;
        try {
            nextTable = await nextDb.openTable(this.tableName);
        } catch (error) {
            try {
                await nextDb.close();
            } catch {
                // 关闭失败不掩盖原错误
            }
            throw error;
        }
        const oldTable = this.table;
        const oldDb = this.db;
        this.table = nextTable;
        this.db = nextDb;
        oldTable?.close();
        await oldDb?.close();
    }

    /** 维护是否进行中（产品监控/评测观测用） */
    get isMaintaining(): boolean {
        return this.maintaining;
    }

    /** 等本表队列里的操作（在途或排队的维护、clear 收尾、回收旧版本）全部结束（受控退出/评测对账用） */
    async waitIdle(): Promise<void> {
        while (this.lastTableOp) {
            const p = this.lastTableOp;
            await p.catch(() => undefined);
            if (this.lastTableOp === p) break;
        }
    }
}
