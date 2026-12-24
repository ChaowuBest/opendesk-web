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

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { header, readCodexSession } from './codex-session.js';
import { type TaskImportPreview, type TaskImportEntry, TaskTransferError } from './task-bundle.js';
import { parse as parseYaml } from 'yaml';

const noArtifacts = async () => ({ restored: 0, failed: 0 });

export function canonical(file: string) {
    const absolute = path.resolve(file);
    return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

async function* files(root: string, match: RegExp): AsyncGenerator<string> {
    const stat = await fs.lstat(root).catch(() => undefined);
    if (!stat?.isDirectory()) return;
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
        const file = path.join(root, entry.name);
        if (entry.isDirectory() && !['skills', '.git', 'node_modules'].includes(entry.name)) yield* files(file, match);
        else if (entry.isFile() && match.test(entry.name)) yield file;
    }
}

export async function memoryEntries(source: string, project?: string) {
    const directory = (await fs.stat(source)).isDirectory();
    const root = directory ? source : path.dirname(source);
    const entries: TaskImportEntry[] = [];
    const candidates = directory ? files(root, /\.md$/i) : [source];
    for await (const file of candidates) {
        if (path.basename(file).toLowerCase() === 'skill.md') continue;
        const sourcePath = await fs.realpath(file);
        const name = path.relative(root, file);
        const id = 'memory_' + createHash('sha256').update(canonical(sourcePath)).digest('hex');
        entries.push({
            id,
            parentId: null,
            name,
            project: project ?? root,
            sourcePath,
            messageCount: 0,
            async readJson() {
                if (canonical(await fs.realpath(file)) !== canonical(sourcePath))
                    throw new TaskTransferError('expired');
                const content = await fs.readFile(sourcePath, 'utf8');
                if (!content.trim()) throw new TaskTransferError('invalidTask');
                return { content };
            }
        });
    }
    return entries.sort(
        (a, b) => Number(b.name === 'MEMORY.md') - Number(a.name === 'MEMORY.md') || a.name.localeCompare(b.name)
    );
}

async function skillEntry(directory: string, project?: string): Promise<TaskImportEntry | undefined> {
    const sourcePath = await fs.realpath(directory);
    const raw = await fs.readFile(path.join(sourcePath, 'SKILL.md'), 'utf8').catch(() => undefined);
    if (!raw) return undefined;
    let frontmatter: { name?: unknown; description?: unknown };
    try {
        const trimmed = raw.trim();
        const end = trimmed.indexOf('\n---', 3);
        if (!trimmed.startsWith('---') || end < 0) return undefined;
        frontmatter = parseYaml(trimmed.slice(3, end)) as typeof frontmatter;
    } catch {
        return undefined;
    }
    if (
        typeof frontmatter?.name !== 'string' ||
        !frontmatter.name.trim() ||
        typeof frontmatter.description !== 'string' ||
        !frontmatter.description.trim()
    )
        return undefined;
    const id = 'skill_' + createHash('sha256').update(canonical(sourcePath)).digest('hex');
    return {
        id,
        kind: 'skill',
        skillName: frontmatter.name,
        parentId: null,
        name: frontmatter.name,
        project: project ?? path.dirname(sourcePath),
        sourcePath,
        messageCount: -1,
        async readJson() {
            const current = await fs.realpath(directory).catch(() => '');
            if (!current || canonical(current) !== canonical(sourcePath)) throw new TaskTransferError('expired');
            return {
                skillPath: sourcePath,
                skillName: frontmatter.name,
                project: project ?? path.dirname(sourcePath)
            };
        }
    };
}

export async function skillEntries(root: string, project?: string): Promise<TaskImportEntry[]> {
    const result: TaskImportEntry[] = [];
    const visit = async (directory: string): Promise<void> => {
        const stat = await fs.lstat(directory).catch(() => undefined);
        if (!stat?.isDirectory()) return;
        const entry = await skillEntry(directory, project);
        if (entry) {
            result.push(entry);
            return;
        }
        for (const child of await fs.readdir(directory, { withFileTypes: true })) {
            if (child.isDirectory() && !['.git', 'node_modules'].includes(child.name))
                await visit(path.join(directory, child.name));
        }
    };
    await visit(root);
    return result;
}

async function titles(home: string) {
    const index = new Map<string, string>();
    const data = await fs.readFile(path.join(home, 'session_index.jsonl'), 'utf8').catch(() => '');
    for (const line of data.split(/\r?\n/)) {
        try {
            const row = JSON.parse(line);
            if (typeof row.thread_name === 'string' && row.thread_name.trim())
                index.set(row.id, row.thread_name.trim());
        } catch {
            /* A partial final index line does not invalidate earlier names. */
        }
    }
    return index;
}

export async function discoverCodex(
    home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')
): Promise<TaskImportPreview> {
    const names = await titles(home);
    const sessions = new Map<string, { ordinal: number; entry: TaskImportEntry }>();
    const projects = new Set<string>();
    for (const folder of ['sessions', 'archived_sessions']) {
        for await (const file of files(path.join(home, folder), /\.jsonl(?:\.zst)?$/i)) {
            const row = await header(file).catch(() => undefined);
            const meta = row?.payload;
            if (typeof meta?.id !== 'string' || !/^[a-zA-Z0-9_-]{1,110}$/.test(meta.id)) continue;
            const project = typeof meta.cwd === 'string' ? meta.cwd : undefined;
            if (project && path.isAbsolute(project) && !/^[\\/]{2}/.test(project)) projects.add(project);
            const ordinal = row.ordinal ?? 0;
            const modified = (await fs.stat(file)).mtimeMs;
            const previous = sessions.get(meta.id);
            if (
                previous &&
                (previous.ordinal > ordinal || (previous.ordinal === ordinal && previous.entry.modified! >= modified))
            )
                continue;
            const title = names.get(meta.id);
            const id = 'codex_' + meta.id;
            sessions.set(meta.id, {
                ordinal,
                entry: {
                    id,
                    parentId: null,
                    name: title || path.basename(file),
                    project,
                    sourcePath: file,
                    archived: folder === 'archived_sessions',
                    modified,
                    messageCount: -1,
                    async readJson() {
                        const json = await readCodexSession(file);
                        if (json.task_id !== id) throw new TaskTransferError('expired');
                        if (title) json.task_name = title;
                        return json;
                    }
                }
            });
        }
    }
    const entries = Array.from(sessions.values(), (s) => s.entry);
    const roots = new Map<string, string>();
    roots.set(path.join(home, 'memories'), home);
    for (const project of projects) roots.set(path.join(project, '.codex', 'memories'), project);
    const seen = new Set<string>();
    for (const [root, project] of roots) {
        if (!(await fs.lstat(root).catch(() => undefined))?.isDirectory()) continue;
        for (const entry of await memoryEntries(root, project)) {
            if (!seen.has(entry.id)) entries.push(entry);
            seen.add(entry.id);
        }
    }
    const skillRoots = new Map<string, string>([[path.join(home, 'skills'), home]]);
    for (const project of projects) skillRoots.set(path.join(project, '.codex', 'skills'), project);
    const skillSeen = new Set<string>();
    for (const [root, project] of skillRoots) {
        for (const entry of await skillEntries(root, project)) {
            if (!skillSeen.has(entry.id)) entries.push(entry);
            skillSeen.add(entry.id);
        }
    }
    entries.sort((a, b) => (a.project ?? '').localeCompare(b.project ?? '') || (b.modified ?? 0) - (a.modified ?? 0));
    return { entries, restoreArtifacts: noArtifacts, dispose: async () => {} };
}
