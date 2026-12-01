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
            if (palette.length) colors.push(`:is(${rule.selectorText}):where(body, body *) { ${palette.cssText} }`);
        }
    }
    return colors.join('\n');
}

function sanitizeEmailBody(html) {
    const root = DOMPurify.sanitize(html, { ...EMAIL_HTML_SANITIZE_CONFIG, WHOLE_DOCUMENT: true, RETURN_DOM: true });
    const body = root?.querySelector('body');
    if (!body) return document.createElement('body');
    const styles = root.querySelectorAll('head > style');
    for (const style of styles) {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(style.textContent);
        style.textContent = templateColors(sheet.cssRules);
    }
    body.prepend(...styles);
    return body;
}

function rgb(cssColor) {
    if (!cssColor.startsWith('rgb(') && !cssColor.startsWith('rgba(')) return null;
    return cssColor.match(/[\d.]+/g).map(Number);
}

// Backgrounds are painted from the outside in. An opaque child can establish a known
// backdrop even when its parent uses a gradient or image.
function composite(color, backdrop) {
    if (!color) return null;
    const alpha = color[3] ?? 1;
    if (alpha === 1) return color;
    if (!backdrop || alpha === 0) return backdrop;
    return color.slice(0, 3).map((channel, i) => alpha * channel + (1 - alpha) * backdrop[i]);
}

function background(style, parent) {
    return style.backgroundImage === 'none' ? composite(rgb(style.backgroundColor), parent) : null;
}

function luminance([r, g, b]) {
    const linear = (channel) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrast(a, b) {
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function readerBackground(host) {
    const ancestors = [];
    for (let el = host; el; el = el.parentElement) ancestors.push(el);
    return ancestors.reverse().reduce((backdrop, el) => background(getComputedStyle(el), backdrop), null);
}

export class MailboxEmailBody extends HTMLElement {
    constructor() {
        super();
        this.attachShadow({ mode: 'open' });
        this.themeObserver = new MutationObserver(() => this.updateColors());
        this.originalColors = new Map();
    }

    connectedCallback() {
        this.themeObserver.observe(this.ownerDocument.documentElement, {
            attributes: true,
            attributeFilter: ['data-theme']
        });
        this.updateColors();
    }

    disconnectedCallback() {
        this.themeObserver.disconnect();
    }

    setContent({ htmlContent, textContent }) {
        this.originalColors.clear();
        if (htmlContent) {
            // 邮件正文来自外部服务器，注入前必须净化事件属性/脚本。
            // 保留净化后的 body 节点，以保留其背景色和旧式 bgcolor 属性。
            const body = sanitizeEmailBody(htmlContent);
            const style = document.createElement('style');
            style.textContent = ':where(body) { margin: 0; }';
            this.shadowRoot.replaceChildren(style, body);
            this.updateColors();
        } else {
            const textContainer = document.createElement('div');
            textContainer.style.whiteSpace = 'pre-wrap';
            textContainer.textContent = textContent || '';
            this.shadowRoot.replaceChildren(textContainer);
        }
    }

    updateColors() {
        for (const [el, [value, priority]] of this.originalColors) {
            el.style.setProperty('color', value, priority);
        }
        this.originalColors.clear();
        const body = this.shadowRoot.querySelector('body');
        if (!body || !this.isConnected || this.ownerDocument.documentElement.dataset.theme !== 'dark') return;

        const themeColor = getComputedStyle(this).color;
        const themeInk = rgb(themeColor);
        const themeLuminance = themeInk && luminance(themeInk);
        const backdrops = new Map([[this.shadowRoot, readerBackground(this)]]);
        const changes = new Map();
        // Read computed styles before writing overrides, so a corrected heading cannot
        // change the measured foreground of a nested card that inherits its color.
        for (const el of [body, ...body.querySelectorAll('*')]) {
            const style = getComputedStyle(el);
            const backdrop = background(style, backdrops.get(el.parentNode));
            backdrops.set(el, backdrop);
            if (!backdrop || el.localName === 'style') continue;
            const hasText = Array.from(el.childNodes).some(
                (node) => node.nodeType === Node.TEXT_NODE && node.data.trim()
            );
            if (!hasText) continue;
            const ink = rgb(style.color);
            if (!ink || ink[3] === 0) continue;
            const surface = luminance(backdrop);
            if (contrast(luminance(composite(ink, backdrop)), surface) >= 4.5) continue;
            const fallback = contrast(0, surface) > contrast(1, surface) ? 'black' : 'white';
            changes.set(
                el,
                themeLuminance !== null && contrast(themeLuminance, surface) >= 4.5 ? themeColor : fallback
            );
            for (const child of el.children) {
                changes.set(child, getComputedStyle(child).color);
            }
        }
        for (const [el, color] of changes) {
            this.originalColors.set(el, [el.style.getPropertyValue('color'), el.style.getPropertyPriority('color')]);
            el.style.setProperty('color', color, 'important');
        }
    }
}
