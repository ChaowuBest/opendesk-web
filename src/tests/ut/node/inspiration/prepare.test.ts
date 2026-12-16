import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createOpenDeskOfficeViteAliases } from '@bitclub.ai/opendesk-office/vite';
import AdmZip from 'adm-zip';
import { InspirationError, InspirationService } from '../../../../main/applications/inspiration/prepare.js';
import type { InspirationCase } from '../../../../main/applications/inspiration/common.js';

const catalogDirectory = path.resolve('src/tests/ut/inspiration/fixtures');

async function fixture(
    options: {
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
        // 部分用例会创建目录联接（junction），Windows 上删除时需重试等待句柄释放
        cleanup: () => fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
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

test('preview only exposes declared file entries through the runtime preview protocol', async () => {
    const f = await fixture();
    try {
        const cases = await f.service.listCases();
        const page = cases.find((item) => item.id === 'landing-page')!;
        const entry = page.previewEntries.find((item) => item.type === 'file' && item.path.endsWith('.html'));
        assert.ok(entry && entry.type === 'file');
        // HTML 示例文件一律走运行态预览：这里只返回协议 URL，页面资源由主进程经自定义协议按需加载
        assert.deepEqual(await f.service.getPreview(page.id, entry.path), {
            type: 'html-live',
            url: 'inspiration-preview://landing-page/assets/index.html'
        });
        // 真实存在但未在 previewEntries 中声明的文件同样不可预览
        await assert.rejects(f.service.getPreview(page.id, 'assets/brand-brief.md'), { code: 'invalidAsset' });
        await assert.rejects(f.service.getPreview(page.id, '../../catalog.json'), { code: 'invalidAsset' });
        await assert.rejects(f.service.getPreview('missing-case', entry.path), { code: 'caseNotFound' });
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

test('expected outputs are never previewable; only declared preview entries are', async () => {
    const f = await fixture();
    try {
        // 预期产物只是案例对结果的声明：套版产物与 recipe 产物在案例目录中都没有对应实体文件，
        // 运行态预览只认 previewEntries 中声明的 file 条目，产物路径不能借预览读取
        await assert.rejects(f.service.getPreview('landing-page', 'template/assets/index.html'), {
            code: 'invalidAsset'
        });
        await assert.rejects(f.service.getPreview('weekly-insight', 'report.html'), { code: 'invalidAsset' });
        await assert.rejects(f.service.getPreview('weekly-insight', 'report.md'), { code: 'invalidAsset' });
        // 未映射的路径穿越输入同样被拒绝
        await assert.rejects(f.service.getPreview('landing-page', 'template/../assets/index.html'), {
            code: 'invalidAsset'
        });
        // 模板源文件本身作为声明的预览条目仍可预览
        const preview = await f.service.getPreview('landing-page', 'assets/index.html');
        assert.equal(preview.type, 'html-live');
        assert.equal(preview.url, 'inspiration-preview://landing-page/assets/index.html');
    } finally {
        await f.cleanup();
    }
});

test('declaring extra outputs does not expand what can be previewed', async () => {
    const f = await fixture({
        outputs: ['template/assets/index.html', 'assets/brand-brief.md', 'generated/report.html']
    });
    try {
        // 产物声明里出现的路径不会因此获得预览资格
        await assert.rejects(f.service.getPreview('landing-page', 'template/assets/index.html'), {
            code: 'invalidAsset'
        });
        await assert.rejects(f.service.getPreview('landing-page', 'assets/brand-brief.md'), {
            code: 'invalidAsset'
        });
        await assert.rejects(f.service.getPreview('landing-page', 'generated/report.html'), {
            code: 'invalidAsset'
        });
        // 预览条目不受产物声明影响
        const preview = await f.service.getPreview('landing-page', 'assets/index.html');
        assert.equal(preview.type, 'html-live');
    } finally {
        await f.cleanup();
    }
});

test('text previews allow declared assets up to the 64 MB limit while rejecting larger ones', async () => {
    const f = await fixture();
    try {
        const cases = await f.service.listCases();
        const weekly = cases.find((item) => item.id === 'weekly-insight')!;
        const markdown = weekly.previewEntries.find((item) => item.type === 'file' && item.path.endsWith('.md'));
        assert.ok(markdown && markdown.type === 'file');
        const caseDirectory = path.join(f.directory, 'catalog', 'cases', 'weekly-insight');
        const asset = path.join(caseDirectory, markdown.path);
        // 读取为字符串的文本类示例文件上限为 64 MB
        const content = `# 周报\n${'a'.repeat(3 * 1024 * 1024)}`;
        await fs.writeFile(asset, content);
        const preview = await f.service.getPreview(weekly.id, markdown.path);
        // 超长单行的 Markdown 退回纯文本展示，内容本身不受影响
        assert.equal(preview.type, 'text');
        assert.equal(preview.content, content);
        // 超过上限的文本资产仍拒绝并透出错误码
        await fs.truncate(asset, 64 * 1024 * 1024 + 1);
        await assert.rejects(f.service.getPreview(weekly.id, markdown.path), { code: 'fileTooLarge' });
        // HTML 走运行态预览协议按需加载，不在这里按大小拒绝
        const html = weekly.previewEntries.find((item) => item.type === 'file' && item.path.endsWith('.html'));
        assert.ok(html && html.type === 'file');
        await fs.truncate(path.join(caseDirectory, html.path), 64 * 1024 * 1024 + 1);
        assert.equal((await f.service.getPreview(weekly.id, html.path)).type, 'html-live');
    } finally {
        await f.cleanup();
    }
});

test('image previews use the case protocol and Office previews require a declared, size-checked local file', async () => {
    const f = await fixture();
    try {
        const caseDirectory = path.join(f.directory, 'catalog', 'cases', 'weekly-insight');
        const manifestPath = path.join(caseDirectory, 'manifest.json');
        const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
        const files = [
            ['cover.png', 'image'],
            ['chart.jpeg', 'image'],
            ['report.pdf', 'pdf'],
            ['deck.PPTX', 'slides'],
            ['data.xlsx', 'sheets'],
            ['brief.docx', 'word']
        ] as const;
        // 先落盘示例文件再改清单：目录在首次访问时整体加载并校验文件存在
        for (const [name] of files) await fs.writeFile(path.join(caseDirectory, name), 'binary');
        manifest.previewEntries.push(
            ...files.map(([name]) => ({ type: 'file', title: 'preview', description: 'preview', path: name }))
        );
        await fs.writeFile(manifestPath, JSON.stringify(manifest));
        await fs.writeFile(path.join(caseDirectory, 'private.xlsx'), 'not declared');
        await assert.rejects(f.service.getPreview('weekly-insight', 'private.xlsx'), { code: 'invalidAsset' });
        for (const [name, type] of files) {
            const filePath = await fs.realpath(path.join(caseDirectory, name));
            assert.deepEqual(
                await f.service.getPreview('weekly-insight', name),
                type === 'image'
                    ? { type, url: `inspiration-preview://weekly-insight/${name}` }
                    : { type: 'office', kind: type, filePath }
            );
            await fs.truncate(filePath, 64 * 1024 * 1024 + 1);
            await assert.rejects(f.service.getPreview('weekly-insight', name), { code: 'fileTooLarge' });
        }
    } finally {
        await f.cleanup();
    }
});

test('CSV previews use the bundled GenOffice importer, preserve source values and clean up temporary workbooks', async (t) => {
    const f = await fixture();
    t.after(f.cleanup);
    t.after(() => f.service.dispose());
    const gateway = createOpenDeskOfficeViteAliases()['@genoffice/xlsx-gateway'];
    const hook = registerHooks({
        resolve(specifier, context, nextResolve) {
            const prefix = '@genoffice/xlsx-gateway/';
            if (specifier.startsWith(prefix)) {
                const module = path.join(gateway, specifier.slice(prefix.length) + '.ts');
                return { shortCircuit: true, url: pathToFileURL(module).href };
            }
            return nextResolve(specifier, context);
        }
    });
    t.after(() => hook.deregister());
    const dir = path.join(f.directory, 'catalog', 'cases', 'weekly-insight');
    const manifestPath = path.join(dir, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    const asset = 'assets/log.CSV';
    const source = path.join(dir, asset);
    const data =
        '\uFEFFcode,date,note,formula,other\r\n001,2026-06-01,"text, ""quoted""\r\nnext",=1+2,\r\n002,,<img src=x>,,23\r\n';
    await fs.writeFile(source, data);
    manifest.previewEntries.push({ type: 'file', title: 'CSV', description: 'Log', path: asset });
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    const preview = () => f.service.getPreview(manifest.id, asset);
    const [first, duplicate] = await Promise.all([preview(), preview()]);
    assert.equal(first.type, 'office');
    assert.equal(first.kind, 'sheets');
    assert.equal(first.csvLimit, undefined);
    assert.deepEqual(first, duplicate);
    assert.equal(path.extname(first.filePath), '.xlsx');
    assert.ok(!first.filePath.startsWith(dir + path.sep));
    const sheet = (file: string) => new AdmZip(file).readAsText('xl/worksheets/sheet1.xml');
    const xml = sheet(first.filePath);
    assert.match(xml, />001<\/t>/);
    assert.match(xml, />2026-06-01<\/t>/);
    assert.match(xml, /text, &quot;quoted&quot;\nnext/);
    assert.match(xml, /&lt;img src=x&gt;/);
    assert.match(xml, />=1\+2<\/t>/);
    assert.doesNotMatch(xml, /<f[ >]/);
    assert.match(xml, /<c r="E3"[^>]*><v>23<\/v>/);
    assert.match(new AdmZip(first.filePath).readAsText('xl/styles.xml'), /wrapText="1"/);
    assert.match(xml, /<c r="A1" s="\d+"/);
    assert.match(xml, /<c r="A2" s="\d+"/);
    assert.equal(await fs.readFile(source, 'utf8'), data);
    assert.equal(await f.service.openPreviewExternal(manifest.id, asset), await fs.realpath(source));
    await assert.rejects(f.service.getPreview(manifest.id, 'assets/undeclared.csv'), { code: 'invalidAsset' });

    await fs.writeFile(source, ('A,'.repeat(65) + 'last\n').repeat(503));
    const limited = await preview();
    assert.equal(limited.type, 'office');
    assert.notEqual(limited.filePath, first.filePath);
    assert.deepEqual(limited.csvLimit, { rows: 500, columns: 64 });
    assert.match(sheet(limited.filePath), /dimension ref="A1:BL501"/);
    assert.doesNotMatch(sheet(limited.filePath), /last/);

    const prefix = 'sep=;\ncode;note\n001;complete\n';
    await fs.writeFile(source, prefix.padEnd(1_000_000, '\n') + '002;outside');
    const long = await preview();
    assert.equal(long.type, 'office');
    assert.deepEqual(long.csvLimit, { rows: 1, columns: 2 });
    assert.match(sheet(long.filePath), />complete<\/t>/);
    assert.doesNotMatch(sheet(long.filePath), /outside/);
    await fs.writeFile(source, prefix + '003;"partial\n' + 'x'.repeat(1_000_000) + '"');
    const cut = await preview();
    assert.equal(cut.type, 'office');
    assert.deepEqual(cut.csvLimit, { rows: 1, columns: 2 });
    assert.doesNotMatch(sheet(cut.filePath), /partial/);
    await fs.truncate(source, 64 * 1024 * 1024 + 1);
    await assert.rejects(preview(), { code: 'fileTooLarge' });
    f.service.dispose();
    await assert.rejects(fs.stat(first.filePath), { code: 'ENOENT' });
    await assert.rejects(fs.stat(limited.filePath), { code: 'ENOENT' });
    assert.ok((await fs.stat(source)).isFile());
});

test('markdown previews fall back to plain text when rich rendering could stall the renderer', async () => {
    const f = await fixture();
    try {
        const cases = await f.service.listCases();
        const weekly = cases.find((item) => item.id === 'weekly-insight')!;
        const markdown = weekly.previewEntries.find((item) => item.type === 'file' && item.path.endsWith('.md'));
        assert.ok(markdown && markdown.type === 'file');
        const asset = path.join(f.directory, 'catalog', 'cases', 'weekly-insight', markdown.path);
        // 常规文档按 Markdown 富文本展示
        await fs.writeFile(asset, '# 周报\n\n本周完成 3 件事。');
        assert.deepEqual(await f.service.getPreview(weekly.id, markdown.path), {
            type: 'markdown',
            content: '# 周报\n\n本周完成 3 件事。'
        });
        // 超长单行会触发 marked 链接正则的平方级回溯，退回纯文本
        await fs.writeFile(asset, `# 周报\n${'[link](http://example.com '.repeat(2000)}`);
        assert.equal((await f.service.getPreview(weekly.id, markdown.path)).type, 'text');
        // 整篇过大时同样只按纯文本展示，避免同步解析卡住渲染进程
        await fs.writeFile(asset, '段落\n\n'.repeat(400_000));
        assert.equal((await f.service.getPreview(weekly.id, markdown.path)).type, 'text');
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

test('provenance survives a restart while the ordinary task factory remains unchanged', async () => {
    const f = await fixture();
    try {
        const request = {
            caseId: 'landing-page',
            requestId: randomUUID(),
            action: 'task' as const,
            useSampleInputs: true
        };
        const prepared = await f.service.prepare(request);
        // 来源只记录案例 id 与版本；任务一律由主 Agent 执行
        assert.deepEqual(prepared.source, { caseId: 'landing-page', version: 1 });
        const receipt = JSON.parse(await fs.readFile(path.join(prepared.workspace, 'inspiration.json'), 'utf8'));
        assert.equal(receipt.executionAgent, 'main');
        assert.deepEqual(receipt.draft.source, { caseId: 'landing-page', version: 1 });
        const restored = await f.restart().prepare(request);
        assert.deepEqual(restored, prepared);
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
            { ...original, executionAgent: 'another-agent' },
            { ...original, caseId: 'weekly-insight' },
            { ...original, version: 99 },
            { ...original, draft: { ...original.draft, workspace: f.directory } },
            { ...original, draft: { ...original.draft, taskId: 'existing' } },
            { ...original, draft: { ...original.draft, source: { ...original.draft.source, version: 99 } } }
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
