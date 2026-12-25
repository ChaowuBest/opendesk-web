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
 * 注入脚本共用的片段集合。
 *
 * 快照的 DOM walk 会下钻 open shadow root 并给 shadow 内元素打 data-od-ref，
 * 但操作端（click/type/selectOption/scrollTo/uploadFile/坐标解析）此前全部用
 * light-DOM 的 document.querySelector 解析 ref，导致 shadow 内元素"快照可见、
 * 操作不可达"。宿主各脚本统一内插这些片段。
 *
 * 各片段必须内插在 IIFE 顶层（函数声明提升对整个作用域生效）。
 */
export const OD_REF_QUERY_HELPER = `
function __odFindRef(ref) {
    function deep(root, ref) {
        if (!root || !root.querySelector) return null;
        try {
            var hit = root.querySelector('[data-od-ref="' + ref + '"]');
            if (hit) return hit;
        } catch (e) { /* 非法选择器等 */ }
        var hosts;
        try { hosts = root.querySelectorAll('*'); } catch (e) { return null; }
        for (var i = 0; i < hosts.length; i++) {
            var sr = hosts[i].shadowRoot;
            if (sr) {
                var found = deep(sr, ref);
                if (found) return found;
            }
        }
        return null;
    }
    return deep(document, ref);
}
`;

/**
 * 注入脚本共用的"页内聚焦"片段（内含 __odDeepActive，供 Tab 步进等只读
 * 焦点的路径复用）。
 *
 * 未聚焦的 webview guest（后台任务或用户焦点在 OpenDesk 其它控件上）里
 * `el.focus()` 只改 `document.activeElement`，不会派发 focus/focusin
 * ——Chromium 对非激活文档跳过聚焦事件。依赖 focus 打开的交互（如高德
 * 起点建议下拉的 React onFocus）因此静默失效。这里在焦点确实落到目标
 * 却没有原生 focus 事件时补发，（必要时）给原 activeElement 补 blur/
 * focusout，页面看到的事件语义与真实点击/键入一致。文档本身聚焦时原生
 * 事件正常到达，探针命中，不会重复派发。
 *
 * 焦点判定必须走深层 activeElement：直接比较 document.activeElement 会让
 * shadow 内控件（__odFindRef 已支持穿透）永远走不进补发分支。
 * 补发事件带上 relatedTarget（blur/focusout 指向新焦点元素，focus/focusin
 * 指向上一个焦点元素），页面的"焦点是否还在组件内"判断才不会误判。
 * 第二个参数默认 preventScroll=true（避免自动化操作时页面抖动）；需要
 * 浏览器原生滚动语义的路径（Tab 步进）传 false。
 */
export const OD_FOCUS_HELPER = `
function __odDeepActive() {
    var active = document.activeElement;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) {
        active = active.shadowRoot.activeElement;
    }
    return active || document.body || document.documentElement || null;
}
function __odFocus(el, preventScroll) {
    if (!el) return false;
    var noScroll = preventScroll !== false;
    var prevActive = __odDeepActive();
    var focusFired = false;
    var markFocus = function () { focusFired = true; };
    // 探针挂在 document 捕获阶段：focus 事件不冒泡但会走捕获链，且不会
    // 被页面在目标元素上注册的 focus 监听（stopImmediatePropagation）截断。
    document.addEventListener('focus', markFocus, true);
    try { el.focus({ preventScroll: noScroll }); } catch (e) {
        try { el.focus(); } catch (e2) { /* 元素不可聚焦 */ }
    }
    document.removeEventListener('focus', markFocus, true);
    var nowActive = __odDeepActive();
    if (!focusFired && nowActive === el && prevActive !== el) {
        var mkFocusEvent = function (type, bubbles, relatedTarget) {
            try { return new FocusEvent(type, { bubbles: bubbles, relatedTarget: relatedTarget }); }
            catch (e) { return new Event(type, { bubbles: bubbles }); }
        };
        if (prevActive && prevActive !== document.body) {
            prevActive.dispatchEvent(mkFocusEvent('blur', false, el));
            prevActive.dispatchEvent(mkFocusEvent('focusout', true, el));
        }
        el.dispatchEvent(mkFocusEvent('focus', false, prevActive));
        el.dispatchEvent(mkFocusEvent('focusin', true, prevActive));
    }
    return nowActive === el;
}
`;

/**
 * 注入脚本共用的"可见文本"提取。
 *
 * 直接 `el.innerText || el.textContent` 会踩坑：元素里只有 <style>/<script>
 * 这类不可见子节点时 innerText 是空串，回退到 textContent 就把整段 CSS/JS 文本
 * 当成了元素名称或文本（真实站点上表现为 listitem 名称是一堆 `.b_rs .b_vList…`）。
 * 这里在回退前先把这些不可见标签从克隆树里摘掉。
 */
export const OD_VISIBLE_TEXT_HELPER = `
function __odVisibleText(el) {
    if (!el) return '';
    var text = '';
    try { text = el.innerText || ''; } catch (e) { text = ''; }
    if (text && text.replace(/[\\s\\u00A0]+/g, ' ').trim()) return text;
    if (!el.textContent) return '';
    if (!el.cloneNode) return el.textContent;
    var clone;
    try { clone = el.cloneNode(true); } catch (e) { return el.textContent; }
    var junkTags = ['style', 'script', 'noscript', 'template', 'head'];
    for (var i = 0; i < junkTags.length; i++) {
        var junk = clone.querySelectorAll ? clone.querySelectorAll(junkTags[i]) : [];
        for (var j = 0; j < junk.length; j++) {
            if (junk[j].parentNode) junk[j].parentNode.removeChild(junk[j]);
        }
    }
    return clone.textContent || '';
}
`;

/**
 * 注入脚本共用的组合树祖先判定。
 *
 * document.elementFromPoint 对命中 shadow 内元素的点会 retarget 成 shadow 宿主
 * ——遮挡校验若只用同树的 contains 判定，shadow 内元素的点击坐标会被误判为
 * "被宿主遮挡"（快照可见、实际可点的元素得到虚假的遮挡警告）。此片段沿
 * parentNode/shadowRoot.host 链向上判定组合树祖先关系，替代裸 contains。
 */
export const OD_COMPOSED_ANCESTOR_HELPER = `
function isComposedAncestor(anc, node) {
    var n = node;
    while (n) {
        if (n === anc) return true;
        var p = n.parentNode;
        n = p && p.nodeType === 11 && p.host ? p.host : p;
    }
    return false;
}
`;
