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
    test('rejects malformed IDs before touching tasks or host caches', () => {
        const clear = jest.fn();
        const manager = createManager();
        expect(releaseTaskMemory(null, manager, clear)).toEqual({
            status: 'error',
            message: 'taskId must be a string'
        });
        expect(manager.peekTask).not.toHaveBeenCalled();
        expect(manager.requestTaskMemoryRelease).not.toHaveBeenCalled();
        expect(clear).not.toHaveBeenCalled();
    });

    test('a missing task is an idempotent success without altering host caches', () => {
        const clear = jest.fn();
        const manager = createManager();
        expect(releaseTaskMemory('deleted', manager, clear)).toEqual({
            status: 'ok',
            data: { released: false }
        });
        expect(manager.requestTaskMemoryRelease).not.toHaveBeenCalled();
        expect(clear).not.toHaveBeenCalled();
    });

    test('clears the rendered cache before unloading only the requested task', () => {
        const events: string[] = [];
        const other = { task_id: 'other', unload: jest.fn(() => true) };
        const task = {
            task_id: 'target',
            ensureLoaded() {
                throw new Error('releasing must not reload a task');
            },
            unload() {
                events.push('unload');
                return true;
            }
        };
        expect(releaseTaskMemory('target', createManager(other, task), (id) => events.push(`clear:${id}`))).toEqual({
            status: 'ok',
            data: { released: true }
        });
        expect(events).toEqual(['clear:target', 'unload']);
        expect(other.unload).not.toHaveBeenCalled();
    });

    test('keeps the unload result when a task is already unloaded or cannot be released', () => {
        const clear = jest.fn();
        const task = { task_id: 'target', unload: jest.fn(() => false) };
        expect(releaseTaskMemory('target', createManager(task), clear)).toEqual({
            status: 'ok',
            data: { released: false }
        });
        expect(clear).toHaveBeenCalledWith('target');
    });

    test('does not turn an unloading failure into a successful release', () => {
        const failure = new Error('unload failed');
        const task = {
            task_id: 'target',
            unload() {
                throw failure;
            }
        };
        expect(() => releaseTaskMemory('target', createManager(task), () => {})).toThrow(failure);
    });
});
