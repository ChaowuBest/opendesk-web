import { beforeAll, expect, jest, test } from '@jest/globals';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

jest.unstable_mockModule('../../../main/applications/registry.js', () => ({ ApplicationRegistry: {} }));
jest.unstable_mockModule('../../../main/aikernel/agents/registry.js', () => ({ AgentRegistry: {} }));
jest.unstable_mockModule('../../../main/aikernel/skill.js', () => ({ SkillRegistry: {} }));
let registerInspirationHandlers: typeof import('../../../main/applications/inspiration/electron.js').registerInspirationHandlers;
beforeAll(async () => {
    ({ registerInspirationHandlers } = await import('../../../main/applications/inspiration/electron.js'));
});

test('new requests create distinct tasks in the configured workspace without reusing unrelated tasks', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-electron-'));
    try {
        const workspace = path.join(await fs.realpath(root), 'workspace');
        const makeTask = (taskId: string, directory: string) => ({
            task_id: taskId,
            workspace: directory,
            agentId: 'main',
            task_status: 'waiting',
            getExecutionHost: () => ({ type: 'local' })
        });
        const tasks = [makeTask('unrelated-task', workspace)];
        const createTask = jest.fn(async (directory: string) => {
            const id = `created-${tasks.length}`;
            tasks.push(makeTask(id, directory));
            return id;
        });
        const handlers = new Map<string, (...args: any[]) => any>();
        registerInspirationHandlers({
            ipcMain: {
                handle: (channel, handler) => {
                    handlers.set(channel, handler);
                }
            },
            catalogDirectory: path.resolve('src/tests/ut/inspiration/fixtures'),
            runsDirectory: path.join(root, 'data'),
            getTaskWorkspace: () => workspace,
            locale: () => 'en-US',
            taskManager: { tasks, getTask: (id: string) => tasks.find((task) => task.task_id === id) } as any,
            getMainAgentId: () => 'main',
            ensureFullyLoaded: async () => {},
            getAvailableSkills: async () => [],
            createTask
        });
        const prepare = handlers.get('inspiration:prepare')!;
        const request = { caseId: 'landing-page', requestId: randomUUID(), action: 'task', useSampleInputs: true };
        const first = await prepare(undefined, request);
        expect(first.status).toBe('ok');
        expect(first.data.taskId).toBe('created-1');
        expect(await prepare(undefined, request)).toEqual(first);
        const second = await prepare(undefined, { ...request, requestId: randomUUID() });
        expect(second.status).toBe('ok');
        expect(second.data.taskId).toBe('created-2');
        expect(createTask).toHaveBeenCalledTimes(2);
        expect(tasks.every((task) => task.workspace === workspace)).toBe(true);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});
