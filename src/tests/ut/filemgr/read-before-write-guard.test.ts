import fs from 'fs';
import os from 'os';
import path from 'path';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks';
import { EditFileTool, ReadFileTool, WriteFileTool } from '../../../main/applications/filemgr/tools';

let tempRootDir: string | undefined;

function createTempDir(): string {
    tempRootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-rbw-guard-'));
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

const makeLines = (n: number) => Array.from({ length: n }, (_, i) => `line_${i + 1}=value_${i + 1}`).join('\n');

describe('覆盖已有文件的「先读后写」守卫', () => {
    afterEach(() => {
        cleanupTempDir();
    });

    test('只读了一部分就整文件覆盖 → 拒绝（partial_view）', async () => {
        const tempDir = createTempDir();
        const filePath = path.join(tempDir, 'big.conf').replace(/\\/g, '/');
        fs.writeFileSync(filePath, makeLines(3000), 'utf8');
        const task = createTask(tempDir);
        const readTool = new ReadFileTool();
        const writeTool = new WriteFileTool();

        // 只读前 10 行
        await readTool.executeCommand({ file_path: filePath, offset: 1, limit: 10 }, task);

        const result = await writeTool.executeCommand({ path: filePath, mode: 'overwrite', content: 'DONE' }, task);

        expect(result).toContain('partially read');
        // 文件未被破坏
        expect(fs.readFileSync(filePath, 'utf8').split('\n')).toHaveLength(3000);
    });

    test('全量读后覆盖 → 允许', async () => {
        const tempDir = createTempDir();
        const filePath = path.join(tempDir, 'small.conf').replace(/\\/g, '/');
        fs.writeFileSync(filePath, makeLines(20), 'utf8');
        const task = createTask(tempDir);
        const readTool = new ReadFileTool();
        const writeTool = new WriteFileTool();

        await readTool.executeCommand({ file_path: filePath }, task);
        const result = await writeTool.executeCommand({ path: filePath, mode: 'overwrite', content: 'DONE' }, task);

        expect(result).toContain('文件内容写入成功');
        expect(fs.readFileSync(filePath, 'utf8')).toBe('DONE');
    });

    test('没读就覆盖 → 拒绝（not_read）', async () => {
        const tempDir = createTempDir();
        const filePath = path.join(tempDir, 'never-read.conf').replace(/\\/g, '/');
        fs.writeFileSync(filePath, 'old', 'utf8');
        const task = createTask(tempDir);

        const result = await new WriteFileTool().executeCommand(
            { path: filePath, mode: 'overwrite', content: 'new' },
            task
        );

        expect(result).toContain('has not been read yet');
        expect(fs.readFileSync(filePath, 'utf8')).toBe('old');
    });

    test('大文件（>160KB）禁止整文件覆盖，引导精确编辑', async () => {
        const tempDir = createTempDir();
        const filePath = path.join(tempDir, 'huge.log').replace(/\\/g, '/');
        fs.writeFileSync(filePath, 'x'.repeat(200 * 1024), 'utf8');
        const task = createTask(tempDir);
        // 手动标记为「全量读过」（真实场景大文件也读不完），验证大文件分支独立生效
        const stat = fs.statSync(filePath);
        task.getFileReadState().set(filePath, {
            content: '',
            timestamp: Math.floor(stat.mtimeMs),
            offset: 1,
            isPartialView: false
        });

        const result = await new WriteFileTool().executeCommand(
            { path: filePath, mode: 'overwrite', content: 'DONE' },
            task
        );

        expect(result).toContain('禁止整文件覆盖');
        expect(result).toContain('editFile');
    });

    test('追加模式不要求先读', async () => {
        const tempDir = createTempDir();
        const filePath = path.join(tempDir, 'append.log').replace(/\\/g, '/');
        fs.writeFileSync(filePath, 'old\n', 'utf8');
        const task = createTask(tempDir);

        const result = await new WriteFileTool().executeCommand(
            { path: filePath, mode: 'append', content: 'new' },
            task
        );

        expect(result).toContain('文件内容追加成功');
        expect(fs.readFileSync(filePath, 'utf8')).toBe('old\nnew');
    });

    test('部分读后精确编辑（editFile）→ 允许，不丢内容', async () => {
        const tempDir = createTempDir();
        const filePath = path.join(tempDir, 'edit.conf').replace(/\\/g, '/');
        fs.writeFileSync(filePath, makeLines(3000), 'utf8');
        const task = createTask(tempDir);

        // 只读前 2 行（partial），但 editFile 只替换 oldString，不丢内容
        await new ReadFileTool().executeCommand({ file_path: filePath, offset: 1, limit: 2 }, task);
        const result = await new EditFileTool().executeCommand(
            { filePath, oldString: 'line_1=value_1', newString: 'line_1=edited' },
            task,
            undefined
        );

        expect(result).toContain('成功替换 1 处');
        const content = fs.readFileSync(filePath, 'utf8');
        expect(content).toContain('line_1=edited');
        expect(content.split('\n')).toHaveLength(3000);
    });

    test('环境变量可关闭守卫（客户逃生门）', async () => {
        const tempDir = createTempDir();
        const filePath = path.join(tempDir, 'escape.conf').replace(/\\/g, '/');
        fs.writeFileSync(filePath, 'old', 'utf8');
        const task = createTask(tempDir);
        const prev = process.env.OPENDESK_ENFORCE_FILE_READ_BEFORE_WRITE;
        process.env.OPENDESK_ENFORCE_FILE_READ_BEFORE_WRITE = '0';
        try {
            const result = await new WriteFileTool().executeCommand(
                { path: filePath, mode: 'overwrite', content: 'new' },
                task
            );
            expect(result).toContain('文件内容写入成功');
            expect(fs.readFileSync(filePath, 'utf8')).toBe('new');
        } finally {
            if (prev === undefined) delete process.env.OPENDESK_ENFORCE_FILE_READ_BEFORE_WRITE;
            else process.env.OPENDESK_ENFORCE_FILE_READ_BEFORE_WRITE = prev;
        }
    });
});
