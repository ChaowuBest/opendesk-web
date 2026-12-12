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

import path from 'path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { escapeHtml } from '../../common/utils/escape.js';
import { normalizeDriveRootPath, normalizeVirtualDrivePath } from '../../common/utils/path.js';
import { fileUrlToFilePath } from '../../common/file-url.js';
import type { MarkedExtension, Tokens } from 'marked';

// ── Workspace context ──────────────────────────────────────────────

// 渲染上下文优先走 AsyncLocalStorage：任务渲染链路里存在大量 await 切换，
// 模块级全局变量会被并发任务（或嵌套的带外渲染）互相覆盖；ALS 把 workspace
// 绑定在各自的异步调用链上，天然隔离。全局变量仅供测试或同步调用兜底。
const renderWorkspaceStorage = new AsyncLocalStorage<string | null>();

let _renderWorkspace: string | null = null;

export function setRenderWorkspace(ws: string | null): void {
    _renderWorkspace = ws;
}

export function getRenderWorkspace(): string | null {
    const store = renderWorkspaceStorage.getStore();
    return store !== undefined ? store : _renderWorkspace;
}

/**
 * 在指定的渲染 workspace 上下文中执行回调（可为异步）。
 * 回调整个异步链路内的 marked 渲染都会以该 workspace 解析 file pill 相对路径。
 */
export function runWithRenderWorkspace<T>(ws: string | null, fn: () => T): T {
    return renderWorkspaceStorage.run(ws, fn);
}

// ── File path resolution ───────────────────────────────────────────

// URL scheme 至少 2 个字符（ws:、https:），单字母盘符（C:）不属于 scheme。
const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]+:/i;

/**
 * 将候选路径解析为绝对路径（相对路径基于当前渲染 workspace）。
 * 仅做纯字符串处理，不做文件存在性检查 —— 渲染路径必须零 IO，
 * "看似路径实则不存在"的误报由前端点击时验证并提示。
 */
export function resolveFilePath(rawPath: string): string | null {
    if (!rawPath || URL_SCHEME_RE.test(rawPath) || rawPath.startsWith('#')) {
        return null;
    }

    // Git Bash / MSYS 风格盘符路径（"/c/Projects/x.ts"）、WSL 侧抄出的 "/mnt/c/..."、
    // 以及 Dynobox automount 视图 "/C/Users/..." 在 Windows 上都不是合法宿主路径，
    // 直接落进 pill 会让点击时的存在性校验按"当前盘根目录下的 c 目录"解析而误报
    // 「文件不存在」——模型常从 bash 环境抄来这种写法，渲染期先还原为宿主盘符路径。
    rawPath = normalizeVirtualDrivePath(rawPath, process.platform === 'win32');

    // 含省略号（…）的是缩写展示路径（如 `…\agent.ts`、`src/…/utils.ts`）：
    // 模型在正文中常用它指代过长路径，永远无法真实打开，不能渲染为 pill。
    if (rawPath.includes('…')) {
        return null;
    }

    // POSIX 语境下误写的 "/C:/foo"（前导斜杠 + 盘符）先规范化为 "C:/foo"，
    // 否则 Windows 存在性检查会把它解析为"当前盘根目录下的 C: 目录"而误报。
    // 规范化命中的路径本身就是绝对路径形式，直接返回（POSIX 平台的 isAbsolute 不识别盘符）。
    const candidate = normalizeDriveRootPath(rawPath);
    if (candidate !== rawPath || path.isAbsolute(candidate)) {
        return candidate;
    }
    const workspace = getRenderWorkspace();
    if (workspace) {
        return path.resolve(workspace, candidate);
    }
    return path.resolve(candidate);
}

// ── Pill HTML ──────────────────────────────────────────────────────

const SKILL_SCHEME = 'opendesk-skill:';

const SKILL_ICON_SVG =
    '<svg class="od-skill-pill-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0-1.3-1.3L12 3Z"/><path d="M5 3v4M19 17v4M3 5h4M17 19h4"/></svg>';

function buildSkillPillHTML(bundleName: string, skillName: string, label: string): string {
    return `<button type="button" class="od-skill-pill" data-skill-bundle="${escapeHtml(bundleName)}" data-skill-name="${escapeHtml(skillName)}">${SKILL_ICON_SVG}<span class="od-skill-pill-name">${escapeHtml(label)}</span></button>`;
}

const FILE_ICON_SVG =
    '<svg class="od-file-pill-icon" width="13" height="13" viewBox="0 0 16 16" fill="none">' +
    '<path d="M4 1.5h5.5L13 5v9a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5V2a.5.5 0 0 1 .5-.5z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>' +
    '<path d="M9 1.5V5h4" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>' +
    '</svg>';

const TYPE_MAP: Record<string, string> = {
    // 代码类
    ts: 'code',
    tsx: 'code',
    js: 'code',
    jsx: 'code',
    mjs: 'code',
    cjs: 'code',
    css: 'code',
    scss: 'code',
    sass: 'code',
    less: 'code',
    go: 'code',
    rs: 'code',
    py: 'code',
    rb: 'code',
    java: 'code',
    kt: 'code',
    swift: 'code',
    c: 'code',
    h: 'code',
    cpp: 'code',
    hpp: 'code',
    cs: 'code',
    php: 'code',
    vue: 'code',
    svelte: 'code',
    sh: 'code',
    bash: 'code',
    // 文档类
    doc: 'doc',
    docx: 'doc',
    ppt: 'doc',
    pptx: 'doc',
    xls: 'doc',
    xlsx: 'doc',
    pdf: 'doc',
    key: 'doc',
    numbers: 'doc',
    pages: 'doc',
    // 文本/数据类
    md: 'text',
    markdown: 'text',
    txt: 'text',
    rtf: 'text',
    json: 'text',
    jsonc: 'text',
    xml: 'text',
    yaml: 'text',
    yml: 'text',
    toml: 'text',
    csv: 'text',
    ini: 'text',
    conf: 'text',
    log: 'text'
};

function getFileType(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase().slice(1);
    return TYPE_MAP[ext] ?? 'default';
}

function buildPillHTML(
    filePath: string,
    label: string,
    line: number | null = null,
    lineEnd: number | null = null
): string {
    const lineAttr = line != null && line > 0 ? ` data-preview-line="${line}"` : '';
    let lineSpan = '';
    if (line != null && line > 0) {
        // 区间必须递增：锚点解析已校验，但 label 补全出的结束行（如 [f.ts:12-5](p#L12)）可能不合法，回退为单行
        const rangeText = lineEnd != null && lineEnd > line ? `-${lineEnd}` : '';
        lineSpan = `<span class="od-file-pill-line">:${line}${rangeText}</span>`;
    }
    return (
        `<button type="button" class="od-file-pill" data-type="${getFileType(filePath)}" data-open-preview="${escapeHtml(filePath)}"${lineAttr} title="${escapeHtml(filePath)}">` +
        `${FILE_ICON_SVG}<span class="od-file-pill-name">${escapeHtml(label)}</span>${lineSpan}</button>`
    );
}

// ── File path + line reference parsing ───────────────────────────────

// 匹配文件路径末尾的行号引用，如 "/path/to/file.ts:134" 或 "/path/to/file.ts:12:8"
// 使用非贪婪匹配，避免 "file.ts:12:8" 中贪婪 (.+) 把 ":12" 误并入文件路径
const FILE_LINE_REF_RE = /^(.+?):(\d+)(?::(\d+))?$/;

/**
 * 解析可能携带行号（及可选列号）的文件引用。
 * 若末尾为 ":<line>" 或 ":<line>:<column>" 则剥离，否则原样返回。
 */
export function parseFileReference(rawPath: string): { filePath: string; line: number | null } {
    const match = FILE_LINE_REF_RE.exec(rawPath);
    if (match) {
        const line = parseInt(match[2], 10);
        if (line > 0) {
            return { filePath: match[1], line };
        }
    }
    return { filePath: rawPath, line: null };
}

// 匹配 href 末尾的 "#L<line>" 或 "#L<start>-<end>" 行锚点（结束行可带第二个 L，
// 兼容 GitHub 风格 #L12-L20）。仅用于 Markdown 链接 href；链接 href 的旧版
// ":行号" 后缀由 parseFileReference 兜底解析。
const LINE_ANCHOR_RE = /#L(\d+)(?:-L?(\d+))?$/;

/**
 * 解析 Markdown 链接 href 末尾的 "#L" 行锚点。
 * 无锚点、锚点非行号或行号非法时返回 null，由调用方回退到 parseFileReference。
 */
export function parseLineAnchor(rawHref: string): { filePath: string; line: number; lineEnd: number | null } | null {
    const match = LINE_ANCHOR_RE.exec(rawHref);
    if (!match) {
        return null;
    }
    const line = parseInt(match[1], 10);
    if (line <= 0) {
        return null;
    }
    let lineEnd = match[2] ? parseInt(match[2], 10) : null;
    if (lineEnd != null && lineEnd <= line) {
        lineEnd = null;
    }
    return { filePath: rawHref.slice(0, match.index), line, lineEnd };
}

// ── Marked extension ───────────────────────────────────────────────

/**
 * Marked extension that renders markdown links as pills:
 * 1. Links whose href points to a path (absolute or workspace-relative) become file pills
 * 2. `opendesk-skill:` links become skill pills
 *
 * 只有显式的 [...]() 链接才转换为 pill；纯文本路径、codespan、围栏代码块一律
 * 不做路径解析（历史上的内联自动识别误报率过高，见 task_mtx6k01g_9aw1）。
 * 渲染阶段零 IO，不校验文件存在性；误报（链接 href 形似路径但文件不存在）
 * 由前端点击时校验并以模态提示。
 * Requires `setRenderWorkspace()` to be called before parsing for relative path resolution.
 */
export const fileLinkExtension: MarkedExtension = {
    renderer: {
        // this 由 marked 的 RendererObject 上下文提供（Renderer<string, string>），不要自定义收窄
        link({ href, tokens }: Tokens.Link): string | false {
            if (href.startsWith(SKILL_SCHEME)) {
                const reference = href.slice(SKILL_SCHEME.length).split('/');
                if (reference.length === 2 && reference[0] && reference[1]) {
                    return buildSkillPillHTML(
                        reference[0],
                        reference[1],
                        this.parser.parseInline(tokens) || reference[1]
                    );
                }
            }
            const fileUrlPath = fileUrlToFilePath(href);
            if (/^file:/i.test(href) && fileUrlPath === undefined) {
                return this.parser.parseInline(tokens);
            }
            // Markdown link hrefs may be URL-encoded (e.g. %20 for space)
            let decodedHref = href;
            try {
                decodedHref = decodeURIComponent(href);
            } catch {
                // ignore malformed URI – use raw href
            }
            // "#L行号" 行锚点优先；无锚点时回退到旧版 ":行号" 后缀
            // Decode file URL paths once, and read line anchors only from the URL fragment.
            const anchor = parseLineAnchor(fileUrlPath ? new URL(href).hash : decodedHref);
            const { filePath, line } =
                anchor ?? (fileUrlPath ? { filePath: fileUrlPath, line: null } : parseFileReference(decodedHref));
            let lineEnd = anchor ? anchor.lineEnd : null;
            const absPath = fileUrlPath ?? resolveFilePath(filePath);
            if (absPath) {
                let label = this.parser.parseInline(tokens);
                if (line != null) {
                    // 链接文字常写成 "file.ts:12-20" 形式：锚点未带结束行时用文字
                    // 中的区间补全（如 [file.ts:1-11](path#L1)），再剥掉与行号 badge
                    // 重复的后缀
                    if (anchor && lineEnd == null) {
                        const labelRange = new RegExp(`:${line}-(\\d+)$`).exec(label);
                        if (labelRange) {
                            lineEnd = parseInt(labelRange[1], 10);
                        }
                    }
                    label = label.replace(new RegExp(`:${line}(?:-\\d+)?$`), '');
                }
                return buildPillHTML(absPath, label || path.basename(absPath), line, lineEnd);
            }
            return false;
        }
    }
};
