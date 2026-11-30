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

import { escapeHtmlInsideJsTemplate } from './utils/escape.js';

import { zhCn } from '../locale/zh-cn.js';
import { applyLocaleParams } from './locale/pack.js';

type BrowserErrorTranslator = (key: string, params?: Record<string, string | number>) => string;

export function getErrorMessage(description: string): string {
    const known = description.startsWith('ERR_') && zhCn[`renderer.browser.error.${description}`];
    return known || applyLocaleParams(zhCn['renderer.browser.error.default'], { error: description });
}

/**
 * 根据错误类型返回 Font Awesome 图标类名。
 * 需要在页面中引入 Font Awesome CSS。
 */
export function getErrorIconClass(errorDescription: string): string {
    if (errorDescription.startsWith('ERR_CERT') || errorDescription.startsWith('ERR_SSL')) {
        return 'fa-solid fa-lock';
    }
    if (errorDescription === 'ERR_INTERNET_DISCONNECTED' || errorDescription === 'ERR_NETWORK_CHANGED') {
        return 'fa-solid fa-wifi';
    }
    if (errorDescription === 'ERR_NAME_NOT_RESOLVED') {
        return 'fa-solid fa-globe';
    }
    // warning triangle icon (default)
    return 'fa-solid fa-triangle-exclamation';
}

export interface ErrorInfo {
    code: number;
    description: string;
    url: string;
    userMessage: string;
}

/**
 * 生成用于通过 executeJavaScript 注入 webview 的错误页面脚本。
 * 替换 chrome-error:// 页面的 DOM 内容为本地化的错误页面。
 *
 * 页面包含：
 * - 标题 "无法访问此页面"
 * - 错误描述（放在 id="main-message" 的元素中，与 embedBrowserUse 的 readPageInfo 兼容）
 * - 失败的 URL
 * - 错误码（放在 class="error-code" 的元素中，与 embedBrowserUse 的 readPageInfo 兼容）
 * - 重新加载按钮（导航回原始 URL）
 *
 * 关键：使用 Chromium 错误页面的标准 DOM id/class，使得 embedBrowserUse 的
 * readPageInfo() 无需任何修改即可读取到错误信息。
 */
export function buildErrorPageScript(errorInfo: ErrorInfo, title?: string, t?: BrowserErrorTranslator): string {
    const defaultTitle = zhCn['renderer.browser.error.title'];
    const reload = escapeHtmlInsideJsTemplate(t ? t('renderer.browser.error.reload') : zhCn['renderer.browser.error.reload']);
    const iconClass = getErrorIconClass(errorInfo.description);
    // 输出最终被包进 document.write(`...`) 的模板字面量，必须消解 ` $ \ 的逃逸
    const escUrl = escapeHtmlInsideJsTemplate(errorInfo.url);
    const escMsg = escapeHtmlInsideJsTemplate(errorInfo.userMessage);
    const escCode = escapeHtmlInsideJsTemplate(errorInfo.description);
    const escTitle = escapeHtmlInsideJsTemplate(title ?? (t ? t('renderer.browser.error.title') : defaultTitle));
    // 将原始 URL 编码后嵌入 data 属性，供重新加载时使用
    const encodedUrl = encodeURIComponent(errorInfo.url);
    return `document.open(); document.write(\`<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css">
<title>${escapeHtmlInsideJsTemplate(title ?? defaultTitle)}</title>
<style>
body { margin:0; padding:0; background:#fafafa; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif; }
.error-container { display:flex; flex-direction:column; align-items:center; justify-content:center; height:100vh; padding:20px 16px; box-sizing:border-box; overflow:hidden; }
.error-icon { flex-shrink:0; font-size:48px; color:#d1d5db; }
.error-title { font-size:18px; font-weight:600; color:#1f2937; margin:12px 0 6px; }
.error-message { font-size:13px; color:#6b7280; max-width:90vw; text-align:center; margin:0 0 4px; line-height:1.5; }
.error-url { font-size:11px; color:#9ca3af; max-width:90vw; text-align:center; margin:0 0 4px; word-break:break-all; }
.error-code { font-size:10px; color:#d1d5db; margin:0 0 16px; }
.retry-btn { padding:8px 24px; border:1px solid #e5e7eb; border-radius:6px; background:white; color:#374151; font-size:13px; cursor:pointer; display:flex; align-items:center; gap:6px; transition:all 0.15s; }
.retry-btn:hover { background:#f9fafb; border-color:#d1d5db; }
</style>
</head>
<body>
<div class="error-container" data-original-url="${escapeHtmlInsideJsTemplate(encodedUrl)}">
    <div class="error-icon"><i class="${iconClass}"></i></div>
    <h1 class="error-title">${escTitle}</h1>
    <p id="main-message" class="error-message">${escMsg}</p>
    <p class="error-url">${escUrl}</p>
    <p class="error-code">${escCode}</p>
    <button class="retry-btn" onclick="location.href=decodeURIComponent(this.parentElement.getAttribute('data-original-url'))"><i class="fa-solid fa-rotate-right"></i> ${reload}</button>
</div>
</body>
</html>\`); document.close();`;
}
