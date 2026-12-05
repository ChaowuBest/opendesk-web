/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of the Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import { BaseTool, ToolResult, type ToolDetachResult } from '../../../aikernel/tool.js';
import { ToolCall } from '../../../aikernel/messages.js';
import { escapeHtml } from '../../../../common/utils/escape.js';
import stripAnsi from 'strip-ansi';
import chalk from 'chalk';
import { Card } from '../../../tui/components/card.js';
import { statusDisplay, MAX_CLI_OUTPUT_LINES } from '../../../tui/components/toolcall.js';
import { z } from 'zod';
import {
    BackgroundProcessManager,
    SILENT_OUTPUT_HINT_ELAPSED_MS,
    silentBackgroundHint,
    type BackgroundProcessStatus,
    type StatusPollGate
} from '../background.js';
import { t as terminalT } from '../locale/index.js';
import type { TaskState } from '../../../aikernel/states/tasks.js';
import type { SupportedShellKind } from '../../../../common/shells.js';
import { appendSandboxPathDiagnostic } from '../sandboxes/path-diagnostic.js';

/** checkShellStatus 允许请求的最大等待时间（毫秒）。参数 schema 与工具描述都引用此常量。 */
export const MAX_STATUS_WAIT_MS = 30 * 1000;

/**
 * 限流拒绝时的错误文案：说明拒绝原因并给出两条明确出路（kill 重跑获得可见
 * 输出 / 转做其他工作后再查），避免模型对同一 PID 陷入 30s 盲轮询循环。
 */
function formatThrottledPoll(pid: number, gate: StatusPollGate): string {
    const sinceLastSec = Math.max(0, Math.round(gate.sinceLastPollMs / 1000));
    const cooldownSec = Math.max(1, Math.round(gate.cooldownMs / 1000));
    return [
        `本次查询被限流: PID ${pid} 的进程自上次查询（${sinceLastSec}s 前）以来输出没有任何变化，距上次查询不足冷却期（${cooldownSec}s），已连续拒绝 ${gate.blockedCount} 次。`,
        '不要立即重试本查询。请选择:',
        '1. 需要实时进度或怀疑命令异常: 用 kill=true 终止后修改命令重跑——去掉 Select-Object -Last、tail 等缓冲管道直接输出（超长输出由宿主自动截断并保存完整日志）;',
        `2. 命令确需长时间静默运行: 先执行其他独立工作，至少 ${cooldownSec}s 后再查询。`
    ].join('\n');
}

/**
 * 结果文案里的进程状态标签。
 *
 * 这些文案是写给模型看的纯文本（不本地化），同时充当卡片摘要反查词条的键：
 * 改文案必须同步改 STATE_SUMMARY_KEYS，否则摘要会退化成原样展示。
 */
const STATE_LABEL = {
    finished: '已完成',
    running: '仍在执行中',
    cancelled: '查询已终止',
    cancelledAfterKill: '查询已终止（已请求终止）'
} as const;

/** 状态标签 → 卡片摘要词条：结果文案是中文，UI 摘要必须跟随界面语言 */
const STATE_SUMMARY_KEYS: Record<string, string> = {
    [STATE_LABEL.finished]: 'checkShellStatus.state.finished',
    [STATE_LABEL.running]: 'checkShellStatus.state.running',
    [STATE_LABEL.cancelled]: 'checkShellStatus.state.cancelled',
    [STATE_LABEL.cancelledAfterKill]: 'checkShellStatus.state.cancelledAfterKill'
};

/**
 * 从结果首行提取「进程状态: xxx」的摘要文本，用于卡片标题右侧。
 *
 * 词条里没有的状态原样展示（新增状态时补词条即可），不静默丢成空白。
 */
function extractStateSummary(result: string | undefined): string | undefined {
    if (!result) return undefined;
    const firstLine = result.split('\n')[0]?.trim() ?? '';
    const match = firstLine.match(/^进程状态:\s*(.+)$/);
    if (match) {
        const label = match[1].trim();
        const key = STATE_SUMMARY_KEYS[label];
        return key ? terminalT(key) : label;
    }
    // 未找到 PID 的结果没有「进程状态」前缀，摘要只给出结论词
    return firstLine.includes('未找到') ? terminalT('checkShellStatus.state.notFound') : undefined;
}

/**
 * 状态快照的统一排版：正常查询与"插队打断"两种来源共用，避免两处格式漂移。
 *
 * @param stateLabel 结果文案里的状态标签（见 STATE_LABEL）
 * @param hints 追加在退出信息之后的决策指引（纯模型提示，不本地化）
 */
function formatStatusSnapshot(
    status: BackgroundProcessStatus,
    pid: number,
    sandboxed: boolean,
    stateLabel: string,
    hints: readonly string[] = []
): string {
    const elapsedSec = (status.elapsedMs / 1000).toFixed(1);
    const output = appendSandboxPathDiagnostic(status.output.trim(), sandboxed);
    const progress = status.finished
        ? [`返回码: ${status.exitCode ?? 'unknown'}`, `总耗时: ${elapsedSec}s`]
        : [`已运行: ${elapsedSec}s`];
    return [
        `进程状态: ${stateLabel}`,
        `PID: ${pid}`,
        `命令: ${status.command || '(未知命令)'}`,
        ...progress,
        ...hints,
        '---',
        output || (status.finished ? '(无输出)' : '(暂无输出)')
    ].join('\n');
}

/**
 * 插队打断时的结果文案：本次查询被终止，模型需要状态时重新调用即可。
 *
 * 首行沿用「进程状态:」格式，卡片摘要与正常查询保持一致；已完成则直接给出结果，
 * 模型不必再查一次。
 *
 * @param afterKill 终止的是 kill 后的退出确认：进程已被要求终止，不能说"没有被终止"
 */
function formatCancelledWait(
    pid: number,
    status: BackgroundProcessStatus,
    sandboxed: boolean,
    afterKill: boolean
): string {
    if (status.finished) return formatStatusSnapshot(status, pid, sandboxed, STATE_LABEL.finished);
    const hint = afterKill
        ? `提示: 用户插入了新消息，本次查询已终止。进程已被要求终止，重新调用 checkShellStatus 查询 pid=${pid} 可确认是否已经退出。`
        : `提示: 用户插入了新消息，本次查询已终止（进程本身没有被终止，仍在后台继续执行）。需要它的状态时，重新调用 checkShellStatus 查询 pid=${pid}。`;
    return formatStatusSnapshot(
        status,
        pid,
        sandboxed,
        afterKill ? STATE_LABEL.cancelledAfterKill : STATE_LABEL.cancelled,
        [hint]
    );
}

/** 运行中查询的 waitMs 使用指引（纯模型提示，不本地化） */
const STATUS_WAIT_HINT =
    '提示: waitMs 的单位是毫秒。仅在确实需要即时状态、且查询后可继续其他独立工作时使用 waitMs=0；确实需要很快再次观察进度时可用 waitMs=1000-5000；若下一步依赖完成结果，优先使用 waitMs=10000-30000。进程完成时会提前返回，无需等满 waitMs。避免对同一运行中 PID 连续零等待查询；只有判断进程卡住时才使用 kill=true。对输出无变化的运行中进程重复查询会被限流冷却。';

/** 结果首行是否为"查询已终止"：本次查询没拿到状态，卡片不能显示成"完成" */
function isCancelledQuery(result: string | undefined): boolean {
    const firstLine = result?.split('\n')[0]?.trim() ?? '';
    return firstLine.startsWith(`进程状态: ${STATE_LABEL.cancelled}`);
}

/**
 * kill 参数是否为"终止进程"。
 *
 * args_object 是模型原始参数（执行侧才做 coerce）：字符串 'true' 实际会终止进程，
 * 只认 `=== true` 会让卡片把一次终止显示成普通查询。
 */
function isKillRequested(toolcall: ToolCall): boolean {
    const kill = toolcall.args_object?.['kill'];
    return kill === true || kill === 'true';
}

/**
 * 等待登记表的 key。
 *
 * 与 detachToBackground 用同一条规则，让"无 toolCall 的 detach"至少能终止"无 toolCall
 * 的等待"：这种路径下无法区分具体调用，多条无 id 的并发查询会互相覆盖登记，
 * 被覆盖的那条只能退回中断标记兜底。
 */
function pendingWaitKey(toolCall: ToolCall | undefined): string {
    return toolCall?.id ?? '';
}

/** 正在同步等待后台进程的查询调用（key 见 pendingWaitKey） */
interface PendingStatusWait {
    pid: number;
    /** 供 detachToBackground 终止等待：abort 后 waitForFinish 立即返回 */
    interrupt: AbortController;
    /** 终止文案要写进这里，execute 结算回写时才会成为最终结果 */
    result: ToolResult;
    /** 终止的是 kill 后的退出确认（影响文案措辞） */
    afterKill: boolean;
}

const createCheckShellStatusArgsSchema = () =>
    z.object({
        pid: z.number().describe('要检查的后台 shell 进程的 PID'),
        waitMs: z
            .number()
            .int()
            .min(0)
            .max(MAX_STATUS_WAIT_MS)
            .optional()
            .describe(terminalT('status.waitMs', { max: String(MAX_STATUS_WAIT_MS) })),
        kill: z.boolean().optional().describe('如果设为 true，则强制终止该后台进程').default(false)
    });
type CheckShellStatusArgsSchema = ReturnType<typeof createCheckShellStatusArgsSchema>;

export class CheckShellStatusTool extends BaseTool<CheckShellStatusArgsSchema> {
    /**
     * 正在等待中的查询调用（key 为工具调用 id）。
     * 用户插队新消息打断回合时据此立刻结束同步等待，而不是让卡片一直停在"等待中"。
     */
    private readonly _pendingWaits = new Map<string, PendingStatusWait>();

    constructor(
        private readonly shellKind: SupportedShellKind = 'powershell',
        private readonly sandboxed = false
    ) {
        super(
            'checkShellStatus',
            terminalT('status.description', { max: String(MAX_STATUS_WAIT_MS) }),
            createCheckShellStatusArgsSchema(),
            'checkShellStatus.name',
            { 'zh-CN': '检查命令执行状态', 'en-US': 'Check Shell Status' }
        );
        this.serialExecution = sandboxed;

        this.setUniversalExecutor(this.executeCheck.bind(this));
    }

    async executeCheck(
        args: z.output<CheckShellStatusArgsSchema>,
        result: ToolResult,
        taskState?: TaskState,
        toolCall?: ToolCall
    ): Promise<void> {
        const { pid, kill, waitMs = 0 } = args;
        const mgr = BackgroundProcessManager.getInstance();
        const taskSignal = taskState?.getAbortSignal?.();

        if (kill) {
            const killed = mgr.killProcess(pid);
            if (!killed) {
                result.updateResult(`PID ${pid} 对应的进程未找到或已经结束，无法终止。`);
                return;
            }
            // 打断时立即结束：用户已经在催新消息，没有理由继续等进程退出
            if (await this.waitInterruptibly(pid, 3000, result, taskSignal, toolCall, true)) return;
        }

        // 零输出盲轮询限流：输出无变化的重复查询直接拒绝（进程已完成/kill 不受限）
        if (!kill) {
            const gate = mgr.beginStatusPoll(pid);
            if (!gate.allowed) throw new Error(formatThrottledPoll(pid, gate));
        }

        let status: BackgroundProcessStatus = mgr.getStatus(pid);

        if (!kill && status.found && !status.finished && waitMs > 0) {
            if (await this.waitInterruptibly(pid, waitMs, result, taskSignal, toolCall)) {
                // 落快照（更新输出基线、清掉连续拒绝计数），但不推进冷却基准：
                // 模型这次什么都没看到，把它记成"刚放行查询"会让它按提示重查时立刻被限流
                mgr.completeStatusPoll(pid, false);
                return;
            }
            status = mgr.getStatus(pid);
        }

        // 放行的查询在状态刷新后落快照（含等待期间的新增输出），未知/已完成 PID 为空操作
        if (!kill && status.found) mgr.completeStatusPoll(pid);

        if (!status.found) {
            result.updateResult(
                `未找到 PID ${pid} 对应的后台进程。可能该进程不是因超时被放到后台的，或者 PID 输入有误。`
            );
            return;
        }

        if (status.finished) {
            result.updateResult(formatStatusSnapshot(status, pid, this.sandboxed, STATE_LABEL.finished));
            return;
        }

        const hints: string[] = [STATUS_WAIT_HINT];
        // 长时间运行且零输出：区分缓冲管道的正常静默与真实卡死，给出决策指引
        if (!status.output.trim() && status.elapsedMs >= SILENT_OUTPUT_HINT_ELAPSED_MS) {
            hints.push(silentBackgroundHint(status.command));
        }
        result.updateResult(formatStatusSnapshot(status, pid, this.sandboxed, STATE_LABEL.running, hints));
    }

    /**
     * 用户插队新消息时终止本次查询，而不是挂满 waitMs 一直显示"等待中"。
     *
     * 状态查询没有自己的进程可移交，所以不走 handoff：直接结束等待、把终止文案写成
     * 最终结果，模型需要状态时重新调用一次即可。
     */
    async detachToBackground(toolCall?: ToolCall): Promise<ToolDetachResult> {
        const wait = this._pendingWaits.get(pendingWaitKey(toolCall));
        // 没在等待（执行已完成，或还没进入等待阶段）时不做表态，交给中断流程按普通工具处理
        if (!wait) return { status: 'backgrounded', handoffs: [] };
        try {
            // 结果文案写进 result：execute 结算回写会用它成为 tool_call 的最终结果
            wait.result.updateResult(
                formatCancelledWait(
                    wait.pid,
                    BackgroundProcessManager.getInstance().getStatus(wait.pid),
                    this.sandboxed,
                    wait.afterKill
                )
            );
        } catch {
            // 排版失败也要给出结论词：既不能让查询挂满 waitMs，也不能把空结果回写给模型
            wait.result.updateResult(`进程状态: ${STATE_LABEL.cancelled}\nPID: ${wait.pid}`);
        } finally {
            wait.interrupt.abort();
        }
        return { status: 'settled' };
    }

    /**
     * 可被插队打断的等待：把本次等待登记进 pendingWaits，让 detachToBackground 能提前结束它。
     *
     * @param afterKill 等待的是 kill 后的退出确认（只影响被打断时的文案措辞）
     * @returns true 表示等待被移交打断（中断文案已写进 result，调用方直接返回即可）
     */
    private async waitInterruptibly(
        pid: number,
        waitMs: number,
        result: ToolResult,
        taskSignal: AbortSignal | undefined,
        toolCall: ToolCall | undefined,
        afterKill = false
    ): Promise<boolean> {
        const controller = new AbortController();
        const entry: PendingStatusWait = { pid, interrupt: controller, result, afterKill };
        const key = pendingWaitKey(toolCall);
        this._pendingWaits.set(key, entry);
        // stop() 走任务级 abort：转发给本次调用，两条中断来源共用同一条等待出口。
        // 已经 aborted 的 signal 不会再触发监听，必须直接继承状态，否则会挂满 waitMs。
        if (taskSignal?.aborted) controller.abort();
        const forwardAbort = () => controller.abort();
        taskSignal?.addEventListener('abort', forwardAbort, { once: true });
        try {
            await BackgroundProcessManager.getInstance().waitForFinish(pid, waitMs, controller.signal);
        } finally {
            taskSignal?.removeEventListener('abort', forwardAbort);
            // 只摘自己的登记：同一工具实例可能并行等待多个 pid
            if (this._pendingWaits.get(key) === entry) this._pendingWaits.delete(key);
        }
        // 任务停止优先按原语义报错；否则才是插队移交（结果文案已由 detach 写好）
        if (taskSignal?.aborted) throw new Error('任务已停止');
        return controller.signal.aborted;
    }

    /**
     * 状态查询沿用 shell 工具同款终端卡片（.terminal-tool）：标题带 PID，
     * 结果输出放在可滚动区域里——否则模型看到的状态与输出在界面上完全不可见。
     *
     * 错误态不在这里处理：BaseTool.renderToolCallOnError 未开启，错误结果由框架的
     * 统一错误卡片渲染（见 ToolCall.render），因此本方法只画正常态。
     */
    async renderToolCall(toolcall: ToolCall): Promise<string | undefined> {
        const pid = toolcall.args_object?.['pid'];
        const kill = isKillRequested(toolcall);
        const showRunningIndicator = toolcall.status === 'running';

        const title = `${escapeHtml(
            kill ? terminalT('checkShellStatus.killTitle') : terminalT('checkShellStatus.name')
        )}${pid === undefined ? '' : ` (PID ${escapeHtml(String(pid))})`}`;

        // 已完成状态从结果首行提取进程状态摘要，卡片收起时也能直接看到结论
        const stateSummary = extractStateSummary(toolcall.result);
        // 查询被插队打断：没有拿到状态，摘要用中断语义色，与「已完成」区分开
        const cancelled = isCancelledQuery(toolcall.result);

        const runningIndicator = showRunningIndicator
            ? `\n            <span class="terminal-tool-running shrink-0" role="img" aria-label="${escapeHtml(terminalT('shell.running'))}"></span>`
            : '';
        const summaryBadge = stateSummary
            ? `\n            <span class="shrink-0 text-[11px] ${cancelled ? 'terminal-tool-state-cancelled' : 'text-gray-400'}">${escapeHtml(stateSummary)}</span>`
            : '';

        // 与 shell 卡片一致：输出剥离 ANSI 后仅做 HTML 转义，避免终端配色与主题背景冲突
        const outputContent = toolcall.result
            ? `
            <div class="px-4 py-2.5">
                <pre class="terminal-tool-output text-gray-600">${escapeHtml(stripAnsi(toolcall.result))}</pre>
            </div>`
            : '';
        const contentBlock = outputContent
            ? `
        <div class="border-t border-gray-200 bg-gray-50/40">
            <div class="max-h-[280px] overflow-y-auto terminal-tool-scroll">${outputContent}
            </div>
        </div>`
            : '';

        return `
    <details data-toolcall-id="${escapeHtml(toolcall.id)}" class="terminal-tool od-card-shadow my-2 rounded-[14px] border border-gray-200 bg-white overflow-hidden" open>
        <summary class="terminal-tool-summary flex items-center gap-2 px-3.5 py-2.5 cursor-pointer select-none hover:bg-gray-50/60 transition-colors duration-150 font-medium">
            <svg class="w-4 h-4 text-gray-400 shrink-0" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24">
                <rect x="3" y="3" width="18" height="18" rx="2"/><path d="M8 9l3 3-3 3"/><line x1="14" y1="15" x2="16" y2="15"/>
            </svg>
            <span class="text-[12px] text-gray-600 font-medium truncate min-w-0 flex-1">${title}</span>${summaryBadge}${runningIndicator}
            <span class="terminal-shell-tag terminal-shell-tag-${escapeHtml(this.shellKind)} shrink-0">${escapeHtml(this.shellKind)}</span>
            ${this.sandboxed ? `<span class="terminal-shell-tag terminal-shell-tag-sandbox shrink-0">${escapeHtml(terminalT('shell.sandboxTag'))}</span>` : ''}
            <svg class="terminal-tool-chevron w-3 h-3 text-gray-400 shrink-0 transition-transform duration-200" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path d="M6 9l6 6 6-6"/>
            </svg>
        </summary>${contentBlock}
    </details>`;
    }

    renderToolCallCli(toolcall: ToolCall, width: number): string[] | undefined {
        const pid = toolcall.args_object?.['pid'];
        const kill = isKillRequested(toolcall);
        const body: string[] = [];

        if (pid) {
            body.push(chalk.blueBright('PID: ') + chalk.white(String(pid)));
        }

        if (toolcall.result) {
            body.push(chalk.dim('─'.repeat(Math.min(40, Math.max(4, width - 8)))));
            const rawLines = toolcall.result.replace(/\r/g, '').split('\n');
            if (rawLines.length > MAX_CLI_OUTPUT_LINES) {
                body.push(
                    chalk.dim.italic(
                        `  ${terminalT('output.linesTruncated', {
                            total: rawLines.length,
                            shown: MAX_CLI_OUTPUT_LINES
                        })}`
                    )
                );
            }
            const displayLines = rawLines.slice(-MAX_CLI_OUTPUT_LINES);
            for (const line of displayLines) {
                const visibleLen = stripAnsi(line).length;
                if (visibleLen > width - 10) {
                    body.push('  ' + chalk.dim(stripAnsi(line).slice(0, width - 10)));
                } else {
                    body.push('  ' + line);
                }
            }
        } else if (toolcall.status === 'running') {
            body.push(chalk.dim(`  ⏳ ${terminalT('checkShellStatus.querying')}`));
        }

        const sandboxTag = this.sandboxed ? ` [${terminalT('shell.sandboxTag')}]` : '';
        return new Card({
            icon: '🔍',
            title: `${terminalT(kill ? 'checkShellStatus.killTitle' : 'checkShellStatus.name')} · ${this.shellKind}${sandboxTag}`,
            // 查询被插队打断：状态是 success（execute 正常返回），但没拿到状态，显示成「完成」会误导
            status: isCancelledQuery(toolcall.result) ? statusDisplay('interrupted') : statusDisplay(toolcall.status),
            body
        }).render(width);
    }
}
