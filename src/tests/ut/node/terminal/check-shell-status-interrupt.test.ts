import assert from 'node:assert/strict';
import os from 'node:os';
import test from 'node:test';
import { ExecuteZshTool } from '../../../../main/applications/terminal/shells/zsh.js';
import { CheckShellStatusTool } from '../../../../main/applications/terminal/shells/status.js';
import { BackgroundProcessManager } from '../../../../main/applications/terminal/background.js';
import { TaskManagerState, TaskState } from '../../../../main/aikernel/states/tasks.js';
import { AssistantMessage, ToolCall, ToolCallMessagePart } from '../../../../main/aikernel/messages.js';
import type { BaseTool } from '../../../../main/aikernel/tool.js';

const MAX_WAIT_MS = 30_000;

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
function attachToolCall(task: TaskState, tool: BaseTool<any>, id: string, args: object): ToolCall {
    const toolCall = new ToolCall(0, id, `terminal-${tool.name}`, JSON.stringify(args));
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

async function killAndWait(pid: number): Promise<void> {
    BackgroundProcessManager.getInstance().killProcess(pid);
    await BackgroundProcessManager.getInstance().waitForFinish(pid, 3000);
}

/** 用真实的 zsh 工具把一条 sleep 命令超时转后台，得到可查询的后台 PID。 */
async function startBackgroundProcess(task: TaskState): Promise<number> {
    const tool = new ExecuteZshTool('/bin/sh', false, false, false);
    const toolCall = attachToolCall(task, tool, 'call-shell', { command: 'sleep 30' });
    const execution = await tool.execute(
        { command: 'sleep 30', description: '慢命令', timeout: 300 },
        undefined,
        task,
        toolCall
    );
    const object = execution.result_object as { pids?: number[] } | undefined;
    const pid = object?.pids?.[0];
    assert.ok(typeof pid === 'number' && pid > 0, '超时转后台必须带回真实 PID');
    return pid;
}

test('插队消息会直接终止 checkShellStatus 的同步等待', { skip: SKIP_ON_WINDOWS }, async () => {
    const task = createTask('task-check-status-interrupt');
    const pid = await startBackgroundProcess(task);
    const statusTool = new CheckShellStatusTool('zsh', false);
    const statusCall = attachToolCall(task, statusTool, 'call-status', { pid, waitMs: MAX_WAIT_MS });

    const pending = statusTool.execute({ pid, waitMs: MAX_WAIT_MS }, undefined, task, statusCall);
    // 等查询真正进入同步等待（否则 detach 时还没有可终止的等待）
    await new Promise((resolve) => setTimeout(resolve, 200));

    const interruptStartedAt = Date.now();
    await task.interruptForNewMessage();
    const execution = await pending;
    const settledAfterMs = Date.now() - interruptStartedAt;

    // 关键：不再挂到 waitMs 到期，插队后立即终止本次查询
    assert.ok(settledAfterMs < 5000, `打断后应立即结束等待，实际用了 ${settledAfterMs}ms`);
    assert.equal(execution.status, 'success');
    assert.match(String(execution.result), /进程状态: 查询已终止/);
    assert.match(String(execution.result), /重新调用 checkShellStatus/);
    // 查询没有进程可移交，不生成 backgrounded 标记
    assert.equal(execution.result_object, undefined);
    // 中断流程没有把它改写成"任务已停止"
    assert.notEqual(statusCall.result, '任务已停止');
    assert.equal(statusCall.status, 'running');

    // 与 TaskState 的结算回写一致（tasks.ts 用 execution 覆盖 tool_call）
    statusCall.status = execution.status;
    statusCall.result = execution.result;
    statusCall.result_object = execution.result_object;
    assert.equal(statusCall.status, 'success');
    assert.match(String(statusCall.result), /查询已终止/);

    // 进程侧：终止的是查询，不是进程
    assert.equal(pidAlive(pid), true);
    assert.equal(BackgroundProcessManager.getInstance().getStatus(pid).finished, false);

    await killAndWait(pid);
});

test('未被打断时 checkShellStatus 仍按 waitMs 正常返回状态', { skip: SKIP_ON_WINDOWS }, async () => {
    const task = createTask('task-check-status-normal');
    const pid = await startBackgroundProcess(task);
    const statusTool = new CheckShellStatusTool('zsh', false);
    const statusCall = attachToolCall(task, statusTool, 'call-status-normal', { pid, waitMs: 300 });

    const result = await statusTool.execute({ pid, waitMs: 300 }, undefined, task, statusCall);

    assert.equal(result.status, 'success');
    assert.match(String(result.result), /进程状态: 仍在执行中/);
    // 正常放行的查询要落快照，避免下一次查询被当成零输出轮询
    assert.equal(result.result_object, undefined);

    await killAndWait(pid);
});
