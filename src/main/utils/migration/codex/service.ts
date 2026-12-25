/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { TaskTransferError, type TaskImportEntry, type TaskImportPreview } from '../../task-bundle.js';
import {
    formatTaskTransferDiagnostic,
    type TaskImportPreviewResult,
    type TaskTransferResult
} from '../../task-transfer-service.js';
import { logger } from '../../logger.js';
import { t } from '../../../../locale/index.js';
import type { CodexMigrationReport, Mode } from './index.js';

/** Codex 预览额外带 auto：扫描来源默认不勾选任何条目。 */
export interface CodexImportPreviewResult extends TaskImportPreviewResult {
    auto: boolean;
}

export interface CodexMigrationRunnerLike {
    discover(): Promise<TaskImportPreview>;
    preview(files: string[]): Promise<TaskImportPreview>;
    migrate(entries: TaskImportEntry[], workspace: string, tools: Mode): Promise<CodexMigrationReport>;
}

export interface CodexMigrationHost {
    /** 仅打开系统文件/目录选择器；来源方式的选择由前端模态弹窗完成。 */
    pickCodexPaths(kind: 'files' | 'memory'): Promise<string[] | null>;
}

export interface CodexMigrationService {
    previewCodexImport(source: unknown): Promise<TaskTransferResult<CodexImportPreviewResult | null>>;
    discardCodexImport(token: unknown): Promise<TaskTransferResult<void>>;
    migrateCodexImport(
        token: unknown,
        selectedIds: unknown,
        workspace: unknown,
        tools: unknown
    ): Promise<TaskTransferResult<CodexMigrationReport>>;
    dispose(): Promise<void>;
}

const MODES: readonly Mode[] = ['full', 'compact', 'text'];

export function createCodexMigrationService(deps: {
    getWorkspace(): string;
    runner: CodexMigrationRunnerLike;
    host: CodexMigrationHost;
}): CodexMigrationService {
    let preview: { token: string; snapshot: TaskImportPreview } | undefined;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let busy = false;

    const discard = async () => {
        const previous = preview;
        preview = undefined;
        clearTimeout(expiry);
        await previous?.snapshot
            .dispose()
            .catch((error) => logger.warn('Could not remove Codex import snapshot', error));
    };

    const run = async <T>(
        name: keyof CodexMigrationService,
        action: () => Promise<T>
    ): Promise<TaskTransferResult<T>> => {
        if (busy) {
            return { status: 'error', message: t('taskTransfer.error.expired') };
        }
        try {
            busy = true;
            return { status: 'ok', data: await action() };
        } catch (error) {
            const code = error instanceof TaskTransferError ? error.code : 'writeFailed';
            const diagnostic = formatTaskTransferDiagnostic(
                error,
                name === 'previewCodexImport' ? 'readImportFile' : undefined
            );
            const cause = error instanceof Error ? error.cause : undefined;
            logger.warn(
                `Codex migration ${name} failed: ${diagnostic || String(error)}\n${cause instanceof Error ? cause.stack : error instanceof Error ? error.stack : ''}`
            );
            return {
                status: 'error',
                message: t(
                    name === 'migrateCodexImport' && code === 'writeFailed'
                        ? 'taskTransfer.error.importWriteFailed'
                        : `taskTransfer.error.${code}`
                )
            };
        } finally {
            busy = false;
        }
    };

    return {
        previewCodexImport: (source) =>
            run('previewCodexImport', async () => {
                if (source !== 'scan' && source !== 'files' && source !== 'memory') {
                    throw new TaskTransferError('invalidTask');
                }
                await discard();
                const auto = source === 'scan';
                let snapshot: TaskImportPreview;
                if (auto) {
                    snapshot = await deps.runner.discover();
                } else {
                    const paths = await deps.host.pickCodexPaths(source);
                    if (!paths?.length) return null;
                    snapshot = await deps.runner.preview(paths);
                }
                const token = randomUUID();
                preview = { token, snapshot };
                expiry = setTimeout(() => void discard(), 10 * 60 * 1000);
                expiry.unref();
                return {
                    token,
                    workspace: deps.getWorkspace(),
                    auto,
                    entries: snapshot.entries.map(({ readJson: _readJson, ...entry }) => entry)
                };
            }),
        discardCodexImport: (token) =>
            run('discardCodexImport', async () => {
                if (preview?.token === token) await discard();
            }),
        migrateCodexImport: (token, selectedIds, workspace, tools) =>
            run('migrateCodexImport', async () => {
                if (!preview || token !== preview.token) throw new TaskTransferError('expired');
                if (!Array.isArray(selectedIds) || selectedIds.some((id) => typeof id !== 'string'))
                    throw new TaskTransferError('invalidTask');
                if (typeof tools !== 'string' || !MODES.includes(tools as Mode))
                    throw new TaskTransferError('invalidTask');
                if (
                    typeof workspace !== 'string' ||
                    !path.isAbsolute(workspace) ||
                    !(await stat(workspace).catch(() => null))?.isDirectory()
                )
                    throw new TaskTransferError('invalidWorkspace');
                const prepared = preview;
                clearTimeout(expiry);
                try {
                    const entries = prepared.snapshot.entries.filter((entry) => selectedIds.includes(entry.id));
                    if (!entries.length || entries.length !== selectedIds.length)
                        throw new TaskTransferError('invalidTask');
                    const report = await deps.runner.migrate(entries, workspace, tools as Mode);
                    await discard();
                    return report;
                } catch (error) {
                    // 失败时保留快照和选择并续期，允许用户直接重试。
                    expiry = setTimeout(() => void discard(), 10 * 60 * 1000);
                    expiry.unref();
                    throw error;
                }
            }),
        dispose: () => discard()
    };
}
