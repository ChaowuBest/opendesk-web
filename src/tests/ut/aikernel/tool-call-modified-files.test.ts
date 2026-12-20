import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AssistantMessage, ToolCall, ToolCallMessagePart } from '../../../main/aikernel/messages.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { ApplyPatchTool, EditFileTool, WriteFileTool } from '../../../main/applications/filemgr/tools.js';
import { runWithRenderWorkspace } from '../../../main/utils/marked-file-link.js';
import { renderMicrocompactReplacementText } from '../../../main/aikernel/compaction/microcompact-render.js';
import { getToolCallModifiedFiles } from '../../../main/aikernel/task/modified-files.js';
import { t } from '../../../locale/index.js';

describe('getToolCallModifiedFiles', () => {
    const call = (overrides: Record<string, unknown> = {}) =>
        ({
            tool_name: 'writeFile',
            status: 'success',
            args_object: { path: 'src/a.ts' },
            ...overrides
        }) as any;

    test('writeFile 成功时返回 path 参数', () => {
        expect(getToolCallModifiedFiles(call())).toEqual(['src/a.ts']);
    });

    test('editFile / searchReplace 成功时返回 filePath 参数', () => {
        expect(getToolCallModifiedFiles(call({ tool_name: 'editFile', args_object: { filePath: 'a.ts' } }))).toEqual([
            'a.ts'
        ]);
        expect(
            getToolCallModifiedFiles(call({ tool_name: 'searchReplace', args_object: { filePath: 'b.ts' } }))
        ).toEqual(['b.ts']);
    });

    test('带 toolset 前缀的工具名同样识别', () => {
        expect(getToolCallModifiedFiles(call({ tool_name: 'filemgr-writeFile' }))).toEqual(['src/a.ts']);
    });

    test('失败或未完成的调用不计入', () => {
        expect(getToolCallModifiedFiles(call({ status: 'error' }))).toEqual([]);
        expect(getToolCallModifiedFiles(call({ status: 'running' }))).toEqual([]);
        // 文件类工具失败时 status 仍是 success，错误写在 result 里
        expect(getToolCallModifiedFiles(call({ result: '错误: 文件不存在 - src/a.ts' }))).toEqual([]);
    });

    test('writeFile 被「先读后写」守卫拒绝时不计入', () => {
        for (const message of [
            'File has not been read yet. Read it first with readFile before writing to it.',
            'File has only been partially read. Read the full file with readFile before overwriting it.',
            'File has been modified since read. Read it again with readFile before attempting to write it.'
        ]) {
            expect(getToolCallModifiedFiles(call({ result: message }))).toEqual([]);
        }
        // 成功写入的回读文案不会被误判
        expect(getToolCallModifiedFiles(call({ result: '文件内容写入成功。磁盘回读校验：共 3 行 / 10 字节' }))).toEqual(
            ['src/a.ts']
        );
    });

    test('非文件修改类工具不计入', () => {
        expect(getToolCallModifiedFiles(call({ tool_name: 'readFile', args_object: { file_path: 'a.ts' } }))).toEqual(
            []
        );
        expect(getToolCallModifiedFiles(call({ tool_name: 'globFiles' }))).toEqual([]);
    });

    test('applyPatch 只收集结果中成功落盘的文件', () => {
        const result = [
            '✅ 创建: /repo/new.ts',
            '❌ 失败: /repo/broken.ts - 上下文行不匹配',
            '✅ 更新: /repo/old.ts'
        ].join('\n');
        expect(getToolCallModifiedFiles(call({ tool_name: 'applyPatch', args_object: { patch: '' }, result }))).toEqual(
            ['/repo/new.ts', '/repo/old.ts']
        );
    });

    test('旧补丁没有成功记录时不能按请求的文件推断成功', () => {
        const patch = ['--- a/src/x.ts', '+++ b/src/x.ts', '@@ -1 +1 @@', '--- /dev/null', '+++ b/src/y.ts'].join('\n');
        for (const result of [undefined, '❌ 失败: /repo/src/x.ts', '⚠️ 文件不存在: /repo/src/y.ts']) {
            expect(getToolCallModifiedFiles(call({ tool_name: 'applyPatch', args_object: { patch }, result }))).toEqual(
                []
            );
        }
    });

    test('成功回读的文件正文含守卫提示仍算已编辑', () => {
        const result = '文件内容写入成功。磁盘回读校验：共 1 行。尾部 1 行：\n  File has not been read yet.';
        expect(getToolCallModifiedFiles(call({ result }))).toEqual(['src/a.ts']);
    });

    test('旧调用以渲染工作区解析路径，压缩后无结果的失败调用不猜测成功', () => {
        const tc = new ToolCall(0, 'legacy', 'filemgr-editFile', JSON.stringify({ filePath: './src/../a.ts' }));
        tc.status = 'success';
        tc.result = '成功替换 1 处';
        expect(runWithRenderWorkspace(process.cwd(), () => tc.toRenderJSON())).toMatchObject({
            modified_files: [path.resolve('a.ts').replace(/\\/g, '/')]
        });
        tc.setMicrocompact({ strategy: 'local_clear' });
        tc.result = undefined;
        expect(tc.toRenderJSON()).not.toHaveProperty('modified_files');
    });

    test('args_object 缺失时回退解析 args_string', () => {
        expect(
            getToolCallModifiedFiles(call({ args_object: {}, args_string: JSON.stringify({ path: 'from-string.ts' }) }))
        ).toEqual(['from-string.ts']);
    });

    test('ToolCall.toRenderJSON 仅在成功修改文件时携带 modified_files', () => {
        const tc = new ToolCall(0, 'call-w', 'writeFile', JSON.stringify({ path: 'src/a.ts', content: 'x' }));
        tc.args_object = { path: 'src/a.ts', content: 'x' };
        tc.status = 'success';
        expect(tc.toRenderJSON()).toMatchObject({ modified_files: ['src/a.ts'] });

        const failed = new ToolCall(0, 'call-f', 'writeFile', JSON.stringify({ path: 'src/a.ts', content: 'x' }));
        failed.args_object = { path: 'src/a.ts', content: 'x' };
        failed.status = 'error';
        expect(failed.toRenderJSON()).not.toHaveProperty('modified_files');

        const read = new ToolCall(0, 'call-r', 'readFile', '{}');
        read.status = 'success';
        expect(read.toRenderJSON()).not.toHaveProperty('modified_files');
    });
});

describe('实际文件工具与历史回放', () => {
    let workspace: string;
    let task: TaskState;

    beforeEach(() => {
        workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-turn-files-'));
        task = new TaskState(new TaskManagerState(), null);
        task.harnessContext.workspace = workspace;
    });

    afterEach(() => fs.rmSync(workspace, { recursive: true, force: true }));

    function reload(tc: ToolCall) {
        tc.result = renderMicrocompactReplacementText(tc);
        tc.setMicrocompact({ strategy: 'local_clear' });
        const restored = ToolCall.assign(JSON.parse(JSON.stringify(tc)));
        expect(restored.result).toBeUndefined();
        const part = new ToolCallMessagePart();
        part.toolcalls.push(restored);
        task.chat_context.appendMessage(new AssistantMessage([part]));
        return restored;
    }

    test('同一路径的失败和成功补丁按操作区分，压缩后卡片与变更面板一致', async () => {
        fs.writeFileSync(path.join(workspace, 'a.ts'), 'old\n');
        const patch = [
            '--- a/a.ts',
            '+++ b/a.ts',
            '@@ -1 +1 @@',
            '-wrong',
            '+phantom',
            '--- a/a.ts',
            '+++ b/a.ts',
            '@@ -1 +1 @@',
            '-old',
            '+new',
            '--- a/missing.ts',
            '+++ /dev/null',
            '@@ -1 +0,0 @@',
            '-nothing'
        ].join('\n');
        const tc = new ToolCall(0, 'patch', 'filemgr-applyPatch', JSON.stringify({ patch }));
        const result = await new ApplyPatchTool().execute({ patch }, undefined, task, tc);
        tc.status = result.status;
        tc.result = result.result;
        expect(tc.result).toContain('❌');
        expect(tc.result).toContain('✅');
        const patchTool = new ApplyPatchTool();
        const summary = t('tools.pool.result', { successful: 1, failed: 2 });
        expect(await patchTool.renderToolCall(tc)).toContain(summary);
        expect(patchTool.renderToolCallCli(tc, 120)?.join('\n')).toContain(summary);
        const files = [path.join(workspace, 'a.ts').replace(/\\/g, '/')];
        expect(getToolCallModifiedFiles(tc)).toEqual(files);
        expect(reload(tc).toRenderJSON()).toMatchObject({ modified_files: files });
        expect(task.getTaskChanges()).toMatchObject({ totalFiles: 1, totalAdded: 1, totalRemoved: 1 });
    });

    test('写入记录保留执行时的绝对路径，失败编辑即使压缩也不出现在两个视图', async () => {
        const args = { path: 'a.ts', content: 'File has not been read yet.', mode: 'overwrite' as const };
        const write = new ToolCall(0, 'write', 'writeFile', JSON.stringify(args));
        const written = await new WriteFileTool().execute(args, undefined, task, write);
        write.status = written.status;
        write.result = written.result;
        const editArgs = { filePath: 'b.ts', oldString: 'x', newString: 'y', expectedReplacements: 1 };
        const edit = new ToolCall(0, 'failed', 'editFile', JSON.stringify(editArgs));
        const failed = await new EditFileTool().execute(editArgs, undefined, task, edit);
        edit.status = failed.status;
        edit.result = failed.result;
        expect(edit.result).toMatch(/^错误:/);
        expect(reload(write).toRenderJSON()).toMatchObject({
            modified_files: [path.join(workspace, 'a.ts').replace(/\\/g, '/')]
        });
        expect(reload(edit).toRenderJSON()).not.toHaveProperty('modified_files');
        expect(task.getTaskChanges().totalFiles).toBe(1);
    });

    test('整批失败的实际补丁持久化空记录，旧参数不能覆盖落盘结果', async () => {
        const patch = '--- a/missing.ts\n+++ b/missing.ts\n@@ -1 +1 @@\n-old\n+new';
        const tc = new ToolCall(0, 'fail', 'applyPatch', JSON.stringify({ patch }));
        const result = await new ApplyPatchTool().execute({ patch }, undefined, task, tc);
        tc.status = result.status;
        tc.result = result.result;
        expect(tc.result).toContain('❌');
        expect(tc.toRenderJSON()).not.toHaveProperty('modified_files');
        const restored = reload(tc);
        expect(restored.file_modifications).toEqual([]);
        const patchTool = new ApplyPatchTool();
        const summary = t('tools.pool.result', { successful: 0, failed: 1 });
        expect(await patchTool.renderToolCall(restored)).toContain(summary);
        expect(patchTool.renderToolCallCli(restored, 120)?.join('\n')).toContain(summary);
        expect(getToolCallModifiedFiles(restored)).toEqual([]);
        expect(task.getTaskChanges().totalFiles).toBe(0);
    });

    test('补丁创建、删除及后续编辑按实际文件合并统计', async () => {
        fs.writeFileSync(path.join(workspace, 'old.ts'), 'gone\n');
        const patch = [
            '--- /dev/null',
            '+++ b/new.ts',
            '@@ -0,0 +1 @@',
            '+one',
            '--- a/old.ts',
            '+++ /dev/null',
            '@@ -1 +0,0 @@',
            '-gone'
        ].join('\n');
        const tc = new ToolCall(0, 'create-delete', 'applyPatch', JSON.stringify({ patch }));
        const result = await new ApplyPatchTool().execute({ patch }, undefined, task, tc);
        tc.status = result.status;
        tc.result = result.result;
        expect(getToolCallModifiedFiles(reload(tc))).toHaveLength(2);
        const editArgs = { filePath: './new.ts', oldString: 'one', newString: 'two', expectedReplacements: 1 };
        const edit = new ToolCall(0, 'edit', 'editFile', JSON.stringify(editArgs));
        const edited = await new EditFileTool().execute(editArgs, undefined, task, edit);
        edit.status = edited.status;
        edit.result = edited.result;
        expect(getToolCallModifiedFiles(reload(edit))).toHaveLength(1);
        const summary = task.getTaskChanges();
        expect(summary).toMatchObject({ totalFiles: 2, totalAdded: 1, totalRemoved: 1 });
        expect(summary.files[0].changes[0].hunks[0].lines[0].content).toBe('two');
    });
});
