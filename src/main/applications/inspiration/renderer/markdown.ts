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

import { Marked, Renderer, type Tokens } from 'marked';
import { renderCodeBlockHtml } from '../../../../common/markdown/code-block-render.js';
import { cjkAutolinkFix } from '../../../../common/markdown/cjk-autolink-fix.js';
import { escapeHtml } from '../../../../common/utils/escape.js';

/**
 * 灵感详情页示例 Markdown 的富文本渲染。案例包是不可信输入，这里比聊天消息的渲染更严格：
 * 原始 HTML 一律按文字显示；图片一律不加载（只显示替代文字），避免打开详情页时向任意的
 * 外部地址发起请求；链接只放行 http(s)，由应用交给系统浏览器打开。
 */

/** 只放行 http(s) 链接：# 锚点、javascript:、file: 等地址在预览里没有意义或不安全，只保留链接文字 */
function safeLinkHref(href: string): string | null {
    const trimmed = href.trim();
    if (!/^https?:\/\//i.test(trimmed)) return null;
    try {
        new URL(trimmed);
        return trimmed;
    } catch {
        return null;
    }
}

const renderer = new Renderer();

/** 原始 HTML（块级与行内）一律转义后按文字显示，不把案例包里的标签放进应用页面 */
renderer.html = ({ raw, text }: Tokens.HTML): string => escapeHtml(raw ?? text);

/** 不加载图片：相对路径没有可用的基址，远程图片会让打开详情页变成一次外部请求 */
renderer.image = ({ text }: Tokens.Image): string => escapeHtml(text);

/** 代码块复用应用统一的代码块结构，外观样式来自 .markdown-body */
renderer.code = ({ text, lang }: Tokens.Code): string => renderCodeBlockHtml(escapeHtml(text), { lang });

renderer.link = function ({ href, title, tokens }: Tokens.Link): string {
    const label = this.parser.parseInline(tokens);
    const safeHref = safeLinkHref(href);
    if (!safeHref) return label;
    const titleAttribute = title ? ` title="${escapeHtml(title)}"` : '';
    return `<a href="${escapeHtml(safeHref)}"${titleAttribute} target="_blank" rel="noopener noreferrer">${label}</a>`;
};

const marked = new Marked({ renderer, gfm: true });
marked.use(cjkAutolinkFix);

/** 把示例 Markdown 渲染为可放进详情页预览区的 HTML；调用方负责先做长度门控 */
export function renderInspirationMarkdown(source: string): string {
    return `<div class="markdown-body inspiration-markdown">${marked.parse(source, { async: false }) as string}</div>`;
}
