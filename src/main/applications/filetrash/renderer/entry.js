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
 * 回收站应用入口：按任务分组浏览 OpenDesk 统一回收站，支持打开与找回。
 *
 * 布局：
 *  - 顶部：标题 + 计数 + 右上角搜索框（按文件名或路径片段过滤，支持 `*` 通配符，
 *    命中为空的任务整组隐藏）；
 *  - 列表：任务是折叠面板的标题行，展开后是该任务的删除记录表格
 *    （文件名称 / 操作时间 / 操作）。
 *
 * 宿主在应用首屏就绪后下发指令（postMessage）：
 *  - TRASH_FOCUS_TASK（右键任务菜单进入）：清空搜索、只展开该任务并滚到可见位置；
 *  - TRASH_REFRESH（从应用入口再次打开）：重新拉取列表，保留当前搜索条件。
 */

import { escapeHtml } from '../../../../common/utils/escape.js';
import { showConfirmModal } from '../../../../renderer/components/confirmModal.js';
import { createTranslatorForFileTrash } from '../locale/renderer.js';
import { onLocalePacksChanged, resolveRendererLocale } from '../../../../renderer/locale.js';

/** 宿主（index.html 的 openApplication）下发的指令类型 */
const FOCUS_MESSAGE_TYPE = 'TRASH_FOCUS_TASK';
const REFRESH_MESSAGE_TYPE = 'TRASH_REFRESH';

/** 每个任务的删除记录可能上百条：分页展示，默认每页 10 条 */
const DEFAULT_PAGE_SIZE = 10;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

const SVG_PATHS = {
    trash: '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/>',
    close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    chevron: '<path d="m9 6 6 6-6 6"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
    alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><path d="M12 16h.01"/>'
};

function icon(name, className = '') {
    return `<svg${className ? ` class="${className}"` : ''} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SVG_PATHS[name] ?? ''}</svg>`;
}

/**
 * 调用主进程应用方法。
 * applicationAPI.callMainWorld 已在 preload 侧解包主进程的 { status, data } 包装：
 * 成功时直接返回 data，失败时抛出带 message 的异常——这里不再重复判 status。
 */
async function callApp(method, ...args) {
    const api = window.applicationAPI;
    if (typeof api?.callMainWorld !== 'function') {
        throw new Error('applicationAPI.callMainWorld is not available');
    }
    return await api.callMainWorld(method, ...args);
}

/** 原始路径的末段即文件名（尾部斜杠先去掉，目录条目也能取到名称） */
function fileNameOf(originalPath) {
    return (
        originalPath
            .replace(/[\\/]+$/, '')
            .split(/[\\/]/)
            .pop() || originalPath
    );
}

function formatDeletedAt(iso) {
    const time = Date.parse(iso);
    if (!Number.isFinite(time)) return '';
    return new Date(time).toLocaleString();
}

/**
 * 搜索关键字匹配（入参均已小写）。
 *
 * 不含 `*` 时按子串包含；含 `*` 时 `*` 匹配任意长度的字符序列，其余字符一律
 * 按字面量处理（用户输入里的正则元字符不生效，也不会产生非法正则）。
 */
function matchesKeyword(text, keyword) {
    if (!keyword.includes('*')) return text.includes(keyword);
    const pattern = keyword
        .split('*')
        .map((segment) => segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*');
    return new RegExp(pattern).test(text);
}

const STYLE = `
:where(.ft-root) :where(button, input, select, textarea) { font-family: inherit; }
.ft-root {
    display: flex; flex-direction: column; height: 100%;
    background: #fff; color: #1d1d1f;
    font-family: var(--font-sans);
    -webkit-font-smoothing: antialiased;
    box-sizing: border-box;
}
.ft-root *, .ft-root *::before, .ft-root *::after { box-sizing: inherit; }

/* ---------- Header ---------- */
.ft-header {
    flex: none;
    display: flex; align-items: center; justify-content: space-between; gap: 16px;
    padding: 34px 24px 16px;
    border-bottom: 1px solid #F0F0F0;
    background: #fff;
}
.ft-headline { display: flex; align-items: center; gap: 12px; min-width: 0; }
.ft-title-icon {
    flex: none; width: 38px; height: 38px; border-radius: 12px;
    display: flex; align-items: center; justify-content: center;
    background: linear-gradient(180deg, #FFEBE9, #FFDCD6);
    color: #DF4436;
}
.ft-title-icon svg { width: 19px; height: 19px; }
.ft-headline-text { min-width: 0; }
.ft-title {
    margin: 0; font-size: 18px; font-weight: 700;
    letter-spacing: -0.02em; color: #1d1d1f;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
/* 计数行固定行高：加载中/失败/搜索无命中时内容为空也要占位，避免标题上下跳 */
.ft-summary { margin-top: 3px; font-size: 12px; line-height: 16px; min-height: 16px; color: #8E8E93; }

/* 宽度按"搜索文件名或路径（支持 * 通配符）"这类带通配符提示的占位文案预留 */
.ft-search { position: relative; flex: none; width: 292px; max-width: 46vw; }
.ft-search-input {
    width: 100%; height: 33px; padding: 0 30px;
    border: 1px solid #E5E5EA; border-radius: 9px;
    background: #F5F5F7; color: #1d1d1f; font-size: 13px;
    outline: none; transition: border-color 0.15s, background 0.15s;
}
.ft-search-input:focus { background: #fff; border-color: #007AFF; }
.ft-search-input::placeholder { color: #8E8E93; }
.ft-search-glyph {
    position: absolute; left: 9px; top: 50%; transform: translateY(-50%);
    display: flex; color: #8E8E93; pointer-events: none;
}
.ft-search-glyph svg { width: 14px; height: 14px; }
.ft-search-clear {
    position: absolute; right: 5px; top: 50%; transform: translateY(-50%);
    width: 23px; height: 23px; display: none; align-items: center; justify-content: center;
    border: none; border-radius: 6px; background: transparent;
    color: #8E8E93; cursor: pointer; padding: 0;
}
.ft-search-clear svg { width: 13px; height: 13px; }
.ft-search-clear:hover { background: #E8E8ED; color: #3C3C43; }
.ft-search.has-value .ft-search-clear { display: flex; }

.ft-notice {
    flex: none; margin: 12px 24px 0; padding: 9px 12px;
    border: 1px solid #D9E7FD; border-radius: 9px;
    background: #EFF6FF; color: #0B62C4; font-size: 12.5px;
}
.ft-notice[hidden] { display: none; }

/* ---------- List ---------- */
.ft-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 14px 24px 32px; }
.ft-scroll::-webkit-scrollbar { width: 6px; height: 6px; }
.ft-scroll::-webkit-scrollbar-track { background: transparent; }
.ft-scroll::-webkit-scrollbar-thumb { background: rgba(0, 0, 0, 0.14); border-radius: 3px; }
.ft-scroll::-webkit-scrollbar-thumb:hover { background: rgba(0, 0, 0, 0.24); }

.ft-list { display: flex; flex-direction: column; gap: 10px; }

.ft-group {
    border: 1px solid #EDEDF0; border-radius: 12px;
    background: #fff; overflow: hidden;
    transition: border-color 0.15s, box-shadow 0.15s;
}
.ft-group.is-open { border-color: #E1E1E6; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04); }
.ft-group-header {
    width: 100%; display: flex; align-items: center; gap: 10px;
    padding: 12px 14px; border: none; background: transparent;
    color: inherit; text-align: left; cursor: pointer;
    transition: background 0.15s;
}
.ft-group-header:hover { background: #F7F7F9; }
.ft-group.is-open .ft-group-header { background: #FAFAFB; border-bottom: 1px solid #EDEDF0; }
.ft-chevron { flex: none; display: flex; color: #8E8E93; transition: transform 0.18s ease; }
.ft-chevron svg { width: 14px; height: 14px; }
.ft-group.is-open .ft-chevron { transform: rotate(90deg); }
.ft-group-name {
    flex: 1; min-width: 0;
    font-size: 13.5px; font-weight: 600; color: #1d1d1f;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.ft-group-meta {
    flex: none; font-size: 11.5px; color: #8E8E93;
    font-variant-numeric: tabular-nums; white-space: nowrap;
}

/* ---------- Table ---------- */
/* 任务上下文：展开后第一行，给出"这个任务当时在做什么"的线索 */
.ft-context {
    display: flex; align-items: baseline; gap: 8px;
    padding: 10px 14px;
    background: #FCFCFD; border-bottom: 1px solid #F0F0F2;
    min-width: 0;
}
.ft-context-label {
    flex: none; font-size: 11px; font-weight: 600; color: #8E8E93; letter-spacing: 0.02em;
}
.ft-context-text {
    flex: 1; min-width: 0; font-size: 12.5px; color: #3C3C43;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}

.ft-table { width: 100%; border-collapse: collapse; table-layout: fixed; }
.ft-table th {
    padding: 8px 14px; text-align: left;
    font-size: 11px; font-weight: 600; color: #8E8E93; letter-spacing: 0.02em;
    background: #FCFCFD; border-bottom: 1px solid #F0F0F2;
}
.ft-col-time { width: 168px; }
.ft-col-actions { width: 158px; text-align: right; }
.ft-table td { padding: 10px 14px; border-bottom: 1px solid #F5F5F7; vertical-align: middle; }
.ft-table tbody tr:last-child td { border-bottom: none; }
.ft-row:hover td { background: #FAFAFB; }

.ft-file { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ft-file-icon {
    flex: none; width: 30px; height: 30px; border-radius: 8px;
    display: flex; align-items: center; justify-content: center;
    background: #F2F2F7; color: #8E8E93;
}
.ft-file-icon svg { width: 16px; height: 16px; }
.ft-file-text { min-width: 0; }
.ft-file-name {
    font-size: 13px; font-weight: 600; color: #1d1d1f;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.ft-file-path {
    margin-top: 2px; font-size: 11px; color: #8E8E93;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
/* 时间列宽度按长格式日期（如 2026/11/20 18:00:00）预留；超长仍截断，避免压到操作列 */
.ft-time {
    display: block; font-size: 12px; color: #3C3C43;
    font-variant-numeric: tabular-nums; white-space: nowrap;
    overflow: hidden; text-overflow: ellipsis;
}
.ft-actions { display: flex; justify-content: flex-end; gap: 8px; }
.ft-btn {
    border: 1px solid #E5E5EA; border-radius: 8px;
    background: #fff; color: #3C3C43;
    font-size: 12px; padding: 4px 12px; cursor: pointer;
    white-space: nowrap; transition: background 0.15s, border-color 0.15s;
}
.ft-btn:hover:not(:disabled) { background: #F5F5F7; border-color: #D1D1D6; }
.ft-btn:disabled { opacity: 0.55; cursor: default; }
.ft-btn-primary { border-color: #007AFF; background: #007AFF; color: #fff; }
.ft-btn-primary:hover:not(:disabled) { background: #0068DA; border-color: #0068DA; }

/* ---------- Pager ---------- */
.ft-pager {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    padding: 9px 14px;
    background: #FCFCFD; border-top: 1px solid #F0F0F2;
}
.ft-pager-info { font-size: 12px; color: #8E8E93; font-variant-numeric: tabular-nums; }
.ft-pager-actions { display: flex; align-items: center; gap: 8px; }
.ft-pager-size {
    height: 26px; padding: 0 6px;
    border: 1px solid #E5E5EA; border-radius: 8px;
    background: #fff; color: #3C3C43; font-size: 12px; cursor: pointer; outline: none;
}
.ft-pager-size:focus { border-color: #007AFF; }

/* ---------- States ---------- */
.ft-state { padding: 64px 16px; text-align: center; color: #8E8E93; }
.ft-state-icon {
    width: 54px; height: 54px; margin: 0 auto 14px; border-radius: 16px;
    display: flex; align-items: center; justify-content: center;
    background: #F5F5F7; color: #B4B4BC;
}
.ft-state-icon svg { width: 24px; height: 24px; }
.ft-state-title { font-size: 13.5px; font-weight: 600; color: #3C3C43; }
.ft-state-hint { margin-top: 5px; font-size: 12px; color: #8E8E93; }
.ft-state-error .ft-state-title { color: #C43A31; }
.ft-retry-btn {
    margin-top: 14px; border: 1px solid #E5E5EA; border-radius: 8px;
    background: #fff; color: #3C3C43; font-size: 12px;
    padding: 5px 14px; cursor: pointer;
}
.ft-retry-btn:hover { background: #F5F5F7; border-color: #D1D1D6; }

/* ---------- Dark ---------- */
[data-theme='dark'] .ft-root { background: #1e1e1e; color: #cccccc; }
[data-theme='dark'] .ft-header { background: #1e1e1e; border-bottom-color: rgba(255, 255, 255, 0.08); }
[data-theme='dark'] .ft-title { color: #e4e4e4; }
[data-theme='dark'] .ft-summary { color: #ababab; }
[data-theme='dark'] .ft-title-icon { background: rgba(223, 68, 54, 0.18); color: #ff8172; }
[data-theme='dark'] .ft-search-input {
    background: #333333; border-color: rgba(255, 255, 255, 0.16); color: #cccccc;
}
[data-theme='dark'] .ft-search-input:focus { background: #3a3a3a; border-color: #3b82f6; }
[data-theme='dark'] .ft-search-input::placeholder { color: #9d9d9d; }
[data-theme='dark'] .ft-search-glyph { color: #9d9d9d; }
[data-theme='dark'] .ft-search-clear { color: #9d9d9d; }
[data-theme='dark'] .ft-search-clear:hover { background: #3f3f46; color: #e4e4e4; }
[data-theme='dark'] .ft-notice { background: rgba(59, 130, 246, 0.14); border-color: rgba(59, 130, 246, 0.32); color: #93c5fd; }
[data-theme='dark'] .ft-scroll::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.18); }
[data-theme='dark'] .ft-scroll::-webkit-scrollbar-thumb:hover { background: rgba(255, 255, 255, 0.28); }
[data-theme='dark'] .ft-group { background: #252526; border-color: rgba(255, 255, 255, 0.1); }
[data-theme='dark'] .ft-group.is-open { border-color: rgba(255, 255, 255, 0.18); box-shadow: none; }
[data-theme='dark'] .ft-group-header:hover { background: #2d2d30; }
[data-theme='dark'] .ft-group.is-open .ft-group-header { background: #2a2a2c; border-bottom-color: rgba(255, 255, 255, 0.12); }
[data-theme='dark'] .ft-chevron { color: #9d9d9d; }
[data-theme='dark'] .ft-group-name { color: #e4e4e4; }
[data-theme='dark'] .ft-group-meta { color: #9d9d9d; }
[data-theme='dark'] .ft-context { background: #232324; border-bottom-color: rgba(255, 255, 255, 0.1); }
[data-theme='dark'] .ft-context-label { color: #9d9d9d; }
[data-theme='dark'] .ft-context-text { color: #cccccc; }
[data-theme='dark'] .ft-pager { background: #232324; border-top-color: rgba(255, 255, 255, 0.1); }
[data-theme='dark'] .ft-pager-info { color: #9d9d9d; }
[data-theme='dark'] .ft-pager-size { background: #333333; border-color: rgba(255, 255, 255, 0.18); color: #cccccc; }
[data-theme='dark'] .ft-table th { background: #232324; border-bottom-color: rgba(255, 255, 255, 0.1); color: #9d9d9d; }[data-theme='dark'] .ft-table td { border-bottom-color: rgba(255, 255, 255, 0.06); }
[data-theme='dark'] .ft-row:hover td { background: #2a2a2c; }
[data-theme='dark'] .ft-file-icon { background: #333333; color: #9d9d9d; }
[data-theme='dark'] .ft-file-name { color: #e4e4e4; }
[data-theme='dark'] .ft-file-path { color: #9d9d9d; }
[data-theme='dark'] .ft-time { color: #cccccc; }
[data-theme='dark'] .ft-btn { background: #333333; border-color: rgba(255, 255, 255, 0.18); color: #cccccc; }
[data-theme='dark'] .ft-btn:hover:not(:disabled) { background: #3f3f46; border-color: rgba(255, 255, 255, 0.28); }
[data-theme='dark'] .ft-btn-primary { background: #2563eb; border-color: #2563eb; color: #fff; }
[data-theme='dark'] .ft-btn-primary:hover:not(:disabled) { background: #1d4ed8; border-color: #1d4ed8; }
[data-theme='dark'] .ft-state { color: #9d9d9d; }
[data-theme='dark'] .ft-state-icon { background: #333333; color: #6f6f76; }
[data-theme='dark'] .ft-state-title { color: #e4e4e4; }
[data-theme='dark'] .ft-state-hint { color: #9d9d9d; }
[data-theme='dark'] .ft-state-error .ft-state-title { color: #f87171; }
[data-theme='dark'] .ft-retry-btn { background: #333333; border-color: rgba(255, 255, 255, 0.18); color: #cccccc; }
[data-theme='dark'] .ft-retry-btn:hover { background: #3f3f46; border-color: rgba(255, 255, 255, 0.28); }
`;

class FileTrashEntryWidget extends HTMLElement {
    constructor() {
        super();
        this._t = createTranslatorForFileTrash();
        this._locale = undefined;
        this._groups = [];
        this._keyword = '';
        this._expanded = new Set();
        this._loading = true;
        this._loadFailed = false;
        /** 加载失败的技术原因（主进程/预加载抛出的 message，展示在失败态下方） */
        this._loadErrorMessage = '';
        this._restoring = new Set();
        this._opening = new Set();
        /** 待定位的任务（右键进入时由宿主 postMessage 下发，数据到位后消费） */
        this._pendingFocusTaskId = null;
        /** 定位的任务在回收站里没有任何条目（数据到位后才能判定） */
        this._focusMissing = false;
        /** 待滚动到可见位置的任务（定位生效后消费一次） */
        this._scrollToTaskId = null;
        /** 在飞的列表请求（并发指令合并到同一次请求，避免旧数据覆盖新数据） */
        this._loadPromise = null;
        /** 已展开分组的任务上下文（最后一条用户消息）；null 表示任务已无上下文 */
        this._contexts = new Map();
        /** 在飞的任务上下文请求（去重，展开/收起反复切换不重复拉取） */
        this._contextLoading = new Set();
        /** 列表刷新代次：刷新时递增，用来丢弃刷新前发出的上下文请求结果 */
        this._contextEpoch = 0;
        /** 每页条数（用户偏好，跨任务共用） */
        this._pageSize = DEFAULT_PAGE_SIZE;
        /** 各任务当前页码（从 1 开始）；未记录的按第一页处理 */
        this._pageByTask = new Map();
        this._localeUnsubscribers = [];
        this._onFocusMessage = (event) => {
            const data = event.data;
            if (!data || typeof data !== 'object') return;
            if (data.type === FOCUS_MESSAGE_TYPE) {
                if (typeof data.taskId !== 'string' || !data.taskId) return;
                void this._focusTask(data.taskId);
                return;
            }
            if (data.type === REFRESH_MESSAGE_TYPE) void this._load();
        };
    }

    async connectedCallback() {
        // 宿主在首屏就绪后立刻下发定位/刷新指令：监听必须在任何 await 之前注册，
        // 否则慢机器上第一条指令会落空（同一引用重复注册是无害的）
        window.addEventListener('message', this._onFocusMessage);
        let setting;
        try {
            setting = await window.settingAPI?.loadSettingObject?.();
        } catch {
            setting = undefined;
        }
        this._applyLocaleSetting(setting);
        // 等待设置加载期间元素可能已被移除，避免对脱离 DOM 的元素继续初始化
        if (!this.isConnected) return;
        this._subscribeLocaleChanges();
        this._injectStyles();
        this._mount();
        void this._load();
    }

    disconnectedCallback() {
        window.removeEventListener('message', this._onFocusMessage);
        for (const unsubscribe of this._localeUnsubscribers) unsubscribe?.();
        this._localeUnsubscribers = [];
    }

    // ── 语言 ────────────────────────────────────────────────────────────────

    _applyLocaleSetting(setting) {
        this._locale = resolveRendererLocale(setting);
        this._t = createTranslatorForFileTrash(setting);
    }

    /** 语言设置变化 / 语言包增删时重建翻译器并重绘（搜索框的输入值与焦点保持不变） */
    _subscribeLocaleChanges() {
        if (this._localeUnsubscribers.length > 0) return;
        const unsubscribeSetting = window.settingAPI?.onSettingChanged?.((setting) => {
            if (!this.isConnected) return;
            if (resolveRendererLocale(setting) === this._locale) return;
            this._applyLocaleSetting(setting);
            this._renderTexts();
            this._renderList();
        });
        const unsubscribeLocalePacks = onLocalePacksChanged(() => {
            if (!this.isConnected) return;
            void window.settingAPI
                ?.loadSettingObject?.()
                .then((setting) => {
                    if (!this.isConnected) return;
                    this._applyLocaleSetting(setting);
                    this._renderTexts();
                    this._renderList();
                })
                .catch(() => {});
        });
        this._localeUnsubscribers = [unsubscribeSetting, unsubscribeLocalePacks];
    }

    _injectStyles() {
        if (document.getElementById('filetrash-custom-css')) return;
        const style = document.createElement('style');
        style.id = 'filetrash-custom-css';
        style.textContent = STYLE;
        document.head.appendChild(style);
    }

    // ── 数据 ────────────────────────────────────────────────────────────────

    /**
     * 拉取全量分组。并发调用合并到同一个在飞请求：首屏加载与宿主刚下发的刷新
     * 可能同时发生，各自发一次请求会让较早的数据覆盖较新的数据。
     */
    async _load() {
        if (this._loadPromise) return this._loadPromise;
        this._loadPromise = this._runLoad().finally(() => {
            this._loadPromise = null;
        });
        return this._loadPromise;
    }

    async _runLoad() {
        this._loading = true;
        this._loadFailed = false;
        this._loadErrorMessage = '';
        this._renderList();
        try {
            const groups = await callApp('listTaskGroups');
            this._groups = Array.isArray(groups) ? groups : [];
            // 列表刷新后任务上下文可能已变（用户又在任务里说了话）：作废缓存，
            // 已展开的分组会在下一次渲染时重新拉取
            this._contextEpoch += 1;
            this._contexts.clear();
            this._contextLoading.clear();
        } catch (error) {
            console.error('loading file trash groups failed', error);
            this._loadFailed = true;
            this._loadErrorMessage = error instanceof Error ? error.message : String(error);
            this._groups = [];
        } finally {
            this._loading = false;
        }
        this._applyPendingFocus();
        this._renderList();
    }

    /**
     * 消费待定位任务：只展开该任务并收起其余任务；没有任何条目的任务仅提示
     * （用户明确点了这个任务的回收站，静默无反应会像"坏了"）。
     * 普通加载（无待定位任务）在尚未展开任何分组时默认展开最新的一组。
     */
    _applyPendingFocus() {
        const taskId = this._pendingFocusTaskId;
        this._pendingFocusTaskId = null;
        if (!taskId) {
            this._focusMissing = false;
            if (this._expanded.size === 0 && this._groups.length > 0) {
                this._expanded = new Set([this._groups[0].task_id]);
            }
            return;
        }
        this._focusMissing = !this._groups.some((group) => group.task_id === taskId);
        this._expanded = this._focusMissing ? new Set() : new Set([taskId]);
        // 目标任务可能排在一屏之外：展开后滚到可见位置
        this._scrollToTaskId = this._focusMissing ? null : taskId;
    }

    async _focusTask(taskId) {
        this._pendingFocusTaskId = taskId;
        // 重新进入应用时清空搜索：右键定位语义优先级高于上一次的搜索条件
        this._keyword = '';
        const input = this.querySelector('.ft-search-input');
        if (input) input.value = '';
        this._syncSearchClearVisibility();
        // 定位是"重新进入"语义：该任务从第一页看起（页码是按任务的浏览位置）
        this._pageByTask.delete(taskId);
        // 首屏还没挂载：pending 由首屏加载消费，不必另起一次请求
        if (!this.querySelector('.ft-list')) return;
        // 有请求在飞时等它结束再发：直接复用会让本次定位的 pending 被那一轮吃掉
        if (this._loadPromise) await this._loadPromise;
        await this._load();
    }

    /** 按关键字过滤（支持 `*` 通配符）：任务下没有任何命中条目时整组隐藏 */
    _visibleGroups() {
        const keyword = this._keyword.trim().toLowerCase();
        if (!keyword) {
            return this._groups.map((group) => ({ group, entries: group.entries }));
        }
        const result = [];
        for (const group of this._groups) {
            const entries = group.entries.filter((entry) => matchesKeyword(entry.original_path.toLowerCase(), keyword));
            if (entries.length > 0) result.push({ group, entries });
        }
        return result;
    }

    // ── 交互 ────────────────────────────────────────────────────────────────

    _onSearchInput(value) {
        this._keyword = value;
        this._syncSearchClearVisibility();
        this._focusMissing = false;
        // 命中集合变了：各任务回到第一页，避免停在越界的页码上
        this._pageByTask.clear();
        // 搜索态：命中分组自动展开，才能看到匹配到的文件；清空后回到"只展开最新一组"
        const visible = this._visibleGroups();
        if (this._keyword.trim()) {
            this._expanded = new Set(visible.map((item) => item.group.task_id));
        } else {
            this._expanded = new Set(this._groups.length > 0 ? [this._groups[0].task_id] : []);
        }
        this._renderList();
    }

    _syncSearchClearVisibility() {
        this.querySelector('.ft-search')?.classList.toggle('has-value', !!this._keyword.trim());
    }

    _toggleGroup(taskId) {
        if (!taskId) return;
        const next = new Set(this._expanded);
        if (next.has(taskId)) {
            next.delete(taskId);
        } else {
            next.add(taskId);
        }
        this._expanded = next;
        this._renderList();
    }

    /** "打开"：以原始文件名的临时副本用系统默认应用打开回收站内容（预览语义） */
    async _openEntry(taskId, uuid) {
        if (!taskId || !uuid || this._opening.has(uuid)) return;
        this._opening.add(uuid);
        this._renderList();
        try {
            await callApp('openEntry', taskId, uuid);
        } catch (error) {
            await this._showResult('danger', 'openFailedTitle', 'openFailedMessage', {
                message: error instanceof Error ? error.message : String(error)
            });
        } finally {
            this._opening.delete(uuid);
            this._renderList();
        }
    }

    async _restoreEntry(taskId, uuid) {
        if (!taskId || !uuid || this._restoring.has(uuid)) return;
        this._restoring.add(uuid);
        this._renderList();
        try {
            const first = await callApp('restoreEntry', taskId, uuid, false);
            if (first?.restored) {
                await this._showResult('success', 'restoreSuccessTitle', 'restoreSuccessMessage', {
                    path: first.target ?? ''
                });
                return;
            }
            if (first?.identical) {
                await this._showResult('info', 'identicalTitle', 'identicalMessage', { path: first.target ?? '' });
                return;
            }
            if (first?.exists && first.target) {
                // 目标已存在且内容不同：展示现有文件的修改时间，确认后覆盖
                const mtimeText =
                    typeof first.target_mtime === 'number' && Number.isFinite(first.target_mtime)
                        ? new Date(first.target_mtime).toLocaleString()
                        : '';
                const message = mtimeText
                    ? this._t('renderer.filetrash.overwriteMessage', { mtime: mtimeText, path: first.target })
                    : this._t('renderer.filetrash.overwriteMessageNoTime', { path: first.target });
                const confirmed = await showConfirmModal({
                    variant: 'warn',
                    title: this._t('renderer.filetrash.overwriteTitle'),
                    message: this._modalText(message),
                    confirmText: this._t('renderer.filetrash.overwriteConfirm'),
                    cancelText: this._t('renderer.filetrash.cancel')
                });
                if (!confirmed) return;
                const second = await callApp('restoreEntry', taskId, uuid, true);
                if (second?.restored) {
                    await this._showResult('success', 'restoreSuccessTitle', 'restoreSuccessMessage', {
                        path: second.target ?? first.target
                    });
                } else {
                    await this._showRestoreFailure(second?.message);
                }
                return;
            }
            await this._showRestoreFailure(first?.message);
        } catch (error) {
            await this._showRestoreFailure(error instanceof Error ? error.message : String(error));
        } finally {
            this._restoring.delete(uuid);
            // 重绘必须放在 finally：成功/一致分支会提前 return，按钮需恢复可点
            this._renderList();
        }
    }

    async _showRestoreFailure(message) {
        await this._showResult('danger', 'restoreFailedTitle', 'restoreFailedMessage', { message: message || '' });
    }

    /** 结果类单按钮弹窗：打开/找回成功与失败共用 */
    async _showResult(variant, titleKey, messageKey, params) {
        await showConfirmModal({
            variant,
            title: this._t(`renderer.filetrash.${titleKey}`),
            message: this._modalText(this._t(`renderer.filetrash.${messageKey}`, params)),
            confirmText: this._t('renderer.filetrash.confirm'),
            cancelText: ''
        });
    }

    /** 弹窗消息文本：HTML 转义 + 换行转 <br>（showConfirmModal 的 message 按 HTML 渲染） */
    _modalText(text) {
        return escapeHtml(text).replace(/\n/g, '<br>');
    }

    // ── 渲染 ────────────────────────────────────────────────────────────────

    _mount() {
        this.innerHTML = `
            <div class="ft-root">
                <header class="ft-header">
                    <div class="ft-headline">
                        <div class="ft-title-icon">${icon('trash')}</div>
                        <div class="ft-headline-text">
                            <h1 class="ft-title"></h1>
                            <div class="ft-summary"></div>
                        </div>
                    </div>
                    <div class="ft-search">
                        <span class="ft-search-glyph">${icon('search')}</span>
                        <input class="ft-search-input" type="text" autocomplete="off" spellcheck="false">
                        <button class="ft-search-clear" type="button">${icon('close')}</button>
                    </div>
                </header>
                <div class="ft-notice" hidden></div>
                <div class="ft-scroll">
                    <div class="ft-list"></div>
                </div>
            </div>
        `;

        const searchInput = this.querySelector('.ft-search-input');
        searchInput?.addEventListener('input', () => this._onSearchInput(searchInput.value));
        this.querySelector('.ft-search-clear')?.addEventListener('click', () => {
            if (searchInput) searchInput.value = '';
            this._onSearchInput('');
            searchInput?.focus();
        });

        const list = this.querySelector('.ft-list');
        list?.addEventListener('click', (event) => {
            const target = event.target;
            if (!(target instanceof Element)) return;
            const retry = target.closest('.ft-retry-btn');
            if (retry) {
                void this._load();
                return;
            }
            const header = target.closest('.ft-group-header');
            if (header) {
                this._toggleGroup(header.getAttribute('data-task') || '');
                return;
            }
            const button = target.closest('button[data-action]');
            if (!button) return;
            const taskId = button.getAttribute('data-task') || '';
            const uuid = button.getAttribute('data-uuid') || '';
            const action = button.getAttribute('data-action');
            if (action === 'open') void this._openEntry(taskId, uuid);
            if (action === 'restore') void this._restoreEntry(taskId, uuid);
            if (action === 'page-prev') this._changePage(taskId, -1);
            if (action === 'page-next') this._changePage(taskId, 1);
        });
        list?.addEventListener('change', (event) => {
            const target = event.target;
            if (!(target instanceof Element)) return;
            const select = target.closest('select.ft-pager-size');
            if (!select) return;
            this._setPageSize(Number(select.value));
        });

        this._renderTexts();
    }

    /** 静态文案（标题、占位符、无障碍标签）：语言切换时重放 */
    _renderTexts() {
        const title = this.querySelector('.ft-title');
        if (title) title.textContent = this._t('renderer.filetrash.title');
        const input = this.querySelector('.ft-search-input');
        if (input) input.setAttribute('placeholder', this._t('renderer.filetrash.searchPlaceholder'));
        const clear = this.querySelector('.ft-search-clear');
        if (clear) {
            const label = this._t('renderer.filetrash.searchClear');
            clear.setAttribute('title', label);
            clear.setAttribute('aria-label', label);
        }
    }

    _renderList() {
        const list = this.querySelector('.ft-list');
        const summary = this.querySelector('.ft-summary');
        const notice = this.querySelector('.ft-notice');
        if (!list || !summary || !notice) return;

        if (this._loading) {
            summary.textContent = '';
            notice.hidden = true;
            list.innerHTML = this._stateHtml('loading', this._t('renderer.filetrash.loading'));
            return;
        }
        if (this._loadFailed) {
            summary.textContent = '';
            notice.hidden = true;
            list.innerHTML = this._stateHtml(
                'error',
                this._t('renderer.filetrash.loadFailed'),
                this._loadErrorMessage,
                `<button class="ft-retry-btn" type="button">${escapeHtml(this._t('renderer.filetrash.retry'))}</button>`
            );
            return;
        }

        const visible = this._visibleGroups();
        const fileCount = visible.reduce((sum, item) => sum + item.entries.length, 0);
        // 计数行始终占位（0 也显示 0 个任务），否则搜索无结果时整行消失会让标题上下跳
        summary.textContent = this._t('renderer.filetrash.summary', {
            tasks: String(visible.length),
            files: String(fileCount)
        });

        // 右键定位的任务一条记录都没有：给出可见提示，避免"点了没反应"
        notice.hidden = !this._focusMissing;
        if (this._focusMissing) notice.textContent = this._t('renderer.filetrash.focusEmpty');

        if (this._groups.length === 0) {
            list.innerHTML = this._stateHtml(
                'empty',
                this._t('renderer.filetrash.empty'),
                this._t('renderer.filetrash.emptyHint')
            );
            return;
        }
        if (visible.length === 0) {
            list.innerHTML = this._stateHtml(
                'empty',
                this._t('renderer.filetrash.noMatch'),
                this._t('renderer.filetrash.noMatchHint')
            );
            return;
        }

        list.innerHTML = visible.map((item) => this._groupHtml(item.group, item.entries)).join('');
        this._scrollToFocusedGroup(list);
        this._loadContextsForExpanded();
    }

    /**
     * 已展开分组按需拉取任务上下文（最后一条用户消息）：展开才拉，任务完整数据
     * 只在需要时让主进程懒加载；失败按"无上下文"处理，不影响列表本身。
     */
    _loadContextsForExpanded() {
        const epoch = this._contextEpoch;
        // 刷新后消失的任务可能还留在展开集里：不为它发请求（主进程只会回 null）
        const knownTasks = new Set(this._groups.map((group) => group.task_id));
        for (const taskId of this._expanded) {
            if (!knownTasks.has(taskId)) continue;
            if (this._contexts.has(taskId) || this._contextLoading.has(taskId)) continue;
            this._contextLoading.add(taskId);
            callApp('getTaskContext', taskId)
                .then((context) => {
                    // 刷新前的请求结果可能已经过期，直接丢弃
                    if (epoch !== this._contextEpoch) return;
                    this._contexts.set(taskId, context ?? null);
                })
                .catch((error) => {
                    console.error('loading file trash task context failed', error);
                    if (epoch !== this._contextEpoch) return;
                    this._contexts.set(taskId, null);
                })
                .finally(() => {
                    if (epoch !== this._contextEpoch) return;
                    this._contextLoading.delete(taskId);
                    if (this.isConnected) this._renderList();
                });
        }
    }

    /** 任务上下文行：没有最后一条用户消息时不占位 */
    _contextHtml(group) {
        const context = this._contexts.get(group.task_id);
        const message = context?.last_user_message ?? '';
        if (!message) return '';
        return `
            <div class="ft-context">
                <span class="ft-context-label">${escapeHtml(this._t('renderer.filetrash.lastMessage'))}</span>
                <span class="ft-context-text" title="${escapeHtml(message)}">${escapeHtml(message)}</span>
            </div>`;
    }

    /** 定位生效后把目标任务滚到可见位置（只消费一次，避免用户后续浏览时被拉回） */
    _scrollToFocusedGroup(list) {
        const taskId = this._scrollToTaskId;
        if (!taskId) return;
        this._scrollToTaskId = null;
        for (const group of list.querySelectorAll('.ft-group')) {
            if (group.getAttribute('data-task') !== taskId) continue;
            group.scrollIntoView({ block: 'nearest' });
            return;
        }
    }

    _stateHtml(kind = 'empty', title = '', hint = '', extraHtml = '') {
        const iconName = kind === 'error' ? 'alert' : 'trash';
        return `
            <div class="ft-state${kind === 'error' ? ' ft-state-error' : ''}">
                <div class="ft-state-icon">${icon(iconName)}</div>
                <div class="ft-state-title">${escapeHtml(title)}</div>
                ${hint ? `<div class="ft-state-hint">${escapeHtml(hint)}</div>` : ''}
                ${extraHtml}
            </div>`;
    }

    _groupHtml(group, entries) {
        const isOpen = this._expanded.has(group.task_id);
        const taskName = group.task_name || this._t('renderer.filetrash.unnamedTask');
        const latest = entries[0]?.deleted_at ?? '';
        const meta = [
            this._t('renderer.filetrash.taskFiles', { count: String(entries.length) }),
            this._relativeTime(latest)
        ]
            .filter(Boolean)
            .join(' · ');
        const toggleLabel = this._t(isOpen ? 'renderer.filetrash.collapse' : 'renderer.filetrash.expand');
        return `
            <section class="ft-group${isOpen ? ' is-open' : ''}" data-task="${escapeHtml(group.task_id)}">
                <button class="ft-group-header" type="button" data-task="${escapeHtml(group.task_id)}"
                        aria-expanded="${isOpen ? 'true' : 'false'}" title="${escapeHtml(toggleLabel)}">
                    <span class="ft-chevron">${icon('chevron')}</span>
                    <span class="ft-group-name" title="${escapeHtml(taskName)}">${escapeHtml(taskName)}</span>
                    <span class="ft-group-meta">${escapeHtml(meta)}</span>
                </button>
                ${isOpen ? this._tableHtml(group, entries) : ''}
            </section>`;
    }

    _tableHtml(group, entries) {
        const total = entries.length;
        const pageCount = Math.max(1, Math.ceil(total / this._pageSize));
        const page = Math.min(Math.max(1, this._pageByTask.get(group.task_id) ?? 1), pageCount);
        const start = (page - 1) * this._pageSize;
        const rows = entries
            .slice(start, start + this._pageSize)
            .map((entry) => this._rowHtml(group.task_id, entry))
            .join('');
        return `
            ${this._contextHtml(group)}
            <table class="ft-table">
                <thead>
                    <tr>
                        <th>${escapeHtml(this._t('renderer.filetrash.columnName'))}</th>
                        <th class="ft-col-time">${escapeHtml(this._t('renderer.filetrash.columnTime'))}</th>
                        <th class="ft-col-actions">${escapeHtml(this._t('renderer.filetrash.columnActions'))}</th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
            ${total > DEFAULT_PAGE_SIZE ? this._pagerHtml(group.task_id, total, page, pageCount) : ''}`;
    }

    /** 分页条：页码/总条数 + 上下页 + 每页条数（多于一页才需要，见 _tableHtml 的调用条件） */
    _pagerHtml(taskId, total, page, pageCount) {
        const sizeLabel = this._t('renderer.filetrash.pageSizeLabel');
        const options = PAGE_SIZE_OPTIONS.map(
            (size) => `<option value="${size}"${size === this._pageSize ? ' selected' : ''}>${size}</option>`
        ).join('');
        const task = escapeHtml(taskId);
        return `
            <div class="ft-pager">
                <span class="ft-pager-info">${escapeHtml(
                    this._t('renderer.filetrash.pageInfo', {
                        page: String(page),
                        pages: String(pageCount),
                        count: String(total)
                    })
                )}</span>
                <div class="ft-pager-actions">
                    <button class="ft-btn" type="button" data-action="page-prev" data-task="${task}"${
                        page <= 1 ? ' disabled' : ''
                    }>${escapeHtml(this._t('renderer.filetrash.prevPage'))}</button>
                    <button class="ft-btn" type="button" data-action="page-next" data-task="${task}"${
                        page >= pageCount ? ' disabled' : ''
                    }>${escapeHtml(this._t('renderer.filetrash.nextPage'))}</button>
                    <select class="ft-pager-size" data-task="${task}" title="${escapeHtml(
                        sizeLabel
                    )}" aria-label="${escapeHtml(sizeLabel)}">${options}</select>
                </div>
            </div>`;
    }

    /** 翻页：只在同一任务内移动，页码按命中后的条目数收口 */
    _changePage(taskId, delta) {
        const item = this._visibleGroups().find((candidate) => candidate.group.task_id === taskId);
        if (!item) return;
        const pageCount = Math.max(1, Math.ceil(item.entries.length / this._pageSize));
        const current = Math.min(Math.max(1, this._pageByTask.get(taskId) ?? 1), pageCount);
        const next = Math.min(pageCount, Math.max(1, current + delta));
        if (next === current) return;
        this._pageByTask.set(taskId, next);
        this._renderList();
    }

    /** 切换每页条数：所有任务回到第一页（旧页码在新页大小下没有意义） */
    _setPageSize(size) {
        if (!PAGE_SIZE_OPTIONS.includes(size) || size === this._pageSize) return;
        this._pageSize = size;
        this._pageByTask.clear();
        this._renderList();
    }

    _rowHtml(taskId, entry) {
        const name = fileNameOf(entry.original_path);
        const restoring = this._restoring.has(entry.uuid);
        const opening = this._opening.has(entry.uuid);
        return `
            <tr class="ft-row">
                <td>
                    <div class="ft-file">
                        <span class="ft-file-icon">${icon('file')}</span>
                        <div class="ft-file-text">
                            <div class="ft-file-name" title="${escapeHtml(name)}">${escapeHtml(name)}</div>
                            <div class="ft-file-path" title="${escapeHtml(entry.original_path)}">${escapeHtml(entry.original_path)}</div>
                        </div>
                    </div>
                </td>
                <td class="ft-col-time"><span class="ft-time">${escapeHtml(formatDeletedAt(entry.deleted_at))}</span></td>
                <td class="ft-col-actions">
                    <div class="ft-actions">
                        <button class="ft-btn" type="button" data-action="open"
                                data-task="${escapeHtml(taskId)}" data-uuid="${escapeHtml(entry.uuid)}"
                                title="${escapeHtml(this._t('renderer.filetrash.openTitle'))}" ${opening ? 'disabled' : ''}>
                            ${escapeHtml(this._t(opening ? 'renderer.filetrash.opening' : 'renderer.filetrash.open'))}
                        </button>
                        <button class="ft-btn ft-btn-primary" type="button" data-action="restore"
                                data-task="${escapeHtml(taskId)}" data-uuid="${escapeHtml(entry.uuid)}"
                                title="${escapeHtml(this._t('renderer.filetrash.restoreTitle'))}" ${restoring ? 'disabled' : ''}>
                            ${escapeHtml(this._t(restoring ? 'renderer.filetrash.restoring' : 'renderer.filetrash.restore'))}
                        </button>
                    </div>
                </td>
            </tr>`;
    }

    _relativeTime(iso) {
        const time = Date.parse(iso);
        if (!Number.isFinite(time)) return '';
        const diffMs = Date.now() - time;
        const oneMinute = 60 * 1000;
        const oneHour = 60 * oneMinute;
        if (diffMs < oneMinute) return this._t('renderer.filetrash.justNow');
        if (diffMs < oneHour) {
            return this._t('renderer.filetrash.minutesAgo', { count: String(Math.floor(diffMs / oneMinute)) });
        }
        if (diffMs < 24 * oneHour) {
            return this._t('renderer.filetrash.hoursAgo', { count: String(Math.floor(diffMs / oneHour)) });
        }
        return formatDeletedAt(iso);
    }
}

if (!customElements.get('filetrash-entry-widget')) {
    customElements.define('filetrash-entry-widget', FileTrashEntryWidget);
}
