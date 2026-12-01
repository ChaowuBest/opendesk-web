import assert from 'node:assert/strict';
import os from 'node:os';
import test from 'node:test';
import stripAnsi from 'strip-ansi';
import { ExecuteZshTool } from '../../../../main/applications/terminal/shells/zsh.js';
import { renderTerminalToolCallCli } from '../../../../main/applications/terminal/shells/common.js';
import { t as terminalT } from '../../../../main/applications/terminal/locale/index.js';
import { setRuntimeLocale } from '../../../../locale/index.js';
import { BackgroundProcessManager } from '../../../../main/applications/terminal/background.js';
import { TaskManagerState, TaskState } from '../../../../main/aikernel/states/tasks.js';
import { AssistantMessage, ToolCall, ToolCallMessagePart } from '../../../../main/aikernel/messages.js';

const SLEEP_MS = 30_000;

// /bin/sh 与 sleep 只在类 Unix 宿主可用：Windows 上这些用例无法构造可移交的后台进程
const SKIP_ON_WINDOWS = process.platform === 'win32' ? '仅在类 Unix 宿主上运行（依赖 /bin/sh 与 sleep）' : false;

function createTask(taskId: string): TaskState {
    const manager = new TaskManagerState();
    manager.save = () => {};
    manager.publishTaskListUpdate = () => {};
    manager.moveTaskToEnd = () => {};

    const task = new TaskState(manager, null);
    task.task_id = taskId;
    task.task_status = 'running';
    task.harnessContext.workspace = os.tmpdir();
    manager.tasks.push(task);
    return task;
}

/** 在任务上下文里挂一条 running 的工具调用，与真实执行路径一致。 */
function attachToolCall(task: TaskState, tool: ExecuteZshTool, id: string): ToolCall {
    const toolCall = new ToolCall(0, id, 'terminal-executeZsh', JSON.stringify({ command: 'sleep 30' }));
    toolCall.status = 'running';
    toolCall.setTool(tool);
    const part = new ToolCallMessagePart();
    part.push(toolCall);
    task.chat_context.appendMessage(new AssistantMessage([part]));
    return toolCall;
}

function pidAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

function backgroundedPids(toolCall: ToolCall): number[] {
    const object = toolCall.result_object as { backgrounded?: boolean; pids?: number[] } | undefined;
    assert.equal(object?.backgrounded, true);
    return object?.pids ?? [];
}

/**
 * 等命令真正 spawn 完：登记表里出现条目才代表进程已存在、可被移交。
 * 固定 sleep 在慢 CI 上会两头不讨好——不够长时 detach 无进程可移交（假红），
 * 够长时又白等。
 */
async function waitForRegisteredHandlers(tool: ExecuteZshTool, count: number): Promise<void> {
    // 白盒读登记表：这是"命令已 spawn"唯一可观察的信号，改结构时同步修正
    const registry = (tool as unknown as { _detachHandlers: Map<string, unknown> })._detachHandlers;
    const deadline = Date.now() + 5000;
    while (registry.size < count && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(registry.size, count, '命令未在预期时间内登记后台化通道');
}

async function killAndWait(pid: number): Promise<void> {
    BackgroundProcessManager.getInstance().killProcess(pid);
    await BackgroundProcessManager.getInstance().waitForFinish(pid, 3000);
    assert.equal(BackgroundProcessManager.getInstance().getStatus(pid).finished, true);
}

test('插队消息把运行中的 shell 命令转入后台继续执行', { skip: SKIP_ON_WINDOWS }, async () => {
    const task = createTask('task-detach-to-background');
    const tool = new ExecuteZshTool('/bin/sh', false, false, false);
    const toolCall = attachToolCall(task, tool, 'call-1');

    const done = tool.execute(
        { command: 'sleep 30', description: '慢命令', timeout: SLEEP_MS },
        undefined,
        task,
        toolCall
    );
    // 等子进程真的起来：命令未起来时 detach 无进程可移交，测试会退化成空断言
    await waitForRegisteredHandlers(tool, 1);

    await task.interruptForNewMessage();
    const execution = await done;

    // 上下文侧：不再是"任务已停止"，而是明确说明命令仍在后台运行
    assert.equal(toolCall.status, 'success');
    assert.match(String(toolCall.result), /\[转后台\]/);
    assert.match(String(toolCall.result), /checkShellStatus/);
    const [pid] = backgroundedPids(toolCall);
    assert.ok(typeof pid === 'number' && pid > 0, '交接结果必须携带真实 PID');

    // 进程侧：进程仍然存活，且后台管理器可查询/终止
    const status = BackgroundProcessManager.getInstance().getStatus(pid);
    assert.equal(status.found, true);
    assert.equal(status.finished, false);
    assert.equal(pidAlive(pid), true);

    // 工具执行本身已结算（turn 可以收尾），结果文本与上下文一致
    assert.equal(execution.status, 'success');
    assert.match(execution.result, /\[转后台\]/);
    // 执行结算回写 result_object 后，结构化标记不能丢
    assert.deepEqual(toolCall.result_object, { backgrounded: true, pids: [pid] });

    await killAndWait(pid);
});

test('同一工具实例上的并发命令各自只移交自己的进程', { skip: SKIP_ON_WINDOWS }, async () => {
    const task = createTask('task-detach-concurrent');
    const tool = new ExecuteZshTool('/bin/sh', false, false, false);
    const first = attachToolCall(task, tool, 'call-a');
    const second = attachToolCall(task, tool, 'call-b');

    const firstDone = tool.execute(
        { command: 'sleep 30', description: '慢命令 A', timeout: SLEEP_MS },
        undefined,
        task,
        first
    );
    const secondDone = tool.execute(
        { command: 'sleep 30', description: '慢命令 B', timeout: SLEEP_MS },
        undefined,
        task,
        second
    );
    // 两条命令都要真的起来，否则其中一个会拿不到自己的通道
    await waitForRegisteredHandlers(tool, 2);

    await task.interruptForNewMessage();
    await Promise.all([firstDone, secondDone]);

    // 交错移交会让其中一个调用拿到别人的 PID，另一个被误判成"任务已停止"
    const firstPids = backgroundedPids(first);
    const secondPids = backgroundedPids(second);
    assert.equal(firstPids.length, 1);
    assert.equal(secondPids.length, 1);
    assert.notEqual(firstPids[0], secondPids[0]);
    assert.equal(pidAlive(firstPids[0]), true);
    assert.equal(pidAlive(secondPids[0]), true);
    assert.doesNotMatch(String(first.result), new RegExp(`PID: ${secondPids[0]}\\b`));
    assert.doesNotMatch(String(second.result), new RegExp(`PID: ${firstPids[0]}\\b`));

    await killAndWait(firstPids[0]);
    await killAndWait(secondPids[0]);
});

test('超时转后台的命令同样保留结构化标记', { skip: SKIP_ON_WINDOWS }, async () => {
    const task = createTask('task-timeout-result-object');
    const tool = new ExecuteZshTool('/bin/sh', false, false, false);
    const toolCall = attachToolCall(task, tool, 'call-timeout');

    const execution = await tool.execute(
        { command: 'sleep 30', description: '超时命令', timeout: 300 },
        undefined,
        task,
        toolCall
    );
    assert.match(execution.result, /\[超时\]/);

    // execute 结束回写会用 result_object 覆盖 tool_call：超时路径若不像插队移交那样设置，
    // GUI 与模型拿到的 backgrounded/pids 就会被清成 undefined
    const object = execution.result_object as { backgrounded?: boolean; pids?: number[] } | undefined;
    assert.equal(object?.backgrounded, true);
    const [pid] = object?.pids ?? [];
    assert.ok(typeof pid === 'number' && pid > 0, '超时移交结果必须携带真实 PID');
    assert.equal(pidAlive(pid), true);

    await killAndWait(pid);
});

test('同一命令完成后再插队不会重复移交', { skip: SKIP_ON_WINDOWS }, async () => {
    const task = createTask('task-detach-finished');
    const tool = new ExecuteZshTool('/bin/sh', false, false, false);
    const toolCall = attachToolCall(task, tool, 'call-done');

    const result = await tool.execute(
        { command: 'echo done', description: '快命令', timeout: 30_000 },
        undefined,
        task,
        toolCall
    );
    assert.equal(result.status, 'success');

    // 命令已结算：没有可移交的进程，但必须明确告诉调用方"已结束"，
    // 否则中断流程会把这条成功的调用改写成"任务已停止"
    assert.deepEqual(await tool.detachToBackground(toolCall), { status: 'settled' });
});

test('正常结束的命令不会在工具的后台化登记表里无限堆积', { skip: SKIP_ON_WINDOWS }, async () => {
    const task = createTask('task-detach-no-leak');
    const tool = new ExecuteZshTool('/bin/sh', false, false, false);
    // 故意白盒：登记表大小是这里唯一可外部观察的"是否泄漏"信号，
    // 改名或改结构时同步修正本断言即可
    const registry = (tool as unknown as { _detachHandlers: Map<string, unknown> })._detachHandlers;

    for (const [index, command] of ['echo one', 'echo two', 'echo three'].entries()) {
        const toolCall = attachToolCall(task, tool, `call-leak-${index}`);
        const execution = await tool.execute(
            { command, description: '快命令', timeout: 30_000 },
            undefined,
            task,
            toolCall
        );
        assert.equal(execution.status, 'success');
        // 结算后留 1 个占位（覆盖"已结算但未回写"的窗口），下次登记新通道时被清掉
        assert.equal(registry.size, 1);
    }
});

test('CLI 卡片把转后台显示为独立状态，而不是"中断"', () => {
    const tool = new ExecuteZshTool('/bin/sh', false, false, false);
    const toolCall = new ToolCall(
        0,
        'call-cli-backgrounded',
        'terminal-executeZsh',
        JSON.stringify({ command: 'sleep 30' })
    );
    toolCall.status = 'success';
    toolCall.setTool(tool);
    toolCall.result = '[转后台] 用户插入了新消息，这条命令没有被终止，仍在后台继续执行。\nPID: 4242';

    const lines = renderTerminalToolCallCli('zsh', toolCall, 80)
        .map((line) => stripAnsi(line))
        .join('\n');

    // ↷ = backgrounded，⊘ = interrupted：进程还在后台跑，不能显示成中断
    assert.match(lines, /↷/);
    assert.doesNotMatch(lines, /⊘/);
});

test('CLI 卡片优先按结构化标记识别转后台，而不是嗅探结果文案前缀', () => {
    const tool = new ExecuteZshTool('/bin/sh', false, false, false);
    const toolCall = new ToolCall(
        0,
        'call-cli-structured',
        'terminal-executeZsh',
        JSON.stringify({ command: 'sleep 30' })
    );
    toolCall.status = 'success';
    toolCall.setTool(tool);
    // 文案不带头缀：只有结构化标记能说明"进程还在后台跑"
    toolCall.result = '命令仍在后台运行，PID: 4242';
    toolCall.result_object = { backgrounded: true, pids: [4242] };

    const lines = renderTerminalToolCallCli('zsh', toolCall, 80)
        .map((line) => stripAnsi(line))
        .join('\n');

    assert.match(lines, /↷/);
    assert.doesNotMatch(lines, /⊘/);
});

test('shell CLI 卡片的运行提示跟随当前语言', () => {
    const tool = new ExecuteZshTool('/bin/sh', false, false, false);
    const toolCall = new ToolCall(
        0,
        'call-cli-running',
        'terminal-executeZsh',
        JSON.stringify({ command: 'sleep 30' })
    );
    toolCall.status = 'running';
    toolCall.setTool(tool);
    const render = () =>
        renderTerminalToolCallCli('zsh', toolCall, 80)
            .map((line) => stripAnsi(line))
            .join('\n');

    try {
        setRuntimeLocale('en-US');
        const en = render();
        assert.ok(en.includes(terminalT('shell.commandRunning')));
        assert.doesNotMatch(en, /命令执行中/);

        setRuntimeLocale('zh-CN');
        assert.ok(render().includes(terminalT('shell.commandRunning')));
    } finally {
        setRuntimeLocale(null);
    }
});
