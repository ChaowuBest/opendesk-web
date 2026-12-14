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

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { getLogDirectory, getOpendeskDirectory } from '../../../utils/setting.js';
import type { TaskState } from '../../../aikernel/states/tasks.js';
import { t } from '../locale/index.js';
import { virtualPathToHostPath } from './ask-path.js';
import { createSandboxDecideEndpoint } from './sandbox-decide.js';
import { policyText } from './dynabox-policy.js';
import { serializePolicyForSandbox } from './policy-guard.js';
import { normalizeTrashExcludeDirs } from './trash-exclude.js';
import { sandboxUnavailableError } from './sandbox-errors.js';

export interface DynamicSandboxLaunch {
    file: string;
    args: string[];
    cwd?: string;
    /** 附加环境变量（与继承环境合并） */
    env?: Record<string, string>;
    /** macOS watchdog 依赖独立进程组（POSIX setpgid）时置 true */
    detached?: boolean;
    attach: (process: ChildProcess) => void;
    cleanup: () => Promise<void>;
}

/**
 * 解析 Windows 沙箱可执行文件。运行与可用性探测（设置页是否暴露沙箱开关）共用
 * 这一份解析，保证"能看到开关"与"能真正拉起沙箱"一致。
 */
export function resolveWindowsSandboxExecutable(): string | null {
    if (process.platform !== 'win32') return null;
    const electronProcess = process as NodeJS.Process & {
        defaultApp?: boolean;
        resourcesPath?: string;
    };
    const executable =
        electronProcess.defaultApp === true
            ? path.join(process.env.INIT_CWD || process.cwd(), 'native', 'windows', 'sandbox', 'runtime', 'sandbox.exe')
            : path.join(electronProcess.resourcesPath || '', 'sandbox', 'sandbox.exe');
    return fs.existsSync(executable) ? executable : null;
}

/**
 * Map a host drive path to the stable root-relative path exposed by --automount.
 *
 * 反向映射（沙箱内视图 "/C/foo" 还原为宿主 "C:/foo"）见 common/utils/path.ts 的
 * `normalizeVirtualDrivePath`，两者互为逆运算：改分隔符、盘符大小写或挂载段格式时
 * 必须两处同步，否则产物路径会在「模型看到」与「点击打开」之间对不上。
 */
export function mapHostPathToSandboxRoot(value: string): string | null {
    const normalized = path.win32.normalize(value.replace(/\//g, '\\'));
    const drivePath = /^([A-Za-z]):\\(.*)$/.exec(normalized);
    if (!drivePath) return null;
    const suffix = drivePath[2].replace(/\\/g, '/');
    return `/${drivePath[1].toUpperCase()}/${suffix}`;
}

/**
 * 校验并映射任务工作目录。Detours 实现子进程直接使用宿主真实路径：cwd 无需
 * 经命令注入（Set-Location/cd），由宿主 spawn 的 cwd 原样继承（子进程即宿主
 * 进程视图）。此处只做可映射性校验（要求盘符绝对路径），不修改 shell 参数。
 * 支持 PowerShell / pwsh（Windows 上 Git Bash 等 cygwin shell 不提供沙箱变体，
 * 与 detours hook 不兼容，见 scan.ts）。
 */
export function withSandboxWorkingDirectory(shellPath: string, shellArgs: string[], cwd?: string): string[] {
    const childArgs = shellArgs.slice();
    if (!cwd) return childArgs;
    if (!mapHostPathToSandboxRoot(cwd)) {
        throw new Error(t('sandbox.cwdUnsupported', { path: cwd }));
    }
    return childArgs;
}

function quoteWindowsArgument(value: string): string {
    if (value && !/[\s"]/.test(value)) return value;
    return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

export function sandboxRunArgs(options: {
    policyPath: string;
    endpoint: string;
    logPath: string;
    deleteToTrash?: boolean;
    /** 任务级统一回收站目录（<opendesk>/trash/<taskId>），每次拉起都传入 */
    trashDir?: string;
    /** 删除分流排除清单（--trash-exclude 可重复）：命中目录前缀真删不入站 */
    trashExcludeDirs?: string[];
    childCommand: string;
    envExtra?: Record<string, string>;
}): string[] {
    return [
        'run',
        '--automount',
        // 开启后沙箱内的直接删除送 OpenDesk 统一回收站（--trash-dir）；必须位于
        // -- 分隔符之前。本沙箱实例运行期间新建的文件由原生侧跟踪，删除时直接
        // 清除不进回收站，无需宿主传参
        ...(options.deleteToTrash ? ['--del-to-trash'] : []),
        // 任务级回收站目录无论删除开关与否都传入（值由宿主统一构建），原生层
        // 仅在 --del-to-trash 启用时使用
        ...(options.trashDir ? ['--trash-dir', options.trashDir] : []),
        // 排除清单：命中目录前缀的删除真删不入站（构建零时产物零噪音）；
        // 非绝对路径在下发前过滤，避免死条目占用原生层清单
        ...normalizeTrashExcludeDirs(options.trashExcludeDirs).flatMap((dir) => ['--trash-exclude', dir]),
        '--policy',
        options.policyPath,
        '--upstream',
        options.endpoint,
        '--log-file',
        options.logPath,
        // 工具链缓存重定向（npm_config_cache 等指向宿主持久目录，跨实例复用）；
        // --env 可重复，每个 NAME=VALUE 一个
        ...Object.entries(options.envExtra ?? {}).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
        '--',
        options.childCommand
    ];
}

export function sandboxToolCacheEnv(userProfile?: string): Record<string, string> {
    if (!userProfile) return {};
    const cacheRoot = `${userProfile.replace(/\\/g, '/')}/.cache/opendesk-sandbox`;
    return {
        npm_config_cache: `${cacheRoot}/npm`,
        PYTHONPYCACHEPREFIX: `${cacheRoot}/pycache`
    };
}

export async function prepareDynamicSandbox(options: {
    shellPath: string;
    shellArgs: string[];
    command: string;
    cwd?: string;
    taskState?: TaskState;
    /** 发起本次命令的工具名（弹窗展示来源，如 executePwsh） */
    toolName?: string;
    deleteToTrash?: boolean;
    /** 任务级统一回收站目录（<opendesk>/trash/<taskId>） */
    trashDir?: string;
    /** 删除分流排除清单（已知临时目录由宿主传入） */
    trashExcludeDirs?: string[];
    /**
     * 沙箱触发权限管控、弹窗等待用户决策时的回调：
     * waiting=true 表示开始等待（宿主应暂停工具超时计时），
     * waiting=false 表示决策已返回（批准或拒绝，恢复计时）。
     */
    onPermissionWaitChange?: (waiting: boolean) => void;
}): Promise<DynamicSandboxLaunch | null> {
    if (process.platform !== 'win32') return null;
    // Windows 上只有 PowerShell（powershell/pwsh）进入动态沙箱：cygwin（Git Bash）
    // 与 detours hook 不兼容（注入后 fork 挂死且基本文件操作异常），bash/zsh 只
    // 作为普通 shell 使用（scan.ts 不为其注册沙箱变体）。

    const executable = resolveWindowsSandboxExecutable();
    if (!executable) throw sandboxUnavailableError(t('sandbox.executableMissing'));
    // 校验并映射工作目录必须先于任何宿主侧资源（授权端点、策略文件）的分配，
    // 否则不可映射的 cwd（UNC/相对路径）抛错时会泄漏已监听的服务器与临时文件。
    const childArgs = withSandboxWorkingDirectory(options.shellPath, options.shellArgs, options.cwd);
    const configDirectory = getOpendeskDirectory();
    fs.mkdirSync(configDirectory, { recursive: true });
    const runId = `dynamic-sandbox-${crypto.randomUUID()}`;
    const policyPath = path.join(configDirectory, `${runId}.toml`);
    const logDirectory = path.join(getLogDirectory(), 'sandbox');
    fs.mkdirSync(logDirectory, { recursive: true });
    const logPath = path.join(logDirectory, `${runId}.log`);
    const decide = await createSandboxDecideEndpoint({
        taskState: options.taskState,
        onPermissionWaitChange: options.onPermissionWaitChange,
        pathMapper: virtualPathToHostPath,
        caseInsensitivePathKey: true,
        invocation: { toolName: options.toolName, command: options.command }
    });
    let cleanupPromise: Promise<void> | undefined;
    const cleanup = (): Promise<void> => {
        if (!cleanupPromise) {
            cleanupPromise = (async () => {
                await decide.cleanup();
                fs.rmSync(policyPath, { force: true });
            })();
        }
        return cleanupPromise;
    };
    try {
        fs.writeFileSync(
            policyPath,
            serializePolicyForSandbox(
                policyText(
                    decide.endpoint,
                    decide.token,
                    options.taskState?.harnessContext.permission?.getRules?.(),
                    process.env.USERPROFILE,
                    getOpendeskDirectory()
                ),
                // Windows 虚路径以 /<盘符>/ 开头；keepPrefixes 未命中时按"非用户目录"
                // 处理（系统读块），仍可被裁剪
                { keepPrefixes: options.cwd ? [mapHostPathToSandboxRoot(options.cwd) ?? ''] : [] }
            ),
            'utf8'
        );
        // 策略文件含 ask token：收紧权限（Windows 上为继承 ACL，chmod 为无害对齐）
        fs.chmodSync(policyPath, 0o600);
    } catch (error) {
        await cleanup();
        throw error;
    }

    // 工具链缓存重定向到宿主持久目录（~/.cache/opendesk-sandbox/...）。Python
    // 字节码必须走专用目录，策略不再放行任意路径下的 __pycache__ 写入。
    const envExtra = sandboxToolCacheEnv(process.env.USERPROFILE);

    const childCommand = [options.shellPath, ...childArgs].map(quoteWindowsArgument).join(' ');
    return {
        file: executable,
        args: sandboxRunArgs({
            policyPath,
            endpoint: decide.endpoint,
            logPath,
            deleteToTrash: options.deleteToTrash,
            trashDir: options.trashDir,
            trashExcludeDirs: options.trashExcludeDirs,
            childCommand,
            envExtra
        }),
        cwd: options.cwd,
        attach: (proc) => {
            const finish = () => {
                void cleanup().catch(() => undefined);
            };
            proc.once('exit', finish);
            proc.once('close', finish);
            proc.once('error', finish);
        },
        cleanup
    };
}

// 兼容导出：策略生成函数迁至 dynabox-policy.ts（保持既有调用方/测试的 import 有效）
export {
    expandPermissionPattern,
    hostPatternToVirtual,
    permissionRulesForSandbox,
    policyText
} from './dynabox-policy.js';
