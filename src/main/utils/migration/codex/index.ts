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

import { createHash } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { projectMessages, type Mode } from './projection.js';
import { canonical, discoverCodex, memoryEntries, skillEntries } from './discovery.js';
import { header, readCodexSession } from './session.js';
import { atomicWriteFileSync } from '../../temp.js';
import { getTaskDirectory } from '../../setting.js';
import { getUserSkillsDirectory } from '../../skill-directory.js';
import { copyTree } from '../../../../utils/path.js';
import {
    normalizeImportedTask,
    readTaskImportFile,
    TaskTransferError,
    type TaskImportEntry,
    type TaskImportPreview,
    type TaskJson
} from '../../task-bundle.js';

export { discoverCodex };
export type { Mode } from './projection.js';

export interface CodexImportRecord {
    sourceId: string;
    sourcePath?: string;
    project?: string;
    modified?: number;
    importedAt: string;
    mode: 'full' | 'compact' | 'text';
    sha256: string;
    sourceParts?: number;
    transcript: string;
}

export interface CodexMigrationReport {
    created: number;
    appended: number;
    enriched: number;
    skipped: number;
    conflicts: number;
    memories: number;
    updated: number;
    skills: number;
    updatedSkills: number;
}

/** 迁移会话所需的最小任务视图；由宿主侧真实 TaskState 结构满足，避免 utils 反向依赖 aikernel。 */
export interface CodexTaskView {
    task_status: string;
    updated_at?: Date;
    codexImport?: CodexImportRecord;
    chat_context: { messages: any[]; toJSON(): unknown };
    getWorkspace(): string;
    toJSON(): object;
}

export interface CodexTaskManagerView {
    flushAllPendingSaves(): Promise<unknown>;
    getTask(id: string): CodexTaskView | undefined;
    saveSync(): unknown;
    publishTaskListUpdate(): unknown;
}

export interface CodexToolPreviewOptions {
    thresholdChars?: number;
    thresholdLines?: number;
    headChars?: number;
    tailChars?: number;
    headLines?: number;
    tailLines?: number;
    prefer?: 'chars' | 'lines';
}

/** aikernel 侧能力的注入端口；在 services 组合层绑定，utils 内不出现对 aikernel 的依赖。 */
export interface CodexMigrationPorts {
    createTask(json: TaskJson, manager: CodexTaskManagerView): CodexTaskView;
    commitTasks(manager: CodexTaskManagerView, tasks: CodexTaskView[]): Promise<unknown>;
    toolResults: {
        storageVersion: number;
        truncateForPreview(result: string, options: CodexToolPreviewOptions): { previewText: string } | undefined;
        persistArtifact(
            taskId: string,
            resultId: string,
            result: string
        ): { fullPath: string; relativePath: string; originalChars: number; originalLines: number };
        relativePath(taskId: string, resultId: string): string;
        replacementText(previewText: string, relativePath: string): string;
    };
    importMemory(input: {
        workspace: string;
        sourcePath: string;
        project: string;
        name: string;
        content: string;
    }): Promise<'memories' | 'updated' | 'skipped' | 'conflicts'>;
    /** 复用 aikernel 的 SKILL.md 解析（frontmatter 必填校验），保证导入与运行时加载校验一致。 */
    parseSkillMd(raw: string): { frontmatter: { name: string } };
}

function digest(input: string) {
    return createHash('sha256').update(input).digest('hex');
}

const noArtifacts = async () => ({ restored: 0, failed: 0 });

interface SkillImportMarker {
    sourcePath: string;
    project?: string;
    skillName: string;
    sourceHash: string;
    importedAt: string;
}

async function hashSkillDirectory(directory: string): Promise<string> {
    const files: string[] = [];
    const visit = async (current: string): Promise<void> => {
        for (const entry of await fs.readdir(current, { withFileTypes: true })) {
            if (entry.name === '.opendesk-source.json') continue;
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) await visit(full);
            else if (entry.isFile()) files.push(path.relative(directory, full));
        }
    };
    await visit(directory);
    files.sort();
    const hash = createHash('sha256');
    for (const relative of files) {
        hash.update(relative);
        hash.update(await fs.readFile(path.join(directory, relative)));
    }
    return hash.digest('hex');
}

/**
 * 名称由宿主注入的 SKILL.md 解析（Skill.parseMd）得出，保证 description 等 frontmatter
 * 必填校验与运行时加载一致，避免装进永远加载失败的技能。目录名安全校验留在本模块。
 */
function readSkillName(raw: string, parseSkillMd: CodexMigrationPorts['parseSkillMd']): string {
    let skillName: string;
    try {
        skillName = parseSkillMd(raw).frontmatter.name.trim();
    } catch {
        throw new TaskTransferError('invalidTask');
    }
    if (
        !skillName ||
        path.basename(skillName) !== skillName ||
        skillName.includes('\\') ||
        [...skillName].some((character) => character.charCodeAt(0) < 32)
    )
        throw new TaskTransferError('invalidTask');
    return skillName;
}

async function importSkill(
    entry: TaskImportEntry,
    workspace: string,
    ports: CodexMigrationPorts
): Promise<'skills' | 'updatedSkills' | 'skipped' | 'conflicts'> {
    const raw = await entry.readJson();
    const sourcePath = typeof raw.skillPath === 'string' ? raw.skillPath : entry.sourcePath;
    if (!sourcePath) throw new TaskTransferError('invalidTask');
    const sourceStat = await fs.stat(sourcePath).catch(() => undefined);
    if (!sourceStat?.isDirectory()) throw new TaskTransferError('expired');
    const skillFile = path.join(sourcePath, 'SKILL.md');
    const skillName = readSkillName(await fs.readFile(skillFile, 'utf8'), ports.parseSkillMd);
    const sourceHash = await hashSkillDirectory(sourcePath);
    const destinationRoot = getUserSkillsDirectory();
    const destination = path.join(destinationRoot, skillName);
    const markerPath = path.join(destination, '.opendesk-source.json');
    const sourceCanonical = canonical(sourcePath);
    const existingMarker = JSON.parse(
        await fs.readFile(markerPath, 'utf8').catch(() => 'null')
    ) as SkillImportMarker | null;
    if (existingMarker) {
        if (canonical(existingMarker.sourcePath) !== sourceCanonical) return 'conflicts';
        if (existingMarker.sourceHash === sourceHash) return 'skipped';
        if ((await hashSkillDirectory(destination)) !== existingMarker.sourceHash) return 'conflicts';
    } else if (await fs.stat(destination).catch(() => undefined)) {
        return 'conflicts';
    }
    const temporary = await fs.mkdtemp(path.join(destinationRoot, '.codex-skill-'));
    try {
        await copyTree(sourcePath, temporary);
        const marker: SkillImportMarker = {
            sourcePath,
            project: entry.project ?? workspace,
            skillName,
            sourceHash,
            importedAt: new Date().toISOString()
        };
        await fs.writeFile(path.join(temporary, '.opendesk-source.json'), JSON.stringify(marker, null, 2), 'utf8');
        const existed = Boolean(existingMarker);
        if (existed) {
            const backup = destination + '.codex-backup-' + Date.now();
            await fs.rename(destination, backup);
            try {
                await fs.rename(temporary, destination);
            } catch (error) {
                await fs.rename(backup, destination).catch(() => {});
                throw error;
            }
            await fs.rm(backup, { recursive: true, force: true });
        } else {
            await fs.rename(temporary, destination);
        }
        return existed ? 'updatedSkills' : 'skills';
    } finally {
        await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
    }
}

export async function previewCodexMigration(files: string[]): Promise<TaskImportPreview> {
    const entries: TaskImportEntry[] = [];
    const snapshots: TaskImportPreview[] = [];
    const codexFiles = new Set(files.filter((file) => /\.jsonl(?:\.zst)?$/i.test(file)));
    const selectedCodexFiles = new Set<string>();
    const dispose = async () => {
        await Promise.all(snapshots.map((s) => s.dispose()));
    };
    try {
        // A paginated Codex session is represented by several rollout files. The
        // newest page already references its complete history, so selecting an
        // older page alongside it must not create a second import entry.
        const latestPages = new Map<string, { file: string; ordinal: number; modified: number }>();
        for (const file of codexFiles) {
            const meta = await header(file);
            const id = meta.payload?.id;
            if (typeof id !== 'string') {
                selectedCodexFiles.add(file);
                continue;
            }
            const current = {
                file,
                ordinal: Number.isInteger(meta.ordinal) ? meta.ordinal : 0,
                modified: (await fs.stat(file)).mtimeMs
            };
            const previous = latestPages.get(id);
            if (
                !previous ||
                current.ordinal > previous.ordinal ||
                (current.ordinal === previous.ordinal && current.modified > previous.modified)
            ) {
                latestPages.set(id, current);
            }
        }
        for (const page of latestPages.values()) selectedCodexFiles.add(page.file);

        const processedCodexFiles = new Set<string>();
        for (const file of files) {
            const fileStat = await fs.stat(file);
            const skillDirectory =
                fileStat.isDirectory() && (await fs.stat(path.join(file, 'SKILL.md')).catch(() => undefined))
                    ? file
                    : /SKILL\.md$/i.test(file)
                      ? path.dirname(file)
                      : undefined;
            if (skillDirectory) {
                entries.push(...(await skillEntries(skillDirectory)));
            } else if (/\.md$/i.test(file) || fileStat.isDirectory()) {
                entries.push(...(await memoryEntries(file)));
            } else if (/\.jsonl(?:\.zst)?$/i.test(file)) {
                if (!selectedCodexFiles.has(file) || processedCodexFiles.has(file)) continue;
                processedCodexFiles.add(file);
                const json = await readCodexSession(file);
                entries.push({
                    id: json.task_id,
                    sourcePath: file,
                    project: json.codexProject,
                    modified: (await fs.stat(file)).mtimeMs,
                    parentId: null,
                    name: json.task_name,
                    messageCount: json.chat_context.messages.length,
                    readJson: async () => json
                });
            } else {
                const snapshot = await readTaskImportFile(file);
                snapshots.push(snapshot);
                for (const entry of snapshot.entries) {
                    if (!entry.id.startsWith('codex_')) throw new TaskTransferError('invalidTask');
                    entries.push({ ...entry, sourcePath: file });
                }
            }
        }
        if (new Set(entries.map((e) => e.id)).size !== entries.length) throw new TaskTransferError('duplicateSource');
        return { entries, restoreArtifacts: noArtifacts, dispose };
    } catch (error) {
        await dispose();
        if (error instanceof TaskTransferError) throw error;
        throw new TaskTransferError('invalidTask', error);
    }
}

const levels: Mode[] = ['text', 'compact', 'full'];

// Compare content, including individual parts in a still-growing last turn. Ignore transient UI fields.
function fingerprint(messages: TaskJson[]) {
    const tokens: string[] = [];
    for (const m of messages) {
        if (m.role === 'compact_separator') {
            tokens.push('summary:' + digest(m.summary));
            continue;
        }
        for (const p of m.content) {
            if (p.codex?.type === 'compacted') {
                tokens.push('summary:' + digest(p.text.slice(p.text.indexOf('\n') + 1)));
            } else if (p.type === 'tool_call') {
                for (const tc of p.toolcalls) {
                    tokens.push(digest(JSON.stringify([m.role, tc.id, tc.tool_name, tc.args_string])));
                    if (tc.codex?.returns?.length !== 0) {
                        // Persisted compressed results intentionally have no inline `result` after
                        // reload. Compare their stable storage view so re-import remains idempotent.
                        const hasStructuredStorage =
                            tc.result_storage &&
                            typeof tc.result_storage.relative_path === 'string' &&
                            typeof tc.result_storage.replacement_preview === 'string';
                        const result = hasStructuredStorage
                            ? {
                                  result_storage: Object.fromEntries(
                                      Object.entries(tc.result_storage).filter(([key]) => key !== 'persisted_at')
                                  ),
                                  result: undefined
                              }
                            : { result: tc.result, result_object: tc.result_object };
                        tokens.push(digest(JSON.stringify([tc.status, result])));
                    }
                }
            } else tokens.push(digest(JSON.stringify([m.role, p.type, p.text, p.content, p.image_url, p.path])));
        }
    }
    return { tokens, hash: digest(tokens.join('\n')) };
}

function prefix(a: string[], b: string[]) {
    return a.length <= b.length && a.every((item, index) => item === b[index]);
}

/**
 * Codex sessions contain the complete output of every command and tool call.
 * Keep those outputs recoverable, but keep the task JSON and the live context
 * bounded before normalizeImportedTask performs its copy.
 */
function externalizeLargeCodexToolResults(
    source: TaskJson,
    taskId: string,
    toolResults: CodexMigrationPorts['toolResults']
): void {
    const messages = source.chat_context?.messages;
    if (!Array.isArray(messages)) return;

    // A long Codex session can contain tens of thousands of medium-sized tool
    // results. The runtime threshold is intentionally higher for live tasks,
    // but retaining that threshold during import still leaves the task JSON
    // dominated by historical output.
    const importPreviewOptions: CodexToolPreviewOptions = {
        thresholdChars: 2_048,
        thresholdLines: 100,
        headChars: 600,
        tailChars: 600,
        headLines: 20,
        tailLines: 20,
        prefer: 'chars'
    };

    for (let messageIndex = 0; messageIndex < messages.length; messageIndex++) {
        const message = messages[messageIndex];
        if (!message || !Array.isArray(message.content)) continue;

        for (let partIndex = 0; partIndex < message.content.length; partIndex++) {
            const part = message.content[partIndex];
            if (!part || part.type !== 'tool_call' || !Array.isArray(part.toolcalls)) continue;

            for (let toolCallIndex = 0; toolCallIndex < part.toolcalls.length; toolCallIndex++) {
                const toolCall = part.toolcalls[toolCallIndex];
                if (!toolCall || typeof toolCall.result !== 'string') continue;

                const preview = toolResults.truncateForPreview(toolCall.result, importPreviewOptions);
                if (!preview) continue;

                const resultId = `codex-import-${digest(
                    JSON.stringify([taskId, messageIndex, partIndex, toolCallIndex, toolCall.id])
                ).slice(0, 32)}`;
                const artifact = toolResults.persistArtifact(taskId, resultId, toolCall.result);
                if (!fsSync.existsSync(artifact.fullPath)) continue;
                const replacementPreview = preview.previewText;

                toolCall.result_storage = {
                    ...(toolCall.result_storage ?? {}),
                    result_id: resultId,
                    storage_version: toolResults.storageVersion,
                    relative_path: toolResults.relativePath(taskId, resultId),
                    original_chars: artifact.originalChars,
                    original_lines: artifact.originalLines,
                    persisted_at: new Date().toISOString(),
                    replacement_preview: replacementPreview
                };
                toolCall.result = toolResults.replacementText(replacementPreview, artifact.relativePath);
            }
        }
    }
}

async function commitCodexTask(
    ports: CodexMigrationPorts,
    manager: CodexTaskManagerView,
    task: CodexTaskView
): Promise<void> {
    const maxAttempts = 6;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
            await ports.commitTasks(manager, [task]);
            return;
        } catch (error) {
            if (!(error instanceof TaskTransferError) || !error.retryable || attempt === maxAttempts - 1) {
                throw error;
            }
            await new Promise<void>((resolve) => setTimeout(resolve, Math.min(50 * 2 ** attempt, 400)));
        }
    }
}

async function importSession(
    entry: TaskImportEntry,
    manager: CodexTaskManagerView,
    workspace: string,
    requested: Mode,
    ports: CodexMigrationPorts
): Promise<'created' | 'appended' | 'enriched' | 'skipped' | 'conflicts'> {
    const source = await entry.readJson();
    if (source.task_id !== entry.id) throw new TaskTransferError('invalidTask');
    // Keep source identity independent from the bounded task representation. The omitted
    // middle of a large tool result must still participate in change detection.
    const sourceFingerprint = fingerprint(source.chat_context?.messages ?? []);
    const scope = canonical(workspace);
    const id = 'codex_' + digest(JSON.stringify([scope, entry.id])).slice(0, 40);
    await manager.flushAllPendingSaves();
    const target = manager.getTask(id);
    if (target && (['running', 'waiting'].includes(target.task_status) || canonical(target.getWorkspace()) !== scope))
        return 'conflicts';
    if (
        requested === 'full' &&
        (!target || !target.codexImport || target.codexImport.mode === 'full') &&
        /\.jsonl(?:\.zst)?$/i.test(entry.sourcePath ?? '')
    ) {
        externalizeLargeCodexToolResults(source, id, ports.toolResults);
    }
    const json = normalizeImportedTask(source, new Map([[entry.id, id]]), workspace);
    const existing = target?.chat_context.messages;
    const record = target?.codexImport;
    const full = json.chat_context.messages;
    const prior = record?.mode;
    const available: Mode = source.codexMode === 'compact' || source.codexMode === 'text' ? source.codexMode : 'full';
    if (levels.indexOf(available) < levels.indexOf(requested)) requested = available;
    if (prior && levels.indexOf(prior) > levels.indexOf(available)) return 'skipped';
    if (prior === 'text' && requested === 'compact') return 'conflicts';
    if (
        record?.sourceParts &&
        sourceFingerprint.tokens.length >= record.sourceParts &&
        digest(sourceFingerprint.tokens.slice(0, record.sourceParts).join('\n')) !== record.sha256
    )
        return 'conflicts';
    const mode = prior && levels.indexOf(prior) > levels.indexOf(requested) ? prior : requested;
    const makeTask = (level: Mode) => {
        const messages = level === available ? full : projectMessages(full, level);
        return ports.createTask({ ...json, chat_context: { ...json.chat_context, messages } }, manager);
    };
    const incoming = makeTask(mode);
    const next = incoming.chat_context.messages;
    if (!next.length) throw new TaskTransferError('invalidTask');
    const projected = fingerprint(next);
    incoming.codexImport = {
        sourceId: entry.id,
        sourcePath: entry.sourcePath,
        project: entry.project ?? source.codexProject,
        modified: entry.modified,
        importedAt: new Date().toISOString(),
        mode,
        sha256: sourceFingerprint.hash,
        sourceParts: available === 'full' ? sourceFingerprint.tokens.length : undefined,
        transcript: projected.hash
    };
    if (!target || !existing) {
        await commitCodexTask(ports, manager, incoming);
        return 'created';
    }

    const current = fingerprint(existing);
    if (record && (record.sourceId !== entry.id || record.transcript !== current.hash)) return 'conflicts';
    let comparison = projected;
    let enrich = !!prior && prior !== mode;
    if (enrich) comparison = fingerprint(makeTask(prior!).chat_context.messages);
    // Older imports lack a ledger. Only infer text-only mode from a complete matching prefix.
    if (!record && mode !== 'text' && !prefix(current.tokens, projected.tokens)) {
        const text = fingerprint(makeTask('text').chat_context.messages);
        if (prefix(current.tokens, text.tokens)) {
            comparison = text;
            enrich = true;
        }
    }
    if (!prefix(current.tokens, comparison.tokens)) {
        return prefix(comparison.tokens, current.tokens) ? 'skipped' : 'conflicts';
    }
    if (current.hash === projected.hash && !enrich) return 'skipped';

    // Preserve native IDs and times on unchanged messages, including the old compaction boundary.
    for (let i = 0; i < existing.length && i < next.length; i++) {
        const old = existing[i],
            fresh = next[i];
        if (old.role === 'compact_separator' || fresh.role === 'compact_separator') continue;
        if (old.role !== fresh.role || fingerprint([old]).hash !== fingerprint([fresh]).hash) continue;
        next[i] = old;
    }
    const updated = new Date();
    const snapshot = {
        ...(target.toJSON() as TaskJson),
        chat_context: incoming.chat_context.toJSON(),
        updated_at: updated,
        codexImport: incoming.codexImport
    };
    // No await between checking the live transcript and replacing its persisted snapshot.
    atomicWriteFileSync(path.join(getTaskDirectory(), id + '.json'), JSON.stringify(snapshot, null, 4));
    target.chat_context.messages = next;
    target.codexImport = incoming.codexImport;
    target.updated_at = updated;
    manager.saveSync();
    manager.publishTaskListUpdate();
    return enrich ? 'enriched' : 'appended';
}

const pending = new WeakMap<object, Promise<void>>();

export async function migrateCodex(
    entries: TaskImportEntry[],
    manager: CodexTaskManagerView,
    workspace: string,
    tools: Mode,
    ports: CodexMigrationPorts
): Promise<CodexMigrationReport> {
    const previous = pending.get(manager);
    let release!: () => void;
    pending.set(
        manager,
        new Promise<void>((resolve) => {
            release = resolve;
        })
    );
    await previous;
    try {
        const report: CodexMigrationReport = {
            created: 0,
            appended: 0,
            enriched: 0,
            skipped: 0,
            conflicts: 0,
            memories: 0,
            updated: 0,
            skills: 0,
            updatedSkills: 0
        };
        for (const entry of entries) {
            if (entry.kind === 'skill') {
                const result = await importSkill(entry, workspace, ports);
                report[result]++;
            } else if (entry.id.startsWith('memory_')) {
                const { content } = await entry.readJson();
                const result = await ports.importMemory({
                    workspace,
                    sourcePath: canonical(entry.sourcePath!),
                    project: entry.project!,
                    name: entry.name,
                    content
                });
                report[result]++;
            } else {
                report[await importSession(entry, manager, workspace, tools, ports)]++;
            }
        }
        return report;
    } finally {
        release();
    }
}
