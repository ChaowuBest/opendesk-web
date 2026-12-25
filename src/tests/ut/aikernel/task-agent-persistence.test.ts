import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, test } from '@jest/globals';
import { AgentDecl, type AgentType, type ModeDecl, type TaskContext } from '../../../main/aikernel/agents/common.js';
import { AgentRegistry } from '../../../main/aikernel/agents/registry.js';
import { TaskManagerState } from '../../../main/aikernel/task/manager.js';
import { TaskState } from '../../../main/aikernel/states/tasks.js';
import { deserializeTask, serializeTask } from '../../../main/aikernel/task/serializer.js';

const mode: ModeDecl = {
    id: 'default',
    name: 'Default',
    description: 'Default mode',
    icon: '',
    color: '',
    permissionFactory: () => []
};

class PromptAgent extends AgentDecl {
    readonly agentName = 'prompt-agent';
    readonly dispatchable = true;
    readonly agentType: AgentType = 'custom';
    readonly whenToUse = 'Prompt composition tests';

    supportedModes(): ModeDecl[] {
        return [mode];
    }

    protected defaultModeId(): string {
        return mode.id;
    }

    async createSystemPrompt(_activeMode: ModeDecl | undefined, _taskCtx: TaskContext): Promise<string> {
        return 'agent prompt';
    }
}

/** 在隔离目录里写一份任务 JSON 交给回调，结束后删除目录。 */
function withTaskJson(name: string, json: unknown, run: (filePath: string) => void): void {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-task-serialization-'));
    try {
        const filePath = path.join(directory, name);
        fs.writeFileSync(filePath, JSON.stringify(json));
        run(filePath);
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
}

function createTask(): TaskState {
    const manager = new TaskManagerState();
    const task = new TaskState(manager);
    manager.tasks.push(task);
    return task;
}

describe('任务持久化', () => {
    test('默认使用主 Agent，修改 agentId 会标脏', () => {
        const task = createTask();
        task._dirty = false;

        expect(task.agentId).toBe('main');
        task.agentId = 'agentoffice:reviewer';
        expect(task._dirty).toBe(true);
    });

    test('保留生效的系统提示与自定义提示，便于兼容与调试', () => {
        const task = createTask();
        task.agentId = undefined;
        task._dirty = false;
        task.setSystemPrompt('custom prompt');

        const json = serializeTask(task) as {
            agentId: string | null;
            custom_system_prompt?: string;
            chat_context: { system_prompt?: unknown };
        };

        expect(json.agentId).toBeNull();
        expect(json.custom_system_prompt).toBe('custom prompt');
        expect((json.chat_context.system_prompt as { role?: string }).role).toBe('system');
        expect((json.chat_context.system_prompt as { content?: string }).content).toBe('custom prompt');
        expect(task._dirty).toBe(true);
    });

    test('组合 Agent 提示与持久化的自定义提示，重建时不标脏', async () => {
        const agent = new PromptAgent();
        await AgentRegistry.replaceApplicationAgents([{ bundleName: 'test.prompts', agents: [agent] }]);
        try {
            const task = createTask();
            task.agentId = agent.agentId;
            task.setSystemPrompt('custom prompt');
            task._dirty = false;

            await task.rebuildSystemPrompt();

            expect(task.agent_system_prompt).toBe('agent prompt');
            expect(task.custom_system_prompt).toBe('custom prompt');
            expect(task.chat_context.system_prompt?.content).toBe('agent prompt\n\ncustom prompt');
            expect(task._dirty).toBe(false);
        } finally {
            await AgentRegistry.unloadApplicationAgents();
        }
    });

    test('恢复无 Agent 的显式自定义提示', () => {
        withTaskJson(
            'custom.json',
            {
                task_id: 'custom',
                task_name: 'Custom task',
                task_status: 'waiting',
                agentId: null,
                custom_system_prompt: 'custom prompt',
                chat_context: {
                    system_prompt: { role: 'system', content: 'custom prompt' },
                    messages: []
                },
                created_at: new Date().toISOString()
            },
            (filePath) => {
                const task = deserializeTask(filePath, new TaskManagerState());
                expect(task.agentId).toBeUndefined();
                expect(task.custom_system_prompt).toBe('custom prompt');
                expect(task.chat_context.system_prompt?.content).toBe('custom prompt');
                expect(task._dirty).toBe(false);
            }
        );
    });

    test('activeModeId 随任务 JSON 落盘，重新加载后恢复', () => {
        const task = createTask();
        task.activeModeId = 'readonly';

        withTaskJson('mode.json', serializeTask(task), (filePath) => {
            const restored = deserializeTask(filePath, new TaskManagerState());
            expect(restored.activeModeId).toBe('readonly');
        });
    });

    test('没有记录模式的老任务加载后 activeModeId 为空', () => {
        withTaskJson(
            'legacy-mode.json',
            {
                task_id: 'legacy-mode',
                task_name: 'Legacy mode task',
                task_status: 'waiting',
                chat_context: { messages: [] },
                created_at: new Date().toISOString()
            },
            (filePath) => {
                const restored = deserializeTask(filePath, new TaskManagerState());
                expect(restored.activeModeId).toBeUndefined();
            }
        );
    });

    test('持久化的 agentId 缺失时回落主 Agent', () => {
        withTaskJson(
            'legacy.json',
            {
                task_id: 'legacy',
                task_name: 'Legacy task',
                task_status: 'waiting',
                chat_context: { messages: [] },
                created_at: new Date().toISOString()
            },
            (filePath) => {
                const task = deserializeTask(filePath, new TaskManagerState());
                expect(task.agentId).toBe('main');
                expect(task._dirty).toBe(false);
            }
        );
    });
});
