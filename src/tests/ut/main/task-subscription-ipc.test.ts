import { expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';

test('subscribing before reading history preserves the corrupted-task response', async () => {
    const manager = new TaskManagerState();
    const task = new TaskState(manager);
    task._corrupted = true;
    manager.tasks.push(task);
    const save = jest.spyOn(manager, 'saveSync').mockImplementation(() => undefined);
    const source = readFileSync(new URL('../../../main/main.ts', import.meta.url), 'utf8');
    const parsed = ts.createSourceFile('main.ts', source, ts.ScriptTarget.ES2022, true);
    const channels = new Set(['taskManager:subscribeTaskUpdate', 'taskManager:getFullTask']);
    const handlers = new Map<string, (event: object, taskId: string) => Promise<unknown> | unknown>();
    const context = {
        ipcMain: { handle: handlers.set.bind(handlers) },
        globalState: { taskManagerState: manager },
        t: (key: string) => key
    };
    const visit = (node: ts.Node) => {
        if (
            ts.isCallExpression(node) &&
            node.expression.getText(parsed) === 'ipcMain.handle' &&
            ts.isStringLiteral(node.arguments[0]) &&
            channels.has(node.arguments[0].text)
        ) {
            runInNewContext(node.getText(parsed), context);
        }
        ts.forEachChild(node, visit);
    };
    visit(parsed);

    const event = { senderFrame: {} };
    await handlers.get('taskManager:subscribeTaskUpdate')!(event, task.task_id);
    expect(save).not.toHaveBeenCalled();
    await expect(handlers.get('taskManager:getFullTask')!(event, task.task_id)).resolves.toMatchObject({
        status: 'error',
        code: 'TASK_CORRUPTED'
    });
    expect(save).toHaveBeenCalledTimes(1);
});
