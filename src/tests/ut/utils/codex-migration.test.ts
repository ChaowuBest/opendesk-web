import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zstdCompressSync } from 'node:zlib';
import { jest } from '@jest/globals';
import { discoverCodex, previewCodexMigration, type Mode } from '../../../main/utils/migration/codex/index.js';
import { TaskManagerState } from '../../../main/aikernel/states/tasks.js';
import { UserMessage } from '../../../main/aikernel/messages.js';
import { FactorialMemoryStore } from '../../../main/aikernel/memory/store.js';
import { setCustomOpendeskDirectory } from '../../../main/utils/setting.js';
import { createCodexMigrationRunner } from '../../../main/services/codex-migration.js';
import { skillRegistry } from '../../../main/applications/skillmgr/utils/skill-registry.js';
import type { TaskImportEntry } from '../../../main/utils/task-bundle.js';

const previewMigration = (files: string[]) => previewCodexMigration(files);
function migrate(entries: TaskImportEntry[], manager: TaskManagerState, workspace: string, tools: boolean | 'compact') {
    const mode: Mode = tools === 'compact' ? 'compact' : tools ? 'full' : 'text';
    return createCodexMigrationRunner(() => manager).migrate(entries, workspace, mode);
}

describe('external conversations', () => {
    let root: string;
    let manager: TaskManagerState;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'od-agent-'));
        setCustomOpendeskDirectory(root);
        fs.mkdirSync(path.join(root, 'tasks'));
        manager = new TaskManagerState();
    });
    afterEach(async () => {
        await manager.flushAllPendingSaves();
        setCustomOpendeskDirectory(undefined);
        fs.rmSync(root, { recursive: true, force: true });
    });

    async function run(rows: unknown[], tools: boolean | 'compact' = true) {
        const file = path.join(root, 'history.jsonl');
        fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n'));
        const preview = await previewMigration([file]);
        try {
            return await migrate(preview.entries, manager, root, tools);
        } finally {
            await preview.dispose();
        }
    }

    const initial = [
        { type: 'session_meta', payload: { id: 'a' } },
        {
            type: 'response_item',
            payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'question' }] }
        },
        { type: 'response_item', payload: { type: 'function_call', call_id: 'call1', name: 'read', arguments: '{}' } },
        { type: 'response_item', payload: { type: 'function_call_output', call_id: 'call1', output: 'evidence' } }
    ];
    const question = (text: string) => ({
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] }
    });
    function reload() {
        manager = TaskManagerState.load()!;
        return manager.getTask(manager.tasks[0].task_id)!;
    }

    test('enriches without duplicating, retains the full version and rejects a rewritten prefix', async () => {
        await run(initial, false);
        const id = reload().task_id;
        expect((await run(initial)).enriched).toBe(1);
        const task = reload();
        expect(task.task_id).toBe(id);
        expect(task.codexImport?.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect((await run([...initial, question('follow-up')], false)).appended).toBe(1);
        expect(JSON.stringify(reload().chat_context.messages)).toContain('evidence');
        expect((await run([initial[0], question('changed'), ...initial.slice(2)])).conflicts).toBe(1);
    });

    test('protects a locally continued conversation on enrichment and concurrent retry', async () => {
        const file = path.join(root, 'history.jsonl');
        fs.writeFileSync(file, initial.map((row) => JSON.stringify(row)).join('\n'));
        const preview = await previewMigration([file]);
        const retry = () => migrate(preview.entries, manager, root, false);
        const reports = await Promise.all([retry(), retry()]);
        expect(reports.map((r) => r.created).sort()).toEqual([0, 1]);
        const task = reload();
        task.chat_context.appendMessage(new UserMessage('local'));
        expect((await run(initial)).conflicts).toBe(1);
        expect(JSON.stringify(task.chat_context.messages)).toContain('local');
        await preview.dispose();
    });

    test('retries a transient task index rename during Codex migration', async () => {
        const rename = fs.renameSync;
        let failures = 0;
        jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
            if (String(to).endsWith('task_list.json') && failures++ === 0) {
                throw Object.assign(new Error('temporarily locked'), { code: 'EPERM', syscall: 'rename' });
            }
            return rename(from, to);
        });
        expect((await run(initial)).created).toBe(1);
        expect(failures).toBeGreaterThan(1);
        expect(manager.tasks).toHaveLength(1);
    });

    test('compact mode bounds tool notes and permits later full import', async () => {
        const rows = [
            ...initial.slice(0, 3),
            {
                type: 'response_item',
                payload: {
                    type: 'function_call_output',
                    call_id: 'call1',
                    output: 'z'.repeat(5000) + 'TAIL'
                }
            }
        ];
        await run(rows, 'compact');
        const history = JSON.stringify(reload().chat_context.messages);
        expect(history).toContain('external_agent_tool_result');
        expect(history).not.toContain('TAIL');
        expect((await run(rows)).enriched).toBe(1);
        expect(JSON.stringify(reload().chat_context.messages)).toContain('TAIL');
    });

    test('externalizes large Codex tool output while retaining the full artifact', async () => {
        const output = Array.from({ length: 2501 }, (_, index) => `line-${index}`).join('\n');
        const rows = [
            ...initial.slice(0, 3),
            {
                type: 'response_item',
                payload: { type: 'function_call_output', call_id: 'call1', output }
            }
        ];

        await run(rows);
        const task = reload();
        const toolCall = task.chat_context.messages
            .flatMap((message: any) => message.content ?? [])
            .find((part: any) => part.type === 'tool_call').toolcalls[0];
        const relativePath = toolCall.result_storage.relative_path;

        expect(toolCall.result).toBeUndefined();
        expect(toolCall.result_storage.original_chars).toBe(output.length);
        expect(relativePath.replaceAll('\\', '/')).toMatch(/^artifacts\//);
        expect(fs.readFileSync(path.join(root, relativePath), 'utf8')).toBe(output);
        expect((await run(rows)).skipped).toBe(1);
        const changed = output.replace('line-1000', 'changed-1000');
        expect(
            (
                await run([
                    ...initial.slice(0, 3),
                    {
                        type: 'response_item',
                        payload: { type: 'function_call_output', call_id: 'call1', output: changed }
                    }
                ])
            ).conflicts
        ).toBe(1);
    });

    test('switching to compact cannot discard summaries from a text import', async () => {
        const rows = [
            ...initial,
            {
                type: 'response_item',
                payload: { type: 'reasoning', summary: [{ type: 'summary_text', text: 'retain me' }] }
            }
        ];
        await run(rows, false);
        expect((await run(rows, 'compact')).conflicts).toBe(1);
        expect(JSON.stringify(reload().chat_context.messages)).toContain('retain me');
        expect((await run(rows)).enriched).toBe(1);
    });

    test('blocks changed source details that were outside a compact preview', async () => {
        const rows = (tail: string) => [
            ...initial.slice(0, 3),
            {
                type: 'response_item',
                payload: {
                    type: 'function_call_output',
                    call_id: 'call1',
                    output: 'z'.repeat(5000) + tail
                }
            }
        ];
        await run(rows('original'), 'compact');
        expect((await run(rows('rewritten'))).conflicts).toBe(1);
        expect((await run([...rows('original'), question('after')])).enriched).toBe(1);
    });

    test('accepts late tool output and a growing final message, but protects completed outputs', async () => {
        await run(initial.slice(0, 3));
        expect((await run(initial)).appended).toBe(1);
        const answer = {
            type: 'response_item',
            payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] }
        };
        expect((await run([...initial, answer])).appended).toBe(1);
        expect(JSON.stringify(reload().chat_context.messages)).toContain('done');
        expect(
            (
                await run([
                    ...initial.slice(0, 3),
                    {
                        type: 'response_item',
                        payload: { type: 'function_call_output', call_id: 'call1', output: 'changed' }
                    },
                    answer
                ])
            ).conflicts
        ).toBe(1);
    });

    test('discovers a single titled session across archived and active pages plus scoped memory', async () => {
        const sessions = path.join(root, 'sessions');
        const archive = path.join(root, 'archived_sessions');
        const memory = path.join(root, '.codex', 'memories');
        for (const dir of [sessions, archive, memory]) fs.mkdirSync(dir, { recursive: true });
        const id = '00000000-0000-0000-0000-000000000001';
        const base = path.join(archive, 'rollout-test-' + id + '.jsonl.zst');
        const first = [{ type: 'session_meta', payload: { id, cwd: root } }, question('before')];
        fs.writeFileSync(
            base,
            zstdCompressSync(first.map((row, ordinal) => JSON.stringify({ ...row, ordinal })).join('\n'))
        );
        const leaf = path.join(sessions, 'rollout-test-' + id + '_00000000-0000-0000-0000-000000000002.jsonl');
        fs.writeFileSync(
            leaf,
            [
                {
                    type: 'session_meta',
                    payload: { id, cwd: root, history_base: { thread_id: id, end_ordinal_exclusive: 2 } }
                },
                question('after')
            ]
                .map((row, i) => JSON.stringify({ ...row, ordinal: i + 2 }))
                .join('\n')
        );
        fs.writeFileSync(path.join(root, 'session_index.jsonl'), JSON.stringify({ id, thread_name: 'named' }));
        fs.writeFileSync(path.join(memory, 'MEMORY.md'), '# scope');
        fs.writeFileSync(path.join(sessions, 'broken.jsonl'), 'invalid');
        const preview = await discoverCodex(root);
        expect(preview.entries).toHaveLength(2);
        const session = preview.entries.find((e) => e.id === 'codex_' + id)!;
        expect(session.name).toBe('named');
        expect(session.project).toBe(root);
        expect((await migrate(preview.entries, manager, root, true)).created).toBe(1);
        const text = JSON.stringify(reload().chat_context.messages);
        expect(text).toContain('before');
        expect(text).toContain('after');
        fs.unlinkSync(base);
        await expect(previewMigration([leaf])).rejects.toMatchObject({ code: 'missingPage' });
        await preview.dispose();
    });

    test('coalesces manually selected Codex pages and keeps independent sessions', async () => {
        const sessions = path.join(root, 'sessions');
        const archive = path.join(root, 'archived_sessions');
        fs.mkdirSync(sessions, { recursive: true });
        fs.mkdirSync(archive, { recursive: true });
        const id = '00000000-0000-0000-0000-000000000011';
        const base = path.join(archive, `rollout-base-${id}.jsonl.zst`);
        const leaf = path.join(sessions, `rollout-leaf-${id}_00000000-0000-0000-0000-000000000012.jsonl`);
        const write = (file: string, rows: unknown[], ordinalOffset = 0) => {
            const content = rows
                .map((row, ordinal) => JSON.stringify({ ...row, ordinal: ordinal + ordinalOffset }))
                .join('\n');
            fs.writeFileSync(file, file.endsWith('.zst') ? zstdCompressSync(content) : content);
        };
        write(base, [{ type: 'session_meta', payload: { id } }, question('before')]);
        write(
            leaf,
            [
                { type: 'session_meta', payload: { id, history_base: { thread_id: id, end_ordinal_exclusive: 2 } } },
                question('after')
            ],
            2
        );
        const other = path.join(sessions, 'rollout-other-00000000-0000-0000-0000-000000000013.jsonl');
        write(other, [
            { type: 'session_meta', payload: { id: '00000000-0000-0000-0000-000000000013' } },
            question('independent')
        ]);

        for (const selected of [
            [base, leaf, other],
            [other, leaf, base]
        ]) {
            const preview = await previewMigration(selected);
            try {
                expect(preview.entries).toHaveLength(2);
                const imported = await Promise.all(preview.entries.map((entry) => entry.readJson()));
                const history = imported.map((json) => JSON.stringify(json.chat_context.messages)).join('\n');
                expect(history).toContain('before');
                expect(history).toContain('after');
                expect(history).toContain('independent');
            } finally {
                await preview.dispose();
            }
        }
    });

    test('updates memory in place, routes to exact resources and protects local edits', async () => {
        const dir = path.join(root, 'memories');
        fs.mkdirSync(path.join(dir, 'rollout_summaries'), { recursive: true });
        const file = path.join(dir, 'MEMORY.md');
        const topic = path.join(dir, 'rollout_summaries', 'detail.md');
        fs.writeFileSync(topic, '---\nsource: test\n---\n# Topic\nneedle');
        const sync = async (body: string) => {
            fs.writeFileSync(file, body);
            const preview = await previewMigration([dir]);
            try {
                return await migrate(preview.entries, manager, root, true);
            } finally {
                await preview.dispose();
            }
        };
        expect((await sync('original')).memories).toBe(2);
        const store = FactorialMemoryStore.getInstance(root);
        const first = (await store.listMemories('workspace'))[0];
        expect(first.title).toContain('MEMORY.md');
        expect((await sync('revision')).updated).toBe(1);
        expect((await store.getMemory(first.uid))?.chunk.content).toBe('revision');
        const routes = await store.searchMemory('needle');
        expect(routes).toHaveLength(1);
        expect((await store.getMemory(routes[0].uid))?.chunk.content).toEqual(fs.readFileSync(topic, 'utf8'));
        await store.updateMemory(first.uid, first.title, 'local');
        expect((await sync('revision 2')).conflicts).toBe(1);
        expect((await store.getMemory(first.uid))?.chunk.content).toBe('local');
        expect(await store.listMemories('workspace')).toHaveLength(2);
    });
    test('deduplicates after restart, appends only a suffix and protects local replies', async () => {
        expect((await run(initial)).created).toBe(1);
        manager = TaskManagerState.load()!;
        expect((await run(initial)).skipped).toBe(1);
        const id = manager.tasks[0].task_id;
        expect(JSON.stringify(manager.getTask(id)!.chat_context.messages)).toContain('evidence');
        const next = [...initial, question('next')];
        expect((await run(next)).appended).toBe(1);
        expect(manager.tasks).toHaveLength(1);
        manager = TaskManagerState.load()!;
        const local = manager.getTask(id)!;
        expect(JSON.stringify(local.chat_context.messages)).toContain('next');
        local.chat_context.appendMessage(new UserMessage('local'));
        expect((await run([...next, question('remote')])).conflicts).toBe(1);
        expect(JSON.stringify(local.chat_context.messages)).toContain('local');
    });

    test('updates the active boundary when the source compacts again', async () => {
        const rows = [...initial, { type: 'compacted', payload: { message: 'first' } }, question('after')];
        await run(rows);
        expect(
            (await run([...rows, { type: 'compacted', payload: { message: 'second' } }, question('last')])).appended
        ).toBe(1);
        const messages = manager.getTask(manager.tasks[0].task_id)!.chat_context.messages;
        expect(messages.filter((x) => x.role === 'compact_separator')).toHaveLength(1);
        expect(JSON.stringify(messages)).toContain('first');
    });

    test('tool records are optional', async () => {
        await run(initial, false);
        expect(JSON.stringify(manager.getTask(manager.tasks[0].task_id)!.chat_context.messages)).not.toContain(
            'evidence'
        );
    });

    test('Codex preserves summaries and skips encrypted reasoning', async () => {
        const first = { type: 'session_meta', payload: { id: 'test' } };
        const ask = {
            type: 'response_item',
            payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'test' }] }
        };
        await run([
            first,
            ask,
            { type: 'compacted', payload: { message: 'first' } },
            {
                type: 'response_item',
                payload: {
                    type: 'reasoning',
                    encrypted_content: 'secret',
                    summary: [{ type: 'summary_text', text: 'visible' }]
                }
            },
            { type: 'compacted', payload: { message: 'second' } }
        ]);
        const m = manager.getTask(manager.tasks[0].task_id)!.chat_context.messages;
        expect(m.filter((x) => x.role === 'compact_separator')).toHaveLength(1);
        expect(JSON.stringify(m)).toContain('visible');
        expect(JSON.stringify(m)).toContain('first');
        expect(JSON.stringify(m)).not.toContain('secret');
    });

    test('project memory belongs to the selected workspace and retries deduplicate', async () => {
        const file = path.join(root, 'MEMORY.md');
        fs.writeFileSync(file, 'Only in this project');
        const preview = await previewMigration([file]);
        try {
            await migrate(preview.entries, manager, root, true);
            expect((await migrate(preview.entries, manager, root, true)).skipped).toBe(1);
            expect(await FactorialMemoryStore.getInstance(root).listMemories('workspace')).toHaveLength(1);
            expect(
                await FactorialMemoryStore.getInstance(path.join(root, 'other')).listMemories('workspace')
            ).toHaveLength(0);
            expect(manager.tasks).toHaveLength(0);
        } finally {
            await preview.dispose();
        }
    });
    test('imports a Codex Skill directory into OpenDesk and protects local edits', async () => {
        const source = path.join(root, 'source-skill');
        fs.mkdirSync(path.join(source, 'scripts'), { recursive: true });
        fs.writeFileSync(
            path.join(source, 'SKILL.md'),
            [
                '---',
                'name: qwen-kernel-check',
                'description: Check a kernel change',
                '---',
                '',
                '# Check',
                'Run tests.'
            ].join('\n')
        );
        fs.writeFileSync(path.join(source, 'scripts', 'check.ps1'), 'Write-Output ok');

        const first = await previewMigration([source]);
        expect(first.entries).toHaveLength(1);
        expect(first.entries[0].kind).toBe('skill');
        expect((await migrate(first.entries, manager, root, true)).skills).toBe(1);
        await first.dispose();
        skillRegistry.refresh();
        expect(skillRegistry.skillExists('qwen-kernel-check')).toBe(true);
        const installed = path.join(skillRegistry.getSkillsDirectory(), 'qwen-kernel-check');
        expect(fs.existsSync(path.join(installed, 'scripts', 'check.ps1'))).toBe(true);

        const second = await previewMigration([source]);
        expect((await migrate(second.entries, manager, root, true)).skipped).toBe(1);
        await second.dispose();
        fs.writeFileSync(path.join(installed, 'SKILL.md'), 'local edit');
        fs.writeFileSync(
            path.join(source, 'SKILL.md'),
            ['---', 'name: qwen-kernel-check', 'description: Revised', '---', '', 'Changed'].join('\n')
        );
        const third = await previewMigration([source]);
        expect((await migrate(third.entries, manager, root, true)).conflicts).toBe(1);
        await third.dispose();
    });

    test('rejects a Skill whose SKILL.md fails runtime frontmatter validation', async () => {
        const source = path.join(root, 'bad-skill');
        fs.mkdirSync(source, { recursive: true });
        // description 超过运行时 1024 字符上限：发现阶段放行（非空即可），导入必须与
        // Skill.parseMd 的加载校验一致地拒绝，否则会装进永远加载失败的技能。
        fs.writeFileSync(
            path.join(source, 'SKILL.md'),
            ['---', 'name: overlong-description', `description: ${'x'.repeat(1025)}`, '---', '', '# Body'].join('\n')
        );

        const preview = await previewMigration([source]);
        try {
            expect(preview.entries).toHaveLength(1);
            await expect(migrate(preview.entries, manager, root, true)).rejects.toMatchObject({
                code: 'invalidTask'
            });
            expect(fs.existsSync(path.join(skillRegistry.getSkillsDirectory(), 'overlong-description'))).toBe(false);
        } finally {
            await preview.dispose();
        }
    });

    test('scan returns an empty result when the Codex home or archived_sessions folder is missing', async () => {
        // 未安装 Codex 的机器上点「扫描本机 Codex」应得到空结果，而不是误导性的读写失败错误。
        expect((await discoverCodex(path.join(root, 'no-such-home'))).entries).toEqual([]);
        fs.mkdirSync(path.join(root, 'partial', 'sessions'), { recursive: true });
        const preview = await discoverCodex(path.join(root, 'partial'));
        expect(preview.entries).toEqual([]);
    });

    test('utils/migration modules never import aikernel or applications, even as type-only imports', () => {
        // 用 fileURLToPath 而非 URL.pathname：后者会百分号编码空格（如 CI 工作目录 "oh-robot opendesk CI@..."），拼出的路径不存在。
        const root = fileURLToPath(new URL('../../../main/utils/migration/', import.meta.url));
        const files: string[] = [];
        const walk = (dir: string) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) walk(full);
                else if (entry.name.endsWith('.ts')) files.push(full);
            }
        };
        walk(root);
        expect(files.length).toBeGreaterThan(0);
        for (const file of files) {
            const source = fs.readFileSync(file, 'utf8');
            const specifiers = [
                ...source.matchAll(/(?:import|export)\s+[^'"]*from\s*['"]([^'"]+)['"]/g),
                ...source.matchAll(/import\s*\(\s*['"]([^'"]+)['"]\s*\)/g)
            ].map((match) => match[1]);
            for (const specifier of specifiers) {
                expect(specifier).not.toMatch(/aikernel|applications/);
            }
        }
    });
});
