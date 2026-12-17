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
 * 浮层只在锚点自身或其滚动祖先被滚动时才需要关闭。
 *
 * 元素的原生 scroll 事件不冒泡，也不会穿过 Shadow DOM 边界，需在对应根节点捕获。
 * 聊天记录、工具输出等无关容器的自动滚动
 * 不会移动锚点，不应关闭浮层——否则 agent 流式输出期间菜单会被反复关掉。
 */
export function scrollMovesAnchor(event: Event, anchor: Node | null | undefined): boolean {
    const target = event.target as Node | null;
    // 拿不到滚动来源时无从判断，按需要关闭处理，保持保守行为。
    if (!anchor || !target || typeof target.contains !== 'function') return true;
    // contains 不跨越 Shadow DOM 边界，逐层检查宿主及其祖先。
    let current: Node = anchor;
    while (!target.contains(current)) {
        const root = current.getRootNode();
        if (root.nodeType !== 11 || !('host' in root)) return false;
        current = (root as ShadowRoot).host;
    }
    return true;
}
