import { jest } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hooks } from '../../../main/aikernel/hooks.js';
import { TaskExtensionManager } from '../../../main/aikernel/task-extension.js';
import type { TaskState } from '../../../main/aikernel/states/tasks.js';
import type { Participant } from '../../../main/aikernel/types/index.js';
import type { TodoTrigger } from '../../../main/applications/todomgr/common.js';

const peekTask = jest.fn();
const mainAgent = { name: 'main' };
// 指定的工作区路径会被 resolve 成平台绝对路径（Windows 上带盘符），断言须用同一形态
const scheduledWorkspace = path.resolve('/scheduled-workspace');
const getModelInstance = jest.fn((alias: string) => {
    if (alias === 'reasoning-pro') return { model_name: 'gpt-5' };
    if (alias === 'unsupported-reasoning') return { model_name: 'gpt-5' };
    return undefined;
});
const getDefaultModelInstance = jest.fn(() => ({ model_name: 'gpt-5' }));
const registerTaskForParticipant = jest.fn();
const markSkipUserEcho = jest.fn();
const channelManager = {
    markSkipUserEcho,
    getRouter: () => ({ registerTaskForParticipant })
};
const dispatchPromptToAgent = jest.fn<(...args: any[]) => Promise<any>>();

jest.unstable_mockModule('../../../main/aikernel/memory/review.js', () => ({
    MEMORY_REVIEW_TASK_NAME: '[记忆更新] 长期记忆'
}));
jest.unstable_mockModule('../../../main/utils/model-network.js', () => ({ fetchModelUrl: jest.fn() }));
jest.unstable_mockModule('../../../main/aikernel/states/tasks.js', () => ({ TaskState: class {} }));
jest.unstable_mockModule('../../../main/aikernel/messages.js', () => ({ AssistantMessage: class {} }));
jest.unstable_mockModule('../../../main/aikernel/states/global.js', () => ({
    GlobalState: {
        getInstance: () => ({ taskManagerState: { peekTask, dispatchPromptToAgent, isTaskAvailable: () => true } })
    }
}));
jest.unstable_mockModule('../../../main/aikernel/agents/registry.js', () => ({
    AgentRegistry: { getMainAgent: () => mainAgent }
}));
jest.unstable_mockModule('../../../main/applications/registry.js', () => ({
    ApplicationRegistry: { getApplication: () => channelManager }
}));
jest.unstable_mockModule('../../../main/utils/setting.js', () => ({
    Setting: {
        getInstance: () => ({
            getModelInstance,
            getDefaultModelInstance,
            getEffectiveWorkspace: () => '/default-workspace'
        })
    },
    getTaskDirectory: () => os.tmpdir(),
    getOpendeskDirectory: () => os.tmpdir()
}));
jest.unstable_mockModule('../../../main/utils/logger.js', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}));
jest.unstable_mockModule('../../../locale/index.js', () => {
    // 包装层 t 经 translateWithDomain 走统一查找链；这里按 zh-CN 内联等价实现，保持用例断言稳定
    const translateWithDomain = (
        key: string,
        domain: Record<string, Record<string, string>>,
        params?: Record<string, string | number>
    ): string => {
        let text = domain['zh-CN']?.[key] ?? key;
        if (params) {
            for (const [name, value] of Object.entries(params)) {
                text = text.replace(new RegExp(`\\$\\{${name}\\}`, 'g'), String(value));
            }
        }
        return text;
    };
    return { getLocale: () => 'zh-CN', translateWithDomain, t: jest.fn() };
});
jest.unstable_mockModule('../../../main/tui/theme.js', () => ({ getAdaptiveGreen: () => '#00ff00' }));
jest.unstable_mockModule('../../../main/aikernel/tool.js', () => ({ BaseToolset: class {} }));
jest.unstable_mockModule('../../../main/aikernel/skill.js', () => ({ Skill: class {} }));
jest.unstable_mockModule('../../../main/applications/todomgr/tools.js', () => ({
    TodoWriteTool: class {},
    AddGlobalTodoTool: class {},
    UpdateGlobalTodoTool: class {},
    ListGlobalTodoDeliverTargetsTool: class {},
    ListGlobalTodosTool: class {},
    DeleteGlobalTodoTool: class {},
    GetCurrentTimeTool: class {},
    GetSupportedEventsTool: class {}
}));

let TodoMgrApplication: typeof import('../../../main/applications/todomgr/app.js').TodoMgrApplication;
let TodoMgrWorker: typeof import('../../../main/applications/todomgr/worker.js').default;

describe('TodoMgr execution conversation names', () => {
    let application: InstanceType<typeof TodoMgrApplication>;
    const createdTasks: any[] = [];
    let scenario: 'system' | 'user' | 'paused' | 'followUp' | undefined;
    let tempDir: string;
    let done: ReturnType<typeof Promise.withResolvers<any>>;
    const execute = async (...args: Parameters<typeof application.triggerTodoTask>) => {
        await application.triggerTodoTask(...args);
        const outcome = await done.promise;
        done = Promise.withResolvers();
        return outcome;
    };

    beforeAll(async () => {
        ({ TodoMgrApplication } = await import('../../../main/applications/todomgr/app.js'));
        ({ default: TodoMgrWorker } = await import('../../../main/applications/todomgr/worker.js'));
    });

    beforeEach(() => {
        jest.clearAllMocks();
        createdTasks.length = 0;
        scenario = undefined;
        application = new TodoMgrApplication();
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-todomgr-task-naming-'));
        done = Promise.withResolvers();
        jest.spyOn(application, 'getDataDirectory').mockReturnValue(tempDir);
        jest.spyOn(application, 'sendEventToSubscribers').mockImplementation(() => {
            const runs = JSON.parse(fs.readFileSync(path.join(tempDir, 'automation_runs.json'), 'utf8')).runs;
            if (runs.at(-1)?.finishedAt) done.resolve(runs.at(-1));
        });
        dispatchPromptToAgent.mockImplementation(async (_agent, _sourceTaskId, _prompt, options) => {
            const task = {
                task_id: `execution-${createdTasks.length + 1}`,
                task_name: options.taskName,
                origin: options.origin,
                hooks: Hooks.createGlobal(),
                appendInternalUserMessage: jest.fn(),
                getTurnGeneration: () => (scenario === 'system' ? 0 : 1),
                finished_at: new Date(),
                finished_successfully: !scenario || scenario === 'followUp',
                waitUntilFinished: jest.fn(async () => {}),
                chat_context: { messages: [{ role: 'assistant', content: [{ type: 'text', text: '执行完成' }] }] }
            };
            const extensions = new TaskExtensionManager(task as unknown as TaskState);
            await options.beforePublish(Object.assign(task, { extensions }));
            if (scenario === 'system' || scenario === 'user') {
                task.chat_context.messages[0].content[0].text = '{"summary":"停止前的摘要"}';
                extensions.notifyLifecycle({ type: 'stop', reason: scenario });
            } else {
                if (scenario === 'followUp') {
                    // 模拟全局投递尚未返回时已提交追问，内核只会结算最新一轮。
                    const answer = task.chat_context.messages[0].content[0];
                    answer.text = 'Report\n{"summary":"First result"}';
                    await task.hooks.noticeAfterFinishTurn({ task: task as unknown as TaskState });
                    task.getTurnGeneration = () => 2;
                    answer.text = '{"summary":"Later reply"}';
                }
                extensions.onTurnSettled();
            }
            createdTasks.push(task);
            if (scenario === 'system') throw Error('init failed');
            return task;
        });
    });

    afterEach(() => {
        jest.restoreAllMocks();
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test.each<{ label: string; trigger: TodoTrigger }>([
        { label: 'cron', trigger: { type: 'cron', cronExpression: '0 9 * * *', timezone: 'Asia/Shanghai' } },
        {
            label: 'scheduled',
            trigger: { type: 'scheduled', triggerAt: '2026-10-22T01:00:00.000Z', timezone: 'Asia/Shanghai' }
        },
        { label: 'event', trigger: { type: 'event', bundleName: 'test-app', eventName: 'updated' } }
    ])('$label executions use the complete plan title and retain model settings', async ({ trigger }) => {
        const title = '每日人工智能行业新闻与开源项目进展汇总（完整标题，不添加日期或序号）';

        await execute(
            'todo-1',
            title,
            '检查新闻并生成报告',
            trigger,
            undefined,
            { type: 'path', path: scheduledWorkspace },
            'reasoning-pro',
            'high'
        );

        expect(dispatchPromptToAgent).toHaveBeenCalledWith(mainAgent, undefined, '检查新闻并生成报告', {
            taskName: title,
            beforePublish: expect.any(Function),
            workspace: scheduledWorkspace,
            origin: { type: 'automation' },
            model: 'reasoning-pro',
            reasoningEffort: 'high'
        });
        const task = createdTasks[0];
        await task.hooks.noticeBeforeTaskStart({ task });
        const [context] = task.appendInternalUserMessage.mock.calls[0];
        expect(context).toContain(title);
        expect(context).not.toContain('检查新闻并生成报告');
        expect(context).toContain('"summary"');
        expect(context).not.toMatch(/opendesk_run_summary|changed/);
    });

    test.each(['assistant', 'stop'])('一句话创建首条重发只补一次指令，追问保持原文 (%s)', async (stage) => {
        const prefix = '/manage-global-todos ';
        const link = '[manage-global-todos](opendesk-skill:todomgr/manage-global-todos) ';
        const messages: { role: string; internal?: boolean }[] = [];
        const listeners = new Set<(message: { role: string }) => void>();
        const context = {
            messages,
            lastUserMessage: () => messages.at(-1),
            onMessageAppend(fn: (message: { role: string }) => void) {
                listeners.add(fn);
                return () => listeners.delete(fn);
            }
        };
        const task = { internal: true, chat_context: context } as unknown as TaskState;
        const extensions = new TaskExtensionManager(task);
        const submit = jest.fn<TaskState['submitUserMessage']>(async (message, options = {}) => {
            expect(await extensions.handleUserMessage(message, options.imageDataUris)).toBeUndefined();
            const text = { type: 'text', text: message, invalidateRender: jest.fn() };
            const user = { role: 'user', content: [text], rawText: message, internal: false };
            messages.push(user);
            listeners.forEach((fn) => fn(user));
            options.onUserMessageCommitted?.('first');
            if (options.interactive) expect(user.internal).toBe(true);
            if (stage === 'stop') extensions.notifyLifecycle({ type: 'stop', reason: 'user' });
            else {
                text.text = message.replace(prefix, link);
                listeners.forEach((fn) => fn({ role: 'assistant' }));
            }
            expect(user.internal).toBeFalsy();
            const original = message.slice(prefix.length);
            expect([user.rawText, text.text]).toEqual([original, original]);
            return { status: 'ok' as const };
        });
        Object.assign(task, { extensions, submitUserMessage: submit });
        peekTask.mockReturnValue(task);
        application.registerCreationNotifications('compose');
        application.registerCreationNotifications('compose');
        await submit(prefix + '汇总 /review');
        for (const input of ['汇总 /review', prefix + '改为周五汇总']) {
            messages.length = 0;
            extensions.onHistoryMutation('system');
            expect(await extensions.handleUserMessage(input, ['image'])).toEqual({ status: 'ok' });
            expect(submit.mock.calls.at(-1)).toMatchObject([
                prefix + input,
                { imageDataUris: ['image'], interactive: true }
            ]);
            extensions.onHistoryMutation('system');
            expect(await extensions.handleUserMessage('补充收件人')).toBeUndefined();
        }
        expect(submit).toHaveBeenCalledTimes(3);
        extensions.notifyLifecycle({ type: 'dispose' });
        expect(listeners.size).toBe(0);
    });

    test('empty instructions use the title, empty tasks do not run', async () => {
        await execute('empty', '', '  ', undefined);
        expect((await execute('daily', '每日新闻', ' ', undefined)).summary).toBe('执行完成');
        expect(dispatchPromptToAgent).toHaveBeenCalledTimes(1);
        expect(dispatchPromptToAgent.mock.calls[0][2]).toBe('每日新闻');
    });

    test('channel delivery retains the plan title and registers the created conversation', async () => {
        const deliver: Participant = {
            type: 'channel',
            channel: 'feishu',
            accountId: 'default',
            recipientId: 'recipient-1'
        };

        // 渠道按已提交的用户消息记录本轮出口，beforePublish 时还没有消息。
        markSkipUserEcho.mockImplementationOnce((task) => createdTasks.includes(task));
        await execute('todo-1', '每日 AI 新闻', '汇总新闻', undefined, deliver);

        expect(dispatchPromptToAgent.mock.calls[0][3]).toMatchObject({
            taskName: '每日 AI 新闻',
            origin: { type: 'automation', delivery: deliver },
            workspace: '/default-workspace'
        });
        expect(markSkipUserEcho).toHaveBeenCalledWith(createdTasks[0]);
        expect(markSkipUserEcho).toHaveReturnedWith(true);

        expect(registerTaskForParticipant).toHaveBeenCalledWith('execution-1', deliver, '每日 AI 新闻');
    });

    test.each([undefined, 'user', 'system', 'paused'] as const)(
        'manual run records first outcome (%s)',
        async (reason) => {
            scenario = reason ?? 'followUp';
            const worker = new TodoMgrWorker('todomgr', tempDir);
            const todo = { id: 'todo', title: '日报', content: '汇总', trigger: { type: 'event' } };
            (worker as any).globalTodos = [todo];
            jest.spyOn(worker, 'callAppWithResponse').mockImplementation(async (_, ...args) => {
                await (application.triggerTodoTask as (...args: any[]) => Promise<void>)(...args);
                return undefined as never;
            });
            jest.spyOn(application, 'callWorker').mockImplementation(async (_, id) => ({
                status: 'ok',
                data: await worker.triggerGlobalTodoNow(id)
            }));
            const triggerId = await application.triggerGlobalTodoNowFromUI(todo.id);
            expect(triggerId).toMatch(/^manual:/);
            const status = reason === 'user' ? 'stopped' : reason ? 'failed' : 'succeeded';
            const outcome = await done.promise;
            expect(outcome).toMatchObject({ triggerId, taskId: createdTasks[0].task_id, status });
            for (const key of ['workspace', 'sourceTitle', 'changed', 'stopped', 'owner']) {
                expect(outcome).not.toHaveProperty(key);
            }
            if (!reason) expect(outcome.summary).toBe('First result');
            if (reason === 'user') expect(outcome.summary).toBe('停止前的摘要');
            expect(createdTasks[0].task_name).toBe(todo.title);
        }
    );

    test('隔离工作空间无法创建时仍保留失败记录', async () => {
        const id = path.basename(tempDir);
        const conflict = path.join(os.tmpdir(), 'workspaces', 'job-' + id);
        fs.mkdirSync(path.dirname(conflict), { recursive: true });
        fs.writeFileSync(conflict, '');
        try {
            const run = await execute(id, '日报', '汇总', undefined, undefined, { type: 'isolated' });
            expect(run.status).toBe('failed');
            expect(run.taskId).toBeUndefined();
        } finally {
            fs.unlinkSync(conflict);
        }
    });

    test('repeated executions always request new conversations with the same title', async () => {
        await execute('todo-repeat', '每日 AI 新闻', '汇总新闻', undefined);
        await execute('todo-repeat', '每日 AI 新闻', '汇总新闻', undefined);

        expect(dispatchPromptToAgent).toHaveBeenCalledTimes(2);
        for (const call of dispatchPromptToAgent.mock.calls) {
            expect(call[1]).toBeUndefined();
            expect(call[3].taskName).toBe('每日 AI 新闻');
        }
    });

    test('later executions receive the latest plan title without changing prior names', async () => {
        await execute('todo-renamed', '原计划名称', '检查新闻', undefined);
        await execute('todo-renamed', '新的计划名称', '检查新闻', undefined);

        expect(createdTasks.map((task) => task.task_name)).toEqual(['原计划名称', '新的计划名称']);
    });

    test.each(['', ' \t\n '])('blank legacy titles fall back to normal naming: %j', async (title) => {
        await execute('todo-blank', title, '检查新闻', undefined);

        expect(dispatchPromptToAgent).toHaveBeenCalledTimes(1);
        expect(dispatchPromptToAgent.mock.calls[0][3].taskName).toBeUndefined();
    });

    test('an unavailable model still inherits the plan title while using the default model', async () => {
        await execute(
            'todo-invalid-model',
            '日报',
            '生成报告',
            undefined,
            undefined,
            undefined,
            'removed-model',
            'high'
        );

        expect(dispatchPromptToAgent.mock.calls[0][3]).toMatchObject({
            taskName: '日报',
            model: undefined,
            reasoningEffort: undefined
        });
    });

    test('passes a reasoning override through for execution-time capability validation', async () => {
        await execute(
            'todo-unsupported-reasoning',
            '日报',
            '生成报告',
            undefined,
            undefined,
            undefined,
            'unsupported-reasoning',
            'max'
        );

        expect(dispatchPromptToAgent.mock.calls[0][3]).toMatchObject({
            model: 'unsupported-reasoning',
            reasoningEffort: 'max'
        });
    });
});
