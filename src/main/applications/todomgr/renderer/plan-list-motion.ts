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

function animate(node: HTMLElement, name: string) {
    node.classList.add(name);
    const finish = (event: Event) => {
        if (event.target !== node) return;
        node.removeEventListener('animationend', finish);
        node.removeEventListener('animationcancel', finish);
        if (name === 'plan-leave') node.remove();
        else {
            node.classList.remove(name, 'plan-archive');
            node.style.removeProperty('--plan-offset');
        }
    };
    node.addEventListener('animationend', finish);
    node.addEventListener('animationcancel', finish);
}

export function updatePlanList(nav: HTMLElement, html: string, changedId?: string) {
    const scroll = nav.scrollTop;
    if ((!scroll && !changedId) || !html) {
        nav.innerHTML = html;
        nav.scrollTop = scroll;
        return;
    }

    // 在刷新前取用户此刻看到的位置，包括请求期间的滚动和上一段尚未结束的位移。
    const bounds = nav.getBoundingClientRect();
    const visible = (rect: DOMRect) => rect.height && rect.bottom > bounds.top && rect.top < bounds.bottom;
    const rows = () =>
        new Map(
            Array.from(nav.querySelectorAll<HTMLElement>('.grid > section > .taskentry, [data-group]'), (node) => [
                node.dataset.id ?? node.id,
                node
            ])
        );
    const before = new Map<string, { node: HTMLElement; rect: DOMRect }>();
    for (const [id, node] of rows()) {
        const rect = node.getBoundingClientRect();
        if (!changedId && rect.top >= bounds.bottom) break;
        if (visible(rect)) before.set(id, { node, rect });
    }
    nav.innerHTML = html;
    nav.scrollTop = scroll;
    if (!before.size) return;

    // 跨屏移动时锚定第一个仍在原组的可见行。到达列表边缘时由浏览器限制滚动范围。
    const after = rows();
    if (scroll > 0) {
        // 切换任务后，迟到的启停广播不再携带 changedId。先排除跨组或消失的行，
        // 即使视口只剩一个原组参照，也能保持它的位置。普通重排仍需相邻行位移一致。
        const anchors = [...before].flatMap(([id, old]) => {
            const node = after.get(id);
            if (id === changedId || !node) return [];
            if (node.parentElement?.dataset.planGroup !== old.node.parentElement?.dataset.planGroup) return [];
            return [{ node, top: old.rect.top }];
        });
        const needsPair = !changedId && anchors.length === before.size;
        let previousOffset = 0;
        for (const { node, top } of anchors) {
            const offset = node.getBoundingClientRect().top - top;
            if (needsPair && Math.abs(offset - previousOffset) >= 0.5) {
                previousOffset = offset;
                continue;
            }
            // 按位移的绝对值取整，让有小数行高的往返移动相互抵消。
            nav.scrollTop += Math.sign(offset) * Math.round(Math.abs(offset));
            break;
        }
    }
    if (!changedId || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

    // 先读完所有新位置，再统一写动画，避免逐行触发布局。
    const next = Array.from(after, ([id, node]) => ({ id, node, rect: node.getBoundingClientRect() }));
    const removing = !after.has(changedId);
    for (const { id, node, rect } of next) {
        if (!visible(rect)) continue;
        const old = before.get(id);
        if (!old) {
            if (removing) node.classList.add('plan-archive');
            animate(node, 'plan-enter');
            continue;
        }
        before.delete(id);
        const offset = old.rect.top - rect.top;
        if (Math.abs(offset) >= 0.5) {
            node.style.setProperty('--plan-offset', offset + 'px');
            animate(node, id === changedId ? 'plan-travel' : removing ? 'plan-close' : 'plan-shift');
        }
    }

    // 离开视口的任务及消失的组头在原处淡出。裁剪层不能撑长滚动区域或接收焦点。
    const layer = document.createElement('div');
    for (const [id, { node, rect }] of before) {
        if (after.has(id) && id !== changedId) continue;
        node.classList.remove('plan-shift', 'plan-close', 'plan-travel', 'plan-enter');
        node.removeAttribute('id');
        node.removeAttribute('data-id');
        node.removeAttribute('data-group');
        node.removeAttribute('aria-current');
        node.style.cssText = `left:${rect.left - bounds.left}px;top:${rect.top - bounds.top}px;width:${rect.width}px;height:${rect.height}px`;
        layer.append(node);
    }
    if (layer.childElementCount) {
        layer.inert = true;
        layer.setAttribute('aria-hidden', 'true');
        layer.style.top = nav.scrollTop + 'px';
        layer.style.height = bounds.height + 'px';
        animate(layer, 'plan-leave');
        nav.append(layer);
    }
}
