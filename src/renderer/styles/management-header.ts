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

export const MANAGEMENT_HEADER_CSS = `
.header-area {
    position: relative;
    z-index: 10;
    flex: none;
    padding: 20px 24px 16px;
    background: rgba(255, 255, 255, .88);
    backdrop-filter: blur(24px) saturate(180%);
    border-bottom: .5px solid rgba(0, 0, 0, .06);
    -webkit-app-region: drag;
}
.header-title {
    margin-bottom: 14px;
    color: #1d1d1f;
    font-size: 22px;
    font-weight: 700;
    /* 固定为插件中心的标题行高，避免宿主行高或中英混排的字体回退推移 Tab。 */
    line-height: 25px;
    letter-spacing: -.03em;
    -webkit-app-region: no-drag;
}
.seg-row { display: flex; align-items: flex-start; gap: 8px; -webkit-app-region: no-drag; }
.seg-control {
    display: inline-flex;
    flex: 1;
    min-width: 0;
    padding: 3px;
    gap: 2px;
    overflow-x: auto;
    background: rgba(0, 0, 0, .04);
    border-radius: 10px;
    scrollbar-width: none;
}
.seg-item {
    display: inline-flex;
    align-items: center;
    flex: none;
    gap: 5px;
    padding: 7px 13px;
    color: rgba(0, 0, 0, .45);
    background: transparent;
    border: 0;
    border-radius: 8px;
    cursor: pointer;
    font-size: 12px;
    font-weight: 500;
    line-height: 15px;
    white-space: nowrap;
    transition: all .18s ease;
}
.seg-item.active {
    color: #1d1d1f;
    background: #fff;
    box-shadow: 0 1px 3px rgba(0, 0, 0, .06), 0 .5px 1px rgba(0, 0, 0, .03);
}
.seg-icon { display: inline-flex; font-size: 13px; line-height: 14px; }
/* 消除 SVG 的基线空隙，让线性图标与文字垂直居中。 */
.seg-icon svg { display: block; }
.seg-badge {
    padding: 1px 7px;
    color: #5b8def;
    background: rgba(90, 140, 240, .12);
    border-radius: 10px;
    font-size: 10px;
    font-weight: 650;
    line-height: 13px;
}
.header-actions { display: flex; align-items: center; gap: 6px; flex: none; min-height: 35px; }
.header-actions .action-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 34px;
    height: 34px;
    padding: 0;
    color: #444;
    background: #fff;
    border: 1px solid rgba(0, 0, 0, .08);
    border-radius: 9px;
    cursor: pointer;
    font-size: 17px;
}
.header-actions .action-btn:hover { background: #f8f8f8; }
.header-actions .action-btn:disabled { cursor: default; opacity: .45; }
:host([data-theme="dark"]) .header-area { background: rgba(37, 37, 38, .95); border-color: rgba(255, 255, 255, .1); }
:host([data-theme="dark"]) .header-title { color: #ddd; }
:host([data-theme="dark"]) .seg-control { background: #333; }
:host([data-theme="dark"]) .seg-item { color: rgba(255, 255, 255, .58); background: transparent; }
:host([data-theme="dark"]) .seg-item.active { color: #fff; background: #252526; box-shadow: none; }
:host([data-theme="dark"]) .header-actions .action-btn { color: #ddd; background: #252526; border-color: rgba(255, 255, 255, .12); }
:host([data-theme="dark"]) .header-actions .action-btn:hover { background: #303033; }
@media (max-width: 700px) {
    .header-area { padding-inline: 16px; }
}
`;

const TAB_ICON_ATTRS =
    'width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

export const MANAGEMENT_TAB_ICONS = {
    market: `<svg ${TAB_ICON_ATTRS}><path d="M3 9h18"/><path d="M4.5 9V6.5A2.5 2.5 0 0 1 7 4h10a2.5 2.5 0 0 1 2.5 2.5V9"/><path d="M4 9v9.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V9"/><path d="M9.5 13h5"/></svg>`,
    installed: `<svg ${TAB_ICON_ATTRS}><path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5"/><path d="M12 13v8"/></svg>`,
    builtin: `<svg ${TAB_ICON_ATTRS}><path d="M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3L12 3Z"/></svg>`
};
