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

import type { BaseStorage } from '../../../services/storage/abstract-storage.js';
export type { Item } from '../../../services/storage/abstract-storage.js';

export interface RebuildEvent {
    type: 'full' | 'vector';
    reason: string;
    status: 'completed' | 'failed';
    ts: number;
    message?: string;
}

export type UpgradeState = (
    | { kind: 'copying'; percent?: number }
    | { kind: 'retry' }
    | { kind: 'rebuild'; blockedBy?: 'source' | 'model' | 'space' }
    | { kind: 'space'; requiredBytes: number; availableBytes: number }
) & { requestId?: string };
export type MigrationRecord = { creating: true } | { pending_cleanup: ('vector' | 'chunk')[] } | { discarding: true };

export interface EmbeddingState {
    semantic_migration?: MigrationRecord | null;
    embedding_generation: number;
    semantic_reset_pending: boolean;
    vec_dim: number | null;
    embedding_model: string | null;
    vector_backend: string | null;
    chunk_backend: string | null;
    last_embedding_task_at: number | null;
    chunk_level: string | null;
    embedding_request_dim: number | null;
    _requestDimResolved: boolean;
    embedded_migrated: boolean;
    probe_error: { code: string; ts: number } | null;
    last_rebuild_event: RebuildEvent | null;
}

export type EmbeddingErrorKind = 'quota' | 'config' | 'file' | 'transient' | 'unknown';

export interface EmbeddingFailure {
    kind: EmbeddingErrorKind;
    code: string;
    retryable: boolean;
    scope: 'file' | 'global';
    status: number | null;
    message: unknown;
}

export type RetrievalMode = 'full' | 'base-only';
export type InitializationRecovery = 'full' | 'semantic' | 'compatibility' | null;

export type RetrievalData = Pick<
    BaseStorage,
    | 'search'
    | 'searchScope'
    | 'searchVectorMeta'
    | 'upsert'
    | 'update'
    | 'delete'
    | 'clearIndexerForItem'
    | 'countGrouped'
    | 'getStatus'
    | 'getSemanticBackends'
    | 'getSemanticWriteState'
    | 'getMaintenanceStatus'
    | 'triggerMaintenance'
    | 'probeBaseIndexStore'
    | 'probeIndexers'
> & { readonly identity: object };

export interface EmbeddingStateAccess {
    readState(): EmbeddingState;
    saveState(): Promise<void>;
    writeStateSnapshot(patch: Partial<EmbeddingState>, commit: () => void): Promise<void>;
    invalidateCounts(): void;
    notifyStateChanged(reason?: string): void;
}

export interface RetrievalAccess extends EmbeddingStateAccess {
    data(intent?: 'read' | 'write'): RetrievalData | null;
    mode(): RetrievalMode;
}

export interface EmbeddingChunk {
    id: string;
    text: string;
}

export const CODES = {
    EMBED_UNAVAILABLE: 'EMBED_UNAVAILABLE',
    EMBED_API_DOWN: 'EMBED_API_DOWN',
    INDEX_NOT_READY: 'INDEX_NOT_READY',
    INDEX_UPGRADING: 'INDEX_UPGRADING',
    INDEX_UPGRADE_REQUIRED: 'INDEX_UPGRADE_REQUIRED',
    SEMANTIC_PARTIAL: 'SEMANTIC_PARTIAL',
    SEARCH_FAILED: 'SEARCH_FAILED',
    SEARCH_PARTIAL: 'SEARCH_PARTIAL',
    BM25_SEARCH_TIMEOUT: 'BM25_SEARCH_TIMEOUT',
    INVALID_SCOPE: 'INVALID_SCOPE'
};

export type FileSearchScope = { type: 'path'; path: string } | { type: 'paths'; paths: string[] };
export interface RetrievalSearchOptions {
    topK?: number;
    scope?: FileSearchScope;
}
export interface RetrievalSearchResult<T = unknown> {
    query: string;
    results: T[];
    totalHits: number;
    warning?: string;
    code?: string;
}
export interface SemanticSearchContext {
    storage: object;
    generation: number;
    model: string | null;
    dim: number | null;
    chunkLevel: string | null;
    vectorBackend: string | null;
    chunkBackend: string | null;
}
export type PreparedSearchQuery =
    { query: string; context: SemanticSearchContext; vector: number[] } | { query: string; code: string | undefined };
export interface RetrievalSearchAccess extends RetrievalAccess {
    formatSearchResult<T>(query: string, results: T[], totalHits: number, code?: string): RetrievalSearchResult<T>;
}

export interface ProbeOptions {
    probeTimeoutMs?: number;
    probeRetries?: number;
    rateLimitMaxRetries?: number;
}
export type ProbeResult =
    { ok: true; dim: number; model_name: string; requestDim: number | null } | { ok: false; code: string };
export interface PrepareRequest {
    context: Readonly<Record<string, unknown>>;
    reason: string;
    role: 'read' | 'write' | 'maintenance';
    startup?: boolean;
    forceProbe?: boolean;
}
export interface StorageAssembly {
    dim: number;
    mode: RetrievalMode;
}
export type CandidateDecision = { publish: true } | { publish: false; afterDiscard: () => Promise<void> };
export type ReadonlySelection = { mode: RetrievalMode } | { deferredReason: 'missing_base_index' | 'open_failed' };
export interface RecoveryAlert {
    code: string;
    data?: { path: string };
}
export interface RetrievalHost extends RetrievalSearchAccess {
    readonly storageDirectory: string;
    prepareFullTextRecovery(): Promise<void>;
    retainMigrationCleanup: import('../../../services/storage/platform.js').RetainStorageInitializationCleanup;
    rebuildAllStorage(reason: string): Promise<void>;
    persistRebuildEvent(failure: unknown): Promise<void>;
    refreshSettings(): void;
    retryClosures(): Promise<void>;
    replaceStorage(
        request: StorageAssembly,
        prepare?: (candidate: RetrievalData) => Promise<CandidateDecision>
    ): Promise<void>;
    resetStorage(
        request: StorageAssembly & { protectLegacyWasm: boolean },
        reconcile: (candidate: RetrievalData) => Promise<void>,
        complete: (candidate: RetrievalData) => Promise<void>
    ): Promise<void>;
    openReadonly(
        dim: number,
        select: (
            base: RetrievalData,
            probeFull: () => ReturnType<RetrievalData['probeIndexers']>
        ) => Promise<ReadonlySelection>,
        compatible: (candidate: RetrievalData) => boolean
    ): Promise<void>;
}
export interface SemanticResetOptions extends StorageAssembly {
    embeddingState?: Partial<EmbeddingState>;
    resume?: boolean;
}
export type ProductRequest =
    | ({ kind: 'semantic-reset'; reason: string } & SemanticResetOptions)
    | { kind: 'reconcile-current' }
    | { kind: 'full-invalidation'; embeddingState?: Partial<EmbeddingState> };
export type BuildStepResult =
    | { kind: 'completed' }
    | { kind: 'skipped'; reason: 'input_changed' | 'write_limited' }
    | { kind: 'failed'; error: unknown; failure: EmbeddingFailure; consecutiveFailure: boolean }
    | { kind: 'unavailable'; reason: string }
    | { kind: 'yield' }
    | { kind: 'wait' };
export interface FileRules {
    initializationRecovery(error: unknown): InitializationRecovery;
    baseAssembly(fresh?: boolean): StorageAssembly;
    fullResetPatch(openFailed: boolean): Partial<EmbeddingState>;
    canBuild(): boolean;
    pendingConditions(embedded: number): import('../../../services/storage/abstract-storage.js').FilterCondition[];
    rootGroupCounts(values: Record<string, unknown>, count: number): { embedded_count: number; failed_count: number };
    globalGroupEmbedded(values: Record<string, unknown>, count: number): number;
    taskFinishedPatch(at: number): Partial<EmbeddingState>;
    defaultState(): EmbeddingState;
    normalizeState(state: EmbeddingState, parsed: unknown): void;
    queryConditions(options: {
        requireEmbedded?: boolean;
        embeddingGeneration?: number;
    }): import('../../../services/storage/abstract-storage.js').FilterCondition[];
    semanticWriteState(): ReturnType<RetrievalData['getSemanticWriteState']>;
}
export interface DocumentRetrieval {
    prepare(request: PrepareRequest): Promise<void>;
    discardFailedMigration(): Promise<boolean>;
    buildStep(file: import('../../../services/storage/abstract-storage.js').Item): Promise<BuildStepResult>;
    prepareSearchQuery(query: string, context: SemanticSearchContext | null): Promise<PreparedSearchQuery>;
    searchNames(query: string | PreparedSearchQuery, options?: RetrievalSearchOptions): Promise<RetrievalSearchResult>;
    searchContent(
        query: string | PreparedSearchQuery,
        options?: RetrievalSearchOptions
    ): Promise<RetrievalSearchResult>;
    captureSearchContext(): SemanticSearchContext | null;
    isSearchContextCurrent(context: SemanticSearchContext | null | undefined): boolean;
    rebuildProducts(request: ProductRequest): Promise<void>;
    getFilePatch(
        event: 'content-changed' | 'reference-only'
    ): Partial<import('../../../services/storage/abstract-storage.js').Item>;
    getFileRules(): FileRules;
    getRuntimeState(): RuntimeState;
    waitForMaintenance?(identity: object): Promise<void>;
    dispose(): Promise<void>;
}

export interface RuntimeState {
    upgrade?: UpgradeState | null;
    recoveryAlert?: RecoveryAlert | null;
    writeShortfallBytes?: number;
    maintenanceShortfallBytes?: number;
    closingMaintenance?: boolean;
    mode: RetrievalMode;
    available: boolean;
    resetPending: boolean;
    probeError: EmbeddingState['probe_error'];
    lastEmbeddingTaskAt: number | null;
    readonly modelConfigured: boolean;
    readonly baseOnlyAlert: string;
}
