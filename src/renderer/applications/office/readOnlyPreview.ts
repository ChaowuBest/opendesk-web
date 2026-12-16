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

import { isOfficePreview } from '../../../common/officeWebview.js';

// GenOffice 0.3.12 的三个编辑器没有统一的只读参数。仅开放导航操作，写入由主进程另行拒绝。
const slide = '.slide-list .thumb';
const inactiveSheet = '#univer-container [data-u-comp="slide-tab-item"][aria-selected="false"]';

export function installOfficePreview(host: Window, search = host.location.search): boolean {
    if (!isOfficePreview(search)) return false;
    const style = host.document.createElement('style');
    style.textContent = `
        .app > .ribbon, .app-shell > .excel-header, .status-bar, .thumb-resizer,
        .notes-pane, #univer-container [data-u-comp="formula-bar"] { display: none !important; }
        .app-shell > .sheet-body { grid-row: 2; }
        .editor-scroll, .stage-col, .spreadsheet { caret-color: transparent; }
        .editor-scroll [contenteditable] { -webkit-user-modify: read-only !important; }
    `;
    host.document.head.append(style);
    // 在控件启动前捕获操作，保留滚轮及翻页。监听器随独立 webview 一同销毁。
    function guard(event: Event): void {
        const target = event.target as Element | null;
        if (event.type === 'click' && target?.closest?.(slide)) return;
        // Univer 在按下未选中页签时切换工作表，按下当前页签则进入拖动或重命名流程。
        if (event.type === 'pointerdown' && target?.closest?.(inactiveSheet)) {
            const pointer = event as PointerEvent;
            if (!pointer.button && !pointer.ctrlKey && !pointer.shiftKey && !pointer.metaKey) return;
        }
        if (event.type === 'keydown') {
            const key = (event as KeyboardEvent).key;
            if (key === 'Escape') return;
            const delta = ['ArrowRight', 'PageDown', 'ArrowDown'].includes(key)
                ? 1
                : ['ArrowLeft', 'PageUp', 'ArrowUp'].includes(key)
                  ? -1
                  : 0;
            if (delta) {
                const active = host.document.querySelector(`${slide}.active`);
                const next = delta > 0 ? active?.nextElementSibling : active?.previousElementSibling;
                if (next?.matches('.thumb')) {
                    (next as HTMLElement).click();
                    next.scrollIntoView({ block: 'nearest' });
                }
                const scroll = host.document.querySelector('.editor-scroll');
                if (scroll) scroll.scrollBy(0, delta * (key.startsWith('Page') ? scroll.clientHeight : 48));
            }
        }
        event.preventDefault();
        event.stopImmediatePropagation();
    }
    for (const type of [
        'beforeinput',
        'keydown',
        'keyup',
        'keypress',
        'cut',
        'paste',
        'dragstart',
        'dragover',
        'drop',
        'contextmenu',
        'pointerdown',
        'mousedown',
        'mouseup',
        'dblclick',
        'click',
        'auxclick'
    ])
        host.addEventListener(type, guard, true);
    return true;
}
