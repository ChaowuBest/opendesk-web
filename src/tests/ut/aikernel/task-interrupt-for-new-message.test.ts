import { jest } from '@jest/globals';
import { z } from 'zod';
import { BaseTool, type ToolDetachResult } from '../../../main/aikernel/tool.js';
import { AssistantMessage, ToolCall, ToolCallMessagePart } from '../../../main/aikernel/messages.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { Setting } from '../../../main/utils/setting.js';

function createRunningTask(): TaskState {
    const manager = new TaskManagerState();
    manager.save = jest.fn();
    manager.publishTaskListUpdate = jest.fn();
    manager.moveTaskToEnd = jest.fn();

    const task = new TaskState(manager, null);
    task.task_id = 'task-running-shell';
    task.task_status = 'running';
    manager.tasks.push(task);
    return task;
}

/** 在任务的 chat_context 里挂一条 running 状态的工具调用（模拟"命令正在执行"）。 */
function appendRunningToolCall(
    task: TaskState,
    name: string,
    toolCallId: string,
    tool: BaseTool<any>,
    detachResult?: ToolDetachResult
): { toolCall: ToolCall; detach: jest.SpyInstance<Promise<ToolDetachResult>, [ToolCall?]>; part: ToolCallMessagePart } {
    const detach = jest
        .spyOn(tool, 'detachToBackground')
        .mockImplementation(async () => detachResult ?? { status: 'backgrounded', handoffs: [] });

    const toolCall = new ToolCall(0, toolCallId, `terminal-${name}`, JSON.stringify({ command: 'sleep 600' }));
    toolCall.status = 'running';
    toolCall.rendered = '<div>执行中…</div>';
    toolCall.setTool(tool);

    const part = new ToolCallMessagePart();
    part.push(toolCall);
    part.rendered = '<div>执行中…</div>';
    task.chat_context.appendMessage(new AssistantMessage([part]));

    return { toolCall, detach, part };
}

function createTool(name: string): BaseTool<any> {
    return new BaseTool(name, `${name} 工具`, z.object({ command: z.string() }), `tools.${name}.name`);
}

const BACKGROUND_MESSAGE =
    '[转后台] 用户插入了新消息，这条命令没有被终止，仍在后台继续执行。\nPID: 4242\n' +
    '提示: 使用 checkShellStatus 工具并传入 pid=4242 查看进度；确认卡住时可用 kill=true 终止。';

const BACKGROUNDED: ToolDetachResult = {
    status: 'backgrounded',
    handoffs: [{ pid: 4242, message: BACKGROUND_MESSAGE }]
};

describe('插队消息（interruptForNewMessage）对正在执行的 shell 命令的处理', () => {
    afterEach(() => {
        jest.restoreAllMocks();
        Setting.clearCache();
    });

    test('可转后台的工具被移交后台，命令不被终止、上下文也不再谎报"任务已停止"', async () => {
        const task = createRunningTask();
        const { toolCall, detach, part } = appendRunningToolCall(
            task,
            'executeZsh',
            'call-1',
            createTool('executeZsh'),
            BACKGROUNDED
        );

        await task.interruptForNewMessage();

        // 进程侧：交给后台继续跑，而不是被 kill
        expect(detach).toHaveBeenCalledTimes(1);
        // 移交必须点名本次调用，否则并发命令会互相拿走对方的进程
        expect(detach).toHaveBeenCalledWith(toolCall);
        // 上下文侧：结果说明命令仍在后台运行，并给出 PID 与 checkShellStatus 入口
        expect(toolCall.status).toBe('success');
        expect(toolCall.result).toContain('[转后台]');
        expect(toolCall.result).toContain('PID: 4242');
        expect(toolCall.result).toContain('checkShellStatus');
        expect(toolCall.result_object).toEqual({ backgrounded: true, pids: [4242] });
        // 渲染缓存失效，界面才会显示交接卡片而不是旧的"执行中"卡片
        expect(toolCall.rendered).toBeUndefined();
        // part 级缓存同样要失效：移交是异步的，同步循环里清不掉（曾写成死代码）
        expect(part.rendered).toBeUndefined();
    });

    test('并发两次插队中断只执行一次移交', async () => {
        const task = createRunningTask();
        const { toolCall, detach } = appendRunningToolCall(task, 'executeZsh', 'call-1', createTool('executeZsh'));
        // 让第一次移交停在原地：第二次调用如果不去重，会重新遍历仍在 running 的调用
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        detach.mockImplementation(async () => {
            await gate;
            return BACKGROUNDED;
        });

        const first = task.interruptForNewMessage();
        const second = task.interruptForNewMessage();
        release();
        await Promise.all([first, second]);

        expect(detach).toHaveBeenCalledTimes(1);
        expect(toolCall.status).toBe('success');
        expect(toolCall.result).toContain('[转后台]');
    });

    test('不具备转后台能力的工具仍然标记为任务已停止', async () => {
        const task = createRunningTask();
        const { toolCall, detach } = appendRunningToolCall(
            task,
            'someOtherTool',
            'call-1',
            createTool('someOtherTool')
        );

        await task.interruptForNewMessage();

        expect(detach).toHaveBeenCalledTimes(1);
        expect(toolCall.status).toBe('error');
        expect(toolCall.result).toBe('任务已停止');
        expect(toolCall.result_object).toMatchObject({ interrupted: true, reason: 'task_stopped' });
    });

    test('同一轮里可转后台与不可转后台的工具分别处理', async () => {
        const task = createRunningTask();
        const shell = appendRunningToolCall(task, 'executeZsh', 'call-shell', createTool('executeZsh'), BACKGROUNDED);
        const other = appendRunningToolCall(task, 'searchTool', 'call-search', createTool('searchTool'));

        await task.interruptForNewMessage();

        expect(shell.toolCall.status).toBe('success');
        expect(shell.toolCall.result).toContain('PID: 4242');
        expect(other.toolCall.status).toBe('error');
        expect(other.toolCall.result).toBe('任务已停止');
    });

    test('移交时已经结算的调用不会被改写成"任务已停止"', async () => {
        const task = createRunningTask();
        // 命令在移交请求到达前就跑完了，但 execute 还没回写结果：此刻 tool_call 仍是 running
        const { toolCall } = appendRunningToolCall(task, 'executeZsh', 'call-1', createTool('executeZsh'), {
            status: 'settled'
        });

        await task.interruptForNewMessage();

        // 必须保持 running 等真实结果回写：抢先标记成 error 会让界面和模型都以为命令失败了
        expect(toolCall.status).toBe('running');
        expect(toolCall.result).not.toBe('任务已停止');
        expect(toolCall.result_object).toBeUndefined();
    });

    test('工具移交卡住时不会拖住用户的新消息提交', async () => {
        const task = createRunningTask();
        const { toolCall, detach } = appendRunningToolCall(task, 'executeZsh', 'call-1', createTool('executeZsh'));
        // 永不返回的移交：GUI 是等这次中断返回后才提交新消息的，超时后必须放行
        detach.mockImplementation(() => new Promise<ToolDetachResult>(() => {}));

        jest.useFakeTimers();
        try {
            const interrupt = task.interruptForNewMessage();
            await jest.advanceTimersByTimeAsync(TaskState.TOOL_DETACH_TIMEOUT_MS);
            await interrupt;
        } finally {
            jest.useRealTimers();
        }

        // 超时按"没有可移交的任务"处理，交给中断标记兜底
        expect(toolCall.status).toBe('error');
        expect(toolCall.result).toBe('任务已停止');
    });

    test('任务已被停止时不重复执行转后台', async () => {
        const task = createRunningTask();
        const { detach } = appendRunningToolCall(task, 'executeZsh', 'call-1', createTool('executeZsh'), BACKGROUNDED);

        task.task_status = 'stopped';
        await task.interruptForNewMessage();

        expect(detach).not.toHaveBeenCalled();
    });
});
