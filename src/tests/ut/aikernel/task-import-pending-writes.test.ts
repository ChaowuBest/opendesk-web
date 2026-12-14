import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { jest } from '@jest/globals';
import { pauseTaskFileWrite } from '../../pause-task-file-write.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { setCustomOpendeskDirectory } from '../../../main/utils/setting.js';

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

describe('import waits for all in-progress saves', () => {
    let directory: string;
    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'od-import-pending-'));
        setCustomOpendeskDirectory(directory);
    });
    afterEach(() => {
        jest.restoreAllMocks();
        jest.useRealTimers();
        setCustomOpendeskDirectory(undefined);
        fs.rmSync(directory, { recursive: true, force: true });
    });

    test('holds the shared index lock through import promotion and rollback', async () => {
        const manager = new TaskManagerState();
        const imported = new TaskState(manager);
        const taskDirectory = path.join(directory, 'tasks');
        const taskFile = path.join(taskDirectory, `${imported.task_id}.json`);
        const indexFile = path.join(taskDirectory, 'task_list.json');
        const lock = `${indexFile}.lock`;
        const rename = fs.renameSync.bind(fs);
        const unlink = fs.unlinkSync.bind(fs);
        const lockDuringPromotion: boolean[] = [];
        const lockDuringRollback: boolean[] = [];
        jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
            if (to === taskFile) lockDuringPromotion.push(fs.existsSync(lock));
            if (to === indexFile) throw Object.assign(new Error('cannot publish index'), { code: 'EPERM' });
            rename(from, to);
        });
        jest.spyOn(fs, 'unlinkSync').mockImplementation((file) => {
            if (file === taskFile) lockDuringRollback.push(fs.existsSync(lock));
            unlink(file);
        });

        await expect(manager.commitImportedTasks([imported])).rejects.toMatchObject({
            stage: 'writeIndex'
        });
        expect(lockDuringPromotion).toEqual([true]);
        expect(lockDuringRollback).toEqual([true]);
        expect(manager.peekTask(imported.task_id)).toBeUndefined();
        expect(fs.existsSync(taskFile)).toBe(false);
    });

    test.each(['flush', 'timer'] as const)(
        'waits for an older %s writer and preserves the imported index',
        async (source) => {
            if (source === 'timer') {
                jest.useFakeTimers({
                    doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'performance', 'hrtime']
                });
            }
            const manager = new TaskManagerState();
            const existing = new TaskState(manager);
            existing.task_name = 'original';
            existing._dirty = true;
            manager.tasks.push(existing);
            manager.saveSync();
            existing._dirty = true;
            const taskDirectory = path.join(directory, 'tasks');
            const indexPath = path.join(taskDirectory, 'task_list.json');
            const taskPath = path.join(taskDirectory, `${existing.task_id}.json`);
            const write = pauseTaskFileWrite(taskPath);
            let background: Promise<void> | undefined;
            if (source === 'flush') {
                background = manager.flushAllPendingSaves();
            } else {
                manager.save();
                jest.advanceTimersByTime(2000);
            }
            let importing: Promise<void> | undefined;
            try {
                await write.reached;
                if (source === 'timer') {
                    // A second timer starts a write while the older task file commit is still in flight.
                    existing.task_name = 'updated';
                    existing.persistLater();
                    jest.advanceTimersByTime(2000);
                }
                const imported = new TaskState(manager);
                imported.task_name = 'imported';
                const staged = deferred();
                async function* importedTasks() {
                    yield imported;
                    staged.resolve();
                }
                importing = manager.commitImportedTasks(importedTasks());
                await Promise.race([staged.promise, importing]);
                // 暂存完成后只需让提交前的微任务执行。检查实际文件发布，避免等待异步暂存清理。
                await setImmediate();
                expect(fs.existsSync(path.join(taskDirectory, `${imported.task_id}.json`))).toBe(false);
                // The fake clock has fired both save timers. Let Windows rename retries run on the real clock.
                if (source === 'timer') jest.useRealTimers();
                write.resume();
                await Promise.all([background, importing]);
                const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
                expect(index.map((item: any) => item.task_name)).toEqual([
                    source === 'timer' ? 'updated' : 'original',
                    'imported'
                ]);
            } finally {
                if (source === 'timer') jest.useRealTimers();
                write.resume();
                await Promise.allSettled([background, importing, manager.flushAllPendingSaves()]);
                write.restore();
            }
        }
    );
});
