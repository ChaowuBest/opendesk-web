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

import { escapeHtml } from '../../common/utils/escape.js';
import { normalizeExplorerFilePath, resolveFileReferencePath } from '../../common/utils/path.js';
import { FILE_PILL_ICON_SVG, getFilePillType } from '../../common/utils/file-pill.js';

/**
 * 逻辑 turn 末尾「本轮涉及的文件」卡片的数据收集与渲染。
 *
 * 文件有两个来源：
 * 1. 工具调用成功修改过的文件（主进程在 toolcall 渲染载荷里下发的 modified_files）；
 * 2. 正文里以文件胶囊形式提及的文件（rendered HTML 中的 .od-file-pill[data-open-preview]）。
 * 两者按归一化后的路径去重，已编辑的文件不再重复出现在「提及」里。
 */

export interface GuiTurnPart {
    type?: string;
    rendered?: string;
    toolcalls?: Array<{ modified_files?: unknown }>;
}

export interface TurnReferencedFiles {
    edited: string[];
    mentioned: string[];
}

export interface TurnFilesCardLabels {
    title: string;
    edited: string;
    mentioned: string;
    /** 切换按钮在折叠/展开状态下的悬浮提示与无障碍标签；缺省时不影响按钮功能 */
    expand?: string;
    collapse?: string;
    /** 切换按钮上的可见文字（比 expand/collapse 更短，适合按钮内直接展示） */
    expandText?: string;
    collapseText?: string;
    /** 收起态末尾的「等 N 个」标记文案（N 为文件总数，由调用方插值后传入） */
    moreFiles?: string;
}

/** 卡片展开/收起状态在 taskview 披露状态表里的 key（与 data-disclosure-key 一致） */
export const TURN_FILES_DISCLOSURE_KEY = 'turn-files';

/** 切换按钮图标：下向 chevron（与 taskview 其余折叠按钮同款线条风格），展开态由 CSS 旋转 180° */
const TURN_FILES_TOGGLE_ICON_SVG =
    '<svg class="od-turn-files-toggle-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

function basename(filePath: string): string {
    const normalized = normalizeExplorerFilePath(filePath);
    const index = normalized.lastIndexOf('/');
    return index >= 0 ? normalized.slice(index + 1) : normalized;
}

/** 从渲染后的正文 HTML 里提取文件胶囊路径 */
function extractPillPaths(renderedHtml: string): string[] {
    if (!renderedHtml || renderedHtml.indexOf('od-file-pill') === -1) return [];
    const paths: string[] = [];
    const pattern = /class="[^"]*\bod-file-pill\b[^"]*"[^>]*?data-open-preview="([^"]*)"/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(renderedHtml)) !== null) {
        const raw = match[1];
        if (!raw) continue;
        // 属性值是 escapeHtml 过的：反转义常见实体即可（路径里出现 & < > " ' 的概率极低但存在）
        const unescaped = raw
            .replace(/&quot;/g, '"')
            .replace(/&#039;/g, "'")
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&amp;/g, '&');
        if (unescaped.trim()) paths.push(unescaped.trim());
    }
    return paths;
}

export function collectTurnReferencedFiles(
    parts: GuiTurnPart[],
    options: { workspace?: string; isWindows?: boolean; homePath?: string } = {}
): TurnReferencedFiles {
    const workspace = typeof options.workspace === 'string' ? options.workspace : '';
    const isWindows = options.isWindows === true;
    const edited = new Map<string, string>();
    const mentioned = new Map<string, string>();

    const pushUnique = (list: Map<string, string>, filePath: string) => {
        const { absolutePath, key } = resolveFileReferencePath(filePath, workspace, isWindows, options.homePath);
        if (key && !list.has(key)) list.set(key, absolutePath);
    };

    for (const part of Array.isArray(parts) ? parts : []) {
        if (!part) continue;
        if (Array.isArray(part.toolcalls)) {
            for (const toolcall of part.toolcalls) {
                const files = toolcall?.modified_files;
                if (!Array.isArray(files)) continue;
                for (const file of files) {
                    if (typeof file === 'string') pushUnique(edited, file);
                }
            }
        }
        // 只从正文 part 里提取胶囊：工具卡片的 rendered 里也有 data-open-preview 链接，
        // 那是工具操作的目标路径，不是正文「提及」，不能混进这份清单
        if (part.type === 'text' && typeof part.rendered === 'string') {
            for (const filePath of extractPillPaths(part.rendered)) {
                pushUnique(mentioned, filePath);
            }
        }
    }

    // 已编辑的文件优先：正文里再次提及同一个文件时不再重复列出
    for (const key of edited.keys()) mentioned.delete(key);
    return { edited: [...edited.values()], mentioned: [...mentioned.values()] };
}

export function hasTurnReferencedFiles(files: TurnReferencedFiles): boolean {
    return files.edited.length > 0 || files.mentioned.length > 0;
}

function renderChip(filePath: string): string {
    const name = basename(filePath);
    return (
        `<button type="button" class="od-file-pill od-turn-files-chip" data-type="${escapeHtml(getFilePillType(filePath))}"` +
        ` data-open-preview="${escapeHtml(filePath)}" title="${escapeHtml(filePath)}">` +
        `${FILE_PILL_ICON_SVG}<span class="od-file-pill-name">${escapeHtml(name)}</span></button>`
    );
}

/** 渲染「本轮涉及的文件」卡片；没有任何文件时返回空串 */
export function renderTurnReferencedFilesCard(
    files: TurnReferencedFiles,
    labels: TurnFilesCardLabels,
    options: { expanded?: boolean } = {}
): string {
    if (!hasTurnReferencedFiles(files)) return '';
    const expanded = options.expanded === true;
    const groups: string[] = [];
    if (files.edited.length > 0) {
        groups.push(
            `<div class="od-turn-files-group"><span class="od-turn-files-label">${escapeHtml(labels.edited)}</span>` +
                `<div class="od-turn-files-chips">${files.edited.map(renderChip).join('')}</div></div>`
        );
    }
    if (files.mentioned.length > 0) {
        groups.push(
            `<div class="od-turn-files-group"><span class="od-turn-files-label">${escapeHtml(labels.mentioned)}</span>` +
                `<div class="od-turn-files-chips">${files.mentioned.map(renderChip).join('')}</div></div>`
        );
    }
    const toggleLabel = (expanded ? labels.collapse : labels.expand) || labels.title;
    const toggleText = (expanded ? labels.collapseText : labels.expandText) || toggleLabel;
    const title = `<div class="od-turn-files-title">${escapeHtml(labels.title)}</div>`;
    // 切换按钮是否显示由运行时测量（超过两行）决定：不溢出时 CSS 隐藏，
    // 因此导出静态 HTML 这类不跑测量脚本的场景也会完整展示文件清单
    // 按钮同时带文字与图标：展开态图标由 CSS 旋转 180°
    const toggle =
        `<button type="button" class="od-turn-files-toggle" data-turn-files-toggle` +
        ` data-disclosure-key="${TURN_FILES_DISCLOSURE_KEY}" aria-expanded="${expanded}"` +
        ` aria-label="${escapeHtml(toggleLabel)}" title="${escapeHtml(toggleLabel)}">` +
        `<span class="od-turn-files-toggle-text">${escapeHtml(toggleText)}</span>` +
        `${TURN_FILES_TOGGLE_ICON_SVG}</button>`;
    // 收起态末尾的「等 N 个」标记：初始挂在 body 末尾，由 syncTurnFilesCards
    // 移到最后一个可见胶囊之后（只有可折叠且处于收起态时 CSS 才显示）
    const more = labels.moreFiles
        ? `<span class="od-turn-files-more" data-turn-files-more>${escapeHtml(labels.moreFiles)}</span>`
        : '';
    return (
        `<section class="od-turn-files${expanded ? ' is-expanded' : ''}">` +
        `<div class="od-turn-files-head">${title}${toggle}</div>` +
        `<div class="od-turn-files-body">${groups.join('')}${more}</div></section>`
    );
}
