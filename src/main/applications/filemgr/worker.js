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
 * 关键并发不变式（Concurrency invariant）
 * ---------------------------------------
 * 所有"大粒度操作"——scan、applicationConfigChanged、_rebuildAndRestart、
 * _restartScanners、initialize、finalize、resetFileSystemStorage——都必须通过
 * `runSequentially`（即 BaseWorker.taskQueue, concurrency=1）排队。
 *
 * 这是模块内多个看似 fragile 的设计能成立的唯一原因：
 *
 * 1. `scanner.stop()` 只设 `_stopped` 标志位，**不 drain 在跑的 scan**。
 *    rebuild 删旧 storage 时不会撞上 in-flight scan 写数据，是因为 rebuild
 *    本身排在 scan 任务之后进队列，必然等 scan 任务交还队列槽位才轮到。
 *
 * 2. `storage.saveFiles` 只写 BaseIndexer，不并发调 embedding API；
 *    两个 scanner 永远不会并发跑 saveFiles，靠的是外层 taskQueue 串行化。
 *
 * 直接调 `scanner.scan()`、`storage.saveFiles()`、`scanner.stop()` 会绕过
 * 这层串行化保护——仅在测试场景下、明确无并发干扰时使用。
 */

import {
    FileEntrySchema,
    FSStorage,
    NORMAL_SCAN_INTERVAL_MS,
    RebuildRequiredError,
    PerRootCountsInvalidatedError,
    WARNINGS,
    WORKSPACE_SCAN_INTERVAL_MS,
    WORKSPACE_SCAN_INTERVAL_WHILE_EMBEDDING_MS,
    toStorageTimestamp
} from './storage.js';
import { CODES } from './document-retrieval/contract.js';
import { setArkdataDatabaseKit } from '../../services/storage/arkdata-bridge.js';
import { logger } from '../../utils/logger.js';
import { Setting } from '../../utils/setting.js';
import { BaseWorker } from '../base';
import { WorkerDatabaseKitProxy } from '../../../platforms/bridges/worker.js';
import fastGlob from 'fast-glob';
import lockfile from 'proper-lockfile';
import { getHostRuntime } from '../../../platforms/runtime.js';
import path from 'path';
import fs from 'fs';
import { getHomeDir } from '../../utils/temp.js';
import {
    createIndexedSearchContext,
    filterIndexedResults,
    filterIndexedResultsByPolicy,
    groupIndexedChunksByFile,
    mergeSearchRoutes,
    InvalidFilemgrSearchScopeError,
    rankSearchResults,
    resolveFilemgrSearchScopeForEntries,
    toIndexedFileSearchResult
} from './search/indexed.js';
import { extractText as extractFileTextFromParser } from './parser/extract.js';
import { FSEntrySchema } from './setting.js';
import { resolveDriveRootPath, yieldToEventLoop } from './utils.js';

export const FILE_ATTRIBUTE_CONCURRENCY = 64;
export const DIRECTORY_READ_CONCURRENCY = 8;
export const SCAN_READ_AHEAD_LIMIT = 256;

const EXPECTED_READ_ERRORS = new Set([
    'EACCES',
    'EPERM',
    'ENOENT',
    'ENOTDIR',
    'EIO',
    'EBUSY',
    'ESTALE',
    'EMFILE',
    'ENFILE',
    'ELOOP',
    'ENODEV',
    'ENAMETOOLONG'
]);

// Limits apply across all glob tasks in this scan. A readdir batch, fast-glob's
// traversal state and the scanner's scannedPaths still have their own memory cost.
export function createFileScan(
    patterns,
    options,
    { shouldStop = () => false, onReadError = () => {}, filesystem = fs } = {}
) {
    let closed = false;
    let fatalError = null;
    let activeDirectories = 0;
    const waitingDirectories = new Set();
    const directoryTasks = new Set();
    const pending = [];
    let currentAttributeTask = null;
    const cancelled = Object.assign(new Error('FileMgr enumeration stopped'), { code: 'ECANCELED' });

    function close() {
        if (closed) return;
        closed = true;
        // Waking on close is required even when the consumer never resumes.
        for (const start of [...waitingDirectories]) start();
        stream?.destroy();
    }

    function interrupted() {
        if (shouldStop()) close();
        return closed;
    }

    function report(error, operation, target) {
        if (!EXPECTED_READ_ERRORS.has(error?.code)) {
            fatalError ??= error;
            close();
            return;
        }
        try {
            onReadError({ operation, path: String(target), code: error.code });
        } catch (error) {
            fatalError ??= error;
            close();
        }
    }

    function wakeReaders() {
        if (waitingDirectories.size === 0 || activeDirectories >= DIRECTORY_READ_CONCURRENCY) return;
        if (interrupted()) return;
        if ((stream?.readableLength ?? 0) >= SCAN_READ_AHEAD_LIMIT) return;
        for (const start of waitingDirectories) {
            if (activeDirectories >= DIRECTORY_READ_CONCURRENCY) break;
            start();
        }
    }

    function readdir(directory, settings, callback) {
        let settle;
        const task = new Promise((resolve) => {
            settle = resolve;
        });
        directoryTasks.add(task);
        const complete = (error, entries) => {
            try {
                if (!interrupted() && error) report(error, 'readdir', directory);
                // error.path can name an unknown-type child. The attempted directory
                // is the only safe protection boundary for a failed Dirent batch.
                callback(closed ? cancelled : error, closed ? undefined : entries);
            } catch (error) {
                fatalError ??= error;
                close();
            } finally {
                directoryTasks.delete(task);
                settle();
                wakeReaders();
            }
        };
        const start = () => {
            if (
                !closed &&
                (activeDirectories >= DIRECTORY_READ_CONCURRENCY ||
                    (stream?.readableLength ?? 0) >= SCAN_READ_AHEAD_LIMIT)
            )
                return;
            waitingDirectories.delete(start);
            if (interrupted()) {
                // fast-glob releases the next queued directory inside this callback.
                // Keep cancellation asynchronous, like real readdir, and tracked by drain.
                queueMicrotask(() => complete(cancelled));
                return;
            }
            activeDirectories++;
            const done = (error, entries) => {
                activeDirectories--;
                complete(error, entries);
            };
            try {
                filesystem.readdir(directory, settings, done);
            } catch (error) {
                done(error);
            }
        };
        waitingDirectories.add(start);
        start();
    }

    const stream = fastGlob.stream(patterns, {
        ...options,
        stats: false,
        objectMode: true,
        concurrency: DIRECTORY_READ_CONCURRENCY,
        fs: { readdir }
    });
    // A stream error can arrive while the consumer is writing a batch.
    stream.on('error', (error) => {
        fatalError ??= error;
        close();
    });

    function readAttributes(entry) {
        return new Promise((resolve) => {
            const done = (error, stats) => {
                if (error && !closed) report(error, 'lstat', entry.path);
                entry.stats = error ? null : stats;
                resolve(entry);
            };
            try {
                filesystem.lstat(entry.path, done);
            } catch (error) {
                done(error);
            }
        });
    }

    async function drain() {
        await Promise.allSettled([currentAttributeTask, ...pending]);
        // Completing a directory may expose another queued cancellation. A single
        // snapshot would return before those callbacks have settled.
        while (directoryTasks.size > 0) await Promise.allSettled([...directoryTasks]);
    }

    async function* files() {
        try {
            for await (const entry of stream) {
                if (fatalError) throw fatalError;
                if (interrupted()) break;
                pending.push(readAttributes(entry));
                if (pending.length >= FILE_ATTRIBUTE_CONCURRENCY) {
                    // Yield the task directly: the async generator awaits it once.
                    currentAttributeTask = pending.shift();
                    yield currentAttributeTask;
                    currentAttributeTask = null;
                    wakeReaders();
                }
            }
            while (pending.length > 0 && !interrupted() && !fatalError) {
                currentAttributeTask = pending.shift();
                yield currentAttributeTask;
                currentAttributeTask = null;
            }
            if (fatalError) throw fatalError;
        } catch (error) {
            if (fatalError) throw fatalError;
            if (!shouldStop()) throw error;
        } finally {
            close();
            await drain();
        }
    }

    return { files: files(), close, drain };
}

const MAX_RECENT_FAILURES = 20;

const FILEMGR_SCANNING_ENABLED = true;
const UNAVAILABLE_THRESHOLD = 50;

function invalidIndexedSearchScopeResult(query, extras) {
    const normalizedQuery = typeof query === 'string' ? query.trim() : '';
    return toIndexedFileSearchResult(normalizedQuery, [], 0, WARNINGS.INVALID_SCOPE, CODES.INVALID_SCOPE, extras);
}

class FSScanner {
    /**
     * @param {object} entry - FSEntry config
     * @param {FSStorage} storage
     * @param {string} root
     * @param {object} state - reference to scannerState.roots[root]
     * @param {{ onRebuildRequired?: (reason: string) => void, workerRef?: object, getActiveRoots?: () => string[], getScanInterval?: (root: string) => number, shouldYield?: () => boolean }} [callbacks]
     */
    constructor(
        entry,
        storage,
        root,
        state,
        { onRebuildRequired, workerRef, getActiveRoots, getScanInterval, shouldYield } = {}
    ) {
        this.entry = entry;
        this.root = root;
        this.storage = storage;
        this.state = state;
        this._stopped = true;
        this._scheduledTimeout = null;
        this._counter = 0;
        this._onRebuildRequired = onRebuildRequired;
        this._workerRef = workerRef ?? null;
        this._getActiveRoots = getActiveRoots ?? (() => [this.root]);
        this._getScanInterval = getScanInterval ?? (() => NORMAL_SCAN_INTERVAL_MS);
        this._shouldYield = shouldYield ?? (() => false);
        this._taskQueue = null;
        this._scanTask = null;
        this._scanReader = null;
        this._scanQueued = false;
        /** @type {Array<{path: string, error: string}>} */
        this._recentFailures = [];
    }

    isRunning() {
        return !this._stopped;
    }

    _queueScanTask(taskQueue, { allowPendingControl = false } = {}) {
        if (!taskQueue || !this._scanTask || (!allowPendingControl && this._shouldYield())) {
            if (this._workerRef)
                this._workerRef._scanPending = [...(this._workerRef.scanners?.values() ?? [])].some(
                    (scanner) => scanner._scanQueued
                );
            return false;
        }
        if (this._scanQueued) return true;
        this._scanQueued = true;
        if (this._workerRef) this._workerRef._scanPending = true;
        const queued = taskQueue.add(this._scanTask);
        queued?.catch?.((err) => {
            this._scanQueued = false;
            logger.error(`[filemgr] queued scan task failed for ${this.root}: ${err?.message ?? err}`, err);
        });
        return true;
    }

    async start(taskQueue, { allowPendingControl = false } = {}) {
        if (!this._stopped || this._scheduledTimeout !== null) {
            await this.stop();
        }

        this._stopped = false;
        this._counter = 0;
        this._taskQueue = taskQueue;

        this._scanTask = async () => {
            this._scanQueued = false;
            if (this._workerRef)
                this._workerRef._scanPending = [...(this._workerRef.scanners?.values() ?? [])].some(
                    (scanner) => scanner._scanQueued
                );
            if (this._stopped) return;
            if (this._scheduledTimeout !== null) {
                clearTimeout(this._scheduledTimeout);
                this._scheduledTimeout = null;
            }

            // The pending flag now describes only scans still waiting for this serial slot.

            let completed = false;
            try {
                completed = (await this.scan()) === true;
            } catch (err) {
                if (err instanceof RebuildRequiredError && this._onRebuildRequired) {
                    // Don't await — _rebuildAndRestart queues on the same taskQueue
                    // (concurrency=1), awaiting would deadlock
                    const rebuildPromise = this._onRebuildRequired(err.reason);
                    rebuildPromise?.catch?.((error) => {
                        logger.error(
                            `[filemgr] rebuild task failed after scanner request for ${this.root}: ${error?.message ?? error}`,
                            error
                        );
                    });
                    return;
                }
                logger.error(`[filemgr] scan error for ${this.root}: ${err.message}`, err);
            }

            if (this._stopped) return;

            if (this._counter !== 0 || completed) this._counter++;
            this._scheduledTimeout = setTimeout(() => {
                this._scheduledTimeout = null;
                if (!this._stopped) {
                    this._queueScanTask(taskQueue);
                }
            }, this._getScanInterval(this.root));
        };

        return this._queueScanTask(taskQueue, { allowPendingControl });
    }

    requestImmediateScan(taskQueue = this._taskQueue, { allowPendingControl = false } = {}) {
        if (this._stopped || !taskQueue || !this._scanTask) return false;
        if (this._scheduledTimeout) {
            clearTimeout(this._scheduledTimeout);
            this._scheduledTimeout = null;
        }
        const queued = this._queueScanTask(taskQueue, { allowPendingControl });
        return queued;
    }

    async stop() {
        this._stopped = true;
        try {
            this._scanReader?.close();
        } finally {
            this._scanQueued = false;
            if (this._workerRef)
                this._workerRef._scanPending = [...(this._workerRef.scanners?.values() ?? [])].some(
                    (scanner) => scanner._scanQueued
                );
            if (this._scheduledTimeout) {
                clearTimeout(this._scheduledTimeout);
                this._scheduledTimeout = null;
            }
        }
    }

    _getScanDepth() {
        if (this.storage.scannerState.unavailable_roots?.[this.root]) {
            return undefined;
        }
        if (this.state.last_full_scan === 0) {
            return undefined;
        }
        const counter = this._counter;
        if (counter % 32 === 0) return undefined;
        if (counter % 16 === 0) return 10;
        if (counter % 8 === 0) return 8;
        if (counter % 4 === 0) return 6;
        return 4;
    }

    /**
     * @param {import('fast-glob').Entry} file
     * @returns {import('zod').infer<typeof FileEntrySchema>}
     */
    _convertToFileEntry(file) {
        return FileEntrySchema.parse({
            path: file.path,
            filename: file.name,
            size: file.stats.size,
            modified: toStorageTimestamp(file.stats.mtimeMs),
            created: toStorageTimestamp(file.stats.birthtimeMs),
            accessed: toStorageTimestamp(file.stats.atimeMs),
            type: file.stats.isDirectory() ? 'directory' : 'file'
        });
    }

    _isFileUpdated(file, lastScanningTime) {
        const changedAt = Math.max(file.stats.mtimeMs, file.stats.ctimeMs);
        return toStorageTimestamp(changedAt) > lastScanningTime;
    }

    async scan() {
        if (this._workerRef?._upgradeState?.()) return;
        if (this._stopped || this._shouldYield()) return;
        if (
            this._workerRef &&
            (this._workerRef.status === 'error' ||
                this._workerRef._readonlyMode ||
                this._workerRef.storage !== this.storage)
        )
            return;

        // 1. Check deferred state
        if (this.storage.isDeferred()) {
            try {
                await this.storage.initialize({ syncEmbedding: false });
            } catch (error) {
                if (this._workerRef?.storage === this.storage && this._workerRef.status !== 'error')
                    await this._workerRef._failRuntime(error, 'scanner-base-init-failed');
                throw error;
            }
            if (this._stopped || this._shouldYield()) return;
            if (this.storage.isDeferred()) return;
        }
        if (this._stopped || this._shouldYield()) return;

        // 2. Sync embedding mode (handles model changes, additions, removals)
        const previousMode = this.storage.mode;
        const previousConnection = this.storage.storage;
        try {
            await this.storage.retrieval.prepare({
                context: {
                    ...(this._workerRef?._lastConfig ?? {}),
                    isCurrent: () => !this._stopped && !this._shouldYield()
                },
                reason: 'scan',
                role: 'write'
            });
        } catch (error) {
            if (
                this._workerRef?.storage === this.storage &&
                this._workerRef.status !== 'error' &&
                (this.storage.isDeferred() || this.storage.storage !== previousConnection)
            )
                await this._workerRef._failRuntime(error, 'scanner-storage-failed');
            throw error;
        }
        if (this._stopped || this._shouldYield()) return;
        if (this._workerRef?._upgradeState?.()) return;
        if (this.storage.mode !== previousMode) {
            void this._workerRef?._emitStatusChanged('mode');
        }

        // Reinitialization reloads scanner_state for all roots. Rebind before
        // every scan so another scanner's recovery cannot leave this checkpoint stale.
        this.state = this.storage.scannerState.roots[this.root] ?? this.state;

        // 3. Main scan loop
        const deep = this._getScanDepth();
        const isFullScan = deep === undefined;
        const lastScanningTime = this.state.last_full_scan;

        const failedDirectories = new Set();
        const readErrors = { readdir: 0, lstat: 0 };
        let errorSamples = 0;
        const reader = createFileScan(
            this.entry.include_patterns,
            {
                cwd: resolveDriveRootPath(this.root, process.platform),
                deep: deep,
                dot: false,
                objectMode: true,
                suppressErrors: true,
                followSymbolicLinks: false,
                absolute: true,
                caseSensitiveMatch: false,
                ignore: [...(this.entry.exclude_patterns ?? []), '**/~$*.{doc,docx,xls,xlsx,ppt,pptx}']
            },
            {
                shouldStop: () => this._stopped || this._shouldYield(),
                onReadError: ({ operation, path, code }) => {
                    readErrors[operation]++;
                    if (operation === 'readdir') failedDirectories.add(path);
                    if (errorSamples++ < MAX_RECENT_FAILURES) {
                        logger.warn(`[filemgr] ${operation} ${path}: ${code}`);
                    }
                }
            }
        );
        this._scanReader = reader;

        let batch = [];
        let totalFiles = 0;
        let savedCount = 0;
        let failedCount = 0;
        const BATCH_SIZE = 500;
        const scannedPaths = isFullScan ? new Set() : null;
        let metadataWriteFailed = false;
        let diagnosticAttempted = false;
        let scanError = null;
        const saveBatch = async (files) => {
            try {
                const result = await this.storage.saveFiles(files, this.root);
                if (result.failed > 0) {
                    metadataWriteFailed = true;
                    this.state.metadata_write_pending = true;
                }
                return result;
            } catch (error) {
                metadataWriteFailed = true;
                this.state.metadata_write_pending = true;
                throw error;
            }
        };

        const cleanupReader = async () => {
            let cleanupError = null;
            try {
                reader.close();
            } catch (error) {
                cleanupError = error;
            }
            // Drain every in-flight read even when another cleanup step rejects.
            try {
                await reader.files.return();
            } catch (error) {
                cleanupError ??= error;
            }
            try {
                await reader.drain();
            } catch (error) {
                cleanupError ??= error;
            }
            if (this._scanReader === reader) this._scanReader = null;
            if (metadataWriteFailed && !diagnosticAttempted) {
                diagnosticAttempted = true;
                await this.storage.saveScannerState().catch((error) => {
                    logger.warn(`[filemgr] metadata failure diagnostic ${this.root}: ${error.message}`, error);
                });
            }
            if (errorSamples > 0) {
                logger.warn(
                    `[filemgr] read errors ${this.root}: readdir=${readErrors.readdir}, lstat=${readErrors.lstat}, omitted=${Math.max(0, errorSamples - MAX_RECENT_FAILURES)}`
                );
            }
            if (cleanupError) {
                if (scanError)
                    logger.warn(`[filemgr] scan cleanup ${this.root}: ${cleanupError.message}`, cleanupError);
                else throw cleanupError;
            }
        };

        // Clear recent failures at start of every scan, not just full scans (spec §11.3)
        this._recentFailures = [];

        try {
            for await (const entry of reader.files) {
                if (this._stopped || this._shouldYield()) return;
                totalFiles++;
                if (scannedPaths) scannedPaths.add(entry.path);
                if (entry.stats?.isFile() && (isFullScan || this._isFileUpdated(entry, lastScanningTime))) {
                    batch.push(this._convertToFileEntry(entry));
                }
                if (batch.length >= BATCH_SIZE) {
                    const result = await saveBatch(batch);
                    savedCount += result.saved;
                    failedCount += result.failed;
                    this._collectFailures(result.failures);
                    batch = [];
                    // 同步索引写入完成后，让排队的请求有机会执行。
                    await yieldToEventLoop();
                    if (this._stopped || this._shouldYield()) {
                        logger.info(`[filemgr] scan ${this.root}: yielding after batch`);
                        return;
                    }
                }
            }
            if (this._stopped || this._shouldYield()) return;
            if (batch.length > 0) {
                const result = await saveBatch(batch);
                savedCount += result.saved;
                failedCount += result.failed;
                this._collectFailures(result.failures);
                if (this._stopped || this._shouldYield()) {
                    logger.info(`[filemgr] scan ${this.root}: yielding after final batch`);
                    return;
                }
            }
            if (this._stopped || this._shouldYield()) return;

            // A failed source root is unavailable, even below the empty-scan threshold.
            // Compare I/O paths without changing the root used by state and references.
            const rootPath = resolveDriveRootPath(this.root, process.platform);
            let rootReadFailed = [...failedDirectories].some((directory) => path.relative(rootPath, directory) === '');
            if (
                !rootReadFailed &&
                totalFiles === 0 &&
                (failedDirectories.size > 0 || this.storage.scannerState.unavailable_roots[this.root])
            ) {
                // Glob bases can start below root. Probe only this ambiguous failure case,
                // so a missing child is not confused with an offline source.
                try {
                    await fs.promises.readdir(rootPath);
                } catch (error) {
                    if (!EXPECTED_READ_ERRORS.has(error.code)) throw error;
                    rootReadFailed = true;
                }
                if (this._stopped || this._shouldYield()) return;
            }
            if (rootReadFailed) {
                this.storage.scannerState.unavailable_roots[this.root] ??= {
                    since: Date.now(),
                    last_count: this.state.last_file_count ?? 0
                };
                await this.storage.saveScannerState();
                this.storage.onStateChanged?.();
                return true;
            }

            // 5. Full scan: delete detection
            if (isFullScan && scannedPaths) {
                if (scannedPaths.size === 0 && failedDirectories.size === 0) {
                    const lastCount = this.state.last_file_count ?? 0;
                    if (lastCount > UNAVAILABLE_THRESHOLD) {
                        this.storage.scannerState.unavailable_roots[this.root] = {
                            since: Date.now(),
                            last_count: lastCount
                        };
                        await this.storage.saveScannerState();
                        this.storage.onStateChanged?.();
                        return true;
                    }
                }
                // 先处理已排队的请求，尤其是可能取消本次扫描的控制请求。
                await yieldToEventLoop();
                if (this._stopped || this._shouldYield()) return;
                // 已开始的清理跑完所有批次，随后再决定是否提交本轮扫描状态。
                await this.storage.removeDeletedFiles(this.root, scannedPaths, {
                    activeRoots: this._getActiveRoots(),
                    failedDirectories
                });
            }
            if (this._stopped || this._shouldYield()) return;

            // Commit a completed attempt atomically; failed metadata writes retain its full baseline.
            const scanCompletedAt = Date.now();
            const changes = { last_scan_at: scanCompletedAt };
            if (isFullScan) {
                if (!metadataWriteFailed) changes.last_full_scan = scanCompletedAt;
                if (!metadataWriteFailed && readErrors.readdir === 0 && readErrors.lstat === 0)
                    changes.metadata_write_pending = false;
                if (failedDirectories.size === 0) {
                    changes.total_files = totalFiles;
                    changes.last_file_count = scannedPaths.size;
                }
            }
            diagnosticAttempted = metadataWriteFailed;
            await this.storage.commitRootScanState(this.root, changes, { clearUnavailable: isFullScan });

            logger.info(
                `[filemgr] scan ${this.root}: depth=${deep ?? 'full'}, ` +
                    `total=${totalFiles}, saved=${savedCount}, failed=${failedCount}`
            );

            this._workerRef?._enqueueBuildWork();
            return true;
        } catch (error) {
            scanError = error;
            throw error;
        } finally {
            await cleanupReader();
        }
    }

    /**
     * @param {Array<{path: string, error: string}>} failures
     */

    // embedding-stage failures surface via /fs-status pending_count + last_embedding_task_at.
    _collectFailures(failures) {
        if (!failures || failures.length === 0) return;
        this._recentFailures.push(...failures);
        if (this._recentFailures.length > MAX_RECENT_FAILURES) {
            this._recentFailures = this._recentFailures.slice(-MAX_RECENT_FAILURES);
        }
    }
}

class FileManagerWorker extends BaseWorker {
    constructor(bundleName, appDataDirectory) {
        super(bundleName, appDataDirectory);
        this.status = 'idle';
        /** @type {Map<string, FSScanner>} */
        this.scanners = new Map();
        /** @type {FSStorage | null} */
        this.storage = null;
        /** @type {boolean} */
        this._initializing = false;
        /** @type {object | null} */
        this._lastConfig = null;
        /** @type {boolean} */
        this._rebuildQueued = false;
        /** @type {Promise | null} */
        this._currentRebuildPromise = null;
        this._currentRefreshPromise = null;
        this._initializationAttempt = null;
        /** @type {boolean} — true when a scan task has been queued but not yet started */
        this._scanPending = false;
        this._readonlyMode = false;
        /**
         * @type {boolean} — AI 索引被插件门控时为 true（索引与语义搜索关闭）：
         * ctx.features.disableFeature('filesystem') 或本应用自身被 ctx.features.disableApplication 禁用
         */
        this._filesystemFeatureDisabled = false;
        this._releaseScanLock = null;
        this._initError = null;
        this._statusPushHooksAttached = false;
        this._indexUpgradeGeneration = 0;
        this._statusTickHandle = null;
        this._pendingConfigChange = null;
        this._configChangeOperation = null;
        this._lastConfigChangeOperation = null;
        this._pendingWorkspaceChange = null;
        this._pendingEmbeddingConfigChange = false;
        this._pendingEmbeddingConfigChangeToken = 0;
        this._initSeq = 0;
        this._probeContinuationSeq = null;
        this._currentWorkspace = Setting.getInstance().getData()?.default_workspace ?? null;
        this._embeddingQueueActive = false;
        this._embeddingQueueScheduled = false;
        this._fullTextQueueActive = false;
        this._fullTextQueueScheduled = false;
        this._pendingSourceControls = new Set();
        this._sourceControlSequence = 0;
    }

    _nextInitSeq() {
        this._initSeq += 1;
        return this._initSeq;
    }

    _normalizeConfig(config) {
        const rawConfig = config && typeof config === 'object' ? config : {};
        const entries = Array.isArray(rawConfig.entries) ? rawConfig.entries : [];
        return {
            ...rawConfig,
            entries: entries.map((entry) => FSEntrySchema.parse(entry))
        };
    }

    _isSameConfig(left, right) {
        if (left === right) return true;
        if (!left || !right) return false;
        return JSON.stringify(this._normalizeConfig(left)) === JSON.stringify(this._normalizeConfig(right));
    }

    _getActiveRoots() {
        return (this._lastConfig?.entries ?? this.config?.entries ?? []).map((entry) => entry.root);
    }

    _registerSourceControlIntent() {
        const token = ++this._sourceControlSequence;
        this._pendingSourceControls.add(token);
        return token;
    }

    _consumeSourceControlIntent(token) {
        this._pendingSourceControls.delete(token);
    }

    _upgradeState() {
        return this.storage?.retrieval?.getRuntimeState?.().upgrade ?? null;
    }

    _getRunnableRoots() {
        if (this._upgradeState()) return [];
        return this._getActiveRoots().filter((root) => this.storage?.scannerState?.roots?.[root]?.paused !== true);
    }

    _hasPendingControlChange() {
        return (
            this.status === 'error' ||
            this._pendingConfigChange !== null ||
            this._pendingWorkspaceChange !== null ||
            this._pendingEmbeddingConfigChange ||
            this._pendingSourceControls.size > 0
        );
    }

    _getVisibleConfigEntries() {
        if (this._readonlyMode) return this.config?.entries ?? [];
        return this._pendingConfigChange?.entries ?? this._lastConfig?.entries ?? this.config?.entries ?? [];
    }

    _findWorkspaceRoot(workspace, roots = this._getActiveRoots()) {
        if (roots.includes(workspace)) return workspace;
        if (typeof workspace !== 'string') return null;
        const workspacePath = resolveDriveRootPath(workspace, process.platform);
        return roots.find((root) => resolveDriveRootPath(root, process.platform) === workspacePath) ?? null;
    }

    _isEmbeddingBusy() {
        return (
            this._fullTextQueueActive ||
            this._fullTextQueueScheduled ||
            (this.storage?.mode === 'full' && (this._embeddingQueueActive || this._embeddingQueueScheduled))
        );
    }

    _getScanIntervalForRoot(root) {
        if (root !== this._findWorkspaceRoot(this._currentWorkspace)) return NORMAL_SCAN_INTERVAL_MS;
        return this._isEmbeddingBusy() ? WORKSPACE_SCAN_INTERVAL_WHILE_EMBEDDING_MS : WORKSPACE_SCAN_INTERVAL_MS;
    }

    _shouldYieldEmbeddingQueue() {
        return this._scanPending || this._hasPendingControlChange();
    }

    _enqueueEmbeddingQueue({ allowPendingControl = false } = {}) {
        const storage = this.storage;
        if (this.status === 'error' || this._readonlyMode) return;
        if (!storage || storage.mode !== 'full') return;
        if (this._getRunnableRoots().length === 0) return;
        if (!allowPendingControl && this._hasPendingControlChange()) return;
        if (this._embeddingQueueScheduled || this._embeddingQueueActive) return;
        this._embeddingQueueScheduled = true;
        this.taskQueue
            .add(async () => {
                if (this.storage !== storage || this.status === 'error' || this._readonlyMode) {
                    this._embeddingQueueScheduled = false;
                    return 0;
                }
                this._embeddingQueueScheduled = false;
                this._embeddingQueueActive = true;
                try {
                    const runnableRoots = this._getRunnableRoots();
                    if (this.storage !== storage || runnableRoots.length === 0) return 0;
                    return await storage.processEmbeddingQueue(() => this._shouldYieldEmbeddingQueue(), {
                        activeRoots: runnableRoots,
                        currentWorkspace: this._findWorkspaceRoot(this._currentWorkspace, runnableRoots)
                    });
                } finally {
                    this._embeddingQueueActive = false;
                }
            })
            .catch((error) => {
                this._embeddingQueueScheduled = false;
                this._embeddingQueueActive = false;
                logger.warn(`[filemgr] embedding queue failed: ${error?.message ?? error}`, error);
                void this._emitStatusChanged('embedding-queue-error');
            });
    }

    _enqueueBuildWork(options = {}) {
        if (this._upgradeState()) return;
        if (this.storage?.getFullTextState?.().available) this._enqueueFullTextQueue(options);
        else this._enqueueEmbeddingQueue(options);
    }

    _enqueueFullTextQueue({ allowPendingControl = false } = {}) {
        const storage = this.storage;
        if (this.status === 'error' || this._readonlyMode || !storage?.getFullTextState?.().available) return;
        if (this._getRunnableRoots().length === 0) return;
        if (!allowPendingControl && this._hasPendingControlChange()) return;
        if (this._fullTextQueueScheduled || this._fullTextQueueActive) return;
        this._fullTextQueueScheduled = true;
        this.taskQueue
            .add(async () => {
                let next = null;
                try {
                    if (this.storage !== storage || this.status === 'error' || this._readonlyMode) return;
                    if (!storage.getFullTextState().available) {
                        next = 'build';
                        return;
                    }
                    const runnableRoots = this._getRunnableRoots();
                    if (runnableRoots.length === 0) return;
                    this._fullTextQueueScheduled = false;
                    this._fullTextQueueActive = true;
                    const result = await storage.processFullTextQueue(() => this._shouldYieldEmbeddingQueue(), {
                        activeRoots: runnableRoots,
                        currentWorkspace: this._findWorkspaceRoot(this._currentWorkspace, runnableRoots)
                    });
                    if (result.outcome === 'completed' || result.outcome === 'stopped') next = 'embedding';
                    else if (result.outcome === 'stale') next = 'build';
                } catch (error) {
                    logger.warn(`[filemgr] full text queue failed: ${error?.message ?? error}`, error);
                    next = 'embedding';
                } finally {
                    this._fullTextQueueScheduled = false;
                    this._fullTextQueueActive = false;
                    if (this.storage === storage) {
                        if (next === 'build') this._enqueueBuildWork();
                        else if (next === 'embedding') this._enqueueEmbeddingQueue();
                    }
                }
            })
            .catch((error) => {
                this._fullTextQueueScheduled = false;
                this._fullTextQueueActive = false;
                logger.warn(`[filemgr] full text queue scheduling failed: ${error?.message ?? error}`, error);
                void this._emitStatusChanged('full-text-queue-error');
            });
    }

    _setStatus(next, reason = next) {
        if (this.status === next) return;
        const prev = this.status;
        this.status = next;
        logger.info(`[filemgr] status: ${prev} -> ${next} (${reason})`);
        void this._emitStatusChanged(`status:${next}`);
    }

    async _emitStatusChanged(reason) {
        // A request may outlive a storage replacement and an entire upgrade on its successor.
        if (reason === 'index-upgrade-started') this._indexUpgradeGeneration++;
        try {
            const periodic = reason === 'tick';
            const previous = this._lastStatusRead;
            if (periodic) {
                const entries = this._getVisibleConfigEntries();
                if (entries.length && entries.every(({ root }) => this.storage?.scannerState?.roots?.[root]?.paused))
                    return;
                if (
                    previous &&
                    previous.context.completeProgress !== false &&
                    Date.now() - previous.generatedAt < 60_000 &&
                    this._isStatusCountsContextCurrent(previous.context, true)
                ) {
                    this.callApp('publishStatusChanged', { reason, snapshot: previous.snapshot });
                    return;
                }
            }
            const snapshot = periodic ? await this._refreshStatus(true) : await this.getFileSystemStatus();
            const context = this._statusCountsContexts?.get(snapshot);
            if (context && !this._isStatusCountsContextCurrent(context)) return;
            this.callApp('publishStatusChanged', { reason, snapshot });
        } catch (error) {
            logger.warn(`[filemgr] emit status changed failed (${reason}): ${error.message}`);
        }
    }

    _ensureStatusPushHooks() {
        if (this._statusPushHooksAttached) return;
        this._statusPushHooksAttached = true;
        this.taskQueue.on('completed', () => {
            void this._emitStatusChanged('task-done');
        });
        this.taskQueue.on('error', () => {
            void this._emitStatusChanged('task-error');
        });
    }

    _startStatusTick(intervalMs = 60_000) {
        if (this._statusTickHandle) return;
        this._statusTickHandle = setInterval(() => {
            if (!this.storage) return;
            void this._emitStatusChanged('tick');
        }, intervalMs);
        this._statusTickHandle.unref?.();
    }

    _clearStatusTick() {
        if (!this._statusTickHandle) return;
        clearInterval(this._statusTickHandle);
        this._statusTickHandle = null;
    }

    async _acquireScanLock() {
        fs.mkdirSync(this.appDataDirectory, { recursive: true });
        const lockPath = path.join(this.appDataDirectory, 'scan.lock');

        // A shell and a GUI may share this directory even on sandboxed platforms.
        // Hosts may select a bounded retry policy; an existing owner is never unlocked here.
        // OpenHarmony 是单实例 + 应用沙箱文件系统：抢锁失败后等待 15 秒没有意义，
        // 直接进入 query mode，与宿主显式注入 retries:0 的语义一致。
        const policy = getHostRuntime().fileScanLock ?? (process.platform === 'openharmony' ? { retries: 0 } : {});
        const MAX_RETRIES = Math.max(0, Math.floor(policy.retries ?? 10));
        const RETRY_DELAY = Math.max(0, policy.retryDelayMs ?? 1500);

        for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
            try {
                // realpath:false: the mutex is the scan.lock.lock dir; scan.lock itself is
                // never pre-created and every instance uses the same absolute path, so
                // proper-lockfile's default realpath (which requires the file to exist) only
                // caused ENOENT. Stale recovery is left to proper-lockfile's built-in stale/update.
                this._releaseScanLock = await lockfile.lock(lockPath, {
                    retries: 0,
                    realpath: false,
                    ...(policy.staleMs === undefined ? {} : { stale: policy.staleMs }),
                    ...(policy.updateMs === undefined ? {} : { update: policy.updateMs })
                });
                if (attempt > 0) {
                    logger.info(`[filemgr] scan lock acquired after ${attempt} retries`);
                }
                return true;
            } catch (error) {
                if (attempt === MAX_RETRIES) {
                    logger.warn(
                        `[filemgr] scan lock unavailable after ${MAX_RETRIES} retries, entering query mode: ${error.message}`
                    );
                    this._releaseScanLock = null;
                    return false;
                }

                logger.info(
                    `[filemgr] scan lock held by another instance, retrying in ${RETRY_DELAY}ms (attempt ${attempt + 1}/${MAX_RETRIES})`
                );
                await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY));
            }
        }

        return false;
    }

    async _stopScanners() {
        for (const scanner of this.scanners.values()) {
            await scanner.stop().catch((err) => {
                logger.error(`[filemgr] stop scanner failed: ${err.message}`);
            });
        }
        this.scanners.clear();
    }

    async _closeStorage() {
        // FSStorage owns current and failed temporary holders. Await their release
        // before discarding it or releasing the scan lock; failure keeps it retryable.
        if (this.storage?.close) await this.storage.close();
        else await this.storage?.storage?.close?.();
        this.storage = null;
    }

    async _releaseScanLockIfHeld(context) {
        if (!this._releaseScanLock) return;
        const releaseScanLock = this._releaseScanLock;
        this._releaseScanLock = null;
        await releaseScanLock().catch((error) => {
            logger.warn(`[filemgr] release scan lock ${context} failed: ${error.message}`);
        });
    }

    async _teardownRuntime(context) {
        await this._stopScanners();
        await this._closeStorage();
        await this._releaseScanLockIfHeld(context);
        this._readonlyMode = false;
        this._setStatus('idle', context);
    }

    async _failRuntime(error, reason) {
        this._initError = error;
        this._initializing = false;
        this._setStatus('error', reason);
        await this._stopScanners();
    }

    _scheduleInitializeContinuation(seq, reason, pendingControl = {}) {
        const configOperation = this._configChangeOperation;
        const completion = this.runSequentially(async () => {
            await this._continueInitializeAfterProbe(seq, reason, pendingControl);
        });
        void completion.catch((error) => {
            if (seq !== this._initSeq) return;
            this._initializing = false;
            this._initError = error;
            logger.error(`[filemgr] initialize continuation queue error: ${error.message}`, error);
            this._setStatus('error', 'init-continuation-failed');
        });
        if (
            seq === this._initSeq &&
            ((configOperation && configOperation.config === this.config) || this._currentRefreshPromise)
        )
            this._trackConfigChange(this.config, completion);
    }

    async _continueInitializeAfterProbe(seq, reason, pendingControl = {}) {
        if (this._probeContinuationSeq !== null && this._probeContinuationSeq !== seq) {
            logger.info(
                `[filemgr] replacing probe continuation oldSeq=${this._probeContinuationSeq}, newSeq=${seq}, reason=${reason}`
            );
        }
        this._probeContinuationSeq = seq;
        try {
            if (!this.storage || seq !== this._initSeq || this._readonlyMode || this.status === 'error') return;
            await this._finishConfigChange(seq, reason);
        } catch (error) {
            if (seq !== this._initSeq) return;
            if (this._initializationAttempt?.storage === this.storage) this._initializationAttempt.failure = error;
            logger.error(`[filemgr] initialize continuation error: ${error.message}`, error);
            if (this.status === 'initializing') await this._failRuntime(error, 'init-continuation-failed');
        } finally {
            if (seq === this._initSeq) {
                this._initializing = false;
                if (pendingControl.embeddingConfigToken === this._pendingEmbeddingConfigChangeToken)
                    this._pendingEmbeddingConfigChange = false;
            }
            if (this._probeContinuationSeq === seq) this._probeContinuationSeq = null;
        }
    }

    async initialize() {
        // 插件通过 ctx.features.disableFeature('filesystem') 禁用 AI 文件系统时，
        // 跳过索引/嵌入初始化，仅保持 worker 存活以服务 @ 添加文件等纯文件搜索
        if (this._filesystemFeatureDisabled) {
            this._initializing = false;
            this._initError = null;
            this._setStatus('disabled', 'initialize-skipped-feature-disabled');
            return;
        }
        const attempt = { storage: null, failure: null };
        this._initializationAttempt = attempt;
        this.config = this._normalizeConfig(this.config);
        this._ensureStatusPushHooks();
        this._startStatusTick();
        this._initializing = true;
        this._initError = null;
        this._setStatus('initializing', 'initialize');
        let continuationScheduled = false;
        return this.runSequentially(async () => {
            if (this._initializationAttempt !== attempt) return;
            try {
                const seq = this._nextInitSeq();
                this._initializing = true;
                if (this.storage || this._releaseScanLock || this.scanners.size > 0) {
                    logger.warn('[filemgr] initialize called while worker is active; recycling previous runtime state');
                    await this._teardownRuntime('before reinitialize');
                }
                this._initError = null;
                this._setStatus('initializing', 'initialize');

                setArkdataDatabaseKit(new WorkerDatabaseKitProxy(this));
                this.storage = new FSStorage(this.appDataDirectory);
                attempt.storage = this.storage;
                this.storage.onStateChanged = (reason = 'storage-state') => {
                    void this._emitStatusChanged(reason);
                };

                if (!(await this._acquireScanLock())) {
                    this._readonlyMode = true;
                    await this.storage.initializeReadonly();
                    this._lastConfig = this.config;
                    this._setStatus('readonly', 'scan-lock-unavailable');
                    return;
                }

                this._readonlyMode = false;
                await this.storage.initialize({ syncEmbedding: false });
                this._lastConfig = null;
                void this._emitStatusChanged('storage-initialized');

                continuationScheduled = true;
                this._scheduleInitializeContinuation(seq, 'initialize');
            } catch (error) {
                attempt.failure = error;
                this._initializing = false;
                await this._teardownRuntime('after initialize error').catch((cleanupError) => {
                    logger.warn(`[filemgr] initialize cleanup failed: ${cleanupError.message}`);
                });
                logger.error(`[filemgr] initialize error: ${error.message}`, error);
                await this._failRuntime(error, 'init-failed');
            } finally {
                if (!continuationScheduled) {
                    this._initializing = false;
                }
            }
        });
    }

    async finalize() {
        await this.runSequentially(async () => {
            this._initializationAttempt = null;
            this._lastConfigChangeOperation = null;
            this._nextInitSeq();
            this._initializing = false;
            this._clearStatusTick();
            await this._teardownRuntime('on finalize');
        }).catch((error) => {
            logger.error(`[filemgr] finalize error: ${error.message}`, error);
            throw error;
        });
    }

    /**
     * @param {object[]} filesystems
     */
    async _startScanners(filesystems, { isCurrent = () => true } = {}) {
        if (!FILEMGR_SCANNING_ENABLED) {
            logger.info('[filemgr] scanning disabled — skip starting scanners');
            return;
        }
        const seen = new Set();
        const deduped = filesystems.filter((entry) => {
            if (seen.has(entry.root)) {
                logger.warn(`[filemgr] duplicate root ignored: ${entry.root}`);
                return false;
            }
            seen.add(entry.root);
            return true;
        });
        for (const fsEntry of deduped) {
            if (!isCurrent()) return;
            await this._startScanner(fsEntry, deduped, { allowPendingControl: true });
        }
    }

    async _startScanner(fsEntry, filesystems, { allowPaused = false, allowPendingControl = false } = {}) {
        if (this._upgradeState()) return null;
        if (this.status === 'error' || this._readonlyMode || !this.storage) return null;
        const root = fsEntry.root;
        const state = this.storage?.scannerState?.roots?.[root];
        const existing = this.scanners.get(root);
        if (!state || (state.paused && !allowPaused)) {
            if (existing) {
                await existing.stop().catch(() => {});
                if (this.scanners.get(root) === existing) this.scanners.delete(root);
            }
            return null;
        }
        if (existing?.isRunning()) {
            if (!existing.requestImmediateScan(this.taskQueue, { allowPendingControl }))
                throw new Error(`scanner did not accept work for ${root}`);
            return existing;
        }
        if (existing) {
            await existing.stop().catch(() => {});
            if (this.scanners.get(root) === existing) this.scanners.delete(root);
        }
        const scanner = new FSScanner(fsEntry, this.storage, root, state, {
            onRebuildRequired: (reason) => this._rebuildAndRestart(reason),
            workerRef: this,
            getActiveRoots: () => this._getActiveRoots(),
            getScanInterval: (scannerRoot) => this._getScanIntervalForRoot(scannerRoot),
            shouldYield: () => this._hasPendingControlChange()
        });
        this.scanners.set(root, scanner);
        try {
            if (!(await scanner.start(this.taskQueue, { allowPendingControl })))
                throw new Error(`scanner did not accept work for ${root}`);
            return scanner;
        } catch (error) {
            await scanner.stop().catch(() => {});
            if (this.scanners.get(root) === scanner) this.scanners.delete(root);
            throw error;
        }
    }

    _scheduleRunnableWork({ allowPendingControl = false } = {}) {
        if (this.status === 'error' || this._readonlyMode) return;
        const runnableRoots = new Set(this._getRunnableRoots());
        for (const [root, scanner] of this.scanners) {
            if (runnableRoots.has(root)) {
                scanner.requestImmediateScan(this.taskQueue, { allowPendingControl });
            }
        }
        this._enqueueBuildWork({ allowPendingControl });
    }

    async _restartScanners({ isCurrent = () => true } = {}) {
        if (this.status === 'error' || this._readonlyMode || !this.storage || !isCurrent()) return;
        this._setStatus('initializing', 'restart-scanners');
        for (const scanner of this.scanners.values()) {
            await scanner.stop().catch((err) => {
                logger.error(`[filemgr] stop scanner failed: ${err.message}`);
            });
            if (!isCurrent()) return;
        }
        this.scanners.clear();

        const filesystems = this.config?.entries;
        if (!filesystems || filesystems.length === 0) {
            await this.storage.removeOrphanedItems();
            this._setStatus('idle', 'no-roots');
            return;
        }

        await this._startScanners(filesystems, { isCurrent });
        if (!isCurrent()) return;
        this._setStatus('running', 'scanners-restarted');
    }

    /**
     * Returns a Promise (from runSequentially) so callers can optionally await.
     * - onRebuildRequired callback: does NOT await (fire-and-forget, avoids PQueue deadlock)
     * - resetFileSystemStorage: DOES await (entry.js needs to wait for completion)
     *
     * Dedup: _rebuildQueued flag stays true for the ENTIRE rebuild execution,
     * preventing overlapping triggers from multiple scanners.
     */
    _rebuildAndRestart(reason) {
        if (this._upgradeState()) return Promise.resolve();
        if (this._readonlyMode) {
            logger.warn(`[filemgr] readonly mode, skip rebuild: ${reason}`);
            return Promise.resolve();
        }
        if (this._rebuildQueued) return this._currentRebuildPromise ?? Promise.resolve();
        if (reason !== 'manual_reset' && (this.status === 'error' || !this.storage))
            return Promise.reject(this._initError ?? new Error(WARNINGS.DEFERRED));
        const requestedStorage = this.storage;
        const requestedSeq = this._initSeq;
        this._rebuildQueued = true;
        const completion = this.runSequentially(async () => {
            // A queued automatic request cannot resurrect a finalized or replaced owner.
            if (this._readonlyMode) throw new Error(WARNINGS.READONLY_MODE);
            if (this.storage !== requestedStorage || (!requestedStorage && requestedSeq !== this._initSeq))
                throw new Error(WARNINGS.DEFERRED);
            if (reason !== 'manual_reset' && (this.status === 'error' || !this.storage))
                throw this._initError ?? new Error(WARNINGS.DEFERRED);
            const previousStatus = this.status;
            const previousConnection = this.storage?.storage;
            let storage = this.storage;
            this._initializationAttempt = null;
            this._nextInitSeq();
            this._initializing = false;
            this._initError = null;
            this._setStatus('initializing', 'rebuild');
            try {
                await this._stopScanners();
                if (!this._releaseScanLock && !(await this._acquireScanLock()))
                    throw Object.assign(new Error(`EBUSY: ${path.join(this.appDataDirectory, 'scan.lock')}`), {
                        code: 'EBUSY'
                    });
                if (!storage) {
                    setArkdataDatabaseKit(new WorkerDatabaseKitProxy(this));
                    storage = new FSStorage(this.appDataDirectory);
                    storage.onStateChanged = (change = 'storage-state') => {
                        void this._emitStatusChanged(change);
                    };
                    this.storage = storage;
                }
                if (this._upgradeState()) return;
                await storage.rebuildAll(reason);
                this._lastConfig = null;
                // Apply pending successors directly in this serial slot; never await a task behind ourselves.
                for (;;) {
                    const seq = this._initSeq;
                    await this._finishConfigChange(seq, 'rebuild');
                    if (this.storage !== storage || this._readonlyMode) throw new Error(WARNINGS.DEFERRED);
                    if (this.status === 'error') throw this._initError ?? new Error(WARNINGS.DEFERRED);
                    if (
                        seq === this._initSeq &&
                        this._isSameConfig(this._lastConfig, this.config) &&
                        !this._pendingConfigChange &&
                        !this._pendingEmbeddingConfigChange
                    )
                        break;
                }
                this._initError = null;
            } catch (error) {
                const healthy =
                    previousStatus !== 'error' &&
                    previousStatus !== 'initializing' &&
                    storage === requestedStorage &&
                    this.storage === storage &&
                    previousConnection &&
                    storage.storage === previousConnection &&
                    !storage.isDeferred();
                if (healthy) {
                    try {
                        await this._restartScanners();
                    } catch (cleanupError) {
                        logger.error(
                            `[filemgr] scanner recovery after rebuild failed: ${cleanupError.message}`,
                            cleanupError
                        );
                        await this._failRuntime(error, 'rebuild-failed');
                    }
                } else if (this.storage === storage) await this._failRuntime(error, 'rebuild-failed');
                throw error;
            }
        });
        const shared = completion.finally(() => {
            if (this._currentRebuildPromise === shared) {
                this._rebuildQueued = false;
                this._currentRebuildPromise = null;
            }
        });
        this._currentRebuildPromise = shared;
        return shared;
    }

    _trackConfigChange(config, promise) {
        const operation = { config, promise };
        this._configChangeOperation = operation;
        // Refresh must still observe a successor that settled before its waiter resumed.
        this._lastConfigChangeOperation = operation;
        const release = () => {
            if (this._configChangeOperation === operation) this._configChangeOperation = null;
        };
        void promise.then(release, release);
        return operation;
    }

    /**
     * 特性门控入口：主进程维护禁用状态，由 worker 线程统一转发（启动时 workerData 注入、
     * 运行时经 __updateDisabledFeatures 同步）。
     * `filesystem` 特性被禁用，或本应用自身被 ctx.features.disableApplication 禁用时，
     * 停止全部扫描器并释放索引存储（进入 disabled 状态）；重新启用时回到 initialize() 重建索引。
     * @param {string[]} disabledFeatures - 当前被禁用的特性 id 列表
     * @param {string[]} [disabledApplications] - 当前被禁用的应用 bundleName 列表
     */
    async setDisabledFeatures(disabledFeatures, disabledApplications) {
        const features = Array.isArray(disabledFeatures) ? disabledFeatures : [];
        const applications = Array.isArray(disabledApplications) ? disabledApplications : [];
        const disabled = features.includes('filesystem') || applications.includes(this.bundleName);
        if (disabled === this._filesystemFeatureDisabled) return;
        this._filesystemFeatureDisabled = disabled;
        if (disabled) {
            await this.runSequentially(async () => {
                await this._teardownRuntime('filesystem feature disabled');
                this._setStatus('disabled', 'feature-disabled');
            });
        } else {
            await this.initialize();
        }
    }

    async applicationConfigChanged(config) {
        const normalizedConfig = this._normalizeConfig(config);
        return this._trackConfigChange(normalizedConfig, this._applyConfigChange(normalizedConfig)).promise;
    }

    async _applyConfigChange(normalizedConfig) {
        await super.applicationConfigChanged(normalizedConfig);

        this._currentWorkspace = Setting.getInstance().getData()?.default_workspace ?? null;
        if (this._readonlyMode) return;

        if (!this._initializing && (!this.storage || this.status === 'error')) {
            this._pendingConfigChange = null;
            return;
        }

        const seq = this._nextInitSeq();
        const myConfig = normalizedConfig;
        this._pendingConfigChange = myConfig;

        if (this._initializing) {
            this._scheduleInitializeContinuation(seq, 'config-changed');
            return;
        }

        if (!this.storage || this.status === 'error') {
            if (this._pendingConfigChange === myConfig) {
                this._pendingConfigChange = null;
            }
            return;
        }

        await this.runSequentially(async () => {
            if (this.status === 'error' || this._readonlyMode || !this.storage) {
                if (this._pendingConfigChange === myConfig) this._pendingConfigChange = null;
                return;
            }
            if (seq !== this._initSeq || this._pendingConfigChange !== myConfig) return;
            await this._finishConfigChange(seq, 'filemgr config changed');
        });
    }

    async _finishConfigChange(seq, reason, forceProbe = false) {
        const storage = this.storage;
        const currentConfig = this.config;
        const target = this._normalizeConfig(currentConfig);
        const pendingConfig = this._pendingConfigChange;
        const embeddingToken = this._pendingEmbeddingConfigChange ? this._pendingEmbeddingConfigChangeToken : null;
        const ownsAttempt = () =>
            seq === this._initSeq && this.storage === storage && this.config === currentConfig && !this._readonlyMode;
        const isCurrent = () => ownsAttempt() && this.status !== 'error';
        const release = () => {
            if (!ownsAttempt()) return;
            if (this._pendingConfigChange === pendingConfig) this._pendingConfigChange = null;
            if (embeddingToken !== null && embeddingToken === this._pendingEmbeddingConfigChangeToken)
                this._pendingEmbeddingConfigChange = false;
        };
        if (!storage || !isCurrent()) {
            release();
            return;
        }
        const previousConnection = storage.storage;
        const previousConfig = this._lastConfig;
        const oldRoots = new Set([
            ...(previousConfig?.entries ?? []).map((entry) => entry.root),
            ...this.scanners.keys(),
            ...Object.keys(storage.scannerState.roots)
        ]);
        const allowed = new Map(target.entries.map((entry) => [entry.root, entry]));
        const healthy = [];
        this._lastConfig = null;
        let modeReady = false;
        try {
            for (const [root, scanner] of this.scanners) {
                if (allowed.has(root) && JSON.stringify(scanner.entry) === JSON.stringify(allowed.get(root))) {
                    if (scanner.isRunning()) healthy.push(root);
                    continue;
                }
                await scanner
                    .stop()
                    .catch((error) => logger.error(`[filemgr] stop scanner ${root}: ${error.message}`, error));
                if (this.scanners.get(root) === scanner) this.scanners.delete(root);
                if (!isCurrent()) return;
            }
            const previousMode = storage.mode;
            await storage.retrieval.prepare({
                context: { ...target, isCurrent },
                reason,
                role: 'write',
                startup: true,
                forceProbe: forceProbe || embeddingToken !== null
            });
            if (!isCurrent()) return;
            if (this._upgradeState()) {
                this._setStatus('running', 'upgrade-wait');
                return;
            }
            modeReady = true;
            // Startup has no running scanners yet; persisted configured roots still provide recovery ownership.
            if (this._initializing)
                for (const root of allowed.keys())
                    if (storage.scannerState.roots[root] && !healthy.includes(root)) healthy.push(root);
            if (storage.mode !== previousMode) void this._emitStatusChanged('mode');
            else if (embeddingToken !== null) void this._emitStatusChanged('embedding-config');
            await this._detachRemovedRoots(previousConfig, target, { storage, isCurrent, roots: oldRoots });
            if (!isCurrent()) return;
            const missing = {};
            for (const root of allowed.keys())
                if (!storage.scannerState.roots[root])
                    missing[root] = {
                        last_full_scan: 0,
                        last_scan_at: null,
                        total_files: 0,
                        last_file_count: 0,
                        paused: false
                    };
            if (Object.keys(missing).length > 0) {
                await storage._writeScannerStateSnapshot(
                    { ...storage.scannerState, roots: { ...storage.scannerState.roots, ...missing } },
                    () => {
                        Object.assign(storage.scannerState.roots, missing);
                    }
                );
                if (!isCurrent()) return;
            }
            await storage.pruneUnownedUnavailableRoots(target.entries);
            if (!isCurrent()) return;
            release();
            await this._restartScanners({ isCurrent });
            if (!isCurrent()) return;
            this._lastConfig = target;
            this._enqueueBuildWork();
        } catch (error) {
            if (
                this.storage === storage &&
                !this._readonlyMode &&
                (storage.isDeferred() || (!modeReady && storage.storage !== previousConnection))
            )
                await this._failRuntime(error, 'config-storage-failed');
            if (isCurrent()) {
                release();
                for (const root of healthy) {
                    if (!isCurrent()) break;
                    if (!storage.scannerState.roots[root]?.paused) {
                        try {
                            await this._startScanner(allowed.get(root), target.entries, { allowPendingControl: true });
                        } catch (recoveryError) {
                            logger.error(
                                `[filemgr] healthy scanner recovery ${root}: ${recoveryError.message}`,
                                recoveryError
                            );
                        }
                    }
                }
                if (isCurrent() && modeReady)
                    this._setStatus(
                        [...this.scanners.values()].some((scanner) => scanner.isRunning()) ? 'running' : 'idle',
                        'config-failed'
                    );
            }
            throw error;
        } finally {
            release();
        }
    }

    async reconcileConfig(config) {
        const latestConfig = this._normalizeConfig(config);
        let operation = this._configChangeOperation;
        let reconciled = false;
        if (!operation || operation.config !== this.config || !this._isSameConfig(operation.config, latestConfig)) {
            if (
                !operation &&
                !this._pendingConfigChange &&
                this._isSameConfig(this._lastConfig, latestConfig) &&
                this._isSameConfig(this.config, latestConfig)
            ) {
                return { status: 'ok', reconciled: false };
            }
            operation = this._trackConfigChange(latestConfig, this._applyConfigChange(latestConfig));
            reconciled = true;
        }

        const requestedConfig = operation.config;
        // Observe outside the serial queue. Initialization/embedding may take over the
        // same config object; an equal but newer config (including ABA) is a different operation.
        for (;;) {
            let failure;
            try {
                await operation.promise;
            } catch (error) {
                failure = error;
            }
            const successor = this._configChangeOperation;
            if (successor && successor !== operation && successor.config === requestedConfig) {
                operation = successor;
                continue;
            }
            if (failure) throw failure;
            if (
                this.config !== requestedConfig ||
                (!this._readonlyMode && !this._isSameConfig(this._lastConfig, requestedConfig))
            ) {
                return { status: 'error', message: 'FileMgr configuration was superseded or could not be applied.' };
            }
            return { status: 'ok', reconciled };
        }
    }

    async embeddingConfigChanged() {
        this._currentWorkspace = Setting.getInstance().getData()?.default_workspace ?? null;
        if (this._readonlyMode) return { status: 'ok', data: await this._getSourceControlSnapshot() };
        if (!this._initializing && (!this.storage || this.status === 'error'))
            return { status: 'ok', data: await this._getSourceControlSnapshot() };

        const seq = this._nextInitSeq();
        const configOperation = this._configChangeOperation;
        const token = ++this._pendingEmbeddingConfigChangeToken;
        this._pendingEmbeddingConfigChange = true;
        const clearPendingEmbeddingConfig = () => {
            if (
                token === this._pendingEmbeddingConfigChangeToken &&
                (seq === this._initSeq || this.status === 'error' || this._readonlyMode || !this.storage)
            ) {
                this._pendingEmbeddingConfigChange = false;
            }
        };

        if (this._initializing) {
            this._scheduleInitializeContinuation(seq, 'embedding config changed', { embeddingConfigToken: token });
            return { status: 'ok', data: await this._getSourceControlSnapshot() };
        }

        if (!this.storage || this.status === 'error') {
            clearPendingEmbeddingConfig();
            return { status: 'ok', data: await this._getSourceControlSnapshot() };
        }

        const completion = this.runSequentially(async () => {
            try {
                if (seq !== this._initSeq || token !== this._pendingEmbeddingConfigChangeToken) return;
                if (this.status === 'error' || this._readonlyMode || !this.storage) return;
                const target = this.config;
                if (this._pendingConfigChange || !this._isSameConfig(this._lastConfig, target)) {
                    await this._finishConfigChange(seq, 'embedding config changed');
                    return;
                }
                const storage = this.storage;
                if (!storage) return;
                const previousMode = storage.mode;
                const previousConnection = storage.storage;
                try {
                    await storage.retrieval.prepare({
                        context: {
                            ...target,
                            isCurrent: () =>
                                seq === this._initSeq &&
                                this.storage === storage &&
                                !this._readonlyMode &&
                                this.status !== 'error'
                        },
                        reason: 'embedding config changed',
                        role: 'write',
                        startup: true,
                        forceProbe: true
                    });
                } catch (error) {
                    if (this.storage === storage && (storage.isDeferred() || storage.storage !== previousConnection))
                        await this._failRuntime(error, 'embedding-storage-failed');
                    throw error;
                }
                if (seq !== this._initSeq || this.storage !== storage) return;
                // 即使模式未变（如已是 base-only，仅默认嵌入模型被清空），告警/状态上下文也会变化，
                // 必须推送新快照，否则界面会继续显示旧的模式与告警。
                void this._emitStatusChanged(storage.mode !== previousMode ? 'mode' : 'embedding-config');
                clearPendingEmbeddingConfig();
                for (const scanner of this.scanners.values())
                    scanner.requestImmediateScan?.(this.taskQueue, { allowPendingControl: true });
            } finally {
                clearPendingEmbeddingConfig();
            }
        });
        if ((configOperation && configOperation.config === this.config) || this._currentRefreshPromise)
            this._trackConfigChange(this.config, completion);
        await completion;

        return { status: 'ok', data: await this._getSourceControlSnapshot() };
    }

    async _detachRemovedRoots(oldConfig, config, { storage = this.storage, isCurrent = () => true, roots } = {}) {
        const oldRoots =
            roots ??
            new Set([
                ...(oldConfig?.entries ?? []).map((entry) => entry.root),
                ...this.scanners.keys(),
                ...Object.keys(storage?.scannerState?.roots ?? {})
            ]);
        const newRoots = new Set((config?.entries ?? []).map((entry) => entry.root));
        for (const removed of oldRoots) {
            if (!isCurrent()) return oldRoots;
            if (!newRoots.has(removed)) await storage.detachRootForConfigChange(removed, config?.entries ?? []);
            if (!isCurrent()) return oldRoots;
        }
        if (oldRoots.size && !newRoots.size && isCurrent()) await storage.removeLegacyRecoveryBackups?.();
        return oldRoots;
    }

    async _reconcileScannerStateRoots(entries) {
        const activeRoots = new Set((entries ?? []).map((entry) => entry.root));
        const stateRoots = Object.keys(this.storage?.scannerState?.roots ?? {});

        for (const root of stateRoots) {
            if (!activeRoots.has(root)) {
                await this.storage.detachRootForConfigChange(root, entries ?? []);
            }
        }
    }

    // ── Worker API methods ──────────────────────────────────────────

    _getEffectiveStatus() {
        return this._readonlyMode ? 'readonly' : this.status;
    }

    _computeMode(status = this._getEffectiveStatus()) {
        if (status !== 'running' && status !== 'readonly') return null;
        return this.storage?.mode ?? null;
    }

    _buildAlerts(status = this._getEffectiveStatus(), mode = this._computeMode(status), storageStatus = null) {
        if (status === 'error') {
            return [
                {
                    code: 'worker_init_failed',
                    data: { reason: this._initError?.message ?? 'unknown error' }
                }
            ];
        }

        const upgrade = this._upgradeState();
        if (upgrade) {
            const data =
                upgrade.kind === 'space'
                    ? {
                          required: (upgrade.requiredBytes / 1024 ** 3).toFixed(2),
                          available: (upgrade.availableBytes / 1024 ** 3).toFixed(2),
                          gb: Math.max(
                              0,
                              Math.ceil(((upgrade.requiredBytes - upgrade.availableBytes) / 1024 ** 3) * 100) / 100
                          )
                      }
                    : {};
            const code = 'upgrade_' + upgrade.kind + (upgrade.blockedBy ? '_' + upgrade.blockedBy : '');
            return [{ code, data }];
        }
        const entries = this._getVisibleConfigEntries();
        const recoveryAlert =
            this.storage?.fullTextRecoveryAlert ?? this.storage?.retrieval?.getRuntimeState?.().recoveryAlert;
        if (recoveryAlert) return [recoveryAlert];
        if (status === 'idle') {
            return entries.length === 0 ? [{ code: 'no_roots' }] : [];
        }

        const runtime = this.storage?.retrieval?.getRuntimeState?.();
        if (runtime?.closingMaintenance) return [{ code: 'finishing_maintenance' }];
        if (status === 'initializing') return [];
        if (mode === 'full') {
            const bytes = runtime?.writeShortfallBytes || runtime?.maintenanceShortfallBytes;
            if (bytes > 0)
                return [
                    {
                        code: runtime.writeShortfallBytes ? 'write_disk_full' : 'maintenance_disk_full',
                        data: { gb: Math.ceil((bytes / 1024 ** 3) * 100) / 100 }
                    }
                ];
        }

        if ((status === 'running' || status === 'readonly') && mode === 'base-only') {
            return [{ code: this.storage.retrieval.getRuntimeState().baseOnlyAlert }];
        }

        if (
            (status === 'running' || status === 'readonly') &&
            mode === 'full' &&
            storageStatus?.semantic_write_state?.vector?.acceptingWrites === false
        ) {
            return [{ code: 'semantic_capacity_limited' }];
        }

        return [];
    }

    _getEffectiveUnavailableRoots() {
        const unavailable = this.storage?.scannerState?.unavailable_roots ?? {};
        if (!this._readonlyMode) return unavailable;
        const configured = new Set(this._getVisibleConfigEntries().map((entry) => entry.root));
        return Object.fromEntries(
            Object.entries(unavailable).filter(
                ([root]) => configured.has(root) || this.storage?.scannerState?.roots?.[root]
            )
        );
    }

    _deriveSourceState(root, counts, mode) {
        if (this.storage?.scannerState?.roots?.[root]?.paused === true) return 'paused';
        if (this._getEffectiveUnavailableRoots()[root]) return 'unavailable';
        if (this.storage?.scannerState?.roots?.[root]?.metadata_write_pending === true) return 'pending';
        if (counts.total_files === 0) return counts.last_scan_at === null ? 'pending' : 'completed';
        if (
            counts.full_text?.pending > 0 &&
            !['unsupported', 'open_failed', 'tokenizer_unavailable'].includes(this.storage?.getFullTextState?.().reason)
        )
            return 'scanning';
        if (mode === 'full') return counts.pending_count > 0 ? 'scanning' : 'completed';
        if (mode === 'base-only') return counts.last_scan_at === null ? 'pending' : 'completed';
        return 'pending';
    }

    _getDefaultWorkspace() {
        try {
            return Setting.getInstance().getData().default_workspace ?? null;
        } catch {
            return null;
        }
    }

    _buildLightweightStatusSnapshot({ status, platform, isOpenHarmony, homePath }) {
        const entries = this._getVisibleConfigEntries();
        const defaultWorkspace = this._getDefaultWorkspace();
        const workspaceRoot = this._findWorkspaceRoot(
            defaultWorkspace,
            entries.map((entry) => entry.root)
        );
        const sources = entries.map((entry) => {
            const rootState = this.storage?.scannerState?.roots?.[entry.root];
            const paused = rootState?.paused === true;
            return {
                root: entry.root,
                entry,
                paused,
                metadata_write_pending: rootState?.metadata_write_pending === true,
                state: paused ? 'paused' : this._getEffectiveUnavailableRoots()[entry.root] ? 'unavailable' : 'pending',
                last_scan_at: rootState?.last_scan_at ?? null,
                total_files: rootState?.total_files ?? 0,
                embedded_count: 0,
                pending_count: 0,
                failed_count: rootState?.last_failed_count ?? 0,
                is_workspace: entry.root === workspaceRoot
            };
        });

        return {
            status,
            mode: null,
            default_workspace: defaultWorkspace,
            upgrade: this._upgradeState(),
            alerts: this._buildAlerts(status, null),
            sources,
            totals: null,
            last_rebuild_event: this.storage?.scannerState?.last_rebuild_event ?? null,
            scanners: [],
            storage: null,
            isDeferred: this.storage?.isDeferred?.() ?? false,
            deferredReason: this.storage?.deferredReason ?? null,
            probe_error: this.storage?.retrieval?.getRuntimeState().probeError ?? null,
            unavailable_roots: this._getEffectiveUnavailableRoots(),
            readonly: this._readonlyMode ?? false,
            platform,
            is_openharmony: isOpenHarmony,
            home_path: homePath
        };
    }

    _captureStatusCountsContext() {
        const entries = this._getVisibleConfigEntries();
        return {
            owner: this.storage,
            holder: this.storage?.storage,
            readable: this.storage?.isStatusReadAvailable?.(),
            seq: this._initSeq,
            status: this._getEffectiveStatus(),
            mode: this._computeMode(this._getEffectiveStatus()),
            readonly: this._readonlyMode,
            entries,
            entriesKey: JSON.stringify(entries),
            pausedKey: JSON.stringify(
                entries.map(({ root }) => Boolean(this.storage?.scannerState?.roots?.[root]?.paused))
            ),
            progressVersion:
                this.storage?.isStatusReadAvailable?.() === false
                    ? null
                    : this.storage?.capturePerRootCountsSnapshot?.(entries.map(({ root }) => root))
        };
    }

    _isStatusCountsContextCurrent(context, checkProgress = process.platform === 'openharmony') {
        return (
            this.storage === context.owner &&
            this.storage?.storage === context.holder &&
            this.storage?.isStatusReadAvailable?.() === context.readable &&
            this._initSeq === context.seq &&
            this._getEffectiveStatus() === context.status &&
            this._computeMode(context.status) === context.mode &&
            this._readonlyMode === context.readonly &&
            JSON.stringify(this._getVisibleConfigEntries()) === context.entriesKey &&
            JSON.stringify(
                context.entries.map(({ root }) => Boolean(this.storage?.scannerState?.roots?.[root]?.paused))
            ) === context.pausedKey &&
            (!checkProgress ||
                !context.progressVersion ||
                this.storage.isPerRootCountsSnapshotCurrent(context.progressVersion))
        );
    }

    async getFileSystemStatus() {
        return this._refreshStatus(false);
    }

    async _refreshStatus(periodic) {
        const sequence = (this._statusReadSequence = (this._statusReadSequence ?? 0) + 1);
        for (let attempt = 0; attempt < 2; attempt++) {
            const context = this._captureStatusCountsContext();
            try {
                const snapshot = await this._readFileSystemStatus(context, periodic);
                if (!this._isStatusCountsContextCurrent(context)) throw new PerRootCountsInvalidatedError();
                this._statusCountsContexts ??= new WeakMap();
                this._statusCountsContexts.set(snapshot, context);
                if (sequence > (this._lastStatusRead?.sequence ?? 0))
                    this._lastStatusRead = { snapshot, context, sequence, generatedAt: Date.now() };
                return snapshot;
            } catch (error) {
                const failure = this._isStatusCountsContextCurrent(context)
                    ? error
                    : new PerRootCountsInvalidatedError();
                if (!(failure instanceof PerRootCountsInvalidatedError) || attempt === 1) throw failure;
            }
        }
    }

    async _readFileSystemStatus(context = null, periodic = false) {
        const owner = context ? context.owner : this.storage;
        const status = context ? context.status : this._getEffectiveStatus();
        const mode = this._computeMode(status);

        const platform = process.platform;
        const isOpenHarmony = platform === 'openharmony';
        const homePath = getHomeDir();

        if ((status !== 'running' && status !== 'readonly') || owner?.isStatusReadAvailable?.() === false) {
            return this._buildLightweightStatusSnapshot({ status, platform, isOpenHarmony, homePath });
        }

        const storageStatus = owner ? await owner.getStatus() : null;
        if (context && !this._isStatusCountsContextCurrent(context)) throw new PerRootCountsInvalidatedError();

        // A deferred or closing store still exposes scanner state.
        if (!owner || !storageStatus) {
            return this._buildLightweightStatusSnapshot({ status, platform, isOpenHarmony, homePath });
        }
        const entries = context ? context.entries : this._getVisibleConfigEntries();
        const roots = entries.map((entry) => entry.root);
        const previous = this._lastStatusRead?.context;
        const perRootCounts = new Map();
        if (periodic && previous?.owner === owner && previous.holder === context.holder && previous.countsByRoot) {
            for (const [root, version] of previous.progressVersion?.contexts ?? []) {
                if (
                    owner.scannerState.roots[root]?.paused &&
                    previous.countsByRoot.has(root) &&
                    owner.isPerRootCountsContextCurrent(root, version)
                ) {
                    perRootCounts.set(root, previous.countsByRoot.get(root));
                }
            }
        }
        const missing = roots.filter((root) => !perRootCounts.has(root));
        if (missing.length) {
            for (const [root, counts] of await owner.getPerRootCounts(missing)) perRootCounts.set(root, counts);
        }
        if (context) {
            context.countsByRoot = isOpenHarmony
                ? new Map([...perRootCounts].filter(([, counts]) => !counts.estimated))
                : perRootCounts;
            context.completeProgress = context.countsByRoot.size === perRootCounts.size;
        }
        const defaultWorkspace = this._getDefaultWorkspace();
        const workspaceRoot = this._findWorkspaceRoot(
            defaultWorkspace,
            entries.map((entry) => entry.root)
        );
        const scannerList = [...this.scanners.values()].map((scanner) => ({
            entry: scanner.entry,
            root: scanner.root,
            lastFullScan: scanner.state.last_full_scan,
            totalFiles: scanner.state.total_files,
            isRunning: scanner.isRunning(),
            recentFailures: scanner._recentFailures ?? []
        }));

        const sources = entries.map((entry) => {
            const rootState = owner?.scannerState?.roots?.[entry.root];
            const counts = perRootCounts.get(entry.root) ?? {
                total_files: 0,
                embedded_count: 0,
                pending_count: 0,
                failed_count: 0,
                last_scan_at: null
            };
            return {
                root: entry.root,
                entry,
                paused: rootState?.paused === true,
                metadata_write_pending: rootState?.metadata_write_pending === true,
                state: this._deriveSourceState(entry.root, counts, mode),
                last_scan_at: counts.last_scan_at,
                total_files: counts.total_files,
                embedded_count: counts.embedded_count,
                pending_count: counts.pending_count,
                failed_count: counts.failed_count ?? 0,
                ...(counts.full_text
                    ? {
                          full_text: {
                              total: counts.total_files,
                              done: counts.full_text.done,
                              pending: counts.full_text.pending,
                              failed: counts.full_text.failed,
                              excluded: Math.max(0, counts.total_files - counts.full_text.indexable)
                          }
                      }
                    : {}),
                is_workspace: entry.root === workspaceRoot
            };
        });

        const totals =
            mode === null
                ? null
                : {
                      total_files: sources.reduce((sum, source) => sum + source.total_files, 0),
                      embedded_count: sources.reduce((sum, source) => sum + source.embedded_count, 0),
                      pending_count: sources.reduce((sum, source) => sum + source.pending_count, 0),
                      last_embedding_task_at: owner.scannerState.last_embedding_task_at
                  };
        return {
            status,
            mode,
            default_workspace: defaultWorkspace,
            upgrade: this._upgradeState(),
            alerts: this._buildAlerts(status, mode, storageStatus),
            sources,
            totals,
            full_text: {
                ...(owner.getFullTextState?.() ?? { available: false }),
                done: sources.reduce((sum, source) => sum + (source.full_text?.done ?? 0), 0),
                pending: sources.reduce((sum, source) => sum + (source.full_text?.pending ?? 0), 0),
                failed: sources.reduce((sum, source) => sum + (source.full_text?.failed ?? 0), 0)
            },
            last_rebuild_event: owner.scannerState.last_rebuild_event,
            scanners: scannerList,
            storage: storageStatus,
            isDeferred: owner.isDeferred(),
            deferredReason: owner.deferredReason ?? null,
            probe_error: owner.retrieval.getRuntimeState().probeError,
            unavailable_roots: this._getEffectiveUnavailableRoots(),
            readonly: this._readonlyMode ?? false,
            platform,
            is_openharmony: isOpenHarmony,
            home_path: homePath
        };
    }

    async _getSourceControlSnapshot() {
        try {
            return await this.getFileSystemStatus();
        } catch (error) {
            logger.warn(`[filemgr] source control snapshot degraded: ${error?.message ?? error}`);
            const platform = process.platform;
            let homePath = '';
            try {
                homePath = os.homedir?.() ?? '';
            } catch {}
            return this._buildLightweightStatusSnapshot({
                status: this._getEffectiveStatus(),
                platform,
                isOpenHarmony: platform === 'openharmony',
                homePath: homePath || process.env.HOME || process.env.USERPROFILE || ''
            });
        }
    }

    async _sourceControlError(code) {
        return { status: 'error', code, data: await this._getSourceControlSnapshot() };
    }

    async setSourcePaused(request) {
        const root = request?.root;
        const paused = request?.paused;
        if (typeof root !== 'string' || root.length === 0 || typeof paused !== 'boolean') {
            return this._sourceControlError('invalid_request');
        }
        if (this._readonlyMode) return this._sourceControlError('readonly');
        if (!this.storage || this.status === 'error' || this.status === 'initializing') {
            return this._sourceControlError('not_ready');
        }
        if (!this._getVisibleConfigEntries().some((entry) => entry.root === root)) {
            return this._sourceControlError('unknown_root');
        }

        const token = this._registerSourceControlIntent();
        let result;
        let started = false;
        try {
            const completion = this.runSequentially(async () => {
                started = true;
                this._consumeSourceControlIntent(token);
                if (this._readonlyMode || this.status === 'error' || this.status === 'initializing' || !this.storage) {
                    result = await this._sourceControlError(this._readonlyMode ? 'readonly' : 'not_ready');
                    return;
                }
                const entries = this._getVisibleConfigEntries();
                const entry = entries.find((candidate) => candidate.root === root);
                const rootState = this.storage?.scannerState?.roots?.[root];
                if (!entry) {
                    result = await this._sourceControlError('unknown_root');
                    return;
                }
                if (!rootState) {
                    result = await this._sourceControlError('not_ready');
                    return;
                }

                if (paused) {
                    const scanner = this.scanners.get(root) ?? null;
                    if (scanner) {
                        await scanner.stop();
                        this.scanners.delete(root);
                    }
                    try {
                        if (rootState.paused !== true) await this.storage.setRootPaused(root, true);
                    } catch (error) {
                        logger.warn(`[filemgr] pause persistence failed for ${root}: ${error?.message ?? error}`);
                        if (scanner) {
                            await this._startScanner(entry, entries, {
                                allowPaused: true,
                                allowPendingControl: true
                            });
                        }
                        result = await this._sourceControlError('persistence_failed');
                        return;
                    }
                } else {
                    if (!FILEMGR_SCANNING_ENABLED) {
                        result = await this._sourceControlError('runtime_failed');
                        return;
                    }
                    let scanner;
                    try {
                        scanner = await this._startScanner(entry, entries, {
                            allowPaused: true,
                            allowPendingControl: true
                        });
                        if (!scanner?.isRunning()) {
                            result = await this._sourceControlError('runtime_failed');
                            return;
                        }
                    } catch (error) {
                        logger.warn(`[filemgr] resume runtime failed for ${root}: ${error?.message ?? error}`);
                        result = await this._sourceControlError('runtime_failed');
                        return;
                    }
                    try {
                        if (rootState.paused !== false) await this.storage.setRootPaused(root, false);
                    } catch (error) {
                        logger.warn(`[filemgr] resume persistence failed for ${root}: ${error?.message ?? error}`);
                        await scanner?.stop().catch(() => {});
                        this.scanners.delete(root);
                        result = await this._sourceControlError('persistence_failed');
                        return;
                    }
                }

                this._scheduleRunnableWork({ allowPendingControl: true });
                result = { status: 'ok', data: await this._getSourceControlSnapshot() };
            });
            if (this._currentRefreshPromise) this._trackConfigChange(this.config, completion);
            await completion;
        } catch (error) {
            logger.warn(`[filemgr] source control failed for ${root}: ${error?.message ?? error}`);
            result = await this._sourceControlError('runtime_failed');
        } finally {
            if (!started) this._consumeSourceControlIntent(token);
        }
        return result;
    }

    async getStatus() {
        return { status: 'ok', data: await this.getFileSystemStatus() };
    }

    async applyIndexUpgrade(action, requestId) {
        const owner = this.storage;
        const state = this._upgradeState();
        const retryable = state?.kind === 'space' || state?.kind === 'retry';
        const allowed = action === 'rebuild' ? retryable || state?.kind === 'rebuild' : action === 'retry' && retryable;
        if (allowed && requestId && state.requestId === requestId && !this._readonlyMode && this._releaseScanLock) {
            await this.runSequentially(async () => {
                if (
                    this.storage !== owner ||
                    this._upgradeState() !== state ||
                    this._readonlyMode ||
                    !this._releaseScanLock
                )
                    return;
                if (action === 'rebuild') {
                    if (await owner.retrieval.discardFailedMigration())
                        this._scheduleInitializeContinuation(this._initSeq, 'discarded index migration');
                    return;
                }
                await this._finishConfigChange(this._initSeq, 'index upgrade', true);
            });
        }
        return { status: 'ok', data: await this._getSourceControlSnapshot() };
    }

    async forceRefreshScan() {
        if (this._upgradeState()) return { status: 'ok', data: await this._getSourceControlSnapshot() };
        if (this._currentRefreshPromise) return this._currentRefreshPromise;
        const readonlyResult = async () => ({
            status: 'error',
            warning: WARNINGS.READONLY_MODE,
            message: '查询模式不支持手动刷新',
            data: await this._getSourceControlSnapshot()
        });
        if (this._readonlyMode) return readonlyResult();
        const rebuild = this._currentRebuildPromise;
        if (this.status === 'error' || rebuild) {
            const requestedStorage = this.storage;
            const requestedSeq = this._initSeq;
            let attempt = null;
            const completion = Promise.resolve()
                .then(async () => {
                    let initialOperation;
                    let refreshStorage = null;
                    if (rebuild) {
                        await rebuild;
                        if (
                            !this.storage ||
                            this.storage.isDeferred() ||
                            this.status === 'error' ||
                            this.status === 'initializing'
                        )
                            throw this._initError ?? new Error(WARNINGS.DEFERRED);
                        if (this._readonlyMode) return readonlyResult();
                        refreshStorage = this.storage;
                        initialOperation =
                            this._configChangeOperation ?? this._trackConfigChange(this.config, Promise.resolve());
                    } else {
                        if (
                            this.storage !== requestedStorage ||
                            this._initSeq !== requestedSeq ||
                            this.status !== 'error'
                        )
                            throw new Error(WARNINGS.DEFERRED);
                        const firstPhase = this.initialize();
                        attempt = this._initializationAttempt;
                        initialOperation = this._trackConfigChange(this.config, firstPhase);
                    }
                    let operation = initialOperation;
                    for (;;) {
                        let failure = null;
                        try {
                            await operation.promise;
                        } catch (error) {
                            failure = error;
                        }
                        if (this._initializationAttempt !== attempt) throw new Error(WARNINGS.DEFERRED);
                        if (failure && operation === initialOperation && attempt && !attempt.failure)
                            attempt.failure = failure;
                        if (attempt?.failure || this.status === 'error')
                            throw attempt?.failure ?? this._initError ?? failure ?? new Error(WARNINGS.DEFERRED);
                        const successor = this._lastConfigChangeOperation;
                        if (successor && successor !== operation) {
                            operation = successor;
                            continue;
                        }
                        if (failure) throw failure;
                        if (this._readonlyMode) return readonlyResult();
                        if (!this.storage || this._initializing || !this._isSameConfig(this._lastConfig, this.config))
                            throw new Error(WARNINGS.DEFERRED);
                        if (!refreshStorage) refreshStorage = this.storage;
                        if (this.storage !== refreshStorage || refreshStorage.isDeferred())
                            throw new Error(WARNINGS.DEFERRED);
                        const snapshotSeq = this._initSeq;
                        const data = await this._getSourceControlSnapshot();
                        if (
                            this._initializationAttempt !== attempt ||
                            this.storage !== refreshStorage ||
                            refreshStorage.isDeferred()
                        )
                            throw new Error(WARNINGS.DEFERRED);
                        if (this._lastConfigChangeOperation !== operation) {
                            if (!this._lastConfigChangeOperation) throw new Error(WARNINGS.DEFERRED);
                            operation = this._lastConfigChangeOperation;
                            continue;
                        }
                        if (snapshotSeq !== this._initSeq || this.status === 'error')
                            throw this._initError ?? new Error(WARNINGS.DEFERRED);
                        return { status: 'ok', data };
                    }
                })
                .catch(async (error) => {
                    if (attempt && this._initializationAttempt === attempt && !this._readonlyMode) {
                        await this.runSequentially(async () => {
                            if (this._initializationAttempt === attempt)
                                await this._failRuntime(error, 'refresh-failed');
                        });
                    }
                    return { status: 'error', message: error.message };
                });
            const shared = completion.finally(() => {
                if (this._currentRefreshPromise === shared) this._currentRefreshPromise = null;
            });
            this._currentRefreshPromise = shared;
            return shared;
        }
        if (!this.storage || this.status === 'initializing') return { status: 'error', message: '文件系统尚未就绪' };
        const storage = this.storage;
        let unavailable = false;
        await this.runSequentially(async () => {
            if (
                this.storage !== storage ||
                this.status === 'error' ||
                this.status === 'initializing' ||
                this._readonlyMode
            ) {
                unavailable = true;
                return;
            }
            for (const scanner of this.scanners.values()) scanner.requestImmediateScan?.(this.taskQueue);
        });
        if (this._readonlyMode) return readonlyResult();
        if (unavailable) return { status: 'error', message: '文件系统尚未就绪' };
        return { status: 'ok', data: await this._getSourceControlSnapshot() };
    }

    async workspaceChanged(defaultWorkspace) {
        if (typeof defaultWorkspace === 'string') {
            const pendingWorkspace = { workspace: defaultWorkspace };
            this._pendingWorkspaceChange = pendingWorkspace;
            await this.runSequentially(async () => {
                if (this._pendingWorkspaceChange !== pendingWorkspace) return;
                try {
                    this._currentWorkspace = defaultWorkspace;
                    try {
                        const data = Setting.getInstance().getData();
                        Setting.updateInstanceData({ ...data, default_workspace: defaultWorkspace });
                    } catch (error) {
                        logger.warn(`[filemgr] failed to update default workspace marker: ${error?.message ?? error}`);
                    }

                    const workspaceRoot = this._findWorkspaceRoot(defaultWorkspace) ?? defaultWorkspace;
                    if (!this._readonlyMode && this.storage?.scannerState?.roots) {
                        if (!this.storage.scannerState.roots[workspaceRoot]) {
                            this.storage.scannerState.roots[workspaceRoot] = {
                                last_full_scan: 0,
                                last_scan_at: null,
                                total_files: 0,
                                last_file_count: 0,
                                paused: false
                            };
                        } else {
                            this.storage.scannerState.roots[workspaceRoot].last_full_scan = 0;
                        }
                        await this.storage.saveScannerState?.();
                        if (this._pendingWorkspaceChange !== pendingWorkspace) return;
                        this._pendingWorkspaceChange = null;
                        this.scanners
                            .get(workspaceRoot)
                            ?.requestImmediateScan?.(this.taskQueue, { allowPendingControl: true });
                    }
                } finally {
                    if (this._pendingWorkspaceChange === pendingWorkspace) {
                        this._pendingWorkspaceChange = null;
                    }
                }
            });
        }

        await this._emitStatusChanged('workspace');
        return { status: 'ok', data: await this._getSourceControlSnapshot() };
    }

    async searchFilesByKeyword(keyword) {
        if (!this.storage || this.storage.isDeferred()) {
            return [];
        }
        const owner = this.storage;
        const epoch = this._indexUpgradeGeneration;
        if (this._upgradeState()) return [];
        const results = await owner.searchFilesByKeyword(keyword);
        return this.storage === owner && !this._upgradeState() && epoch === this._indexUpgradeGeneration ? results : [];
    }

    async _statFileForSearch(filePath) {
        const stat = await fs.promises.stat(filePath).catch(() => null);
        return stat?.isFile?.() ? stat : null;
    }

    _fullTextSearchExtras() {
        return { fullTextAvailable: Boolean(this.storage?.getFullTextState?.().available) };
    }

    _checkIndexedSearchPreconditions(context) {
        if (!this.storage || this.storage.isDeferred()) {
            return toIndexedFileSearchResult(
                context.query,
                [],
                0,
                WARNINGS.DEFERRED,
                CODES.INDEX_NOT_READY,
                this._fullTextSearchExtras()
            );
        }
        if (!context.query)
            return toIndexedFileSearchResult(context.query, [], 0, undefined, undefined, this._fullTextSearchExtras());
        return null;
    }

    async _runKeywordRoute(context) {
        try {
            const search = this.storage.searchIndexedFilesByKeyword ?? this.storage.searchFilesByKeyword;
            const results = await search.call(this.storage, context.query, {
                limit: context.topK * 3,
                terms: context.keywordTerms,
                scope: context.scope
            });
            return { route: 'keyword', success: true, results };
        } catch (error) {
            logger.warn(`[filemgr] searchIndexedFiles keyword failed: ${error.message}`);
            return { route: 'keyword', success: false, results: [], error };
        }
    }

    async _runBm25Route(context) {
        try {
            const results = await context.fullTextContext.owner.searchFullText(context.query, {
                topK: context.topK,
                scope: context.scope
            });
            return { route: 'bm25', success: true, results };
        } catch (error) {
            logger.warn(`[filemgr] searchIndexedFiles BM25 failed: ${error.message}`);
            return { route: 'bm25', success: false, results: [], error };
        }
    }

    async _runNameSemanticRoute(context) {
        try {
            const owner = context.semanticOwner ?? this.storage;
            if (!owner || owner.isDeferred()) return { route: 'name_semantic', success: false, results: [] };
            const result = await owner.retrieval.searchNames(context.semanticQuery, {
                topK: Math.min(context.topK * 2, 200),
                scope: context.scope
            });
            return { route: 'name_semantic', success: !result?.code, results: result?.results ?? [] };
        } catch (error) {
            logger.warn(`[filemgr] searchIndexedFiles name semantic failed: ${error.message}`);
            return { route: 'name_semantic', success: false, results: [], error };
        }
    }

    async _runContentSemanticRoute(context) {
        try {
            const owner = context.semanticOwner ?? this.storage;
            if (!owner || owner.isDeferred()) return { route: 'content_semantic', success: false, results: [] };
            const result = await owner.retrieval.searchContent(context.semanticQuery, {
                topK: Math.min(context.topK * 3, 5000),
                scope: context.scope
            });
            return {
                route: 'content_semantic',
                success: !result?.code,
                results: result?.code
                    ? []
                    : groupIndexedChunksByFile(result?.results ?? [], Math.min(context.topK * 2, 200))
            };
        } catch (error) {
            logger.warn(`[filemgr] searchIndexedFiles content semantic failed: ${error.message}`);
            return { route: 'content_semantic', success: false, results: [], error };
        }
    }

    async _finalizeIndexedSearch(context, outcomes, initialWarning, initialCode) {
        const currentOutcomes = () =>
            outcomes.map((outcome) => {
                if (outcome.route === 'keyword') return outcome;
                if (outcome.route === 'bm25')
                    return this.storage?.isFullTextContextCurrent?.(context.fullTextContext)
                        ? outcome
                        : { ...outcome, success: false, results: [] };
                if (
                    this.storage &&
                    this.storage === context.semanticOwner &&
                    !this.storage.isDeferred() &&
                    (!context.semanticGuarded || this.storage.retrieval.isSearchContextCurrent(context.semanticContext))
                )
                    return outcome;
                return { ...outcome, success: false, results: [] };
            });
        const merge = (routes) => {
            const byRoute = Object.fromEntries(routes.map((outcome) => [outcome.route, outcome.results]));
            return mergeSearchRoutes({
                keyword: byRoute.keyword ?? [],
                bm25: byRoute.bm25 ?? [],
                nameSemantic: byRoute.name_semantic ?? [],
                contentSemantic: byRoute.content_semantic ?? []
            });
        };
        // Finalize may clear the owner during any search await. Plain metadata
        // captured before release remains usable for keyword policy checks.
        const unavailableRoots = () =>
            this.storage && !this.storage.isDeferred()
                ? this._getEffectiveUnavailableRoots()
                : (context.unavailableRoots ?? {});
        const merged = merge(currentOutcomes());
        const filtered = await filterIndexedResults(merged, {
            entries: this._getVisibleConfigEntries(),
            unavailableRoots: unavailableRoots(),
            scope: context.requestedScope,
            currentWorkspace: this._currentWorkspace,
            statFile: (filePath) => this._statFileForSearch(filePath),
            concurrency: 16
        });
        // A reset can also finish during final filesystem checks. Re-merge only
        // current routes so stale snippets/scores disappear from keyword matches.
        outcomes = currentOutcomes();
        const keptPaths = new Set(filtered.map((item) => item.path));
        const currentFiltered = merge(outcomes).filter((item) => keptPaths.has(item.path));
        const failed = outcomes.filter((outcome) => !outcome.success);
        const succeeded = outcomes.filter((outcome) => outcome.success);
        const bm25TimedOut = failed.some(
            (outcome) => outcome.route === 'bm25' && outcome.error?.code === 'bm25_search_timeout'
        );
        if (failed.length > 0 && succeeded.length === 0) {
            return toIndexedFileSearchResult(
                context.query,
                [],
                0,
                bm25TimedOut ? WARNINGS.BM25_SEARCH_TIMEOUT : WARNINGS.SEARCH_FAILED,
                bm25TimedOut ? CODES.BM25_SEARCH_TIMEOUT : CODES.SEARCH_FAILED,
                this._fullTextSearchExtras()
            );
        }
        let warning = initialWarning;
        let code = initialCode;
        if (bm25TimedOut) {
            warning = WARNINGS.BM25_SEARCH_TIMEOUT;
            code = CODES.BM25_SEARCH_TIMEOUT;
        } else if (failed.length > 0) {
            const keywordFailed = failed.some((outcome) => outcome.route === 'keyword');
            // The homepage fast stage does not request semantic routes, so a
            // base-only search has no EMBED_UNAVAILABLE code yet.
            if (
                (initialCode === CODES.EMBED_UNAVAILABLE || this.storage?.mode === 'base-only') &&
                failed.every((outcome) => outcome.route === 'bm25')
            ) {
                logger.warn('[filemgr] BM25 search failed while embedding is unavailable');
            } else {
                warning = keywordFailed ? WARNINGS.SEARCH_PARTIAL : WARNINGS.SEMANTIC_PARTIAL;
                code = keywordFailed ? CODES.SEARCH_PARTIAL : CODES.SEMANTIC_PARTIAL;
            }
        }
        const latestEntries = this._getVisibleConfigEntries();
        const latestUnavailableRoots = unavailableRoots();
        try {
            resolveFilemgrSearchScopeForEntries(context.requestedScope, {
                entries: latestEntries,
                unavailableRoots: latestUnavailableRoots
            });
        } catch (error) {
            if (error instanceof InvalidFilemgrSearchScopeError) {
                return invalidIndexedSearchScopeResult(context.query, this._fullTextSearchExtras());
            }
            throw error;
        }
        const finalFiltered = filterIndexedResultsByPolicy(currentFiltered, {
            entries: latestEntries,
            unavailableRoots: latestUnavailableRoots,
            scope: context.requestedScope
        });
        const ranked = rankSearchResults(finalFiltered, { currentWorkspace: this._currentWorkspace }).slice(
            0,
            context.topK
        );
        return toIndexedFileSearchResult(
            context.query,
            ranked,
            finalFiltered.length,
            warning,
            code,
            this._fullTextSearchExtras()
        );
    }

    async searchIndexedFiles(query, options = {}) {
        const epoch = this._indexUpgradeGeneration;
        const paused = () =>
            toIndexedFileSearchResult(
                query,
                [],
                0,
                undefined,
                this._upgradeState()?.kind === 'rebuild' ? CODES.INDEX_UPGRADE_REQUIRED : CODES.INDEX_UPGRADING
            );
        if (this._upgradeState()) return paused();
        const result = await this._searchIndexedFiles(query, options);
        if (this._upgradeState() || epoch !== this._indexUpgradeGeneration) return paused();
        return result;
    }

    async _searchIndexedFiles(query, options) {
        let context;
        try {
            context = createIndexedSearchContext(query, options);
        } catch (error) {
            if (error instanceof InvalidFilemgrSearchScopeError) {
                return invalidIndexedSearchScopeResult(query, this._fullTextSearchExtras());
            }
            throw error;
        }

        try {
            const resolution = resolveFilemgrSearchScopeForEntries(context.scope, {
                entries: this._getVisibleConfigEntries(),
                unavailableRoots: this._getEffectiveUnavailableRoots()
            });
            context = {
                ...context,
                requestedScope: resolution.requestedScope,
                scope: resolution.effectiveScope,
                coversAllSources: resolution.coversAllSources
            };
        } catch (error) {
            if (error instanceof InvalidFilemgrSearchScopeError) {
                return invalidIndexedSearchScopeResult(query, this._fullTextSearchExtras());
            }
            throw error;
        }

        const earlyResult = this._checkIndexedSearchPreconditions(context);
        if (earlyResult) return earlyResult;

        context = { ...context, unavailableRoots: { ...this._getEffectiveUnavailableRoots() } };
        const outcomes = [];
        if (context.routes.keyword) outcomes.push(await this._runKeywordRoute(context));
        // Keyword awaits may promote base-only storage. Fix the model context
        // at the first semantic route, then keep it through all routes/stat checks.
        context = {
            ...context,
            semanticOwner: this.storage,
            semanticGuarded: typeof this.storage?.retrieval?.captureSearchContext === 'function',
            semanticContext: this.storage?.retrieval?.captureSearchContext?.()
        };
        context.fullTextContext = this.storage?.captureFullTextContext?.();
        if (context.routes.bm25 && this.storage?.getFullTextState?.().available) {
            outcomes.push(await this._runBm25Route(context));
        }
        let warning;
        let code;
        if (context.routes.needsSemantic) {
            if (this.storage?.mode === 'full') {
                context.semanticQuery = await context.semanticOwner.retrieval.prepareSearchQuery(
                    context.query,
                    context.semanticContext
                );
                if (context.routes.nameSemantic) outcomes.push(await this._runNameSemanticRoute(context));
                if (context.routes.contentSemantic) outcomes.push(await this._runContentSemanticRoute(context));
            } else {
                warning = this.storage ? WARNINGS.NO_EMBEDDING_MODEL : WARNINGS.DEFERRED;
                code = this.storage ? CODES.EMBED_UNAVAILABLE : CODES.INDEX_NOT_READY;
            }
        }

        try {
            resolveFilemgrSearchScopeForEntries(context.requestedScope, {
                entries: this._getVisibleConfigEntries(),
                unavailableRoots: this._getEffectiveUnavailableRoots()
            });
        } catch (error) {
            if (error instanceof InvalidFilemgrSearchScopeError) {
                return invalidIndexedSearchScopeResult(query, this._fullTextSearchExtras());
            }
            throw error;
        }

        return this._finalizeIndexedSearch(context, outcomes, warning, code);
    }

    /**
     * 在指定路径范围内搜索文件名包含关键词的文件
     * 用于 @ 文件补全，只搜索当前工作空间
     * @param {string} keyword - 搜索关键词
     * @param {string} basePath - 基准路径，只返回此路径下的文件
     * @returns {Promise<Array<{path: string, filename: string, modified: number, size: number}>}
     */
    async searchFilesByKeywordInPath(keyword, basePath) {
        if (!keyword || !basePath) return [];

        try {
            // 使用 fast-glob 搜索，配置优化以提高性能
            const files = await fastGlob(`**/*${keyword}*`, {
                cwd: basePath,
                onlyFiles: true,
                // 正确的 ignore 模式（不带 **/ 前缀）
                ignore: [
                    'node_modules',
                    '.git',
                    'dist',
                    'build',
                    'out',
                    'target',
                    '.cache',
                    '*.lock',
                    'package-lock.json',
                    'yarn.lock',
                    'pnpm-lock.yaml'
                ],
                caseSensitiveMatch: false,
                suppressErrors: true,
                // 限制搜索深度以提高性能
                deep: 6,
                // 使用对象类型返回，避免额外 stat 调用
                objectMode: true
            });

            return files.slice(0, 30).map((entry) => ({
                path: path.join(basePath, entry.path),
                filename: entry.name,
                modified: entry.stats?.mtimeMs || 0,
                size: entry.stats?.size || 0
            }));
        } catch {
            return [];
        }
    }

    /**
     * 在 Worker 线程中提取文件文本，避免 CPU 密集型解析阻塞主线程。
     * @param {string} filePath
     * @param {{ locale?: string }} [options]
     * @returns {Promise<string | null>}
     */
    async extractFileText(filePath, options = {}) {
        return await extractFileTextFromParser(filePath, options);
    }

    async resetFileSystemStorage() {
        if (this._upgradeState()) return { status: 'error', code: 'INDEX_UPGRADING' };
        if (this._readonlyMode) {
            return { status: 'error', warning: WARNINGS.READONLY_MODE, message: '查询模式不支持重置索引' };
        }
        try {
            await this._rebuildAndRestart('manual_reset');
            return { status: 'ok' };
        } catch (error) {
            logger.error(`[filemgr] resetStorage error: ${error.message}`, error);
            return { status: 'error', message: error.message };
        }
    }
}

export default FileManagerWorker;
