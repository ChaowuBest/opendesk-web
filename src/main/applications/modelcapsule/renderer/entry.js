/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 */

/**
 * 本地模型管理（modelcapsule）应用入口。
 *
 * 卡片式展示 capsule 支持与本机已安装的模型，支持搜索过滤、安装（显示下载进度）与卸载。
 * 本地模型服务（capsule serve）由主进程托管，渲染层通过 applicationAPI.callMainWorld 访问。
 */

import { escapeHtml } from '../../../../common/utils/escape.js';
import { showConfirmModal } from '../../../../renderer/components/confirmModal.js';
import { getSkillPastel } from '../../../../renderer/components/skills/skill-detail-card.ts';
import { OPENDESK_THEME_CHANGED } from '../../../../renderer/theme/theme-iframe-bridge.ts';
import { createTranslatorForModelCapsule } from '../locale/renderer.js';
import { onLocalePacksChanged, resolveRendererLocale } from '../../../../renderer/locale.js';

const SVG_PATHS = {
    cube: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="M12 12 4 7.5"/><path d="M12 12l8-4.5"/><path d="M12 12v9"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/>',
    close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v6h-6"/>',
    alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><path d="M12 16h.01"/>',
    server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 8h.01M7 16.5h.01"/>'
};

function icon(name, className = '') {
    return `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SVG_PATHS[name] ?? ''}</svg>`;
}

async function callApp(method, ...args) {
    const api = window.applicationAPI;
    if (typeof api?.callMainWorld !== 'function') {
        throw new Error('applicationAPI.callMainWorld is not available');
    }
    return await api.callMainWorld(method, ...args);
}

function formatBytes(bytes) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index += 1;
    }
    const digits = value >= 100 || index === 0 ? 0 : value >= 10 ? 1 : 2;
    return `${value.toFixed(digits)} ${units[index]}`;
}

function initialState() {
    return { status: 'idle', port: 0, binaryPath: '', error: '' };
}

/**
 * 状态卡片样式（主页面底部 dock 与模型详情弹窗共用）。
 * `darkPrefix` 兼容 light DOM 的 `[data-theme='dark']` 与 shadow DOM 的 `:host([data-theme='dark'])`。
 */
function buildStatusCardCss(darkPrefix) {
    return `
/* ---------- Service status card ---------- */
.mc-status-dock {
    flex: none;
    height: 20vh; min-height: 140px; max-height: 220px;
    padding: 0 24px 16px;
}
.mc-status-card {
    display: flex; align-items: stretch; height: 100%; min-height: 0;
    border-radius: 16px; overflow: hidden;
    border: 1px solid rgba(0, 0, 0, .05);
    background: linear-gradient(135deg, #f7fbff 0%, #eef5ff 55%, #f4f0ff 100%);
    box-shadow: 0 6px 20px rgba(40, 80, 160, .08);
}
.mc-status-main {
    flex: 2; min-width: 0; padding: 14px 20px;
    display: flex; flex-direction: column; justify-content: center; gap: 12px;
}
.mc-status-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; min-width: 0; }
.mc-status-title { font-size: 13px; font-weight: 600; color: #1d1d1f; letter-spacing: -0.01em; }
.mc-health {
    display: inline-flex; align-items: center; gap: 5px;
    padding: 2px 9px; border-radius: 999px; font-size: 11px; font-weight: 600;
    line-height: 1.5; white-space: nowrap;
}
.mc-health-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.mc-health--ok { background: #E7F6EA; color: #2F9E5F; }
.mc-health--pending { background: #EBF3FE; color: #4A7FE0; }
.mc-health--degraded { background: #FFF4E0; color: #B7791F; }
.mc-health--error { background: #FDEEEC; color: #D9433A; }
.mc-health--off { background: #F2F2F7; color: #8E8E93; }
.mc-status-meta { font-size: 11px; color: #8e8e93; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mc-status-metrics { display: flex; align-items: flex-end; flex-wrap: wrap; gap: 8px 24px; min-width: 0; }
.mc-metric { min-width: 0; }
.mc-metric-value {
    font-size: 20px; font-weight: 700; line-height: 1.1; letter-spacing: -0.02em;
    color: #1d1d1f; font-variant-numeric: tabular-nums;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.mc-metric-label { margin-top: 3px; font-size: 11px; color: #8e8e93; white-space: nowrap; }
.mc-status-chart {
    flex: 1; min-width: 0; padding: 12px 16px 10px;
    border-left: 1px solid rgba(0, 0, 0, .05);
    display: flex; flex-direction: column; gap: 6px;
}
.mc-chart-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.mc-chart-title { font-size: 11.5px; font-weight: 600; color: #6b6b70; white-space: nowrap; }
.mc-chart-total { font-size: 10.5px; color: #8e8e93; white-space: nowrap; }
.mc-chart-body { position: relative; flex: 1; min-height: 0; display: flex; align-items: stretch; }
.mc-chart-svg { width: 100%; height: 100%; display: block; overflow: visible; }
.mc-chart-dot {
    position: absolute; z-index: 2; width: 7px; height: 7px; margin: -3.5px 0 0 -3.5px;
    border-radius: 50%; background: #5B8DEF; box-shadow: 0 0 0 2px #fff;
    opacity: 0; pointer-events: none; transition: opacity .08s ease;
}
.mc-chart-dot.visible { opacity: 1; }
.mc-chart-tip {
    position: absolute; z-index: 3; min-width: 82px; padding: 6px 10px; border-radius: 8px;
    background: rgba(29, 29, 31, .94); color: #fff; font-size: 10.5px; line-height: 1.45;
    pointer-events: none; white-space: nowrap; transform: translate(-50%, calc(-100% - 8px));
    box-shadow: 0 4px 14px rgba(0, 0, 0, .22);
}
/* 点位太靠上、上方放不下时翻到点位下方，避免被卡片上边缘裁切 */
.mc-chart-tip.is-below { transform: translate(-50%, 8px); }
.mc-chart-tip[hidden] { display: none; }
.mc-chart-tip-time { color: #c7c7cc; }
.mc-chart-tip-value { margin-top: 1px; font-weight: 600; font-variant-numeric: tabular-nums; }
.mc-chart-empty {
    flex: 1; display: flex; align-items: center; justify-content: center;
    font-size: 11px; color: #a1a1a6;
}
/* 模型详情弹窗内的状态卡片：高度随内容，不做 20vh 底部 dock 约束 */
.mc-status-card--inline { height: auto; min-height: 150px; }
.mc-status-footer { display: flex; align-items: center; }
.mc-reset-btn {
    display: inline-flex; align-items: center; gap: 4px;
    padding: 3px 9px; border-radius: 7px;
    border: 1px solid rgba(0, 0, 0, .08); background: rgba(255, 255, 255, .65);
    color: #6b6b70; font-size: 10.5px; line-height: 1.4; cursor: pointer;
    transition: background .15s, border-color .15s, color .15s;
}
.mc-reset-btn:hover:not(:disabled) { background: #fff; border-color: rgba(0, 0, 0, .16); color: #1d1d1f; }
.mc-reset-btn:disabled { opacity: .5; cursor: default; }
.mc-reset-btn svg { width: 11px; height: 11px; }
${darkPrefix} .mc-status-card {
    background: linear-gradient(135deg, #232b36 0%, #22262f 55%, #272336 100%);
    border-color: rgba(255, 255, 255, .1);
    box-shadow: 0 6px 20px rgba(0, 0, 0, .28);
}
${darkPrefix} .mc-status-title, ${darkPrefix} .mc-metric-value { color: #e4e4e4; }
${darkPrefix} .mc-status-meta, ${darkPrefix} .mc-metric-label, ${darkPrefix} .mc-chart-total { color: #9d9d9d; }
${darkPrefix} .mc-chart-title { color: #b4b4b8; }
${darkPrefix} .mc-status-chart { border-left-color: rgba(255, 255, 255, .08); }
${darkPrefix} .mc-health--ok { background: rgba(76, 175, 110, 0.18); color: #86efac; }
${darkPrefix} .mc-health--pending { background: rgba(96, 165, 250, 0.2); color: #93c5fd; }
${darkPrefix} .mc-health--degraded { background: rgba(245, 158, 11, 0.18); color: #fcd34d; }
${darkPrefix} .mc-health--error { background: rgba(239, 68, 68, 0.18); color: #fca5a5; }
${darkPrefix} .mc-health--off { background: #3f3f46; color: #ababab; }
${darkPrefix} .mc-chart-empty { color: #787878; }
${darkPrefix} .mc-reset-btn { background: rgba(255, 255, 255, .06); border-color: rgba(255, 255, 255, .14); color: #b4b4b8; }
${darkPrefix} .mc-reset-btn:hover:not(:disabled) { background: rgba(255, 255, 255, .12); color: #e4e4e4; }
${darkPrefix} .mc-chart-dot { box-shadow: 0 0 0 2px #232b36; }
`;
}

const STYLE = `
:where(.mc-root) :where(button, input, select, textarea) { font-family: inherit; }
.mc-root {
    display: flex; flex-direction: column; height: 100%;
    background: #fff; color: #1d1d1f;
    font-family: var(--font-sans);
    -webkit-font-smoothing: antialiased;
    box-sizing: border-box;
}
.mc-root *, .mc-root *::before, .mc-root *::after { box-sizing: border-box; }

/* ---------- Header（沿用 skillmgr 管理页头部规范） ---------- */
.mc-header {
    flex: none;
    padding: 20px 24px 16px;
    background: rgba(255, 255, 255, .88);
    backdrop-filter: blur(24px) saturate(180%);
    border-bottom: .5px solid rgba(0, 0, 0, .06);
}
.mc-title-row { display: flex; align-items: center; gap: 10px; min-width: 0; margin-bottom: 14px; }
.mc-title-icon {
    flex: none; width: 30px; height: 30px; border-radius: 9px;
    display: flex; align-items: center; justify-content: center;
    background: linear-gradient(180deg, #e7f3ff, #d6e9ff);
    color: #0b6bd6;
}
.mc-title-icon svg { width: 17px; height: 17px; }
.mc-title {
    margin: 0; color: #1d1d1f; font-size: 22px; font-weight: 700;
    line-height: 25px; letter-spacing: -.03em;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.mc-summary {
    margin-left: 2px; font-size: 12px; line-height: 16px; min-height: 16px;
    color: #8e8e93; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.mc-seg-row { display: flex; align-items: center; gap: 8px; }
.mc-seg-control {
    display: inline-flex; flex: 1; min-width: 0; padding: 3px; gap: 2px;
    overflow-x: auto; background: rgba(0, 0, 0, .04); border-radius: 10px;
    scrollbar-width: none;
}
.mc-seg-control::-webkit-scrollbar { display: none; }
.mc-seg-item {
    display: inline-flex; align-items: center; flex: none; gap: 5px;
    padding: 7px 13px; color: rgba(0, 0, 0, .45);
    background: transparent; border: 0; border-radius: 8px; cursor: pointer;
    font-size: 12px; font-weight: 500; line-height: 15px; white-space: nowrap;
    transition: all .18s ease;
}
.mc-seg-item:hover { color: rgba(0, 0, 0, .62); }
.mc-seg-item.active {
    color: #1d1d1f; background: #fff;
    box-shadow: 0 1px 3px rgba(0, 0, 0, .06), 0 .5px 1px rgba(0, 0, 0, .03);
}
.mc-seg-badge {
    padding: 1px 7px; color: #5b8def; background: rgba(90, 140, 240, .12);
    border-radius: 10px; font-size: 10px; font-weight: 650; line-height: 13px;
}
.mc-actions { flex: none; display: flex; align-items: center; gap: 8px; min-height: 35px; }
.mc-search { position: relative; width: 240px; max-width: 34vw; }
.mc-search-input {
    width: 100%; height: 33px; padding: 0 30px;
    border: 1px solid #e5e5ea; border-radius: 9px;
    background: #f5f5f7; color: #1d1d1f; font-size: 13px;
    outline: none; transition: border-color 0.15s, background 0.15s;
}
.mc-search-input:focus { background: #fff; border-color: #007aff; }
.mc-search-input:disabled { opacity: 0.55; cursor: not-allowed; }
.mc-search-input::placeholder { color: #8e8e93; }
.mc-search-glyph {
    position: absolute; left: 9px; top: 50%; transform: translateY(-50%);
    display: flex; color: #8e8e93; pointer-events: none;
}
.mc-search-glyph svg { width: 14px; height: 14px; }
.mc-search-clear {
    position: absolute; right: 5px; top: 50%; transform: translateY(-50%);
    width: 23px; height: 23px; display: none; align-items: center; justify-content: center;
    border: none; border-radius: 6px; background: transparent;
    color: #8e8e93; cursor: pointer; padding: 0;
}
.mc-search-clear svg { width: 13px; height: 13px; }
.mc-search-clear:hover { background: #e8e8ed; color: #3c3c43; }
.mc-search.has-value .mc-search-clear { display: flex; }
.mc-refresh-btn {
    width: 33px; height: 33px; border-radius: 9px;
    border: 1px solid #e5e5ea; background: #fff; color: #555;
    display: flex; align-items: center; justify-content: center;
    cursor: pointer; padding: 0; transition: background 0.15s, border-color 0.15s;
}
.mc-refresh-btn:hover { background: #f7f7f9; border-color: #d9d9de; }
.mc-refresh-btn:disabled { opacity: 0.5; cursor: default; }
.mc-refresh-btn svg { width: 15px; height: 15px; }

/* ---------- Master switch ---------- */
.mc-switch {
    flex: none; display: inline-flex; align-items: center; gap: 8px;
    font-size: 12px; color: #555; cursor: pointer; user-select: none; white-space: nowrap;
}
.mc-switch-input { position: absolute; opacity: 0; width: 0; height: 0; }
.mc-switch-slider {
    position: relative; flex: none; width: 40px; height: 24px;
    border-radius: 999px; background: #D1D1D6; transition: background 0.18s;
}
.mc-switch-slider::after {
    content: ''; position: absolute; top: 2px; left: 2px; width: 20px; height: 20px;
    border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.22);
    transition: transform 0.18s;
}
.mc-switch-input:checked + .mc-switch-slider { background: #5B8DEF; }
.mc-switch-input:checked + .mc-switch-slider::after { transform: translateX(16px); }
.mc-switch-input:focus-visible + .mc-switch-slider { outline: 2px solid #5B8DEF; outline-offset: 2px; }
.mc-switch.is-busy { opacity: 0.6; pointer-events: none; }

/* ---------- Connection info ---------- */
.mc-connection {
    flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 18px;
    padding: 9px 24px; border-bottom: 1px solid #f0f0f0; background: #fafbfc;
    font-size: 12px; color: #6b6b70;
}
.mc-connection[hidden] { display: none; }
.mc-connection-item { display: flex; align-items: center; gap: 6px; min-width: 0; }
.mc-connection-label { flex: none; color: #8e8e93; white-space: nowrap; }
.mc-connection-value {
    min-width: 0; padding: 2px 7px; border-radius: 6px;
    background: #f0f2f5; color: #3c3c43; font-size: 11.5px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    overflow-wrap: anywhere; user-select: text;
}
.mc-copy-btn {
    flex: none; height: 22px; padding: 0 7px; border-radius: 6px;
    border: 1px solid #dcdce1; background: #fff; color: #555;
    font-size: 11px; cursor: pointer; transition: background 0.15s, border-color 0.15s;
}
.mc-copy-btn:hover { background: #f5f5f7; border-color: #cfcfd5; }

/* ---------- Banners ---------- */
.mc-banners { flex: none; padding: 12px 24px 0; display: flex; flex-direction: column; gap: 8px; }
.mc-banner {
    display: flex; align-items: flex-start; gap: 8px;
    padding: 9px 12px; border-radius: 9px; font-size: 12.5px; line-height: 1.5;
}
.mc-banner[hidden] { display: none; }
.mc-banner-info { border: 1px solid #d9e7fd; background: #eff6ff; color: #0b62c4; }
.mc-banner-error { border: 1px solid #fbd5d5; background: #fef2f2; color: #b91c1c; }
.mc-banner-warn { border: 1px solid #fde7b0; background: #fffbeb; color: #92400e; }
.mc-banner-body { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.mc-banner-title { font-weight: 600; }
.mc-banner-actions { flex: none; }
.mc-banner-btn {
    border: 1px solid currentColor; background: transparent; color: inherit;
    border-radius: 7px; padding: 2px 9px; font-size: 12px; cursor: pointer;
}
.mc-banner-btn:hover { opacity: 0.8; }
.mc-spinner {
    flex: none; width: 14px; height: 14px; margin-top: 2px;
    border: 2px solid currentColor; border-top-color: transparent; border-radius: 50%;
    animation: mc-spin 0.8s linear infinite;
}
@keyframes mc-spin { to { transform: rotate(360deg); } }

/* ---------- Content ---------- */
.mc-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 16px 24px 32px; }
.mc-scroll::-webkit-scrollbar { width: 6px; height: 6px; }
.mc-scroll::-webkit-scrollbar-thumb { background: rgba(0, 0, 0, 0.14); border-radius: 3px; }
.mc-scroll::-webkit-scrollbar-thumb:hover { background: rgba(0, 0, 0, 0.24); }
.mc-grid {
    display: grid; gap: 12px;
    grid-template-columns: repeat(auto-fill, minmax(270px, 1fr));
    align-items: stretch;
}
.mc-card {
    display: flex; flex-direction: column; gap: 8px; min-width: 0;
    border: 1px solid rgba(0, 0, 0, 0.05); border-radius: 14px;
    background: #fff; padding: 16px 18px;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
    cursor: pointer; transition: border-color 0.15s, box-shadow 0.15s, transform 0.15s;
}
.mc-card:hover { border-color: rgba(91, 141, 239, 0.28); box-shadow: 0 6px 20px rgba(40, 80, 160, 0.08); transform: translateY(-1px); }
.mc-card-head { display: flex; align-items: flex-start; gap: 12px; min-width: 0; }
.mc-card-icon {
    position: relative; flex: none; width: 40px; height: 40px; border-radius: 11px;
    overflow: hidden; display: flex; align-items: center; justify-content: center;
    font-size: 17px; font-weight: 700;
}
.mc-card-icon-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; background: #fff; }
.mc-card-title-wrap { flex: 1; min-width: 0; }
.mc-card-title-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.mc-card-title {
    margin: 0; font-size: 14px; font-weight: 600; color: #1d1d1f; line-height: 1.3;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.mc-card-meta-line {
    margin-top: 2px; display: flex; align-items: center; flex-wrap: wrap; gap: 4px;
    font-size: 11px; color: #999;
}
.mc-card-id { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
.mc-card-sep { color: #c7c7cc; }
.mc-badge {
    flex: none; display: inline-flex; align-items: center;
    padding: 3px 9px; border-radius: 12px; font-size: 11px; line-height: 1.4;
    font-weight: 500; white-space: nowrap;
}
.mc-badge-installed { background: #E7F6EA; color: #4CAF6E; }
.mc-badge-default { background: #EBF3FE; color: #5B8DEF; }
.mc-badge-upgrade { background: #FFF4E0; color: #B7791F; }
.mc-badge-size { background: #F5F5F5; color: #777; }
.mc-badge-state { background: #F5F5F5; color: #888; }
.mc-badge-state.state-running { background: #E7F6EA; color: #4CAF6E; }
.mc-badge-state.state-failed,
.mc-badge-state.state-incompatible { background: #FDEEEC; color: #DF4436; }
.mc-badge-state.state-disabled { background: #F5F5F5; color: #888; }
.mc-card-desc {
    margin: 0; font-size: 12px; line-height: 1.5; color: #777;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.mc-card-footer {
    margin-top: auto; padding-top: 4px;
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
}
.mc-card-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; }
.mc-card-actions { display: flex; align-items: center; gap: 6px; flex: none; }
.mc-btn {
    flex: none; padding: 5px 14px; border-radius: 14px; border: none;
    background: #F2F2F7; color: #3c3c43;
    font-size: 12px; font-weight: 600; line-height: 1.5; cursor: pointer;
    transition: background 0.15s, color 0.15s;
}
.mc-btn:hover:not(:disabled) { background: #E7E7EC; }
.mc-btn:disabled { background: #F5F5F5; color: #999; cursor: default; }
.mc-btn-primary { background: #EBF3FE; color: #5B8DEF; }
.mc-btn-primary:hover:not(:disabled) { background: #DCE9FC; }
.mc-btn-danger { background: #FDEEEC; color: #DF4436; }
.mc-btn-danger:hover:not(:disabled) { background: #FBE0DD; }
.mc-btn-default { background: #EBF3FE; color: #5B8DEF; }
.mc-btn-default:hover:not(:disabled) { background: #DCE9FC; }
.mc-btn-upgrade { background: #FFF4E0; color: #B7791F; }
.mc-btn-upgrade:hover:not(:disabled) { background: #FCE8C8; }
.mc-progress { margin-top: 8px; }
.mc-progress-bar {
    height: 5px; border-radius: 999px; background: #e9eef7; overflow: hidden;
}
.mc-progress-bar > span {
    display: block; height: 100%; border-radius: inherit;
    background: #5B8DEF; transition: width 0.2s ease;
}
.mc-progress-text { margin-top: 5px; font-size: 11px; color: #6b7a90; }

/* ---------- State blocks ---------- */
.mc-state {
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 8px; padding: 64px 24px; text-align: center; color: #8e8e93;
}
.mc-state-icon {
    width: 44px; height: 44px; border-radius: 13px;
    display: flex; align-items: center; justify-content: center;
    background: #f5f5f7; color: #8e8e93;
}
.mc-state-icon svg { width: 20px; height: 20px; }
.mc-state-title { margin: 0; font-size: 14px; font-weight: 600; color: #3c3c43; }
.mc-state-hint { margin: 0; font-size: 12.5px; color: #8e8e93; max-width: 380px; overflow-wrap: anywhere; }
.mc-state-error .mc-state-title { color: #b91c1c; }
.mc-state-btn { margin-top: 4px; }

${buildStatusCardCss("[data-theme='dark']")}

/* ---------- Toast ---------- */
.mc-toast {
    position: fixed; left: 50%; bottom: 28px; transform: translate(-50%, 8px);
    max-width: min(420px, calc(100vw - 48px));
    padding: 9px 16px; border-radius: 12px;
    background: #1d1d1f; color: #fff; font-size: 12.5px; line-height: 1.5;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
    opacity: 0; pointer-events: none; transition: opacity 0.18s, transform 0.18s;
    z-index: 9999; overflow-wrap: anywhere;
}
.mc-toast.visible { opacity: 1; transform: translate(-50%, 0); }
.mc-toast.is-error { background: #b91c1c; }

/* ---------- Dark theme ---------- */
[data-theme='dark'] .mc-root { background: #1e1e1e; color: #cccccc; }
[data-theme='dark'] .mc-header { background: #1e1e1e; border-bottom-color: rgba(255, 255, 255, 0.1); }
[data-theme='dark'] .mc-title-icon { background: rgba(59, 130, 246, 0.18); color: #93c5fd; }
[data-theme='dark'] .mc-title { color: #e4e4e4; }
[data-theme='dark'] .mc-summary { color: #9d9d9d; }
[data-theme='dark'] .mc-search-input {
    background: #333333; border-color: rgba(255, 255, 255, 0.16); color: #cccccc;
}
[data-theme='dark'] .mc-search-input:focus { background: #3a3a3a; border-color: #3b82f6; }
[data-theme='dark'] .mc-search-input::placeholder { color: #9d9d9d; }
[data-theme='dark'] .mc-search-glyph, [data-theme='dark'] .mc-search-clear { color: #9d9d9d; }
[data-theme='dark'] .mc-search-clear:hover { background: #3f3f46; color: #e4e4e4; }
[data-theme='dark'] .mc-refresh-btn { background: #333333; border-color: rgba(255, 255, 255, 0.18); color: #cccccc; }
[data-theme='dark'] .mc-refresh-btn:hover { background: #3f3f46; }
[data-theme='dark'] .mc-switch { color: #ababab; }
[data-theme='dark'] .mc-switch-slider { background: #3f3f46; }
[data-theme='dark'] .mc-switch-input:checked + .mc-switch-slider { background: #5B8DEF; }
[data-theme='dark'] .mc-switch-slider::after { background: #f2f2f7; }
[data-theme='dark'] .mc-toast { background: #3f3f46; color: #f2f2f7; }
[data-theme='dark'] .mc-toast.is-error { background: #b91c1c; }
[data-theme='dark'] .mc-connection { background: #222224; border-bottom-color: rgba(255, 255, 255, 0.1); color: #9d9d9d; }
[data-theme='dark'] .mc-connection-label { color: #9d9d9d; }
[data-theme='dark'] .mc-connection-value { background: #333333; color: #cccccc; }
[data-theme='dark'] .mc-copy-btn { background: #333333; border-color: rgba(255, 255, 255, 0.18); color: #cccccc; }
[data-theme='dark'] .mc-copy-btn:hover { background: #3f3f46; border-color: rgba(255, 255, 255, 0.28); }
[data-theme='dark'] .mc-banner-info { background: rgba(59, 130, 246, 0.14); border-color: rgba(59, 130, 246, 0.32); color: #93c5fd; }
[data-theme='dark'] .mc-banner-error { background: rgba(239, 68, 68, 0.14); border-color: rgba(239, 68, 68, 0.32); color: #fca5a5; }
[data-theme='dark'] .mc-banner-warn { background: rgba(245, 158, 11, 0.14); border-color: rgba(245, 158, 11, 0.32); color: #fcd34d; }
[data-theme='dark'] .mc-scroll::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.18); }
[data-theme='dark'] .mc-card { background: #252526; border-color: rgba(255, 255, 255, 0.18); }
[data-theme='dark'] .mc-card-title { color: #e4e4e4; }
[data-theme='dark'] .mc-card-meta-line { color: #ababab; }
[data-theme='dark'] .mc-card-sep { color: #636366; }
[data-theme='dark'] .mc-badge-installed { background: rgba(76, 175, 110, 0.18); color: #86efac; }
[data-theme='dark'] .mc-badge-default { background: rgba(96, 165, 250, 0.18); color: #93c5fd; }
[data-theme='dark'] .mc-badge-upgrade { background: rgba(245, 158, 11, 0.18); color: #fcd34d; }
[data-theme='dark'] .mc-badge-size { background: #3f3f46; color: #ababab; }
[data-theme='dark'] .mc-badge-state { background: #3f3f46; color: #ababab; }
[data-theme='dark'] .mc-badge-state.state-running { background: rgba(76, 175, 110, 0.18); color: #86efac; }
[data-theme='dark'] .mc-badge-state.state-failed,
[data-theme='dark'] .mc-badge-state.state-incompatible { background: rgba(239, 68, 68, 0.16); color: #fca5a5; }
[data-theme='dark'] .mc-card-desc { color: #9d9d9d; }
[data-theme='dark'] .mc-btn { background: #333333; color: #cccccc; }
[data-theme='dark'] .mc-btn:hover:not(:disabled) { background: #3f3f46; }
[data-theme='dark'] .mc-btn:disabled { background: #333333; color: #787878; }
[data-theme='dark'] .mc-btn-primary { background: rgba(96, 165, 250, 0.2); color: #93c5fd; }
[data-theme='dark'] .mc-btn-primary:hover:not(:disabled) { background: rgba(96, 165, 250, 0.3); }
[data-theme='dark'] .mc-btn-danger { background: rgba(223, 68, 54, 0.18); color: #f87171; }
[data-theme='dark'] .mc-btn-danger:hover:not(:disabled) { background: rgba(223, 68, 54, 0.28); }
[data-theme='dark'] .mc-btn-default { background: rgba(96, 165, 250, 0.2); color: #93c5fd; }
[data-theme='dark'] .mc-btn-default:hover:not(:disabled) { background: rgba(96, 165, 250, 0.3); }
[data-theme='dark'] .mc-btn-upgrade { background: rgba(245, 158, 11, 0.2); color: #fcd34d; }
[data-theme='dark'] .mc-btn-upgrade:hover:not(:disabled) { background: rgba(245, 158, 11, 0.3); }
[data-theme='dark'] .mc-progress-bar { background: #333a46; }
[data-theme='dark'] .mc-progress-text { color: #9d9d9d; }
[data-theme='dark'] .mc-state { color: #9d9d9d; }
[data-theme='dark'] .mc-state-icon { background: #333333; color: #9d9d9d; }
[data-theme='dark'] .mc-state-title { color: #e4e4e4; }
[data-theme='dark'] .mc-state-hint { color: #9d9d9d; }
[data-theme='dark'] .mc-state-error .mc-state-title { color: #fca5a5; }
[data-theme='dark'] .mc-seg-control { background: #333; }
[data-theme='dark'] .mc-seg-item { color: rgba(255, 255, 255, .58); }
[data-theme='dark'] .mc-seg-item:hover { color: rgba(255, 255, 255, .82); }
[data-theme='dark'] .mc-seg-item.active { color: #fff; background: #252526; box-shadow: none; }
[data-theme='dark'] .mc-card:hover { border-color: rgba(96, 165, 250, .38); box-shadow: 0 6px 20px rgba(0, 0, 0, .28); }
`;

class ModelCapsuleEntryWidget extends HTMLElement {
    constructor() {
        super();
        this._t = createTranslatorForModelCapsule();
        this._locale = undefined;
        this._models = [];
        this._warnings = [];
        this._keyword = '';
        this._category = 'all';
        this._loading = true;
        this._loadError = '';
        this._actionError = '';
        this._serviceState = initialState();
        this._apiInfo = null;
        this._wasReady = false;
        this._progress = new Map();
        this._busy = new Map();
        this._loadPromise = null;
        this._serviceEnabled = true;
        this._switchBusy = false;
        this._stats = null;
        this._statsSignature = '';
        this._statsDirty = false;
        this._statsTimer = null;
        this._statsRequest = null;
        this._statsResetting = false;
        this._detailModelId = null;
        this._detailCard = null;
        this._toastTimer = null;
        this._localeUnsubscribers = [];
        this._eventUnsubscribers = [];
        this._onThemeChange = (event) => {
            const effective = event?.detail?.effective;
            if (effective !== 'dark' && effective !== 'light') return;
            if (this._detailCard) this._detailCard.dataset.theme = effective;
        };
        this._onVisibilityChange = () => {
            if (!this.isConnected || this._isPageHidden()) return;
            void this._refreshStats();
        };
        this._onClick = (event) => {
            const target = event.target instanceof Element ? event.target.closest('[data-mc-tab]') : null;
            if (target) {
                this._setCategory(target.dataset.mcTab || 'all');
                return;
            }
            const actionTarget = event.target instanceof Element ? event.target.closest('[data-mc-action]') : null;
            if (actionTarget) {
                const action = actionTarget.dataset.mcAction;
                const id = actionTarget.dataset.mcId;
                if (action === 'install' && id) void this._install(id);
                else if (action === 'upgrade' && id) void this._upgrade(id);
                else if (action === 'uninstall' && id) void this._uninstall(id);
                else if (action === 'set-default' && id) void this._setDefault(id);
                else if (action === 'copy' && actionTarget.dataset.mcCopy)
                    void this._copyConnection(actionTarget.dataset.mcCopy, actionTarget);
                else if (action === 'retry-service') void this._retryService();
                else if (action === 'reload') void this._loadModels();
                else if (action === 'reset-stats') void this._resetStats();
                return;
            }
            const cardTarget = event.target instanceof Element ? event.target.closest('.mc-card') : null;
            const modelId = cardTarget?.dataset?.mcModelId;
            if (modelId && !this._busy.has(modelId)) void this._openModelDetail(modelId);
        };
    }

    async connectedCallback() {
        let setting;
        try {
            setting = await window.settingAPI?.loadSettingObject?.();
        } catch {
            setting = undefined;
        }
        this._applyLocaleSetting(setting);
        if (!this.isConnected) return;
        this._subscribeLocaleChanges();
        this._injectStyles();
        this._mount();
        this.addEventListener('click', this._onClick);
        document.addEventListener(OPENDESK_THEME_CHANGED, this._onThemeChange);
        document.addEventListener('visibilitychange', this._onVisibilityChange);
        void this._loadApiInfo();
        void this._refreshStats();
        this._startStatsPolling();
        await this._subscribeEvents();
        if (!this.isConnected) return;
        try {
            const enabled = await callApp('getServiceEnabled');
            this._serviceEnabled = enabled !== false;
            if (!this.isConnected) return;
            this._renderSwitch();
            if (!this._serviceEnabled) {
                this._wasReady = false;
                this._renderSummary();
                this._renderNotices();
                this._renderGrid();
                this._renderConnectionInfo();
                this._renderStatusCard();
                return;
            }
            const state = await callApp('getServiceState');
            if (!this.isConnected) return;
            this._applyServiceState(state, false);
            if (state?.status === 'idle') {
                void this._retryService();
            } else if (state?.status === 'ready') {
                void this._loadModels();
            }
        } catch (error) {
            this._actionError = error?.message || String(error);
            this._renderNotices();
            this._renderGrid();
        }
    }

    disconnectedCallback() {
        this.removeEventListener('click', this._onClick);
        document.removeEventListener(OPENDESK_THEME_CHANGED, this._onThemeChange);
        document.removeEventListener('visibilitychange', this._onVisibilityChange);
        if (this._toastTimer) {
            clearTimeout(this._toastTimer);
            this._toastTimer = null;
        }
        if (this._statsTimer) {
            clearInterval(this._statsTimer);
            this._statsTimer = null;
        }
        if (this._detailCard) {
            this._detailCard.remove();
            this._detailCard = null;
        }
        this._detailModelId = null;
        for (const unsubscribe of this._localeUnsubscribers) unsubscribe?.();
        this._localeUnsubscribers = [];
        for (const unsubscribe of this._eventUnsubscribers) unsubscribe?.();
        this._eventUnsubscribers = [];
    }

    // ── 服务统计（底部状态卡片） ─────────────────────────────────────────────

    _startStatsPolling() {
        if (this._statsTimer) return;
        const tick = () => {
            if (!this.isConnected) {
                if (this._statsTimer) {
                    clearInterval(this._statsTimer);
                    this._statsTimer = null;
                }
                return;
            }
            if (this._isPageHidden()) return;
            void this._refreshStats();
        };
        this._statsTimer = setInterval(tick, 15000);
        // Node 测试环境：unref 避免定时器阻塞进程退出
        if (typeof this._statsTimer === 'object' && typeof this._statsTimer?.unref === 'function') {
            this._statsTimer.unref();
        }
    }

    _isPageHidden() {
        return typeof document !== 'undefined' && document.visibilityState === 'hidden';
    }

    /** 更新缓存统计并返回是否有变化，避免数据没变时反复重建状态卡片/详情弹窗 */
    _setStats(stats) {
        const normalized = stats && typeof stats === 'object' ? stats : null;
        const signature = normalized ? JSON.stringify(normalized) : '';
        if (signature === this._statsSignature) return false;
        this._statsSignature = signature;
        this._stats = normalized;
        return true;
    }

    _refreshStats() {
        if (this._statsRequest) return this._statsRequest;
        if (this._isPageHidden()) return Promise.resolve();
        this._statsRequest = callApp('getServiceStats')
            .then((stats) => {
                if (!this.isConnected) return;
                if (this._setStats(stats)) this._statsDirty = true;
            })
            .catch(() => {
                if (!this.isConnected) return;
                if (this._setStats(null)) this._statsDirty = true;
            })
            .finally(() => {
                this._statsRequest = null;
                if (!this.isConnected) return;
                if (!this._statsDirty) return;
                this._statsDirty = false;
                this._renderStatusCard();
                if (this._detailModelId) this._renderModelDetail();
            });
        return this._statsRequest;
    }

    // ── 模型详情弹窗 ─────────────────────────────────────────────────────────

    _removeModelDetail() {
        if (this._detailCard) {
            this._detailCard.remove();
            this._detailCard = null;
        }
        this._detailModelId = null;
    }

    _handleDetailAction(event) {
        const action = event?.detail?.id || '';
        const id = this._detailModelId;
        if (!id) return;
        if (action === 'close') {
            this._removeModelDetail();
            return;
        }
        if (action === 'install') {
            this._removeModelDetail();
            void this._install(id);
            return;
        }
        if (action === 'upgrade') {
            this._removeModelDetail();
            void this._upgrade(id);
            return;
        }
        if (action === 'uninstall') {
            this._removeModelDetail();
            void this._uninstall(id);
            return;
        }
        if (action === 'set-default') {
            this._removeModelDetail();
            void this._setDefault(id);
        }
    }

    async _openModelDetail(id) {
        if (this._busy.has(String(id))) return;
        const model = this._models.find((item) => String(item.id ?? '') === String(id));
        if (!model) return;
        this._detailModelId = String(id);
        this._renderModelDetail();
        if (this._serviceEnabled && this._serviceState.status === 'ready') {
            await this._refreshStats();
        }
    }

    _detailStateText(model, stats) {
        const state = String(stats?.state || model?.installedState || '');
        if (!state) return this._t('renderer.modelcapsule.notInstalled');
        const key = `renderer.modelcapsule.state.${state}`;
        const text = this._t(key);
        return text === key ? state : text;
    }

    _buildDetailModel(model, stats) {
        const id = String(model.id ?? '');
        const name = String(model.name ?? id);
        const type = String(model.type ?? '');
        const typeKey = `renderer.modelcapsule.category.${type.toLowerCase()}`;
        const typeText = type ? (this._t(typeKey) === typeKey ? type : this._t(typeKey)) : '—';
        const totalSize = formatBytes((Number(model.size) || 0) + (Number(model.weightBytes) || 0)) || '—';
        const stateLabel = model.installed
            ? this._detailStateText(model, stats)
            : this._t('renderer.modelcapsule.notInstalled');
        const metadata = [
            { label: this._t('renderer.modelcapsule.detail.metaId'), value: id || '—' },
            { label: this._t('renderer.modelcapsule.detail.metaType'), value: typeText },
            {
                label: this._t('renderer.modelcapsule.detail.metaVersion'),
                value: model.version ? `v${model.version}` : '—'
            }
        ];
        if (model.installed && model.installedVersion && model.hasUpgrade) {
            metadata.push({
                label: this._t('renderer.modelcapsule.detail.metaInstalledVersion'),
                value: `v${model.installedVersion}`
            });
        }
        metadata.push(
            { label: this._t('renderer.modelcapsule.detail.metaSize'), value: totalSize },
            { label: this._t('renderer.modelcapsule.detail.metaState'), value: stateLabel },
            {
                label: this._t('renderer.modelcapsule.detail.metaDefault'),
                value: model.installed
                    ? model.isDefault
                        ? this._t('renderer.modelcapsule.detail.yes')
                        : this._t('renderer.modelcapsule.detail.no')
                    : '—'
            }
        );
        const tags = Array.isArray(model.tags)
            ? model.tags.filter((tag) => typeof tag === 'string' && tag.length > 0)
            : [];
        let extraSectionsHtml = tags.length
            ? `<section class="detail-section"><div class="detail-section-label">${escapeHtml(
                  this._t('renderer.modelcapsule.detail.tagsLabel')
              )}</div><div class="detail-resources">${tags
                  .map((tag) => `<span class="detail-resource-tag">${escapeHtml(tag)}</span>`)
                  .join('')}</div></section>`
            : '';
        const usage = {
            requestsTotal: Number(stats?.requestsTotal) || 0,
            failuresTotal: Number(stats?.failuresTotal) || 0,
            promptTokens: Number(stats?.promptTokens) || 0,
            completionTokens: Number(stats?.completionTokens) || 0,
            totalTokens: Number(stats?.totalTokens) || 0,
            prefillMs: Number(stats?.prefillMs) || 0,
            decodeMs: Number(stats?.decodeMs) || 0,
            timedRequests: Number(stats?.timedRequests) || 0,
            timedPromptTokens: Number(stats?.timedPromptTokens) || 0,
            timedCompletionTokens: Number(stats?.timedCompletionTokens) || 0,
            hourly: Array.isArray(stats?.hourly) ? stats.hourly : []
        };
        const points = model.installed ? this._chartPoints(usage.hourly) : [];
        if (model.installed) {
            const health = this._modelHealth(model, stats);
            // capsule 上报的 rss_mb 单位是 MB，formatBytes 接收字节
            const rssMb = Number(stats?.rssMb) || 0;
            const rssText = rssMb > 0 ? formatBytes(rssMb * 1024 * 1024) || `${rssMb} MB` : '—';
            const meta = this._t('renderer.modelcapsule.stats.modelMeta', {
                rss: rssText,
                uptime: this._formatUptime(Number(stats?.uptimeSeconds) || 0)
            });
            const inner = this._statusCardInner({ health, meta, usage, points });
            extraSectionsHtml += `<style>${buildStatusCardCss(
                ":host([data-theme='dark'])"
            )}</style><section class="detail-section mc-detail-status"><div class="detail-section-label">${escapeHtml(
                this._t('renderer.modelcapsule.detail.metricsLabel')
            )}</div><div class="mc-status-card mc-status-card--inline" data-role="model-status-card">${inner}</div></section>`;
        }
        const actions = [];
        if (model.installed) {
            if (model.hasUpgrade) {
                actions.push({
                    id: 'upgrade',
                    label: this._t('renderer.modelcapsule.upgrade'),
                    variant: 'primary'
                });
            }
            if (model.modelType && !model.isDefault) {
                actions.push({ id: 'set-default', label: this._t('renderer.modelcapsule.setDefault') });
            }
            actions.push({
                id: 'uninstall',
                label: this._t('renderer.modelcapsule.uninstall'),
                variant: 'danger'
            });
        } else {
            actions.push({
                id: 'install',
                label: this._t('renderer.modelcapsule.install'),
                variant: 'primary'
            });
        }
        actions.push({ id: 'close', label: this._t('renderer.modelcapsule.detail.close') });
        const subtitleParts = [id];
        if (type) subtitleParts.push(typeText);
        if (model.version) subtitleParts.push(`v${model.version}`);
        return {
            cardModel: {
                id,
                name,
                subtitle: subtitleParts.filter(Boolean).join(' · '),
                closeLabel: this._t('renderer.modelcapsule.detail.close'),
                description:
                    typeof model.description === 'string' && model.description.trim() ? model.description : undefined,
                descriptionLabel: this._t('renderer.modelcapsule.detail.descriptionLabel'),
                metadata,
                metadataLabel: this._t('renderer.modelcapsule.detail.metadataLabel'),
                extraSectionsHtml,
                actions
            },
            points
        };
    }

    _renderModelDetail() {
        const id = this._detailModelId;
        if (!id || !this.isConnected) return;
        const model = this._models.find((item) => String(item.id ?? '') === id);
        if (!model) {
            this._removeModelDetail();
            return;
        }
        const stats = (this._stats?.models || []).find((item) => item.id === id) || null;
        const { cardModel, points } = this._buildDetailModel(model, stats);
        const theme = document.documentElement.dataset.theme || this.dataset.theme || 'light';
        let card = this._detailCard;
        if (!card || !card.isConnected) {
            card = document.createElement('skill-detail-card');
            card.className = 'mc-detail-card';
            card.dataset.theme = theme;
            card.addEventListener('skill-detail-action', (event) => this._handleDetailAction(event));
            this.appendChild(card);
            this._detailCard = card;
        } else if (card.dataset.theme !== theme) {
            card.dataset.theme = theme;
        }
        card.model = cardModel;
        if (card.shadowRoot) this._bindChartHover(card.shadowRoot, points);
    }

    // ── 语言 ────────────────────────────────────────────────────────────────

    _applyLocaleSetting(setting) {
        this._locale = resolveRendererLocale(setting);
        this._t = createTranslatorForModelCapsule(setting);
    }

    _subscribeLocaleChanges() {
        if (this._localeUnsubscribers.length > 0) return;
        const unsubscribeSetting = window.settingAPI?.onSettingChanged?.((setting) => {
            if (!this.isConnected) return;
            if (resolveRendererLocale(setting) === this._locale) return;
            this._applyLocaleSetting(setting);
            this._renderTexts();
            this._renderSummary();
            this._renderNotices();
            this._renderGrid();
        });
        const unsubscribeLocalePacks = onLocalePacksChanged(() => {
            if (!this.isConnected) return;
            void window.settingAPI
                ?.loadSettingObject?.()
                .then((setting) => {
                    if (!this.isConnected) return;
                    this._applyLocaleSetting(setting);
                    this._renderTexts();
                    this._renderSummary();
                    this._renderNotices();
                    this._renderGrid();
                })
                .catch(() => {});
        });
        this._localeUnsubscribers = [unsubscribeSetting, unsubscribeLocalePacks];
    }

    async _subscribeEvents() {
        const subscribe = async (eventName, handler) => {
            try {
                const unsubscribe = await window.applicationAPI?.subscribe?.(eventName, handler);
                if (typeof unsubscribe === 'function') {
                    this._eventUnsubscribers.push(unsubscribe);
                }
            } catch (error) {
                console.warn(`[modelcapsule] subscribe ${eventName} failed`, error);
            }
        };
        await Promise.all([
            subscribe('serviceStateChanged', (state) => {
                if (!this.isConnected) return;
                this._applyServiceState(state, true);
            }),
            subscribe('modelsChanged', () => {
                if (!this.isConnected) return;
                void this._loadModels();
            }),
            subscribe('installProgress', (event) => {
                if (!this.isConnected || !event || typeof event !== 'object') return;
                const id = typeof event.id === 'string' ? event.id : '';
                if (!id) return;
                this._progress.set(id, event);
                this._updateCardProgress(id, event);
            })
        ]);
    }

    // ── 服务状态 ────────────────────────────────────────────────────────────

    async _loadApiInfo() {
        try {
            const info = await callApp('getApiInfo');
            if (!this.isConnected || !info) return;
            this._apiInfo = {
                baseUrl: typeof info.baseUrl === 'string' ? info.baseUrl : '',
                apiKey: typeof info.apiKey === 'string' ? info.apiKey : ''
            };
            this._renderConnectionInfo();
        } catch (error) {
            console.warn('[modelcapsule] load API endpoint info failed', error);
        }
    }

    async _copyConnection(kind, button) {
        const value = kind === 'key' ? this._apiInfo?.apiKey : this._apiInfo?.baseUrl;
        if (!value) return;
        try {
            await navigator.clipboard?.writeText(value);
        } catch {
            return;
        }
        if (!button || !button.isConnected) return;
        button.textContent = this._t('renderer.modelcapsule.connection.copied');
        setTimeout(() => {
            if (button.isConnected) button.textContent = this._t('renderer.modelcapsule.connection.copy');
        }, 1500);
    }

    _renderConnectionInfo() {
        const container = this.querySelector('.mc-connection');
        if (!container) return;
        const info = this._apiInfo;
        container.hidden = !info || !this._serviceEnabled;
        if (!info || !this._serviceEnabled) return;
        const baseLabel = container.querySelector('[data-role="api-base-label"]');
        const baseValue = container.querySelector('[data-role="api-base"]');
        const keyLabel = container.querySelector('[data-role="api-key-label"]');
        const keyValue = container.querySelector('[data-role="api-key"]');
        if (baseLabel) baseLabel.textContent = this._t('renderer.modelcapsule.connection.baseUrl');
        if (baseValue) baseValue.textContent = info.baseUrl;
        if (keyLabel) keyLabel.textContent = this._t('renderer.modelcapsule.connection.apiKey');
        if (keyValue) keyValue.textContent = info.apiKey;
        for (const button of container.querySelectorAll('.mc-copy-btn')) {
            button.textContent = this._t('renderer.modelcapsule.connection.copy');
        }
    }

    _applyServiceState(state, allowLoad) {
        this._serviceState = { ...initialState(), ...(state || {}) };
        if (!this._serviceEnabled) {
            this._wasReady = false;
            this._renderNotices();
            this._renderGrid();
            this._renderStatusCard();
            return;
        }
        const ready = this._serviceState.status === 'ready';
        if (ready && allowLoad && !this._wasReady) {
            void this._loadModels();
        }
        this._wasReady = ready;
        this._renderNotices();
        this._renderGrid();
        this._renderStatusCard();
        if (ready) void this._refreshStats();
    }

    async _retryService() {
        if (!this._serviceEnabled) return;
        this._actionError = '';
        this._renderNotices();
        try {
            const state = await callApp('startService');
            this._applyServiceState(state, true);
            if (state?.status === 'ready') {
                await this._loadModels();
            }
        } catch (error) {
            this._actionError = error?.message || String(error);
            this._renderNotices();
            this._renderGrid();
        }
    }

    // ── 数据 ────────────────────────────────────────────────────────────────

    _loadModels() {
        if (!this._serviceEnabled) return Promise.resolve();
        if (this._loadPromise) return this._loadPromise;
        this._loading = true;
        this._loadError = '';
        this._renderSummary();
        this._renderGrid();
        this._loadPromise = callApp('listModels')
            .then((result) => {
                this._models = Array.isArray(result?.models) ? result.models : [];
                this._warnings = Array.isArray(result?.warnings) ? result.warnings : [];
            })
            .catch((error) => {
                console.error('loading model capsules failed', error);
                this._loadError = error?.message || String(error);
                this._models = [];
                this._warnings = [];
            })
            .finally(() => {
                this._loading = false;
                this._loadPromise = null;
                this._renderSummary();
                this._renderNotices();
                this._renderGrid();
            });
        return this._loadPromise;
    }

    async _install(id) {
        if (this._busy.has(id)) return;
        this._actionError = '';
        this._busy.set(id, 'installing');
        this._progress.set(id, { id, status: 'installing', phase: 'queued' });
        this._renderNotices();
        this._renderGrid();
        try {
            await callApp('installModel', id);
            this._progress.delete(id);
            await this._loadModels();
        } catch (error) {
            console.error('installing model capsule failed', error);
            this._actionError = error?.message || String(error);
            this._progress.delete(id);
        } finally {
            this._busy.delete(id);
            this._renderNotices();
            this._renderGrid();
        }
    }

    async _upgrade(id) {
        if (this._busy.has(id)) return;
        this._actionError = '';
        this._busy.set(id, 'upgrading');
        this._progress.set(id, { id, status: 'upgrading', phase: 'queued' });
        this._renderNotices();
        this._renderGrid();
        try {
            await callApp('upgradeModel', id);
            this._progress.delete(id);
            await this._loadModels();
        } catch (error) {
            console.error('upgrading model capsule failed', error);
            this._actionError = error?.message || String(error);
            this._progress.delete(id);
        } finally {
            this._busy.delete(id);
            this._renderNotices();
            this._renderGrid();
        }
    }

    async _uninstall(id) {
        if (this._busy.has(id)) return;
        const model = this._models.find((item) => item.id === id);
        const name = model?.name || id;
        const confirmed = await showConfirmModal({
            variant: 'warn',
            title: this._t('renderer.modelcapsule.uninstallTitle'),
            message: escapeHtml(this._t('renderer.modelcapsule.uninstallMessage', { name })),
            confirmText: this._t('renderer.modelcapsule.uninstallConfirm'),
            cancelText: this._t('renderer.modelcapsule.cancel')
        });
        if (!confirmed) return;
        this._actionError = '';
        this._busy.set(id, 'uninstalling');
        this._renderNotices();
        this._renderGrid();
        try {
            await callApp('uninstallModel', id);
            await this._loadModels();
        } catch (error) {
            console.error('uninstalling model capsule failed', error);
            this._actionError = error?.message || String(error);
        } finally {
            this._busy.delete(id);
            this._renderNotices();
            this._renderGrid();
        }
    }

    async _setDefault(id) {
        if (this._busy.has(id)) return;
        this._actionError = '';
        this._busy.set(id, 'default');
        this._renderNotices();
        this._renderGrid();
        try {
            const result = await callApp('setDefaultModel', id);
            if (result && Array.isArray(result.models)) {
                this._models = result.models;
                this._warnings = Array.isArray(result.warnings) ? result.warnings : [];
            } else {
                await this._loadModels();
            }
            const model = this._models.find((item) => item.id === id);
            const name = model?.name || id;
            this._showToast(this._t('renderer.modelcapsule.toast.defaultSuccess', { name }));
        } catch (error) {
            console.error('setting default model failed', error);
            this._actionError = error?.message || String(error);
        } finally {
            this._busy.delete(id);
            this._renderSummary();
            this._renderNotices();
            this._renderGrid();
        }
    }

    // ── 渲染 ────────────────────────────────────────────────────────────────

    _injectStyles() {
        if (document.getElementById('modelcapsule-custom-css')) return;
        const style = document.createElement('style');
        style.id = 'modelcapsule-custom-css';
        style.textContent = STYLE;
        document.head.appendChild(style);
    }

    _mount() {
        this.innerHTML = `
            <div class="mc-root">
                <header class="mc-header">
                    <div class="mc-title-row">
                        <div class="mc-title-icon">${icon('cube')}</div>
                        <h1 class="mc-title"></h1>
                        <div class="mc-summary"></div>
                    </div>
                    <div class="mc-seg-row">
                        <div class="mc-seg-control" role="tablist"></div>
                        <div class="mc-actions">
                            <div class="mc-search">
                                <span class="mc-search-glyph">${icon('search')}</span>
                                <input class="mc-search-input" type="text" spellcheck="false" autocomplete="off">
                                <button class="mc-search-clear" type="button">${icon('close')}</button>
                            </div>
                            <label class="mc-switch" title="">
                                <input class="mc-switch-input" type="checkbox" role="switch">
                                <span class="mc-switch-slider"></span>
                                <span class="mc-switch-label"></span>
                            </label>
                            <button class="mc-refresh-btn" type="button">${icon('refresh')}</button>
                        </div>
                    </div>
                </header>
                <div class="mc-connection" hidden>
                    <div class="mc-connection-item">
                        <span class="mc-connection-label" data-role="api-base-label"></span>
                        <code class="mc-connection-value" data-role="api-base"></code>
                        <button class="mc-copy-btn" type="button" data-mc-action="copy" data-mc-copy="base"></button>
                    </div>
                    <div class="mc-connection-item">
                        <span class="mc-connection-label" data-role="api-key-label"></span>
                        <code class="mc-connection-value" data-role="api-key"></code>
                        <button class="mc-copy-btn" type="button" data-mc-action="copy" data-mc-copy="key"></button>
                    </div>
                </div>
                <div class="mc-banners">
                    <div class="mc-banner mc-banner-info" data-role="service-info" hidden></div>
                    <div class="mc-banner mc-banner-error" data-role="service-error" hidden></div>
                    <div class="mc-banner mc-banner-warn" data-role="warnings" hidden></div>
                    <div class="mc-banner mc-banner-error" data-role="action-error" hidden></div>
                </div>
                <div class="mc-scroll">
                    <div class="mc-grid"></div>
                </div>
                <div class="mc-status-dock">
                    <section class="mc-status-card" data-role="status-card"></section>
                </div>
                <div class="mc-toast" role="status" aria-live="polite"></div>
            </div>
        `;
        this._searchInput = this.querySelector('.mc-search-input');
        this._searchBox = this.querySelector('.mc-search');
        this._switchBox = this.querySelector('.mc-switch');
        this._switchInput = this.querySelector('.mc-switch-input');
        this._switchInput?.addEventListener('change', () => {
            if (this._switchBusy) {
                this._renderSwitch();
                return;
            }
            void this._toggleService(!!this._switchInput?.checked);
        });
        const clearButton = this.querySelector('.mc-search-clear');
        this._searchInput?.addEventListener('input', () => {
            this._keyword = (this._searchInput.value || '').trim().toLowerCase();
            this._searchBox?.classList.toggle('has-value', !!this._searchInput.value);
            this._renderGrid();
        });
        clearButton?.addEventListener('click', () => {
            if (!this._searchInput) return;
            this._searchInput.value = '';
            this._keyword = '';
            this._searchBox?.classList.remove('has-value');
            this._renderGrid();
            this._searchInput.focus();
        });
        this.querySelector('.mc-refresh-btn')?.addEventListener('click', () => {
            if (!this._serviceEnabled) return;
            void this._refreshStats();
            if (this._serviceState.status === 'ready') void this._loadModels();
            else void this._retryService();
        });
        this._renderTexts();
        this._renderSummary();
        this._renderSwitch();
        this._renderNotices();
        this._renderGrid();
        this._renderStatusCard();
    }

    _renderTexts() {
        const title = this.querySelector('.mc-title');
        if (title) title.textContent = this._t('renderer.modelcapsule.title');
        const input = this.querySelector('.mc-search-input');
        if (input) input.setAttribute('placeholder', this._t('renderer.modelcapsule.searchPlaceholder'));
        const clear = this.querySelector('.mc-search-clear');
        if (clear) {
            clear.setAttribute('title', this._t('renderer.modelcapsule.searchPlaceholder'));
            clear.setAttribute('aria-label', this._t('renderer.modelcapsule.searchPlaceholder'));
        }
        const refresh = this.querySelector('.mc-refresh-btn');
        if (refresh) {
            refresh.setAttribute('title', this._t('renderer.modelcapsule.refresh'));
            refresh.setAttribute('aria-label', this._t('renderer.modelcapsule.refresh'));
        }
        const switchLabel = this.querySelector('.mc-switch-label');
        if (switchLabel) switchLabel.textContent = this._t('renderer.modelcapsule.serviceSwitch');
        if (this._switchBox) this._switchBox.setAttribute('title', this._t('renderer.modelcapsule.serviceSwitchTitle'));
        if (this._switchInput)
            this._switchInput.setAttribute('aria-label', this._t('renderer.modelcapsule.serviceSwitchTitle'));
        this._renderConnectionInfo();
        this._renderStatusCard();
    }

    _formatCount(value) {
        const n = Number(value) || 0;
        try {
            return new Intl.NumberFormat(this._locale || undefined, {
                notation: 'compact',
                maximumFractionDigits: 1
            }).format(n);
        } catch {
            return n.toLocaleString();
        }
    }

    _formatInteger(value) {
        const n = Math.round(Number(value) || 0);
        try {
            return new Intl.NumberFormat(this._locale || undefined).format(n);
        } catch {
            return n.toLocaleString();
        }
    }

    _formatUptime(seconds) {
        const s = Math.max(0, Math.floor(Number(seconds) || 0));
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const unit = (value, name) => {
            try {
                return new Intl.NumberFormat(this._locale || undefined, {
                    style: 'unit',
                    unit: name,
                    unitDisplay: 'narrow'
                }).format(value);
            } catch {
                return `${value}${name.charAt(0)}`;
            }
        };
        if (h > 0) return `${unit(h, 'hour')} ${unit(m, 'minute')}`;
        if (m > 0) return `${unit(m, 'minute')} ${unit(s % 60, 'second')}`;
        return unit(s, 'second');
    }

    _formatLatency(ms) {
        const value = Number(ms) || 0;
        if (value <= 0) return '—';
        return this._formatInteger(value);
    }

    _formatSpeed(tps) {
        const value = Number(tps) || 0;
        if (value <= 0) return '—';
        return this._formatInteger(value);
    }

    _healthState() {
        if (!this._serviceEnabled) return { tone: 'off', key: 'renderer.modelcapsule.health.off' };
        const status = this._serviceState.status;
        if (status === 'error') return { tone: 'error', key: 'renderer.modelcapsule.health.error' };
        if (status !== 'ready') return { tone: 'pending', key: 'renderer.modelcapsule.health.pending' };
        const stats = this._stats;
        const requests = Number(stats?.requestsTotal) || 0;
        const failures = Number(stats?.failuresTotal) || 0;
        if (failures > 0 && requests > 0 && failures / (requests + failures) > 0.2) {
            return { tone: 'degraded', key: 'renderer.modelcapsule.health.degraded' };
        }
        return { tone: 'ok', key: 'renderer.modelcapsule.health.ok' };
    }

    _modelHealth(model, stats) {
        const state = String(stats?.state || model?.installedState || 'idle');
        const labelFor = (key, fallback) => {
            const text = this._t(`renderer.modelcapsule.state.${key}`);
            return text === `renderer.modelcapsule.state.${key}` ? fallback : text;
        };
        if (state === 'running') return { tone: 'ok', label: labelFor('running', state) };
        if (state === 'launching') return { tone: 'pending', label: labelFor('launching', state) };
        if (state === 'idle') return { tone: 'ok', label: labelFor('idle', state) };
        if (state === 'failed' || state === 'incompatible') {
            return { tone: 'error', label: labelFor(state, state) };
        }
        if (state === 'disabled') return { tone: 'off', label: labelFor('disabled', state) };
        return { tone: 'off', label: state };
    }

    _usageMetrics(usage) {
        const u = usage || {};
        const timed = Number(u.timedRequests) || 0;
        const prefillMs = Number(u.prefillMs) || 0;
        const decodeMs = Number(u.decodeMs) || 0;
        // 速度均值只使用与耗时统计同批的 token，避免历史累计 token 混入导致虚高
        const timedPromptTokens = Number(u.timedPromptTokens) || 0;
        const timedCompletionTokens = Number(u.timedCompletionTokens) || 0;
        const avgTtft = timed > 0 ? prefillMs / timed : 0;
        const prefillTps = prefillMs > 0 ? timedPromptTokens / (prefillMs / 1000) : 0;
        const decodeTps = decodeMs > 0 ? timedCompletionTokens / (decodeMs / 1000) : 0;
        return [
            {
                value: this._formatCount(Number(u.requestsTotal) || 0),
                label: this._t('renderer.modelcapsule.stats.requests')
            },
            {
                value: this._formatCount(Number(u.totalTokens) || 0),
                label: this._t('renderer.modelcapsule.stats.tokens')
            },
            {
                value: this._formatLatency(avgTtft),
                label: this._t('renderer.modelcapsule.stats.avgTtft')
            },
            {
                value: this._formatSpeed(prefillTps),
                label: this._t('renderer.modelcapsule.stats.avgPrefillSpeed')
            },
            {
                value: this._formatSpeed(decodeTps),
                label: this._t('renderer.modelcapsule.stats.avgDecodeSpeed')
            }
        ];
    }

    _chartPoints(hourly) {
        if (!Array.isArray(hourly)) return [];
        return hourly
            .map((item) => ({ hourStart: Number(item?.hourStart) || 0, requests: Number(item?.requests) || 0 }))
            .filter((item) => item.hourStart > 0)
            .sort((a, b) => a.hourStart - b.hourStart)
            .slice(-12);
    }

    _chartInnerHtml(points) {
        if (!Array.isArray(points) || points.length === 0) {
            return `<div class="mc-chart-empty">${escapeHtml(this._t('renderer.modelcapsule.stats.chartEmpty'))}</div>`;
        }
        const W = 240;
        const H = 64;
        const padX = 2;
        const padY = 8;
        const max = Math.max(1, ...points.map((p) => p.requests));
        const stepX = points.length > 1 ? (W - padX * 2) / (points.length - 1) : 0;
        const coords = points.map((p, i) => {
            const x = points.length > 1 ? padX + i * stepX : W / 2;
            const y = H - padY - (p.requests / max) * (H - padY * 2);
            return [x, y];
        });
        const linePath = coords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
        const first = coords[0];
        const last = coords[coords.length - 1];
        const areaPath = `${linePath} L${last[0].toFixed(1)} ${H - padY} L${first[0].toFixed(1)} ${H - padY} Z`;
        return `<svg class="mc-chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${escapeHtml(
            this._t('renderer.modelcapsule.stats.chartTitle')
        )}">
            <defs>
                <linearGradient id="mc-chart-fill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stop-color="#5B8DEF" stop-opacity="0.32"/>
                    <stop offset="100%" stop-color="#5B8DEF" stop-opacity="0.02"/>
                </linearGradient>
            </defs>
            <line x1="${padX}" y1="${H - padY}" x2="${W - padX}" y2="${H - padY}" stroke="currentColor" stroke-opacity="0.12" stroke-width="1" vector-effect="non-scaling-stroke"/>
            <path d="${areaPath}" fill="url(#mc-chart-fill)"/>
            <path d="${linePath}" fill="none" stroke="#5B8DEF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
            <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="2.4" fill="#5B8DEF" vector-effect="non-scaling-stroke"/>
        </svg>
        <div class="mc-chart-dot" aria-hidden="true"></div>
        <div class="mc-chart-tip" hidden></div>`;
    }

    _statusCardInner(view) {
        const healthLabel = view.health.label ? view.health.label : this._t(view.health.key);
        const metricsHtml = this._usageMetrics(view.usage)
            .map(
                (metric) =>
                    `<div class="mc-metric"><div class="mc-metric-value">${escapeHtml(metric.value)}</div><div class="mc-metric-label">${escapeHtml(metric.label)}</div></div>`
            )
            .join('');
        const totalHourlyRequests = view.points.reduce((sum, item) => sum + (Number(item.requests) || 0), 0);
        return `
            <div class="mc-status-main">
                <div class="mc-status-head">
                    <span class="mc-status-title">${escapeHtml(this._t(view.titleKey || 'renderer.modelcapsule.stats.title'))}</span>
                    <span class="mc-health mc-health--${view.health.tone}">
                        <span class="mc-health-dot"></span>${escapeHtml(healthLabel)}
                    </span>
                    <span class="mc-status-meta">${escapeHtml(view.meta || '')}</span>
                </div>
                <div class="mc-status-metrics">${metricsHtml}</div>
                ${
                    view.showReset
                        ? `<div class="mc-status-footer"><button type="button" class="mc-reset-btn" data-mc-action="reset-stats"${
                              this._statsResetting ? ' disabled' : ''
                          }>${icon('refresh')}<span>${escapeHtml(
                              this._t('renderer.modelcapsule.stats.reset')
                          )}</span></button></div>`
                        : ''
                }
            </div>
            <div class="mc-status-chart">
                <div class="mc-chart-head">
                    <span class="mc-chart-title">${escapeHtml(this._t('renderer.modelcapsule.stats.chartTitle'))}</span>
                    <span class="mc-chart-total">${escapeHtml(
                        this._t('renderer.modelcapsule.stats.chartTotal', { count: totalHourlyRequests })
                    )}</span>
                </div>
                <div class="mc-chart-body">${this._chartInnerHtml(view.points)}</div>
            </div>
        `;
    }

    _bindChartHover(root, points) {
        if (!root || !Array.isArray(points) || points.length === 0) return;
        const body = typeof root.querySelector === 'function' ? root.querySelector('.mc-chart-body') : null;
        if (!body) return;
        const dot = body.querySelector('.mc-chart-dot');
        const tip = body.querySelector('.mc-chart-tip');
        if (!dot || !tip) return;
        const W = 240;
        const H = 64;
        const padX = 2;
        const padY = 8;
        const n = points.length;
        const max = Math.max(1, ...points.map((p) => p.requests));
        const stepX = n > 1 ? (W - padX * 2) / (n - 1) : 0;
        const pad2 = (v) => String(v).padStart(2, '0');
        const update = (event) => {
            const rect = body.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            const ratioX = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
            let index = n > 1 ? Math.round((ratioX * W - padX) / stepX) : 0;
            index = Math.min(n - 1, Math.max(0, index));
            const point = points[index];
            const x = n > 1 ? padX + index * stepX : W / 2;
            const y = H - padY - ((Number(point.requests) || 0) / max) * (H - padY * 2);
            dot.style.left = `${((x / W) * 100).toFixed(2)}%`;
            dot.style.top = `${((y / H) * 100).toFixed(2)}%`;
            dot.classList.add('visible');
            const date = new Date(point.hourStart);
            const timeLabel =
                date instanceof Date && !Number.isNaN(date.getTime())
                    ? `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:00`
                    : '';
            tip.innerHTML = `<div class="mc-chart-tip-time">${escapeHtml(timeLabel)}</div><div class="mc-chart-tip-value">${escapeHtml(
                this._t('renderer.modelcapsule.stats.tooltipRequests', { count: Number(point.requests) || 0 })
            )}</div>`;
            tip.hidden = false;
            const tipWidth = tip.offsetWidth || 96;
            const tipHeight = tip.offsetHeight || 40;
            const leftPx = Math.min(
                Math.max((x / W) * rect.width, tipWidth / 2),
                Math.max(tipWidth / 2, rect.width - tipWidth / 2)
            );
            const yPx = (y / H) * rect.height;
            // 默认显示在点位上方；上方空间不够时翻到下方，两侧则夹在容器内
            const below = yPx - tipHeight - 8 < 0;
            tip.classList.toggle('is-below', below);
            tip.style.left = `${leftPx}px`;
            tip.style.top = `${yPx}px`;
        };
        const hide = () => {
            dot.classList.remove('visible');
            tip.hidden = true;
        };
        body.addEventListener('pointermove', update);
        body.addEventListener('pointerenter', update);
        body.addEventListener('pointerleave', hide);
        body.addEventListener('pointercancel', hide);
    }

    _renderStatusCard() {
        const card = this.querySelector('[data-role="status-card"]');
        if (!card) return;
        const stats = this._stats || {};
        const usage = {
            requestsTotal: Number(stats.requestsTotal) || 0,
            failuresTotal: Number(stats.failuresTotal) || 0,
            promptTokens: Number(stats.promptTokens) || 0,
            completionTokens: Number(stats.completionTokens) || 0,
            totalTokens: Number(stats.totalTokens) || 0,
            prefillMs: Number(stats.prefillMs) || 0,
            decodeMs: Number(stats.decodeMs) || 0,
            timedRequests: Number(stats.timedRequests) || 0,
            timedPromptTokens: Number(stats.timedPromptTokens) || 0,
            timedCompletionTokens: Number(stats.timedCompletionTokens) || 0,
            hourly: Array.isArray(stats.hourly) ? stats.hourly : []
        };
        const points = this._chartPoints(usage.hourly);
        const health = this._healthState();
        const meta = this._t('renderer.modelcapsule.stats.meta', {
            uptime: this._formatUptime(Number(stats.uptimeSeconds) || 0),
            running: Number(stats.runningModels) || 0
        });
        card.innerHTML = this._statusCardInner({ health, meta, usage, points, showReset: true });
        this._bindChartHover(card, points);
    }

    async _resetStats() {
        if (this._statsResetting || !this._serviceEnabled) return;
        this._statsResetting = true;
        this._renderStatusCard();
        try {
            await callApp('resetServiceStats');
            try {
                const stats = await callApp('getServiceStats');
                if (this.isConnected) this._setStats(stats);
            } catch {
                if (this.isConnected) this._setStats(null);
            }
            if (this.isConnected) {
                this._showToast(this._t('renderer.modelcapsule.stats.resetDone'));
            }
        } catch (error) {
            if (this.isConnected) {
                this._showToast(
                    this._t('renderer.modelcapsule.stats.resetFailed', {
                        message: error?.message || String(error)
                    }),
                    'error'
                );
            }
        } finally {
            this._statsResetting = false;
            if (this.isConnected) {
                this._renderStatusCard();
                if (this._detailModelId) this._renderModelDetail();
            }
        }
    }

    _renderSummary() {
        const el = this.querySelector('.mc-summary');
        if (!el) return;
        if (!this._serviceEnabled) {
            el.textContent = this._t('renderer.modelcapsule.serviceDisabledTitle');
            return;
        }
        const installed = this._models.filter((model) => model.installed).length;
        el.textContent = this._t('renderer.modelcapsule.summary', {
            installed,
            total: this._models.length
        });
    }

    _renderNotices() {
        const info = this.querySelector('[data-role="service-info"]');
        const error = this.querySelector('[data-role="service-error"]');
        const warnings = this.querySelector('[data-role="warnings"]');
        const actionError = this.querySelector('[data-role="action-error"]');
        const state = this._serviceState;
        const status = state.status;

        if (info) {
            if (!this._serviceEnabled) {
                info.hidden = true;
                info.innerHTML = '';
            } else if (status === 'downloading' || status === 'starting' || status === 'idle') {
                const key =
                    status === 'downloading'
                        ? 'renderer.modelcapsule.service.downloading'
                        : status === 'starting'
                          ? 'renderer.modelcapsule.service.starting'
                          : 'renderer.modelcapsule.service.idle';
                info.hidden = false;
                info.innerHTML = `<span class="mc-spinner"></span><div class="mc-banner-body">${escapeHtml(this._t(key))}</div>`;
            } else {
                info.hidden = true;
                info.innerHTML = '';
            }
        }
        if (error) {
            if (this._serviceEnabled && status === 'error') {
                error.hidden = false;
                const message = state.error || '';
                error.innerHTML = `<span style="flex:none;margin-top:2px">${icon('alert', 'mc-banner-icon')}</span>
                    <div class="mc-banner-body">
                        <div class="mc-banner-title">${escapeHtml(this._t('renderer.modelcapsule.service.errorTitle'))}</div>
                        ${message ? `<div>${escapeHtml(message)}</div>` : ''}
                    </div>
                    <div class="mc-banner-actions">
                        <button class="mc-banner-btn" type="button" data-mc-action="retry-service">${escapeHtml(this._t('renderer.modelcapsule.retry'))}</button>
                    </div>`;
            } else {
                error.hidden = true;
                error.innerHTML = '';
            }
        }
        if (warnings) {
            if (this._serviceEnabled && this._warnings.length > 0) {
                warnings.hidden = false;
                warnings.innerHTML = `<div class="mc-banner-body">${this._warnings.map((w) => escapeHtml(w)).join('<br>')}</div>`;
            } else {
                warnings.hidden = true;
                warnings.innerHTML = '';
            }
        }
        if (actionError) {
            if (this._actionError) {
                actionError.hidden = false;
                actionError.innerHTML = `<div class="mc-banner-body">${escapeHtml(this._actionError)}</div>`;
            } else {
                actionError.hidden = true;
                actionError.innerHTML = '';
            }
        }
        const refresh = this.querySelector('.mc-refresh-btn');
        if (refresh) refresh.disabled = this._loading || !this._serviceEnabled;
        if (this._searchInput) this._searchInput.disabled = !this._serviceEnabled;
    }

    _renderSwitch() {
        const input = this._switchInput;
        const box = this._switchBox;
        if (box) box.classList.toggle('is-busy', this._switchBusy);
        if (!input) return;
        input.checked = this._serviceEnabled;
        input.disabled = this._switchBusy;
        input.setAttribute('aria-checked', String(this._serviceEnabled));
    }

    _showToast(message, kind = '') {
        const toast = this.querySelector('.mc-toast');
        if (!toast) return;
        toast.textContent = message;
        toast.classList.toggle('is-error', kind === 'error');
        toast.classList.add('visible');
        if (this._toastTimer) clearTimeout(this._toastTimer);
        this._toastTimer = setTimeout(() => {
            this._toastTimer = null;
            if (toast.isConnected) toast.classList.remove('visible');
        }, 2600);
    }

    async _toggleService(next) {
        if (this._switchBusy || next === this._serviceEnabled) {
            this._renderSwitch();
            return;
        }
        this._switchBusy = true;
        this._actionError = '';
        this._renderSwitch();
        this._renderNotices();
        try {
            const result = await callApp('setServiceEnabled', next);
            const enabled = result?.enabled === true;
            this._serviceEnabled = enabled;
            this._serviceState = { ...initialState(), ...(result?.state || {}) };
            this._wasReady = enabled && this._serviceState.status === 'ready';
            if (enabled) {
                if (this._serviceState.status === 'ready') {
                    this._showToast(this._t('renderer.modelcapsule.toast.enabled'));
                    void this._loadModels();
                } else {
                    const message = this._serviceState.error || this._t('renderer.modelcapsule.service.errorTitle');
                    this._showToast(this._t('renderer.modelcapsule.toast.enableFailed', { message }), 'error');
                }
            } else {
                this._progress.clear();
                this._showToast(this._t('renderer.modelcapsule.toast.disabled'));
            }
        } catch (error) {
            const message = error?.message || String(error);
            this._actionError = message;
            this._showToast(this._t('renderer.modelcapsule.toast.toggleFailed', { message }), 'error');
        } finally {
            this._switchBusy = false;
            this._renderSummary();
            this._renderSwitch();
            this._renderConnectionInfo();
            this._renderNotices();
            this._renderGrid();
            this._renderStatusCard();
            void this._refreshStats();
        }
    }

    _categories() {
        const counts = new Map();
        for (const model of this._models) {
            const type = String(model.type ?? '').toLowerCase();
            if (!type) continue;
            counts.set(type, (counts.get(type) || 0) + 1);
        }
        const preferred = ['chat', 'embedding', 'rerank', 'jev'];
        const ordered = [];
        for (const type of preferred) {
            if (counts.has(type)) ordered.push(type);
        }
        for (const type of [...counts.keys()].sort()) {
            if (!preferred.includes(type)) ordered.push(type);
        }
        const label = (type) => {
            const key = `renderer.modelcapsule.category.${type}`;
            const text = this._t(key);
            return text === key ? type : text;
        };
        return [
            { id: 'all', label: this._t('renderer.modelcapsule.category.all'), count: this._models.length },
            ...ordered.map((type) => ({ id: type, label: label(type), count: counts.get(type) || 0 }))
        ];
    }

    _setCategory(category) {
        if (this._category === category) return;
        this._category = category;
        this._renderGrid();
    }

    _renderTabs() {
        const seg = this.querySelector('.mc-seg-control');
        if (!seg) return;
        const tabs = this._categories();
        if (!tabs.some((tab) => tab.id === this._category)) this._category = 'all';
        seg.innerHTML = tabs
            .map(
                (tab) =>
                    `<button type="button" class="mc-seg-item ${tab.id === this._category ? 'active' : ''}" role="tab" aria-selected="${tab.id === this._category ? 'true' : 'false'}" data-mc-tab="${escapeHtml(tab.id)}">${escapeHtml(tab.label)}<span class="mc-seg-badge">${tab.count}</span></button>`
            )
            .join('');
    }

    _filteredModels() {
        const keyword = this._keyword;
        const category = this._category;
        return this._models.filter((model) => {
            if (category !== 'all' && String(model.type ?? '').toLowerCase() !== category) return false;
            if (!keyword) return true;
            const haystack = [model.id, model.name, model.description, model.type, ...(model.tags || [])]
                .filter((part) => typeof part === 'string')
                .join(' ')
                .toLowerCase();
            return haystack.includes(keyword);
        });
    }

    _renderGrid() {
        this._renderTabs();
        const scroll = this.querySelector('.mc-scroll');
        if (!scroll) return;
        if (!this._serviceEnabled) {
            scroll.innerHTML = this._stateBlock(
                'empty',
                'renderer.modelcapsule.serviceDisabledTitle',
                'renderer.modelcapsule.serviceDisabledHint'
            );
            return;
        }
        const state = this._serviceState;
        if (state.status !== 'ready') {
            if (state.status === 'error') {
                scroll.innerHTML = this._stateBlock(
                    'error',
                    'renderer.modelcapsule.service.errorTitle',
                    state.error || '',
                    `<button class="mc-btn mc-state-btn" type="button" data-mc-action="retry-service">${escapeHtml(this._t('renderer.modelcapsule.retry'))}</button>`
                );
            } else {
                const key =
                    state.status === 'downloading'
                        ? 'renderer.modelcapsule.service.downloading'
                        : state.status === 'starting'
                          ? 'renderer.modelcapsule.service.starting'
                          : 'renderer.modelcapsule.service.idle';
                scroll.innerHTML = this._stateBlock('loading', key, '', '', true);
            }
            return;
        }
        if (this._loading && this._models.length === 0) {
            scroll.innerHTML = this._stateBlock('loading', 'renderer.modelcapsule.loading', '', '', true);
            return;
        }
        if (this._loadError && this._models.length === 0) {
            scroll.innerHTML = this._stateBlock(
                'error',
                'renderer.modelcapsule.loadFailed',
                this._loadError,
                `<button class="mc-btn mc-state-btn" type="button" data-mc-action="reload">${escapeHtml(this._t('renderer.modelcapsule.retry'))}</button>`
            );
            return;
        }
        const models = this._filteredModels();
        if (models.length === 0) {
            if (this._models.length === 0) {
                scroll.innerHTML = this._stateBlock(
                    'empty',
                    'renderer.modelcapsule.empty',
                    'renderer.modelcapsule.emptyHint'
                );
            } else {
                scroll.innerHTML = this._stateBlock(
                    'empty',
                    'renderer.modelcapsule.noMatch',
                    'renderer.modelcapsule.noMatchHint'
                );
            }
            return;
        }
        let targetGrid = scroll.querySelector('.mc-grid');
        if (!targetGrid) {
            // 上一步的非 ready 状态块会替换掉 .mc-grid，进入 ready 后需要重建容器
            scroll.innerHTML = '<div class="mc-grid"></div>';
            targetGrid = scroll.querySelector('.mc-grid');
        }
        if (!targetGrid) return;
        targetGrid.innerHTML = models.map((model) => this._renderCard(model)).join('');
    }

    _stateBlock(kind, titleKey, hint, extraHtml = '', spinner = false) {
        const hintHtml = hint
            ? `<p class="mc-state-hint">${escapeHtml(hint.startsWith('renderer.') ? this._t(hint) : hint)}</p>`
            : '';
        const iconHtml = spinner
            ? '<span class="mc-spinner" style="width:18px;height:18px"></span>'
            : kind === 'error'
              ? icon('alert')
              : icon('cube');
        return `<div class="mc-state ${kind === 'error' ? 'mc-state-error' : ''}">
            <div class="mc-state-icon">${iconHtml}</div>
            <p class="mc-state-title">${escapeHtml(this._t(titleKey))}</p>
            ${hintHtml}
            ${extraHtml}
        </div>`;
    }

    _renderCard(model) {
        const id = String(model.id ?? '');
        const name = String(model.name ?? id);
        const pastel = getSkillPastel(id || name);
        const initial = (name || id || '?').trim().charAt(0).toUpperCase() || '?';
        const iconUrl = typeof model.icon === 'string' && /^https?:\/\//i.test(model.icon) ? model.icon : '';
        const metaParts = [`<span class="mc-card-id">${escapeHtml(id)}</span>`];
        if (model.type) metaParts.push(`<span>${escapeHtml(String(model.type))}</span>`);
        if (model.version) metaParts.push(`<span>v${escapeHtml(String(model.version))}</span>`);
        const metaLine = metaParts.join('<span class="mc-card-sep">·</span>');
        const installedBadge = model.installed
            ? `<span class="mc-badge mc-badge-installed">${escapeHtml(this._t('renderer.modelcapsule.installed'))}</span>`
            : '';
        const defaultBadge =
            model.installed && model.isDefault
                ? `<span class="mc-badge mc-badge-default">${escapeHtml(this._t('renderer.modelcapsule.defaultBadge'))}</span>`
                : '';
        const upgradeBadge =
            model.installed && model.hasUpgrade
                ? `<span class="mc-badge mc-badge-upgrade" title="${escapeHtml(
                      this._t('renderer.modelcapsule.upgradeBadgeTitle', {
                          installed: String(model.installedVersion ?? ''),
                          latest: String(model.version ?? '')
                      })
                  )}">${escapeHtml(this._t('renderer.modelcapsule.upgradeBadge'))}</span>`
                : '';
        const stateBadge =
            model.installed && model.installedState ? this._renderStateBadge(String(model.installedState)) : '';
        const statusBadges = stateBadge || installedBadge;
        const description = model.description
            ? `<p class="mc-card-desc">${escapeHtml(String(model.description))}</p>`
            : '';
        // 大小只展示模型 Capsule 与权重的整体占用，不再分两块显示
        const totalSize = formatBytes((Number(model.size) || 0) + (Number(model.weightBytes) || 0));
        const sizeBadge = totalSize ? `<span class="mc-badge mc-badge-size">${escapeHtml(totalSize)}</span>` : '';
        const busy = this._busy.get(id);
        const actions = [];
        if (busy === 'installing') {
            actions.push(
                `<button class="mc-btn" type="button" disabled>${escapeHtml(this._t('renderer.modelcapsule.installing'))}</button>`
            );
        } else if (busy === 'upgrading') {
            actions.push(
                `<button class="mc-btn" type="button" disabled>${escapeHtml(this._t('renderer.modelcapsule.upgrading'))}</button>`
            );
        } else if (busy === 'uninstalling') {
            actions.push(
                `<button class="mc-btn" type="button" disabled>${escapeHtml(this._t('renderer.modelcapsule.uninstalling'))}</button>`
            );
        } else if (busy === 'default') {
            actions.push(
                `<button class="mc-btn" type="button" disabled>${escapeHtml(this._t('renderer.modelcapsule.settingDefault'))}</button>`
            );
        } else if (model.installed) {
            if (model.hasUpgrade) {
                actions.push(
                    `<button class="mc-btn mc-btn-upgrade" type="button" data-mc-action="upgrade" data-mc-id="${escapeHtml(id)}">${escapeHtml(this._t('renderer.modelcapsule.upgrade'))}</button>`
                );
            }
            if (model.modelType && !model.isDefault) {
                actions.push(
                    `<button class="mc-btn mc-btn-default" type="button" data-mc-action="set-default" data-mc-id="${escapeHtml(id)}">${escapeHtml(this._t('renderer.modelcapsule.setDefault'))}</button>`
                );
            }
            actions.push(
                `<button class="mc-btn mc-btn-danger" type="button" data-mc-action="uninstall" data-mc-id="${escapeHtml(id)}">${escapeHtml(this._t('renderer.modelcapsule.uninstall'))}</button>`
            );
        } else {
            actions.push(
                `<button class="mc-btn mc-btn-primary" type="button" data-mc-action="install" data-mc-id="${escapeHtml(id)}">${escapeHtml(this._t('renderer.modelcapsule.install'))}</button>`
            );
        }
        const actionHtml = actions.join('');
        const progress = this._progress.get(id);
        const progressHtml = progress ? this._renderProgress(progress) : '';
        return `<article class="mc-card" data-mc-model-id="${escapeHtml(id)}">
            <div class="mc-card-head">
                <div class="mc-card-icon" style="background:${pastel.bg};color:${pastel.text}">
                    <span>${escapeHtml(initial)}</span>
                    ${iconUrl ? `<img class="mc-card-icon-img" src="${escapeHtml(iconUrl)}" alt="" loading="lazy" onerror="this.remove()">` : ''}
                </div>
                <div class="mc-card-title-wrap">
                    <div class="mc-card-title-row">
                        <h2 class="mc-card-title">${escapeHtml(name)}</h2>
                    </div>
                    <div class="mc-card-meta-line">${metaLine}</div>
                </div>
            </div>
            ${description}
            <div class="mc-card-footer">
                <div class="mc-card-meta">${sizeBadge}${defaultBadge}${upgradeBadge}${statusBadges}</div>
                <div class="mc-card-actions">${actionHtml}</div>
            </div>
            ${progressHtml}
        </article>`;
    }

    _renderStateBadge(state) {
        const known = ['idle', 'launching', 'running', 'disabled', 'incompatible', 'failed'];
        const key = known.includes(state) ? `renderer.modelcapsule.state.${state}` : '';
        const label = key ? this._t(key) : state;
        return `<span class="mc-badge mc-badge-state state-${escapeHtml(state)}">${escapeHtml(label)}</span>`;
    }

    _progressView(event) {
        const phase = typeof event.phase === 'string' ? event.phase : '';
        const phaseLabel = this._phaseLabel(phase);
        const total = typeof event.total === 'number' && event.total > 0 ? event.total : 0;
        const bytes = typeof event.bytes === 'number' && event.bytes > 0 ? event.bytes : 0;
        const percent = total > 0 ? Math.min(100, Math.round((bytes / total) * 100)) : null;
        const text = percent === null ? phaseLabel : `${phaseLabel} · ${percent}%`;
        return { width: percent ?? 0, text };
    }

    _renderProgress(event) {
        const view = this._progressView(event);
        return `<div class="mc-progress">
            <div class="mc-progress-bar"><span style="width:${view.width}%"></span></div>
            <div class="mc-progress-text">${escapeHtml(view.text)}</div>
        </div>`;
    }

    /** 只更新单个卡片的进度区域：进度事件高频到达，整网格重绘会让卡片 DOM 反复重建而闪烁 */
    _updateCardProgress(id, event) {
        let card = null;
        for (const item of this.querySelectorAll('.mc-grid .mc-card')) {
            if (item.dataset.mcModelId === id) {
                card = item;
                break;
            }
        }
        // 卡片尚未渲染（列表还在加载或被过滤）时不处理，下一次完整渲染会带上进度
        if (!card) return;
        let container = card.querySelector('.mc-progress');
        if (!container) {
            container = document.createElement('div');
            container.className = 'mc-progress';
            container.innerHTML =
                '<div class="mc-progress-bar"><span></span></div><div class="mc-progress-text"></div>';
            card.appendChild(container);
        }
        const view = this._progressView(event);
        const bar = container.querySelector('.mc-progress-bar > span');
        if (bar) {
            const width = `${view.width}%`;
            if (bar.style.width !== width) bar.style.width = width;
        }
        const text = container.querySelector('.mc-progress-text');
        if (text && text.textContent !== view.text) text.textContent = view.text;
    }

    _phaseLabel(phase) {
        if (phase === 'queued' || phase === 'tgz' || phase === 'main') {
            return this._t(`renderer.modelcapsule.phase.${phase}`);
        }
        if (!phase) return this._t('renderer.modelcapsule.installing');
        return this._t('renderer.modelcapsule.phase.other', { phase });
    }
}

customElements.define('modelcapsule-entry-widget', ModelCapsuleEntryWidget);
