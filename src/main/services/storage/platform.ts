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

import { createRequire } from 'module';

const backends = {
    desktop: {
        base: 'native',
        bm25: 'native',
        tag: 'native',
        vector: 'lancedb',
        chunk: 'lancedb',
        tokenizer: 'native'
    },
    wasm: { base: 'wasm', bm25: 'wasm', tag: 'wasm', vector: 'wasm', chunk: 'wasm', tokenizer: 'wasm' },
    arkdata: {
        base: 'arkdata',
        bm25: 'arkdata',
        tag: 'arkdata',
        vector: 'arkdata',
        chunk: 'arkdata',
        tokenizer: 'harmonyos-intl'
    }
} as const;

export interface StoragePlatform {
    platform?: string;
    arch?: string;
}

export function selectStorageBackend<Purpose extends keyof typeof backends.desktop>(
    purpose: Purpose,
    { platform = process.platform, arch = process.arch }: StoragePlatform = {}
) {
    if (platform === 'openharmony') return backends.arkdata[purpose];
    if (platform === 'win32' && arch === 'arm64') return backends.wasm[purpose];
    return backends.desktop[purpose];
}

export interface StorageInitializationCleanup {
    readonly error: unknown;
    close(): void | Promise<void>;
}

export type RetainStorageInitializationCleanup = (cleanup: StorageInitializationCleanup) => void;

// Transfer only cleanup capability to the existing caller; never retain resources globally.
export function handoffStorageInitializationCleanup(
    error: unknown,
    close: StorageInitializationCleanup['close'],
    retain?: RetainStorageInitializationCleanup
): void {
    try {
        retain?.({ error, close });
    } catch (handoffError) {
        recordStorageCleanupFailure(error, handoffError);
    }
}

export interface StorageInitializationFailure {
    indexer?: string;
    backend?: 'native' | 'wasm' | 'arkdata' | 'lancedb';
    operation?: 'initialize' | 'close' | 'delete';
    cause: unknown;
    cleanupFailures: ReadonlyArray<{ indexer?: string; error: unknown }>;
}

// Keep diagnostic context without replacing (or mutating) the original error.
// Resource ownership and recovery policy stay with their existing callers.
const initializationFailures = new WeakMap<object, StorageInitializationFailure>();

export function getStorageInitializationFailure(error: unknown): Readonly<StorageInitializationFailure> | undefined {
    return error !== null && typeof error === 'object' ? initializationFailures.get(error) : undefined;
}

export function recordStorageInitializationFailure(
    error: unknown,
    source: Pick<StorageInitializationFailure, 'indexer' | 'backend' | 'operation'>
): void {
    if (error === null || typeof error !== 'object') return;
    const previous = initializationFailures.get(error);
    initializationFailures.set(error, {
        cause: (error as { cause?: unknown }).cause ?? error,
        cleanupFailures: previous?.cleanupFailures ?? [],
        ...previous,
        ...source
    });
}

export function recordStorageCleanupFailure(error: unknown, cleanupError: unknown, indexer?: string): void {
    recordStorageInitializationFailure(error, {});
    if (error === null || typeof error !== 'object') return;
    const previous = initializationFailures.get(error)!;
    initializationFailures.set(error, {
        ...previous,
        cleanupFailures: [...previous.cleanupFailures, { indexer, error: cleanupError }]
    });
}

function getNativeSqliteErrorDetails(error: unknown): { code: string; message: string } {
    const err = error as { code?: unknown; message?: unknown } | null | undefined;
    return {
        code: String(err?.code ?? ''),
        message: String(err?.message ?? error ?? '')
    };
}

export class SqliteVecLoadError extends Error {
    constructor(cause: unknown) {
        const { message } = getNativeSqliteErrorDetails(cause);
        // 文案里保留 sqlite-vec：跨 bundle 时 instanceof 可能失效，靠 message 规则兜底。
        super(`Failed to load the sqlite-vec extension: ${message}`, { cause });
        this.name = 'SqliteVecLoadError';
    }
}

export function isNativeSqliteUnavailable(error: unknown): boolean {
    if (error instanceof SqliteVecLoadError) return true;
    const { code, message } = getNativeSqliteErrorDetails(error);
    const lower = message.toLowerCase();

    if (lower.includes('could not locate the bindings file')) return true;
    if (lower.includes('better_sqlite3.node') || lower.includes('better-sqlite3')) return true;
    if (lower.includes('sqlite-vec') || lower.includes('sqlite_vec')) return true;
    if ((code === 'MODULE_NOT_FOUND' || code === 'ERR_DLOPEN_FAILED') && lower.includes('sqlite')) return true;
    return false;
}

// State files without backend fields predate ArkData and LanceDB.
export function legacySemanticBackend() {
    return (process.platform as string) === 'openharmony' || (process.platform === 'win32' && process.arch === 'arm64')
        ? 'wasm'
        : 'native';
}

export function resolveSqliteVecExtensionPath(extensionPath: string): string {
    // SQLite loads through the OS, which cannot resolve Electron's virtual ASAR paths.
    return extensionPath.replace(/([/\\])app\.asar([/\\])/, '$1app.asar.unpacked$2');
}

export function getSqliteVecExtensionPath(): string {
    const require = createRequire(import.meta.url);
    const sqliteVec = require('sqlite-vec') as typeof import('sqlite-vec');
    return resolveSqliteVecExtensionPath(sqliteVec.getLoadablePath());
}

export function loadSqliteVec(db: { loadExtension(extensionPath: string): void }): void {
    try {
        db.loadExtension(getSqliteVecExtensionPath());
    } catch (error) {
        throw new SqliteVecLoadError(error);
    }
}
