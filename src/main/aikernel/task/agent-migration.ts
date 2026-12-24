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

import { createHash } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { projectMessages, type Mode } from '../../utils/codex-projection.js';
import { canonical, memoryEntries, skillEntries } from '../../utils/codex-discovery.js';
import { atomicWriteFileSync } from '../../utils/temp.js';
import { getTaskDirectory } from '../../utils/setting.js';
import { header, readCodexSession } from '../../utils/codex-session.js';
import {
    normalizeImportedTask,
    readTaskImportFile,
    TaskTransferError,
    type TaskImportEntry,
    type TaskImportPreview,
    type TaskJson
} from '../../utils/task-bundle.js';
import { FactorialMemoryStore } from '../memory/store.js';
import { TOOL_RESULT_STORAGE_VERSION } from '../messages.js';
import {
    buildToolResultReplacementText,
    getToolResultArtifactRelativePath,
    persistToolResultArtifact,
    truncateToolResultForPreview
} from '../compaction/tool-results.js';
import { deserializeTaskData } from './serializer.js';
import type { TaskManagerState } from './manager.js';
import type { TaskState } from '../states/tasks.js';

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

async function importSkill(
    entry: TaskImportEntry,
    workspace: string
): Promise<'skills' | 'updatedSkills' | 'skipped' | 'conflicts'> {
    const raw = await entry.readJson();
    const sourcePath = typeof raw.skillPath === 'string' ? raw.skillPath : entry.sourcePath;
    if (!sourcePath) throw new TaskTransferError('invalidTask');
    const sourceStat = await fs.stat(sourcePath).catch(() => undefined);
    if (!sourceStat?.isDirectory()) throw new TaskTransferError('expired');
    const skillFile = path.join(sourcePath, 'SKILL.md');
    const [{ Skill }, { skillRegistry }] = await Promise.all([
        import('../skill.js'),
        import('../../applications/skillmgr/utils/skill-registry.js')
    ]);
    const skill = Skill.parseMd(await fs.readFile(skillFile, 'utf8'));
    const skillName = skill.frontmatter.name.trim();
    if (
        !skillName ||
        path.basename(skillName) !== skillName ||
        skillName.includes('\\') ||
        [...skillName].some((character) => character.charCodeAt(0) < 32)
    )
        throw new TaskTransferError('invalidTask');
    const sourceHash = await hashSkillDirectory(sourcePath);
    const destinationRoot = skillRegistry.getSkillsDirectory();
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
        await fs.cp(sourcePath, temporary, { recursive: true, force: false });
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
        skillRegistry.refresh();
        return existed ? 'updatedSkills' : 'skills';
    } finally {
        await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
    }
}

export async function previewMigration(files: string[]): Promise<TaskImportPreview> {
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
function externalizeLargeCodexToolResults(source: TaskJson, taskId: string): void {
    const messages = source.chat_context?.messages;
    if (!Array.isArray(messages)) return;

    // A long Codex session can contain tens of thousands of medium-sized tool
    // results. The runtime threshold is intentionally higher for live tasks,
    // but retaining that threshold during import still leaves the task JSON
    // dominated by historical output.
    const importPreviewOptions = {
        thresholdChars: 2_048,
        thresholdLines: 100,
        headChars: 600,
        tailChars: 600,
        headLines: 20,
        tailLines: 20,
        prefer: 'chars' as const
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

                const preview = truncateToolResultForPreview(toolCall.result, importPreviewOptions);
                if (!preview) continue;

                const resultId = `codex-import-${digest(
                    JSON.stringify([taskId, messageIndex, partIndex, toolCallIndex, toolCall.id])
                ).slice(0, 32)}`;
                const artifact = persistToolResultArtifact(taskId, resultId, toolCall.result);
                if (!fsSync.existsSync(artifact.fullPath)) continue;
                const replacementPreview = preview.previewText;

                toolCall.result_storage = {
                    ...(toolCall.result_storage ?? {}),
                    result_id: resultId,
                    storage_version: TOOL_RESULT_STORAGE_VERSION,
                    relative_path: getToolResultArtifactRelativePath(taskId, resultId),
                    original_chars: artifact.originalChars,
                    original_lines: artifact.originalLines,
                    persisted_at: new Date().toISOString(),
                    replacement_preview: replacementPreview
                };
                toolCall.result = buildToolResultReplacementText(replacementPreview, artifact.relativePath);
            }
        }
    }
}

async function commitCodexTask(manager: TaskManagerState, task: TaskState): Promise<void> {
    const maxAttempts = 6;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
            await manager.commitImportedTasks([task]);
            return;
        } catch (error) {
            if (!(error instanceof TaskTransferError) || !error.retryable || attempt === maxAttempts - 1) {
                throw error;
            }
            await new Promise<void>((resolve) => setTimeout(resolve, Math.min(50 * 2 ** attempt, 400)));
        }
    }
}

async function importSession(entry: TaskImportEntry, manager: TaskManagerState, workspace: string, requested: Mode) {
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
        externalizeLargeCodexToolResults(source, id);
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
        return deserializeTaskData({ ...json, chat_context: { ...json.chat_context, messages } }, manager);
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
        await commitCodexTask(manager, incoming);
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
        ...target.toJSON(),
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

const pending = new WeakMap<TaskManagerState, Promise<void>>();

export async function migrate(
    entries: TaskImportEntry[],
    manager: TaskManagerState,
    workspace: string,
    tools: boolean | 'compact'
) {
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
        const report = {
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
                const result = await importSkill(entry, workspace);
                report[result]++;
            } else if (entry.id.startsWith('memory_')) {
                const { content } = await entry.readJson();
                const store = FactorialMemoryStore.getInstance(workspace);
                const result = await store.importCodexMemory(
                    canonical(entry.sourcePath!),
                    entry.project!,
                    entry.name,
                    content
                );
                report[result]++;
            } else {
                const result = await importSession(
                    entry,
                    manager,
                    workspace,
                    tools === 'compact' ? 'compact' : tools ? 'full' : 'text'
                );
                report[result]++;
            }
        }
        return report;
    } finally {
        release();
    }
}
