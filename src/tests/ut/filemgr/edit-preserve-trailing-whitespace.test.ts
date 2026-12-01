import fs from 'fs';
import os from 'os';
import path from 'path';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks';
import { EditFileTool, SearchReplaceTool } from '../../../main/applications/filemgr/tools';

function createTask(workspace: string): TaskState {
    const task = new TaskState(new TaskManagerState(), null);
    task.workspace = workspace;
    return task;
}

describe('filemgr edit tools 保留未编辑行的行尾空白', () => {
    let tempDir: string;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-edit-whitespace-'));
    });

    afterEach(() => {
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('editFile 只替换目标文本，不清理其它行的行尾空格/制表符', async () => {
        const filePath = path.join(tempDir, 'doc.md');
        fs.writeFileSync(filePath, 'first line   \nold text\nthird line\t\n', 'utf8');

        await new EditFileTool().executeCommand(
            { filePath, oldString: 'old text', newString: 'new text' },
            createTask(tempDir)
        );

        expect(fs.readFileSync(filePath, 'utf8')).toBe('first line   \nnew text\nthird line\t\n');
    });

    test('searchReplace 同样不清理整文件行尾空白', async () => {
        const filePath = path.join(tempDir, 'config.yaml');
        fs.writeFileSync(filePath, 'key: value  \nold: 1\nother: 2\t\n', 'utf8');

        await new SearchReplaceTool().executeCommand(
            { filePath, oldString: 'old: 1', newString: 'old: 3' },
            createTask(tempDir)
        );

        expect(fs.readFileSync(filePath, 'utf8')).toBe('key: value  \nold: 3\nother: 2\t\n');
    });

    test('newString 自带的行尾空白不会被裁掉', async () => {
        const filePath = path.join(tempDir, 'hard-break.md');
        fs.writeFileSync(filePath, 'before\nTARGET\nafter\n', 'utf8');

        await new EditFileTool().executeCommand(
            { filePath, oldString: 'TARGET', newString: 'TARGET  ' },
            createTask(tempDir)
        );

        expect(fs.readFileSync(filePath, 'utf8')).toBe('before\nTARGET  \nafter\n');
    });
});
