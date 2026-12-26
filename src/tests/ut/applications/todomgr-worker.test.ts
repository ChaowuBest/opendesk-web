import { jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import TodoMgrWorker from '../../../main/applications/todomgr/worker.js';
import type { Participant } from '../../../main/aikernel/types/index.js';

function createWorker(): { worker: TodoMgrWorker; tempDir: string } {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-todomgr-worker-'));
    const worker = new TodoMgrWorker('todomgr', tempDir);
    (worker as any).globalTodosPath = path.join(tempDir, 'global_todos.json');
    (worker as any).globalTodos = [];
    return { worker, tempDir };
}

describe('todomgr worker automation task routing', () => {
    let tempDirs: string[] = [];

    afterEach(() => {
        jest.restoreAllMocks();
        for (const tempDir of tempDirs) {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
        tempDirs = [];
    });

    test('an event updates its last trigger only after successful registration', async () => {
        const { worker, tempDir } = createWorker();
        tempDirs.push(tempDir);
        const todo = await worker.addGlobalTodo('日报', '执行', 'medium', undefined, {
            type: 'event',
            bundleName: 'test',
            eventName: 'ready'
        });
        let current = todo;
        jest.spyOn(worker, 'callAppWithResponse')
            .mockRejectedValueOnce(new Error('offline'))
            .mockImplementationOnce(async () => {
                current = await worker.updateGlobalTodo(todo.id, { title: '新的名称' });
                return undefined as never;
            });
        await worker.handleApplicationEvent('test', 'ready', []);
        expect(todo.last_triggered_at).toBeUndefined();
        await worker.handleApplicationEvent('test', 'ready', []);
        expect(current.last_triggered_at).toBeDefined();
    });

    test('stores deliver and workspace, then passes them when triggering', async () => {
        const { worker, tempDir } = createWorker();
        tempDirs.push(tempDir);
        const deliver: Participant = {
            type: 'channel',
            channel: 'feishu',
            accountId: 'default',
            recipientId: 'oc_test'
        };
        const workspace = path.join(tempDir, 'workspace');
        fs.mkdirSync(workspace);

        const todo = await worker.addGlobalTodo('提醒', '检查日报', 'medium', undefined, undefined, deliver, workspace);

        expect(todo.deliver).toEqual(deliver);
        expect(todo.workspace).toBe(workspace);

        const callApp = jest.spyOn(worker, 'callAppWithResponse').mockResolvedValue(undefined);

        await worker.triggerGlobalTodoNow(todo.id);

        expect(callApp).toHaveBeenCalledWith(
            'triggerTodoTask',
            todo.id,
            todo.title,
            todo.content,
            todo.trigger,
            deliver,
            workspace,
            undefined,
            undefined,
            expect.objectContaining({ triggerId: expect.stringMatching(/^event:/), triggeredAt: expect.any(Number) })
        );
    });

    test('stores model and reasoning effort, then passes both when triggering', async () => {
        const { worker, tempDir } = createWorker();
        tempDirs.push(tempDir);
        const callApp = jest.spyOn(worker, 'callAppWithResponse').mockResolvedValue(undefined);

        const todo = await worker.addGlobalTodo(
            '使用指定模型',
            '执行日报',
            'medium',
            undefined,
            undefined,
            undefined,
            undefined,
            'reasoning-pro',
            'high'
        );

        expect(todo.model).toBe('reasoning-pro');
        expect(todo.reasoningEffort).toBe('high');

        await worker.triggerGlobalTodoNow(todo.id);

        expect(callApp).toHaveBeenCalledWith(
            'triggerTodoTask',
            todo.id,
            todo.title,
            todo.content,
            todo.trigger,
            undefined,
            undefined,
            'reasoning-pro',
            'high',
            expect.objectContaining({ triggerId: expect.stringMatching(/^event:/), triggeredAt: expect.any(Number) })
        );
    });

    test('removes an explicit model when the automation returns to the global default', async () => {
        const { worker, tempDir } = createWorker();
        tempDirs.push(tempDir);
        const todo = await worker.addGlobalTodo(
            '指定模型',
            '执行任务',
            'medium',
            undefined,
            undefined,
            undefined,
            undefined,
            'reasoning-pro',
            'medium'
        );

        const updated = await worker.updateGlobalTodo(todo.id, {
            removeModel: true,
            reasoningEffort: ''
        });

        expect(updated.model).toBeUndefined();
        expect(updated.reasoningEffort).toBe('');
    });

    test('removes deliver and workspace from an existing automation task', async () => {
        const { worker, tempDir } = createWorker();
        tempDirs.push(tempDir);
        const deliver: Participant = {
            type: 'channel',
            channel: 'feishu',
            accountId: 'default',
            recipientId: 'oc_test'
        };
        const workspace = path.join(tempDir, 'workspace');

        const todo = await worker.addGlobalTodo('提醒', '检查日报', 'medium', undefined, undefined, deliver, workspace);

        const updated = await worker.updateGlobalTodo(todo.id, {
            removeDeliver: true,
            removeWorkspace: true
        });

        expect(updated.deliver).toBeUndefined();
        expect(updated.workspace).toBeUndefined();
    });

    test('manually running a disabled one-shot does not consume its automatic schedule', async () => {
        const { worker, tempDir } = createWorker();
        tempDirs.push(tempDir);
        const dispatch = jest.spyOn(worker, 'callAppWithResponse').mockResolvedValue(undefined);
        const todo = await worker.addGlobalTodo('One shot', 'Run', 'medium', undefined, {
            type: 'scheduled',
            triggerAt: new Date(Date.now() - 10_000).toISOString(),
            timezone: 'UTC'
        });
        todo.enabled = false;
        await worker.triggerGlobalTodoNow(todo.id);
        await worker.triggerGlobalTodoNow(todo.id);
        expect({ enabled: todo.enabled, last: todo.last_triggered_at }).toEqual({ enabled: false, last: undefined });
        expect(dispatch.mock.calls[0].at(-1)).not.toEqual(dispatch.mock.calls[1].at(-1));

        todo.enabled = true;
        await (worker as any).checkScheduledTriggers();
        await (worker as any).checkScheduledTriggers();
        expect(dispatch).toHaveBeenCalledTimes(3);
        expect({ enabled: todo.enabled, due: Boolean(todo.last_triggered_at) }).toEqual({ enabled: false, due: true });
    });
});
