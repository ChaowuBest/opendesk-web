/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import { type AutocompleteItem } from '@earendil-works/pi-tui';
import { spawnSync, spawn, type ChildProcess } from 'child_process';
import chalk from 'chalk';
import process from 'process';
import path from 'path';
import fs from 'fs';
import { t } from '../../../locale/index.js';
import { findExecutableInPath } from '../../utils/shellExec.js';

// ── Shell 检测 ──────────────────────────────────────────────────────────

function detectShell(): { shell: string; args: string[] } {
    if (process.platform === 'win32') {
        const bashPath = findExecutableInPath('bash');
        if (bashPath) return { shell: bashPath, args: ['-c'] };
        const psPath = findExecutableInPath('powershell') || findExecutableInPath('pwsh');
        if (psPath) return { shell: psPath, args: ['-Command'] };
        return { shell: 'powershell.exe', args: ['-Command'] };
    }
    for (const bin of ['bash', 'sh']) {
        const p = findExecutableInPath(bin);
        if (p) return { shell: p, args: ['-c'] };
    }
    return { shell: '/bin/sh', args: ['-c'] };
}

let _cachedShell: { shell: string; args: string[] } | undefined;

export function getShell() {
    if (!_cachedShell) _cachedShell = detectShell();
    return _cachedShell;
}

export function isBashLikeShell(): boolean {
    const { shell } = getShell();
    return /zsh|bash|sh$/.test(shell);
}

/**
 * 将 Windows 路径转为适合在 bash-like shell 中 cd 使用的形式。
 *
 * Git Bash (MSYS2) 不认识 `C:\foo\bar` 这种格式，需要转成 `/c/foo/bar`。
 * 路径中可能有空格所以还要加引号。
 *
 * 对于 PowerShell / cmd 等非 bash 场景，只需要用引号包裹即可。
 */
export function shellQuoteCwd(cwd: string): string {
    const { shell } = getShell();
    const bashLike = /zsh|bash|sh$/.test(shell);

    if (process.platform === 'win32' && bashLike) {
        // Windows + bash-like shell (Git Bash / MSYS2):
        // Convert  C:\Users\foo  →  /c/Users/foo
        let converted = cwd.replace(/\\/g, '/');
        const driveMatch = converted.match(/^([a-zA-Z]):\//);
        if (driveMatch) {
            converted = '/' + driveMatch[1].toLowerCase() + converted.slice(2);
        }
        return `'${converted}'`;
    }

    if (!bashLike) {
        // PowerShell: use double quotes, escape internal double-quotes
        return `"${cwd.replace(/"/g, '`"')}"`;
    }

    // Unix bash/zsh: single-quote is safest (handles spaces, parens, etc.)
    return `'${cwd.replace(/'/g, "'\\''")}'`;
}

// ── Shell 命令补全 ──────────────────────────────────────────────────────

const SHELL_COMPLETION_MAX = 30;
const _shellCompletionCache: Map<string, { items: AutocompleteItem[]; ts: number }> = new Map();
const SHELL_CACHE_TTL = 30_000;

export function getShellCompletions(inputCmd: string, cwd: string): AutocompleteItem[] {
    const trimmed = inputCmd.trim();
    if (trimmed.length === 0) return [];

    const cacheKey = `${cwd}::${trimmed}`;
    const cached = _shellCompletionCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < SHELL_CACHE_TTL) return cached.items;

    const { shell, args } = getShell();
    const bashLike = /zsh|bash|sh$/.test(shell);

    let completions: string[] = [];

    if (bashLike) {
        const tokens = trimmed.split(/\s+/);
        const isFirstToken = tokens.length <= 1;
        const lastToken = tokens[tokens.length - 1] || '';

        if (isFirstToken) {
            const result = spawnSync(shell, [...args, `compgen -c -- '${lastToken.replace(/'/g, "'\\''")}'`], {
                cwd,
                encoding: 'utf-8',
                timeout: 3000,
                stdio: ['pipe', 'pipe', 'pipe']
            });
            if (result.status === 0 && result.stdout) {
                completions = result.stdout.trim().split('\n').filter(Boolean);
            }
        } else {
            const result = spawnSync(shell, [...args, `compgen -f -- '${lastToken.replace(/'/g, "'\\''")}'`], {
                cwd,
                encoding: 'utf-8',
                timeout: 3000,
                stdio: ['pipe', 'pipe', 'pipe']
            });
            if (result.status === 0 && result.stdout) {
                completions = result.stdout.trim().split('\n').filter(Boolean);
            }
        }
    } else {
        const tokens = trimmed.split(/\s+/);
        const isFirstToken = tokens.length <= 1;
        const lastToken = tokens[tokens.length - 1] || '';

        if (isFirstToken && lastToken.length > 0) {
            const psCmd = `(Get-Command '${lastToken}*' -ErrorAction SilentlyContinue | Select-Object -First ${SHELL_COMPLETION_MAX} -ExpandProperty Name) -join "\\n"`;
            const result = spawnSync(shell, [...args, psCmd], {
                cwd,
                encoding: 'utf-8',
                timeout: 5000,
                stdio: ['pipe', 'pipe', 'pipe']
            });
            if (result.status === 0 && result.stdout) {
                completions = result.stdout.trim().split(/\r?\n/).filter(Boolean);
            }
        } else if (!isFirstToken) {
            try {
                const dir =
                    lastToken.includes('/') || lastToken.includes('\\')
                        ? path.resolve(cwd, path.dirname(lastToken))
                        : cwd;
                const prefix =
                    lastToken.includes('/') || lastToken.includes('\\') ? path.basename(lastToken) : lastToken;
                const entries = fs.readdirSync(dir, { withFileTypes: true });
                for (const entry of entries) {
                    if (entry.name.toLowerCase().startsWith(prefix.toLowerCase())) {
                        completions.push(entry.name + (entry.isDirectory() ? '/' : ''));
                    }
                }
            } catch {
                /* ignore */
            }
        }
    }

    const seen = new Set<string>();
    const items: AutocompleteItem[] = [];
    for (const c of completions) {
        if (seen.has(c)) continue;
        seen.add(c);
        items.push({ value: c, label: c });
        if (items.length >= SHELL_COMPLETION_MAX) break;
    }

    _shellCompletionCache.set(cacheKey, { items, ts: Date.now() });
    if (_shellCompletionCache.size > 200) {
        const first = _shellCompletionCache.keys().next().value;
        if (first) _shellCompletionCache.delete(first);
    }

    return items;
}

// ── ANSI 转义序列清理 ───────────────────────────────────────────────────

/** SGR（Select Graphic Rendition）序列：结束字节为 'm' 的 CSI，即颜色/样式码 */
const SGR_SEQUENCE = /\x1b\[[0-?]*[ -/]*m/g;

/** 去掉文本里的 SGR 颜色/样式码，保留其余内容 */
function stripSgr(text: string): string {
    return text.replace(SGR_SEQUENCE, '');
}

/**
 * 清理 ANSI 转义序列，只保留 SGR（Select Graphic Rendition）颜色/样式代码。
 *
 * 原因：curl、git 等命令的 --help 输出包含非 SGR 控制序列，如：
 * - \x1b[K  清除到行尾（被当作文本显示导致空白）
 * - \r     回车符（导致覆盖问题）
 * - \x1b[J 清屏等
 *
 * 这些序列被 pi-tui 当作文本显示，导致渲染异常。
 * 本函数移除这些控制序列，只保留颜色代码以保持可读性。
 */
export function sanitizeAnsiForTui(text: string): string {
    // 匹配 ANSI C0 控制字符（C0 control characters）
    // 包括 \r, \n, \t, \x00-\x1f (除了 \n, \t), \x7f (DEL)
    // 但保留换行符 \n 和水平制表符 \t
    let result = text;

    // 处理 \r 回车符：转换为换行（保留内容）或移除（避免覆盖）
    // curl --help 等命令用 \r 来在同一行覆盖输出，保留 \r 会导致覆盖问题
    // 转为 \n 更安全
    result = result.replace(/\r\n?/g, '\n');

    // 移除非 SGR 的 ANSI 转义序列
    // SGR 序列格式: \x1b[...m
    // 匹配: \x1b[...m 但排除 SGR (Select Graphic Rendition)
    // SGR 参数范围: 0-9, 10-29, 30-39, 40-49, 50-69, 70-79, 80-87, 88-89, 90-97, 100-107, 108-109, 110-112, 113-115, 116-119, 120-122, 123-129, 130-135, 137-138, 139, 148-149, 151-153, 154-155, 156, 157-159, 160-255
    // 简化的 SGR 匹配: \x1b\[[\d;]+m 其中参数为数字，可包含分号
    // 非 SGR: 光标移动 \x1b[H \x1b[{row};{col}H \x1b[{n}A/B/C/D \x1b[{n}E/F/G \x1b[6n 等
    //       清屏 \x1b[J \x1b[2J \x1b[3J 等
    //       擦除 \x1b[K \x1b[0K 等
    //       保存/恢复光标位置 \x1b[s \x1b[u \x1b7 \x1b8
    //       模式设置 \x1b[?{n}h \x1b[?{n}l 等

    // 移除 CSI 序列，只保留 SGR（结束字节为 'm' 的 CSI）
    // CSI 通用格式: \x1b[ 参数字节(0x30-0x3F) 中间字节(0x20-0x2F) 结束字节(0x40-0x7E)
    // 必须用通用形态匹配，否则覆盖不到两类合法形式：
    // - 私有 CSI（\x1b[?25l / \x1b[?1049h）参数以 '?' 开头，此前 '?' 不在字符类里，ESC 被删后残留 "[?25l" 裸文本；
    // - 冒号子参数 SGR（\x1b[38:2::255:0:0m，ITU T.416）参数含 ':'，此前同样匹配不到。
    // 结束字节为 'm' 的保留，其余整段删除。
    result = result.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, (seq) => (seq.endsWith('m') ? seq : ''));

    // 移除 OSC (Operating System Command) 序列: \x1b]...\x07 或 \x1b]...\x1b\\
    result = result.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');

    // 移除其他 escape 序列
    // \x1b( 字符集设置
    result = result.replace(/\x1b\([A-Z0-9`#%()*+-./<=>]/g, '');

    // 移除 DEC 保存/恢复光标位置的 \x1b7 / \x1b8（ESC 后跟单个数字，不是 CSI）。
    // 只精确匹配这两种：若按通用形态 \x1b + 终结符 处理，会把孤立 ESC 后面的普通字符
    // 一并吃掉（如 a\x1bb 会变成 a），宁可留下极少数未知转义，也不误删用户内容。
    result = result.replace(/\x1b[78]/g, '');

    // 移除剩下的孤立 \x1b（保留 SGR 序列的起始转义，否则上面保留下来的颜色码会被再次抹掉）
    result = result.replace(/\x1b(?!\[[0-?]*[ -/]*m)/g, '');

    // 折叠连续的空行（超过2个空行合并为2个）
    result = result.replace(/\n{3,}/g, '\n\n');

    return result;
}

/**
 * 从清洗后的 stdout 末尾解析 pwd 打印的工作目录，并返回去掉 pwd 行后的展示输出。
 *
 * 原因：命令输出可能不以换行结尾、且末尾带 SGR（如 `!printf '\033[0m'`），此时 pwd 的结果
 * 会紧贴在它后面，得到 `\x1b[0m<path>` 这样的一行。判定绝对路径前必须先剥离 SGR，
 * 否则 `path.isAbsolute()` 会失败，导致 cwd 不更新、并且绝对路径残留在面板上。
 *
 * 只剥离 SGR 即可还原纯文本：入参来自 sanitizeAnsiForTui，非 SGR 的控制序列都已被它删除，
 * 会保留到这里的转义序列只有 SGR 一种。
 */
export function resolveTrailingCwd(cleanedStdout: string, isWin: boolean): { displayOutput: string; cwd?: string } {
    const lines = cleanedStdout.trimEnd().split('\n');
    let lastLine = stripSgr(lines[lines.length - 1].trim());
    if (isWin) {
        const msysMatch = lastLine.match(/^\/([a-zA-Z])\/(.*)/);
        if (msysMatch) {
            lastLine = msysMatch[1].toUpperCase() + ':\\' + msysMatch[2].replace(/\//g, '\\');
        }
    }
    const resolvedNew = path.resolve(lastLine);
    if (lastLine && path.isAbsolute(lastLine) && fs.existsSync(resolvedNew)) {
        return { displayOutput: lines.slice(0, -1).join('\n'), cwd: resolvedNew };
    }
    return { displayOutput: cleanedStdout };
}

// ── Shell 命令执行 ──────────────────────────────────────────────────────

/**
 * 把 stderr 统一染成红色，与 stdout 区分。
 *
 * 先剥离 stderr 自带的 SGR：内嵌的 reset（\x1b[0m / \x1b[39m）会提前结束外层的红色，
 * 导致 stderr 只有前半段是红的。没有实际内容时返回空串，避免输出一段空的红字。
 */
export function formatStderr(text: string): string {
    const plain = stripSgr(text);
    return plain ? chalk.red(plain) : '';
}

/**
 * 组装最终写入内联面板的输出：stdout + 已染红的 stderr + cwd 变化提示。
 *
 * 判断 stdout 是否有内容时先剥离 SGR：命令只输出了一段颜色码时（如 `!printf '\033[0m\n'`），
 * 它会被 resolveTrailingCwd 留在 displayOutput 里，而 trimEnd() 去不掉转义序列，
 * 不剥离就会被误判成有内容，在面板上留下一行空行而不是「无输出」提示。
 */
export function buildFinalOutput(displayOutput: string, stderrFormatted: string, cwdChangedMsg: string): string {
    const combined = displayOutput + stderrFormatted;
    const parts: string[] = [];
    if (stripSgr(combined).trim()) parts.push(combined.trimEnd());
    if (cwdChangedMsg) parts.push(cwdChangedMsg);
    return parts.length > 0 ? parts.join('\n') : chalk.dim(t('shell.no.output'));
}

export interface ShellExecCallbacks {
    onHint: (text: string) => void;
    onResult: (header: string, output: string) => void;
    onError: (header: string, output: string) => void;
    onCwdChanged: (newCwd: string) => void;
    requestRender: () => void;
}

let _runningShellProcess: ChildProcess | undefined;

export function killRunningShell() {
    if (_runningShellProcess) {
        try {
            _runningShellProcess.kill();
        } catch {
            /* ignore */
        }
        _runningShellProcess = undefined;
    }
}

export function hasRunningShell(): boolean {
    return _runningShellProcess !== undefined;
}

export function executeShellCommand(cmd: string, cwd: string, callbacks: ShellExecCallbacks) {
    killRunningShell();

    const { shell, args } = getShell();
    const isWin = process.platform === 'win32';
    const bashLike = isBashLikeShell();

    // bash-like (Git Bash / MSYS2): use && separator, pwd -W on Windows
    // PowerShell: use ; separator, plain pwd (alias for Get-Location)
    const separator = bashLike ? '&&' : ';';
    const pwdCmd = bashLike && isWin ? 'pwd -W' : 'pwd';
    const quotedCwd = shellQuoteCwd(cwd);
    let wrappedCmd = `cd ${quotedCwd} ${separator} ${cmd} ${separator} ${pwdCmd}`;

    // Windows PowerShell 默认输出编码为系统 ANSI 代码页（中文环境为 GBK），
    // 而 Node.js spawn pipe 默认按 UTF-8 解码，导致中文错误信息乱码。
    // 强制 PowerShell 将输出编码切换为 UTF-8。
    if (isWin && !bashLike) {
        wrappedCmd = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${wrappedCmd}`;
    }

    const child = spawn(shell, [...args, wrappedCmd], {
        env: { ...process.env },
        stdio: ['pipe', 'pipe', 'pipe']
    });
    _runningShellProcess = child;

    child.stdin?.end();

    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (data: Buffer) => {
        stdout += data.toString();
    });
    child.stderr?.on('data', (data: Buffer) => {
        stderr += data.toString();
    });

    child.on('close', (code) => {
        if (_runningShellProcess === child) {
            _runningShellProcess = undefined;
        }

        const exitLabel = code === 0 ? chalk.green(`exit: ${code}`) : chalk.red(`exit: ${code ?? '?'}`);
        const header = `${chalk.cyan('$')} ${chalk.bold(cmd)}  ${exitLabel}`;

        // 清理 ANSI 控制序列，只保留颜色代码
        const cleanedStdout = sanitizeAnsiForTui(stdout);
        const cleanedStderr = sanitizeAnsiForTui(stderr);

        let displayOutput = cleanedStdout;
        let cwdChangedMsg = '';

        if (code === 0 && cleanedStdout.trim()) {
            const { displayOutput: output, cwd: newCwd } = resolveTrailingCwd(cleanedStdout, isWin);
            displayOutput = output;
            if (newCwd) {
                const oldCwd = path.resolve(cwd);
                const cwdChanged = isWin ? newCwd.toLowerCase() !== oldCwd.toLowerCase() : newCwd !== oldCwd;
                if (cwdChanged) {
                    callbacks.onCwdChanged(newCwd);
                    cwdChangedMsg = chalk.yellow(t('shell.cwd.changed', { oldCwd, newCwd }));
                }
            }
        }

        const finalOutput = buildFinalOutput(displayOutput, formatStderr(cleanedStderr), cwdChangedMsg);

        callbacks.onResult(header, finalOutput);
        callbacks.requestRender();
    });

    child.on('error', (err) => {
        if (_runningShellProcess === child) {
            _runningShellProcess = undefined;
        }
        const header = `${chalk.cyan('$')} ${chalk.bold(cmd)}  ${chalk.red('error')}`;
        callbacks.onError(header, chalk.red(t('shell.exec.failed', { error: err.message })));
        callbacks.requestRender();
    });
}
