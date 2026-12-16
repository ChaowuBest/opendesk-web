import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { InspirationService } from '../../../../main/applications/inspiration/prepare.js';

test('make-yours tasks use the configured workspace with isolated case files inside it', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-workspace-'));
    try {
        const workspace = path.join(root, 'My workspace');
        const dataRuns = path.join(root, 'application-data', 'runs');
        await fs.mkdir(workspace);
        await fs.writeFile(path.join(workspace, 'report.html'), 'Keep my report');
        let selectedWorkspace = workspace;
        const tasks = new Map<string, string>();
        const options = {
            catalogDirectory: path.resolve('src/tests/ut/inspiration/fixtures'),
            runsDirectory: dataRuns,
            getTaskWorkspace: () => selectedWorkspace,
            locale: () => 'en-US',
            translate: (_key: string, values: Record<string, string>) => Object.values(values).join('\n'),
            validateSkills: async () => {},
            validateTarget: async (id: string, expectedWorkspace?: string) =>
                assert.equal(tasks.get(id), expectedWorkspace),
            createTask: async (directory: string) => {
                const id = `task-${tasks.size + 1}`;
                tasks.set(id, directory);
                return id;
            }
        };
        const service = new InspirationService(options);
        const request = {
            caseId: 'landing-page',
            requestId: randomUUID(),
            action: 'task' as const,
            useSampleInputs: true
        };
        const first = await service.prepare(request);
        assert.equal(tasks.get(first.taskId!), workspace);
        assert.equal(first.taskWorkspace, workspace);
        assert.ok(first.workspace.startsWith(workspace + path.sep));
        assert.ok(first.previewPath!.startsWith(first.workspace + path.sep));
        assert.ok(first.prompt.includes(workspace));
        assert.ok(first.prompt.includes(first.workspace));
        assert.ok(first.filePaths.every((file) => file.startsWith(first.workspace + path.sep)));
        assert.deepEqual(await new InspirationService(options).prepare(request), first);
        assert.equal(tasks.size, 1);
        const second = await service.prepare({ ...request, requestId: randomUUID() });
        assert.notEqual(first.taskId, second.taskId);
        assert.notEqual(first.workspace, second.workspace);
        assert.equal(tasks.get(second.taskId!), workspace);
        assert.equal(await fs.readFile(path.join(workspace, 'report.html'), 'utf8'), 'Keep my report');
        selectedWorkspace = path.join(root, 'Changed workspace');
        const third = await service.prepare({ ...request, requestId: randomUUID() });
        assert.equal(tasks.get(third.taskId!), selectedWorkspace);
        assert.ok(third.workspace.startsWith(selectedWorkspace + path.sep));
        await assert.rejects(fs.stat(dataRuns), { code: 'ENOENT' });
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('workspace preparation rejects a linked inspiration folder that escapes the selected workspace', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-workspace-'));
    try {
        const workspace = path.join(root, 'workspace');
        const outside = path.join(root, 'outside');
        await fs.mkdir(workspace);
        await fs.mkdir(outside);
        await fs.symlink(
            outside,
            path.join(workspace, 'inspiration'),
            process.platform === 'win32' ? 'junction' : 'dir'
        );
        const service = new InspirationService({
            catalogDirectory: path.resolve('src/tests/ut/inspiration/fixtures'),
            runsDirectory: path.join(root, 'data'),
            getTaskWorkspace: () => workspace,
            locale: () => 'en-US',
            validateSkills: async () => {},
            validateTarget: async () => {},
            createTask: async () => {
                throw new Error('Must not create a task');
            }
        });
        await assert.rejects(
            service.prepare({ caseId: 'landing-page', requestId: randomUUID(), action: 'task', useSampleInputs: true }),
            { code: 'invalidWorkspace' }
        );
        assert.deepEqual(await fs.readdir(outside), []);
    } finally {
        // 用例创建了目录联接（junction），Windows 上删除时需重试等待句柄释放
        await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});

test('workspace preparation rejects a relative task workspace before touching the filesystem', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-workspace-'));
    try {
        const runsDirectory = path.join(root, 'data');
        const created: string[] = [];
        const service = new InspirationService({
            catalogDirectory: path.resolve('src/tests/ut/inspiration/fixtures'),
            runsDirectory,
            // 任务工作区必须是绝对路径：相对路径会随进程工作目录漂移，不能用来存放案例文件
            getTaskWorkspace: () => path.join('relative', 'workspace'),
            locale: () => 'en-US',
            validateSkills: async () => {},
            validateTarget: async () => {},
            createTask: async (directory: string) => {
                created.push(directory);
                return 'task-1';
            }
        });
        await assert.rejects(
            service.prepare({ caseId: 'landing-page', requestId: randomUUID(), action: 'task', useSampleInputs: true }),
            { code: 'invalidWorkspace' }
        );
        assert.deepEqual(created, []);
        await assert.rejects(fs.stat(runsDirectory), { code: 'ENOENT' });
    } finally {
        await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});
