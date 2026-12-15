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

/**
 * 非安全上下文（http + 非 localhost，例如经反向代理以 http://10.x.x.x:8081 访问）下浏览器不提供
 * crypto.randomUUID 与 navigator.clipboard。renderer 直接调用它们，缺失时组件构造抛错
 * （侧边栏底部工具栏、输入框提交等），整页点击无响应。
 *
 * Web 服务在下发的每个 HTML 页面 <head> 最前面内联这段补丁，保证先于页面里的任何脚本执行；
 * 只补缺失的接口，不覆盖原生实现。剪贴板读不到系统内容，只能读回页面内复制过的文本。
 */
export const SECURE_CONTEXT_POLYFILL = `(function () {
    var c = globalThis.crypto;
    if (c && typeof c.getRandomValues === 'function' && typeof c.randomUUID !== 'function') {
        Object.defineProperty(c, 'randomUUID', {
            configurable: true,
            writable: true,
            value: function randomUUID() {
                var b = new Uint8Array(16);
                c.getRandomValues(b);
                b[6] = (b[6] & 0x0f) | 0x40;
                b[8] = (b[8] & 0x3f) | 0x80;
                var h = '';
                for (var i = 0; i < 16; i++) h += (b[i] + 0x100).toString(16).slice(1);
                return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
            }
        });
    }
    var n = globalThis.navigator;
    if (n && !n.clipboard) {
        var last = '';
        var copy = function (text) {
            var d = globalThis.document;
            if (!d || !d.body) return false;
            var t = d.createElement('textarea');
            t.value = text;
            t.setAttribute('readonly', '');
            t.style.position = 'fixed';
            t.style.opacity = '0';
            d.body.appendChild(t);
            t.select();
            try {
                return d.execCommand('copy');
            } catch (e) {
                return false;
            } finally {
                t.remove();
            }
        };
        Object.defineProperty(n, 'clipboard', {
            configurable: true,
            value: {
                writeText: function (text) {
                    last = String(text);
                    return copy(last)
                        ? Promise.resolve()
                        : Promise.reject(new DOMException('Clipboard is unavailable outside a secure context', 'NotAllowedError'));
                },
                readText: function () {
                    return Promise.resolve(last);
                }
            }
        });
    }
})();`;

const POLYFILL_TAG = `<script data-opendesk-secure-context>${SECURE_CONTEXT_POLYFILL}</script>`;

/** 把补丁插到 <head> 开头（没有 <head> 时插在 <html> / doctype 之后），先于页面里的所有脚本 */
export function injectSecureContextPolyfill(html: string): string {
    if (html.includes('data-opendesk-secure-context')) return html;
    const anchor = /<head\b[^>]*>/i.exec(html) ?? /<html\b[^>]*>/i.exec(html) ?? /^\s*<!doctype[^>]*>/i.exec(html);
    if (!anchor) return `${POLYFILL_TAG}${html}`;
    const insertAt = anchor.index + anchor[0].length;
    return `${html.slice(0, insertAt)}${POLYFILL_TAG}${html.slice(insertAt)}`;
}
