/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 license for more details.
 */

/**
 * 文件胶囊（file pill）的共享外观定义：按扩展名分类的配色类型与图标 SVG。
 * 主进程的 markdown 胶囊渲染与渲染层的「本轮涉及的文件」卡片共用同一份定义，
 * 避免同一胶囊在两处各自维护一套类型映射导致配色不一致。
 */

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

/** 文件胶囊图标（单文件折角线条风格，与正文胶囊同款） */
export const FILE_PILL_ICON_SVG =
    '<svg class="od-file-pill-icon" width="13" height="13" viewBox="0 0 16 16" fill="none">' +
    '<path d="M4 1.5h5.5L13 5v9a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5V2a.5.5 0 0 1 .5-.5z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>' +
    '<path d="M9 1.5V5h4" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>' +
    '</svg>';

/** 按扩展名返回胶囊配色类型（code / doc / text / default） */
export function getFilePillType(filePath: string): string {
    const match = /\.([^./\\]+)$/.exec(String(filePath || ''));
    const ext = match ? match[1].toLowerCase() : '';
    return TYPE_MAP[ext] ?? 'default';
}
