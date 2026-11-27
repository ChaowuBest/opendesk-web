import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { EventEmitter } from 'events';
import type { ChildProcess } from 'child_process';
import type { TaskState } from '../../../main/aikernel/states/tasks.js';
import {
    BackgroundProcessManager,
    type BackgroundProcessStatus,
    type StatusPollGate
} from '../../../main/applications/terminal/background.js';
import { CheckShellStatusTool, MAX_STATUS_WAIT_MS } from '../../../main/applications/terminal/shells/status.js';
import { ToolCall } from '../../../main/aikernel/messages.js';
import { t as terminalT } from '../../../main/applications/terminal/locale/index.js';
import { setRuntimeLocale, t as globalT } from '../../../locale/index.js';

const allowedGate: StatusPollGate = {
    allowed: true,
    cooldownMs: 0,
    blockedCount: 0,
    sinceLastPollMs: 0
};

const runningStatus: BackgroundProcessStatus = {
    found: true,
    finished: false,
    exitCode: null,
    output: 'working',
    elapsedMs: 2500,
    command: 'long-job'
};

const completedStatus: BackgroundProcessStatus = {
    ...runningStatus,
    finished: true,
    exitCode: 0,
    output: 'done',
    elapsedMs: 3000
};

function mockManager(statuses: BackgroundProcessStatus[]) {
    const getStatus = jest.fn<() => BackgroundProcessStatus>();
    for (const status of statuses) {
        getStatus.mockReturnValueOnce(status);
    }
    getStatus.mockReturnValue(statuses.at(-1)!);

    const manager = {
        getStatus,
        waitForFinish: jest.fn<(pid: number, waitMs: number, signal?: AbortSignal) => Promise<boolean>>(),
        killProcess: jest.fn<(pid: number) => boolean>(),
        beginStatusPoll: jest.fn<(pid: number) => StatusPollGate>(),
        completeStatusPoll: jest.fn<(pid: number, advanceCooldown?: boolean) => void>()
    };
    manager.waitForFinish.mockResolvedValue(false);
    manager.killProcess.mockReturnValue(true);
    manager.beginStatusPoll.mockReturnValue(allowedGate);
    jest.spyOn(BackgroundProcessManager, 'getInstance').mockReturnValue(manager as unknown as BackgroundProcessManager);
    return manager;
}

function registerRunningProcess(manager: BackgroundProcessManager, pid: number): ChildProcess {
    const proc = new EventEmitter() as ChildProcess;
    Object.defineProperty(proc, 'pid', { value: pid });
    manager.register(proc, 'long-job', '', Date.now());
    return proc;
}

afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
});

describe('BackgroundProcessManager.waitForFinish', () => {
    test('returns early on completion, honours short bounds, and leaves no timers behind', async () => {
        jest.useFakeTimers();
        jest.setSystemTime(0);
        const manager = new BackgroundProcessManager();
        const proc = registerRunningProcess(manager, 60001);

        const waiting = manager.waitForFinish(60001, MAX_STATUS_WAIT_MS);
        proc.emit('close', 0);
        await jest.advanceTimersByTimeAsync(200);

        await expect(waiting).resolves.toBe(true);
        expect(jest.now()).toBe(200);
        expect(jest.getTimerCount()).toBe(0);

        // 等待上限小于轮询间隔时不得超出上限
        registerRunningProcess(manager, 60002);
        const bounded = manager.waitForFinish(60002, 50);
        await jest.advanceTimersByTimeAsync(50);

        await expect(bounded).resolves.toBe(false);
        expect(jest.now()).toBe(250);
        expect(jest.getTimerCount()).toBe(0);
    });

    test('ends promptly and clears its timer when the task signal is aborted', async () => {
        jest.useFakeTimers();
        jest.setSystemTime(0);
        const manager = new BackgroundProcessManager();
        registerRunningProcess(manager, 60003);
        const controller = new AbortController();

        const waiting = manager.waitForFinish(60003, MAX_STATUS_WAIT_MS, controller.signal);
        controller.abort();

        await expect(waiting).resolves.toBe(false);
        expect(jest.now()).toBe(0);
        expect(jest.getTimerCount()).toBe(0);
    });
});

describe('CheckShellStatusTool waitMs', () => {
    test('rejects out-of-range waits and stays immediate when waitMs is omitted or zero', async () => {
        const tool = new CheckShellStatusTool('powershell', false);
        expect(tool.validateArgs({ pid: 42, kill: false, waitMs: MAX_STATUS_WAIT_MS }).success).toBe(true);
        expect(tool.validateArgs({ pid: 42, kill: false, waitMs: MAX_STATUS_WAIT_MS + 1 }).success).toBe(false);
        expect(tool.validateArgs({ pid: 42, kill: false, waitMs: -1 }).success).toBe(false);
        expect(tool.validateArgs({ pid: 42, kill: false, waitMs: 1.5 }).success).toBe(false);

        const immediate: Array<{ pid: number; kill: boolean; waitMs?: number }> = [
            { pid: 42, kill: false },
            { pid: 42, kill: false, waitMs: 0 }
        ];
        for (const args of immediate) {
            jest.restoreAllMocks();
            const manager = mockManager([runningStatus]);

            const result = await tool.execute(args);

            expect(manager.getStatus).toHaveBeenCalledTimes(1);
            expect(manager.waitForFinish).not.toHaveBeenCalled();
            expect(result.result).toContain('进程状态: 仍在执行中');
        }

        jest.restoreAllMocks();
        const partialContextManager = mockManager([runningStatus]);

        const partialContextResult = await tool.execute({ pid: 42, kill: false, waitMs: 0 }, undefined, {
            getWorkspace: () => '/tmp'
        } as TaskState);

        expect(partialContextResult.status).toBe('success');
        expect(partialContextManager.getStatus).toHaveBeenCalledTimes(1);
        expect(partialContextManager.waitForFinish).not.toHaveBeenCalled();
        expect(partialContextResult.result).toContain('进程状态: 仍在执行中');
    });

    test('waits once, returns the refreshed status, and surfaces cancellation as an error', async () => {
        const tool = new CheckShellStatusTool('powershell', false);
        const controller = new AbortController();
        const taskState = { getAbortSignal: () => controller.signal } as TaskState;
        const args = { pid: 42, kill: false, waitMs: MAX_STATUS_WAIT_MS };

        const manager = mockManager([runningStatus, completedStatus]);
        manager.waitForFinish.mockResolvedValue(true);

        const refreshed = await tool.execute(args, undefined, taskState);

        // 等待走本次调用的可中断通道（插队移交要能提前结束它）；任务 stop 通过转发 abort 生效
        expect(manager.waitForFinish).toHaveBeenCalledWith(42, MAX_STATUS_WAIT_MS, expect.any(AbortSignal));
        expect(refreshed.result).toContain('进程状态: 已完成');

        jest.restoreAllMocks();
        const aborted = mockManager([runningStatus]);
        aborted.waitForFinish.mockImplementation(async () => {
            controller.abort();
            return false;
        });

        const stopped = await tool.execute(args, undefined, taskState);

        expect(stopped.status).toBe('error');
        expect(stopped.result).toContain('任务已停止');
    });
});

describe('CheckShellStatusTool poll throttle', () => {
    test('rejects a throttled poll before waiting and records nothing', async () => {
        const tool = new CheckShellStatusTool('powershell', false);
        const manager = mockManager([runningStatus]);
        manager.beginStatusPoll.mockReturnValue({
            allowed: false,
            cooldownMs: 180_000,
            blockedCount: 2,
            sinceLastPollMs: 60_000
        });

        const throttled = await tool.execute({ pid: 42, kill: false, waitMs: MAX_STATUS_WAIT_MS });

        expect(throttled.status).toBe('error');
        expect(throttled.result).toContain('限流');
        expect(throttled.result).toContain('kill=true');
        expect(manager.waitForFinish).not.toHaveBeenCalled();
        expect(manager.completeStatusPoll).not.toHaveBeenCalled();
    });

    test('kill bypasses the throttle entirely', async () => {
        const tool = new CheckShellStatusTool('powershell', false);
        const manager = mockManager([runningStatus]);
        manager.beginStatusPoll.mockReturnValue({
            allowed: false,
            cooldownMs: 180_000,
            blockedCount: 3,
            sinceLastPollMs: 5_000
        });

        const killed = await tool.execute({ pid: 42, kill: true });

        expect(killed.status).toBe('success');
        expect(manager.beginStatusPoll).not.toHaveBeenCalled();
        expect(manager.killProcess).toHaveBeenCalledWith(42);
    });

    test('records an allowed poll after the status refresh', async () => {
        const tool = new CheckShellStatusTool('powershell', false);
        const manager = mockManager([runningStatus]);

        const result = await tool.execute({ pid: 42, kill: false, waitMs: 0 });

        expect(result.status).toBe('success');
        expect(manager.beginStatusPoll).toHaveBeenCalledWith(42);
        expect(manager.completeStatusPoll).toHaveBeenCalledWith(42);
    });

    test('does not record a poll when the pid is unknown', async () => {
        const tool = new CheckShellStatusTool('powershell', false);
        const manager = mockManager([{ ...runningStatus, found: false }]);

        const result = await tool.execute({ pid: 42, kill: false, waitMs: 0 });

        expect(result.result).toContain('未找到');
        expect(manager.completeStatusPoll).not.toHaveBeenCalled();
    });

    test('rejects the second unchanged poll of a silent process with a real manager', async () => {
        jest.useFakeTimers();
        jest.setSystemTime(0);
        const manager = new BackgroundProcessManager();
        jest.spyOn(BackgroundProcessManager, 'getInstance').mockReturnValue(manager);
        const proc = new EventEmitter() as ChildProcess;
        Object.defineProperty(proc, 'pid', { value: 72001 });
        manager.register(proc, 'long-job', '', Date.now());

        const tool = new CheckShellStatusTool('powershell', false);
        const first = await tool.execute({ pid: 72001, kill: false, waitMs: 0 });
        expect(first.status).toBe('success');
        expect(first.result).toContain('进程状态: 仍在执行中');

        jest.setSystemTime(30_000);
        const second = await tool.execute({ pid: 72001, kill: false, waitMs: 0 });
        expect(second.status).toBe('error');
        expect(second.result).toContain('限流');

        // 进程完成后查询放行
        jest.setSystemTime(60_000);
        proc.emit('close', 0);
        const third = await tool.execute({ pid: 72001, kill: false, waitMs: 0 });
        expect(third.status).toBe('success');
        expect(third.result).toContain('进程状态: 已完成');
    });
});

describe('CheckShellStatusTool 插队打断', () => {
    function makeStatusCall(tool: CheckShellStatusTool, id: string): ToolCall {
        const toolCall = new ToolCall(0, id, 'terminal-checkShellStatus', JSON.stringify({ pid: 42 }));
        toolCall.status = 'running';
        toolCall.setTool(tool);
        return toolCall;
    }

    test('打断会直接终止本次查询，不再挂到 waitMs 到期', async () => {
        const tool = new CheckShellStatusTool('powershell', false);
        const manager = mockManager([runningStatus]);
        // 真实等待语义：不主动结束，只有 signal abort 才返回
        manager.waitForFinish.mockImplementation(
            (_pid, _waitMs, signal) =>
                new Promise<boolean>((resolve) => {
                    signal?.addEventListener('abort', () => resolve(false), { once: true });
                })
        );
        const toolCall = makeStatusCall(tool, 'call-status-waiting');

        const pending = tool.execute(
            { pid: 42, kill: false, waitMs: MAX_STATUS_WAIT_MS },
            undefined,
            undefined,
            toolCall
        );
        // 让执行真正进入等待分支
        await new Promise((resolve) => setTimeout(resolve, 0));

        const detachResult = await tool.detachToBackground(toolCall);
        const execution = await pending;

        // 查询没有进程可移交：直接结算，结果由 execute 回写，不生成 backgrounded 标记
        expect(detachResult).toEqual({ status: 'settled' });
        expect(execution.status).toBe('success');
        expect(execution.result).toContain('进程状态: 查询已终止');
        expect(execution.result).toContain('重新调用 checkShellStatus');
        expect(execution.result_object).toBeUndefined();
        // 落快照但不动冷却基准：模型这次没拿到状态，按提示重查不该立刻被限流
        expect(manager.completeStatusPoll).toHaveBeenCalledWith(42, false);

        // 等待已摘除：同一条调用不会重复终止
        await expect(tool.detachToBackground(toolCall)).resolves.toEqual({ status: 'backgrounded', handoffs: [] });
    });

    test('打断时进程已经跑完，就直接把结果交出去', async () => {
        const tool = new CheckShellStatusTool('powershell', false);
        const manager = mockManager([runningStatus, completedStatus]);
        manager.waitForFinish.mockImplementation(
            (_pid, _waitMs, signal) =>
                new Promise<boolean>((resolve) => {
                    signal?.addEventListener('abort', () => resolve(false), { once: true });
                })
        );
        const toolCall = makeStatusCall(tool, 'call-status-finished');

        const pending = tool.execute(
            { pid: 42, kill: false, waitMs: MAX_STATUS_WAIT_MS },
            undefined,
            undefined,
            toolCall
        );
        await new Promise((resolve) => setTimeout(resolve, 0));

        const detachResult = await tool.detachToBackground(toolCall);
        const execution = await pending;

        expect(detachResult).toEqual({ status: 'settled' });
        expect(execution.result).toContain('进程状态: 已完成');
        expect(execution.result).toContain('返回码: 0');
    });

    test('等待开始前任务就已经停止时不再挂满 waitMs', async () => {
        const tool = new CheckShellStatusTool('powershell', false);
        const manager = mockManager([runningStatus]);
        const controller = new AbortController();
        controller.abort();
        const taskState = { getAbortSignal: () => controller.signal } as TaskState;
        // 真实等待语义：signal 已中止则立即返回，否则只有 abort 事件才放行。
        // 若等待通道没有继承中止状态，这里会一直挂到测试超时。
        manager.waitForFinish.mockImplementation(
            (_pid, _waitMs, signal) =>
                new Promise<boolean>((resolve) => {
                    if (signal?.aborted) {
                        resolve(true);
                        return;
                    }
                    signal?.addEventListener('abort', () => resolve(true), { once: true });
                })
        );
        const toolCall = makeStatusCall(tool, 'call-status-prestopped');

        const execution = await tool.execute(
            { pid: 42, kill: false, waitMs: MAX_STATUS_WAIT_MS },
            undefined,
            taskState,
            toolCall
        );

        expect(manager.waitForFinish).toHaveBeenCalledWith(42, MAX_STATUS_WAIT_MS, expect.any(AbortSignal));
        expect(execution.status).toBe('error');
        expect(execution.result).toContain('任务已停止');
    });

    test('不在等待中的调用不做移交表态，交给中断流程按普通工具处理', async () => {
        const tool = new CheckShellStatusTool('powershell', false);
        mockManager([runningStatus]);
        const toolCall = makeStatusCall(tool, 'call-status-idle');

        await expect(tool.detachToBackground(toolCall)).resolves.toEqual({
            status: 'backgrounded',
            handoffs: []
        });
    });

    test('调用方没传 toolCall 时，打断仍能结束正在进行的等待', async () => {
        const tool = new CheckShellStatusTool('powershell', false);
        const manager = mockManager([runningStatus]);
        manager.waitForFinish.mockImplementation(
            (_pid, _waitMs, signal) =>
                new Promise<boolean>((resolve) => {
                    signal?.addEventListener('abort', () => resolve(false), { once: true });
                })
        );

        const pending = tool.execute({ pid: 42, kill: false, waitMs: MAX_STATUS_WAIT_MS });
        await new Promise((resolve) => setTimeout(resolve, 0));

        // 无 id 的 detach 与无 id 的等待用同一条登记 key：否则查询会被标成"任务已停止"
        // 却还挂满 waitMs，而 execute 迟到回写又把它改回"仍在执行中"
        await expect(tool.detachToBackground(undefined)).resolves.toEqual({ status: 'settled' });
        const execution = await pending;

        expect(execution.status).toBe('success');
        expect(execution.result).toContain('进程状态: 查询已终止');
    });

    test('kill 等待被终止时如实说明进程已被要求终止', async () => {
        const tool = new CheckShellStatusTool('powershell', false);
        const manager = mockManager([runningStatus]);
        manager.waitForFinish.mockImplementation(
            (_pid, _waitMs, signal) =>
                new Promise<boolean>((resolve) => {
                    signal?.addEventListener('abort', () => resolve(false), { once: true });
                })
        );
        const toolCall = makeStatusCall(tool, 'call-status-kill');

        const pending = tool.execute({ pid: 42, kill: true }, undefined, undefined, toolCall);
        await new Promise((resolve) => setTimeout(resolve, 0));

        await tool.detachToBackground(toolCall);
        const execution = await pending;

        expect(manager.killProcess).toHaveBeenCalledWith(42);
        // 此时进程已被要求终止，不能说成"仍在后台继续执行"
        expect(execution.result).toContain('已请求终止');
        expect(execution.result).not.toContain('没有被终止');
    });
});

describe('CheckShellStatusTool.renderToolCall', () => {
    test('renders the query as a terminal card whose title carries the PID and whose output is visible', async () => {
        const tool = new CheckShellStatusTool('zsh', false);
        const html = (await tool.renderToolCall({
            id: 'tc-status',
            args_object: { pid: 4321, kill: false },
            result: '进程状态: 已完成\nPID: 4321\n命令: npm test\n返回码: 0\n---\nall green',
            status: 'success'
        } as never))!;

        // 与 shell 工具同款卡片：可折叠 details + 输出区 + 滚动区
        expect(html).toContain('<details data-toolcall-id="tc-status" class="terminal-tool');
        expect(html).toContain('terminal-tool-summary');
        expect(html).toContain('terminal-tool-scroll');
        expect(html).toContain('terminal-shell-tag-zsh');
        // 标题带 PID，同行给出进程状态摘要
        expect(html).toContain(`${terminalT('checkShellStatus.name')} (PID 4321)`);
        expect(html).toContain('已完成');
        // 结果必须真正可见（此前只有单行 inline 渲染，界面上看不到 shell 返回内容）
        const output = html.match(/<pre class="terminal-tool-output[^"]*">([\s\S]*?)<\/pre>/)?.[1];
        expect(output).toContain('all green');
        expect(html).not.toContain('od-inline-toolcall-container');
    });

    test('shows the running spinner, the kill title and the output block', async () => {
        const tool = new CheckShellStatusTool('bash', true);
        const running = (await tool.renderToolCall({
            id: 'tc-running',
            args_object: { pid: 99 },
            result: undefined,
            status: 'running'
        } as never))!;
        expect(running).toContain('terminal-tool-running');
        expect(running).not.toContain('terminal-tool-scroll');
        expect(running).toContain('terminal-shell-tag-sandbox');

        const killCall = (await tool.renderToolCall({
            id: 'tc-kill',
            args_object: { pid: 99, kill: true },
            result: 'PID 99 对应的进程未找到或已经结束，无法终止。',
            status: 'success'
        } as never))!;
        expect(killCall).toContain(`${terminalT('checkShellStatus.killTitle')} (PID 99)`);
        // kill 的结论同样要落在可见的输出区里
        expect(killCall).toContain('terminal-tool-scroll');
        expect(killCall).toContain('无法终止');
    });

    test('标题摘要跟随界面语言，而不是直接展示结果文案里的中文状态', async () => {
        const tool = new CheckShellStatusTool('zsh', false);
        const call = {
            id: 'tc-summary',
            args_object: { pid: 4321 },
            result: '进程状态: 已完成\nPID: 4321\n命令: npm test\n返回码: 0\n---\nall green',
            status: 'success'
        } as never;
        const badge = async () =>
            (await tool.renderToolCall(call))?.match(
                /<span class="shrink-0 text-\[11px\] text-gray-400">([^<]*)<\/span>/
            )?.[1];

        try {
            setRuntimeLocale('en-US');
            expect(await badge()).toBe(terminalT('checkShellStatus.state.finished'));
            expect(await badge()).not.toBe('已完成');

            setRuntimeLocale('zh-CN');
            expect(await badge()).toBe('已完成');
        } finally {
            setRuntimeLocale(null);
        }
    });

    test('被打断的查询摘要使用中断语义色，与「已完成」区分', async () => {
        const tool = new CheckShellStatusTool('zsh', false);
        const html = (await tool.renderToolCall({
            id: 'tc-cancelled',
            args_object: { pid: 4321 },
            result: '进程状态: 查询已终止\nPID: 4321\n命令: npm test\n已运行: 3.0s\n---\n(暂无输出)',
            status: 'success'
        } as never))!;

        expect(html).toContain('terminal-tool-state-cancelled');
        expect(html).toContain(terminalT('checkShellStatus.state.cancelled'));

        // 正常完成仍走中性灰，不误用中断色
        const finished = (await tool.renderToolCall({
            id: 'tc-finished',
            args_object: { pid: 4321 },
            result: '进程状态: 已完成\nPID: 4321\n命令: npm test\n返回码: 0',
            status: 'success'
        } as never))!;
        expect(finished).not.toContain('terminal-tool-state-cancelled');
        expect(finished).toContain('text-gray-400');
    });
});

describe('CheckShellStatusTool.renderToolCallCli', () => {
    test('renders long tool output without crashing and keeps only the last 10 lines', () => {
        const tool = new CheckShellStatusTool('powershell', false);
        const lines = Array.from({ length: 25 }, (_, i) => `line-${i + 1}`);
        const rendered = tool.renderToolCallCli(
            { args_object: { pid: 60001 }, result: lines.join('\n'), status: 'completed' } as any,
            80
        );

        expect(rendered).toBeDefined();
        const text = rendered!.join('\n');
        // 截断提示跟随运行时语言，断言不能硬编码中文，否则英文 locale 的 CI 上会失败
        expect(text).toContain(terminalT('output.linesTruncated', { total: 25, shown: 10 }));
        expect(text).toContain('line-25');
        expect(text).not.toContain('line-15');
    });

    test('kill 查询在 CLI 卡片上单独命名，与普通查询区分', () => {
        const tool = new CheckShellStatusTool('powershell', false);
        const text = tool
            .renderToolCallCli(
                { args_object: { pid: 9, kill: true }, result: undefined, status: 'running' } as any,
                80
            )!
            .join('\n');

        expect(text).toContain(terminalT('checkShellStatus.killTitle'));
        expect(text).not.toContain(terminalT('checkShellStatus.name'));
    });

    test('CLI 卡片的框架文案跟随当前语言', () => {
        const tool = new CheckShellStatusTool('zsh', true);
        const runningCall = { args_object: { pid: 7 }, result: undefined, status: 'running' } as any;
        const longLines = Array.from({ length: 25 }, (_, i) => `line-${i + 1}`);
        const longCall = { args_object: { pid: 7 }, result: longLines.join('\n'), status: 'success' } as any;
        const render = (call: any) => tool.renderToolCallCli(call, 80)!.join('\n');

        try {
            setRuntimeLocale('en-US');
            const enRunning = render(runningCall);
            expect(enRunning).toContain(terminalT('checkShellStatus.name'));
            expect(enRunning).toContain(terminalT('checkShellStatus.querying'));
            expect(enRunning).toContain(`[${terminalT('shell.sandboxTag')}]`);
            // 中文硬编码不能漏到英文界面
            expect(enRunning).not.toContain('正在查询');
            expect(enRunning).not.toContain('沙箱');
            expect(render(longCall)).toContain(terminalT('output.linesTruncated', { total: 25, shown: 10 }));
            expect(render(longCall)).not.toContain('共 25 行');

            setRuntimeLocale('zh-CN');
            const zhRunning = render(runningCall);
            expect(zhRunning).toContain(terminalT('checkShellStatus.querying'));
            expect(zhRunning).toContain(`[${terminalT('shell.sandboxTag')}]`);
            expect(render(longCall)).toContain(terminalT('output.linesTruncated', { total: 25, shown: 10 }));
        } finally {
            setRuntimeLocale(null);
        }
    });

    test('被打断的查询显示为中断，而不是「完成」', () => {
        const tool = new CheckShellStatusTool('powershell', false);
        const text = tool
            .renderToolCallCli(
                {
                    args_object: { pid: 9 },
                    // 插队打断：execute 正常返回（success），但本次没有拿到任何状态
                    result: '进程状态: 查询已终止\nPID: 9\n命令: npm test\n已运行: 3.0s\n---\n(暂无输出)',
                    status: 'success'
                } as any,
                80
            )!
            .join('\n');

        expect(text).toContain(globalT('toolcall.status.interrupted'));
        expect(text).not.toContain(globalT('toolcall.status.success'));
    });

    test('kill 参数是字符串 true 时同样按「终止」展示', () => {
        const tool = new CheckShellStatusTool('powershell', false);
        // args_object 存的是模型原始参数（执行侧才 coerce），字符串 'true' 会真的终止进程
        const call = { args_object: { pid: 9, kill: 'true' }, result: undefined, status: 'running' } as any;

        expect(tool.renderToolCallCli(call, 80)!.join('\n')).toContain(terminalT('checkShellStatus.killTitle'));
    });
});
