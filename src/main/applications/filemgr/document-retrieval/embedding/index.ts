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

import { randomUUID } from 'node:crypto';
import {
    getLanceSdk,
    LanceDbLoadError,
    MIN_ROWS_FOR_IVF_INDEX
} from '../../../../services/storage/lance-maintenance-core.js';
import type {
    BuildStepResult,
    CandidateDecision,
    DocumentRetrieval,
    EmbeddingState,
    Item,
    PrepareRequest,
    ProbeOptions,
    ProbeResult,
    ProductRequest,
    RetrievalData,
    RetrievalHost,
    RecoveryAlert,
    PreparedSearchQuery,
    RetrievalSearchOptions,
    SemanticResetOptions,
    UpgradeState
} from '../contract.js';
import { indexDeletionWaitAlert } from '../../utils.js';
import { LLM } from '../../../../aikernel/llm.js';
import { Setting } from '../../../../utils/setting.js';
import { logger } from '../../../../utils/logger.js';
import { withRateLimitRetry } from '../../../../utils/rate-limit-retry.js';
import {
    inspectMigration,
    copyNativeVectors,
    discardNativeMigration,
    verifyMigrationTargets,
    cleanNativeSource,
    migrationTargets,
    MigrationSpaceError
} from '../../../../services/storage/migrations/sqlite-vec-to-lancedb.js';
import {
    getStorageInitializationFailure,
    legacySemanticBackend,
    selectStorageBackend
} from '../../../../services/storage/platform.js';
import { CHUNK_LEVEL, buildWholeFile, embedWithRetry, recordBuildFailure } from './build.js';
import {
    writeShortfallBytes,
    advanceGeneration,
    reconcileGeneration,
    resetProducts,
    getSemanticWriteState,
    demoteToBaseOnly
} from './products.js';
import {
    captureSearchContext,
    isSearchContextCurrent,
    prepareSearchQuery,
    searchNames,
    searchContent
} from './search.js';
import {
    setProbeError,
    clearProbeError,
    baseAssembly,
    fullResetPatch,
    rootGroupCounts,
    globalGroupEmbedded,
    runtimeState,
    completedFileConditions,
    defaultEmbeddingState,
    currentModelName,
    isTransientNetworkError,
    normalizeSavedEmbeddingState,
    initializationRecovery
} from './state.js';

const STARTUP_EMBEDDING_PROBE_RETRIES = 1;
const OPENHARMONY_MAX_EMBED_DIM = 1024; // Preserve ArkData's existing floatvector ceiling.

interface PreparationOptions extends ProbeOptions {
    forceProbe?: boolean;
    isCurrent?: () => boolean;
}

const REINDEX_UNINDEXED_ROWS = 20_000;
const RETRY_INTERVAL = 5 * 60_000;
const RECLAIM_INTERVAL = 24 * 60 * 60_000;

function newMaintenanceState() {
    const target = () => ({ retryAt: 0, reclaimAt: 0, reclaimPending: false, shortfall: 0 });
    return { vector: target(), chunk: target(), executing: false, job: null as Promise<void> | null };
}

export class EmbeddingRetrieval implements DocumentRetrieval {
    private readonly maintenance = new WeakMap<object, ReturnType<typeof newMaintenanceState>>();
    private closingMaintenance = 0;
    private upgrade: UpgradeState | null = null;
    private cleanupDeferred = false;
    private recoveryAlert: RecoveryAlert | null = null;

    private setUpgrade(state: UpgradeState | null) {
        if (!this.upgrade && !state) return;
        const started = !this.upgrade && state;
        this.upgrade = state && state.kind !== 'copying' ? { ...state, requestId: randomUUID() } : state;
        this.host.notifyStateChanged(started ? 'index-upgrade-started' : undefined);
    }

    private async savePatch(patch: Partial<EmbeddingState>) {
        await this.host.writeStateSnapshot(patch, () => {
            Object.assign(this.scannerState, patch);
            if (patch.embedding_generation !== undefined) this.host.invalidateCounts();
        });
    }

    private async finishCleanup(dim: number) {
        const record = this.scannerState.semantic_migration;
        if (!record || !('pending_cleanup' in record) || this.cleanupDeferred) return true;
        const dir = this.host.storageDirectory;
        await this.host.retryClosures();
        if (!(await verifyMigrationTargets(dir, dim, this.host.retainMigrationCleanup))) {
            return false;
        }
        let remaining = [...record.pending_cleanup];
        let deletionFailed = false;
        for (const target of record.pending_cleanup) {
            try {
                cleanNativeSource(dir, target);
            } catch (error) {
                logger.warn('[filemgr] deferred native vector cleanup: ' + error);
                deletionFailed = true;
                continue;
            }
            remaining = remaining.filter((other) => other !== target);
            await this.savePatch({ semantic_migration: remaining.length ? { pending_cleanup: remaining } : null });
        }
        this.cleanupDeferred = deletionFailed;
        return true;
    }

    private async createTables(probe: Extract<ProbeResult, { ok: true }>, emptyNative: boolean) {
        const config = { embedding_model: probe.model_name, vec_dim: probe.dim, chunk_level: CHUNK_LEVEL };
        if (!emptyNative && !this.scannerState.semantic_migration)
            await this.savePatch({ ...config, semantic_migration: { creating: true } });
        const generation = this.scannerState.embedding_generation + 1;
        if (!Number.isSafeInteger(generation)) throw new Error('Generation overflow');
        if (emptyNative) {
            this.setUpgrade({ kind: 'copying' });
            // A previous interrupted copy may have left unpublished Lance tables.
            await copyNativeVectors(
                this.host.storageDirectory,
                probe.dim,
                { vector: 0, chunk: 0 },
                () => {},
                undefined,
                this.host.retainMigrationCleanup
            );
        }
        await this.host.replaceStorage({ dim: probe.dim, mode: 'full' }, async (candidate) => {
            const actual = candidate.getSemanticBackends();
            if (actual.vector !== 'lancedb' || actual.chunk !== 'lancedb') throw new Error('Unexpected backend');
            await this.savePatch({
                ...config,
                vector_backend: 'lancedb',
                chunk_backend: 'lancedb',
                embedding_generation: generation,
                semantic_migration: emptyNative ? { pending_cleanup: [...migrationTargets] } : null
            });
            await this._reconcileEmbeddingGeneration(candidate);
            return { publish: true };
        });
    }

    private async migrate(dim: number, counts: { vector: number; chunk: number }) {
        this.setUpgrade({ kind: 'copying' });
        if (this.mode === 'full') await this._demoteToBaseOnly('copy native vectors');
        await copyNativeVectors(
            this.host.storageDirectory,
            dim,
            counts,
            (done, total) => {
                const percent = Math.floor((100 * done) / total);
                if (this.upgrade?.kind === 'copying' && this.upgrade.percent !== percent)
                    this.setUpgrade({ kind: 'copying', percent });
            },
            undefined,
            this.host.retainMigrationCleanup
        );
        await this.savePatch({
            vector_backend: 'lancedb',
            chunk_backend: 'lancedb',
            semantic_migration: { pending_cleanup: [...migrationTargets] }
        });
    }

    private async recoverTables(probe: Extract<ProbeResult, { ok: true }>, options: PreparationOptions) {
        this.setUpgrade(null);
        await this._demoteToBaseOnly('recover semantic indexes');
        // Check the target component before touching either old store.
        getLanceSdk();
        if (options.isCurrent?.() === false) return;
        this.cleanupDeferred = false;
        await this._resetVectorChunk('index_recovery', {
            dim: probe.dim,
            mode: 'full',
            embeddingState: { embedding_model: probe.model_name, vec_dim: probe.dim, chunk_level: CHUNK_LEVEL }
        });
        this.recoveryAlert = null;
    }

    async discardFailedMigration(): Promise<boolean> {
        const record = this.scannerState.semantic_migration;
        const resuming = record && 'discarding' in record;
        if (migrationTargets.some((target) => selectStorageBackend(target) !== 'lancedb')) {
            if (resuming) this.setUpgrade({ kind: 'retry' });
            return false;
        }
        try {
            await this._demoteToBaseOnly('discard native vector migration');
            // Save the confirmed discard before deleting anything so a restart resumes cleanup.
            if (!resuming) await this.savePatch({ semantic_migration: { discarding: true } });
            discardNativeMigration(this.host.storageDirectory);
            await this.savePatch({ semantic_migration: null });
            this.cleanupDeferred = false;
            this.setUpgrade(null);
            return true;
        } catch (error) {
            logger.warn('[filemgr] discard native vector migration: ' + error);
            this.setUpgrade({ kind: 'retry' });
            return false;
        }
    }

    private async prepareLance(
        probe: Extract<ProbeResult, { ok: true }>,
        configMatches: boolean,
        options: PreparationOptions
    ) {
        const state = this.scannerState;
        const record = state.semantic_migration;
        const recorded = { vector: state.vector_backend, chunk: state.chunk_backend };
        const published = configMatches && recorded.vector === 'lancedb' && recorded.chunk === 'lancedb';
        const ordinaryOpen = published && !record && !this.upgrade;
        try {
            if (state.semantic_reset_pending) {
                if (!configMatches)
                    await this.savePatch({
                        embedding_model: probe.model_name,
                        vec_dim: probe.dim,
                        chunk_level: CHUNK_LEVEL
                    });
                await this._openFull(probe.dim);
                this.recoveryAlert = null;
                this.setUpgrade(null);
                return;
            }
            if (record && 'creating' in record) {
                await this.createTables(probe, false);
            } else if (!record && published) {
                const usable = await verifyMigrationTargets(
                    this.host.storageDirectory,
                    probe.dim,
                    this.host.retainMigrationCleanup
                );
                if (options.isCurrent?.() === false) return;
                if (!usable) return await this.recoverTables(probe, options);
            } else if (!record) {
                const source = await inspectMigration(
                    this.host.storageDirectory,
                    recorded,
                    this.host.retainMigrationCleanup,
                    configMatches
                );
                if (options.isCurrent?.() === false) return;
                const previouslyConfigured = state.embedding_model || state.vec_dim !== null || state.chunk_level;
                if (source.kind === 'rebuild' || (source.kind === 'absent' && previouslyConfigured))
                    return await this.recoverTables(probe, options);
                if (source.kind === 'native' && source.counts.vector + source.counts.chunk > 0) {
                    // Once copying starts, keep the native sources available until the switch is saved.
                    await this.migrate(probe.dim, source.counts);
                } else if (source.kind === 'absent' || source.kind === 'native') {
                    await this.createTables(probe, source.kind === 'native');
                } else throw new Error('Migration target changed');
            }
            if (!(await this.finishCleanup(probe.dim))) return await this.recoverTables(probe, options);
            if (!ordinaryOpen) {
                await this._openFull(probe.dim);
                this.recoveryAlert = null;
                this.setUpgrade(null);
                return;
            }
        } catch (error) {
            logger.warn('[filemgr] semantic index preparation: ' + error);
            if (state.semantic_reset_pending) {
                const alert = indexDeletionWaitAlert(error, getStorageInitializationFailure(error));
                if (!alert || this.mode !== 'base-only' || !this.storage) throw error;
                this.recoveryAlert = alert;
                return;
            }
            if (this.upgrade || (record && 'pending_cleanup' in record)) {
                if (error instanceof MigrationSpaceError)
                    this.setUpgrade({
                        kind: 'space',
                        requiredBytes: error.requiredBytes,
                        availableBytes: error.availableBytes
                    });
                else this.setUpgrade({ kind: 'retry' });
            } else {
                this.recoveryAlert = { code: 'semantic_storage_unavailable' };
                await this._demoteToBaseOnly('semantic storage unavailable');
            }
            return;
        }

        // Once both published tables have been verified, preserve ordinary factory error handling.
        try {
            await this._openFull(probe.dim);
            this.recoveryAlert = null;
        } catch (error) {
            await this._recoverFullOpen(error, probe.dim);
        }
    }

    constructor(readonly host: RetrievalHost) {}
    get scannerState() {
        return this.host.readState();
    }
    get storage() {
        return this.host.data('read');
    }
    get mode() {
        return this.host.mode();
    }

    async prepare(request: PrepareRequest): Promise<void> {
        if (request.role === 'read') return this._prepareReadonly();
        const isCurrent = request.context.isCurrent;
        const options: PreparationOptions = {
            ...(request.forceProbe && { forceProbe: true }),
            ...(typeof isCurrent === 'function' && { isCurrent: isCurrent as () => boolean })
        };
        if (options.isCurrent?.() === false) return;
        const migration = this.scannerState.semantic_migration;
        if (migration && 'discarding' in migration) {
            if (request.role !== 'write' || !(await this.discardFailedMigration())) return;
            if (options.isCurrent?.() === false) return;
        }
        await this.host.prepareFullTextRecovery();
        if (options.isCurrent?.() === false) return;
        if (request.startup) await this._syncModeForStartup(request.reason, options);
        else await this._syncMode(request.reason, options);
        if (
            !this.upgrade &&
            request.role === 'write' &&
            options.isCurrent?.() !== false &&
            this.mode === 'full' &&
            !this.scannerState.semantic_reset_pending
        )
            this.scheduleMaintenance();
    }

    private scheduleMaintenance() {
        const data = this.storage;
        if (!data) return;
        const backends = data.getSemanticBackends();
        if (backends.vector !== 'lancedb' && backends.chunk !== 'lancedb') return;
        const state = this.maintenance.get(data.identity) ?? newMaintenanceState();
        if (state.job) return;
        this.maintenance.set(data.identity, state);
        const current = () => this.storage?.identity === data.identity;
        const check = async () => {
            for (const target of ['vector', 'chunk'] as const) {
                if (!current()) return;
                const timing = state[target];
                if (backends[target] !== 'lancedb' || Date.now() < timing.retryAt) continue;
                const { totalRows, unindexedRows, hasVectorIndex } = await data.getMaintenanceStatus(target, {
                    only: 'unindexed'
                });
                if (!current()) return;
                if (!timing.reclaimPending && Date.now() >= timing.reclaimAt) {
                    const { reclaimable } = await data.getMaintenanceStatus(target, { only: 'reclaim' });
                    if (!current()) return;
                    timing.reclaimPending = reclaimable;
                    timing.reclaimAt = Date.now() + RECLAIM_INTERVAL;
                }
                const needsIndex =
                    totalRows >= MIN_ROWS_FOR_IVF_INDEX && (!hasVectorIndex || unindexedRows >= REINDEX_UNINDEXED_ROWS);
                if (!needsIndex && !timing.reclaimPending) continue;
                try {
                    state.executing = true;
                    const result = await data.triggerMaintenance(target, needsIndex ? 'full' : 'reclaim');
                    if (!current()) return;
                    const before = timing.shortfall;
                    if (result.shortfallBytes) timing.shortfall = result.shortfallBytes;
                    else if (!result.error && result.code === 'OK' && result.ran === 'full') timing.shortfall = 0;
                    if (before !== timing.shortfall) this.host.notifyStateChanged();
                    if (result.error || result.skippedReason) {
                        logger.warn('[filemgr] ' + target + ' maintenance: ' + (result.error ?? result.skippedReason));
                    }
                    if (result.code === 'INSUFFICIENT_DISK' && result.ran === 'none') continue;
                    timing.reclaimPending = false;
                    timing.reclaimAt = Date.now() + RECLAIM_INTERVAL;
                } finally {
                    state.executing = false;
                    timing.retryAt = Date.now() + RETRY_INTERVAL;
                }
            }
        };
        state.job = check()
            .catch((error) => {
                logger.warn('[filemgr] maintenance check: ' + error);
            })
            .finally(() => {
                state.job = null;
            });
    }

    async waitForMaintenance(identity: object) {
        const state = this.maintenance.get(identity);
        const job = state?.job;
        if (!job) return;
        if (!state.executing) return job;
        this.closingMaintenance++;
        try {
            this.host.notifyStateChanged();
            await job;
        } finally {
            this.closingMaintenance--;
            this.host.notifyStateChanged();
        }
    }
    async buildStep(file: Item): Promise<BuildStepResult> {
        try {
            const result = await this._buildWholeFile(file);
            if (result?.status === 'disk_full') return { kind: 'unavailable', reason: 'write_limited' };
            if (result?.status === 'skipped_drift') return { kind: 'skipped', reason: 'input_changed' };
            if (result?.status === 'semantic_write_limited') return { kind: 'skipped', reason: 'write_limited' };
            return { kind: 'completed' };
        } catch (error) {
            return recordBuildFailure(this.host, file, error);
        }
    }
    prepareSearchQuery(query: string, context: ReturnType<typeof captureSearchContext>) {
        return prepareSearchQuery(this.host, query, context);
    }
    searchNames(query: string | PreparedSearchQuery, options?: RetrievalSearchOptions) {
        return searchNames(this.host, query, options);
    }
    searchContent(query: string | PreparedSearchQuery, options?: RetrievalSearchOptions) {
        return searchContent(this.host, query, options);
    }
    captureSearchContext() {
        return captureSearchContext(this.host);
    }
    isSearchContextCurrent(context: ReturnType<typeof captureSearchContext>) {
        return isSearchContextCurrent(this.host, context);
    }
    async rebuildProducts(request: ProductRequest): Promise<void> {
        if (request.kind === 'semantic-reset') return resetProducts(this.host, request.reason, request);
        if (request.kind === 'full-invalidation') return advanceGeneration(this.host, request.embeddingState);
        return reconcileGeneration(this.host, this.host.data('read')!);
    }
    getFilePatch(event: 'content-changed' | 'reference-only') {
        return event === 'reference-only'
            ? {}
            : { embedded: 0, embedding_generation: this.scannerState.embedding_generation ?? 0 };
    }
    getFileRules() {
        return {
            initializationRecovery,
            defaultState: defaultEmbeddingState,
            normalizeState: (state: EmbeddingState, parsed: unknown) =>
                normalizeSavedEmbeddingState(state, parsed as any),
            queryConditions: completedFileConditions,
            semanticWriteState: () => this._getSemanticWriteState(),
            baseAssembly: (fresh = false) => baseAssembly(this.scannerState, fresh),
            fullResetPatch,
            canBuild: () => !this.upgrade && this.mode === 'full' && !this.scannerState.semantic_reset_pending,
            pendingConditions: (embedded: number) => [
                { indexer: 'BaseIndexer', field: 'embedded', operator: '=' as const, value: embedded }
            ],
            rootGroupCounts: (values: Record<string, unknown>, count: number) =>
                rootGroupCounts(this.scannerState, this.mode, values, count),
            globalGroupEmbedded: (values: Record<string, unknown>, count: number) =>
                globalGroupEmbedded(this.scannerState, values, count),
            taskFinishedPatch: (at: number) => ({ last_embedding_task_at: at })
        };
    }
    getRuntimeState() {
        const data = this.storage;
        const state = data && this.maintenance.get(data.identity);
        return Object.assign(runtimeState(this.host), {
            writeShortfallBytes: writeShortfallBytes(data),
            maintenanceShortfallBytes: Math.max(state?.vector.shortfall ?? 0, state?.chunk.shortfall ?? 0),
            upgrade: this.upgrade,
            recoveryAlert: this.recoveryAlert,
            closingMaintenance: this.closingMaintenance > 0
        });
    }
    async dispose(): Promise<void> {
        this.cleanupDeferred = false;
        this.recoveryAlert = null;
        this.setUpgrade(null);
    }
    _isOpenHarmony() {
        return (process.platform as string) === 'openharmony';
    }
    _buildWholeFile(file: Item) {
        return buildWholeFile(this.host, file);
    }
    _getSemanticWriteState() {
        return getSemanticWriteState(this.host);
    }
    _syncModeForStartup(reason: string, options: PreparationOptions = {}) {
        return this._syncMode(reason, {
            probeRetries: STARTUP_EMBEDDING_PROBE_RETRIES,
            rateLimitMaxRetries: 1,
            ...options
        });
    }
    _embedWithRetry(texts: string[]) {
        return embedWithRetry(this.host, texts);
    }
    _reconcileEmbeddingGeneration(candidate: RetrievalData) {
        return reconcileGeneration(this.host, candidate);
    }
    _resetVectorChunk(reason: string, options: SemanticResetOptions) {
        return resetProducts(this.host, reason, options);
    }

    async _probeCallOnce(dimensions: number | undefined, rateLimitMaxRetries = 3) {
        const vec = await withRateLimitRetry(() => LLM.embed('__filemgr_dim_probe__', dimensions), {
            maxRetries: rateLimitMaxRetries
        });
        return vec.length;
    }

    async _withProbeTimeout(promise: Promise<number>, timeoutMs: number | undefined) {
        if (!timeoutMs) {
            return promise;
        }

        let timer: ReturnType<typeof setTimeout> | null = null;
        try {
            return await Promise.race([
                promise,
                new Promise<never>((_, reject) => {
                    timer = setTimeout(
                        () => reject(new Error(`embedding probe timed out after ${timeoutMs}ms`)),
                        timeoutMs
                    );
                })
            ]);
        } finally {
            if (timer) {
                clearTimeout(timer);
            }
        }
    }

    async _probeDim(dimensions: number | undefined, options: ProbeOptions = {}) {
        const {
            probeTimeoutMs = Setting.getInstance().getDefaultEmbeddingModelInstance()!.getTimeoutMs(),
            probeRetries = 2,
            rateLimitMaxRetries = 3
        } = options;
        const maxAttempts = Math.max(1, probeRetries + 1);
        let lastErr;
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            try {
                return await this._withProbeTimeout(
                    this._probeCallOnce(dimensions, rateLimitMaxRetries),
                    probeTimeoutMs
                );
            } catch (value) {
                const err = value as Error & { status?: unknown };
                lastErr = err;
                if (!isTransientNetworkError(err)) throw err;
                if (attempt < maxAttempts - 1) {
                    logger.warn(
                        `[filemgr] probe transient error (attempt ${attempt + 1}/${maxAttempts}): ${err?.message ?? ''}, retrying...`
                    );
                    await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
                }
            }
        }
        throw lastErr;
    }

    _classifyFailure(err: any): Extract<ProbeResult, { ok: false }> {
        logger.warn(`[filemgr] probe failed: status=${err?.status ?? 'none'} msg=${err?.message ?? String(err)}`);
        return { ok: false, code: 'embedding_config_error' };
    }

    async _probeEmbedding(options: ProbeOptions = {}): Promise<ProbeResult> {
        try {
            const modelName = currentModelName();
            const nativeDim = await this._probeDim(undefined, options);
            if (!this._isOpenHarmony() || nativeDim <= OPENHARMONY_MAX_EMBED_DIM) {
                return { ok: true, dim: nativeDim, model_name: modelName, requestDim: null };
            }

            let reducedDim;
            try {
                reducedDim = await this._probeDim(OPENHARMONY_MAX_EMBED_DIM, options);
            } catch (value) {
                const err = value as Error & { status?: unknown };
                return this._classifyFailure(err);
            }

            if (reducedDim !== OPENHARMONY_MAX_EMBED_DIM) {
                return { ok: false, code: 'dim_unsupported' };
            }
            return {
                ok: true,
                dim: OPENHARMONY_MAX_EMBED_DIM,
                model_name: modelName,
                requestDim: OPENHARMONY_MAX_EMBED_DIM
            };
        } catch (value) {
            const err = value as Error & { status?: unknown };
            return this._classifyFailure(err);
        }
    }

    async _setProbeError(code: string) {
        return setProbeError(this.host, code);
    }

    async _clearProbeError() {
        return clearProbeError(this.host);
    }

    async _recordProbeResolution(probe: Extract<ProbeResult, { ok: true }>) {
        if (
            this.scannerState.embedding_request_dim === probe.requestDim &&
            this.scannerState._requestDimResolved === true
        ) {
            return;
        }
        this.scannerState.embedding_request_dim = probe.requestDim;
        this.scannerState._requestDimResolved = true;
        await this.host.saveState();
    }

    async _syncMode(reason: string, options: PreparationOptions = {}) {
        // A persisted model/generation describes the target, not a live connection.
        // Finish failed releases before deciding that the current mode can be reused.
        await this.host.retryClosures();
        const isCurrent = options.isCurrent ?? (() => true);
        if (!isCurrent()) return;
        this.host.refreshSettings();

        // Step 1: no embedding model configured
        let currentModelName;
        try {
            currentModelName = Setting.getInstance().getDefaultEmbeddingModelInstance()!.model_name;
        } catch {
            await this._clearProbeError();
            if (!isCurrent()) return;
            this.recoveryAlert = null;
            await this._demoteToBaseOnly(`${reason}: no embedding model configured`);
            return;
        }

        const currentBackend = selectStorageBackend('vector');
        const currentChunkBackend = selectStorageBackend('chunk');
        const openedBackends = this.mode === 'full' ? this.storage?.getSemanticBackends?.() : null;

        // Step 2: fast no-op — already full and state matches current setting (incl. vector backend)
        if (
            !this.upgrade &&
            (!this.scannerState.semantic_migration || this.cleanupDeferred) &&
            !options.forceProbe &&
            this.storage &&
            this.mode === 'full' &&
            !this.scannerState.semantic_reset_pending &&
            this.scannerState.embedding_model === currentModelName &&
            this.scannerState.vec_dim !== null &&
            this.scannerState.chunk_level === CHUNK_LEVEL &&
            this.scannerState.vector_backend === currentBackend &&
            this.scannerState.chunk_backend === currentChunkBackend &&
            openedBackends?.vector === currentBackend &&
            openedBackends.chunk === currentChunkBackend &&
            (!this._isOpenHarmony() || this.scannerState._requestDimResolved === true)
        ) {
            return;
        }

        // Step 3: probe
        const probe = await this._probeEmbedding(options);
        if (!isCurrent()) return;
        if (!probe.ok) {
            await this._setProbeError(probe.code);
            if (!isCurrent()) return;
            this.recoveryAlert = null;
            await this._demoteToBaseOnly(`${reason}: probe failed`);
            return;
        }
        await this._clearProbeError();
        if (!isCurrent()) return;
        await this._recordProbeResolution(probe);
        if (!isCurrent()) return;

        const hasEmbeddingInfo =
            this.scannerState.vec_dim !== null &&
            Number.isSafeInteger(this.scannerState.vec_dim) &&
            this.scannerState.vec_dim > 0 &&
            Boolean(this.scannerState.embedding_model) &&
            this.scannerState.chunk_level !== null;

        const hasBackendInfo = this.scannerState.vector_backend !== null;

        const effectiveStateBackend = hasBackendInfo
            ? this.scannerState.vector_backend
            : hasEmbeddingInfo && currentBackend !== 'lancedb'
              ? legacySemanticBackend()
              : null;

        const stateConsistent =
            hasEmbeddingInfo &&
            this.scannerState.embedding_model === probe.model_name &&
            this.scannerState.vec_dim === probe.dim &&
            this.scannerState.chunk_level === CHUNK_LEVEL;

        const migration = this.scannerState.semantic_migration;
        if (migration && 'creating' in migration && currentBackend !== 'lancedb')
            await this.savePatch({ semantic_migration: null });
        const matchingConfig = stateConsistent || !hasEmbeddingInfo;
        if (
            matchingConfig &&
            migration &&
            'pending_cleanup' in migration &&
            currentBackend !== 'lancedb' &&
            !this.scannerState.semantic_reset_pending
        ) {
            this.setUpgrade({ kind: 'retry' });
            return;
        }
        const configChanged =
            (Boolean(this.scannerState.embedding_model) && this.scannerState.embedding_model !== probe.model_name) ||
            (Number.isSafeInteger(this.scannerState.vec_dim) &&
                (this.scannerState.vec_dim ?? 0) > 0 &&
                this.scannerState.vec_dim !== probe.dim) ||
            (Boolean(this.scannerState.chunk_level) && this.scannerState.chunk_level !== CHUNK_LEVEL);
        if (currentBackend === 'lancedb') {
            if (configChanged && this.scannerState.semantic_reset_pending) {
                // Change the target generation, then resume the pending reset with its lock checks.
                await advanceGeneration(this.host, {
                    embedding_model: probe.model_name,
                    vec_dim: probe.dim,
                    chunk_level: CHUNK_LEVEL
                });
                return this.prepareLance(probe, true, options);
            }
            if (!configChanged) return this.prepareLance(probe, stateConsistent, options);
        }
        this.recoveryAlert = null;
        if (stateConsistent) {
            if (!hasBackendInfo) {
                this.scannerState.vector_backend = effectiveStateBackend;
                this.scannerState.chunk_backend = effectiveStateBackend;
                await this.host.saveState();
            }
            // 3b: state matches probe — try to reuse existing vector/chunk data
            try {
                await this._openFull(probe.dim);
            } catch (value) {
                // A resumed reset already owns its generation; preserve its failure
                // and completion marker instead of starting another invalidation.
                await this._recoverFullOpen(value, probe.dim);
            }
        } else if (!hasEmbeddingInfo && !(currentBackend === 'lancedb' && configChanged)) {
            // 3c: state missing — record probe info first, then try to reuse
            logger.info(
                `[filemgr] syncEmbeddingMode: state missing, recording probe (dim=${probe.dim}, model=${probe.model_name}, backend=${currentBackend})`
            );
            this.scannerState.vec_dim = probe.dim;
            this.scannerState.embedding_model = probe.model_name;
            this.scannerState.chunk_level = CHUNK_LEVEL;
            // No prior model metadata: record actual backends only after factories open.
            this.scannerState.vector_backend = null;
            this.scannerState.chunk_backend = null;
            await this.host.saveState();
            try {
                await this._openFull(probe.dim);
            } catch (value) {
                await this._recoverFullOpen(value, probe.dim);
            }
        } else {
            const reasonCode =
                effectiveStateBackend !== currentBackend ? 'vector_backend_changed' : 'embedding_config_changed';
            // 3d: state inconsistent — model/dim/chunk_level/backend changed, existing vectors invalid
            logger.info(
                `[filemgr] syncEmbeddingMode: state inconsistent (stored: dim=${this.scannerState.vec_dim}, model=${this.scannerState.embedding_model}, backend=${effectiveStateBackend}; probe: dim=${probe.dim}, model=${probe.model_name}, backend=${currentBackend}), reason=${reasonCode}, resetting`
            );
            await this._resetVectorChunk(reasonCode, {
                dim: probe.dim,
                mode: 'full',
                embeddingState: {
                    vec_dim: probe.dim,
                    embedding_model: probe.model_name,
                    chunk_level: CHUNK_LEVEL,
                    vector_backend: currentBackend,
                    chunk_backend: currentChunkBackend
                }
            });
        }
        this.setUpgrade(null);
    }

    async _demoteToBaseOnly(reason: string) {
        return demoteToBaseOnly(this.host, reason);
    }
    async _recoverFullOpen(error: unknown, dim: number) {
        if (this.scannerState.semantic_reset_pending) throw error;
        const failure = getStorageInitializationFailure(error);
        if (error instanceof LanceDbLoadError && !failure?.cleanupFailures.length) {
            return this._demoteToBaseOnly(error.message);
        }
        const recovery = initializationRecovery(error);
        if (!recovery) throw error;
        if (recovery === 'full') return this.host.rebuildAllStorage('base_init_failed');
        return this._resetVectorChunk(recovery === 'compatibility' ? 'embedding_config_changed' : 'open_full_failed', {
            dim,
            mode: 'full'
        });
    }
    async _openFull(dim: number) {
        await this.host.retryClosures();
        if (this.scannerState.semantic_reset_pending) {
            const reason =
                this.scannerState.last_rebuild_event?.status === 'failed'
                    ? (this.scannerState.last_rebuild_event.reason ?? 'embedding_config_changed')
                    : 'embedding_config_changed';
            return this._resetVectorChunk(reason, { dim, mode: 'full', resume: true });
        }
        if (this.mode === 'full' && this.storage) return;
        logger.info(`[filemgr] _openFull: dim=${dim}`);
        await this.host.replaceStorage({ dim, mode: 'full' }, async (candidate): Promise<CandidateDecision> => {
            const actual = candidate.getSemanticBackends();
            const expectedChunk = this.scannerState.chunk_backend ?? this.scannerState.vector_backend;
            if (this.scannerState.vector_backend === null) {
                await this.host.writeStateSnapshot(
                    { vector_backend: actual.vector, chunk_backend: actual.chunk },
                    () => {
                        this.scannerState.vector_backend = actual.vector;
                        this.scannerState.chunk_backend = actual.chunk;
                    }
                );
            } else if (actual.vector !== this.scannerState.vector_backend || actual.chunk !== expectedChunk) {
                return {
                    publish: false,
                    afterDiscard: () =>
                        this._resetVectorChunk('vector_backend_changed', {
                            dim,
                            mode: 'full',
                            embeddingState: { vector_backend: actual.vector, chunk_backend: actual.chunk }
                        })
                };
            }
            await this._reconcileEmbeddingGeneration(candidate);
            return { publish: true };
        });
    }
    async _prepareReadonly() {
        const dim = this.scannerState.vec_dim ?? 1024;
        await this.host.openReadonly(
            dim,
            async (base, probeFull) => {
                const baseProbe = await base.probeBaseIndexStore();
                logger.info(`[filemgr] readonly probe base result=${baseProbe}`);
                if (baseProbe === 'missing') return { deferredReason: 'missing_base_index' };
                if (baseProbe === 'open_failed') return { deferredReason: 'open_failed' };
                const migration = this.scannerState.semantic_migration;
                const hasEmbeddingState = Boolean(
                    this.scannerState.embedding_model &&
                    this.scannerState.vec_dim &&
                    !this.scannerState.semantic_reset_pending &&
                    !(migration && ('creating' in migration || 'discarding' in migration))
                );
                if (hasEmbeddingState) {
                    const semanticProbe = await probeFull();
                    const vectorProbe = semanticProbe.VectorIndexer ?? 'missing';
                    const chunkProbe = semanticProbe.ChunkIndexer ?? 'missing';
                    logger.info(
                        `[filemgr] readonly probe semantic vector=${vectorProbe} chunk=${chunkProbe} embeddingModel=${this.scannerState.embedding_model ?? 'none'} dim=${dim}`
                    );
                    if (vectorProbe === 'exists' && chunkProbe === 'exists') return { mode: 'full' };
                    if (vectorProbe === 'open_failed' || chunkProbe === 'open_failed')
                        logger.warn(
                            `[filemgr] readonly semantic probe failed; falling back to base-only vector=${vectorProbe} chunk=${chunkProbe}`
                        );
                }
                return { mode: 'base-only' };
            },
            (candidate) => {
                const actual = candidate.getSemanticBackends();
                const recorded = this.scannerState.vector_backend;
                const recordedChunk = this.scannerState.chunk_backend ?? recorded;
                return !recorded || (actual.vector === recorded && actual.chunk === recordedChunk);
            }
        );
    }
}
