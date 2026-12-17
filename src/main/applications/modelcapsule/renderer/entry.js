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

function hashString(value) {
    let hash = 0;
    for (let i = 0; i < value.length; i += 1) {
        hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
    }
    return hash;
}

function initialState() {
    return { status: 'idle', port: 0, binaryPath: '', error: '' };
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

/* ---------- Header ---------- */
.mc-header {
    flex: none;
    display: flex; align-items: center; justify-content: space-between; gap: 16px;
    padding: 32px 24px 16px;
    border-bottom: 1px solid #f0f0f0;
    background: #fff;
}
.mc-headline { display: flex; align-items: center; gap: 12px; min-width: 0; }
.mc-title-icon {
    flex: none; width: 38px; height: 38px; border-radius: 12px;
    display: flex; align-items: center; justify-content: center;
    background: linear-gradient(180deg, #e7f3ff, #d6e9ff);
    color: #0b6bd6;
}
.mc-title-icon svg { width: 19px; height: 19px; }
.mc-headline-text { min-width: 0; }
.mc-title {
    margin: 0; font-size: 18px; font-weight: 700;
    letter-spacing: -0.02em; color: #1d1d1f;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.mc-summary { margin-top: 3px; font-size: 12px; line-height: 16px; min-height: 16px; color: #8e8e93; }
.mc-actions { flex: none; display: flex; align-items: center; gap: 8px; }
.mc-search { position: relative; width: 280px; max-width: 42vw; }
.mc-search-input {
    width: 100%; height: 33px; padding: 0 30px;
    border: 1px solid #e5e5ea; border-radius: 9px;
    background: #f5f5f7; color: #1d1d1f; font-size: 13px;
    outline: none; transition: border-color 0.15s, background 0.15s;
}
.mc-search-input:focus { background: #fff; border-color: #007aff; }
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
    display: grid; gap: 14px;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    align-items: stretch;
}
.mc-card {
    display: flex; flex-direction: column; min-width: 0;
    border: 1px solid #ededf0; border-radius: 12px;
    background: #fff; padding: 14px;
    transition: border-color 0.15s, box-shadow 0.15s;
}
.mc-card:hover { border-color: #e1e1e6; box-shadow: 0 2px 10px rgba(0, 0, 0, 0.05); }
.mc-card.is-installed { border-color: #cfe3ff; background: #fbfdff; }
.mc-card-head { display: flex; align-items: flex-start; gap: 10px; min-width: 0; }
.mc-card-icon {
    position: relative; flex: none; width: 42px; height: 42px; border-radius: 11px;
    overflow: hidden; display: flex; align-items: center; justify-content: center;
    font-size: 17px; font-weight: 700; color: #fff;
}
.mc-card-icon-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; background: #fff; }
.mc-palette-0 { background: linear-gradient(135deg, #60a5fa, #3b82f6); }
.mc-palette-1 { background: linear-gradient(135deg, #34d399, #10b981); }
.mc-palette-2 { background: linear-gradient(135deg, #a78bfa, #8b5cf6); }
.mc-palette-3 { background: linear-gradient(135deg, #fbbf24, #f59e0b); }
.mc-palette-4 { background: linear-gradient(135deg, #f472b6, #ec4899); }
.mc-palette-5 { background: linear-gradient(135deg, #22d3ee, #06b6d4); }
.mc-card-title-wrap { flex: 1; min-width: 0; }
.mc-card-title-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.mc-card-title {
    margin: 0; font-size: 14px; font-weight: 600; color: #1d1d1f;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.mc-card-meta-line {
    margin-top: 4px; display: flex; align-items: center; flex-wrap: wrap; gap: 5px;
    font-size: 11px; color: #8e8e93;
}
.mc-card-id { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
.mc-chip {
    display: inline-flex; align-items: center;
    padding: 1px 6px; border-radius: 999px; font-size: 10.5px; line-height: 16px;
    background: #f2f2f7; color: #636366;
}
.mc-chip-type { background: #eef4ff; color: #2f6fed; }
.mc-badge {
    flex: none; display: inline-flex; align-items: center;
    padding: 1px 7px; border-radius: 999px; font-size: 10.5px; line-height: 16px;
    font-weight: 500; white-space: nowrap;
}
.mc-badge-installed { background: #e7f7ee; color: #1a7f4b; }
.mc-badge-default { background: #eef4ff; color: #0b6bd6; }
.mc-badge-state { background: #f2f2f7; color: #636366; }
.mc-badge-state.state-running { background: #e7f7ee; color: #1a7f4b; }
.mc-badge-state.state-failed,
.mc-badge-state.state-incompatible { background: #fef2f2; color: #b91c1c; }
.mc-badge-state.state-disabled { background: #f5f5f5; color: #8e8e93; }
.mc-card-desc {
    margin: 10px 0 0; font-size: 12.5px; line-height: 1.55; color: #6b6b70;
    display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
}
.mc-card-tags { margin-top: 9px; display: flex; flex-wrap: wrap; gap: 5px; }
.mc-card-footer {
    margin-top: auto; padding-top: 12px;
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
}
.mc-card-size { font-size: 11.5px; color: #8e8e93; overflow-wrap: anywhere; }
.mc-card-actions { display: flex; align-items: center; gap: 6px; flex: none; }
.mc-btn {
    flex: none; height: 28px; padding: 0 12px; border-radius: 8px;
    border: 1px solid #dcdce1; background: #fff; color: #3c3c43;
    font-size: 12.5px; font-weight: 500; cursor: pointer;
    transition: background 0.15s, border-color 0.15s, opacity 0.15s;
}
.mc-btn:hover:not(:disabled) { background: #f7f7f9; border-color: #cfcfd5; }
.mc-btn:disabled { opacity: 0.55; cursor: default; }
.mc-btn-primary { border-color: #0b6bd6; background: #0b6bd6; color: #fff; }
.mc-btn-primary:hover:not(:disabled) { background: #0959b3; border-color: #0959b3; }
.mc-btn-danger { color: #b91c1c; border-color: #f0c8c8; }
.mc-btn-danger:hover:not(:disabled) { background: #fef2f2; border-color: #e9b3b3; }
.mc-btn-default { color: #0b6bd6; border-color: #cfe0fb; }
.mc-btn-default:hover:not(:disabled) { background: #eff5ff; border-color: #b6d2f8; }
.mc-progress { margin-top: 10px; }
.mc-progress-bar {
    height: 5px; border-radius: 999px; background: #e9eef7; overflow: hidden;
}
.mc-progress-bar > span {
    display: block; height: 100%; border-radius: inherit;
    background: #3b82f6; transition: width 0.2s ease;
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
[data-theme='dark'] .mc-connection { background: #222224; border-bottom-color: rgba(255, 255, 255, 0.1); color: #9d9d9d; }
[data-theme='dark'] .mc-connection-label { color: #9d9d9d; }
[data-theme='dark'] .mc-connection-value { background: #333333; color: #cccccc; }
[data-theme='dark'] .mc-copy-btn { background: #333333; border-color: rgba(255, 255, 255, 0.18); color: #cccccc; }
[data-theme='dark'] .mc-copy-btn:hover { background: #3f3f46; border-color: rgba(255, 255, 255, 0.28); }
[data-theme='dark'] .mc-banner-info { background: rgba(59, 130, 246, 0.14); border-color: rgba(59, 130, 246, 0.32); color: #93c5fd; }
[data-theme='dark'] .mc-banner-error { background: rgba(239, 68, 68, 0.14); border-color: rgba(239, 68, 68, 0.32); color: #fca5a5; }
[data-theme='dark'] .mc-banner-warn { background: rgba(245, 158, 11, 0.14); border-color: rgba(245, 158, 11, 0.32); color: #fcd34d; }
[data-theme='dark'] .mc-scroll::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.18); }
[data-theme='dark'] .mc-card { background: #252526; border-color: rgba(255, 255, 255, 0.1); }
[data-theme='dark'] .mc-card:hover { border-color: rgba(255, 255, 255, 0.2); box-shadow: none; }
[data-theme='dark'] .mc-card.is-installed { background: #232a34; border-color: rgba(96, 165, 250, 0.35); }
[data-theme='dark'] .mc-card-title { color: #e4e4e4; }
[data-theme='dark'] .mc-card-meta-line { color: #9d9d9d; }
[data-theme='dark'] .mc-chip { background: #333333; color: #ababab; }
[data-theme='dark'] .mc-chip-type { background: rgba(59, 130, 246, 0.18); color: #93c5fd; }
[data-theme='dark'] .mc-badge-installed { background: rgba(52, 211, 153, 0.16); color: #6ee7b7; }
[data-theme='dark'] .mc-badge-default { background: rgba(59, 130, 246, 0.18); color: #93c5fd; }
[data-theme='dark'] .mc-badge-state { background: #333333; color: #ababab; }
[data-theme='dark'] .mc-badge-state.state-running { background: rgba(52, 211, 153, 0.16); color: #6ee7b7; }
[data-theme='dark'] .mc-badge-state.state-failed,
[data-theme='dark'] .mc-badge-state.state-incompatible { background: rgba(239, 68, 68, 0.16); color: #fca5a5; }
[data-theme='dark'] .mc-card-desc { color: #9d9d9d; }
[data-theme='dark'] .mc-card-size { color: #8e8e93; }
[data-theme='dark'] .mc-btn { background: #333333; border-color: rgba(255, 255, 255, 0.18); color: #cccccc; }
[data-theme='dark'] .mc-btn:hover:not(:disabled) { background: #3f3f46; border-color: rgba(255, 255, 255, 0.28); }
[data-theme='dark'] .mc-btn-primary { background: #2563eb; border-color: #2563eb; color: #fff; }
[data-theme='dark'] .mc-btn-primary:hover:not(:disabled) { background: #1d4ed8; border-color: #1d4ed8; }
[data-theme='dark'] .mc-btn-danger { color: #fca5a5; border-color: rgba(239, 68, 68, 0.4); }
[data-theme='dark'] .mc-btn-danger:hover:not(:disabled) { background: rgba(239, 68, 68, 0.16); }
[data-theme='dark'] .mc-btn-default { color: #93c5fd; border-color: rgba(96, 165, 250, 0.4); }
[data-theme='dark'] .mc-btn-default:hover:not(:disabled) { background: rgba(59, 130, 246, 0.16); }
[data-theme='dark'] .mc-progress-bar { background: #333a46; }
[data-theme='dark'] .mc-progress-text { color: #9d9d9d; }
[data-theme='dark'] .mc-state { color: #9d9d9d; }
[data-theme='dark'] .mc-state-icon { background: #333333; color: #9d9d9d; }
[data-theme='dark'] .mc-state-title { color: #e4e4e4; }
[data-theme='dark'] .mc-state-hint { color: #9d9d9d; }
[data-theme='dark'] .mc-state-error .mc-state-title { color: #fca5a5; }
`;

class ModelCapsuleEntryWidget extends HTMLElement {
    constructor() {
        super();
        this._t = createTranslatorForModelCapsule();
        this._locale = undefined;
        this._models = [];
        this._warnings = [];
        this._keyword = '';
        this._loading = true;
        this._loadError = '';
        this._actionError = '';
        this._serviceState = initialState();
        this._apiInfo = null;
        this._wasReady = false;
        this._progress = new Map();
        this._busy = new Map();
        this._loadPromise = null;
        this._localeUnsubscribers = [];
        this._eventUnsubscribers = [];
        this._onClick = (event) => {
            const target = event.target instanceof Element ? event.target.closest('[data-mc-action]') : null;
            if (!target) return;
            const action = target.dataset.mcAction;
            const id = target.dataset.mcId;
            if (action === 'install' && id) void this._install(id);
            else if (action === 'uninstall' && id) void this._uninstall(id);
            else if (action === 'set-default' && id) void this._setDefault(id);
            else if (action === 'copy' && target.dataset.mcCopy)
                void this._copyConnection(target.dataset.mcCopy, target);
            else if (action === 'retry-service') void this._retryService();
            else if (action === 'reload') void this._loadModels();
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
        void this._loadApiInfo();
        await this._subscribeEvents();
        if (!this.isConnected) return;
        try {
            const state = await callApp('getServiceState');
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
        for (const unsubscribe of this._localeUnsubscribers) unsubscribe?.();
        this._localeUnsubscribers = [];
        for (const unsubscribe of this._eventUnsubscribers) unsubscribe?.();
        this._eventUnsubscribers = [];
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
                this._renderGrid();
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
        container.hidden = !info;
        if (!info) return;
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
        const ready = this._serviceState.status === 'ready';
        if (ready && allowLoad && !this._wasReady) {
            void this._loadModels();
        }
        this._wasReady = ready;
        this._renderNotices();
        this._renderGrid();
    }

    async _retryService() {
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
                    <div class="mc-headline">
                        <div class="mc-title-icon">${icon('cube')}</div>
                        <div class="mc-headline-text">
                            <h1 class="mc-title"></h1>
                            <div class="mc-summary"></div>
                        </div>
                    </div>
                    <div class="mc-actions">
                        <div class="mc-search">
                            <span class="mc-search-glyph">${icon('search')}</span>
                            <input class="mc-search-input" type="text" spellcheck="false" autocomplete="off">
                            <button class="mc-search-clear" type="button">${icon('close')}</button>
                        </div>
                        <button class="mc-refresh-btn" type="button">${icon('refresh')}</button>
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
            </div>
        `;
        this._searchInput = this.querySelector('.mc-search-input');
        this._searchBox = this.querySelector('.mc-search');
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
            if (this._serviceState.status === 'ready') void this._loadModels();
            else void this._retryService();
        });
        this._renderTexts();
        this._renderSummary();
        this._renderNotices();
        this._renderGrid();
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
        this._renderConnectionInfo();
    }

    _renderSummary() {
        const el = this.querySelector('.mc-summary');
        if (!el) return;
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
            if (status === 'downloading' || status === 'starting' || status === 'idle') {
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
            if (status === 'error') {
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
            if (this._warnings.length > 0) {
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
        if (refresh) refresh.disabled = this._loading;
    }

    _filteredModels() {
        const keyword = this._keyword;
        if (!keyword) return this._models;
        return this._models.filter((model) => {
            const haystack = [model.id, model.name, model.description, model.type, ...(model.tags || [])]
                .filter((part) => typeof part === 'string')
                .join(' ')
                .toLowerCase();
            return haystack.includes(keyword);
        });
    }

    _renderGrid() {
        const scroll = this.querySelector('.mc-scroll');
        if (!scroll) return;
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
        const paletteIndex = hashString(id) % 6;
        const initial = (name || id || '?').trim().charAt(0).toUpperCase() || '?';
        const iconUrl = typeof model.icon === 'string' && /^https?:\/\//i.test(model.icon) ? model.icon : '';
        const typeChip = model.type
            ? `<span class="mc-chip mc-chip-type">${escapeHtml(String(model.type))}</span>`
            : '';
        const versionChip = model.version
            ? `<span class="mc-card-version">v${escapeHtml(String(model.version))}</span>`
            : '';
        const installedBadge = model.installed
            ? `<span class="mc-badge mc-badge-installed">${escapeHtml(this._t('renderer.modelcapsule.installed'))}</span>`
            : '';
        const defaultBadge =
            model.installed && model.isDefault
                ? `<span class="mc-badge mc-badge-default">${escapeHtml(this._t('renderer.modelcapsule.defaultBadge'))}</span>`
                : '';
        const stateBadge =
            model.installed && model.installedState ? this._renderStateBadge(String(model.installedState)) : '';
        const description = model.description
            ? `<p class="mc-card-desc">${escapeHtml(String(model.description))}</p>`
            : '';
        const tags = Array.isArray(model.tags)
            ? model.tags
                  .filter((tag) => typeof tag === 'string' && tag)
                  .map((tag) => `<span class="mc-chip">${escapeHtml(tag)}</span>`)
                  .join('')
            : '';
        const sizeParts = [];
        const packageSize = formatBytes(model.size);
        if (packageSize) sizeParts.push(packageSize);
        const weightSize = formatBytes(model.weightBytes);
        if (weightSize) sizeParts.push(this._t('renderer.modelcapsule.weights', { size: weightSize }));
        const busy = this._busy.get(id);
        const actions = [];
        if (busy === 'installing') {
            actions.push(
                `<button class="mc-btn" type="button" disabled>${escapeHtml(this._t('renderer.modelcapsule.installing'))}</button>`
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
        return `<article class="mc-card ${model.installed ? 'is-installed' : ''}">
            <div class="mc-card-head">
                <div class="mc-card-icon mc-palette-${paletteIndex}">
                    <span>${escapeHtml(initial)}</span>
                    ${iconUrl ? `<img class="mc-card-icon-img" src="${escapeHtml(iconUrl)}" alt="" loading="lazy" onerror="this.remove()">` : ''}
                </div>
                <div class="mc-card-title-wrap">
                    <div class="mc-card-title-row">
                        <h2 class="mc-card-title">${escapeHtml(name)}</h2>
                        ${installedBadge}
                        ${defaultBadge}
                        ${stateBadge}
                    </div>
                    <div class="mc-card-meta-line">
                        <span class="mc-card-id">${escapeHtml(id)}</span>
                        ${typeChip}
                        ${versionChip}
                    </div>
                </div>
            </div>
            ${description}
            ${tags ? `<div class="mc-card-tags">${tags}</div>` : ''}
            <div class="mc-card-footer">
                <div class="mc-card-size">${escapeHtml(sizeParts.join(' · '))}</div>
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

    _renderProgress(event) {
        const phase = typeof event.phase === 'string' ? event.phase : '';
        const phaseLabel = this._phaseLabel(phase);
        const total = typeof event.total === 'number' && event.total > 0 ? event.total : 0;
        const bytes = typeof event.bytes === 'number' && event.bytes > 0 ? event.bytes : 0;
        const percent = total > 0 ? Math.min(100, Math.round((bytes / total) * 100)) : null;
        const width = percent ?? 0;
        const text = percent === null ? phaseLabel : `${phaseLabel} · ${percent}%`;
        return `<div class="mc-progress">
            <div class="mc-progress-bar"><span style="width:${width}%"></span></div>
            <div class="mc-progress-text">${escapeHtml(text)}</div>
        </div>`;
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
