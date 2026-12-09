import { jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks';
import { ReadFileTool } from '../../../main/applications/filemgr/tools';

describe('ReadFileTool large-file handling', () => {
    let tempDir: string | undefined;

    afterEach(() => {
        jest.restoreAllMocks();
        if (tempDir && fs.existsSync(tempDir)) {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
        tempDir = undefined;
    });

    test('rejects an oversized whole-file read before loading it into memory', async () => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-read-file-large-'));
        const filePath = path.join(tempDir, 'large.txt');
        fs.writeFileSync(filePath, 'x'.repeat(200 * 1024), 'utf8');
        const readSpy = jest.spyOn(fs.promises, 'readFile');
        const task = new TaskState(new TaskManagerState(), null);
        task.workspace = tempDir;
        const tool = new ReadFileTool();

        await expect(tool.executeCommand({ file_path: filePath }, task)).rejects.toThrow(/160/);
        expect(readSpy).not.toHaveBeenCalled();
    });
});
