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

import DOMPurify from 'dompurify';

/**
 * 邮件正文来自外部邮件服务器（含 HTML 邮件），属于不可信输入。
 * 注入 shadow DOM / 富文本编辑器前必须净化，防止 `<img onerror>` 这类事件属性
 * 在渲染进程（与主窗口同源）执行任意脚本并调用 applicationAPI。
 */
export const EMAIL_HTML_SANITIZE_CONFIG = { USE_PROFILES: { html: true } };

export function sanitizeEmailHtml(html) {
    if (!html) return '';
    return DOMPurify.sanitize(String(html), EMAIL_HTML_SANITIZE_CONFIG);
}
