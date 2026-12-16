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

// GenOffice 0.3.12 的三个编辑器没有统一的只读参数。仅开放导航、选取和复制，写入由主进程另行拒绝。
const slide = '.slide-list .thumb';
const inactiveSheet = '#univer-container [data-u-comp="slide-tab-item"][aria-selected="false"]';
const sheetCanvas = '#univer-container canvas[id^="univer-sheet-main-canvas"]';
const sheetNavigation = new Set([
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
    'PageUp',
    'PageDown',
    'Home',
    'End'
]);

// Univer 0.25 将两条 10 CSS px 的滚动轨道和单元格画在同一画布上。只放行轨道上的按下事件，
// 后续移动、释放和指针捕获由控件处理，避免对整个画布开放填充柄和单元格拖动。
function isSheetScrollBar(canvas: Element, event: PointerEvent): boolean {
    const { left, top, right, bottom } = canvas.getBoundingClientRect();
    const { clientX: x, clientY: y } = event;
    const track = 10;
    return x >= left && x < right && y >= top && y < bottom && (x >= right - track || y >= bottom - track);
}

export function installOfficePreview(host: Window, search = host.location.search): boolean {
    if (!isOfficePreview(search)) return false;
    const style = host.document.createElement('style');
    style.textContent = `
        .app > .ribbon, .app-shell > .excel-header, .status-bar, .thumb-resizer,
        .notes-pane, #univer-container [data-u-comp="formula-bar"] { display: none !important; }
        .app-shell > .sheet-body { grid-row: 2; }
        /* 取消 Sheets 编辑界面的 720px 最小宽度，让右边的滚动条留在预览区内。 */
        body:has(#univer-container) { min-width: 0 !important; }
        .editor-scroll, .stage-col, .spreadsheet { caret-color: transparent; }
        .editor-scroll [contenteditable] { -webkit-user-modify: read-only !important; user-select: text; }
    `;
    host.document.head.append(style);
    // 在控件启动前捕获操作，保留滚轮及翻页。监听器随独立 webview 一同销毁。
    function guard(event: Event): void {
        const target = event.target as Element | null;
        if (event.type === 'click' && target?.closest?.(slide)) return;
        if (
            (event.type === 'pointerdown' || event.type === 'mousedown' || event.type === 'mouseup') &&
            (event as MouseEvent).button === 0 &&
            target?.closest?.('.editor-scroll .doc-live')
        ) {
            // Word 只保留浏览器原生文本选择，让编辑器收不到拖动起点。
            event.stopImmediatePropagation();
            return;
        }
        if (event.type === 'pointerdown') {
            const pointer = event as PointerEvent;
            if (!pointer.button && !pointer.ctrlKey && !pointer.shiftKey && !pointer.metaKey && !pointer.altKey) {
                // Univer 在按下未选中页签时切换工作表，按下当前页签则进入拖动或重命名流程。
                if (target?.closest?.(inactiveSheet)) return;
                if (target?.matches?.(sheetCanvas) && isSheetScrollBar(target, pointer)) return;
            }
        }
        if (event.type === 'keydown') {
            const { key, ctrlKey, metaKey, altKey, shiftKey } = event as KeyboardEvent;
            if (key === 'Escape') return;
            if ((ctrlKey || metaKey) && !altKey && !shiftKey && (key === 'c' || key === 'C')) return;
            if (!altKey && sheetNavigation.has(key) && host.document.querySelector(sheetCanvas)) return;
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
