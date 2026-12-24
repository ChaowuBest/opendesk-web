/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

// POSIX 语境下 Windows 盘符路径常被误写为 "/C:/foo/bar"（前导斜杠 + 盘符），
// 该形式在 Windows 上会被解析为"当前盘根目录下的 C: 目录"，导致存在性检查误报。
const DRIVE_ROOT_RE = /^\/([A-Za-z]:)[/\\]/;

/**
 * 规范化 POSIX 风格的 Windows 盘符根路径："/C:/foo" → "C:/foo"（大小写盘符均可）。
 * 其余路径（含常规 POSIX 绝对路径）原样返回；纯字符串处理，无 IO。
 */
export function normalizeDriveRootPath(filePath: string): string {
    return DRIVE_ROOT_RE.test(filePath) ? filePath.slice(1) : filePath;
}

// Windows 上各种"把宿主盘符挂在某个根下"的视图路径，斜杠分隔：
//   Git Bash / MSYS2  "/c/Projects/a.ts"     → "C:/Projects/a.ts"
//   WSL 侧抄出        "/mnt/c/Projects/a.ts" → "C:/Projects/a.ts"
//   Dynobox automount "/C/Projects/a.ts"     → "C:/Projects/a.ts"（沙箱内看到的恒等视图）
// 这些形式在 POSIX 平台都是合法绝对路径（顶层可能真有 /c、/mnt 目录），只有 Windows
// 上才确定是宿主盘符误写，故平台判定由调用方显式传入，避免误伤 POSIX 真实路径。
const VIRTUAL_DRIVE_PATH_RE = /^\/(?:mnt\/)?([A-Za-z])\//;

/**
 * 规范化"虚拟盘符视图"路径为宿主盘符路径："/c/Projects/a.ts"、"/mnt/c/..."、
 * "/C/Projects/a.ts" 均还原为 "C:/Projects/a.ts"。
 * 与上面的 normalizeDriveRootPath 分工：normalizeDriveRootPath 处理误写成 "/C:/foo" 的
 * 盘符根路径（盘符后紧跟冒号），本函数处理盘符被挂在某个根下的视图路径（盘符后紧跟斜杠）。
 * Windows 上这些形式都不是合法宿主路径，直接做存在性校验会按"当前盘根目录下的 c 目录"
 * 解析而误报不存在（模型常从 bash 环境抄来这种写法）。
 * 非 Windows 或不符合该形式（如 "/cygdrive/c/..."、"C:/foo"）时原样返回；纯字符串处理，无 IO。
 */
export function normalizeVirtualDrivePath(filePath: string, isWindows: boolean): string {
    if (!isWindows) return filePath;
    const match = VIRTUAL_DRIVE_PATH_RE.exec(filePath);
    if (!match) return filePath;
    // "/mnt/c/rest" 比 "/c/rest" 多两段前缀，剥掉后再接盘符
    return `${match[1].toUpperCase()}:${filePath.slice(match[0].length - 1)}`;
}

/**
 * 将文件路径统一规范化为正斜杠形式，供渲染层内部比较/拼接使用：
 *  - 去除历史消息遗留的 "/C:/..." 盘符前缀斜杠
 *  - Windows 反斜杠 → 正斜杠（"D:\a\b.ts" → "D:/a/b.ts"）
 * 纯字符串处理，无 IO。
 */
export function normalizeExplorerFilePath(filePath: string): string {
    return normalizeDriveRootPath(filePath).replace(/\\/g, '/');
}

/** 历史记录可能只保存了相对路径。主进程和渲染层使用相同的预览路径和去重键。 */
export function resolveFileReferencePath(
    filePath: string,
    workspace: string,
    isWindows: boolean,
    homePath = ''
): { absolutePath: string; key: string } {
    const normalize = (value: string) => normalizeVirtualDrivePath(normalizeExplorerFilePath(value.trim()), isWindows);
    let value = normalize(filePath);
    if (!value) return { absolutePath: '', key: '' };
    if (homePath && value.startsWith('~/')) value = normalize(homePath).replace(/\/+$/, '') + value.slice(1);
    if (workspace && !/^(?:\/|[A-Za-z]:\/)/.test(value)) {
        value = normalize(workspace).replace(/\/+$/, '') + '/' + value;
    }

    // 盘符、UNC 共享目录和 POSIX 根目录都不能被 .. 消掉。
    const root = /^(?:[A-Za-z]:\/|\/\/[^/]+\/[^/]+\/?|\/)/.exec(value)?.[0] ?? '';
    const parts: string[] = [];
    for (const segment of value.slice(root.length).split('/')) {
        if (!segment || segment === '.') continue;
        if (segment === '..') {
            if (parts.length && parts[parts.length - 1] !== '..') parts.pop();
            else if (!root) parts.push(segment);
        } else {
            parts.push(segment);
        }
    }
    const absolutePath = root + parts.join('/');
    return { absolutePath, key: isWindows ? absolutePath.toLowerCase() : absolutePath };
}

/**
 * 跨平台判定两个文件路径是否指向同一文件。
 * Windows / macOS 默认使用大小写不敏感的文件系统（APFS/NTFS），而对话点击、
 * 工作空间列表等来源的路径大小写可能不一致；直接 === 比较会把同一文件
 * 判为不同，导致树/网格高亮与面包屑选中态失效。统一先规范化分隔符，
 * 再做大小写不敏感的决策（该函数仅用于 UI 展示态匹配，不参与真实 IO）。
 */
export function explorerPathsEqual(a: string, b: string): boolean {
    return normalizeExplorerFilePath(a).toLowerCase() === normalizeExplorerFilePath(b).toLowerCase();
}

/**
 * 跨平台判定 filePath 是否位于 root 目录（或其子目录）之下。
 * 与 explorerPathsEqual 同理：大小写不敏感 + 分隔符归一，避免 Windows 上
 * "位于工作空间内"被误判为"在工作空间外"，导致分级导航退化为单段。
 * 纯字符串处理，无 IO。
 */
export function isPathUnder(filePath: string, root: string): boolean {
    const normalizedFile = normalizeExplorerFilePath(filePath);
    const normalizedRoot = normalizeExplorerFilePath(root);
    if (!normalizedRoot) return true;
    const lowerFile = normalizedFile.toLowerCase();
    const lowerRoot = normalizedRoot.toLowerCase();
    return lowerFile === lowerRoot || lowerFile.startsWith(lowerRoot + '/');
}

/**
 * 返回路径的父目录（正斜杠形式）。根级路径（无分隔符或盘符根）返回自身。
 * 兼容反斜杠输入，统一输出正斜杠，避免旧实现只在 "/" 上切分导致
 * Windows 路径被误当成"无父目录"而返回文件自身。
 */
export function parentDirPath(p: string): string {
    const normalized = p.replace(/\\/g, '/');
    const idx = normalized.lastIndexOf('/');
    if (idx <= 0) return normalized;
    return normalized.slice(0, idx);
}

export interface BreadcrumbSegment {
    name: string;
    dir: string;
}

/**
 * 为文件路径构建分级导航面包屑分段（供编辑器/预览头部展示与点击展开）。
 * 输入兼容正斜杠与 Windows 反斜杠绝对路径；内部统一规范化为正斜杠后，
 * 再按"是否位于 workspaceRoot 下"决定：
 *  - 位于 workspace 下：输出从 workspace 根到文件的完整分级，每段 dir 为
 *    对应目录（最后一段即文件所在目录）；
 *  - 不位于 workspace 下：退化为单段（文件名 + 父目录），保证点击后
 *    展开的是父目录而不是把文件自身当目录去扫描（ENOTDIR 的根因）。
 * 纯字符串处理，无 IO。
 */
export function buildFileBreadcrumbSegments(filePath: string, workspaceRoot: string | null): BreadcrumbSegment[] {
    const file = normalizeExplorerFilePath(filePath);
    const root = workspaceRoot ? normalizeExplorerFilePath(workspaceRoot) : '';

    const segments: BreadcrumbSegment[] = [];
    if (root && isPathUnder(file, root)) {
        const relPath = file.slice(root.length + 1);
        const parts = relPath.split('/');
        let currentDir = root;
        for (let i = 0; i < parts.length; i++) {
            const isLast = i === parts.length - 1;
            if (!isLast) {
                currentDir = currentDir + '/' + parts[i];
                segments.push({ name: parts[i], dir: currentDir });
            } else {
                segments.push({ name: parts[i], dir: currentDir });
            }
        }
    } else {
        segments.push({ name: file.split('/').pop() || file, dir: parentDirPath(file) });
    }
    return segments;
}
