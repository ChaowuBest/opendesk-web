import { describe, expect, jest, test } from '@jest/globals';
import { releaseTaskMemory } from '../../../main/aikernel/task/memory.js';
import type { TaskState } from '../../../main/aikernel/states/tasks.js';

function createManager(...tasks: Pick<TaskState, 'task_id' | 'unload'>[]) {
    return {
        peekTask: jest.fn((id: string) => tasks.find((task) => task.task_id === id) as TaskState | undefined),
        requestTaskMemoryRelease: jest.fn((task: TaskState) => task.unload())
    };
}

describe('releaseTaskMemory', () => {
    test('rejects malformed IDs before touching tasks', () => {
        const manager = createManager();
        expect(releaseTaskMemory(null, manager)).toEqual({
            status: 'error',
            message: 'taskId must be a string'
        });
        expect(manager.peekTask).not.toHaveBeenCalled();
        expect(manager.requestTaskMemoryRelease).not.toHaveBeenCalled();
    });

    test('a missing task is an idempotent success', () => {
        const manager = createManager();
        expect(releaseTaskMemory('deleted', manager)).toEqual({
            status: 'ok',
            data: { released: false }
        });
        expect(manager.requestTaskMemoryRelease).not.toHaveBeenCalled();
    });

    test('unloads only the requested task without loading it', () => {
        const other = { task_id: 'other', unload: jest.fn(() => true) };
        const task = {
            task_id: 'target',
            ensureLoaded() {
                throw new Error('releasing must not reload a task');
            },
            unload: jest.fn(() => true)
        };
        expect(releaseTaskMemory('target', createManager(other, task))).toEqual({
            status: 'ok',
            data: { released: true }
        });
        expect(task.unload).toHaveBeenCalledTimes(1);
        expect(other.unload).not.toHaveBeenCalled();
    });

    test('keeps the unload result when a task is already unloaded or cannot be released', () => {
        const task = { task_id: 'target', unload: jest.fn(() => false) };
        expect(releaseTaskMemory('target', createManager(task))).toEqual({
            status: 'ok',
            data: { released: false }
        });
    });

    test('does not turn an unloading failure into a successful release', () => {
        const failure = new Error('unload failed');
        const task = {
            task_id: 'target',
            unload() {
                throw failure;
            }
        };
        expect(() => releaseTaskMemory('target', createManager(task))).toThrow(failure);
    });
});
