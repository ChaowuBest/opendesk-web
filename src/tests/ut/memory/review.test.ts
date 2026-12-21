/**
 * Combined long-term memory review tests.
 */

import { jest } from '@jest/globals';
import { GlobalHooks } from '../../../main/aikernel/hooks';
import { AssistantMessage, UserMessage } from '../../../main/aikernel/messages';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks';
import {
    buildMemoryReviewPrompt,
    buildMemoryReviewSystemPrompt,
    formatConversationForMemoryReview,
    MemoryReviewQueue,
    MEMORY_REVIEW_ALLOWED_TOOLS,
    MEMORY_REVIEW_TASK_NAME,
    registerMemoryReviewHook,
    unregisterMemoryReviewHook
} from '../../../main/aikernel/memory/review';
import { BaseToolset } from '../../../main/aikernel/tool';
import { buildToolsetsForTask } from '../../../main/aikernel/task/tool-resolver';

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
    let resolve!: () => void;
    const promise = new Promise<void>((resolvePromise) => {
        resolve = resolvePromise;
    });
    return { promise, resolve };
}

function createReviewOptions() {
    const taskManagerState = new TaskManagerState();
    taskManagerState.toolsetProvider = {
        listAvailableToolsets: async () => [] as BaseToolset[]
    };
    return {
        taskManagerState,
        initializeReviewTask: async (_task: TaskState) => {}
    };
}

function resetHookRegistry(): void {
    GlobalHooks.beforeFinishTurnHooks = [];
    GlobalHooks.afterFinishTurnHooks = [];
    GlobalHooks.beforeTaskStartHooks = [];
    GlobalHooks.onTaskReviewHooks = [];
    GlobalHooks.afterToolcallParseHooks = [];
    GlobalHooks.beforeToolCallHooks = [];
    GlobalHooks.afterToolCallHooks = [];
}

// 与被测代码无关的本地时间格式化，用于在不同时区下生成期望值
function formatLocalTime(timestamp: number): string {
    const date = new Date(timestamp);
    const pad = (part: number): string => String(part).padStart(2, '0');
    return (
        `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
        `${pad(date.getHours())}:${pad(date.getMinutes())}`
    );
}

afterEach(() => {
    resetHookRegistry();
});

describe('联合长期记忆回顾', () => {
    test('全局自动回顾只注册一个联合 hook', () => {
        const options = createReviewOptions();

        registerMemoryReviewHook(options);
        registerMemoryReviewHook(options);

        expect(GlobalHooks.onTaskReviewHooks).toHaveLength(1);
    });

    test('回顾任务允许工具包含 updateMemory 原地更新工具', () => {
        expect(MEMORY_REVIEW_ALLOWED_TOOLS).toContain('updateMemory');
        expect(MEMORY_REVIEW_ALLOWED_TOOLS).toEqual(
            expect.arrayContaining(['updateUserPortrait', 'addMemory', 'removeMemory', 'searchMemory', 'getMemory'])
        );
    });

    test('回顾任务重建工具集后仍保留 updateMemory 原地更新工具', async () => {
        const options = createReviewOptions();
        jest.spyOn(options.taskManagerState, 'save').mockImplementation(() => {});
        const reviewTask = new TaskState(options.taskManagerState);
        reviewTask.rename(MEMORY_REVIEW_TASK_NAME);
        reviewTask.markAsInternal();
        reviewTask.allowedTools = [...MEMORY_REVIEW_ALLOWED_TOOLS];
        reviewTask.disabledTools = [];
        reviewTask.memoryMaintenance = true;

        const toolsets = await buildToolsetsForTask(reviewTask);
        const memoryToolset = toolsets.find((toolset) => toolset.name === 'memory');

        expect(memoryToolset).toBeDefined();
        expect(memoryToolset?.getTool('updateMemory')).toBeDefined();
    });

    test('普通任务重建工具集不包含 updateMemory', async () => {
        const options = createReviewOptions();
        const normalTask = new TaskState(options.taskManagerState);

        const toolsets = await buildToolsetsForTask(normalTask);
        const memoryToolset = toolsets.find((toolset) => toolset.name === 'memory');

        expect(memoryToolset).toBeDefined();
        expect(memoryToolset?.getTool('updateMemory')).toBeUndefined();
    });

    test('联合 system prompt 同时维护用户画像和关键事实记忆', () => {
        const prompt = buildMemoryReviewSystemPrompt(
            '/tmp/memory/user.md',
            '/workspace/.opendesk/memory/memory.json',
            '/tmp/memory/memory.json'
        );

        expect(prompt).toContain('同一个任务中维护用户画像 user.md 和关键事实记忆 memory.json');
        expect(prompt).toContain('updateUserPortrait(content)');
        expect(prompt).toContain('addMemory(scope, title, content)');
        expect(prompt).toContain('每条候选信息必须先分类，只能进入一个位置');
        expect(prompt).toContain('个人偏好、身份背景、沟通习惯、长期协作要求，必须写入用户画像');
        expect(prompt).toContain('项目事实不要写入用户画像');
    });

    test('联合 system prompt 指示同一事实优先原地更新', () => {
        const prompt = buildMemoryReviewSystemPrompt(
            '/tmp/memory/user.md',
            '/workspace/.opendesk/memory/memory.json',
            '/tmp/memory/memory.json'
        );

        expect(prompt).toContain('updateMemory(uid, title, content)');
        expect(prompt).toContain('保持 uid、heat 和创建时间不变');
        expect(prompt).toContain('同一事实发生变化');
        expect(prompt).not.toContain('先 removeMemory 删除旧 uid，再 addMemory');
        // 回顾读取属于维护读取，不增加热度
        expect(prompt).toContain('维护读取，不增加热度');
        expect(prompt).not.toContain('并使 heat +1');
    });

    test('关键事实和用户画像共用时间规则，按原始精度换算可确定的时间', () => {
        const prompt = buildMemoryReviewSystemPrompt(
            '/tmp/memory/user.md',
            '/workspace/.opendesk/memory/memory.json',
            '/tmp/memory/memory.json'
        );

        expect(prompt).toContain('时间规则（关键事实和用户画像共用）');
        expect(prompt).toContain('以该条消息的日期为基准');
        expect(prompt).toContain('“上个月”写成 YYYY-MM，“去年”写成 YYYY');
        expect(prompt).toContain('“上周”写成日期范围');
        expect(prompt).toContain('不要补出用户没有说的日');
        expect(prompt).not.toContain('同样要写成具体日期（YYYY-MM-DD）');
    });

    test('模糊时间保留原话，区分提及日期和事件日期，无时间限定的稳定事实不加日期', () => {
        const prompt = buildMemoryReviewSystemPrompt(
            '/tmp/memory/user.md',
            '/workspace/.opendesk/memory/memory.json',
            '/tmp/memory/memory.json'
        );

        expect(prompt).toContain('“最近”“几年前”等无法可靠换算的时间，保留原话');
        expect(prompt).toContain('YYYY-MM-DD 提到……');
        expect(prompt).not.toContain('不要写“今天”“上周”“上月”“最近”');
        expect(prompt).toContain('不要把提及日期当作事件发生日期');
        expect(prompt).toContain('不要推测开始时间');
        expect(prompt).toContain('没有时间限定的稳定事实、偏好、身份和习惯，不附加提及日期');
        // 与上一条相对：事件类信息要带上发生日期，否则之后无法换算成具体日期
        expect(prompt).toContain('事件、购买、状态变化要写上用户所说的发生日期');
        expect(prompt).toContain('用户只说了相对时间的，按上面的规则换算');
    });

    test('持续时长保留基准日期，缺少日期时不推算起点', () => {
        const prompt = buildMemoryReviewSystemPrompt('user.md', 'workspace.json', 'global.json');
        expect(prompt).toContain('截至 YYYY-MM-DD，已养猫三年');
        expect(prompt).toContain('缺少基准日期时只保留原始时长');
    });

    test('旧消息补齐的加载时间在再次保存后仍不能作为用户或助手的日期', () => {
        const task = new TaskState(new TaskManagerState());
        task.chat_context.appendMessage(new UserMessage('前一轮'));
        const legacy = UserMessage.assign({ role: 'user', content: [{ type: 'text', text: '昨天买了电脑' }] });
        expect(legacy.timestamp).toBeGreaterThan(0);
        // 标记随任务 JSON 保存，读回后仍然保留
        const saved = JSON.parse(JSON.stringify(legacy));
        expect(saved.timestampIsFallback).toBe(true);
        const restored = UserMessage.assign(saved);
        expect(restored.timestampIsFallback).toBe(true);
        task.chat_context.appendMessage(restored);
        const assistant = new AssistantMessage();
        assistant.appendText('收到');
        task.chat_context.appendMessage(assistant);

        expect(formatConversationForMemoryReview(task, 0).split('\n\n').slice(1)).toEqual([
            '用户: 昨天买了电脑',
            'OpenDesk: 收到'
        ]);
    });

    test('联合回顾对话给每条消息标注本地日期和时间，助手消息优先用结束时刻', () => {
        const task = new TaskState(new TaskManagerState());
        const userMessage = new UserMessage('上周买了台路由器。');
        userMessage.timestamp = Date.UTC(2023, 0, 15, 10, 5);
        const assistant = new AssistantMessage();
        assistant.appendText('已记录。');
        // 开始时刻与结束时刻不同，确认结束时刻优先
        assistant.metadata = {
            execution: { startAt: Date.UTC(2023, 0, 15, 10, 5, 30), finishAt: Date.UTC(2023, 0, 15, 10, 6) }
        };
        task.chat_context.appendMessage(userMessage);
        task.chat_context.appendMessage(assistant);

        const formatted = formatConversationForMemoryReview(task, 0);
        const lines = formatted.split('\n\n');

        expect(lines).toEqual([
            `[${formatLocalTime(Date.UTC(2023, 0, 15, 10, 5))}] 用户: 上周买了台路由器。`,
            `[${formatLocalTime(Date.UTC(2023, 0, 15, 10, 6))}] OpenDesk: 已记录。`
        ]);
    });

    test('助手消息只有开始时刻时用开始时刻', () => {
        const task = new TaskState(new TaskManagerState());
        const userMessage = new UserMessage('今天开始用 Vim。');
        userMessage.timestamp = Date.UTC(2023, 4, 1, 8, 30);
        const assistant = new AssistantMessage();
        assistant.appendText('好的。');
        assistant.metadata = { execution: { startAt: Date.UTC(2023, 4, 1, 8, 31) } };
        task.chat_context.appendMessage(userMessage);
        task.chat_context.appendMessage(assistant);

        const formatted = formatConversationForMemoryReview(task, 0);

        expect(formatted).toContain(`[${formatLocalTime(Date.UTC(2023, 4, 1, 8, 31))}] OpenDesk: 好的。`);
    });

    test('助手消息没有完成时刻时沿用上一条用户消息的时间', () => {
        const task = new TaskState(new TaskManagerState());
        const userMessage = new UserMessage('今天开始用 Vim。');
        userMessage.timestamp = Date.UTC(2023, 4, 1, 8, 30);
        const assistant = new AssistantMessage();
        assistant.appendText('好的。');
        task.chat_context.appendMessage(userMessage);
        task.chat_context.appendMessage(assistant);

        const formatted = formatConversationForMemoryReview(task, 0);

        expect(formatted).toContain(`[${formatLocalTime(Date.UTC(2023, 4, 1, 8, 30))}] OpenDesk: 好的。`);
    });

    test('没有任何时间戳可用时消息不加时间戳前缀', () => {
        const task = new TaskState(new TaskManagerState());
        const userMessage = new UserMessage('没有时间戳的消息');
        userMessage.timestamp = Number.NaN;
        const assistant = new AssistantMessage();
        assistant.appendText('回复');
        assistant.metadata = {};
        task.chat_context.appendMessage(userMessage);
        task.chat_context.appendMessage(assistant);

        const formatted = formatConversationForMemoryReview(task, 0);

        expect(formatted).toBe('用户: 没有时间戳的消息\n\nOpenDesk: 回复');
    });

    describe('回顾内部用户消息', () => {
        function internalMessage(reason: string, rawText?: string): UserMessage {
            const message = new UserMessage('<system-reminder>内部执行提示</system-reminder>');
            message.internal = true;
            message.metadata = { origin: { source: 'internal', reason } };
            message.rawText = rawText;
            return message;
        }

        test.each(['goal_create_display', 'goal_edit_display'])('保留 %s，跨天恢复时不重复提取目标', (reason) => {
            const task = new TaskState(new TaskManagerState());
            const objective = '/goal 整理昨天购买的电脑资料，验收时必须包含发票';
            const display = new UserMessage(objective);
            display.timestamp = Date.UTC(2026, 11, 10);
            display.metadata = { origin: { source: 'internal', reason } };
            const recovery = new UserMessage(`<system-reminder>${objective}</system-reminder>`);
            recovery.internal = true;
            recovery.metadata = { origin: { source: 'scheduler', reason: 'load_recovery' } };
            recovery.timestamp = Date.UTC(2026, 11, 15);
            const reply = new AssistantMessage();
            reply.appendText('继续整理。');
            reply.metadata = { execution: { finishAt: recovery.timestamp + 60000 } };
            task.chat_context.appendMessage(display);
            task.chat_context.appendMessage(recovery);
            task.chat_context.appendMessage(reply);

            expect(formatConversationForMemoryReview(task, 0)).toBe(
                `[${formatLocalTime(display.timestamp)}] 用户: ${objective}\n\n` +
                    `[${formatLocalTime(recovery.timestamp + 60000)}] OpenDesk: 继续整理。`
            );
        });

        test.each([
            ['scheduler', 'continuation'],
            ['system', 'locale_change'],
            ['system', 'repetition_loop'],
            ['user', 'continue_from_here'],
            ['system', 'goal_supplement'],
            ['internal', 'unknown']
        ] as const)('过滤 %s 产生的 %s，即使有 rawText', (source, reason) => {
            const task = new TaskState(new TaskManagerState());
            const message = internalMessage(reason, '内部提示回显');
            message.metadata = { origin: { source, reason } };
            task.chat_context.appendMessage(message);
            expect(formatConversationForMemoryReview(task, 0)).toBe('(本轮没有可用于更新长期记忆的文本对话。)');
        });

        test.each([undefined, '   '])('补充原文为 %p 时不回退到内部提示', (rawText) => {
            const task = new TaskState(new TaskManagerState());
            task.chat_context.appendMessage(internalMessage('goal_supplement', rawText));
            expect(formatConversationForMemoryReview(task, 0)).toBe('(本轮没有可用于更新长期记忆的文本对话。)');
        });

        test.each(['goal_supplement', 'unknown'])('%s 阻止助手跨轮回退，补充只保留无时间的原文', (reason) => {
            const task = new TaskState(new TaskManagerState());
            const first = new UserMessage('开始迁移');
            const reply = new AssistantMessage();
            reply.appendText('收到');
            task.chat_context.appendMessage(first);
            task.chat_context.appendMessage(internalMessage(reason, '  使用 PostgreSQL 16。\n\n保留索引。  '));
            task.chat_context.appendMessage(reply);

            const expected = [`[${formatLocalTime(first.timestamp)}] 用户: 开始迁移`];
            if (reason === 'goal_supplement') expected.push('用户: 使用 PostgreSQL 16。\n\n保留索引。');
            expected.push('OpenDesk: 收到');
            expect(formatConversationForMemoryReview(task, 0)).toBe(expected.join('\n\n'));
        });

        test('无元数据的超长内部提示不占用预算，普通多轮对话仍按各自用户时间回退', () => {
            const task = new TaskState(new TaskManagerState());
            const expected: string[] = [];
            for (const day of [10, 11]) {
                const user = new UserMessage('进度如何？');
                user.timestamp = Date.UTC(2026, 11, day);
                const reply = new AssistantMessage();
                reply.appendText('执行中');
                task.chat_context.appendMessage(user);
                task.chat_context.appendMessage(reply);
                const time = formatLocalTime(user.timestamp);
                expected.push(`[${time}] 用户: 进度如何？`, `[${time}] OpenDesk: 执行中`);
            }
            const reminder = new UserMessage('x'.repeat(24_001));
            reminder.internal = true;
            task.chat_context.appendMessage(reminder);
            expect(formatConversationForMemoryReview(task, 0)).toBe(expected.join('\n\n'));
        });
    });

    test('联合 review prompt 包含当前画像、事实记忆索引和本轮对话', () => {
        const prompt = buildMemoryReviewPrompt(
            '# 用户画像\n\n- 偏好简洁输出。',
            '- [workspace / 工作区] abc123 · heat=2 · 项目构建命令',
            '用户: 项目使用 npm run build 构建。'
        );

        expect(prompt).toContain('# 用户画像');
        expect(prompt).toContain('abc123');
        expect(prompt).toContain('用户: 项目使用 npm run build 构建。');
        expect(prompt).toContain('逐条判断候选信息属于用户画像、workspace 关键事实、global 关键事实');
        expect(prompt).toContain('updateMemory');
    });

    test('联合回顾对话只截取 startMessageIndex 之后的用户和助手文本', () => {
        const task = new TaskState(new TaskManagerState());
        task.chat_context.appendMessage(new UserMessage('旧消息'));

        const assistant = new AssistantMessage();
        assistant.appendText('我会记录长期事实。');
        task.chat_context.appendMessage(new UserMessage('以后请用简体中文回答。'));
        task.chat_context.appendMessage(assistant);

        const formatted = formatConversationForMemoryReview(task, 1);

        expect(formatted).not.toContain('旧消息');
        expect(formatted).toContain('用户: 以后请用简体中文回答。');
        expect(formatted).toContain('OpenDesk: 我会记录长期事实。');
    });

    test('联合回顾对话使用冻结的 endMessageIndex 排除排队期间新增消息', () => {
        const task = new TaskState(new TaskManagerState());
        task.chat_context.appendMessage(new UserMessage('旧消息'));
        task.chat_context.appendMessage(new UserMessage('本批消息'));
        task.chat_context.appendMessage(new UserMessage('排队期间新增消息'));

        const formatted = formatConversationForMemoryReview(task, 1, 2);

        expect(formatted).not.toContain('旧消息');
        expect(formatted).toContain('用户: 本批消息');
        expect(formatted).not.toContain('排队期间新增消息');
    });

    test('多个任务的回顾请求按入队顺序串行执行', async () => {
        const options = createReviewOptions();
        const sourceTaskA = new TaskState(options.taskManagerState);
        const sourceTaskB = new TaskState(options.taskManagerState);
        const reviewTaskA = new TaskState(options.taskManagerState);
        const reviewTaskB = new TaskState(options.taskManagerState);
        const reviewTaskAFinished = createDeferred();
        const executionOrder: string[] = [];

        jest.spyOn(reviewTaskA, 'waitUntilFinished').mockImplementation(async () => {
            executionOrder.push('wait-a');
            await reviewTaskAFinished.promise;
        });
        jest.spyOn(reviewTaskB, 'waitUntilFinished').mockImplementation(async () => {
            executionOrder.push('wait-b');
        });
        const startReviewTask = jest.fn(async (sourceTask: TaskState) => {
            if (sourceTask === sourceTaskA) {
                executionOrder.push('start-a');
                return reviewTaskA;
            }
            executionOrder.push('start-b');
            return reviewTaskB;
        });
        const queue = new MemoryReviewQueue(options, startReviewTask);

        expect(queue.enqueue(sourceTaskA, 0)).toBe(true);
        expect(queue.enqueue(sourceTaskB, 0)).toBe(true);
        await Promise.resolve();

        expect(startReviewTask).toHaveBeenCalledTimes(1);
        expect(executionOrder).toEqual(['start-a', 'wait-a']);
        expect(sourceTaskA.hasPendingTaskReview).toBe(false);
        expect(sourceTaskB.hasPendingTaskReview).toBe(true);

        reviewTaskAFinished.resolve();
        await queue.waitUntilIdle();

        expect(startReviewTask).toHaveBeenCalledTimes(2);
        expect(executionOrder).toEqual(['start-a', 'wait-a', 'start-b', 'wait-b']);
        expect(sourceTaskB.hasPendingTaskReview).toBe(false);
    });

    test('同一任务尚未执行的回顾请求合并 start 和 end 范围', async () => {
        const options = createReviewOptions();
        const blockerSourceTask = new TaskState(options.taskManagerState);
        const pendingSourceTask = new TaskState(options.taskManagerState);
        const blockerReviewTask = new TaskState(options.taskManagerState);
        const pendingReviewTask = new TaskState(options.taskManagerState);
        const blockerFinished = createDeferred();

        pendingSourceTask.chat_context.appendMessage(new UserMessage('message 0'));
        pendingSourceTask.chat_context.appendMessage(new UserMessage('message 1'));
        pendingSourceTask.chat_context.appendMessage(new UserMessage('message 2'));

        jest.spyOn(blockerReviewTask, 'waitUntilFinished').mockImplementation(async () => {
            await blockerFinished.promise;
        });
        jest.spyOn(pendingReviewTask, 'waitUntilFinished').mockResolvedValue();
        const startReviewTask = jest.fn(async (sourceTask: TaskState) =>
            sourceTask === blockerSourceTask ? blockerReviewTask : pendingReviewTask
        );
        const queue = new MemoryReviewQueue(options, startReviewTask);

        queue.enqueue(blockerSourceTask, 0);
        queue.enqueue(pendingSourceTask, 1);

        pendingSourceTask.chat_context.appendMessage(new UserMessage('message 3'));
        pendingSourceTask.chat_context.appendMessage(new UserMessage('message 4'));
        queue.enqueue(pendingSourceTask, 2);

        blockerFinished.resolve();
        await queue.waitUntilIdle();

        expect(startReviewTask).toHaveBeenNthCalledWith(2, pendingSourceTask, 1, options, 5, false);
    });

    test('同一任务只回顾一次，运行期间或完成后的触发均不重复执行', async () => {
        const options = createReviewOptions();
        const sourceTask = new TaskState(options.taskManagerState);
        const firstReviewTask = new TaskState(options.taskManagerState);
        const firstReviewFinished = createDeferred();

        sourceTask.chat_context.appendMessage(new UserMessage('message 0'));
        sourceTask.chat_context.appendMessage(new UserMessage('message 1'));

        jest.spyOn(firstReviewTask, 'waitUntilFinished').mockImplementation(async () => {
            await firstReviewFinished.promise;
        });
        const startReviewTask = jest.fn().mockResolvedValue(firstReviewTask);
        const queue = new MemoryReviewQueue(options, startReviewTask);

        expect(queue.enqueue(sourceTask, 0)).toBe(true);
        await Promise.resolve();
        expect(startReviewTask).toHaveBeenNthCalledWith(1, sourceTask, 0, options, 2, false);

        sourceTask.chat_context.appendMessage(new UserMessage('message 2'));
        sourceTask.chat_context.appendMessage(new UserMessage('message 3'));
        expect(queue.enqueue(sourceTask, 2)).toBe(false);
        expect(startReviewTask).toHaveBeenCalledTimes(1);

        firstReviewFinished.resolve();
        await queue.waitUntilIdle();

        expect(queue.enqueue(sourceTask, 2)).toBe(false);
        expect(startReviewTask).toHaveBeenCalledTimes(1);
    });

    test('手动回顾在前一次自动回顾失败后依然执行，并包含最新消息', async () => {
        const options = createReviewOptions();
        const sourceTask = new TaskState(options.taskManagerState);
        sourceTask.chat_context.appendMessage(new UserMessage('original message'));
        const startReviewTask = jest.fn(async (..._args: unknown[]) => null);
        startReviewTask.mockRejectedValueOnce(new Error('first review failed'));
        const queue = new MemoryReviewQueue(options, startReviewTask);

        expect(queue.enqueue(sourceTask, 0)).toBe(true);
        await queue.waitUntilIdle();
        sourceTask.chat_context.appendMessage(new UserMessage('new message'));
        expect(queue.enqueue(sourceTask, 0, true)).toBe(true);
        await queue.waitUntilIdle();

        expect(startReviewTask).toHaveBeenCalledTimes(2);
        expect(startReviewTask).toHaveBeenNthCalledWith(2, sourceTask, 0, options, 2, true);
        expect(queue.enqueue(sourceTask, 0)).toBe(false);
    });

    test('失败的回顾不重试，重新读取同一任务也保留尝试记录', async () => {
        const options = createReviewOptions();
        const sourceTask = options.taskManagerState.createTask();
        sourceTask.stop('system');
        options.taskManagerState.saveSync();
        const failed = jest.fn(async () => {
            throw new Error('review unavailable');
        });
        const queue = new MemoryReviewQueue(options, failed);
        expect(queue.enqueue(sourceTask, 0)).toBe(true);
        await queue.waitUntilIdle();
        expect(queue.enqueue(sourceTask, 0)).toBe(false);

        const reopened = TaskManagerState.load()!.getTask(sourceTask.task_id)!;
        const restartedQueue = new MemoryReviewQueue(options, failed);
        expect(restartedQueue.enqueue(reopened, 0)).toBe(false);
        expect(failed).toHaveBeenCalledTimes(1);
        await options.taskManagerState.flushAllPendingSaves();
    });

    test.each(['initialize', 'submit'])('回顾在 %s 阶段失败时结束内部任务，让队列可以继续', async (phase) => {
        const options = createReviewOptions();
        options.initializeReviewTask = async (task) => {
            if (phase === 'initialize') throw new Error('initialization failed');
            jest.spyOn(task, 'submitUserMessage').mockResolvedValue({ status: 'error', messageKey: 'test' });
        };
        const source = new TaskState(options.taskManagerState);
        const queue = new MemoryReviewQueue(options);
        expect(queue.enqueue(source, 0)).toBe(true);
        await queue.waitUntilIdle();
        expect(options.taskManagerState.tasks[0].task_status).toBe('stopped');
        await options.taskManagerState.flushAllPendingSaves();
    });

    test('拒绝子任务、内部任务和长期记忆回顾任务', async () => {
        const options = createReviewOptions();
        jest.spyOn(options.taskManagerState, 'save').mockImplementation(() => undefined);
        const childTask = new TaskState(options.taskManagerState, 'parent-task');
        const internalTask = new TaskState(options.taskManagerState);
        internalTask.markAsInternal();
        const memoryReviewTask = new TaskState(options.taskManagerState);
        memoryReviewTask.rename(MEMORY_REVIEW_TASK_NAME);
        const startReviewTask = jest.fn();
        const queue = new MemoryReviewQueue(options, startReviewTask);

        expect(queue.enqueue(childTask, 0)).toBe(false);
        expect(queue.enqueue(internalTask, 0)).toBe(false);
        expect(queue.enqueue(memoryReviewTask, 0)).toBe(false);
        await queue.waitUntilIdle();

        expect(startReviewTask).not.toHaveBeenCalled();
    });

    test('一个回顾请求失败后继续处理下一项且不重试', async () => {
        const options = createReviewOptions();
        const sourceTaskA = new TaskState(options.taskManagerState);
        const sourceTaskB = new TaskState(options.taskManagerState);
        const reviewTaskB = new TaskState(options.taskManagerState);

        jest.spyOn(reviewTaskB, 'waitUntilFinished').mockResolvedValue();
        const startReviewTask = jest.fn(async (sourceTask: TaskState) => {
            if (sourceTask === sourceTaskA) {
                throw new Error('review A failed');
            }
            return reviewTaskB;
        });
        const queue = new MemoryReviewQueue(options, startReviewTask);

        queue.enqueue(sourceTaskA, 0);
        queue.enqueue(sourceTaskB, 0);
        await queue.waitUntilIdle();

        expect(startReviewTask).toHaveBeenCalledTimes(2);
        expect(startReviewTask.mock.calls.map(([sourceTask]) => sourceTask)).toEqual([sourceTaskA, sourceTaskB]);
        expect(reviewTaskB.waitUntilFinished).toHaveBeenCalledTimes(1);
    });

    test('TailCard section 的控制 prompt 和 source path 不会进入长期记忆审查', () => {
        const task = new TaskState(new TaskManagerState());
        task.setFrontendTailCardSection(
            'knowledge-mode',
            '以下运行时上下文仅适用于当前模型请求。source=/workspace/private-source'
        );
        task.chat_context.appendMessage(new UserMessage('请查找项目事实'));

        const formatted = formatConversationForMemoryReview(task, 0);

        expect(formatted).not.toContain('以下运行时上下文仅适用于当前模型请求');
        expect(formatted).not.toContain('/workspace/private-source');
        expect(formatted).toContain('用户: 请查找项目事实');
    });

    test('联合回顾 transcript 超过 24,000 字符时只保留尾部', () => {
        const task = new TaskState(new TaskManagerState());
        const first = new UserMessage(`REMOVED_PREFIX${'a'.repeat(24_000)}`);
        task.chat_context.appendMessage(first);
        task.chat_context.appendMessage(new UserMessage('KEPT_TAIL'));

        const formatted = formatConversationForMemoryReview(task, 0);

        expect(formatted).toContain('[前文过长，已仅保留末尾 24000 字符]');
        expect(formatted.split('\n')[1]).toContain(`[${formatLocalTime(first.timestamp)}] 用户: …a`);
        expect(formatted.slice(formatted.indexOf('\n') + 1)).toHaveLength(24_000);
        expect(formatted).not.toContain('REMOVED_PREFIX');
        expect(formatted).toContain('KEPT_TAIL');
    });

    test('剩余空间不足时不保留残缺的消息头或半个 emoji', () => {
        const task = new TaskState(new TaskManagerState());
        const first = new UserMessage('abcdef😀');
        const last = new UserMessage('x'.repeat(24_000 - 2 * '[2023-01-01 00:00] 用户: '.length - 4));
        task.chat_context.appendMessage(first);
        task.chat_context.appendMessage(last);
        const formatted = formatConversationForMemoryReview(task, 0);
        expect(formatted.split('\n').slice(1)).toEqual([formatConversationForMemoryReview(task, 1)]);
        // 提示里的长度必须是实际保留的长度
        const kept = formatted.slice(formatted.indexOf('\n') + 1);
        expect(formatted.split('\n')[0]).toBe(`[前文过长，已仅保留末尾 ${kept.length} 字符]`);
    });

    test('cancelAll 清空尚未执行的回顾请求', async () => {
        const options = createReviewOptions();
        const blockerSourceTask = new TaskState(options.taskManagerState);
        const pendingSourceTask = new TaskState(options.taskManagerState);
        const blockerReviewTask = new TaskState(options.taskManagerState);
        const blockerFinished = createDeferred();

        jest.spyOn(blockerReviewTask, 'waitUntilFinished').mockImplementation(async () => {
            await blockerFinished.promise;
        });
        const startReviewTask = jest.fn(async () => blockerReviewTask);
        const queue = new MemoryReviewQueue(options, startReviewTask);

        queue.enqueue(blockerSourceTask, 0);
        queue.enqueue(pendingSourceTask, 1);
        await Promise.resolve();
        expect(startReviewTask).toHaveBeenCalledTimes(1);

        // 模拟 ctx.features.disableFeature('memory')：清空待处理请求，已开始的请求正常跑完
        queue.cancelAll();
        blockerFinished.resolve();
        await queue.waitUntilIdle();

        expect(startReviewTask).toHaveBeenCalledTimes(1);
    });

    test('unregisterMemoryReviewHook 注销回顾钩子且允许重新注册', async () => {
        // 防御性复位：前面用例可能通过 registerMemoryReviewHook 留下注册状态
        unregisterMemoryReviewHook();
        const options = createReviewOptions();

        registerMemoryReviewHook(options);
        expect(GlobalHooks.onTaskReviewHooks).toHaveLength(1);

        unregisterMemoryReviewHook();
        expect(GlobalHooks.onTaskReviewHooks).toHaveLength(0);

        // 重新启用记忆特性时可以再次注册
        registerMemoryReviewHook(options);
        expect(GlobalHooks.onTaskReviewHooks).toHaveLength(1);
        expect(GlobalHooks.onTaskReviewHooks[0].callback).toBeDefined();
    });
});
