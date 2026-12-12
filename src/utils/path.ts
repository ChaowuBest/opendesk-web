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

import fs from 'node:fs';
import { normalizeVirtualDrivePath } from '../common/utils/path.js';

/**
 * 将路径中的反斜杠统一为正斜杠，并剥离换行符以防注入。
 * picomatch ** 不匹配含 Unicode 行/段分隔符 U+2028/U+2029 的路径，这里一并截断。
 */
export function normalizePath(p: string): string {
    if (!p) return '';
    const newlineIdx = p.search(/[\r\n\u2028\u2029]/);
    if (newlineIdx !== -1) {
        p = p.slice(0, newlineIdx);
    }
    return p.replace(/\\/g, '/');
}

/**
 * 将 MSYS2/Git Bash 风格的路径（如 /c/Projects/...）转换为 Windows 原生路径（如 C:/Projects/...）。
 * 非 Windows 平台原样返回。
 *
 * 实现与正则只在 `common/utils/path.ts` 的 `normalizeVirtualDrivePath` 里维护一份
 * （同时覆盖 WSL 的 /mnt/c/... 与 Dynobox automount 的 /C/... 视图），此处不要另起正则。
 */
export function fromMsysPath(p: string): string {
    return normalizeVirtualDrivePath(p, process.platform === 'win32');
}

/**
 * 将 Windows 原生路径（如 C:\Projects\...）转换为 MSYS2/Git Bash 风格（如 /c/Projects/...）。
 *
 * 供把路径传给 bash 类脚本/命令的场景：GNU tar 等会把 `C:/foo` 中的盘符冒号解析为
 * 「远程主机:文件」（rsh 语法），MSYS 形式可避免该歧义。非 Windows 平台或非盘符
 * 开头（相对路径、UNC \\server\share）的输入原样返回。
 */
export function toMsysPath(p: string): string {
    if (process.platform !== 'win32') return p;
    const forward = p.replace(/\\/g, '/');
    const driveMatch = forward.match(/^([a-zA-Z]):\//);
    if (!driveMatch) return p;
    return `/${driveMatch[1].toLowerCase()}${forward.slice(driveMatch[0].length - 1)}`;
}

/**
 * 获取当前用户的家目录路径。
 * 支持多个平台：
 * - Windows: 优先使用 USERPROFILE，回退到 HOME
 * - macOS/Linux: 使用 HOME 环境变量
 * - OpenHarmony: HOME（runtime 初始化时会写成用户家目录），其次
 *   OPENDESK_HARMONY_USER_HOME_DIR，最后才是沙箱的 USER_DATA_PATH
 *
 * @returns 家目录路径，如果无法确定则返回空字符串
 */
export function getHomePath(): string {
    // OpenHarmony：`~` 必须展开成**用户家目录**（runtime 注入的
    // OPENDESK_HARMONY_USER_HOME_DIR，通常等于 HOME）；USER_DATA_PATH 是应用沙箱
    // 数据目录，只能作为最后的兜底，否则桌面端 `~/Documents/x` 会落到沙箱里。
    if ((process.platform as string) === 'openharmony') {
        return process.env.HOME || process.env.OPENDESK_HARMONY_USER_HOME_DIR || process.env.USER_DATA_PATH || '';
    }

    // Windows 平台
    if (process.platform === 'win32') {
        return process.env.USERPROFILE || process.env.HOME || '';
    }

    // macOS/Linux 等其他平台
    return process.env.HOME || '';
}

/**
 * 展开 POSIX 风格的家目录前缀（~、~/、~\）为实际家目录路径。
 * 仅处理位于路径开头的 ~；~user 形式无法跨平台解析，保持原样。
 * 家目录无法确定时返回原路径，交由调用方按既有逻辑处理。
 */
export function expandTilde(p: string): string {
    if (!p || (p !== '~' && !p.startsWith('~/') && !p.startsWith('~\\'))) return p;
    const home = getHomePath();
    if (!home) return p;
    return home + p.slice(1);
}

/**
 * 清理路径中的不可见 Unicode 字符和前导/尾随空白。
 *
 * 这些不可见字符会导致 path.isAbsolute() 误判绝对路径为相对路径，
 * 进而使 path.resolve(workspace, inputPath) 产生错误的拼接结果。
 *
 * 常见来源：从网页、PDF 等复制粘贴路径时携带的零宽空格、BOM、前导空格等。
 */
export function cleanPathInput(rawPath: string): string {
    if (!rawPath || typeof rawPath !== 'string') return '';

    return rawPath
        .replace(/[\u200B-\u200D\uFEFF\u2060]/g, '') // 零宽字符、BOM、词连接符
        .replace(/\u00AD/g, '') // 软连字符
        .replace(/\p{Cf}/gu, '') // 所有 Unicode Format 类别的控制字符
        .trim();
}

/** 与 `fs.cp` 同名的选项；不传则沿用 Node 自身默认值（force: true、errorOnExist: false、dereference: false）。 */
export interface CopyTreeOptions {
    /** 目标已存在时是否覆盖 */
    force?: boolean;
    /** 目标已存在时是否抛错（`force: false` 时才有意义） */
    errorOnExist?: boolean;
    /** 是否解引用符号链接 */
    dereference?: boolean;
}

/**
 * 递归复制文件或目录树。
 *
 * **必须用它代替同步的 `fs.cpSync` 做递归复制。** 实测（Windows 11 + Node 22 /
 * Electron 39），`cpSync` 递归复制在非 ASCII 路径上有两种失效方式，**源和目标都不能
 * 含非 ASCII 字符**（中文、emoji、拉丁扩展字母都算）：
 *
 * 1. **源路径含非 ASCII：进程直接在原生层终止。** 退出码 `0xC0000409`
 *    （`__fastfail`）或 `0xC0000005`，伴随 libc++ 的
 *    `length_error was thrown in -fno-exceptions mode`，POSIX 侧表现为 SIGSEGV。
 *    这不是 JS 异常，`try/catch` 抓不住，表现为主进程闪退。
 * 2. **目标路径含非 ASCII：静默写到乱码位置。** `cpSync` 正常返回，但内容是落到
 *    按 GBK 误解码出来的路径上（如 `中文目标` → `涓枃鐩爣`），真正的目标目录并不
 *    存在，调用方拿到的是「成功」。比崩溃更隐蔽，排查时优先怀疑这一条。
 *
 * 两种都源于原生层 `CpSyncCheckPaths` 的宽窄字符串转换；异步版本走逐项的 JS 侧实现，
 * 不经过该路径。异步 `cp` 的四种组合（unicode→ascii、ascii→unicode、unicode→unicode、
 * 目标已存在且含同名子目录）均已实测正常，因此本函数同时解决正确性与闪退。
 *
 * 选型的核心是**主进程不冻结**：`cpSync` 复制 2 万文件总耗时约 11s，但其中主进程完全
 * 冻结约 11s（窗口无响应、所有 IPC 停止）；本实现同样的目录最长一次事件循环停顿只有
 * 十几毫秒，代价是总耗时约翻倍（`cp` 逐文件串行 `await`）。这是有意接受的取舍——卡住
 * 界面比慢一点严重得多。
 *
 * 与 `cpSync` 的其余语义差异：目标已存在且 `force` 为 false + `errorOnExist` 为 true
 * 时，`cpSync` 在「顶层目标本身是已存在空目录」时会静默通过，而 `cp` 抛
 * `ERR_FS_CP_EEXIST`。要往已存在的目录里叠加内容，按条目逐个调用本函数（每个条目
 * 的目标此时不存在，等价于 cpSync 的顶层语义），或显式给 `force: true`——注意逐条目
 * 调用并不等于 `cpSync`：子目录层级上若已存在同名空目录，`cp` 仍会抛
 * `ERR_FS_CP_EEXIST`，`cpSync` 则静默通过。`force: true` 的覆盖与合并语义两者一致
 * （目标独有文件保留、同名文件被覆盖），目录复制到已存在文件上两者都抛
 * `ERR_FS_CP_DIR_TO_NON_DIR`。
 */
export async function copyTree(source: string, destination: string, options: CopyTreeOptions = {}): Promise<void> {
    await fs.promises.cp(source, destination, { recursive: true, ...options });
}
