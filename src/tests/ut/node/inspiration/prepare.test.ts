import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { InspirationError, InspirationService } from '../../../../main/applications/inspiration/prepare.js';
import type { InspirationCase } from '../../../../main/applications/inspiration/common.js';

const catalogDirectory = path.resolve('src/tests/ut/inspiration/fixtures');

async function fixture(
    options: {
        agentRef?: string;
        skills?: InspirationCase['recipe']['skills'];
        outputs?: InspirationCase['outputs'];
    } = {}
) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-run-'));
    const runsDirectory = path.join(directory, 'runs');
    const localCatalog = path.join(directory, 'catalog');
    await fs.cp(catalogDirectory, localCatalog, { recursive: true });
    const manifestPath = path.join(localCatalog, 'cases/landing-page/manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    if (options.agentRef) manifest.recipe.agentRef = options.agentRef;
    if (options.skills) manifest.recipe.skills = options.skills;
    if (options.outputs) manifest.outputs = options.outputs;
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    let created = 0;
    let fail = false;
    let missingSkill = false;
    const taskIds = new Set(['existing']);
    const taskWorkspaces = new Map<string, string>([['existing', path.join(directory, 'other-workspace')]]);
    const taskCalls: unknown[][] = [];
    const serviceOptions = {
        catalogDirectory: localCatalog,
        runsDirectory,
        locale: () => 'zh-CN',
        translate: (_key: string, params: Record<string, string>) => Object.values(params).join('\n'),
        validateSkills: async (skills: InspirationCase['recipe']['skills']) => {
            if (missingSkill && skills.length) throw new InspirationError('missingSkill');
        },
        validateTarget: async (id: string, expectedWorkspace?: string) => {
            if (!taskIds.has(id)) throw new InspirationError('invalidTarget');
            if (expectedWorkspace && taskWorkspaces.get(id) !== expectedWorkspace) {
                throw new InspirationError('invalidReceipt');
            }
        },
        createTask: async (...args: [string, string]) => {
            if (fail) throw new Error('create failed');
            created++;
            const taskId = `task-${created}`;
            taskIds.add(taskId);
            taskWorkspaces.set(taskId, args[0]);
            taskCalls.push(args);
            return taskId;
        }
    };
    return {
        service: new InspirationService(serviceOptions),
        restart: () => new InspirationService(serviceOptions),
        directory,
        runsDirectory,
        taskCalls,
        created: () => created,
        fail: (value: boolean) => {
            fail = value;
        },
        missingSkill: (value: boolean) => {
            missingSkill = value;
        },
        deleteTask: (id: string) => {
            taskIds.delete(id);
        },
        cleanup: () => fs.rm(directory, { recursive: true, force: true })
    };
}

test('template preparation copies actual assets, records provenance and is idempotent', async () => {
    const f = await fixture();
    try {
        const request = {
            caseId: 'landing-page',
            requestId: randomUUID(),
            action: 'task' as const,
            useSampleInputs: true
        };
        const [a, b] = await Promise.all([f.service.prepare(request), f.service.prepare(request)]);
        assert.deepEqual(a, b);
        assert.equal(f.created(), 1);
        assert.ok(a.previewPath);
        assert.ok((await fs.readFile(a.previewPath!, 'utf8')).includes('<html'));
        assert.ok(a.prompt.includes(a.workspace));
        const source = JSON.parse(await fs.readFile(path.join(a.workspace, 'inspiration.json'), 'utf8'));
        assert.equal(source.caseId, 'landing-page');
        assert.equal(source.executionAgent, 'main');
        assert.equal(source.agentRef, null);
        assert.ok(a.filePaths.every((file) => file.startsWith(a.workspace + path.sep)));
    } finally {
        await f.cleanup();
    }
});

test('required file inputs need either a selected file or explicit sample use', async () => {
    const f = await fixture();
    try {
        const request = { caseId: 'weekly-insight', requestId: randomUUID(), action: 'chat' as const };
        await assert.rejects(f.service.prepare(request), { code: 'missingInput' });
        const prepared = await f.service.prepare({ ...request, useSampleInputs: true });
        assert.equal(prepared.taskId, undefined);
        assert.ok(prepared.filePaths.some((file) => file.endsWith('.csv')));
        assert.equal(f.created(), 0);
    } finally {
        await f.cleanup();
    }
});

test('failed task creation can retry without creating duplicate workspaces', async () => {
    const f = await fixture();
    try {
        const request = {
            caseId: 'landing-page',
            requestId: randomUUID(),
            action: 'task' as const,
            useSampleInputs: true
        };
        f.fail(true);
        await assert.rejects(f.service.prepare(request));
        f.fail(false);
        const prepared = await f.service.prepare(request);
        assert.equal(prepared.taskId, 'task-1');
        assert.equal(f.created(), 1);
        assert.deepEqual(await fs.readdir(f.runsDirectory), [request.requestId]);
        await assert.rejects(f.service.prepare({ ...request, prompt: 'changed' }), { code: 'requestConflict' });
    } finally {
        await f.cleanup();
    }
});

test('preview only exposes declared resources and prevents network/script capabilities', async () => {
    const f = await fixture();
    try {
        const cases = await f.service.listCases();
        const page = cases.find((item) => item.id === 'landing-page')!;
        const preview = await f.service.getPreview(page.id, page.preview.files[0].path);
        assert.equal(preview.type, 'html');
        assert.match(preview.content, /default-src 'none'/);
        await assert.rejects(f.service.getPreview(page.id, '../../catalog.json'), { code: 'invalidAsset' });
    } finally {
        await f.cleanup();
    }
});

test('openPreviewExternal returns the absolute asset path for external opening', async () => {
    const f = await fixture();
    try {
        const target = await f.service.openPreviewExternal('landing-page', 'assets/index.html');
        // 返回的是案例目录内声明资源的真实绝对路径，供主进程交给系统默认程序打开
        assert.ok(path.isAbsolute(target));
        assert.equal(path.basename(target), 'index.html');
        assert.ok((await fs.stat(target)).isFile());
        // 与 getPreview 共用资源解析规则：越界与未声明资源一律拒绝
        await assert.rejects(f.service.openPreviewExternal('landing-page', '../../catalog.json'), {
            code: 'invalidAsset'
        });
        await assert.rejects(f.service.openPreviewExternal('landing-page', 'assets/missing.html'), {
            code: 'invalidAsset'
        });
    } finally {
        await f.cleanup();
    }
});

test('template outputs map to declared template files for read-only preview', async () => {
    const f = await fixture();
    try {
        // 套版案例的预期产物使用运行目录路径；预览映射回案例目录中声明的模板源文件。
        // landing-page 产物带 preview:'browser' 标记：映射结果是运行态预览 URL，
        // 协议路径即模板源文件在案例目录内的相对路径
        const output = await f.service.getPreview('landing-page', 'template/assets/index.html');
        assert.equal(output.type, 'html-live');
        assert.equal(output.url, 'inspiration-preview://landing-page/assets/index.html');
        // recipe 案例的预期产物没有案例内实体文件，不能预览
        await assert.rejects(f.service.getPreview('weekly-insight', 'report.html'), { code: 'invalidAsset' });
        await assert.rejects(f.service.getPreview('weekly-insight', 'report.md'), { code: 'invalidAsset' });
        // 未映射的路径穿越输入同样被拒绝
        await assert.rejects(f.service.getPreview('landing-page', 'template/../assets/index.html'), {
            code: 'invalidAsset'
        });
    } finally {
        await f.cleanup();
    }
});

test('template outputs outside the declared template files cannot be previewed', async () => {
    const f = await fixture({
        outputs: [
            { path: 'template/assets/index.html', type: 'html' },
            { path: 'template/assets/undeclared.html', type: 'html' },
            { path: 'generated/report.html', type: 'html' }
        ]
    });
    try {
        const output = await f.service.getPreview('landing-page', 'template/assets/index.html');
        assert.ok(output.content.includes('<html'));
        assert.match(output.content, /default-src 'none'/);
        await assert.rejects(f.service.getPreview('landing-page', 'template/assets/undeclared.html'), {
            code: 'invalidAsset'
        });
        await assert.rejects(f.service.getPreview('landing-page', 'generated/report.html'), {
            code: 'invalidAsset'
        });
    } finally {
        await f.cleanup();
    }
});

test('preview allows declared assets up to the 64 MB limit while rejecting larger ones', async () => {
    const f = await fixture();
    try {
        const cases = await f.service.listCases();
        const page = cases.find((item) => item.id === 'landing-page')!;
        const previewPath = page.preview.files[0].path;
        const asset = path.join(f.directory, 'catalog', 'cases', 'landing-page', previewPath);
        // 大于旧 2 MB 上限的自包含网页（稀疏文件模拟内嵌资产的单文件页面）应允许预览
        await fs.truncate(asset, 3 * 1024 * 1024);
        const preview = await f.service.getPreview(page.id, previewPath);
        assert.equal(preview.type, 'html');
        // 超过上限的资产仍拒绝并透出错误码
        await fs.truncate(asset, 64 * 1024 * 1024 + 1);
        await assert.rejects(f.service.getPreview(page.id, previewPath), { code: 'fileTooLarge' });
    } finally {
        await f.cleanup();
    }
});

test('invalid target and paths are rejected before creating a task', async () => {
    const f = await fixture();
    try {
        await assert.rejects(f.service.prepare({ caseId: 'landing-page', requestId: '../escape', action: 'task' }));
        await assert.rejects(
            f.service.prepare({
                caseId: 'landing-page',
                requestId: randomUUID(),
                action: 'attach',
                targetTaskId: 'deleted'
            })
        );
        assert.equal(f.created(), 0);
        const result = await f.service.prepare({
            caseId: 'landing-page',
            requestId: randomUUID(),
            action: 'attach',
            targetTaskId: 'existing',
            useSampleInputs: true
        });
        assert.equal(result.taskId, 'existing');
    } finally {
        await f.cleanup();
    }
});

test('reserved agentRef is preserved in provenance while the ordinary task factory remains unchanged', async () => {
    const f = await fixture({ agentRef: 'future-designer' });
    try {
        const request = {
            caseId: 'landing-page',
            requestId: randomUUID(),
            action: 'task' as const,
            useSampleInputs: true
        };
        const prepared = await f.service.prepare(request);
        assert.equal(prepared.source.agentRef, 'future-designer');
        const receipt = JSON.parse(await fs.readFile(path.join(prepared.workspace, 'inspiration.json'), 'utf8'));
        assert.equal(receipt.agentRef, 'future-designer');
        assert.equal(receipt.executionAgent, 'main');
        assert.equal(receipt.draft.source.agentRef, 'future-designer');
        const restored = await f.restart().prepare(request);
        assert.deepEqual(restored, prepared);
        assert.ok(Object.hasOwn(restored.source, 'agentRef'));
        assert.equal(f.taskCalls.length, 1);
        assert.deepEqual(f.taskCalls[0], [prepared.workspace, '把一个想法变成落地页']);
    } finally {
        await f.cleanup();
    }
});

test('missing skills stop preparation before file copies and can be resolved before retry', async () => {
    const f = await fixture({ skills: [{ bundleName: 'example', name: 'web-design' }] });
    try {
        const request = {
            caseId: 'landing-page',
            requestId: randomUUID(),
            action: 'task' as const,
            useSampleInputs: true
        };
        f.missingSkill(true);
        await assert.rejects(f.service.prepare(request), { code: 'missingSkill' });
        assert.equal(f.created(), 0);
        await assert.rejects(fs.access(f.runsDirectory), { code: 'ENOENT' });
        f.missingSkill(false);
        const prepared = await f.service.prepare(request);
        assert.equal(prepared.taskId, 'task-1');
        assert.ok(prepared.prompt.includes('example/web-design'));
    } finally {
        await f.cleanup();
    }
});

test('selected files override examples and are copied without modifying the source', async () => {
    const f = await fixture();
    try {
        const source = path.join(f.directory, 'my-data.CSV');
        const content = 'week,channel,revenue_cny,orders\ncurrent,Direct,900,3\n';
        await fs.writeFile(source, content);
        const prepared = await f.service.prepare({
            caseId: 'weekly-insight',
            requestId: randomUUID(),
            action: 'chat',
            useSampleInputs: true,
            inputPaths: { 'source-csv': source }
        });
        assert.equal(prepared.filePaths.length, 1);
        assert.equal(await fs.readFile(prepared.filePaths[0], 'utf8'), content);
        assert.equal(await fs.readFile(source, 'utf8'), content);
        assert.notEqual(prepared.filePaths[0], source);
        assert.ok(prepared.prompt.includes(prepared.filePaths[0]));
        assert.equal(f.created(), 0);
    } finally {
        await f.cleanup();
    }
});

test('invalid extension, oversized inputs and directories fail before workspace creation', async () => {
    const f = await fixture();
    try {
        const unsupported = path.join(f.directory, 'input.json');
        const oversized = path.join(f.directory, 'large.csv');
        const directory = path.join(f.directory, 'folder.csv');
        await fs.writeFile(unsupported, '{}');
        await fs.writeFile(oversized, '');
        await fs.truncate(oversized, 64 * 1024 * 1024 + 1);
        await fs.mkdir(directory);
        for (const [source, code] of [
            [unsupported, 'invalidInput'],
            [oversized, 'fileTooLarge'],
            [directory, 'invalidInput']
        ]) {
            const requestId = randomUUID();
            await assert.rejects(
                f.service.prepare({
                    caseId: 'weekly-insight',
                    requestId,
                    action: 'task',
                    inputPaths: { 'source-csv': source }
                }),
                { code }
            );
            await assert.rejects(fs.access(path.join(f.runsDirectory, requestId)), { code: 'ENOENT' });
        }
        assert.equal(f.created(), 0);
        assert.deepEqual(await fs.readdir(f.runsDirectory), []);
    } finally {
        await f.cleanup();
    }
});

test('completed requests reuse receipts after a service restart without creating another task', async () => {
    const f = await fixture();
    try {
        const request = {
            caseId: 'landing-page',
            requestId: randomUUID(),
            action: 'task' as const,
            useSampleInputs: true
        };
        const first = await f.service.prepare(request);
        const second = await f.service.prepare(request);
        const restored = await f.restart().prepare(request);
        assert.deepEqual(second, first);
        assert.deepEqual(restored, first);
        assert.ok(Object.hasOwn(restored.source, 'agentRef'));
        assert.equal(restored.source.agentRef, null);
        assert.equal(f.created(), 1);
        assert.deepEqual(await fs.readdir(f.runsDirectory), [request.requestId]);
        await assert.rejects(f.restart().prepare({ ...request, prompt: 'Changed instructions' }), {
            code: 'requestConflict'
        });
        f.deleteTask(first.taskId!);
        await assert.rejects(f.restart().prepare(request), { code: 'invalidTarget' });
        assert.equal(f.created(), 1);
    } finally {
        await f.cleanup();
    }
});

test('simultaneous conflicting requests cannot create a second task or replace the first prompt', async () => {
    const f = await fixture();
    try {
        const request = {
            caseId: 'landing-page',
            requestId: randomUUID(),
            action: 'task' as const,
            useSampleInputs: true,
            prompt: 'Keep this original request'
        };
        const firstPromise = f.service.prepare(request);
        await assert.rejects(f.service.prepare({ ...request, prompt: 'Replace the original request' }), {
            code: 'requestConflict'
        });
        const first = await firstPromise;
        assert.ok(first.prompt.startsWith(request.prompt));
        assert.equal(f.created(), 1);
    } finally {
        await f.cleanup();
    }
});

test('receipt persistence failure after task creation retains the task ID for retry', async (context) => {
    const f = await fixture();
    const rename = fs.rename;
    let failed = false;
    context.mock.method(fs, 'rename', async (source: string, destination: string) => {
        if (f.created() === 1 && !failed && destination.endsWith('inspiration.json')) {
            failed = true;
            throw Object.assign(new Error('Transient receipt write failure'), { code: 'ENOSPC' });
        }
        return rename(source, destination);
    });
    try {
        const request = {
            caseId: 'landing-page',
            requestId: randomUUID(),
            action: 'task' as const,
            useSampleInputs: true
        };
        await assert.rejects(f.service.prepare(request), { code: 'ENOSPC' });
        assert.equal(f.created(), 1);
        const receiptPath = path.join(f.runsDirectory, request.requestId, 'inspiration.json');
        const beforeRetry = JSON.parse(await fs.readFile(receiptPath, 'utf8'));
        assert.equal(beforeRetry.draft.taskId, undefined);
        const prepared = await f.service.prepare(request);
        assert.equal(prepared.taskId, 'task-1');
        assert.equal(f.created(), 1);
        const afterRetry = JSON.parse(await fs.readFile(receiptPath, 'utf8'));
        assert.equal(afterRetry.draft.taskId, 'task-1');
        assert.deepEqual(await f.restart().prepare(request), prepared);
        assert.equal(f.created(), 1);
    } finally {
        context.mock.restoreAll();
        await f.cleanup();
    }
});

test('invalid receipt metadata and a task from another workspace cannot be reused', async () => {
    const f = await fixture();
    try {
        const request = {
            caseId: 'landing-page',
            requestId: randomUUID(),
            action: 'task' as const,
            useSampleInputs: true
        };
        const prepared = await f.service.prepare(request);
        const receiptPath = path.join(prepared.workspace, 'inspiration.json');
        const original = JSON.parse(await fs.readFile(receiptPath, 'utf8'));
        const invalidReceipts = [
            { ...original, schemaVersion: 99 },
            { ...original, agentRef: undefined },
            {
                ...original,
                draft: { ...original.draft, source: { ...original.draft.source, agentRef: undefined } }
            },
            { ...original, executionAgent: 'another-agent' },
            { ...original, caseId: 'weekly-insight' },
            { ...original, version: 99 },
            { ...original, draft: { ...original.draft, workspace: f.directory } },
            { ...original, draft: { ...original.draft, taskId: 'existing' } },
            { ...original, draft: { ...original.draft, source: { ...original.draft.source, version: 99 } } },
            {
                ...original,
                draft: { ...original.draft, source: { ...original.draft.source, agentRef: 'another-agent' } }
            }
        ];
        for (const receipt of invalidReceipts) {
            await fs.writeFile(receiptPath, JSON.stringify(receipt));
            await assert.rejects(f.service.prepare(request), { code: 'invalidReceipt' });
        }
        assert.equal(f.created(), 1);
        await fs.writeFile(receiptPath, JSON.stringify(original));
        assert.deepEqual(await f.service.prepare(request), prepared);
    } finally {
        await f.cleanup();
    }
});

test('missing, malformed and non-file receipts preserve the existing workspace for recovery', async () => {
    const f = await fixture();
    try {
        const request = {
            caseId: 'weekly-insight',
            requestId: randomUUID(),
            action: 'chat' as const,
            useSampleInputs: true
        };
        const prepared = await f.service.prepare(request);
        const receiptPath = path.join(prepared.workspace, 'inspiration.json');
        const userFile = path.join(prepared.workspace, 'my-edited-report.md');
        await fs.writeFile(userFile, 'Keep my edits');
        await fs.rm(receiptPath);
        await assert.rejects(f.service.prepare(request), { code: 'invalidReceipt' });
        await fs.writeFile(receiptPath, '{invalid JSON');
        await assert.rejects(f.service.prepare(request), { code: 'invalidReceipt' });
        await fs.rm(receiptPath);
        await fs.mkdir(receiptPath);
        await assert.rejects(f.service.prepare(request), { code: 'invalidReceipt' });
        assert.equal(await fs.readFile(userFile, 'utf8'), 'Keep my edits');
        assert.equal(f.created(), 0);
        const recovered = await f.service.prepare({ ...request, requestId: randomUUID() });
        assert.notEqual(recovered.workspace, prepared.workspace);
        assert.equal(await fs.readFile(userFile, 'utf8'), 'Keep my edits');
    } finally {
        await f.cleanup();
    }
});

test('receipt paths cannot escape through absolute paths or directory links', async () => {
    const f = await fixture();
    try {
        const request = {
            caseId: 'landing-page',
            requestId: randomUUID(),
            action: 'chat' as const,
            useSampleInputs: true
        };
        const prepared = await f.service.prepare(request);
        const receiptPath = path.join(prepared.workspace, 'inspiration.json');
        const original = JSON.parse(await fs.readFile(receiptPath, 'utf8'));
        const outside = path.join(f.directory, 'outside');
        await fs.mkdir(outside);
        const outsideFile = path.join(outside, 'private.txt');
        await fs.writeFile(outsideFile, 'Private data');
        await fs.symlink(
            outside,
            path.join(prepared.workspace, 'linked'),
            process.platform === 'win32' ? 'junction' : 'dir'
        );
        for (const fields of [
            { filePaths: [outsideFile] },
            { filePaths: [path.join(prepared.workspace, 'linked', 'private.txt')] },
            { filePaths: [path.join(prepared.workspace, 'missing.md')] },
            { previewPath: outsideFile },
            { previewPath: path.join(prepared.workspace, 'linked', 'private.txt') }
        ]) {
            await fs.writeFile(receiptPath, JSON.stringify({ ...original, draft: { ...original.draft, ...fields } }));
            await assert.rejects(f.service.prepare(request), { code: 'invalidReceipt' });
        }
        assert.equal(await fs.readFile(outsideFile, 'utf8'), 'Private data');
    } finally {
        await f.cleanup();
    }
});

test('a linked workspace cannot be reused or overwritten', async () => {
    const f = await fixture();
    try {
        const request = {
            caseId: 'weekly-insight',
            requestId: randomUUID(),
            action: 'task' as const,
            useSampleInputs: true
        };
        const outside = path.join(f.directory, 'outside');
        await fs.mkdir(outside);
        await fs.mkdir(f.runsDirectory);
        await fs.writeFile(path.join(outside, 'keep.txt'), 'Keep this file');
        await fs.symlink(
            outside,
            path.join(f.runsDirectory, request.requestId),
            process.platform === 'win32' ? 'junction' : 'dir'
        );
        await assert.rejects(f.service.prepare(request), { code: 'invalidReceipt' });
        assert.equal(await fs.readFile(path.join(outside, 'keep.txt'), 'utf8'), 'Keep this file');
        assert.equal(f.created(), 0);
    } finally {
        await f.cleanup();
    }
});

test('retry does not overwrite a pre-existing temporary receipt linked to another file', async () => {
    const f = await fixture();
    try {
        const request = {
            caseId: 'landing-page',
            requestId: randomUUID(),
            action: 'task' as const,
            useSampleInputs: true
        };
        f.fail(true);
        await assert.rejects(f.service.prepare(request));
        const outsideFile = path.join(f.directory, 'do-not-overwrite.txt');
        await fs.writeFile(outsideFile, 'Preserve external data');
        const previousTemporaryPath = path.join(f.runsDirectory, request.requestId, 'inspiration.json.tmp');
        await fs.link(outsideFile, previousTemporaryPath);
        f.fail(false);
        const prepared = await f.service.prepare(request);
        assert.equal(prepared.taskId, 'task-1');
        assert.equal(await fs.readFile(outsideFile, 'utf8'), 'Preserve external data');
        assert.equal(await fs.readFile(previousTemporaryPath, 'utf8'), 'Preserve external data');
    } finally {
        await f.cleanup();
    }
});
