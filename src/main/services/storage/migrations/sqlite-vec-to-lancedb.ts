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

import { execFile, type ExecFileException } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { getOpendeskDirectory } from '../../../utils/setting.js';
import { fileURLToPath } from 'node:url';
import type DatabaseType from 'better-sqlite3';
import type { Table } from '@opendesk-community/lancedb';
import type { VectorIndexRecord } from '../vector-indexer.js';
import type { ChunkIndexRecord } from '../chunk-indexer.js';
import {
    getSqliteVecExtensionPath,
    loadSqliteVec,
    selectStorageBackend,
    type RetainStorageInitializationCleanup
} from '../platform.js';
import { toWasmDbPath } from '../wasm-path.js';
import {
    lanceDirOf,
    releaseLanceHandles,
    verifyLanceTable,
    withReadonlyLanceTable,
    WRITE_FLOOR_BYTES
} from '../lance-maintenance-core.js';

export const migrationTargets = ['vector', 'chunk'] as const;
export type MigrationTarget = (typeof migrationTargets)[number];
type Backends = Record<MigrationTarget, string | null>;
type Counts = Record<MigrationTarget, number>;
type SourceRecord = ChunkIndexRecord | VectorIndexRecord;
type Inspection = { kind: 'not_applicable' | 'absent' | 'rebuild' } | { kind: 'native'; counts: Counts };
const require = createRequire(import.meta.url);
const tableNames = { vector: 'vectors', chunk: 'chunks' };
const keys = { vector: 'vector_id', chunk: 'chunk_pk' };
const fields = {
    vector: ['vector_id', 'item_id', 'item_type'],
    chunk: ['chunk_pk', 'item_id', 'chunk_id', 'chunk_text']
};

class InvalidSource extends Error {}
export class MigrationSpaceError extends Error {
    constructor(
        readonly requiredBytes: number,
        readonly availableBytes: number
    ) {
        super('Insufficient space for vector migration');
    }
}

function sourcePath(directory: string, target: MigrationTarget) {
    if (!migrationTargets.includes(target)) throw new Error('Invalid migration target');
    return path.join(directory, target + '-index.db');
}

function stat(file: string) {
    try {
        return fs.lstatSync(file);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    }
}

function closeSource(db: DatabaseType.Database, retainCleanup?: RetainStorageInitializationCleanup) {
    try {
        db.close();
    } catch (error) {
        retainCleanup?.({
            error,
            close: () => {
                db.close();
            }
        });
        throw error;
    }
}

function openSource(file: string, retainCleanup?: RetainStorageInitializationCleanup) {
    const Database = require('better-sqlite3') as typeof DatabaseType;
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
        loadSqliteVec(db);
        db.exec('BEGIN');
        return db;
    } catch (error) {
        closeSource(db, retainCleanup);
        throw error;
    }
}

function readRow(db: DatabaseType.Database, target: MigrationTarget, id?: string) {
    const key = keys[target];
    const columns = fields[target].map((field) => 'm.' + field).join(', ');
    const sql =
        'SELECT ' +
        columns +
        ', v.repr FROM ' +
        target +
        '_index_meta m CROSS JOIN ' +
        target +
        '_index_vec v WHERE v.' +
        key +
        ' = m.' +
        key;
    return (
        id === undefined ? db.prepare(sql + ' LIMIT 1').get() : db.prepare(sql + ' AND m.' + key + ' = ?').get(id)
    ) as Record<string, any> | undefined;
}

function sourceCount(db: DatabaseType.Database, target: MigrationTarget) {
    const count = (suffix: string) =>
        Number(
            db
                .prepare('SELECT count(*) FROM ' + target + '_index_' + suffix)
                .pluck()
                .get()
        );
    const n = count('meta');
    if (count('vec') !== n || Boolean(readRow(db, target)) !== n > 0) throw new InvalidSource('Unpaired source rows');
    return n;
}

function invalidMigrationSource(error: unknown) {
    const e = error as NodeJS.ErrnoException;
    return (
        error instanceof InvalidSource ||
        e?.code === 'SQLITE_CORRUPT' ||
        e?.code === 'SQLITE_NOTADB' ||
        (e?.code === 'SQLITE_ERROR' && /no such (table|column):/.test(e.message))
    );
}

// A native extension can terminate its process during initialization (SIGILL on some x64 runtimes).
// The helper sees only an in-memory database. Mark the load so a launcher failure stays retryable.
export async function canLoadSourceExtension(): Promise<boolean> {
    let extension: string;
    try {
        extension = getSqliteVecExtensionPath();
    } catch {
        return false;
    }
    const probe = `
        const db = new (require(process.argv[1]))(':memory:');
        const { writeSync } = require('node:fs');
        writeSync(1, 'FILEMGR_PROBE_LOADING\\n');
        try { db.loadExtension(process.argv[2]); } catch { process.exitCode = 2; }
        db.close();
        if (!process.exitCode) writeSync(1, 'FILEMGR_PROBE_READY\\n');
    `;
    try {
        const { stdout } = await promisify(execFile)(
            process.execPath,
            ['-e', probe, require.resolve('better-sqlite3'), extension],
            {
                env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
                encoding: 'utf8',
                windowsHide: true,
                timeout: 30000
            }
        );
        if (!stdout.split('\n').includes('FILEMGR_PROBE_READY')) throw new Error('Incomplete sqlite-vec probe');
        return true;
    } catch (error) {
        const failure = error as ExecFileException & { stdout?: string };
        const illegalInstruction =
            failure.signal === 'SIGILL' ||
            (process.platform === 'win32' && typeof failure.code === 'number' && failure.code >>> 0 === 0xc000001d);
        if (
            !failure.killed &&
            failure.stdout?.split('\n').includes('FILEMGR_PROBE_LOADING') &&
            (failure.code === 2 || illegalInstruction)
        )
            return false;
        throw error;
    }
}

// Include sidecars even when their main database has already disappeared.
export function existingIndexArtifacts(directory: string, target: MigrationTarget | 'bm25') {
    const file = path.join(directory, target + '-index.db');
    const wasm = toWasmDbPath(file);
    const sqlite = ['', '-wal', '-shm', '-journal'];
    const candidates = [
        ...sqlite.map((suffix) => file + suffix),
        ...[...sqlite, '.lock'].map((suffix) => wasm + suffix)
    ];
    if (target !== 'bm25') {
        candidates.push(lanceDirOf(file), file + '.hnsw.json', wasm + '.hnsw.json', wasm + '.hnsw.json.tmp');
    }
    return candidates.filter((candidate) => stat(candidate));
}

export async function inspectMigration(
    directory: string,
    recorded: Backends,
    retainCleanup?: RetainStorageInitializationCleanup,
    configMatches = true
): Promise<Inspection> {
    if (migrationTargets.some((target) => selectStorageBackend(target) !== 'lancedb'))
        return { kind: 'not_applicable' };
    const paths = migrationTargets.map((target) => sourcePath(directory, target));
    const artifacts = migrationTargets.flatMap((target) => existingIndexArtifacts(directory, target));
    if (!artifacts.length) return { kind: recorded.vector || recorded.chunk ? 'rebuild' : 'absent' };
    if (
        !configMatches ||
        migrationTargets.some((target) => recorded[target] !== 'native') ||
        artifacts.some((file) => paths.some((native) => file.startsWith(toWasmDbPath(native)))) ||
        paths.some((file) => !stat(file)?.isFile())
    ) {
        return { kind: 'rebuild' };
    }
    if (!(await canLoadSourceExtension())) throw new Error('Source sqlite-vec extension unavailable');
    const counts = { vector: 0, chunk: 0 };
    try {
        for (const target of migrationTargets) {
            const db = openSource(sourcePath(directory, target), retainCleanup);
            try {
                counts[target] = sourceCount(db, target);
            } finally {
                closeSource(db, retainCleanup);
            }
        }
    } catch (error) {
        if (invalidMigrationSource(error)) return { kind: 'rebuild' };
        throw error;
    }
    return { kind: 'native', counts };
}

function availableBytes(directory: string) {
    const info = fs.statfsSync(directory);
    return info.bavail * info.bsize;
}

function clearMigrationTargets(directory: string) {
    for (const target of migrationTargets) {
        fs.rmSync(lanceDirOf(sourcePath(directory, target)), { recursive: true, force: true });
    }
}

export function discardNativeMigration(directory: string) {
    clearMigrationTargets(directory);
    for (const target of migrationTargets) cleanNativeSource(directory, target);
}

async function schemaMatches(table: Table, target: MigrationTarget, dim: number) {
    const schema = await table.schema();
    const names = new Set(schema.fields.map((field) => field.name));
    const repr = schema.fields.find((field) => field.name === 'repr');
    return (
        fields[target].every((name) => names.has(name)) && repr && 'listSize' in repr.type && repr.type.listSize === dim
    );
}

async function copiedContentsMatch(
    file: string,
    target: MigrationTarget,
    dim: number,
    source: DatabaseType.Database,
    ids: string[],
    retainCleanup?: RetainStorageInitializationCleanup
) {
    return withReadonlyLanceTable(
        file,
        tableNames[target],
        async (table) => {
            if (!(await schemaMatches(table, target, dim))) return false;
            if (!ids.length) return true;
            const key = keys[target];
            const quoted = ids.map((id) => "'" + id.replaceAll("'", "''") + "'");
            const rows = await table
                .query()
                .where(key + ' IN (' + quoted.join(',') + ')')
                .limit(ids.length)
                .toArray();
            return ids.every((id) => {
                const old = readRow(source, target, id);
                const row = rows.find((r) => r[key] === id);
                if (!old || !row || !fields[target].every((field) => old[field] === row[field])) return false;
                const repr: Float32Array = row.repr.toArray();
                return Buffer.from(repr.buffer, repr.byteOffset, repr.byteLength).equals(old.repr);
            });
        },
        { retainCleanup }
    );
}

async function copyTable(
    file: string,
    target: MigrationTarget,
    db: DatabaseType.Database,
    dim: number,
    count: number,
    batchSize: number,
    progress: (n: number) => void,
    retainCleanup?: RetainStorageInitializationCleanup
) {
    // Keep module loading lazy on platforms which do not ship native SQLite.
    const filename =
        target === 'vector'
            ? new (await import('../vector-index-db-lancedb.js')).VectorIndexDBLancedb(file, dim, {
                  migrationWriter: true
              })
            : null;
    const body =
        target === 'chunk'
            ? new (await import('../chunk-index-db-lancedb.js')).ChunkIndexDBLancedb(file, dim, {
                  migrationWriter: true
              })
            : null;
    const writer = (filename ?? body)!;
    const sampleOffsets = new Set<number>();
    if (count > 0) {
        sampleOffsets.add(0);
        sampleOffsets.add(count - 1);
        // Floyd's sampling algorithm picks up to 16 distinct interior rows without scanning the table.
        for (let end = Math.max(1, count - 17); end < count - 1; end++) {
            const random = 1 + Math.floor(Math.random() * end);
            sampleOffsets.add(sampleOffsets.has(random) ? end : random);
        }
    }
    const ids: string[] = [];
    let n = 0;
    try {
        await writer.getStoredDim();
        // SQLite 元数据和 vec0 表各自约束主键唯一，游标按主键一对一连接，可直接追加。
        const batches =
            target === 'vector'
                ? (await import('../vector-index-db.js')).readVectorBatches(db, batchSize)
                : (await import('../chunk-index-db.js')).readChunkBatches(db, batchSize);
        for (const batch of batches) {
            for (const row of batch as SourceRecord[]) {
                if (row.repr.length !== dim) throw new InvalidSource('Unexpected source dimension');
                if (sampleOffsets.has(n)) ids.push('vector_id' in row ? row.vector_id : row.chunk_pk);
                n++;
            }
            if (filename) await filename.appendMigrationBatch(batch as VectorIndexRecord[]);
            else await body!.appendMigrationBatch(batch as ChunkIndexRecord[]);
            progress(n);
        }
        if (n !== count) throw new InvalidSource('Source primary keys do not match');
    } finally {
        await releaseLanceHandles(() => writer.close(), retainCleanup);
    }
    const saved = await verifyLanceTable(file, tableNames[target], { retainCleanup });
    return (
        saved &&
        saved.rows === n &&
        saved.dim === (n ? dim : null) &&
        (await copiedContentsMatch(file, target, dim, db, ids, retainCleanup))
    );
}

export async function copyNativeVectors(
    directory: string,
    dim: number,
    counts: Counts,
    progress: (done: number, total: number) => void,
    batchSize = 500,
    retainCleanup?: RetainStorageInitializationCleanup
) {
    if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw new RangeError('Invalid migration batch size');
    const files = migrationTargets.map((target) => sourcePath(directory, target));
    clearMigrationTargets(directory);
    const sourceBytes = files.reduce((n, file) => n + (stat(file)?.size ?? 0) + (stat(file + '-wal')?.size ?? 0), 0);
    const required = WRITE_FLOOR_BYTES + Math.ceil(1.2 * sourceBytes);
    const available = availableBytes(directory);
    if ((counts.vector || counts.chunk) && available < required) throw new MigrationSpaceError(required, available);
    let done = 0;
    try {
        for (const target of migrationTargets) {
            const file = sourcePath(directory, target);
            const db = openSource(file, retainCleanup);
            try {
                if (sourceCount(db, target) !== counts[target]) throw new Error('Source changed before copying');
                const copy = () =>
                    copyTable(
                        file,
                        target,
                        db,
                        dim,
                        counts[target],
                        batchSize,
                        (n) => progress(done + n, counts.vector + counts.chunk),
                        retainCleanup
                    );
                // 仅在校验返回 false 时重建后重试，写入抛错直接结束本轮。
                if (!(await copy())) {
                    fs.rmSync(lanceDirOf(file), { recursive: true, force: true });
                    if (!(await copy())) throw new Error('Vector migration verification failed: ' + target);
                }
            } finally {
                closeSource(db, retainCleanup);
            }
            done += counts[target];
        }
    } catch (error) {
        if ((error as Error)?.name !== 'DiskFullError' && (error as NodeJS.ErrnoException)?.code !== 'ENOSPC')
            throw error;
        clearMigrationTargets(directory);
        throw new MigrationSpaceError(required, availableBytes(directory));
    }
}

export async function verifyMigrationTargets(
    directory: string,
    dim: number,
    retainCleanup?: RetainStorageInitializationCleanup
) {
    for (const target of migrationTargets) {
        const file = sourcePath(directory, target);
        if (!stat(lanceDirOf(file))?.isDirectory()) return false;
        try {
            const usable = await withReadonlyLanceTable(
                file,
                tableNames[target],
                async (table) => {
                    if (!(await schemaMatches(table, target, dim))) return false;
                    const rows = await table.query().select(['repr']).limit(1).toArray();
                    return !rows.length || rows[0].repr?.length === dim;
                },
                { retainCleanup }
            );
            if (!usable) return false;
        } catch (error) {
            // The SDK exposes both I/O and format errors as GenericFailure.
            // Only positive evidence of malformed data permits rebuilding.
            const failure = error as NodeJS.ErrnoException;
            if (
                failure.code === 'GenericFailure' &&
                /^lance error: LanceError\((CorruptFile\)|IO\): does not have sufficient data, len:)/i.test(
                    failure.message
                )
            )
                return false;
            throw error;
        }
    }
    return true;
}

export function cleanNativeSource(directory: string, target: MigrationTarget) {
    const file = sourcePath(directory, target);
    for (const suffix of ['-wal', '-shm', '-journal', '']) {
        try {
            fs.unlinkSync(file + suffix);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
    }
}

export type MigrationRequest =
    | { action: 'inspect'; recorded: Backends; configMatches: boolean }
    | { action: 'copy'; dim: number; counts: Counts }
    | { action: 'verify'; dim: number }
    | { action: 'clean'; target: MigrationTarget };

export type MigrationReply =
    | { type: 'progress'; done: number; total: number }
    | { type: 'result'; result: Inspection | boolean | void }
    | { type: 'error'; message: string; requiredBytes?: number; availableBytes?: number };

export async function executeMigrationRequest(
    directory: string,
    request: MigrationRequest,
    progress: (done: number, total: number) => void
) {
    switch (request.action) {
        case 'inspect':
            return inspectMigration(directory, request.recorded, undefined, request.configMatches);
        case 'copy':
            return copyNativeVectors(directory, request.dim, request.counts, progress);
        case 'verify':
            return verifyMigrationTargets(directory, request.dim);
        case 'clean':
            return cleanNativeSource(directory, request.target);
    }
}

export class MigrationWorkerError extends Error {}

/** One owner, one in-flight request. Cleanup requests are issued only after the owner's durable switch. */
export class MigrationSession {
    private worker?: Worker;
    private exited?: Promise<void>;
    private failure?: Error;
    private pending?: {
        resolve: (value: Inspection | boolean | void) => void;
        reject: (error: Error) => void;
        progress?: (done: number, total: number) => void;
    };

    constructor(private readonly directory: string) {}

    private startWorker(): Worker {
        const root = path.dirname(fileURLToPath(import.meta.url));
        const data = { directory: this.directory, paths: { opendeskDirectory: getOpendeskDirectory() } };
        if (import.meta.url.endsWith('.ts')) {
            return new Worker(path.join(root, 'worker.ts'), { workerData: data, execArgv: ['--import', 'tsx'] });
        }
        const file = ['filemgr-migration-worker.mjs', 'filemgr-migration-worker.js']
            .flatMap((name) => [path.join(root, name), path.join(root, '..', name)])
            .find((candidate) => fs.existsSync(candidate));
        if (!file) throw new MigrationWorkerError('File index migration worker bundle is missing');
        return new Worker(file, { workerData: data });
    }

    private start() {
        const worker = this.startWorker();
        this.worker = worker;
        const fail = (message: string) => {
            this.failure = new MigrationWorkerError(message);
            this.pending?.reject(this.failure);
            this.pending = undefined;
        };
        worker.on('error', (error) => fail(error instanceof Error ? error.message : String(error)));
        this.exited = new Promise((resolve) =>
            worker.once('exit', (code) => {
                fail(`File index migration worker exited (${code})`);
                resolve();
            })
        );
        worker.on('message', (reply: MigrationReply) => {
            const pending = this.pending;
            if (!pending) return;
            if (reply.type === 'progress') {
                try {
                    pending.progress?.(reply.done, reply.total);
                } catch (error) {
                    pending.reject(error as Error);
                }
                return;
            }
            this.pending = undefined;
            if (reply.type === 'result') pending.resolve(reply.result);
            else
                pending.reject(
                    reply.requiredBytes !== undefined && reply.availableBytes !== undefined
                        ? new MigrationSpaceError(reply.requiredBytes, reply.availableBytes)
                        : new Error(reply.message)
                );
        });
    }

    request(request: Extract<MigrationRequest, { action: 'inspect' }>): Promise<Inspection>;
    request(request: Extract<MigrationRequest, { action: 'verify' }>): Promise<boolean>;
    request(
        request: Extract<MigrationRequest, { action: 'clean' | 'copy' }>,
        progress?: (done: number, total: number) => void
    ): Promise<void>;
    async request(request: MigrationRequest, progress?: (done: number, total: number) => void) {
        if (this.failure) throw this.failure;
        if (this.pending) throw new MigrationWorkerError('Concurrent file index migration requests');
        if (!this.worker) this.start();
        return new Promise<Inspection | boolean | void>((resolve, reject) => {
            this.pending = { resolve, reject, progress };
            this.worker!.postMessage(request);
        });
    }

    async close(): Promise<void> {
        if (!this.worker) return;
        this.worker.postMessage({ action: 'close' });
        await this.exited;
    }
}
