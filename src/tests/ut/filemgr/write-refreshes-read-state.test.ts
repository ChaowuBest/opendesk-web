import fs from 'fs';
import os from 'os';
import path from 'path';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks';
import { EditFileTool, ReadFileTool, SearchReplaceTool, WriteFileTool } from '../../../main/applications/filemgr/tools';

let tempRootDir: string | undefined;

function createTempDir(): string {
    tempRootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-write-refreshes-read-state-'));
    return tempRootDir;
}

function cleanupTempDir(): void {
    if (tempRootDir && fs.existsSync(tempRootDir)) {
        fs.rmSync(tempRootDir, { recursive: true, force: true });
    }
    tempRootDir = undefined;
}

function createTask(workspace: string): TaskState {
    const task = new TaskState(new TaskManagerState(), null);
    task.workspace = workspace;
    return task;
}

async function readFile(tool: ReadFileTool, task: TaskState, filePath: string): Promise<string> {
    return await tool.executeCommand({ file_path: filePath }, task);
}

async function readAndExpectState(task: TaskState, readTool: ReadFileTool, filePath: string): Promise<void> {
    const result = await readFile(readTool, task, filePath);
    expect(result.startsWith('[文件] ')).toBe(true);
    expect(task.getFileReadState().get(filePath)).toBeDefined();
}

describe('local writes refresh readFile state', () => {
    afterEach(() => {
        cleanupTempDir();
    });

    test('writeFile overwrite marks the file as fully read', async () => {
        const tempDir = createTempDir();
        const filePath = path.join(tempDir, 'overwrite.txt');
        fs.writeFileSync(filePath, 'before', 'utf8');
        const task = createTask(tempDir);
        const readTool = new ReadFileTool();
        const writeTool = new WriteFileTool();
        const editTool = new EditFileTool();

        await readAndExpectState(task, readTool, filePath);
        const writeResult = await writeTool.executeCommand({ path: filePath, content: 'after' }, task);

        expect(writeResult).toContain('文件内容写入成功');
        const state = task.getFileReadState().get(filePath);
        expect(state).toBeDefined();
        expect(state?.isPartialView).toBe(false);
        expect(state?.content).toContain('after');

        // writeFile 后紧接 editFile 不应再要求 readFile
        const editResult = await editTool.executeCommand(
            { filePath, oldString: 'after', newString: 'after-edit' },
            task
        );
        expect(editResult).toContain('成功替换 1 处');
    });

    test('writeFile append records a partial view but allows precise edit', async () => {
        const tempDir = createTempDir();
        const filePath = path.join(tempDir, 'append.txt');
        fs.writeFileSync(filePath, 'one\n', 'utf8');
        const task = createTask(tempDir);
        const readTool = new ReadFileTool();
        const writeTool = new WriteFileTool();
        const editTool = new EditFileTool();

        await readAndExpectState(task, readTool, filePath);
        const appendResult = await writeTool.executeCommand({ path: filePath, content: 'two', mode: 'append' }, task);

        expect(appendResult).toContain('文件内容追加成功');
        const state = task.getFileReadState().get(filePath);
        expect(state).toBeDefined();
        expect(state?.isPartialView).toBe(true);

        // 追加后直接整文件覆盖仍要求全量读，不能因为 append 被放行
        const overwriteResult = await writeTool.executeCommand(
            { path: filePath, mode: 'overwrite', content: 'DONE' },
            task
        );
        expect(overwriteResult).toContain('partially read');

        // 追加后精确编辑允许；editFile 本身读取了全文，编辑后状态转为全量已读
        const editResult = await editTool.executeCommand({ filePath, oldString: 'two', newString: 'two-edit' }, task);
        expect(editResult).toContain('成功替换 1 处');
    });

    test('editFile allows a second edit without another readFile', async () => {
        const tempDir = createTempDir();
        const filePath = path.join(tempDir, 'edit.txt');
        fs.writeFileSync(filePath, 'alpha\nbeta\ngamma', 'utf8');
        const task = createTask(tempDir);
        const readTool = new ReadFileTool();
        const editTool = new EditFileTool();

        await readAndExpectState(task, readTool, filePath);
        const first = await editTool.executeCommand({ filePath, oldString: 'beta', newString: 'delta' }, task);
        expect(first).toContain('成功替换 1 处');

        const second = await editTool.executeCommand({ filePath, oldString: 'delta', newString: 'epsilon' }, task);
        expect(second).toContain('成功替换 1 处');
        expect(fs.readFileSync(filePath, 'utf8')).toContain('epsilon');
    });

    test('searchReplace allows a following edit without another readFile', async () => {
        const tempDir = createTempDir();
        const filePath = path.join(tempDir, 'replace.txt');
        fs.writeFileSync(filePath, 'hello world', 'utf8');
        const task = createTask(tempDir);
        const readTool = new ReadFileTool();
        const searchReplaceTool = new SearchReplaceTool();
        const editTool = new EditFileTool();

        await readAndExpectState(task, readTool, filePath);
        const replaceResult = await searchReplaceTool.executeCommand(
            { filePath, oldString: 'world', newString: 'opendesk' },
            task
        );
        expect(replaceResult).toContain('成功替换 1 处');

        const editResult = await editTool.executeCommand(
            { filePath, oldString: 'opendesk', newString: 'opendesk-edit' },
            task
        );
        expect(editResult).toContain('成功替换 1 处');
    });

    test('writeFile overwrite without prior read is still rejected', async () => {
        const tempDir = createTempDir();
        const filePath = path.join(tempDir, 'no-prior-read.txt');
        fs.writeFileSync(filePath, 'before', 'utf8');
        const task = createTask(tempDir);
        const writeTool = new WriteFileTool();

        const writeResult = await writeTool.executeCommand({ path: filePath, content: 'after' }, task);

        expect(writeResult).toContain('has not been read yet');
        expect(task.getFileReadState().get(filePath)).toBeUndefined();
        expect(fs.readFileSync(filePath, 'utf8')).toBe('before');
    });
});
