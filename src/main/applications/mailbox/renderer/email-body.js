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
import { EMAIL_HTML_SANITIZE_CONFIG } from './email-html-sanitizer.js';

// Header styles did not previously participate in the reader. Import only foreground
// and solid background colors, scoped to the message, without activating external CSS.
function templateColors(rules) {
    const colors = [];
    for (const rule of rules) {
        if (rule instanceof CSSMediaRule || rule instanceof CSSSupportsRule) {
            const condition = rule instanceof CSSMediaRule ? '@media' : '@supports';
            colors.push(`${condition} ${rule.conditionText} { ${templateColors(rule.cssRules)} }`);
        } else if (rule instanceof CSSStyleRule) {
            const palette = document.createElement('span').style;
            for (const name of ['color', 'background-color']) {
                palette.setProperty(name, rule.style.getPropertyValue(name), rule.style.getPropertyPriority(name));
            }
            if (palette.length) {
                colors.push(`:is(${rule.selectorText}):where(html, body, body *) { ${palette.cssText} }`);
            }
        }
    }
    return colors.join('\n');
}

function hasOuterBackground(html, body) {
    const content = Array.from(body.childNodes).filter((node) =>
        node.nodeType === Node.ELEMENT_NODE
            ? node.localName !== 'style'
            : node.nodeType === Node.TEXT_NODE && node.data.trim()
    );
    const outer = content.length === 1 && content[0].nodeType === Node.ELEMENT_NODE ? content[0] : body;
    return [html, body, outer].some((el) => {
        const { backgroundColor, backgroundImage } = getComputedStyle(el);
        // Computed CSS uses rgba() for legacy colors and a slash for other color spaces.
        const transparent =
            (backgroundColor.startsWith('rgba(') && backgroundColor.endsWith(', 0)')) ||
            backgroundColor.endsWith(' / 0)');
        return backgroundImage !== 'none' || !transparent;
    });
}

export function renderEmailBody(host, { htmlContent, textContent }) {
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    if (!htmlContent) {
        const text = document.createElement('div');
        text.style.whiteSpace = 'pre-wrap';
        text.textContent = textContent || '';
        shadow.replaceChildren(text);
        return;
    }

    // 邮件正文来自外部服务器，注入前必须净化事件属性/脚本。
    const html = DOMPurify.sanitize(htmlContent, {
        ...EMAIL_HTML_SANITIZE_CONFIG,
        WHOLE_DOCUMENT: true,
        RETURN_DOM: true
    });
    const body = html?.querySelector('body');
    if (!body) {
        shadow.replaceChildren();
        return;
    }
    const styles = html.querySelectorAll('head > style');
    for (const style of styles) {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(style.textContent);
        style.textContent = templateColors(sheet.cssRules);
    }
    html.querySelector('head')?.remove();
    const base = document.createElement('style');
    // HTML 邮件沿用普通网页的默认黑字；模板自身的字色优先。
    base.textContent = ':where(html) { color: black; } :where(body) { margin: 0; }';
    shadow.replaceChildren(base, ...styles, html);
    if (!hasOuterBackground(html, body)) {
        base.textContent += ':host-context(html[data-theme="dark"]) { background-color: white; }';
    }
}
