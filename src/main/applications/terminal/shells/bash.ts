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

import { type ChildProcess } from 'node:child_process';
import {
    BaseTool,
    ToolResult,
    type ToolDetachResult,
    type ToolSystemPromptContribution
} from '../../../aikernel/tool.js';
import { ToolCall } from '../../../aikernel/messages.js';
import { z } from 'zod';
import fs from 'node:fs';
import type { TaskState } from '../../../aikernel/states/tasks.js';
import { Setting } from '../../../utils/setting.js';
import { killProcessTree, type ShellProcessDetachHandler } from '../background.js';
import {
    detachShellToolToBackground,
    executeShellCommand,
    renderTerminalToolCall,
    renderTerminalToolCallCli
} from './common.js';
import { createTerminalSystemPromptContribution } from '../prompt.js';

const ExecuteBashArgsSchema = z.object({
    command: z
        .string()
        .min(1, '命令不能为空')
        .describe(
            '要执行的BASH命令。不要用 tail/head 等缓冲类管道截取长输出：输出会等到命令结束才可见；超长输出由宿主自动截断并保存完整日志，直接输出即可'
        ),
    description: z.string().describe('对该命令意图的简短描述（5-15字），用于在界面中展示，如"列出当前目录文件"'),
    workingDirectory: z.string().optional().describe('执行命令的工作目录，如果不指定则使用系统默认目录'),
    timeout: z.number().optional().describe('命令执行超时时间（毫秒），默认 30000ms（30秒）').default(30000)
});

export class ExecuteBashTool extends BaseTool<typeof ExecuteBashArgsSchema> {
    private runningProcesses: Set<ChildProcess> = new Set();
    private _killedByStop = false;
    private _stopPromises: Map<ChildProcess, Promise<void>> = new Map();
    /**
     * 命令执行期间登记的后台化通道（key 为工具调用 id）：插队打断回合时用它们把子进程移交后台。
     * 必须按调用分开登记——同一工具实例可能并行执行多条命令。
     */
    private _detachHandlers: Map<string, ShellProcessDetachHandler> = new Map();

    constructor(
        private readonly shellPath: string,
        private readonly sandboxed = false,
        private readonly deleteToTrash = false
    ) {
        super(
            'executeBash',
            '该工具可以执行Bash终端命令, 并且默认已经将标准错误流和标准输出流合并, 无需额外配置 2>&1。不要用 || true、; true、| head 等兜底后缀或管道吞掉退出码；让命令以真实退出码结束，系统依赖退出码判定命令成败',
            ExecuteBashArgsSchema,
            'tools.executeBash.name',
            { 'zh-CN': '执行 Bash 命令', 'en-US': 'Run Bash Command' }
        );

        this.setUniversalExecutor(this.executeCommand.bind(this));
    }

    getSystemPromptContribution(): ToolSystemPromptContribution {
        return createTerminalSystemPromptContribution({
            kind: 'bash',
            shellPath: this.shellPath,
            sandboxed: this.sandboxed
        });
    }

    async stop(): Promise<void> {
        this._killedByStop = true;
        const processes = Array.from(this.runningProcesses);
        for (const proc of processes) {
            killProcessTree(proc);
        }
        await Promise.all(Array.from(this._stopPromises.values()));
        this._killedByStop = false;
    }

    async detachToBackground(toolCall?: ToolCall): Promise<ToolDetachResult> {
        return detachShellToolToBackground(this._detachHandlers, toolCall);
    }

    async executeCommand(
        args: z.output<typeof ExecuteBashArgsSchema>,
        result: ToolResult,
        taskState?: TaskState,
        toolCall?: ToolCall
    ): Promise<void> {
        const command: string = args.command ?? '';
        if (!command) throw new Error('命令不能为空');
        const workingDirectory: string | undefined = args.workingDirectory;
        const timeout: number = args.timeout ?? 30000;

        let cwd: string | undefined = undefined;
        if (workingDirectory && typeof workingDirectory === 'string' && fs.existsSync(workingDirectory)) {
            cwd = workingDirectory;
        } else if (taskState?.getWorkspace()) {
            cwd = taskState.getWorkspace();
        } else {
            cwd = Setting.getInstance().getEffectiveWorkspace();
        }

        if (!this.shellPath) {
            result.updateResult('错误：未找到 bash 可执行文件。请确保 bash 已安装并位于 PATH 环境变量中。');
            return;
        }

        await executeShellCommand({
            shellPath: this.shellPath,
            shellType: 'bash',
            shellArgs: ['-c', command],
            command,
            cwd,
            timeout,
            result,
            taskState,
            runningProcesses: this.runningProcesses,
            stopPromises: this._stopPromises,
            isKilledByStop: () => this._killedByStop,
            detachHandlers: this._detachHandlers,
            detachKey: toolCall?.id,
            useDynamicSandbox: this.sandboxed,
            sandboxDeleteToTrash: this.sandboxed && this.deleteToTrash,
            toolName: 'executeBash'
        });
    }

    async renderToolCall(toolcall: ToolCall): Promise<string | undefined> {
        return renderTerminalToolCall('bash', toolcall, this.sandboxed);
    }

    renderToolCallCli(toolcall: ToolCall, width: number): string[] | undefined {
        return renderTerminalToolCallCli('bash', toolcall, width, this.sandboxed);
    }
}
