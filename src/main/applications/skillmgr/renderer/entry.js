/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 */

import dropdownCss from '../../../../renderer/styles/dropdown.css?inline';
import {
    bindDropdownSelects,
    renderDropdownSelect,
    updateDropdownSelect
} from '../../../../renderer/components/dropdown-select.js';
import { OVERLAY_CSS } from '../../../../common/overlay-styles.js';
import { classifyErrorText } from '../../../../utils/error-beautify.js';
import { neutralizeMarkdownHtml } from '../../../../common/markdown/markdown-html-safety.js';
import { showConfirmModal, renderIcon, bindOverlayDismiss } from '../../../../renderer/components/confirmModal';
import { onLocalePacksChanged, resolveRendererLocale } from '../../../../renderer/locale.js';
import { adoptDeferredSubscription } from '../../../../renderer/deferredSubscription.js';
import { createTranslatorForSkillMgr, getBuiltinSkillDescription } from '../locale/renderer.js';
import { zhCn } from '../locale/zh-cn.js';
import { showDuplicateInstallModal } from './duplicateInstallModal.js';
import { getSkillInitial, getSkillPastel } from '../../../../renderer/components/skills/skill-detail-card.ts';
import { OPENDESK_THEME_CHANGED } from '../../../../renderer/theme/theme-iframe-bridge.ts';
import { syncShadowHostTheme } from '../../../../renderer/theme/theme-shadow-overrides.ts';

async function getPathFromFile(file) {
    if (!file) return null;
    const path = await window.fsAPI.getFilePath(file);
    return path ? String(path).replace(/\\/g, '/') : null;
}

function getSkillsAPI() {
    if (typeof window.applicationAPI === 'undefined') return null;
    return {
        list: () => window.applicationAPI.call('list'),
        refresh: () => window.applicationAPI.call('refresh'),
        getSkillsDirectory: () => window.applicationAPI.call('getSkillsDirectory'),
        addFromDirectory: (sourceDirectory) => window.applicationAPI.callMainWorld('addFromDirectory', sourceDirectory),
        addFromZip: (zipPath, skillRelPath) => window.applicationAPI.callMainWorld('addFromZip', zipPath, skillRelPath),
        addFromUrl: (url) => window.applicationAPI.callMainWorld('addFromUrl', url),
        delete: (skillId) => window.applicationAPI.call('delete', skillId),
        deleteSkills: (skillIds, callback) => window.applicationAPI.streamCall('deleteSkills', callback, skillIds),
        getRegistries: () => window.applicationAPI.call('getRegistries'),
        searchRegistry: (registryId, query, page, limit, cursor, categoryFilter) =>
            window.applicationAPI.call('searchRegistry', registryId, query, page, limit, cursor, categoryFilter),
        installFromRegistry: (installUrl, force, customName) =>
            window.applicationAPI.callMainWorld('installFromRegistry', installUrl, force, customName),
        skillExists: (skillName) => window.applicationAPI.call('skillExists', skillName),
        getSkillDetail: (skillId) => window.applicationAPI.call('getSkillDetail', skillId),
        sendNotification: (type, title, message) =>
            window.applicationAPI.call('sendNotification', type, title, message),
        getBuiltinSkills: () => window.applicationAPI.callMainWorld('getBuiltinSkills'),
        revealPluginSkillTools: (pluginId, skillName) =>
            window.applicationAPI.callMainWorld('revealPluginSkillTools', pluginId, skillName),
        scanDirectoryForSkills: (dirPath, callback) =>
            window.applicationAPI.streamCall('scanDirectoryForSkills', callback, dirPath),
        batchImportSkills: (skills, callback) =>
            window.applicationAPI.streamCall('batchImportSkills', callback, skills),
        getSkillStatus: (skillId) => window.applicationAPI.call('getSkillStatus', skillId),
        setSkillStatus: (skillId, enabled) => window.applicationAPI.call('setSkillStatus', skillId, enabled),
        setSkillsStatus: (skillIds, enabled) => window.applicationAPI.call('setSkillsStatus', skillIds, enabled),
        removeFromBlacklist: (skillId) => window.applicationAPI.call('removeFromBlacklist', skillId),
        // 分析相关接口走主进程（callMainWorld）
        getAnalyzeStatus: () => window.applicationAPI.callMainWorld('getAnalyzeStatus'),
        analyzeSkillDependencies: (skillIds, concurrency) =>
            window.applicationAPI.callMainWorld('analyzeSkillDependencies', skillIds, concurrency),
        generateSkillTests: (skillIds, concurrency) =>
            window.applicationAPI.callMainWorld('generateSkillTests', skillIds, concurrency),
        runSkillTests: (skillIds, concurrency, options) =>
            window.applicationAPI.callMainWorld('runSkillTests', skillIds, concurrency, options),
        runUnpassedSkillTests: (skillIds, concurrency, options) =>
            window.applicationAPI.callMainWorld('runUnpassedSkillTests', skillIds, concurrency, options),
        runSingleSkillTest: (skillId, testCaseIndex, options) =>
            window.applicationAPI.callMainWorld('runSingleSkillTest', skillId, testCaseIndex, options),
        stopAnalysis: () => window.applicationAPI.callMainWorld('stopAnalysis'),
        getExistingSkillMetadatas: () => window.applicationAPI.callMainWorld('getExistingSkillMetadatas'),
        exportSkillMetadatas: (skillIds, zipFilePath, options) =>
            window.applicationAPI.callMainWorld('exportSkillMetadatas', skillIds, zipFilePath, options),
        importSkillMetadatas: (zipFilePath) => window.applicationAPI.callMainWorld('importSkillMetadatas', zipFilePath),
        exportAnalyzePage: (filePath, skillIds) =>
            window.applicationAPI.callMainWorld('exportAnalyzePage', filePath, skillIds),
        deleteSkillMetadatas: (skillIds) => window.applicationAPI.callMainWorld('deleteSkillMetadatas', skillIds),
        getAnalysisPrompts: () => window.applicationAPI.callMainWorld('getAnalysisPrompts'),
        saveAnalysisPrompts: (prompts) => window.applicationAPI.callMainWorld('saveAnalysisPrompts', prompts)
    };
}

import { escapeHtml } from '../../../../common/utils/escape.js';
import { CHEVRON_RIGHT_SVG, WRENCH_SVG } from '../../../../common/ui-icons.js';
import { mergeRegistryTabState } from './registry-tabs.js';
import { Marked, Renderer } from 'marked';
import markdownCSS from '../../../../renderer/styles/print-markdown.css?inline';
import {
    buildSelectedSkillTestReportPage,
    TEST_RESULTS_REPORT_MODAL_CLASS,
    TEST_RESULTS_REPORT_STYLE
} from './testResultsReportPage.js';

const marked = new Marked();
const testCaseMarkdownRenderer = new Renderer();
testCaseMarkdownRenderer.html = (token) => {
    const raw = typeof token === 'string' ? token : (token?.raw ?? token?.text ?? '');
    return escapeHtml(raw);
};
const testCaseMarked = new Marked({ renderer: testCaseMarkdownRenderer });

function renderTestCaseMarkdown(content) {
    return testCaseMarked.parse(content || '');
}

function formatDownloads(n) {
    if (!n || n <= 0) return '';
    if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + 'w';
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(n);
}

const DEFAULT_SLOGAN_KEY = 'renderer.skill.defaultSlogan';

const TEST_FAILURE_REASON_CATEGORY_KEYS = {
    misconfigured: 'renderer.skill.failure.misconfigured',
    dependency_runtime: 'renderer.skill.failure.dependencyRuntime',
    input_data: 'renderer.skill.failure.inputData',
    external_service: 'renderer.skill.failure.externalService',
    skill_implementation: 'renderer.skill.failure.skillImplementation'
};

const REGISTRY_TABS = [
    { id: 'matrix', label: 'OpenHarmony Matrix', icon: '🔷', sloganKey: 'renderer.skill.slogan.matrix' },
    { id: 'clawhub', label: 'ClawHub', icon: '🐾', sloganKey: 'renderer.skill.slogan.clawhub' },
    { id: 'skillhub', label: 'SkillHub', icon: '💎', sloganKey: 'renderer.skill.slogan.skillhub' },
    { id: 'modelscope', label: 'ModelScope', icon: '🔮', sloganKey: 'renderer.skill.slogan.modelscope' }
];

const STYLE = `
:where(button, input, select, textarea, option, optgroup) { font-family: inherit; }
${OVERLAY_CSS}
:host {
    display: flex; flex-direction: column; height: 100%;
    font-family: var(--font-sans);
    font-size: 13px; color: #1d1d1f; box-sizing: border-box;
    overflow: hidden; background: #fff;
    -webkit-font-smoothing: antialiased;
}
:host([data-theme="dark"]) {
    color-scheme: dark;
    background: #1e1e1e !important;
    color: #cccccc !important;
}
:host([data-theme="dark"]) .header-area {
    background: rgba(37, 37, 38, 0.95);
    border-bottom-color: rgba(255, 255, 255, 0.2);
}
:host([data-theme="dark"]) .header-title {
    color: #cccccc;
    -webkit-text-fill-color: #cccccc;
}
:host([data-theme="dark"]) .seg-control {
    background: #333333;
}
:host([data-theme="dark"]) .seg-scroll-btn {
    background: #333333;
    border-color: rgba(255, 255, 255, 0.2);
    color: #ababab;
}
:host([data-theme="dark"]) .seg-scroll-btn:hover {
    background: #3f3f46;
    color: #cccccc;
}
:host([data-theme="dark"]) .seg-item {
    color: rgba(255, 255, 255, 0.55);
}
:host([data-theme="dark"]) .seg-item.active {
    background: #252526;
    color: #fff;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
}
:host([data-theme="dark"]) .action-btn {
    background: #333333;
    border-color: rgba(255, 255, 255, 0.2);
    color: #cccccc;
}
:host([data-theme="dark"]) .search-input {
    background: #333333;
    border-color: rgba(255, 255, 255, 0.2);
    color: #cccccc;
}
:host([data-theme="dark"]) .search-input::placeholder {
    color: #9d9d9d;
}
:host([data-theme="dark"]) .skill-card {
    background: #252526;
    border-color: rgba(255, 255, 255, 0.18);
    color: #cccccc;
}
:host([data-theme="dark"]) .hero-title {
    color: #e4e4e4;
    -webkit-text-fill-color: #e4e4e4;
    background: none;
    background-clip: unset;
}
:host([data-theme="dark"]) .card-title,
:host([data-theme="dark"]) .detail-name,
:host([data-theme="dark"]) .empty-title {
    color: #e4e4e4;
}
:host([data-theme="dark"]) .card-author,
:host([data-theme="dark"]) .card-id,
:host([data-theme="dark"]) .empty-hint,
:host([data-theme="dark"]) .loading-state,
:host([data-theme="dark"]) .loading-more,
:host([data-theme="dark"]) .registry-msg {
    color: #ababab;
}
:host([data-theme="dark"]) .detail-tool-name { color: #e4e4e4; }
:host([data-theme="dark"]) .detail-tool-icon {
    background: rgba(91, 141, 239, 0.18); color: #7AA5F2;
}
:host([data-theme="dark"]) .search-count {
    color: #8b8b8b;
}
:host([data-theme="dark"]) .mini-spinner {
    border-color: rgba(255, 255, 255, 0.18);
    border-top-color: #6BA3EF;
}
:host([data-theme="dark"]) .registry-filter-seg {
    background: #333333;
}
:host([data-theme="dark"]) .registry-filter-item {
    color: rgba(255, 255, 255, 0.55);
}
:host([data-theme="dark"]) .registry-filter-item.active {
    background: #252526; color: #fff;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
}
:host([data-theme="dark"]) .card-desc {
    color: #9d9d9d;
}
:host([data-theme="dark"]) .tag-score {
    background: #3f3f46;
    color: #ababab;
}
:host([data-theme="dark"]) .tag-star { background: rgba(251,191,36,0.15); color: #fcd34d; }
:host([data-theme="dark"]) .tag-download { background: rgba(96,165,250,0.15); color: #93c5fd; }
:host([data-theme="dark"]) .install-btn {
    background: rgba(96, 165, 250, 0.2);
    color: #93c5fd;
}
:host([data-theme="dark"]) .install-btn.installing {
    background: #333;
    color: #787878;
}
:host([data-theme="dark"]) .search-btn {
    background: #3b82f6;
    color: #fff;
}
:host([data-theme="dark"]) .more-btn {
    background: #333;
    border-color: rgba(255, 255, 255, 0.2);
    color: #cccccc;
}
:host([data-theme="dark"]) .more-btn:hover {
    border-color: rgba(223, 68, 54, 0.5);
    background: rgba(223, 68, 54, 0.12);
    color: #f87171;
}
:host([data-theme="dark"]) .more-badge {
    box-shadow: 0 0 0 2px #2b2b2b;
}
:host([data-theme="dark"]) .batch-tray {
    background: rgba(45, 45, 45, 0.9);
    border-color: rgba(255, 255, 255, 0.15);
}
:host([data-theme="dark"]) .tray-label { color: #ccc; }
:host([data-theme="dark"]) .tray-chip {
    background: transparent;
    border-color: rgba(255, 255, 255, 0.18);
}
:host([data-theme="dark"]) .tray-chip-name { color: #ccc; }
:host([data-theme="dark"]) .tray-chip-x { color: rgba(255, 255, 255, 0.45); }
:host([data-theme="dark"]) .tray-chip-x:hover { background: rgba(223, 68, 54, 0.2); color: #f87171; }
:host([data-theme="dark"]) .tray-clear { color: rgba(255, 255, 255, 0.55); }
:host([data-theme="dark"]) .tray-clear:hover { background: rgba(255, 255, 255, 0.08); color: #fff; }
:host([data-theme="dark"]) .batch-box {
    background: rgba(45, 45, 45, 0.9);
    border-color: rgba(255, 255, 255, 0.25);
}
:host([data-theme="dark"]) .skill-card.sel {
    background: rgba(223, 68, 54, 0.1);
}
:host([data-theme="dark"]) .batch-menu-head { color: #787878; }
:host([data-theme="dark"]) .batch-menu-empty { color: #787878; }
:host([data-theme="dark"]) .add-dropdown-item .icon.clear { background: rgba(255, 255, 255, 0.1); }
:host([data-theme="dark"]) .btn {
    background: #333;
    border-color: rgba(255, 255, 255, 0.2);
    color: #ccc;
}
:host([data-theme="dark"]) .btn-primary {
    background: #3b82f6;
    color: #fff;
}
:host([data-theme="dark"]) .add-dropdown-item,
:host([data-theme="dark"]) .modal-dialog label,
:host([data-theme="dark"]) .modal-dialog input,
:host([data-theme="dark"]) .modal-dialog textarea {
    color: #ccc;
}
:host([data-theme="dark"]) .add-dropdown-item .item-hint {
    color: #787878;
}
:host([data-theme="dark"]) .add-dropdown-item .item-name {
    color: #e5e7eb;
}
:host([data-theme="dark"]) .add-dropdown-item:hover {
    background: rgba(255, 255, 255, 0.08);
}
:host([data-theme="dark"]) .add-dropdown-section + .add-dropdown-section {
    border-top-color: rgba(255, 255, 255, 0.1);
}
:host([data-theme="dark"]) .add-dropdown-item .icon.folder { background: rgba(91,141,239,0.18); }
:host([data-theme="dark"]) .add-dropdown-item .icon.zip { background: rgba(232,147,90,0.18); }
:host([data-theme="dark"]) .add-dropdown-item .icon.url,
:host([data-theme="dark"]) .add-dropdown-item .icon.import { background: rgba(76,175,110,0.18); }
:host([data-theme="dark"]) .add-dropdown-item .icon.enable { background: rgba(91,141,239,0.18); }
:host([data-theme="dark"]) .add-dropdown-item .icon.disable { background: rgba(226, 162, 59, 0.18); }
:host([data-theme="dark"]) .add-dropdown-item .icon.delete { background: rgba(223, 68, 54, 0.18); }
:host([data-theme="dark"]) .search-clear,
:host([data-theme="dark"]) .analyze-filter-bar .search-clear {
    background: rgba(255,255,255,0.1);
    color: rgba(255,255,255,0.62);
}
:host([data-theme="dark"]) .search-clear:hover,
:host([data-theme="dark"]) .analyze-filter-bar .search-clear:hover {
    background: rgba(255,255,255,0.17);
    color: #fff;
}
:host([data-theme="dark"]) .add-dropdown,
:host([data-theme="dark"]) .batch-dropdown,
:host([data-theme="dark"]) .modal-dialog,
:host([data-theme="dark"]) .detail-dialog {
    background: #252526;
    border-color: rgba(255, 255, 255, 0.2);
    color: #cccccc;
}
:host([data-theme="dark"]) .detail-header {
    border-bottom-color: rgba(255, 255, 255, 0.12);
}
:host([data-theme="dark"]) .detail-header-info .detail-id {
    color: #ababab;
}
:host([data-theme="dark"]) .detail-section-label {
    color: #9d9d9d;
}
:host([data-theme="dark"]) .detail-desc,
:host([data-theme="dark"]) .detail-body-content {
    color: #e4e4e4;
}
:host([data-theme="dark"]) .detail-body-content {
    background: #333333;
    border-color: rgba(255, 255, 255, 0.12);
}
:host([data-theme="dark"]) .detail-meta-item {
    background: #333333;
    border-color: rgba(255, 255, 255, 0.12);
    color: #cccccc;
}
:host([data-theme="dark"]) .detail-meta-item .meta-label {
    color: #9d9d9d;
}
:host([data-theme="dark"]) .detail-meta-item .meta-value {
    color: #e4e4e4;
}
:host([data-theme="dark"]) .detail-resource-tag {
    background: #3f3f46;
    color: #cccccc;
}
:host([data-theme="dark"]) .detail-close {
    background: #3f3f46;
    color: #cccccc;
}
:host([data-theme="dark"]) .detail-close:hover {
    background: #4a4a4d;
    color: #fff;
}
:host([data-theme="dark"]) .detail-footer {
    background: #252526;
    border-top-color: rgba(255, 255, 255, 0.12);
}
:host([data-theme="dark"]) .detail-overlay {
    background: rgba(0, 0, 0, 0.55);
}
:host([data-theme="dark"]) .tab-panel::-webkit-scrollbar-thumb {
    background: rgba(255, 255, 255, 0.18);
}
:host([data-theme="dark"]) .tab-panel::-webkit-scrollbar-thumb:hover {
    background: rgba(255, 255, 255, 0.28);
}
*, *::before, *::after { box-sizing: border-box; }

/* ── Header ── */
.header-area {
    flex-shrink: 0;
    padding: 20px 24px 16px;
    background: rgba(255, 255, 255, 0.88);
    backdrop-filter: blur(24px) saturate(180%);
    -webkit-backdrop-filter: blur(24px) saturate(180%);
    -webkit-app-region: drag;
    border-bottom: 0.5px solid rgba(0, 0, 0, 0.06);
    position: relative; z-index: 100;
}
.header-title {
    font-size: 22px; font-weight: 700; color: #1d1d1f;
    letter-spacing: -0.03em; margin-bottom: 14px;
    -webkit-app-region: no-drag;
}
.seg-row {
    display: flex; align-items: center; gap: 4px;
    -webkit-app-region: no-drag;
}
.seg-control-container {
    flex: 1; min-width: 0; overflow: hidden;
    display: flex;
}
.seg-control {
    display: inline-flex; flex: 1; min-width: 0;
    background: rgba(0, 0, 0, 0.04);
    border-radius: 10px; padding: 3px; gap: 2px;
    overflow-x: auto;
    scrollbar-width: none;
    -ms-overflow-style: none;
}
.seg-control::-webkit-scrollbar { display: none; }
.seg-scroll-btn {
    display: none;
    align-items: center; justify-content: center;
    width: 24px; height: 34px;
    background: rgba(255,255,255,0.8);
    border: 1px solid rgba(0,0,0,0.06);
    border-radius: 8px;
    cursor: pointer; color: #999;
    flex-shrink: 0; z-index: 10;
    transition: all 0.15s;
}
.seg-scroll-btn:hover { color: #555; background: #f5f5f5; }
.seg-scroll-btn svg { width: 14px; height: 14px; }
.seg-item {
    padding: 7px 13px; border-radius: 8px; border: none;
    background: transparent; color: rgba(0, 0, 0, 0.4);
    font-size: 12px; font-weight: 500; cursor: pointer;
    transition: all 0.22s cubic-bezier(0.4, 0, 0.2, 1);
    font-family: inherit; white-space: nowrap; flex-shrink: 0;
    display: inline-flex; align-items: center; gap: 5px; line-height: 1;
}
.seg-item:hover { color: rgba(0, 0, 0, 0.6); }
.seg-item.active {
    background: #fff; color: #1d1d1f;
    box-shadow: 0 1px 3px rgba(0,0,0,0.06), 0 0.5px 1px rgba(0,0,0,0.03);
}
.seg-item .seg-icon { font-size: 13px; }
.seg-item .seg-badge {
    font-size: 10px; background: rgba(0,0,0,0.05); border-radius: 10px;
    padding: 1px 7px; font-weight: 600; line-height: 1.4;
}
.seg-item.active .seg-badge { background: rgba(90,140,240,0.12); color: #5B8DEF; }

/* ── Action buttons (next to tabs, like image 1) ── */
.header-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.action-btn {
    width: 34px; height: 34px; border-radius: 9px; border: 1px solid rgba(0,0,0,0.08);
    background: #fff; color: #444; font-size: 16px; cursor: pointer;
    display: flex; align-items: center; justify-content: center;
    transition: all 0.15s; font-family: inherit;
}
.action-btn:hover { background: #f8f8f8; border-color: rgba(0,0,0,0.12); }
.action-btn:active { transform: scale(0.95); }
.action-btn:disabled { opacity: 0.35; cursor: not-allowed; transform: none; }

/* ── Add Dropdown ── */
.add-dropdown-anchor { position: relative; }
/* .batch-dropdown（⋯ 全量操作菜单）与 .add-dropdown 共用同一 dropdown 形态 */
.add-dropdown,
.batch-dropdown {
    display: none; flex-direction: column;
    position: absolute; top: calc(100% + 6px); right: 0;
    width: 260px; background: #fff; border-radius: 12px;
    border: 1px solid rgba(0,0,0,0.06);
    box-shadow: 0 8px 32px -8px rgba(0,0,0,0.14), 0 2px 8px -1px rgba(0,0,0,0.04);
    z-index: 9999; overflow: hidden; animation: dropdown-in 0.16s ease-out;
}
.add-dropdown.visible,
.batch-dropdown.visible { display: flex; }
@keyframes dropdown-in {
    from { opacity: 0; transform: translateY(-4px) scale(0.98); }
    to { opacity: 1; transform: translateY(0) scale(1); }
}
.add-dropdown-section { padding: 3px; }
.add-dropdown-section + .add-dropdown-section { border-top: 1px solid rgba(0,0,0,0.04); }
.add-dropdown-item {
    display: flex; flex-direction: row; align-items: center;
    width: 100%; padding: 8px 10px; border: none; background: transparent;
    border-radius: 8px; cursor: pointer; text-align: left;
    font-size: 13px; color: #1d1d1f; font-family: inherit; transition: background 0.12s;
    gap: 10px;
}
.add-dropdown-item:hover { background: #f5f5f5; }
.add-dropdown-item .icon {
    width: 30px; height: 30px; border-radius: 8px;
    display: flex; align-items: center; justify-content: center;
    font-size: 14px; flex-shrink: 0;
}
.add-dropdown-item .icon.folder { background: #EBF3FE; color: #5B8DEF; }
.add-dropdown-item .icon.zip { background: #FEF1E6; color: #E8935A; }
.add-dropdown-item .icon.url { background: #E7F6EA; color: #4CAF6E; }
.add-dropdown-item .icon.import { background: #E7F6EA; color: #4CAF6E; }
.add-dropdown-item .icon.pick { background: #EBF1FB; color: #4267B2; }
.add-dropdown-item .icon.clear { background: #F1EFEC; color: #8A8580; }
.add-dropdown-item .icon.enable { background: #E7F5EE; color: #1F9D66; }
.add-dropdown-item .icon.disable { background: #FDF3E3; color: #B87503; }
.add-dropdown-item .icon.delete { background: #FDEEEC; color: #DF4436; }
.add-dropdown-item .item-info { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.add-dropdown-item .item-name { font-weight: 600; font-size: 13px; line-height: 1.3; color: #1d1d1f; }
.add-dropdown-item .item-hint { font-size: 11px; color: #aaa; line-height: 1.35; }
.add-dropdown-item.disabled { opacity: 0.5; cursor: not-allowed; }
.add-dropdown-item.dis { opacity: 0.42; pointer-events: none; }
.batch-menu-head {
    font-size: 10.5px; color: #B4AFA9; letter-spacing: 0.5px;
    padding: 7px 10px 3px; font-weight: 600;
}
.batch-menu-empty { font-size: 11.5px; color: #B4AFA9; line-height: 1.6; padding: 2px 10px 7px; }

/* ── URL Dialog ── */
.url-dialog-overlay {
    display: none; position: fixed; inset: 0;
    z-index: 10000;
    align-items: center; justify-content: center;
    animation: fade-in 0.15s ease;
}
.url-dialog-overlay.visible { display: flex; }
@keyframes fade-in { from { opacity: 0; } to { opacity: 1; } }
.modal-dialog {
    background: #fff; border-radius: 16px; padding: 24px;
    width: 480px; max-width: 90%;
    box-shadow: 0 24px 80px -16px rgba(0,0,0,0.2);
    animation: dialog-in 0.2s ease-out; max-height: 80vh; overflow-y: auto;
}
@keyframes dialog-in {
    from { opacity: 0; transform: scale(0.95) translateY(8px); }
    to { opacity: 1; transform: scale(1) translateY(0); }
}
.modal-dialog h3 { margin: 0 0 4px; font-size: 15px; font-weight: 600; }
.modal-dialog .hint { font-size: 12px; color: #999; margin-bottom: 14px; }
.modal-dialog input[type="url"] {
    width: 100%; padding: 10px 12px; border: 1px solid rgba(0,0,0,0.1); border-radius: 10px;
    font-size: 13px; font-family: inherit; outline: none; background: #fff;
    transition: border-color 0.15s, box-shadow 0.15s;
}
.modal-dialog input[type="url"]:focus {
    border-color: #8BB8F0; box-shadow: 0 0 0 3px rgba(90,140,240,0.1);
}
.dialog-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 16px; }
.btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 16px; border-radius: 8px; border: 1px solid rgba(0,0,0,0.08); background: #fff; color: #333; cursor: pointer; font-size: 12px; font-weight: 500; font-family: inherit; transition: all 0.15s; }
.btn:hover { background: #f8f8f8; }
.btn:active { transform: scale(0.97); }
.btn:disabled { opacity: 0.4; cursor: not-allowed; transform: none; }
.btn-primary { background: #6BA3EF; color: #fff; border-color: #6BA3EF; }
.btn-primary:hover { background: #7DB0F3; }
.btn-danger { color: #E06060; border-color: rgba(224,96,96,0.2); }
.btn-danger:hover { background: #FFF5F5; }
.btn-sm { padding: 5px 12px; font-size: 11px; }

/* ── Content ── */
.content { flex: 1; min-height: 0; overflow: hidden; }
.tab-panel { display: none; height: 100%; overflow-y: auto; }
.tab-panel.active { display: block; }

/* ── Registry panel ── */
.registry-panel { padding: 20px 24px 60px; }

/* ── Hero title ── */
.hero-title {
    text-align: center; padding: 6px 20px 20px;
    font-size: 20px; font-weight: 700; color: #1d1d1f;
    letter-spacing: -0.02em;
    background: linear-gradient(135deg, #1d1d1f 0%, #6e6e73 100%);
    -webkit-background-clip: text; -webkit-text-fill-color: transparent;
    background-clip: text;
}

/* ── Search bar ── */
.search-bar { display: flex; gap: 10px; align-items: center; margin-bottom: 20px; }
.search-input-wrap { flex: 1; position: relative; min-width: 0; }
.search-input {
    width: 100%; padding: 10px 36px 10px 16px;
    border: 1px solid rgba(0,0,0,0.08); border-radius: 10px;
    background: #FAFAFA; font-size: 13px; font-family: inherit;
    outline: none; transition: all 0.2s; color: #1d1d1f;
}
.search-input:focus { border-color: #8BB8F0; box-shadow: 0 0 0 3px rgba(90,140,240,0.08); background: #fff; }
.search-input::placeholder { color: #bbb; }
.search-clear {
    position: absolute; right: 10px; top: 50%; transform: translateY(-50%);
    width: 20px; height: 20px; border-radius: 50%;
    background: rgba(0,0,0,0.06); border: none;
    color: rgba(0,0,0,0.35); font-size: 11px; line-height: 1;
    cursor: pointer; display: flex; align-items: center; justify-content: center;
    transition: all 0.15s;
}
.search-clear:hover { background: rgba(0,0,0,0.1); color: rgba(0,0,0,0.55); }
/* 搜索框为空时隐藏清除按钮：此时点击只会无谓地重新拉取列表并让结果区闪一下 */
.search-input:placeholder-shown ~ .search-clear { display: none; }
/* 搜索期间的结果区过渡：只替换内容并淡入淡出，避免整块变成 loading 再闪回 */
.registry-body { transition: opacity 0.18s ease; }
/* installed / external / builtin 的结果区：搜索时只换内容，搜索框与已选托盘不动 */
.panel-body { transition: opacity 0.18s ease; }
.mini-spinner {
    display: inline-block; width: 11px; height: 11px;
    border: 1.6px solid rgba(0, 0, 0, 0.12); border-top-color: #6BA3EF;
    border-radius: 50%; animation: spin 0.7s linear infinite;
}
.search-count.is-busy { display: inline-flex; align-items: center; gap: 5px; }
/* 注册源回传的结果计数：内嵌在搜索框右端，为它预留输入区右侧留白，避免压住输入文本 */
.search-input-wrap.has-count .search-input { padding-right: 196px; }
.search-count {
    position: absolute; right: 38px; top: 50%; transform: translateY(-50%);
    max-width: 152px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    font-size: 12px; color: #999; pointer-events: none;
}
.search-btn {
    padding: 10px 22px; border-radius: 10px; border: none;
    background: #6BA3EF; color: #fff; font-size: 13px; font-weight: 500;
    cursor: pointer; font-family: inherit; transition: all 0.15s; white-space: nowrap;
}
.search-btn:hover { background: #7DB0F3; }
.search-btn:disabled { opacity: 0.4; cursor: not-allowed; }
/* ── 批量操作（方案A）：⋯ 溢出菜单（选择 + 批量执行）+ 已选托盘 + 卡片勾选圈 ── */
.more-btn {
    position: relative;
    width: 40px; height: 40px; flex-shrink: 0; padding: 0;
    border-radius: 10px; border: 1px solid #E7E5E2; background: #fff;
    color: #4A4642; font-family: inherit; cursor: pointer; transition: all 0.15s;
    display: inline-flex; align-items: center; justify-content: center;
}
.more-btn:hover { border-color: rgba(223,68,54,0.5); background: #FEF9F8; color: #DF4436; }
.more-badge {
    position: absolute; top: -6px; right: -6px;
    min-width: 16px; height: 16px; border-radius: 9px;
    background: #DF4436; color: #fff; font-size: 10px; font-weight: 600;
    font-style: normal; display: flex; align-items: center; justify-content: center;
    padding: 0 4px; box-shadow: 0 0 0 2px #f5f4f2;
}
.batch-dropdown-anchor { position: relative; }
/* 已选托盘：搜索栏下方常驻展示全部已选技能（含被搜索过滤掉的），芯片可单独撤销 */
.batch-tray {
    display: flex; align-items: center; gap: 8px;
    margin: -4px 0 14px; padding: 7px 8px 7px 12px;
    background: #fff; border: 1px solid #E7E5E2; border-radius: 10px;
    animation: dropdown-in 0.16s ease-out;
}
.tray-label { font-size: 12.5px; font-weight: 600; color: #4A4642; white-space: nowrap; flex-shrink: 0; }
.tray-label b { color: #DF4436; }
.tray-chips {
    display: flex; gap: 6px; overflow-x: auto; flex: 1; min-width: 0;
    padding: 1px; scrollbar-width: thin;
}
.tray-chip {
    display: inline-flex; align-items: center; gap: 5px;
    height: 24px; padding: 0 6px 0 4px;
    border: 1px solid #E7E5E2; border-radius: 999px; background: #fff;
    flex-shrink: 0; transition: border-color 0.12s;
}
.tray-chip:hover { border-color: rgba(223,68,54,0.4); }
.tray-chip-icon {
    width: 16px; height: 16px; border-radius: 5px;
    display: flex; align-items: center; justify-content: center;
    font-size: 9px; font-weight: 700; flex-shrink: 0;
}
.tray-chip-name {
    font-size: 11.5px; color: #4A4642; white-space: nowrap;
    max-width: 140px; overflow: hidden; text-overflow: ellipsis;
}
.tray-chip-x {
    width: 15px; height: 15px; border: 0; border-radius: 50%;
    background: none; color: #B4AFA9; cursor: pointer; padding: 0; flex-shrink: 0;
    display: inline-flex; align-items: center; justify-content: center;
}
.tray-chip-x:hover { background: #FDEEEC; color: #DF4436; }
.tray-clear {
    flex-shrink: 0; height: 24px; padding: 0 8px; border: 0; border-radius: 7px;
    background: none; color: #8A8580; font-family: inherit; font-size: 11.5px;
    cursor: pointer; display: inline-flex; align-items: center; gap: 3px;
    transition: all 0.12s; white-space: nowrap;
}
.tray-clear:hover { background: #F0EFEC; color: #4A4642; }
/* 卡片勾选圈：hover 浮现、选中常显 */
.batch-check {
    position: absolute; top: 12px; right: 12px; width: 20px; height: 20px;
    cursor: pointer; z-index: 5;
}
.batch-check input { opacity: 0; width: 0; height: 0; position: absolute; }
.batch-box {
    width: 20px; height: 20px; border-radius: 6px; border: 1.5px solid #C9C5C0; background: #fff;
    display: flex; align-items: center; justify-content: center;
    opacity: 0; transform: scale(0.8); transition: all 0.15s ease;
}
.skill-card:hover .batch-box,
.batch-check input:checked + .batch-box { opacity: 1; transform: scale(1); }
.batch-box svg { opacity: 0; transform: scale(0.5); transition: all 0.12s ease; }
.batch-check input:checked + .batch-box { background: #DF4436; border-color: #DF4436; }
.batch-check input:checked + .batch-box svg { opacity: 1; transform: scale(1); }
.skill-card.sel {
    border-color: rgba(223,68,54,0.55); background: #FEF9F8;
    box-shadow: 0 0 0 1px rgba(223,68,54,0.3);
}

/* ── Skills grid ── */
.skills-grid {
    display: grid; grid-template-columns: repeat(auto-fill, minmax(270px, 1fr)); gap: 12px;
}

/* ── Skill card ── */
.skill-card {
    position: relative;
    background: #fff; border-radius: 14px; padding: 16px 18px;
    border: 1px solid rgba(0,0,0,0.05);
    box-shadow: 0 1px 2px rgba(0,0,0,0.03);
    cursor: pointer; display: flex; flex-direction: column; gap: 8px;
}
.card-header { display: flex; align-items: flex-start; gap: 12px; }
.card-icon {
    width: 40px; height: 40px; border-radius: 11px;
    display: flex; align-items: center; justify-content: center;
    font-size: 17px; font-weight: 700; flex-shrink: 0;
}
.card-info { flex: 1; min-width: 0; }
.card-title {
    font-size: 14px; font-weight: 600; color: #1d1d1f; line-height: 1.3;
    margin-bottom: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.card-author { font-size: 11px; color: #999; }
.card-desc {
    font-size: 12px; color: #777; line-height: 1.5;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.card-footer {
    display: flex; align-items: center; justify-content: space-between;
    margin-top: auto; padding-top: 4px;
}
.card-meta { display: flex; align-items: center; gap: 6px; }
.tag-pill {
    display: inline-flex; align-items: center; gap: 4px;
    padding: 3px 9px; border-radius: 12px; font-size: 11px; font-weight: 500;
}
.tag-star { background: #FFF7E0; color: #C89520; }
.tag-download { background: #EBF3FE; color: #5B8DEF; }
.tag-score { background: #F3F3F3; color: #888; font-size: 10px; }
/* 插件注册管理 pill：样式对齐主界面「为你推荐」的强调色（浅红底 + 红 accent），
   插件名单独高亮加重；始终单行，超长从右侧裁剪（ellipsis）。
   必须用 inline-block 而非 inline-flex：text-overflow 只对行内内容生效 */
.plugin-owner-pill {
    display: inline-block; max-width: 100%;
    padding: 3px 9px; border-radius: 12px; font-size: 10px; font-weight: 500;
    background: #FDEEEC; color: #9C7B76; border: 1px solid #F3D3CF;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    min-width: 0;
}
.plugin-owner-pill .plugin-owner-name { color: #DF4436; font-weight: 650; }
.builtin-card .card-footer > .tag-pill,
.installed-card .card-footer > .tag-pill { flex: none; }
:host([data-theme="dark"]) .plugin-owner-pill {
    background: rgba(232, 86, 63, 0.16); color: #C9A29C; border-color: rgba(232, 86, 63, 0.35);
}
:host([data-theme="dark"]) .plugin-owner-pill .plugin-owner-name { color: #E8563F; }
.install-btn {
    padding: 5px 14px; border-radius: 14px; border: none;
    background: #EBF3FE; color: #5B8DEF; font-size: 12px; font-weight: 600;
    cursor: pointer; font-family: inherit; transition: all 0.15s; flex-shrink: 0;
}
.install-btn:hover { background: #DCE9FC; }
.install-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.install-btn.installing { color: #999; background: #F5F5F5; }
.installed-card .card-footer { justify-content: space-between; }
.builtin-card .card-footer { justify-content: space-between; }
.external-card .card-footer { justify-content: flex-start; }

/* ── Toggle 开关 ── */
.skill-toggle {
    position: relative;
    width: 40px;
    height: 24px;
    flex-shrink: 0;
}
.skill-toggle input {
    opacity: 0;
    width: 0;
    height: 0;
    position: absolute;
}
.skill-toggle-slider {
    position: absolute;
    inset: 0;
    background: #D1D1D6;
    border-radius: 999px;
    cursor: pointer;
    transition: background 0.25s ease;
}
.skill-toggle-slider::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 20px;
    height: 20px;
    background: #fff;
    border-radius: 50%;
    box-shadow: 0 1px 3px rgba(0,0,0,0.15);
    transition: transform 0.25s ease;
}
.skill-toggle input:checked + .skill-toggle-slider {
    /* 与 MCP 市场、插件市场的开关保持一致 */
    background: #34C759;
}
.skill-toggle input:checked + .skill-toggle-slider::after {
    transform: translateX(16px);
}

/* ── Progress ── */
@keyframes pulse-dot { 0%, 100% { opacity: 0.3; } 50% { opacity: 1; } }
.installing-dots span { display: inline-block; animation: pulse-dot 1.2s infinite; font-weight: 700; }
.installing-dots span:nth-child(2) { animation-delay: 0.2s; }
.installing-dots span:nth-child(3) { animation-delay: 0.4s; }
.progress-bar-wrap { width: 100%; height: 2.5px; background: #F0F0F0; border-radius: 2px; overflow: hidden; margin-top: 4px; }
.progress-bar-indeterminate { width: 40%; height: 100%; background: #6BA3EF; border-radius: 2px; animation: indeterminate 1.5s ease-in-out infinite; }
@keyframes indeterminate { 0% { transform: translateX(-100%); } 100% { transform: translateX(350%); } }

/* ── Messages ── */
.registry-msg { font-size: 12px; color: #999; margin: 12px 0; text-align: center; }
.registry-msg.error { color: #D14; }

/* ── Registry Error State（搜索失败醒目错误态）── */
/* 容器复用 .empty-state 的居中布局与内边距，这里只补错误明细与重试按钮的样式 */
.registry-error-state .error-detail {
    margin-top: 10px; max-width: 460px;
    font-size: 11px; font-family: 'Maple Mono', 'SF Mono', 'Cascadia Code', monospace;
    color: rgba(209, 20, 20, 0.75); text-align: center; line-height: 1.5;
    word-break: break-all; opacity: 0.9;
}
.error-retry-btn {
    margin-top: 16px; padding: 5px 20px;
    border: 1px solid #d0d3dc; border-radius: 6px;
    background: #fff; color: #1d1d1f;
    font-size: 12px; font-weight: 500; cursor: pointer;
}
.error-retry-btn:hover { background: #f5f6f8; }
:host([data-theme="dark"]) .registry-error-state .error-detail { color: rgba(230, 130, 125, 0.85); }
:host([data-theme="dark"]) .error-retry-btn {
    background: #333333; border-color: rgba(255, 255, 255, 0.2); color: #cccccc;
}
:host([data-theme="dark"]) .error-retry-btn:hover { background: #3f3f46; }

/* ── Registry Filter ── */
.registry-info-bar { display: flex; align-items: center; justify-content: center; gap: 16px; margin: 12px 0; }
.registry-info-bar .registry-msg { margin: 0; }
.registry-filter-seg {
    display: inline-flex;
    background: rgba(0, 0, 0, 0.04);
    border-radius: 8px; padding: 2px; gap: 2px;
}
.registry-filter-item {
    padding: 4px 12px; border-radius: 6px; border: none;
    background: transparent; color: rgba(0, 0, 0, 0.4);
    font-size: 11px; font-weight: 500; cursor: pointer;
    font-family: inherit; white-space: nowrap; flex-shrink: 0;
    line-height: 1.5; transition: background 0.2s, color 0.2s, box-shadow 0.2s;
}
.registry-filter-item:hover { color: rgba(0, 0, 0, 0.6); }
.registry-filter-item.active {
    background: #fff; color: #1d1d1f;
    box-shadow: 0 1px 3px rgba(0,0,0,0.06), 0 0.5px 1px rgba(0,0,0,0.03);
}

/* ── Empty / Loading ── */
.empty-state { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 60px 20px; color: #999; }
.empty-state .empty-icon { font-size: 36px; margin-bottom: 12px; opacity: 0.4; }
.empty-state .empty-title { font-size: 15px; font-weight: 600; color: #1d1d1f; margin-bottom: 6px; }
.empty-state .empty-hint { font-size: 12px; color: #999; text-align: center; max-width: 320px; line-height: 1.6; }
.empty-state .empty-dir { display: block; padding: 10px 14px; background: #FAFAFA; border-radius: 8px; font-size: 11px; font-family: 'Maple Mono', 'SF Mono', 'Cascadia Code', monospace; color: #999; margin-top: 12px; word-break: break-all; border: 1px solid #F0F0F0; }
.loading-state { display: flex; flex-direction: column; align-items: center; padding: 40px 20px; color: #999; }
.loading-spinner { width: 24px; height: 24px; border: 2.5px solid #F0F0F0; border-top-color: #6BA3EF; border-radius: 50%; animation: spin 0.7s linear infinite; margin-bottom: 12px; }
@keyframes spin { to { transform: rotate(360deg); } }
.loading-more { text-align: center; padding: 20px; color: #999; font-size: 12px; }
.scroll-sentinel { height: 1px; }

/* ── Detail Modal ── */
.detail-overlay {
    display: none; position: fixed; inset: 0; background: rgba(0,0,0,0.18);
    z-index: 10000; align-items: center; justify-content: center;
    backdrop-filter: blur(8px); animation: fade-in 0.15s ease;
}
.detail-overlay.visible { display: flex; }
.detail-dialog {
    background: #fff; border-radius: 18px; padding: 0;
    width: 680px; max-width: 94%; max-height: 80vh; overflow: hidden;
    box-shadow: 0 24px 80px -16px rgba(0,0,0,0.22);
    animation: dialog-in 0.2s ease-out;
    display: flex; flex-direction: column;
}
.detail-header {
    display: flex; align-items: center; gap: 14px;
    padding: 20px 24px 16px; border-bottom: 1px solid #F0F0F0;
}
.detail-header .detail-icon {
    width: 48px; height: 48px; border-radius: 13px;
    display: flex; align-items: center; justify-content: center;
    font-size: 22px; font-weight: 700; flex-shrink: 0;
}
.detail-header-info { flex: 1; min-width: 0; }
.detail-header-info .detail-name { font-size: 17px; font-weight: 700; color: #1d1d1f; margin-bottom: 2px; }
.detail-header-info .detail-id { font-size: 12px; color: #999; }
.detail-close {
    width: 28px; height: 28px; border-radius: 50%; border: none;
    background: #F5F5F5; color: #999; font-size: 16px; cursor: pointer;
    display: flex; align-items: center; justify-content: center;
    transition: background 0.12s; flex-shrink: 0;
}
.detail-close:hover { background: #EBEBEB; color: #555; }
.detail-body { flex: 1; overflow-y: auto; padding: 20px 24px 24px; }
.detail-section { margin-bottom: 16px; }
.detail-section:last-child { margin-bottom: 0; }
.detail-section-label { font-size: 11px; font-weight: 600; color: #999; text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 6px; }
.detail-desc { font-size: 13px; color: #1d1d1f; line-height: 1.6; }
.detail-body-content {
    background: #fff; border-radius: 10px; padding: 16px 20px;
    max-height: 480px; overflow-y: auto; border: 1px solid #F0F0F0;
}
/* markdown-body 内标题与详情页协调，整体字号缩小两号 */
.detail-body-content.markdown-body { font-size: 13px; }
.detail-body-content.markdown-body h1 { font-size: 1.5em; }
.detail-body-content.markdown-body h2 { font-size: 1.25em; }
.detail-body-content.markdown-body h3 { font-size: 1.1em; }
.detail-meta-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.detail-meta-item { padding: 8px 12px; background: #FAFAFA; border-radius: 8px; font-size: 12px; color: #555; }
.detail-meta-item .meta-label { font-size: 10px; color: #999; text-transform: uppercase; letter-spacing: 0.03em; margin-bottom: 2px; }
.detail-meta-item .meta-value { font-weight: 500; }
.detail-resources { display: flex; flex-wrap: wrap; gap: 6px; }
.detail-resource-tag { padding: 4px 10px; background: #F5F5F5; border-radius: 6px; font-size: 11px; color: #555; }
.detail-tools-list { display: flex; flex-direction: column; gap: 8px; }
.detail-tool-item { padding: 12px 14px; background: #FAFAFA; border-radius: 10px; border: 1px solid #F0F0F0; }
.detail-tool-header { margin-bottom: 8px; }
.detail-tool-name {
    font-size: 13px; font-weight: 600; color: #1d1d1f; margin-bottom: 5px;
    display: flex; align-items: center; gap: 8px; min-width: 0;
}
/* 工具名前缀徽章：浅蓝圆角底 + 蓝色扳手，与仓库 tag-blue/install-btn 同色系 */
.detail-tool-icon {
    display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
    width: 20px; height: 20px; border-radius: 6px;
    background: #EBF3FE; color: #5B8DEF; font-size: 11px;
}
.detail-tool-desc { font-size: 12px; color: #777; line-height: 1.5; }
.detail-tool-no-params { font-size: 11px; color: #bbb; margin-top: 4px; }
/* 内部 MCP 工具懒加载提示行：与 refresh 按钮的 mini-spinner 同款 */
.mcp-tools-loading { display: flex; align-items: center; gap: 6px; color: #999; font-size: 12px; }
:host([data-theme="dark"]) .mcp-tools-loading { color: #8b8b8b; }
.detail-tool-params {
    margin-top: 10px; border-radius: 8px; overflow: hidden;
    border: 1px solid #F0F0F0;
}
.detail-tool-params-header {
    display: grid; grid-template-columns: 1fr 0.7fr 0.5fr 1.5fr; gap: 8px;
    padding: 6px 12px; background: #F5F5F5;
    font-size: 10px; font-weight: 600; color: #999; text-transform: uppercase; letter-spacing: 0.03em;
}
.detail-tool-param {
    display: grid; grid-template-columns: 1fr 0.7fr 0.5fr 1.5fr; gap: 8px;
    padding: 6px 12px; font-size: 11px; border-top: 1px solid #F5F5F5;
}
.detail-tool-param:nth-child(odd) { background: #fff; }
.param-name { font-weight: 500; color: #333; font-family: var(--font-mono, 'Maple Mono', 'Cascadia Code', 'Fira Code', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); }
.param-type { color: #6BA3EF; font-family: var(--font-mono, 'Maple Mono', 'Cascadia Code', 'Fira Code', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); }
.param-required { font-size: 10px; font-weight: 600; }
.param-required.is-required { color: #E06060; }
.param-required.is-optional { color: #999; }
.param-desc { color: #666; line-height: 1.4; word-break: break-word; }
.detail-footer {
    padding: 12px 24px 16px; border-top: 1px solid #F0F0F0;
    display: flex; justify-content: flex-end; gap: 8px;
}

/* ── Scrollbar ── */
.tab-panel::-webkit-scrollbar { width: 6px; }
.tab-panel::-webkit-scrollbar-thumb { background: rgba(0,0,0,0.1); border-radius: 3px; }
.tab-panel::-webkit-scrollbar-thumb:hover { background: rgba(0,0,0,0.18); }
.detail-body::-webkit-scrollbar { width: 5px; }
.detail-body::-webkit-scrollbar-thumb { background: rgba(0,0,0,0.08); border-radius: 3px; }

/* ── Batch Import Modal ── */
.batch-import-overlay {
    display: none; position: fixed; inset: 0;
    z-index: 10001; align-items: center; justify-content: center;
    animation: fade-in 0.25s ease;
}
.batch-import-overlay.visible { display: flex; }
.batch-import-dialog {
    background: #fff; border-radius: 20px; padding: 0;
    width: 560px; max-width: 94vw; max-height: 80vh; overflow: hidden;
    box-shadow: 0 24px 80px rgba(0,0,0,0.18), 0 0 1px rgba(0,0,0,0.1);
    animation: dialog-in 0.25s cubic-bezier(0.23, 1, 0.32, 1);
    display: flex; flex-direction: column;
}
.batch-import-header {
    display: flex; align-items: center; gap: 12px;
    padding: 24px 28px 18px; border-bottom: 1px solid #F0F0F0;
}
.batch-import-header .bi-icon {
    width: 42px; height: 42px; border-radius: 12px;
    display: flex; align-items: center; justify-content: center;
    font-size: 18px; flex-shrink: 0;
}
.batch-import-header .bi-title {
    font-size: 16px; font-weight: 700; color: #1d1d1f;
}
.batch-import-header .bi-subtitle {
    font-size: 12px; color: #999; margin-top: 2px;
}
.batch-import-body {
    flex: 1; overflow-y: auto; padding: 20px 28px 24px;
}
.batch-import-body .bi-progress-section { margin-bottom: 16px; }
.bi-progress-bar {
    width: 100%; height: 6px; background: #F0F0F0;
    border-radius: 3px; overflow: hidden;
}
.bi-progress-fill {
    height: 100%; background: linear-gradient(90deg, #5B8DEF, #7DB0F3);
    border-radius: 3px; transition: width 0.3s ease;
}
.bi-progress-fill.indeterminate {
    width: 40%; animation: bi-indeterminate 1.5s ease-in-out infinite;
}
@keyframes bi-indeterminate {
    0% { transform: translateX(-100%); }
    100% { transform: translateX(350%); }
}
.bi-progress-text {
    display: flex; justify-content: space-between; align-items: center;
    margin-top: 8px; font-size: 13px; color: #555;
}
.bi-progress-text .bi-progress-count { font-weight: 600; color: #5B8DEF; }
.bi-progress-text .bi-progress-pct { font-size: 12px; color: #999; }
.bi-skill-list {
    max-height: 280px; overflow-y: auto; margin-top: 12px;
    border: 1px solid #F0F0F0; border-radius: 10px;
}
.bi-skill-item {
    display: flex; align-items: center; gap: 10px;
    padding: 10px 14px; border-bottom: 1px solid #F5F5F5;
    font-size: 13px;
}
.bi-skill-item:last-child { border-bottom: none; }
.bi-skill-item .bi-skill-type {
    width: 28px; height: 28px; border-radius: 7px;
    display: flex; align-items: center; justify-content: center;
    font-size: 13px; flex-shrink: 0;
}
.bi-skill-item .bi-skill-type.dir { background: #EBF3FE; color: #5B8DEF; }
.bi-skill-item .bi-skill-type.zip { background: #FEF1E6; color: #E8935A; }
.bi-skill-item .bi-skill-name {
    flex: 1; min-width: 0; font-weight: 500;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    color: #1d1d1f;
}
.bi-skill-item .bi-skill-path {
    font-size: 11px; color: #aaa;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    max-width: 200px;
}
.bi-import-progress {
    margin-top: 12px;
}
.bi-import-progress .bi-import-item {
    display: flex; align-items: center; gap: 8px;
    padding: 6px 0; font-size: 12px;
}
.bi-import-progress .bi-import-item .bi-import-status {
    width: 18px; text-align: center; flex-shrink: 0;
}
.bi-import-pending {
    max-height: 220px; overflow-y: auto; margin-top: 12px;
    border: 1px solid #F0F0F0; border-radius: 10px; padding: 6px 12px;
}
.bi-import-pending .bi-import-item {
    display: flex; align-items: center; gap: 8px;
    padding: 5px 0; font-size: 12px;
}
.bi-import-pending .bi-import-item .bi-import-status {
    width: 18px; text-align: center; flex-shrink: 0;
}
.bi-import-progress .bi-import-item .bi-import-status.ok { color: #4CAF6E; }
.bi-import-progress .bi-import-item .bi-import-status.fail { color: #E06060; }
.bi-import-progress .bi-import-item .bi-import-status.pending { color: #ccc; }
.bi-empty-hint {
    text-align: center; padding: 32px 16px; color: #999; font-size: 13px;
}
.batch-import-footer {
    padding: 12px 28px 20px; border-top: 1px solid #F0F0F0;
    display: flex; justify-content: flex-end; gap: 10px;
}
.batch-import-footer .btn {
    padding: 10px 24px; border-radius: 12px;
    font-size: 14px; font-weight: 600; cursor: pointer;
    transition: all 0.15s; font-family: inherit;
}
.batch-import-footer .btn:active { transform: scale(0.97); }
.batch-import-footer .btn-cancel {
    background: #fff; color: #1d1d1f; border: 1.5px solid #E5E5EA;
}
.batch-import-footer .btn-cancel:hover { background: #F5F5F7; }
.batch-import-footer .btn-primary {
    background: #1d1d1f; color: #fff; border: none;
}
.batch-import-footer .btn-primary:hover { background: #333; }
.batch-import-footer .btn-primary:disabled { opacity: 0.4; cursor: not-allowed; }

/* ── Delete Progress Modal (复用 batch-import overlay 结构) ── */
.delete-progress-dialog {
    background: #fff; border-radius: 20px; padding: 28px;
    width: 420px; max-width: 92vw;
    box-shadow: 0 24px 80px rgba(0,0,0,0.18), 0 0 1px rgba(0,0,0,0.1);
    animation: dialog-in 0.25s cubic-bezier(0.23, 1, 0.32, 1);
}
.delete-progress-dialog h3 { margin: 0 0 16px; font-size: 16px; font-weight: 700; color: #1d1d1f; }
.delete-progress-bar {
    width: 100%; height: 6px; background: #F0F0F0;
    border-radius: 3px; overflow: hidden; margin-bottom: 10px;
}
.delete-progress-fill {
    height: 100%; background: linear-gradient(90deg, #E06060, #F09090);
    border-radius: 3px; transition: width 0.3s ease;
}
.delete-progress-text { font-size: 13px; color: #555; text-align: center; }

    /* ── Analyze Panel ── */
    .analyze-panel { height: 100%; display: flex; flex-direction: column; }
    .analyze-toolbar-area { flex-shrink: 0; padding: 16px 24px 0; }
    .analyze-scroll-area { flex: 1; overflow-y: auto; padding: 0 24px 60px; }
    .analyze-toolbar { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 16px; }
    .analyze-toolbar .tool-dropdown-anchor { position: relative; }
    .analyze-tool-btn {
        display: inline-flex; align-items: center; gap: 5px;
        padding: 7px 14px; border-radius: 8px; border: 1px solid rgba(0,0,0,0.08);
        background: #fff; color: #333; font-size: 12px; font-weight: 500;
        cursor: pointer; font-family: inherit; transition: all 0.15s; white-space: nowrap;
    }
    .analyze-tool-btn:hover { background: #f8f8f8; border-color: rgba(0,0,0,0.12); }
    .analyze-tool-btn svg { width: 14px; height: 14px; flex-shrink: 0; }
    .analyze-tool-dropdown {
        display: none; flex-direction: column;
        position: absolute; top: calc(100% + 4px); left: 0;
        min-width: 180px; background: #fff; border-radius: 10px;
        border: 1px solid rgba(0,0,0,0.06);
        box-shadow: 0 8px 28px -6px rgba(0,0,0,0.12), 0 2px 6px rgba(0,0,0,0.04);
        z-index: 9999; overflow: hidden; animation: dropdown-in 0.14s ease-out;
    }
    .analyze-tool-dropdown.visible { display: flex; }
    .analyze-tool-dropdown-item {
        width: 100%; padding: 9px 14px; border: none; background: transparent;
        text-align: left; font-size: 13px; color: #1d1d1f; font-family: inherit;
        cursor: pointer; transition: background 0.1s;
    }
    .analyze-tool-dropdown-item:hover { background: #f5f5f5; }
    .analyze-tool-dropdown-item + .analyze-tool-dropdown-item { border-top: 1px solid rgba(0,0,0,0.03); }

    /* ── Analyze filter bar (outside scroll area, never rebuilt) ── */
    .analyze-filter-bar {
        display: flex; align-items: center; gap: 10px;
        padding: 0 24px 12px;
    }
    .analyze-filter-bar .search-input-wrap { flex: 1; min-width: 0; position: relative; }
    .analyze-filter-bar .search-input {
        width: 100%; padding: 8px 34px 8px 14px;
        border: 1px solid rgba(0,0,0,0.08); border-radius: 9px;
        background: #FAFAFA; font-size: 13px; font-family: inherit;
        outline: none; transition: all 0.2s; color: #1d1d1f;
    }
    .analyze-filter-bar .search-input:focus { border-color: #8BB8F0; box-shadow: 0 0 0 3px rgba(90,140,240,0.08); background: #fff; }
    .analyze-filter-bar .search-input::placeholder { color: #bbb; }
    .analyze-filter-bar .search-clear {
        position: absolute; right: 8px; top: 50%; transform: translateY(-50%);
        width: 18px; height: 18px; border-radius: 50%;
        background: rgba(0,0,0,0.06); border: none;
        color: rgba(0,0,0,0.35); font-size: 11px; line-height: 1;
        cursor: pointer; display: flex; align-items: center; justify-content: center;
        transition: all 0.15s;
    }
    .analyze-filter-bar .search-clear:hover { background: rgba(0,0,0,0.1); color: rgba(0,0,0,0.55); }
    .analyze-select-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
    .analyze-select-btn {
        padding: 7px 13px; border-radius: 7px; border: 1px solid rgba(0,0,0,0.08);
        background: #fff; color: #555; font-size: 12px; font-weight: 500;
        cursor: pointer; font-family: inherit; transition: all 0.15s; white-space: nowrap;
    }
    .analyze-select-btn:hover { background: #f8f8f8; border-color: rgba(0,0,0,0.12); }
    .analyze-select-btn:disabled { opacity: 0.4; cursor: not-allowed; }
    .analyze-sort-wrap { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
    .analyze-sort-label { font-size: 12px; color: #999; }
    .analyze-sort-wrap .od-dropdown { width: auto; --od-dropdown-compact-height: 35px; }
    .analyze-sort-wrap .od-dropdown-control { font-size: var(--fs-md); font-weight: 500; }

    /* ── Analyze list ── */
    .analyze-list { display: flex; flex-direction: column; gap: 3px; }
    .analyze-row {
        display: flex; align-items: center; gap: 10px;
        padding: 9px 12px; border-radius: 9px;
        border: 1px solid transparent; background: #fff;
        transition: all 0.15s; cursor: pointer;
    }
    .analyze-row:hover { background: #FAFAFA; border-color: rgba(0,0,0,0.04); }
    .analyze-row.selected { background: #EBF3FE; border-color: #D0E3FC; }
    .analyze-checkbox {
        width: 18px; height: 18px; border-radius: 5px;
        border: 1.5px solid rgba(0,0,0,0.2); background: #fff;
        cursor: pointer; flex-shrink: 0; display: flex; align-items: center; justify-content: center;
        transition: all 0.15s; font-size: 11px; color: transparent;
    }
    .analyze-row.selected .analyze-checkbox {
        background: #5B8DEF; border-color: #5B8DEF; color: #fff;
    }
    .analyze-row-icon {
        width: 32px; height: 32px; border-radius: 8px;
        display: flex; align-items: center; justify-content: center;
        font-size: 13px; font-weight: 700; flex-shrink: 0;
    }
    .analyze-row-info { flex: 1; min-width: 0; }
    .analyze-row-name { font-size: 13px; font-weight: 600; color: #1d1d1f; line-height: 1.3; }
    .analyze-row-desc { font-size: 11px; color: #999; margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .analyze-row-meta { font-size: 11px; color: #bbb; flex-shrink: 0; }

    /* ── Analyze pagination ── */
    .analyze-pagination {
        display: flex; align-items: center; justify-content: space-between;
        margin-top: 14px; padding-top: 12px; border-top: 1px solid rgba(0,0,0,0.04);
    }
    .analyze-pagination-info { font-size: 12px; color: #999; }
    .analyze-pagination-controls { display: flex; align-items: center; gap: 8px; }
    .analyze-pagination-controls .od-dropdown { width: auto; --od-dropdown-compact-height: 31px; }
    .analyze-pagination-controls .od-dropdown-control { font-size: var(--fs-md); }
    .analyze-pagination-controls .page-btn {
        padding: 5px 11px; border-radius: 6px; border: 1px solid rgba(0,0,0,0.08);
        background: #fff; color: #555; font-size: 12px; cursor: pointer;
        font-family: inherit; transition: all 0.15s;
    }
    .analyze-pagination-controls .page-btn:hover:not(:disabled) { background: #f8f8f8; }
    .analyze-pagination-controls .page-btn:disabled { opacity: 0.3; cursor: not-allowed; }
    .analyze-pagination-controls .page-num { font-size: 12px; color: #555; text-align: center; }
    .analyze-pagination-controls .page-jump-input {
        width: 42px; padding: 4px 4px; border-radius: 6px; border: 1px solid rgba(0,0,0,0.1);
        background: #fff; font-size: 12px; font-family: inherit; color: #333; text-align: center;
        outline: none; -moz-appearance: textfield;
    }
    .analyze-pagination-controls .page-jump-input::-webkit-inner-spin-button,
    .analyze-pagination-controls .page-jump-input::-webkit-outer-spin-button {
        -webkit-appearance: none; margin: 0;
    }
    .analyze-pagination-controls .page-jump-input:focus {
        border-color: rgba(0,0,0,0.25); box-shadow: 0 0 0 2px rgba(0,0,0,0.04);
    }

    /* ── Analyze empty state ── */
    .analyze-empty { display: flex; flex-direction: column; align-items: center; padding: 40px 20px; color: #999; }
    .analyze-empty .empty-icon { font-size: 32px; margin-bottom: 10px; opacity: 0.4; }
    .analyze-empty .empty-title { font-size: 14px; font-weight: 600; color: #1d1d1f; margin-bottom: 4px; }
    .analyze-empty .empty-hint { font-size: 12px; color: #999; }

    /* ── Analyze progress bar ── */
    .analyze-progress-bar-wrap {
        margin-bottom: 14px; padding: 10px 14px;
        background: #F8FAFD; border-radius: 10px;
        border: 1px solid rgba(91, 141, 239, 0.12);
    }
    .analyze-progress-label {
        display: flex; align-items: center; justify-content: space-between;
        margin-bottom: 6px;
    }
    .analyze-progress-title { font-size: 12px; color: #5B8DEF; font-weight: 500; }
    .analyze-progress-stats { font-size: 12px; color: #999; font-variant-numeric: tabular-nums; }
    .analyze-progress-bar {
        width: 100%; height: 4px; background: rgba(91, 141, 239, 0.12);
        border-radius: 2px; overflow: hidden;
    }
    .analyze-progress-fill {
        height: 100%; background: linear-gradient(90deg, #5B8DEF, #7DB0F3);
        border-radius: 2px; transition: width 0.4s ease;
    }
    .analyze-stop-btn {
        margin-top: 8px; padding: 5px 14px;
        border-radius: 6px; border: 1px solid rgba(224, 96, 96, 0.25);
        background: #fff; color: #E06060; font-size: 12px; font-weight: 500;
        cursor: pointer; font-family: inherit; transition: all 0.15s;
    }
    .analyze-stop-btn:hover { background: #FFF5F5; border-color: rgba(224, 96, 96, 0.4); }

    /* ── Analyze concurrency selector ── */
    .analyze-concurrency-wrap {
        display: flex; align-items: center; gap: 5px; margin-left: auto; flex-shrink: 0;
    }
    .analyze-concurrency-label {
        font-size: 12px; color: #999; font-weight: 500;
    }
    .analyze-concurrency-input {
        width: 44px; padding: 4px 6px; border: 1px solid rgba(0,0,0,0.1);
        border-radius: 6px; font-size: 12px; font-family: inherit; text-align: center;
        outline: none; color: #333; background: #fff;
        transition: border-color 0.15s;
    }
    .analyze-concurrency-input:focus { border-color: #8BB8F0; }
    .analyze-concurrency-input:disabled { opacity: 0.4; background: #f5f5f5; }

    /* ── Analyze row actions ── */
    .analyze-row-actions {
        display: flex; align-items: center; gap: 4px; flex-shrink: 0;
        margin-left: 8px;
    }
    .analyze-row-btn {
        height: 26px; border-radius: 6px; padding: 0 10px;
        border: 1px solid rgba(0,0,0,0.08); background: #fff;
        font-size: 12px; font-weight: 500; cursor: pointer;
        display: inline-flex; align-items: center; justify-content: center;
        transition: all 0.15s; color: #555; font-family: inherit;
        white-space: nowrap;
    }
    .analyze-row-btn:hover { background: #f5f5f5; border-color: rgba(0,0,0,0.12); color: #333; }
    .analyze-row-action {
        font-size: 13px; flex-shrink: 0;
    }
    .analyze-row-waiting { opacity: 0.4; animation: pulse 1.5s infinite; }
    .analyze-row-error { color: #E06060; }
    .analyze-row-error-btn {
        color: #E06060 !important; border-color: rgba(224, 96, 96, 0.2) !important;
    }
    .analyze-row-error-btn:hover { background: #FFF5F5 !important; }
    .analyze-row-none { color: #ccc; font-size: 11px; }
    @keyframes pulse {
        0%, 100% { opacity: 0.3; }
        50% { opacity: 0.7; }
    }

    /* ── Analyze toolbar disabled ── */
    .analyze-tool-btn:disabled {
        opacity: 0.4; cursor: not-allowed;
    }
    .analyze-tool-dropdown-item:disabled {
        opacity: 0.4; cursor: not-allowed; pointer-events: none;
    }

    /* ── Analyze modal ── */
    .analyze-modal-overlay {
        display: none; position: fixed; inset: 0;
        z-index: 10001;
        align-items: center; justify-content: center;
        animation: fade-in 0.15s ease;
    }
    .analyze-modal-overlay.visible { display: flex; }
    .analyze-modal-dialog {
        background: #fff; border-radius: 16px;
        width: 620px; max-width: 90%; max-height: 75vh;
        box-shadow: 0 24px 80px -16px rgba(0,0,0,0.2);
        animation: dialog-in 0.2s ease-out;
        display: flex; flex-direction: column; overflow: hidden;
    }
    .analyze-modal-header {
        display: flex; align-items: center; gap: 12px;
        padding: 16px 24px; border-bottom: 1px solid rgba(0,0,0,0.06);
        flex-shrink: 0;
    }
    .analyze-modal-header.info { background: #EBF1FB; }
    .analyze-modal-banner-icon {
        width: 36px; height: 36px; border-radius: 10px; flex-shrink: 0;
        display: flex; align-items: center; justify-content: center;
        background: #4267B2;
    }
    .analyze-modal-banner-icon i { color: #fff; font-size: 16px; }
    .analyze-modal-banner-icon svg { width: 16px; height: 16px; color: #fff; }
    .analyze-modal-banner-text { flex: 1; min-width: 0; }
    .analyze-modal-header.info h3 {
        margin: 0; font-size: 15px; font-weight: 700; color: #1d1d1f;
    }
    .analyze-modal-close {
        width: 26px; height: 26px; border-radius: 7px;
        border: none; background: rgba(0,0,0,0.06);
        color: #555; cursor: pointer;
        display: flex; align-items: center; justify-content: center; flex-shrink: 0;
        transition: all 0.15s;
    }
    .analyze-modal-close svg { width: 14px; height: 14px; }
    .analyze-modal-close:hover { background: rgba(0,0,0,0.12); color: #333; }
    .analyze-modal-body {
        padding: 20px; overflow-y: auto; flex: 1 1 auto; min-height: 0;
    }
    .analyze-modal-footer {
        padding: 16px 20px; border-top: 1px solid rgba(0,0,0,0.06);
        display: flex; justify-content: flex-end; gap: 10px;
    }
    .analyze-modal-footer-btn {
        padding: 7px 16px; border-radius: 8px; border: none;
        font-size: 12.5px; font-weight: 600; cursor: pointer;
        font-family: inherit; transition: all 0.15s;
    }
    .analyze-modal-footer-btn.btn-cancel {
        background: rgba(0,0,0,0.04); color: #555;
    }
    .analyze-modal-footer-btn.btn-cancel:hover { background: rgba(0,0,0,0.08); }
    .analyze-modal-footer-btn.btn-danger {
        background: #E06060; color: #fff;
    }
    .analyze-modal-footer-btn.btn-danger:hover { background: #D94F4F; }
    .analyze-modal-section-title {
        font-size: 14px; font-weight: 600; color: #1d1d1f; margin-bottom: 14px;
    }
    .analyze-modal-subsection { margin-bottom: 16px; }
    .analyze-modal-subsection-title {
        font-size: 12px; font-weight: 600; color: #86868B; text-transform: uppercase;
        letter-spacing: 0.5px; margin-bottom: 8px;
    }
    .analyze-modal-table {
        width: 100%; border-collapse: collapse; font-size: 12px;
    }
    .analyze-modal-table th {
        text-align: left; padding: 6px 10px; color: #999; font-weight: 500;
        border-bottom: 1px solid rgba(0,0,0,0.04);
    }
    .analyze-modal-table td {
        padding: 7px 10px; border-bottom: 1px solid rgba(0,0,0,0.03);
        color: #333;
    }
    .analyze-modal-table code {
        font-family: 'SF Mono', 'Fira Code', monospace; font-size: 11px;
        background: #f5f5f5; padding: 2px 5px; border-radius: 4px;
    }
    .analyze-modal-empty {
        text-align: center; padding: 24px; color: #999; font-size: 13px;
    }

    /* ── Analyze modal dark mode ── */
    :host([data-theme="dark"]) .analyze-modal-dialog { background: #2A2826; }
    :host([data-theme="dark"]) .analyze-modal-header.info { background: rgba(122,162,232,0.16); }
    :host([data-theme="dark"]) .analyze-modal-banner-icon { background: #7AA2E8; }
    :host([data-theme="dark"]) .analyze-modal-header.info h3 { color: #e4e4e4; }
    :host([data-theme="dark"]) .analyze-modal-close { background: rgba(255,255,255,0.08); color: #ccc; }
    :host([data-theme="dark"]) .analyze-modal-close:hover { background: rgba(255,255,255,0.15); color: #fff; }
    :host([data-theme="dark"]) .analyze-modal-body { color: #ccc; }
    :host([data-theme="dark"]) .analyze-modal-section-title { color: #e4e4e4; }
    :host([data-theme="dark"]) .analyze-modal-subsection-title { color: #9d9d9d; }
    :host([data-theme="dark"]) .analyze-modal-table th { color: #9d9d9d; border-bottom-color: rgba(255,255,255,0.08); }
    :host([data-theme="dark"]) .analyze-modal-table td { color: #ccc; border-bottom-color: rgba(255,255,255,0.06); }
    :host([data-theme="dark"]) .analyze-modal-table code { background: #3f3f46; }
    :host([data-theme="dark"]) .analyze-modal-footer { border-top-color: rgba(255,255,255,0.12); }
    :host([data-theme="dark"]) .analyze-modal-footer-btn.btn-cancel { background: rgba(255,255,255,0.06); color: #ccc; }
    :host([data-theme="dark"]) .analyze-modal-footer-btn.btn-cancel:hover { background: rgba(255,255,255,0.12); }
    :host([data-theme="dark"]) .analyze-modal-footer-btn.btn-danger { background: #E85A5A; color: #fff; }
    :host([data-theme="dark"]) .analyze-modal-footer-btn.btn-danger:hover { background: #D04A4A; }
    :host([data-theme="dark"]) .analyze-modal-empty { color: #777; }

${TEST_RESULTS_REPORT_STYLE}

    /* ── Export options form ── */
    .export-options-form {
        display: flex; flex-direction: column; gap: 20px;
    }
    .export-option-row {
        display: flex; flex-direction: column; gap: 8px;
    }
    .export-option-label {
        font-size: 13px; font-weight: 600; color: #1d1d1f;
    }
    .export-option-checkbox,
    .export-option-radio {
        display: flex; align-items: center; gap: 8px;
        font-size: 13px; color: #333; cursor: pointer;
        user-select: none;
    }
    .export-option-checkbox input,
    .export-option-radio input {
        width: 16px; height: 16px; accent-color: #007AFF;
        flex-shrink: 0; cursor: pointer;
    }
    .export-option-disabled {
        opacity: 0.45; cursor: not-allowed;
    }
    .export-option-disabled input {
        cursor: not-allowed;
    }
    .export-option-radio-group {
        display: flex; flex-direction: column; gap: 8px;
        padding-left: 4px;
    }
    .analyze-modal-btn {
        padding: 8px 20px; border-radius: 8px; border: none;
        font-size: 13px; font-weight: 500; cursor: pointer;
        font-family: inherit; transition: all 0.15s;
    }
    .analyze-modal-btn-cancel {
        background: rgba(0,0,0,0.04); color: #555;
    }
    .analyze-modal-btn-cancel:hover { background: rgba(0,0,0,0.08); }
    .analyze-modal-btn-primary {
        background: #007AFF; color: #fff;
    }
    .analyze-modal-btn-primary:hover { background: #0066D6; }
    .analyze-modal-btn-primary:disabled {
        opacity: 0.45; cursor: not-allowed;
    }

    /* ── Prompt manager ── */
    .prompt-manager {
        display: flex; flex-direction: column; gap: 14px;
    }
    .prompt-tabs {
        display: flex; align-items: center; gap: 4px;
        padding: 3px; background: rgba(0,0,0,0.04); border-radius: 10px;
    }
    .prompt-tab-btn {
        flex: 1; min-width: 0; padding: 8px 10px;
        border: none; border-radius: 8px; background: transparent;
        color: rgba(0,0,0,0.5); font-size: 12px; font-weight: 500;
        font-family: inherit; cursor: pointer; transition: all 0.15s;
        white-space: nowrap;
    }
    .prompt-tab-btn:hover { color: rgba(0,0,0,0.7); }
    .prompt-tab-btn:disabled {
        opacity: 0.45; cursor: not-allowed;
    }
    .prompt-tab-btn.active {
        background: #fff; color: #1d1d1f;
        box-shadow: 0 1px 3px rgba(0,0,0,0.06), 0 0.5px 1px rgba(0,0,0,0.03);
    }
    .prompt-editor {
        display: flex; flex-direction: column; gap: 8px;
    }
    .prompt-editor-title {
        font-size: 13px; font-weight: 600; color: #1d1d1f;
    }
    .prompt-editor-hint {
        font-size: 12px; color: #86868B; line-height: 1.5;
    }
    .prompt-textarea {
        width: 100%; min-height: 260px; resize: vertical;
        padding: 12px 14px; border: 1px solid rgba(0,0,0,0.1);
        border-radius: 10px; background: #fff; color: #1d1d1f;
        font-size: 13px; line-height: 1.6; font-family: 'SF Mono', 'Cascadia Code', monospace;
        outline: none; transition: border-color 0.15s, box-shadow 0.15s;
    }
    .prompt-textarea:focus {
        border-color: #8BB8F0; box-shadow: 0 0 0 3px rgba(90,140,240,0.1);
    }
    .prompt-textarea:disabled {
        background: #F5F5F7; color: #86868B; cursor: not-allowed;
    }
    .prompt-loading {
        padding: 28px 0; color: #86868B; font-size: 13px; text-align: center;
    }

    /* ── Analyze modal accordion ── */
    .accordion-item {
        border: 1px solid rgba(0,0,0,0.05); border-radius: 10px;
        margin-bottom: 6px; overflow: hidden; background: #fff;
        transition: box-shadow 0.15s;
    }
    .accordion-item:hover { box-shadow: 0 1px 4px rgba(0,0,0,0.04); }
    .accordion-header {
        display: flex; align-items: center; gap: 8px;
        padding: 10px 14px; cursor: pointer; user-select: none;
        transition: background 0.1s;
    }
    .accordion-header:hover { background: #FAFAFA; }
    .accordion-arrow {
        font-size: 10px; color: #999; transition: transform 0.2s ease;
        flex-shrink: 0; width: 12px; text-align: center;
    }
    .accordion-index {
        font-size: 11px; font-weight: 600; color: #5B8DEF;
        background: #EBF3FE; padding: 2px 7px; border-radius: 4px;
        flex-shrink: 0;
    }
    .accordion-title {
        font-size: 13px; font-weight: 500; color: #1d1d1f;
        flex: 1; min-width: 0;
    }
    .accordion-body {
        padding: 4px 14px 14px; border-top: 1px solid rgba(0,0,0,0.03);
        animation: accordion-in 0.18s ease-out;
    }
    @keyframes accordion-in {
        from { opacity: 0; transform: translateY(-4px); }
        to { opacity: 1; transform: translateY(0); }
    }
    .accordion-field { margin-bottom: 10px; }
    .accordion-field:last-child { margin-bottom: 0; }
    .accordion-field .label {
        display: block; font-size: 11px; font-weight: 600; color: #86868B;
        text-transform: uppercase; letter-spacing: 0.4px; margin-bottom: 4px;
    }
    .accordion-field-error .label { color: #E06060; }
    .testcase-failure-category {
        display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
        margin-bottom: 8px;
    }
    .testcase-failure-category-label {
        font-size: 11px; font-weight: 500; color: #86868B;
    }
    .testcase-failure-category-chip {
        display: inline-flex; align-items: center; min-height: 20px;
        padding: 2px 8px; border-radius: 4px;
        background: #FFF5F5; border: 1px solid rgba(224,96,96,0.18);
        color: #B84C4C; font-size: 11px; font-weight: 500;
    }
    .analyze-goto-task-btn {
        display: inline-flex; align-items: center; gap: 4px;
        padding: 5px 12px; border-radius: 6px; border: 1px solid rgba(0,0,0,0.1);
        background: #f5f5f7; color: #333; font-size: 12px; cursor: pointer;
        font-family: inherit; transition: all 0.15s;
    }
    .analyze-goto-task-btn:hover { background: #e8e8ed; border-color: rgba(0,0,0,0.15); }
    .analyze-rerun-btn {
        display: inline-flex; align-items: center; gap: 4px;
        padding: 5px 12px; border-radius: 6px; border: 1px solid rgba(0,122,255,0.2);
        background: rgba(0,122,255,0.06); color: #007AFF; font-size: 12px; cursor: pointer;
        font-family: inherit; transition: all 0.15s;
    }
    .analyze-rerun-btn:hover { background: rgba(0,122,255,0.12); border-color: rgba(0,122,255,0.35); }
    .accordion-markdown {
        font-size: 13px; color: #333; line-height: 1.6;
    }
    .accordion-markdown p { margin: 0 0 6px; }
    .accordion-markdown p:last-child { margin-bottom: 0; }
    .accordion-markdown code {
        font-family: 'SF Mono', 'Fira Code', monospace; font-size: 12px;
        background: #f5f5f5; padding: 1px 4px; border-radius: 3px;
    }
    .accordion-markdown pre {
        background: #f8f8f8; border-radius: 6px; padding: 10px; overflow-x: auto;
        font-size: 12px; line-height: 1.5;
    }

    /* ── Analyze modal status labels ── */
    .analyze-modal-testcase-status {
        font-size: 11px; font-weight: 500; padding: 2px 8px; border-radius: 4px; flex-shrink: 0;
    }
    .analyze-modal-testcase-status.status-pending { background: #FFF7E0; color: #D4A028; }
    .analyze-modal-testcase-status.status-passed { background: #E7F6EA; color: #4CAF6E; }
    .analyze-modal-testcase-status.status-failed { background: #FDE9E9; color: #E06060; }
    .analyze-modal-testcase-status.status-skipped { background: #f5f5f5; color: #999; }

    /* ── Analyze modal error box ── */
    .analyze-modal-error-box {
        display: flex; gap: 12px; padding: 16px;
        background: #FFF5F5; border: 1px solid rgba(224, 96, 96, 0.2);
        border-radius: 10px;
    }
    .analyze-modal-error-icon { font-size: 20px; flex-shrink: 0; }
    .analyze-modal-error-msg {
        font-size: 13px; color: #333; line-height: 1.6; word-break: break-all;
    }

${markdownCSS}`;

class SkillMgrEntryWidget extends HTMLElement {
    constructor() {
        super();
        this._t = createTranslatorForSkillMgr();
        this._locale = undefined;
        this._settingUnsubscribe = null;
        this.skills = [];
        this.installedPluginSkills = [];
        this.externalSkills = [];
        this.skillsDir = '';
        this.loading = false;
        this.error = null;
        this.activeTab = 'matrix';
        this.addingFromPath = false;
        this.addingFromZip = false;
        this.addingFromUrl = false;
        this.addUrl = '';
        this.deletingId = null;
        this.showAddDropdown = false;
        this.installingRegistryIds = new Set();
        this._scrollObservers = [];
        this._segScrollResizeObserver = null;
        this._promptLoadRequestId = 0;

        this.batchImport = {
            active: false,
            phase: 'scanning',
            directory: '',
            scanTotal: 0,
            scanScanned: 0,
            scanFound: 0,
            skills: [],
            importIndex: 0,
            importTotal: 0,
            importSuccess: 0,
            importFailed: 0,
            importErrors: [],
            streamSub: null
        };

        this.metaImport = {
            active: false,
            phase: 'importing', // 'importing' | 'complete'
            zipPath: '',
            result: null
        };

        this.deleteState = {
            active: false,
            total: 0,
            deleted: 0,
            failed: 0
        };

        this.builtinSkills = [];
        this.builtinLoading = false;
        this.builtinError = null;

        this.analyzeState = {
            sortBy: 'addedAt',
            query: '',
            page: 1,
            pageSize: 20,
            selected: new Set(),
            activeDropdown: null,
            filtered: [],
            concurrency: 5,
            timeoutMinutes: null,
            // Worker 分析状态
            workerStatus: null,
            // 模态弹窗
            modalVisible: false,
            modalTitle: '',
            modalContent: '',
            modalFooter: '',
            modalSkillId: null,
            modalExpandedTestCaseIndex: null,
            // 导出元数据选项
            exportOptions: {
                includeDependencies: true,
                includeTestCases: 'all',
                includeTestResults: true
            },
            promptActiveTab: 'dependencyAnalysis',
            prompts: {
                dependencyAnalysis: '',
                testGeneration: '',
                testRun: '',
                runtimeDependencyAnalysis: ''
            },
            promptSaving: false
        };

        // 分析状态轮询定时器
        this._analysisPollTimer = null;

        // ⋯ 全量操作下拉菜单展开态
        this.showBatchMenu = false;

        // 顶部刷新进行中：只让刷新按钮进入忙碌态，页面内容保持旧结果
        this._refreshing = false;

        // 结果区淡入淡出的在途定时器：同一容器只保留最后一次替换
        this._pendingSwaps = new Map();

        this.installedState = {
            query: '',
            page: 1,
            pageSize: 30,
            filtered: [],
            selection: new Set()
        };

        this.externalState = {
            query: '',
            page: 1,
            pageSize: 30
        };

        this.builtinState = {
            query: '',
            page: 1,
            pageSize: 30,
            selection: new Set()
        };

        this.registryStates = {};
        this._registryInfoRequestId = 0;
        for (const tab of REGISTRY_TABS) {
            this.registryStates[tab.id] = {
                query: '',
                results: [],
                total: 0,
                searching: false,
                hasSearched: false,
                message: null,
                page: 1,
                hasMore: false,
                loadingMore: false,
                nextCursor: null,
                autoLoaded: false,
                activeFilter: ''
            };
        }

        this.attachShadow({ mode: 'open' });
        this._onDocClick = (e) => {
            if (this.showAddDropdown) {
                const anchor = this.shadowRoot.querySelector('.add-dropdown-anchor');
                if (anchor && !anchor.contains(e.composedPath()[0])) {
                    this.showAddDropdown = false;
                    this._updateDropdown();
                }
            }
            if (this.showBatchMenu) {
                const anchor = this._getBatchPanel(this.activeTab)?.querySelector('.batch-dropdown-anchor');
                if (anchor && !anchor.contains(e.composedPath()[0])) {
                    this.showBatchMenu = false;
                    this._updateBatchDropdown();
                }
            }
            if (this.analyzeState && this.analyzeState.activeDropdown) {
                const anchors = this.shadowRoot.querySelectorAll('.tool-dropdown-anchor');
                let insideAny = false;
                anchors.forEach((a) => {
                    if (a.contains(e.composedPath()[0])) insideAny = true;
                });
                if (!insideAny) {
                    this.analyzeState.activeDropdown = null;
                    this._setAnalyzeDropdown(null);
                }
            }
        };
        this._onKeyDown = (e) => {
            if (e.key === 'Escape' && this.analyzeState?.modalVisible) {
                this._closeAnalyzeModal();
                return;
            }
            // 批量操作的 Esc 优先级：确认弹窗 > ⋯ 菜单 > 清空选择（弹窗自身挂 document.body，存在时让位）
            if (e.key === 'Escape' && !document.querySelector('.od-confirm-modal-overlay')) {
                if (this.showBatchMenu) {
                    this.showBatchMenu = false;
                    this._updateBatchDropdown();
                    return;
                }
                const state = this.activeTab === 'builtin' ? this.builtinState : this.installedState;
                if (state.selection?.size) {
                    state.selection.clear();
                    this.render();
                }
            }
        };
        this._onThemeChange = (e) => {
            syncShadowHostTheme(this, e.detail?.effective);
            const detailCard = this.shadowRoot?.getElementById('detail-overlay');
            if (detailCard && e.detail?.effective) detailCard.dataset.theme = e.detail.effective;
        };
    }

    async connectedCallback() {
        // 先加载语言设置再渲染，避免首帧出现错误语言
        let setting;
        try {
            setting = await window.settingAPI?.loadSettingObject?.();
        } catch {
            setting = undefined;
        }
        this._applyLocaleSetting(setting);
        // 等待设置加载期间元素可能已被移除，避免对脱离 DOM 的元素继续渲染
        if (!this.isConnected) return;
        this._subscribeLocaleChanges();
        this.render();
        document.addEventListener(OPENDESK_THEME_CHANGED, this._onThemeChange);
        await Promise.all([this.loadSkills(), this._loadRegistryInfo(), this.loadBuiltinSkills()]);
        document.addEventListener('click', this._onDocClick, true);
        document.addEventListener('keydown', this._onKeyDown);
        this._autoLoadIfNeeded(this.activeTab);
        this._startAnalysisPolling();
        // 通过 applicationAPI.subscribe 监听技能/插件 registry 变更，
        // 收到通知后刷新已安装、内置技能和市场 registry 列表。
        // 订阅要等 IPC 往返才拿到句柄：元素若在此期间被销毁，由 adoptDeferredSubscription 自动退订
        adoptDeferredSubscription(
            this,
            window.applicationAPI.subscribe('skillsChanged', () => {
                this.loadSkills();
                this.loadBuiltinSkills();
                // 插件启停也会发出 skillsChanged。技能窗口可能被桌面复用，
                // 因此不能只刷新技能列表，否则已停用的 registry tab 会继续保留。
                this._loadRegistryInfo();
            }),
            (unsubscribe) => {
                this._unsubscribeSkillsChanged = unsubscribe;
            },
            (error) => console.warn('Failed to subscribe skillsChanged:', error)
        );
    }

    _applyLocaleSetting(setting) {
        this._locale = resolveRendererLocale(setting);
        this._t = createTranslatorForSkillMgr(setting);
    }

    /* 语言设置变化时重建翻译器并整体重渲染；打开中的弹窗原样保留（用户输入态） */
    _subscribeLocaleChanges() {
        if (this._settingUnsubscribe) return;
        const unsubscribe = window.settingAPI?.onSettingChanged?.((setting) => {
            if (!this.isConnected) return;
            if (resolveRendererLocale(setting) === this._locale) return;
            const openOverlay = this.shadowRoot?.querySelector('.detail-overlay, .bi-overlay, .analyze-modal-overlay');
            this._applyLocaleSetting(setting);
            this.render();
            if (openOverlay) this.shadowRoot?.appendChild(openOverlay);
        });
        if (typeof unsubscribe === 'function') {
            // 语言包安装/卸载（即使未换语言）也重放一次 locale 应用，让新增量立即渲染；
            // 退订与 setting 订阅共用 _settingUnsubscribe，元素销毁时一并清理
            const unsubscribeLocalePacks = onLocalePacksChanged(() => {
                if (!this.isConnected) return;
                void window.settingAPI
                    ?.loadSettingObject?.()
                    .then((setting) => this._applyLocaleSetting(setting))
                    .catch(() => {});
            });
            this._settingUnsubscribe = () => {
                unsubscribe();
                unsubscribeLocalePacks?.();
            };
        }
    }

    disconnectedCallback() {
        // 事件订阅先行退订：后面的设置退订、DOM 清理都可能抛错
        if (this._unsubscribeSkillsChanged) {
            try {
                this._unsubscribeSkillsChanged();
            } catch {
                /* ignore */
            }
            this._unsubscribeSkillsChanged = null;
        }
        if (this._settingUnsubscribe) {
            this._settingUnsubscribe();
            this._settingUnsubscribe = null;
        }
        document.removeEventListener('click', this._onDocClick, true);
        document.removeEventListener('keydown', this._onKeyDown);
        document.removeEventListener(OPENDESK_THEME_CHANGED, this._onThemeChange);
        this._stopAnalysisPolling();
        this._disconnectObservers();
        this._cancelPendingSwaps();
        if (this._segScrollResizeObserver) {
            this._segScrollResizeObserver.disconnect();
            this._segScrollResizeObserver = null;
        }
    }

    /**
     * 启动分析状态轮询。每 1 秒查询一次 Worker 状态。
     */
    _startAnalysisPolling() {
        this._stopAnalysisPolling();
        this._analysisPollTimer = setInterval(async () => {
            try {
                const api = getSkillsAPI();
                if (!api?.getAnalyzeStatus) return;
                const status = await api.getAnalyzeStatus();
                if (!status) return;
                const wasRunning = this.analyzeState.workerStatus?.running;
                // 始终合并已有结果，后端实时结果优先
                const existingResults = this.analyzeState.workerStatus?.results || {};
                this.analyzeState.workerStatus = { ...status, results: { ...existingResults, ...status.results } };
                // 仅在状态变化时重新渲染，避免频繁重绘
                if (wasRunning !== status.running || status.running) {
                    if (wasRunning && !status.running) {
                        // 分析刚结束/被停止 → 全量渲染以刷新工具栏按钮状态（禁用 → 可用）
                        this.render();
                    } else {
                        this._updateAnalyzeScrollArea();
                    }
                }
            } catch {
                // 静默忽略轮询错误
            }
        }, 1000);
    }

    _stopAnalysisPolling() {
        if (this._analysisPollTimer) {
            clearInterval(this._analysisPollTimer);
            this._analysisPollTimer = null;
        }
    }

    /**
     * 仅更新分析面板的可滚动区域（不重建 toolbar DOM），避免下拉菜单闪烁。
     */
    _updateAnalyzeScrollArea() {
        const panel = this.shadowRoot.querySelector('#panel-analyze');
        if (!panel) return;
        if (this.activeTab !== 'analyze') return;

        const scrollArea = panel.querySelector('.analyze-scroll-area');
        if (!scrollArea) return;

        const state = this.analyzeState;
        const allSkills = [...this.skills];
        if (state.sortBy === 'name')
            allSkills.sort((a, b) =>
                (a.name || a.id || '').toLowerCase().localeCompare((b.name || b.id || '').toLowerCase())
            );
        const ws = state.workerStatus;
        const isAnalyzing = ws && ws.running;

        if (allSkills.length === 0) return;

        const q = state.query.trim().toLowerCase();
        const filtered = q
            ? allSkills.filter(
                  (s) =>
                      (s.name || '').toLowerCase().includes(q) ||
                      (s.id || '').toLowerCase().includes(q) ||
                      (s.description || '').toLowerCase().includes(q)
              )
            : allSkills;

        const totalPages = Math.ceil(filtered.length / state.pageSize) || 1;
        if (state.page > totalPages) state.page = totalPages;
        const start = (state.page - 1) * state.pageSize;
        const visible = filtered.slice(start, start + state.pageSize);
        const selectedCount = [...state.selected].filter((id) => filtered.some((s) => s.id === id)).length;

        // 进度条
        let progressHtml = '';
        if (isAnalyzing) {
            const pct = ws.total > 0 ? Math.round((ws.completed / ws.total) * 100) : 0;
            let taskLabel;
            if (ws.taskType === 'testrun') taskLabel = this._t('renderer.skill.analyze.task.testrun');
            else if (ws.taskType === 'testgen') taskLabel = this._t('renderer.skill.analyze.task.testgen');
            else taskLabel = this._t('renderer.skill.analyze.task.analyze');
            progressHtml = `
            <div class="analyze-progress-bar-wrap">
                <div class="analyze-progress-label">
                    <span class="analyze-progress-title">${taskLabel}</span>
                    <span class="analyze-progress-stats">${ws.completed} / ${ws.total}</span>
                </div>
                <div class="analyze-progress-bar">
                    <div class="analyze-progress-fill" style="width:${pct}%"></div>
                </div>
                <button type="button" class="analyze-stop-btn" data-analyze-stop>${ws.taskType === 'testrun' ? this._t('renderer.skill.analyze.stopTest') : this._t('renderer.skill.analyze.stopAnalyze')}</button>
            </div>`;
        }

        // 技能列表
        const listHtml =
            visible.length === 0
                ? `<div class="analyze-empty"><div class="empty-icon">🔍</div><div class="empty-title">${this._t('renderer.skill.analyze.noMatch')}</div><div class="empty-hint">${this._t('renderer.skill.empty.noMatchTry')}</div></div>`
                : `<div class="analyze-list">${visible
                      .map((s) => {
                          const color = this._getSkillPastel(s.name || s.id);
                          const isSelected = state.selected.has(s.id);
                          const skillResult = ws?.results?.[s.id];
                          const hasDeps =
                              skillResult?.dependencies &&
                              ((skillResult.dependencies.envVars && skillResult.dependencies.envVars.length > 0) ||
                                  (skillResult.dependencies.pythonPackages &&
                                      skillResult.dependencies.pythonPackages.length > 0) ||
                                  (skillResult.dependencies.npmPackages &&
                                      skillResult.dependencies.npmPackages.length > 0) ||
                                  (skillResult.dependencies.binaries && skillResult.dependencies.binaries.length > 0));
                          const hasTestCases = skillResult?.testCases && skillResult.testCases.length > 0;

                          let actionBtns = '';
                          if (skillResult) {
                              if (skillResult.error) {
                                  actionBtns = `<button type="button" class="analyze-row-btn analyze-row-error-btn" data-view-error="${escapeHtml(s.id)}">${this._t('renderer.skill.analyze.viewError')}</button>`;
                              } else {
                                  if (hasDeps) {
                                      actionBtns += `<button type="button" class="analyze-row-btn" data-view-deps="${escapeHtml(s.id)}">${this._t('renderer.skill.analyze.deps')}</button>`;
                                  }
                                  if (hasTestCases) {
                                      actionBtns += `<button type="button" class="analyze-row-btn" data-view-tests="${escapeHtml(s.id)}">${this._t('renderer.skill.analyze.testCases')}${escapeHtml(this._getTestCaseStats(skillResult))}</button>`;
                                  }
                                  if (!hasDeps && !hasTestCases) {
                                      actionBtns = `<span class="analyze-row-action analyze-row-none">—</span>`;
                                  }
                              }
                          } else if (isAnalyzing && isSelected) {
                              actionBtns = `<span class="analyze-row-action analyze-row-waiting">⏳</span>`;
                          }

                          if (!isSelected && !skillResult) {
                              actionBtns = `<span class="analyze-row-action analyze-row-none">—</span>`;
                          }

                          return `
                    <div class="analyze-row ${isSelected ? 'selected' : ''}" data-analyze-skill="${escapeHtml(s.id)}">
                        <span class="analyze-checkbox">${isSelected ? '✓' : ''}</span>
                        <span class="analyze-row-icon" style="background:${color.bg};color:${color.text}">${this._getSkillInitial(s.name || s.id)}</span>
                        <div class="analyze-row-info">
                            <div class="analyze-row-name">${escapeHtml(s.name || s.id)}</div>
                            ${s.description ? `<div class="analyze-row-desc">${escapeHtml(s.description)}</div>` : ''}
                        </div>
                        <span class="analyze-row-actions">${actionBtns}</span>
                    </div>`;
                      })
                      .join('')}</div>`;

        // 分页
        const paginationHtml = this._renderAnalyzePagination(state, totalPages, filtered.length, selectedCount);

        // 更新 scroll area 内容（只含进度条、列表和分页，搜索框在外面不受影响）
        const scrollTop = scrollArea.scrollTop;
        scrollArea.innerHTML = `
            ${progressHtml}
            <div class="analyze-list-wrap">
                ${listHtml}
                ${filtered.length > 0 ? paginationHtml : ''}
            </div>
        `;
        scrollArea.scrollTop = scrollTop;

        // 更新筛选栏状态；筛选栏不在 scroll area 内，局部刷新时需要手动同步。
        const searchInput = panel.querySelector('[data-analyze-search]');
        if (searchInput && searchInput.value !== state.query) {
            searchInput.value = state.query;
        }
        const sortSelect = panel.querySelector('[data-analyze-sort]');
        if (sortSelect && sortSelect.value !== state.sortBy) {
            updateDropdownSelect(sortSelect, state.sortBy);
        }
        const selectAllBtn = panel.querySelector('[data-analyze-select-all]');
        if (selectAllBtn) {
            selectAllBtn.disabled = filtered.length === 0;
        }
        const selectPageBtn = panel.querySelector('[data-analyze-select-page]');
        if (selectPageBtn) {
            selectPageBtn.disabled = filtered.length === 0;
        }
        const deselectBtn = panel.querySelector('[data-analyze-deselect-all]');
        if (deselectBtn) {
            deselectBtn.disabled = selectedCount === 0;
            deselectBtn.textContent =
                selectedCount > 0
                    ? this._t('renderer.skill.analyze.deselectWithCount', { count: selectedCount })
                    : this._t('renderer.skill.analyze.deselect');
        }

        this._syncAnalyzeToolbarState(filtered, selectedCount);
        this._bindAnalyzeScrollAreaEvents();
    }

    async _loadRegistryInfo() {
        const requestId = ++this._registryInfoRequestId;
        try {
            const api = getSkillsAPI();
            if (!api?.getRegistries) return;
            const infos = await api.getRegistries();
            // 插件重载期间可能同时发起多次刷新；只应用最后一次快照，
            // 防止停用后的旧响应把已移除的 tab 恢复出来。
            if (requestId !== this._registryInfoRequestId) return;
            if (!Array.isArray(infos)) return;
            // 合并当前启用插件贡献的注册表 tab：新增追加，已消失的 tab 清除。
            const stateMerge = mergeRegistryTabState(REGISTRY_TABS, this.registryStates, this.activeTab, infos);
            this.activeTab = stateMerge.activeTab;
            for (const info of infos) {
                if (!this.registryStates[info.id]) {
                    this.registryStates[info.id] = {
                        query: '',
                        results: [],
                        total: 0,
                        searching: false,
                        hasSearched: false,
                        message: null,
                        page: 1,
                        hasMore: false,
                        loadingMore: false,
                        nextCursor: null,
                        autoLoaded: false,
                        activeFilter: ''
                    };
                }
            }
            this.render();
        } catch {}
    }

    _disconnectObservers() {
        if (this._scrollObservers) {
            this._scrollObservers.forEach((o) => o.disconnect());
            this._scrollObservers = [];
        }
        if (this._segScrollResizeObserver) {
            this._segScrollResizeObserver.disconnect();
            this._segScrollResizeObserver = null;
        }
    }

    /* silent：只拉数据不整页重渲染，由调用方决定局部更新范围（顶部刷新走这条路） */
    async loadSkills({ silent = false } = {}) {
        const api = getSkillsAPI();
        if (!api) {
            this.error = this._t('renderer.skill.error.connect');
            if (!silent) this.render();
            return;
        }
        this.loading = true;
        this.error = null;
        if (!silent) this.render();
        try {
            const skills = await api.list();
            const normalizedSkills = Array.isArray(skills) ? skills : [];
            this.externalSkills = normalizedSkills.filter((s) => s?.source === 'config' || s?.readonly === true);
            this.skills = normalizedSkills.filter((s) => s?.source !== 'config' && s?.readonly !== true);
            // 后装插件贡献的技能在「已安装」tab 以独立的插件分区展示（只读、无启停/删除）；
            // 数据与「内置技能」tab 同源（loadBuiltinSkills 一次拉取后本地拆分），这里只消费
            const dir = await api.getSkillsDirectory();
            if (dir) this.skillsDir = dir;
            this.installedState.query = '';
            this.installedState.page = 1;
            this.installedState.selection.clear();
            this.externalState.query = '';
            this.externalState.page = 1;
        } catch (e) {
            this.error = e?.message || this._t('renderer.skill.error.load');
            this.skills = [];
            this.externalSkills = [];
            // installedPluginSkills 由 loadBuiltinSkills 拥有，技能目录加载失败不清空它
        } finally {
            if (this.activeTab === 'external' && this.externalSkills.length === 0) this.activeTab = 'installed';
            this.loading = false;
            if (!silent) this.render();
        }
    }

    async loadBuiltinSkills() {
        const api = getSkillsAPI();
        if (!api) {
            this.builtinError = this._t('renderer.skill.error.connect');
            return;
        }
        this.builtinLoading = true;
        this.builtinError = null;
        try {
            const builtinSkills = await api.getBuiltinSkills();
            // 一次拉取全量并本地拆分，避免「内置/已安装」两个 tab 各自触发一遍后端全量遍历：
            // 内置插件（pluginSource='builtin'）与宿主技能留在「内置技能」tab；
            // 后装插件（'local'）的技能改由「已安装」tab 的插件分区展示
            const allSkills = Array.isArray(builtinSkills) ? builtinSkills : [];
            this.builtinSkills = allSkills.filter((s) => s?.pluginSource !== 'local');
            this.installedPluginSkills = allSkills.filter((s) => s?.pluginSource === 'local');
            this.builtinState.selection.clear();
        } catch (e) {
            this.builtinError = e?.message || this._t('renderer.skill.error.load');
            this.builtinSkills = [];
            this.installedPluginSkills = [];
        } finally {
            this.builtinLoading = false;
            this.render();
        }
    }

    _notify(type, title, message) {
        getSkillsAPI()?.sendNotification(type, title, message);
    }

    /* 顶部刷新：只在刷新按钮上转圈，结果区等数据回来后再局部淡入切换（不再整页 loading） */
    async refresh() {
        const api = getSkillsAPI();
        if (!api) return;
        const hadExternalTab = this.externalSkills.length > 0;
        this.error = null;
        this._setRefreshBusy(true);
        try {
            await api.refresh();
            await this.loadSkills({ silent: true });
        } catch (e) {
            this.error = e?.message || this._t('renderer.skill.error.refresh');
        }
        this._setRefreshBusy(false);
        // 外部目录 tab 的出现/消失会改变顶部结构，分析面板的数据源也整体依赖技能列表：这两种情况只能整页重建
        if (this.error || hadExternalTab !== this.externalSkills.length > 0 || this.activeTab === 'analyze') {
            this.render();
            return;
        }
        this._syncHeaderTabs();
        this._resetPanelSearchInput('installed');
        this._resetPanelSearchInput('external');
        // 刷新会清空已选集合，托盘与 ⋯ 角标同步回收
        this._syncBatchTray('installed');
        this._syncBatchBadge('installed');
        this._syncPanelBody('installed', { fade: true });
        if (this.externalSkills.length > 0) this._syncPanelBody('external', { fade: true });
    }

    /* 刷新按钮忙碌态：按钮内换成小转圈并禁用，避免整页进入 loading */
    _setRefreshBusy(busy) {
        this._refreshing = busy;
        const btn = this.shadowRoot?.querySelector('#refresh-btn');
        if (!btn) return;
        btn.disabled = busy;
        btn.innerHTML = busy ? '<span class="mini-spinner"></span>' : '↻';
    }

    /* 只同步 tab 上的数量徽标，不重建 header */
    _syncHeaderTabs() {
        const seg = this.shadowRoot?.querySelector('.seg-control');
        if (!seg) return;
        const setBadge = (tabId, count) => {
            const btn = seg.querySelector(`.seg-item[data-tab="${tabId}"]`);
            if (!btn) return;
            const badge = btn.querySelector('.seg-badge');
            if (count > 0) {
                if (badge) badge.textContent = count;
                else btn.insertAdjacentHTML('beforeend', ` <span class="seg-badge">${count}</span>`);
            } else {
                badge?.remove();
            }
        };
        setBadge('installed', this.skills.length);
        setBadge('builtin', this.builtinSkills.length);
    }

    switchTab(tabId) {
        if (this.activeTab === tabId) return;
        this.activeTab = tabId;
        this.render();
        if (tabId !== 'installed' && tabId !== 'external' && tabId !== 'builtin' && tabId !== 'analyze')
            this._autoLoadIfNeeded(tabId);
        if (tabId === 'analyze') this._loadExistingMetadatas();
    }

    /**
     * 加载已有技能的 opendesk_meta.json，合并到 workerStatus.results 中。
     * 这样之前分析过的技能进入页面时就能直接看到依赖项按钮。
     */
    async _loadExistingMetadatas() {
        try {
            const api = getSkillsAPI();
            if (!api?.getExistingSkillMetadatas) return;
            const existing = await api.getExistingSkillMetadatas();
            if (!existing) return;
            // 合并到 workerStatus.results（已有分析结果优先）
            if (!this.analyzeState.workerStatus) {
                this.analyzeState.workerStatus = {
                    running: false,
                    total: 0,
                    completed: 0,
                    currentSkill: null,
                    results: {}
                };
            }
            const results = this.analyzeState.workerStatus.results || {};
            // 移除 results 中已不再存在的技能（对应元数据已被删除的情况）
            for (const skillId of Object.keys(results)) {
                if (!(skillId in existing)) {
                    delete results[skillId];
                }
            }
            for (const [skillId, meta] of Object.entries(existing)) {
                const current = results[skillId] || {};
                const next = { ...current };
                if (meta.dependencies) next.dependencies = meta.dependencies;
                if (meta.testCases) next.testCases = meta.testCases;
                // 文件中有有效数据时，清除之前分析失败产生的 error 状态
                if (meta.dependencies || meta.testCases) delete next.error;
                results[skillId] = next;
            }
            this.analyzeState.workerStatus.results = results;
            this._updateAnalyzeScrollArea();
        } catch {
            // 静默忽略
        }
    }

    async _autoLoadIfNeeded(tabId) {
        const state = this.registryStates[tabId];
        if (!state || state.autoLoaded || state.searching) return;
        state.autoLoaded = true;
        await this._doSearch(tabId, '', 1);
    }

    clearAndReload(tabId) {
        const state = this.registryStates[tabId];
        if (!state) return;
        // 搜索框本来就空时没有可清的内容，这里只会有一次无谓的重新拉取（并让结果区闪一下）
        if (!state.query.trim()) return;
        state.query = '';
        state.page = 1;
        state.nextCursor = null;
        state.autoLoaded = true;
        this._doSearch(tabId, '', 1);
    }

    async searchRegistry(tabId) {
        const state = this.registryStates[tabId];
        if (!state) return;
        state.page = 1;
        state.nextCursor = null;
        // 先保留当前结果，等新结果返回后由 _syncRegistryBody 淡入切换，避免整块内容闪一下
        await this._doSearch(tabId, state.query, 1);
    }

    async loadMoreRegistry(tabId) {
        const state = this.registryStates[tabId];
        if (!state || !state.hasMore || state.loadingMore || state.searching) return;
        state.loadingMore = true;
        this._renderLoadingMore(tabId, true);
        const nextPage = state.page + 1;
        try {
            const api = getSkillsAPI();
            if (!api) return;
            const res = await Promise.race([
                api.searchRegistry(tabId, state.query, nextPage, 30, state.nextCursor, state.activeFilter || undefined),
                new Promise((_, rej) =>
                    setTimeout(() => rej(new Error(this._t('renderer.skill.error.loadTimeout'))), 30000)
                )
            ]);
            state.page = nextPage;
            const newSkills = res?.skills ?? [];
            state.results = [...state.results, ...newSkills];
            state.hasMore = !!res?.hasMore;
            state.nextCursor = res?.nextCursor || null;
            state.total = res?.total ?? state.results.length;

            this._appendCards(tabId, newSkills);
        } catch (e) {
            state.message = { text: e?.message || this._t('renderer.skill.error.loadMore'), isError: true };
            this.render();
        } finally {
            state.loadingMore = false;
            this._renderLoadingMore(tabId, false);
            if (!state.hasMore) {
                const sentinel = this.shadowRoot.querySelector(`.scroll-sentinel[data-tab="${tabId}"]`);
                if (sentinel) sentinel.remove();
            }
        }
    }

    _appendCards(tabId, newSkills) {
        const panel = this.shadowRoot.querySelector(`#panel-${tabId}`);
        if (!panel) return;
        const grid = panel.querySelector('.skills-grid');
        if (!grid) return;
        const html = this._renderRegistryCards(newSkills, tabId);
        const tmp = document.createElement('div');
        tmp.innerHTML = html;
        while (tmp.firstElementChild) {
            grid.appendChild(tmp.firstElementChild);
        }
        this._bindCardEvents(grid);
    }

    _bindCardEvents(container) {
        container.querySelectorAll('.install-btn').forEach((el) => {
            if (el._bound) return;
            el._bound = true;
            const url = el.getAttribute('data-install-url');
            const card = el.closest('.skill-card');
            const id = card?.getAttribute('data-skill-id');
            const name = card?.getAttribute('data-skill-name');
            if (url && name)
                el.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.installFromRegistry(url, id, name);
                });
        });
        container.querySelectorAll('[data-registry-tab]').forEach((el) => {
            if (el._bound) return;
            el._bound = true;
            el.addEventListener('click', (e) => {
                if (e.target.closest('.install-btn')) return;
                const skillId = el.getAttribute('data-skill-id');
                const tabId = el.getAttribute('data-registry-tab');
                if (skillId && tabId) this.showRegistrySkillDetail(skillId, tabId);
            });
        });
    }

    /* installed / external / builtin 卡片的交互；结果区局部替换后需要重新绑定 */
    _bindSkillCardEvents(root = this.shadowRoot) {
        // 批量勾选圈：勾选后同步托盘、⋯ 角标与菜单内容
        root.querySelectorAll('[data-batch-check]').forEach((el) => {
            el.addEventListener('change', () => {
                const scope = el.getAttribute('data-batch-check');
                const selection = this._getSelection(scope);
                if (el.checked) selection.add(el.getAttribute('data-check-id'));
                else selection.delete(el.getAttribute('data-check-id'));
                el.closest('.skill-card')?.classList.toggle('sel', el.checked);
                this._syncBatchTray(scope);
                this._syncBatchBadge(scope);
                this._syncBatchMenu(scope);
            });
        });

        root.querySelectorAll('[data-view-skill]').forEach((el) => {
            el.addEventListener('click', (e) => {
                if (e.target.closest('[data-delete]')) return;
                if (e.target.closest('.skill-toggle')) return;
                if (e.target.closest('.batch-check')) return;
                this.showSkillDetail(el.getAttribute('data-view-skill'));
            });
        });

        root.querySelectorAll('[data-view-plugin-skill]').forEach((el) => {
            el.addEventListener('click', (e) => {
                if (e.target.closest('[data-delete]')) return;
                if (e.target.closest('.skill-toggle')) return;
                if (e.target.closest('.batch-check')) return;
                this.showInstalledPluginSkillDetail(el.getAttribute('data-view-plugin-skill'));
            });
        });

        root.querySelectorAll('[data-external-skill]').forEach((el) => {
            el.addEventListener('click', () => {
                this.showExternalSkillDetail(el.getAttribute('data-external-skill'));
            });
        });

        root.querySelectorAll('[data-toggle-id]').forEach((el) => {
            el.addEventListener('change', async (e) => {
                const skillId = el.getAttribute('data-toggle-id');
                if (!skillId) return;
                // 如果是开启被拉黑的 skill，弹确认框
                if (el.checked) {
                    const skill =
                        this.skills.find((s) => s.id === skillId) || this.builtinSkills.find((s) => s.id === skillId);
                    if (skill?.blacklisted) {
                        const evidence = skill.blacklistEvidence || this._t('renderer.skill.blacklist.defaultEvidence');
                        const confirmed = await showConfirmModal({
                            icon: 'fa-shield-halved',
                            iconBg: '#FEF2F2',
                            iconColor: '#DC2626',
                            danger: true,
                            title: this._t('renderer.skill.blacklist.confirmTitle'),
                            message: `<div style="font-size:14px;color:#3C3C43;line-height:1.6;">${this._t('renderer.skill.blacklist.confirmPrefix', { name: escapeHtml(skill.name || skillId) })}</div>
<div style="font-size:13px;color:#DC2626;background:#FEF2F2;border-radius:8px;padding:10px;margin:10px 0;border:1px solid #FECACA;line-height:1.5;">${escapeHtml(evidence)}</div>
<div style="font-size:14px;color:#3C3C43;line-height:1.6;">${this._t('renderer.skill.blacklist.confirmSuffix')}</div>`,
                            confirmText: this._t('renderer.skill.blacklist.confirmEnable'),
                            cancelText: this._t('renderer.skill.common.cancel')
                        });
                        if (!confirmed) {
                            el.checked = false;
                            return;
                        }
                        // 用户确认：从黑名单移除。黑名单状态变更不只影响 enabled，
                        // 需重新拉取 list() 拿到 blacklisted=false 并重渲染卡片，
                        // 否则红边框/恶意skill标签/证据框等旧 DOM 不会刷新。
                        // 重渲染会重建 toggle，其 checked 依据 status.json（此刻仍是 false），
                        // 故 _toggleSkillStatus 落定 enabled=true 后需手动同步 toggle 的 checked 视觉。
                        const api = getSkillsAPI();
                        if (api?.removeFromBlacklist) {
                            await api.removeFromBlacklist(skillId);
                            await this.loadSkills();
                            await this._toggleSkillStatus(skillId, el.checked);
                            const newToggle = this.shadowRoot.querySelector(`[data-toggle-id="${skillId}"]`);
                            if (newToggle) newToggle.checked = el.checked;
                        }
                        return;
                    }
                }
                this._toggleSkillStatus(skillId, el.checked);
            });
        });

        root.querySelectorAll('[data-delete]').forEach((el) => {
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                this.deleteSkill(el.getAttribute('data-delete'));
            });
        });

        root.querySelectorAll('[data-builtin-skill]').forEach((el) => {
            el.addEventListener('click', (e) => {
                if (e.target.closest('[data-delete]')) return;
                if (e.target.closest('.skill-toggle')) return;
                if (e.target.closest('.batch-check')) return;
                this.showBuiltinSkillDetail(el.getAttribute('data-builtin-skill'));
            });
        });
    }

    /* 注册源筛选滑块：结果区局部替换后需要重新绑定（_bindCardEvents 只管卡片） */
    _bindRegistryFilterEvents(root = this.shadowRoot) {
        root.querySelectorAll('.registry-filter-item').forEach((el) => {
            if (el._filterBound) return;
            el._filterBound = true;
            el.addEventListener('click', () => {
                const seg = el.closest('[data-filter-tab]');
                if (!seg) return;
                const tabId = seg.getAttribute('data-filter-tab');
                const filterValue = el.getAttribute('data-filter-value') || '';
                const state = this.registryStates[tabId];
                if (!state || state.activeFilter === filterValue) return;
                state.activeFilter = filterValue;
                state.page = 1;
                state.results = [];
                state.nextCursor = null;
                this._doSearch(tabId, state.query, 1);
            });
        });
    }

    async _doSearch(tabId, query, page) {
        const state = this.registryStates[tabId];
        const api = getSkillsAPI();
        if (!api?.searchRegistry) {
            state.message = { text: this._t('renderer.skill.error.connect'), isError: true };
            this.render();
            return;
        }
        state.searching = true;
        // 不动 body：搜索期间保持旧结果可见，只在搜索框右端的计数处显示「刷新中」。
        // 上一次的错误提示要立刻下掉，否则重新搜索期间仍挂着旧错误
        if (state.message?.isError) {
            state.message = null;
            this._syncRegistryBody(tabId, { resetScroll: true });
        }
        this._syncRegistrySearchState(tabId);
        try {
            const res = await Promise.race([
                api.searchRegistry(tabId, query, page, 30, state.nextCursor, state.activeFilter || undefined),
                new Promise((_, rej) =>
                    setTimeout(() => rej(new Error(this._t('renderer.skill.error.searchTimeout'))), 30000)
                )
            ]);
            state.results = page === 1 ? (res?.skills ?? []) : [...state.results, ...(res?.skills ?? [])];
            state.total = res?.total ?? state.results.length;
            state.hasMore = !!res?.hasMore;
            state.nextCursor = res?.nextCursor || null;
            if (res?.error) state.message = { text: res.error, isError: true };
            else if (res?.message) state.message = { text: res.message, isError: false };
            else state.message = null;
        } catch (e) {
            state.message = { text: e?.message || this._t('renderer.skill.error.searchFailed'), isError: true };
            if (page === 1) state.results = [];
        } finally {
            state.searching = false;
            state.hasSearched = true;
            this._syncRegistrySearchState(tabId);
            this._syncRegistryBody(tabId, { fade: true, resetScroll: true });
        }
    }

    async _resolveRegistryInstallConflict(skillName) {
        const result = await showDuplicateInstallModal({
            t: this._t,
            skillName,
            mountTarget: this.shadowRoot
        });
        if (result.action === 'overwrite') return { force: true, customName: undefined };
        if (result.action === 'install-new' && result.customName) {
            return { force: false, customName: result.customName };
        }
        return null;
    }

    getRegistryConflictSkillName(error) {
        const message = String(error?.message || error || '').replace(/^Error:\s*/, '');
        return message.match(/^技能「(.+?)」已存在(?:，.*)?$/)?.[1] || null;
    }

    async installFromRegistry(installUrl, skillId, skillName) {
        const api = getSkillsAPI();
        if (!installUrl || !skillName || !api?.installFromRegistry) return;
        let force = false;
        let customName = undefined;
        try {
            if (await api.skillExists(skillName)) {
                const conflict = await this._resolveRegistryInstallConflict(skillName);
                if (!conflict) return;
                ({ force, customName } = conflict);
            }
        } catch {
            // 前置检查仅用于提前展示交互，最终冲突仍由安装策略处理。
        }
        this.installingRegistryIds.add(skillId);
        this._updateInstallBtn(skillId, true);
        try {
            let addRes;
            try {
                addRes = await api.installFromRegistry(installUrl, force, customName);
            } catch (e) {
                const conflictSkillName = !force && !customName ? this.getRegistryConflictSkillName(e) : null;
                if (!conflictSkillName) throw e;
                const conflict = await this._resolveRegistryInstallConflict(conflictSkillName);
                if (!conflict) return;
                ({ force, customName } = conflict);
                addRes = await api.installFromRegistry(installUrl, force, customName);
            }
            const message = customName
                ? this._t('renderer.skill.install.installedAs', { name: customName })
                : force
                  ? this._t('renderer.skill.install.overwritten', { name: addRes?.name ?? '' })
                  : this._t('renderer.skill.install.doneWithName', { name: addRes?.name ?? '' });
            this._notify('info', this._t('renderer.skill.install.success'), message);
            await this.loadSkills();
        } catch (e) {
            this._notify(
                'error',
                this._t('renderer.skill.install.failed'),
                e?.message || this._t('renderer.skill.common.unknownError')
            );
        } finally {
            this.installingRegistryIds.delete(skillId);
            this._updateInstallBtn(skillId, false);
        }
    }

    _updateInstallBtn(skillId, installing) {
        const btn = this.shadowRoot.querySelector(`[data-skill-id="${skillId}"] .install-btn`);
        if (!btn) return;
        const card = btn.closest('.skill-card');
        const pw = card?.querySelector('.progress-bar-wrap');
        if (installing) {
            btn.disabled = true;
            btn.innerHTML = `<span class="installing-dots"><span>.</span><span>.</span><span>.</span></span> ${this._t('renderer.skill.common.installing')}`;
            btn.classList.add('installing');
            if (!pw && card) {
                const b = document.createElement('div');
                b.className = 'progress-bar-wrap';
                b.innerHTML = '<div class="progress-bar-indeterminate"></div>';
                card.querySelector('.card-info')?.appendChild(b);
            }
        } else {
            btn.disabled = false;
            btn.textContent = this._t('renderer.skill.common.install');
            btn.classList.remove('installing');
            pw?.remove();
        }
    }

    _renderLoadingMore(tabId, show) {
        const el = this.shadowRoot.querySelector(`#loading-more-${tabId}`);
        if (el) el.style.display = show ? 'block' : 'none';
    }

    async onPathPicked(file) {
        const fp = await getPathFromFile(file);
        if (!fp) return;
        const dp = fp.replace(/[/\\][^/\\]*$/, '');
        if (!dp) return;
        const api = getSkillsAPI();
        if (!api?.addFromDirectory) return;
        this.addingFromPath = true;
        this.showAddDropdown = false;
        this._updateDropdown();
        try {
            const r = await api.addFromDirectory(dp);
            this._notify(
                'info',
                this._t('renderer.skill.install.success'),
                this._t('renderer.skill.install.added', { name: r?.name ?? '' })
            );
            await this.loadSkills();
        } catch (e) {
            this._notify(
                'error',
                this._t('renderer.skill.add.failed'),
                e?.message || this._t('renderer.skill.common.unknownError')
            );
        } finally {
            this.addingFromPath = false;
            // loadSkills 在标志复位前触发过 render，会把 disabled 状态写进 dropdown DOM，
            // 这里复位后必须重绘，否则下拉菜单项永久置灰
            this.render();
        }
    }

    async onZipPicked(file) {
        const p = await getPathFromFile(file);
        if (!p) return;
        const api = getSkillsAPI();
        if (!api?.addFromZip) return;
        this.addingFromZip = true;
        this.showAddDropdown = false;
        this._updateDropdown();
        try {
            const r = await api.addFromZip(p);
            this._notify(
                'info',
                this._t('renderer.skill.install.success'),
                this._t('renderer.skill.install.added', { name: r?.name ?? '' })
            );
            await this.loadSkills();
        } catch (e) {
            this._notify(
                'error',
                this._t('renderer.skill.add.failed'),
                e?.message || this._t('renderer.skill.common.unknownError')
            );
        } finally {
            this.addingFromZip = false;
            // 同 onPathPicked：loadSkills 期间的 render 已把 disabled 写入 DOM，需重绘复位
            this.render();
        }
    }

    async addFromUrl() {
        const api = getSkillsAPI();
        const url = this.addUrl.trim();
        if (!api?.addFromUrl || !url) return;
        this.addingFromUrl = true;
        this.render();
        try {
            const r = await api.addFromUrl(url);
            this._notify(
                'info',
                this._t('renderer.skill.install.success'),
                this._t('renderer.skill.install.added', { name: r?.name ?? '' })
            );
            this.addUrl = '';
            await this.loadSkills();
        } catch (e) {
            this._notify(
                'error',
                this._t('renderer.skill.add.failed'),
                e?.message || this._t('renderer.skill.common.unknownError')
            );
        } finally {
            this.addingFromUrl = false;
            this.render();
        }
    }

    async deleteSkill(skillId) {
        const api = getSkillsAPI();
        if (!api?.delete) return;

        const confirmed = await showConfirmModal({
            icon: 'fa-trash-can',
            iconBg: '#FEF2F2',
            iconColor: '#DC2626',
            title: this._t('renderer.skill.delete.title'),
            message: this._t('renderer.skill.delete.confirm', { id: skillId }),
            confirmText: this._t('renderer.skill.common.delete'),
            cancelText: this._t('renderer.skill.common.cancel'),
            danger: true
        });
        if (!confirmed) return;

        this.deletingId = skillId;
        this.render();
        try {
            await api.delete(skillId);
            this.installedState.selection.delete(skillId);
            this._notify(
                'info',
                this._t('renderer.skill.delete.deleted.title'),
                this._t('renderer.skill.delete.deleted.message', { id: skillId })
            );
            await this.loadSkills();
        } catch (e) {
            this._notify(
                'error',
                this._t('renderer.skill.delete.failed'),
                e?.message || this._t('renderer.skill.common.unknownError')
            );
        } finally {
            this.deletingId = null;
            this.render();
        }
    }

    async _toggleSkillStatus(skillId, enabled) {
        const api = getSkillsAPI();
        if (!api?.setSkillStatus) return;
        try {
            await api.setSkillStatus(skillId, enabled);
            // 更新本地 skills 数组中的 enabled 状态
            const skill = this.skills.find((s) => s.id === skillId);
            if (skill) skill.enabled = enabled;
            // 也更新 builtinSkills 数组中的 enabled 状态
            const builtin = this.builtinSkills.find((s) => s.id === skillId);
            if (builtin) builtin.enabled = enabled;
            // 更新 toggle 的 title
            const toggle = this.shadowRoot.querySelector(`[data-toggle-id="${skillId}"]`);
            if (toggle) {
                toggle.title = enabled
                    ? this._t('renderer.skill.toggle.enableHint')
                    : this._t('renderer.skill.toggle.disableHint');
            }
            this._notify(
                'info',
                enabled ? this._t('renderer.skill.toggle.done.enable') : this._t('renderer.skill.toggle.done.disable'),
                this._t('renderer.skill.toggle.done.message', {
                    id: skillId,
                    action: enabled ? this._t('renderer.skill.common.enable') : this._t('renderer.skill.common.disable')
                })
            );
        } catch (e) {
            // 失败时恢复 toggle 状态
            const toggle = this.shadowRoot.querySelector(`[data-toggle-id="${skillId}"]`);
            if (toggle) toggle.checked = !enabled;
            this._notify(
                'error',
                this._t('renderer.skill.toggle.failed'),
                e?.message || this._t('renderer.skill.common.unknownError')
            );
        }
    }

    /* ── 批量操作（方案A）：⋯ 菜单（批量选择 + 批量执行）+ 已选托盘 ── */

    /* 批量启停目标：跳过已处于目标态的技能；黑名单与内置只读技能不可启停（与 TUI computeBatchTargets 同名同规则） */
    computeBatchTargets(skills, enable) {
        return skills.filter((s) => s.enabled !== enable && !s.blacklisted && !s.readOnly).map((s) => s.id);
    }

    /* 批量操作节点按面板定位：render() 会同时渲染 installed/builtin 两个面板的 DOM，
       全局 querySelector 只能命中第一个（installed），内置页的操作会错误地更新到已安装面板 */
    _getBatchPanel(scopeOrTab) {
        return this.shadowRoot.querySelector(`#panel-${scopeOrTab}`);
    }

    _updateBatchDropdown() {
        const el = this._getBatchPanel(this.activeTab)?.querySelector('.batch-dropdown');
        if (!el) return;
        // 菜单项随已选集合与搜索词动态变化，展开时按最新状态重建内容
        if (this.showBatchMenu) el.innerHTML = this._batchDropdownItemsHtml(this.activeTab);
        el.classList.toggle('visible', this.showBatchMenu);
    }

    /* 当前 tab 搜索过滤后的技能列表；全选钮与操作条计数以它为基准 */
    _getFilteredSkills(scope) {
        if (scope === 'builtin') {
            const q = this.builtinState.query.trim().toLowerCase();
            if (!q) return this.builtinSkills;
            return this.builtinSkills.filter(
                (s) =>
                    (s.name || '').toLowerCase().includes(q) ||
                    (s.id || '').toLowerCase().includes(q) ||
                    (s.description || '').toLowerCase().includes(q) ||
                    (s.pluginName || '').toLowerCase().includes(q) ||
                    (s.pluginId || '').toLowerCase().includes(q) ||
                    (s.bundleName || '').toLowerCase().includes(q)
            );
        }
        const q = this.installedState.query.trim().toLowerCase();
        if (!q) return this.skills;
        return this.skills.filter(
            (s) =>
                (s.name || '').toLowerCase().includes(q) ||
                (s.id || '').toLowerCase().includes(q) ||
                (s.description || '').toLowerCase().includes(q)
        );
    }

    _getSelection(scope) {
        return scope === 'builtin' ? this.builtinState.selection : this.installedState.selection;
    }

    /* 勾选/托盘/菜单变化后的局部同步，避免整面板重渲染丢失滚动位置 */
    _syncBatchSelectionDom(scope) {
        const selection = this._getSelection(scope);
        this.shadowRoot.querySelectorAll(`[data-batch-check="${scope}"]`).forEach((el) => {
            const checked = selection.has(el.getAttribute('data-check-id'));
            el.checked = checked;
            el.closest('.skill-card')?.classList.toggle('sel', checked);
        });
        this._syncBatchTray(scope);
        this._syncBatchBadge(scope);
        this._syncBatchMenu(scope);
    }

    _batchBtnDis(scope, action) {
        const selection = this._getSelection(scope);
        const source = scope === 'builtin' ? this.builtinSkills : this.skills;
        const selected = [...selection].map((id) => source.find((s) => s.id === id)).filter(Boolean);
        if (selected.length === 0) return true;
        // 智能置灰：所选全部已启用 → 批量启用置灰；全部已禁用 → 批量禁用置灰
        return action === 'enable'
            ? selected.every((s) => s.enabled !== false)
            : selected.every((s) => s.enabled === false);
    }

    /* 同步已选托盘：数量为 0 时移除，否则原地增量维护芯片。
       托盘带入场动画（.batch-tray 的 dropdown-in），整体重建会重新插入节点并重播动画，
       表现为每次勾选技能整条托盘闪一下，因此这里只增删芯片、更新计数文案 */
    _syncBatchTray(scope) {
        const panel = this._getBatchPanel(scope);
        if (!panel) return;
        const selection = this._getSelection(scope);
        const existing = panel.querySelector('.batch-tray');
        if (!selection.size) {
            existing?.remove();
            return;
        }
        if (!existing) {
            const searchBar = panel.querySelector('.search-bar');
            if (searchBar) searchBar.insertAdjacentHTML('afterend', this._renderTrayHtml(scope));
            return;
        }
        const label = existing.querySelector('.tray-label');
        if (label) label.innerHTML = this._t('renderer.skill.batch.tray.label', { count: selection.size });
        const chips = existing.querySelector('.tray-chips');
        if (!chips) return;
        chips.querySelectorAll('[data-chip-id]').forEach((chip) => {
            if (!selection.has(chip.getAttribute('data-chip-id'))) chip.remove();
        });
        // Set 的「删除后重新 add 会排到末尾」与「新芯片追加到末尾」顺序一致，无需重排
        const present = new Set(
            [...chips.querySelectorAll('[data-chip-id]')].map((chip) => chip.getAttribute('data-chip-id'))
        );
        for (const id of selection) {
            if (present.has(id)) continue;
            const chipHtml = this._renderTrayChipHtml(scope, id);
            if (chipHtml) chips.insertAdjacentHTML('beforeend', chipHtml);
        }
    }

    /* 同步 ⋯ 按钮角标（已选数） */
    _syncBatchBadge(scope) {
        const panel = this._getBatchPanel(scope);
        const btn = panel?.querySelector(`.more-btn[data-more-tab="${scope}"]`);
        if (!btn) return;
        const n = this._getSelection(scope).size;
        const badge = btn.querySelector('.more-badge');
        if (n > 0) {
            if (badge) badge.textContent = n;
            else btn.insertAdjacentHTML('beforeend', `<i class="more-badge">${n}</i>`);
        } else {
            badge?.remove();
        }
    }

    /* 菜单展开中且变化发生在当前 tab 时，重建菜单内容保持状态最新 */
    _syncBatchMenu(scope) {
        if (!this.showBatchMenu || this.activeTab !== scope) return;
        const dd = this._getBatchPanel(scope)?.querySelector('.batch-dropdown');
        if (dd) dd.innerHTML = this._batchDropdownItemsHtml(scope);
    }

    /* 选择动作：全选（无搜索）/ 选择搜索结果（累积） / 清空 */
    _batchPickAll(scope) {
        const selection = this._getSelection(scope);
        const source = scope === 'builtin' ? this.builtinSkills : this.skills;
        for (const s of source) selection.add(s.id);
        this._syncBatchSelectionDom(scope);
    }

    _batchPickVisible(scope) {
        const selection = this._getSelection(scope);
        for (const s of this._getFilteredSkills(scope)) selection.add(s.id);
        this._syncBatchSelectionDom(scope);
    }

    _batchClearSelection(scope) {
        this._getSelection(scope).clear();
        this._syncBatchSelectionDom(scope);
    }

    _batchDeleteSelected(scope) {
        const selection = this._getSelection(scope);
        const source = scope === 'builtin' ? this.builtinSkills : this.skills;
        const ids = [...selection].filter((id) => source.some((s) => s.id === id));
        this._deleteSkills(ids, {
            title: this._t('renderer.skill.batch.delete.title'),
            message: this._t('renderer.skill.batch.delete.message', { count: ids.length }),
            confirmText: this._t('renderer.skill.batch.delete.confirm')
        });
    }

    /* 批量启停：仅作用于已选中未处于目标态的技能；黑名单与只读技能被 computeBatchTargets 排除 */
    async _batchSetStatus(scope, enabled) {
        const api = getSkillsAPI();
        if (!api?.setSkillsStatus) return;
        const selection = this._getSelection(scope);
        const source = scope === 'builtin' ? this.builtinSkills : this.skills;
        const selected = [...selection].map((id) => source.find((s) => s.id === id)).filter(Boolean);
        const ids = this.computeBatchTargets(selected, enabled);
        if (ids.length === 0) {
            selection.clear();
            this.render();
            return;
        }
        try {
            await api.setSkillsStatus(ids, enabled);
            const changed = new Set(ids);
            for (const s of source) {
                if (changed.has(s.id)) s.enabled = enabled;
            }
            selection.clear();
            this.render();
            this._notify(
                'info',
                enabled ? this._t('renderer.skill.batch.enable.done') : this._t('renderer.skill.batch.disable.done'),
                enabled
                    ? this._t('renderer.skill.batch.enable.summary', { count: ids.length })
                    : this._t('renderer.skill.batch.disable.summary', { count: ids.length })
            );
        } catch (e) {
            this._notify(
                'error',
                this._t('renderer.skill.toggle.failed'),
                e?.message || this._t('renderer.skill.common.unknownError')
            );
        }
    }

    /**
     * 批量删除技能（确认弹窗 + 进度弹窗），作用于已选集合。
     */
    async _deleteSkills(ids, opts) {
        const api = getSkillsAPI();
        if (!api?.deleteSkills) return;
        const count = ids.length;
        if (count === 0) return;

        const confirmed = await showConfirmModal({
            icon: 'fa-trash-can',
            iconBg: '#FEF2F2',
            iconColor: '#DC2626',
            title: opts.title,
            message: opts.message,
            confirmText: opts.confirmText,
            cancelText: this._t('renderer.skill.common.cancel'),
            danger: true
        });
        if (!confirmed) return;

        // 显示进度弹窗
        this.deleteState = { active: true, total: count, deleted: 0, failed: 0 };
        this._updateDeleteProgress();

        try {
            await api.deleteSkills(ids, (chunk) => {
                if (chunk.type === 'progress') {
                    this.deleteState.deleted = chunk.deleted;
                    this._updateDeleteProgress();
                }
                if (chunk.type === 'complete') {
                    this.deleteState.deleted = chunk.deleted;
                    this.deleteState.failed = chunk.errors?.length || 0;
                }
            });
        } catch (e) {
            this.deleteState.failed = count;
        }
        this.deleteState.active = false;
        this._updateDeleteProgress();

        const deleted = this.deleteState.deleted;
        const failed = this.deleteState.failed;
        this._notify(
            'info',
            this._t('renderer.skill.deleteAll.done'),
            this._t('renderer.skill.deleteAll.summary', { deleted: deleted }) +
                (failed > 0 ? this._t('renderer.skill.deleteAll.failedSuffix', { count: failed }) : '')
        );
        await this.loadSkills();
    }

    async showSkillDetail(skillId) {
        const api = getSkillsAPI();
        if (!api) return;
        let detail;
        try {
            detail = await api.getSkillDetail(skillId);
        } catch {
            detail = null;
        }
        if (!detail) {
            const skill = this.skills.find((s) => s.id === skillId);
            if (skill) detail = { ...skill, body: '', resources: { references: [], scripts: [], assets: [] } };
            else return;
        }
        this._renderDetailModal(detail, { isInstalled: true });
    }

    async showExternalSkillDetail(skillId) {
        const api = getSkillsAPI();
        if (!api) return;
        let detail;
        try {
            detail = await api.getSkillDetail(skillId);
        } catch {
            detail = null;
        }
        if (!detail) {
            const skill = this.externalSkills.find((s) => s.id === skillId);
            if (skill) detail = { ...skill, body: '', resources: { references: [], scripts: [], assets: [] } };
            else return;
        }
        this._renderDetailModal(detail, { isExternal: true });
    }

    /**
     * 插件注册的 skill 在卡片左下角的归属 pill：「由插件 xxx 注册和管理」。
     * xxx（插件名）使用「为你推荐」同款强调色高亮；pill 始终单行，超长从右侧裁剪。
     * 非插件 skill（无 pluginId/pluginName）不渲染。
     */
    _renderPluginOwnerPill(skill) {
        const pluginName = skill.pluginName || skill.pluginId || '';
        if (!pluginName) return '';
        return `<span class="plugin-owner-pill"><span class="plugin-owner-label">${escapeHtml(
            this._t('renderer.skill.pluginManaged.before')
        )}</span><span class="plugin-owner-name">${escapeHtml(pluginName)}</span><span class="plugin-owner-label">${escapeHtml(
            this._t('renderer.skill.pluginManaged.after')
        )}</span></span>`;
    }

    /**
     * 插件技能详情的懒加载触发点：连接其内部 MCP server 并取回已发现工具，
     * 与列表快照按工具名去重合并；无 pluginId / 连接失败时原样返回列表快照。
     * 合并结果回写到列表数据（skill.tools），后续打开首次渲染即含完整工具。
     */
    async _revealPluginSkillTools(skill, tools) {
        if (!skill?.pluginId) return tools;
        let revealed = [];
        try {
            revealed = (await getSkillsAPI()?.revealPluginSkillTools(skill.pluginId, skill.name)) || [];
        } catch {
            revealed = [];
        }
        if (revealed.length === 0) return tools;
        const known = new Set((tools || []).map((t) => t.name));
        const merged = [...(tools || []), ...revealed.filter((t) => !known.has(t.name))];
        skill.tools = merged;
        return merged;
    }

    /**
     * 插件技能详情（内置/已安装两个入口共用）。
     *
     * 内部 MCP 工具懒加载的呈现策略：
     * - 工具能快速就绪（server 已连接或技能无内部 MCP，通常几十毫秒内）：
     *   等待后一次性渲染最终内容，没有任何二次更新；
     * - 连接较慢：先以快照 + 「正在加载内部工具」提示打开，就绪后就地增量更新
     *   （弹窗骨架不动，入场动画不重播，加载态让补充看起来是有意的加载过程）。
     */
    async _openPluginSkillDetail(skill) {
        const detail = {
            id: skill.id,
            name: skill.name,
            description: skill.pluginId
                ? skill.description
                : getBuiltinSkillDescription(skill.bundleName, skill.name, skill.description, this._t),
            bundleName: skill.bundleName,
            pluginId: skill.pluginId,
            pluginName: skill.pluginName,
            tools: skill.tools || [],
            body: '',
            resources: { references: [], scripts: [], assets: [] },
            license: skill.license,
            compatibility: skill.compatibility,
            directory: skill.directory
        };
        const revealPromise = this._revealPluginSkillTools(skill, detail.tools);
        let settleTimer;
        let settled;
        try {
            settled = await Promise.race([
                revealPromise.then((tools) => ({ ready: true, tools })),
                new Promise((resolve) => {
                    settleTimer = setTimeout(() => resolve({ ready: false }), 200);
                })
            ]);
        } finally {
            clearTimeout(settleTimer);
        }
        if (settled.ready) {
            if (settled.tools !== detail.tools) detail.tools = settled.tools;
            this._renderDetailModal(detail, { isBuiltin: true });
            return;
        }
        // 连接较慢：快照 + 加载提示先打开，工具就绪后就地更新
        const card = this._renderDetailModal(detail, { isBuiltin: true, loadingTools: true });
        const mergedTools = await revealPromise;
        if (card.isConnected && card.model?.id === detail.id && mergedTools !== detail.tools) {
            this._renderDetailModal({ ...detail, tools: mergedTools }, { isBuiltin: true }, card);
        }
    }

    async showBuiltinSkillDetail(skillId) {
        const skill = this.builtinSkills.find((s) => s.id === skillId);
        if (!skill) return;
        await this._openPluginSkillDetail(skill);
    }

    /** 已安装 tab 的插件技能详情：与内置技能详情同构（展平自带工具，只读，含懒加载的内部 MCP 工具） */
    async showInstalledPluginSkillDetail(skillId) {
        const skill = (this.installedPluginSkills || []).find((s) => s.id === skillId);
        if (!skill) return;
        await this._openPluginSkillDetail(skill);
    }

    _installedSkillDescription(skill) {
        if (skill.pluginId || skill.name !== 'find-skills') return skill.description;
        return getBuiltinSkillDescription('skillmgr', skill.name, skill.description, this._t);
    }

    _toolDescription(bundleName, tool) {
        const key = `renderer.skill.toolDescription.${bundleName}/${tool.name}`;
        const description = this._t(key, { description: tool.description });
        return description === key ? tool.description : description;
    }

    _toolParamDescription(bundleName, toolName, param) {
        // Built-in schemas supply the original text. Keep provider descriptions for plugin and MCP tools.
        if (bundleName) {
            const key = `renderer.skill.toolParam.${bundleName}/${toolName}/${param.name}`;
            const translated = this._t(key, { description: param.description });
            if (translated !== key) return translated;
        }
        return param.description || '-';
    }

    /**
     * 独立的工具列表渲染组件，可在任何需要展示工具列表的地方复用。
     *
     * 注意：这里的 HTML 会作为 extraSectionsHtml 注入 skill-detail-card 组件
     * （GUI 技能详情弹窗），展示样式由组件内的 CSS 负责；本文件的
     * .detail-tool-* 规则仅为非组件渲染路径兜底。
     *
     * @param {Array<{name:string, description:string, params?:Array<{name:string, type:string, description:string, required:boolean}>}>} tools
     * @returns {string} HTML 字符串
     */
    _renderToolsList(tools, bundleName) {
        if (!tools || tools.length === 0) return '';
        return `<div class="detail-section">
            <div class="detail-section-label">${this._t('renderer.skill.detail.builtinTools', { count: tools.length })}</div>
            <div class="detail-tools-list">${tools
                .map(
                    (t) => `
                <div class="detail-tool-item">
                    <div class="detail-tool-header">
                        <div class="detail-tool-name"><span class="detail-tool-icon">${WRENCH_SVG}</span>${escapeHtml(t.name)}</div>
                        <div class="detail-tool-desc">${escapeHtml(this._toolDescription(bundleName, t))}</div>
                    </div>
                    ${
                        t.params && t.params.length > 0
                            ? `<div class="detail-tool-params">
                             <div class="detail-tool-params-header">
                               <span>${this._t('renderer.skill.detail.paramName')}</span><span>${this._t('renderer.skill.detail.paramType')}</span><span>${this._t('renderer.skill.detail.paramRequired')}</span><span>${this._t('renderer.skill.deps.col.desc')}</span>
                             </div>
                             ${t.params
                                 .map(
                                     (p) => `
                               <div class="detail-tool-param">
                                 <span class="param-name">${escapeHtml(p.name)}</span>
                                 <span class="param-type">${escapeHtml(p.type)}</span>
                                 <span class="param-required ${p.required ? 'is-required' : 'is-optional'}">${p.required ? this._t('renderer.skill.detail.required') : this._t('renderer.skill.detail.optional')}</span>
                                 <span class="param-desc">${escapeHtml(this._toolParamDescription(bundleName, t.name, p))}</span>
                               </div>`
                                 )
                                 .join('')}
                           </div>`
                            : `<div class="detail-tool-no-params">${this._t('renderer.skill.detail.noParams')}</div>`
                    }
                </div>`
                )
                .join('')}
            </div>
        </div>`;
    }

    showRegistrySkillDetail(skillId, tabId) {
        const state = this.registryStates[tabId];
        if (!state) return;
        const skill = state.results.find((s) => s.id === skillId);
        if (!skill) return;
        const detail = {
            id: skill.id,
            name: skill.name,
            description: skill.description,
            body: '',
            resources: { references: [], scripts: [], assets: [] },
            author: skill.author,
            source: skill.source,
            installUrl: skill.installUrl,
            canInstall: skill.canInstall,
            stars: skill.stars,
            downloads: skill.downloads,
            score: skill.score
        };
        this._renderDetailModal(detail, {
            isInstalled: false,
            installUrl: skill.installUrl,
            canInstall: skill.canInstall
        });
    }

    _renderDetailModal(detail, opts = {}, existingCard = null) {
        // 复用已连接的弹窗时就地更新，不能先移除：existingCard 正是 #detail-overlay，
        // 先删再判 isConnected 会让复用分支永远不可达（退化为整弹窗重建、动画重播）
        if (!existingCard?.isConnected) {
            this._removeDetailModal();
        }
        const metaItems = [];
        if (detail.author) metaItems.push({ label: this._t('renderer.skill.detail.author'), value: detail.author });
        if (detail.source)
            metaItems.push({
                label: this._t('renderer.skill.detail.source'),
                value:
                    opts.isExternal && detail.source === 'config'
                        ? this._t('renderer.skill.detail.sourceExternal')
                        : detail.source
            });
        if (detail.bundleName)
            metaItems.push({ label: this._t('renderer.skill.detail.app'), value: detail.bundleName });
        if (detail.license) metaItems.push({ label: this._t('renderer.skill.detail.license'), value: detail.license });
        if (detail.compatibility)
            metaItems.push({ label: this._t('renderer.skill.detail.compatibility'), value: detail.compatibility });
        if (detail.allowedTools?.length)
            metaItems.push({
                label: this._t('renderer.skill.detail.allowedTools'),
                value: detail.allowedTools.join(', ')
            });
        if (detail.skillDir)
            metaItems.push({
                label: opts.isExternal
                    ? this._t('renderer.skill.detail.externalPath')
                    : this._t('renderer.skill.detail.installPath'),
                value: detail.skillDir
            });
        if (opts.isBuiltin && detail.directory)
            metaItems.push({ label: this._t('renderer.skill.detail.skillDir'), value: detail.directory });

        const res = detail.resources || {};
        const hasRes = (res.references?.length || 0) + (res.scripts?.length || 0) + (res.assets?.length || 0) > 0;
        const resourceHtml = hasRes
            ? `<div class="detail-section"><div class="detail-section-label">${this._t('renderer.skill.detail.resources')}</div><div class="detail-resources">${(res.references || []).map((r) => `<span class="detail-resource-tag">📄 ${escapeHtml(r.name || r)}</span>`).join('')}${(res.scripts || []).map((s) => `<span class="detail-resource-tag">📜 ${escapeHtml(s)}</span>`).join('')}${(res.assets || []).map((a) => `<span class="detail-resource-tag">🖼️ ${escapeHtml(a)}</span>`).join('')}</div></div>`
            : '';

        // 内置技能的工具列表；懒加载中的插件技能在末尾追加加载提示行，
        // 让内部 MCP 工具就绪后的补充看起来是有意的加载过程，而非内容跳变
        const toolsHtml =
            opts.isBuiltin && detail.tools && detail.tools.length > 0
                ? this._renderToolsList(detail.tools, detail.pluginId ? undefined : detail.bundleName)
                : '';
        const loadingToolsHtml = opts.loadingTools
            ? `<div class="detail-section"><div class="mcp-tools-loading"><span class="mini-spinner"></span> ${escapeHtml(this._t('renderer.skill.detail.loadingTools'))}</div></div>`
            : '';

        const downloadsStr = formatDownloads(detail.downloads);
        const statsPills =
            detail.stars || downloadsStr
                ? `<div style="display:flex;gap:6px;margin-top:4px">${detail.stars ? `<span class="tag-pill tag-star">★ ${detail.stars}</span>` : ''}${downloadsStr ? `<span class="tag-pill tag-download">↓ ${downloadsStr}</span>` : ''}</div>`
                : '';
        const pluginSkillOwner = detail.pluginName || detail.pluginId;
        // 插件技能的副标题：「由插件 xxx 注册和管理」（与技能卡片左下角胶囊同文案、同配色）
        const pluginManagedHtml = pluginSkillOwner
            ? `<span class="plugin-owner-label">${escapeHtml(this._t('renderer.skill.pluginManaged.before'))}</span><span class="plugin-owner-name">${escapeHtml(pluginSkillOwner)}</span><span class="plugin-owner-label">${escapeHtml(this._t('renderer.skill.pluginManaged.after'))}</span>`
            : '';
        // header 下的 bundleName 行只对宿主内置技能有意义（如所属应用）；
        // 插件技能的归属已在副标题中体现，不再重复显示 bundleName（pluginMgr 等）
        const headerAttribution =
            opts.isBuiltin && detail.bundleName && !detail.pluginId
                ? `<div style="font-size:11px;color:#8e8e93;margin-top:2px">${escapeHtml(detail.bundleName)}</div>`
                : '';

        let actions;
        if (opts.isBuiltin || opts.isExternal) {
            actions = [{ id: 'close', label: this._t('renderer.skill.detail.done') }];
        } else if (opts.isInstalled) {
            actions = [
                { id: 'delete', label: this._t('renderer.skill.detail.deleteSkill'), variant: 'danger' },
                { id: 'close', label: this._t('renderer.skill.detail.done') }
            ];
        } else {
            actions = [{ id: 'close', label: this._t('renderer.skill.detail.close') }];
            if (opts.canInstall !== false) {
                actions.push({
                    id: 'install',
                    label: this._t('renderer.skill.detail.installSkill'),
                    variant: 'primary',
                    data: opts.installUrl || ''
                });
            }
        }

        // 传入 existingCard 时复用已打开的弹窗就地更新 model（骨架只建一次，内容区增量重绘），
        // 避免 remove + 重建让入场动画重播、弹窗看起来闪烁（如懒加载工具就绪后的刷新）
        const card =
            existingCard && existingCard.isConnected ? existingCard : document.createElement('skill-detail-card');
        if (card !== existingCard) {
            card.id = 'detail-overlay';
            card.dataset.theme = this.dataset.theme || document.documentElement.dataset.theme || 'light';
        }
        card.model = {
            id: detail.id,
            name: detail.name || detail.id,
            subtitleHtml: pluginManagedHtml || undefined,
            closeLabel: this._t('renderer.skill.detail.close'),
            description: opts.isInstalled ? this._installedSkillDescription(detail) : detail.description,
            descriptionLabel: this._t('renderer.skill.detail.descLabel'),
            // 技能正文可能来自 skillhub 等第三方源：marked 默认放行原始 HTML，
            // 渲染后剥掉可执行能力，良性标签保持原样显示。
            bodyHtml: detail.body ? neutralizeMarkdownHtml(marked.parse(detail.body)) : undefined,
            bodyLabel: this._t('renderer.skill.detail.contentLabel'),
            metadata: metaItems,
            metadataLabel: this._t('renderer.skill.detail.metadataLabel'),
            headerExtraHtml: `${opts.isBuiltin ? headerAttribution : ''}${statsPills}`,
            extraSectionsHtml: `${resourceHtml}${toolsHtml}${loadingToolsHtml}`,
            actions
        };
        if (card !== existingCard) {
            card.addEventListener('skill-detail-action', (event) => {
                const action = event.detail;
                this._removeDetailModal();
                if (action.id === 'delete') this.deleteSkill(detail.id);
                if (action.id === 'install' && action.data)
                    this.installFromRegistry(action.data, detail.id, detail.name);
            });

            this.shadowRoot.appendChild(card);
        }
        return card;
    }

    _removeDetailModal() {
        this.shadowRoot.getElementById('detail-overlay')?.remove();
    }

    // ── Installed Panel: search / lazy-load / delete-all ──

    /* 本地搜索只影响结果列表：只替换面板结果区，搜索框与已选托盘保持不动（重建会让托盘重播入场动画） */
    _searchInstalled() {
        this.installedState.page = 1;
        this._syncPanelBody('installed', { resetScroll: true });
    }

    _clearInstalledSearch() {
        if (!this.installedState.query.trim()) return;
        this.installedState.query = '';
        this.installedState.page = 1;
        this._resetPanelSearchInput('installed');
        this._syncPanelBody('installed', { resetScroll: true });
    }

    _searchBuiltin() {
        this.builtinState.page = 1;
        this._syncPanelBody('builtin', { resetScroll: true });
    }

    _clearBuiltinSearch() {
        if (!this.builtinState.query.trim()) return;
        this.builtinState.query = '';
        this.builtinState.page = 1;
        this._resetPanelSearchInput('builtin');
        this._syncPanelBody('builtin', { resetScroll: true });
    }

    _searchExternal() {
        this.externalState.page = 1;
        this._syncPanelBody('external', { resetScroll: true });
    }

    _clearExternalSearch() {
        if (!this.externalState.query.trim()) return;
        this.externalState.query = '';
        this.externalState.page = 1;
        this._resetPanelSearchInput('external');
        this._syncPanelBody('external', { resetScroll: true });
    }

    /* 局部更新不会重建输入框，清空搜索时需要手动同步控件里的输入值 */
    _resetPanelSearchInput(scope) {
        const input = this.shadowRoot?.querySelector(`.search-input[data-search-tab="${scope}"]`);
        if (input) input.value = '';
    }

    /* 结果区局部替换：淡出 → 按最新状态重绘 → 淡入，避免整块内容闪动。
       同一容器的连续调用只保留最后一次，防止淡出窗口内的旧内容被回写；
       renderHtml 返回 null 表示新内容没有结果区节点（loading / error / 空态），此时只能整页重建 */
    _swapResultArea(container, { renderHtml, afterApply, fade = true, resetScroll = false } = {}) {
        const pending = this._pendingSwaps.get(container);
        if (pending !== undefined) {
            clearTimeout(pending);
            this._pendingSwaps.delete(container);
        }
        const apply = () => {
            const html = renderHtml();
            if (html === null) {
                this.render();
                return false;
            }
            container.innerHTML = html;
            // 只有搜索条件变化才回到顶部：顶部刷新不该把用户正在看的位置顶走
            const panel = resetScroll ? container.closest('.tab-panel') : null;
            if (panel) panel.scrollTop = 0;
            if (afterApply) afterApply(container);
            return true;
        };
        if (!fade) {
            container.style.opacity = '';
            apply();
            return;
        }
        container.style.opacity = '0';
        const timer = setTimeout(() => {
            this._pendingSwaps.delete(container);
            const applied = apply();
            // 双 rAF 保证浏览器记录到 opacity:0 的起始帧，过渡才会生效
            requestAnimationFrame(() => requestAnimationFrame(() => (container.style.opacity = applied ? '1' : '')));
        }, 120);
        this._pendingSwaps.set(container, timer);
    }

    /* 卸载时丢弃在途的结果区替换：否则定时器会继续操作已脱离文档的节点 */
    _cancelPendingSwaps() {
        this._pendingSwaps.forEach((timer) => clearTimeout(timer));
        this._pendingSwaps.clear();
    }

    /* 面板整体 HTML（按 scope 取对应渲染函数） */
    _renderPanelHtml(scope) {
        if (scope === 'installed') return this._renderInstalledPanel();
        if (scope === 'external') return this._renderExternalPanel();
        return this._renderBuiltinPanel();
    }

    /* 只替换 installed / external / builtin 面板的结果区（.panel-body），搜索框与已选托盘保持不动 */
    _syncPanelBody(scope, { fade = true, resetScroll = false } = {}) {
        const panel = this.shadowRoot?.querySelector(`#panel-${scope}`);
        if (!panel) return;
        const body = panel.querySelector('.panel-body');
        // 当前面板处于 loading / error / 空态：没有结果区节点，只能整页重建
        if (!body) {
            this.render();
            return;
        }
        this._swapResultArea(body, {
            fade,
            resetScroll,
            renderHtml: () => {
                const tmp = document.createElement('div');
                tmp.innerHTML = this._renderPanelHtml(scope);
                const nextBody = tmp.querySelector('.panel-body');
                // 新内容本身没有结果区（0 个技能 / 出错）：同样只能整页重建
                return nextBody ? nextBody.innerHTML : null;
            },
            afterApply: (el) => {
                this._bindSkillCardEvents(el);
                this._bindScrollObservers();
            }
        });
    }

    _loadMoreExternal() {
        const state = this.externalState;
        const q = state.query.trim().toLowerCase();
        const filtered = q
            ? this.externalSkills.filter(
                  (s) =>
                      (s.name || '').toLowerCase().includes(q) ||
                      (s.id || '').toLowerCase().includes(q) ||
                      (s.description || '').toLowerCase().includes(q) ||
                      (s.skillDir || '').toLowerCase().includes(q)
              )
            : this.externalSkills;
        const visible = filtered.slice(0, state.page * state.pageSize);
        if (visible.length >= filtered.length) {
            const sentinel = this.shadowRoot.querySelector(`.scroll-sentinel[data-tab="external"]`);
            if (sentinel) sentinel.remove();
            return;
        }
        state.page++;
        this.render();
    }

    _loadMoreInstalled() {
        const state = this.installedState;
        const q = state.query.trim().toLowerCase();
        const filtered = q
            ? this.skills.filter(
                  (s) =>
                      (s.name || '').toLowerCase().includes(q) ||
                      (s.id || '').toLowerCase().includes(q) ||
                      (s.description || '').toLowerCase().includes(q)
              )
            : this.skills;
        const visible = filtered.slice(0, state.page * state.pageSize);
        if (visible.length >= filtered.length) {
            // 已全部加载
            const sentinel = this.shadowRoot.querySelector(`.scroll-sentinel[data-tab="installed"]`);
            if (sentinel) sentinel.remove();
            return;
        }
        state.page++;
        this.render();
    }

    _renderDeleteProgressDialog() {
        const ds = this.deleteState;
        if (!ds.active) return '';
        const pct = ds.total > 0 ? Math.round((ds.deleted / ds.total) * 100) : 0;
        return `
            <div style="background:#fff;border-radius:16px;width:420px;max-width:92vw;
                box-shadow:0 24px 80px rgba(0,0,0,0.18),0 0 1px rgba(0,0,0,0.1);
                animation:od-modal-scale-in 0.25s cubic-bezier(0.23,1,0.32,1);overflow:hidden;">
                <div style="display:flex;align-items:center;gap:12px;padding:16px 24px;background:#EBF1FB;border-bottom:1px solid rgba(0,0,0,0.06);">
                    <div style="width:36px;height:36px;border-radius:10px;flex-shrink:0;display:flex;align-items:center;justify-content:center;background:#4267B2;">
                        <i class="fa-solid fa-trash-can" style="color:#fff;font-size:16px;"></i>
                    </div>
                    <div style="flex:1;">
                        <div style="font-size:15px;font-weight:700;color:#1d1d1f;">${this._t('renderer.skill.delete.deleting')}</div>
                    </div>
                </div>
                <div style="padding:16px 24px;">
                    <div style="width:100%;height:6px;background:#F0F0F0;border-radius:3px;overflow:hidden;margin-bottom:10px;">
                        <div style="height:100%;background:linear-gradient(90deg,#DF4436,#F09090);border-radius:3px;transition:width 0.3s ease;width:${pct}%;"></div>
                    </div>
                    <div style="font-size:13px;color:#555;text-align:center;">${this._t('renderer.skill.delete.progress', { done: ds.deleted, total: ds.total })}${ds.failed > 0 ? this._t('renderer.skill.delete.progressFailed', { count: ds.failed }) : ''}</div>
                </div>
            </div>`;
    }

    _updateDeleteProgress() {
        // 直接在 document.body 上操作，避免 shadow DOM z-index 隔离问题
        let overlay = document.getElementById('delete-progress-overlay');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'delete-progress-overlay';
            overlay.style.cssText =
                'display:none;position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,0.3);' +
                'align-items:center;justify-content:center;backdrop-filter:blur(6px);';
            document.body.appendChild(overlay);
        }
        const html = this._renderDeleteProgressDialog();
        if (this.deleteState.active && html) {
            overlay.innerHTML = html;
            overlay.style.display = 'flex';
        } else {
            overlay.style.display = 'none';
            if (!this.deleteState.active) {
                setTimeout(() => overlay.remove(), 300);
            }
        }
    }

    // ── Batch Import ──

    _renderBatchImportDialog() {
        const bi = this.batchImport;
        if (!bi.active) return '';

        return `
            <div class="batch-import-dialog">
                <div class="batch-import-header">
                    <div class="bi-icon" style="background:#EFF6FF;color:#2563EB;">📥</div>
                    <div>
                        <div class="bi-title">${this._t('renderer.skill.batch.title')}</div>
                        <div class="bi-subtitle">${escapeHtml(bi.directory || '')}</div>
                    </div>
                </div>
                <div class="batch-import-body">${this._renderBatchImportBody()}</div>
                ${this._renderBatchImportFooter()}
            </div>`;
    }

    _renderBatchImportBody() {
        const bi = this.batchImport;
        const progressPct = bi.scanTotal > 0 ? Math.round((bi.scanScanned / bi.scanTotal) * 100) : 0;

        if (bi.phase === 'scanning') {
            return `
                <div class="bi-progress-section">
                    <div class="bi-progress-bar">
                        <div class="bi-progress-fill${bi.scanTotal === 0 ? ' indeterminate' : ''}" style="${bi.scanTotal > 0 ? `width:${progressPct}%` : ''}"></div>
                    </div>
                    <div class="bi-progress-text">
                        <span>${this._t('renderer.skill.batch.scanning')}</span>
                        <span class="bi-progress-count">${this._t('renderer.skill.batch.scanFound', { count: bi.scanFound })}</span>
                    </div>
                    ${bi.scanTotal > 0 ? `<div class="bi-progress-text"><span></span><span class="bi-progress-pct">${progressPct}%</span></div>` : ''}
                </div>`;
        }
        if (bi.phase === 'results') {
            let listHtml;
            if (bi.skills.length === 0) {
                listHtml = `<div class="bi-empty-hint">${this._t('renderer.skill.batch.empty')}</div>`;
            } else {
                listHtml = `
                    <div class="bi-skill-list">${bi.skills
                        .map(
                            (s) => `
                        <div class="bi-skill-item">
                            <span class="bi-skill-type ${s.type}">${s.type === 'directory' ? '📁' : '📦'}</span>
                            <span class="bi-skill-name">${escapeHtml(s.name)}</span>
                            <span class="bi-skill-path" title="${escapeHtml(s.path)}">${escapeHtml(s.path)}</span>
                        </div>`
                        )
                        .join('')}
                    </div>`;
            }
            return `
                <div class="bi-progress-section">
                    <div class="bi-progress-text">
                        <span>${this._t('renderer.skill.batch.scanDone')}</span>
                        <span class="bi-progress-count">${this._t('renderer.skill.batch.scanTotal', { count: bi.scanFound })}</span>
                    </div>
                </div>
                ${listHtml}`;
        }
        if (bi.phase === 'importing') {
            const pendingItems = bi.skills.slice(bi.importIndex).map((s) => {
                return `<div class="bi-import-item">
                    <span class="bi-import-status pending">○</span>
                    <span>${escapeHtml(s.name)}</span>
                </div>`;
            });
            const importPct = bi.importTotal > 0 ? Math.round((bi.importIndex / bi.importTotal) * 100) : 0;
            return `
                <div class="bi-progress-section">
                    <div class="bi-progress-bar">
                        <div class="bi-progress-fill" style="width:${importPct}%"></div>
                    </div>
                    <div class="bi-progress-text">
                        <span>${this._t('renderer.skill.batch.importing')}</span>
                        <span class="bi-progress-count">${this._t('renderer.skill.batch.importProgress', { index: bi.importIndex, total: bi.importTotal })}${bi.importFailed > 0 ? this._t('renderer.skill.batch.importProgressFailed', { count: bi.importFailed }) : ''}</span>
                    </div>
                </div>
                ${pendingItems.length > 0 ? `<div class="bi-import-pending">${pendingItems.join('')}</div>` : ''}`;
        }
        if (bi.phase === 'complete') {
            let failedHtml = '';
            if (bi.importFailed > 0) {
                const failedItems = bi.importErrors.map((e) => {
                    const skill = bi.skills[e.index];
                    return `<div class="bi-import-item">
                        <span class="bi-import-status fail">✕</span>
                        <span>${escapeHtml(skill?.name || '?')}</span>
                        <span style="color:#E06060;font-size:11px;flex:1;text-align:right;">${escapeHtml(e.message || this._t('renderer.skill.common.unknownError'))}</span>
                    </div>`;
                });
                // 如果有 skill 失败了但没记录到 importErrors（通过 catch 的），也要显示
                failedHtml = `
                    <div class="bi-progress-text" style="margin-top:12px;color:#E06060;">${this._t('renderer.skill.batch.failures')}</div>
                    <div class="bi-import-pending" style="max-height:180px;">${failedItems.join('')}</div>`;
            }
            return `
                <div class="bi-progress-section">
                    <div class="bi-progress-text">
                        <span>${this._t('renderer.skill.batch.importDone')}</span>
                        <span class="bi-progress-count" style="color:${bi.importFailed > 0 ? '#E06060' : '#4CAF6E'}">
                            ${this._t('renderer.skill.batch.importDoneSummary', { success: bi.importSuccess })}${bi.importFailed > 0 ? this._t('renderer.skill.batch.failedSuffix', { count: bi.importFailed }) : ''}
                        </span>
                    </div>
                </div>
                ${failedHtml}`;
        }
        return '';
    }

    _renderBatchImportFooter() {
        const bi = this.batchImport;
        if (bi.phase === 'scanning') {
            return `<div class="batch-import-footer">
                <button type="button" class="btn btn-cancel" id="bi-cancel-btn">${this._t('renderer.skill.common.cancel')}</button>
            </div>`;
        }
        if (bi.phase === 'results') {
            return `<div class="batch-import-footer">
                <button type="button" class="btn btn-cancel" id="bi-cancel-btn">${this._t('renderer.skill.common.cancel')}</button>
                ${bi.skills.length > 0 ? `<button type="button" class="btn btn-primary" id="bi-confirm-btn">${this._t('renderer.skill.batch.confirmImport', { count: bi.skills.length })}</button>` : ''}
            </div>`;
        }
        if (bi.phase === 'importing') {
            return `<div class="batch-import-footer">
                <button type="button" class="btn btn-cancel" id="bi-stop-btn">${this._t('renderer.skill.batch.stop')}</button>
            </div>`;
        }
        if (bi.phase === 'complete') {
            return `<div class="batch-import-footer">
                <button type="button" class="btn btn-primary" id="bi-done-btn">${this._t('renderer.skill.common.done')}</button>
            </div>`;
        }
        return '';
    }

    _openBatchImportModal() {
        this.batchImport.active = true;
        const overlay = this.shadowRoot.getElementById('batch-import-overlay');
        if (overlay) {
            overlay.innerHTML = this._renderBatchImportDialog();
            overlay.classList.add('visible');
            // 新对话框重置事件委托标记
            overlay._biDelegated = false;
        }
        this._bindBatchImportEvents();

        // Esc 键关闭
        this._batchImportEscHandler = (e) => {
            if (e.key === 'Escape' && this.batchImport.active) {
                if (this.batchImport.phase === 'scanning' || this.batchImport.phase === 'results') {
                    this._closeBatchImportModal();
                }
            }
        };
        document.addEventListener('keydown', this._batchImportEscHandler);
    }

    _closeBatchImportModal() {
        // 取消 stream 订阅
        if (this.batchImport.streamSub) {
            this.batchImport.streamSub();
            this.batchImport.streamSub = null;
        }
        this.batchImport.active = false;
        const overlay = this.shadowRoot.getElementById('batch-import-overlay');
        if (overlay) overlay.classList.remove('visible');
        if (this._batchImportEscHandler) {
            document.removeEventListener('keydown', this._batchImportEscHandler);
            this._batchImportEscHandler = null;
        }
    }

    // ── Meta Import Modal ──

    _renderMetaImportDialog() {
        const mi = this.metaImport;
        if (!mi.active) return '';

        if (mi.phase === 'importing') {
            return `
            <div class="batch-import-dialog">
                <div class="batch-import-header">
                    <div class="bi-icon" style="background:#EFF6FF;color:#2563EB;">📥</div>
                    <div>
                        <div class="bi-title">${this._t('renderer.skill.metaImport.title')}</div>
                        <div class="bi-subtitle">${escapeHtml(mi.zipPath || '')}</div>
                    </div>
                </div>
                <div class="batch-import-body">
                    <div class="bi-progress-section">
                        <div class="bi-progress-bar">
                            <div class="bi-progress-fill indeterminate"></div>
                        </div>
                        <div class="bi-progress-text">
                            <span>${this._t('renderer.skill.metaImport.importing')}</span>
                        </div>
                    </div>
                </div>
            </div>`;
        }

        if (mi.phase === 'complete') {
            const r = mi.result;
            if (!r) return '';

            let detailsHtml = '';
            if (r.details && r.details.length > 0) {
                detailsHtml = `
                    <div class="bi-skill-list" style="max-height:240px;">
                        ${r.details
                            .map(
                                (d) => `
                            <div class="bi-skill-item">
                                <span class="bi-skill-type" style="background:${d.status === 'success' ? '#EBF9EE' : d.status === 'skipped' ? '#FFF8E6' : '#FDEBEB'};color:${d.status === 'success' ? '#4CAF6E' : d.status === 'skipped' ? '#E8935A' : '#E06060'};">${d.status === 'success' ? '✓' : d.status === 'skipped' ? '⊘' : '✕'}</span>
                                <span class="bi-skill-name">${escapeHtml(d.skillName)}</span>
                                <span class="bi-skill-path" style="color:${d.status === 'success' ? '#4CAF6E' : '#999'};">${escapeHtml(d.message)}</span>
                            </div>`
                            )
                            .join('')}
                    </div>`;
            }

            const hasError = r.error && !r.success;
            return `
            <div class="batch-import-dialog">
                <div class="batch-import-header">
                    <div class="bi-icon" style="background:${hasError ? '#FDEBEB' : '#EBF9EE'};color:${hasError ? '#E06060' : '#4CAF6E'};">${hasError ? '❌' : '✅'}</div>
                    <div>
                        <div class="bi-title">${this._t(hasError ? 'renderer.skill.metaImport.failed.title' : 'renderer.skill.metaImport.done.title')}</div>
                        <div class="bi-subtitle">${escapeHtml(mi.zipPath || '')}</div>
                    </div>
                </div>
                <div class="batch-import-body">
                    <div class="bi-progress-section">
                        <div class="bi-progress-text">
                            <span>${hasError ? escapeHtml(r.error) : ''}</span>
                            <span class="bi-progress-count" style="color:${hasError ? '#E06060' : '#4CAF6E'}">
                                ${this._t('renderer.skill.metaImport.doneSummary', { success: r.successCount || 0 })}${r.failedCount > 0 ? this._t('renderer.skill.metaImport.failedSuffix', { count: r.failedCount }) : ''}${r.skippedCount > 0 ? this._t('renderer.skill.metaImport.skippedSuffix', { count: r.skippedCount }) : ''}
                            </span>
                        </div>
                    </div>
                    ${detailsHtml}
                </div>
                <div class="batch-import-footer">
                    <button type="button" class="btn btn-primary" id="mi-done-btn">${this._t('renderer.skill.common.done')}</button>
                </div>
            </div>`;
        }

        return '';
    }

    _openMetaImportModal(zipPath) {
        this.metaImport.active = true;
        this.metaImport.phase = 'importing';
        this.metaImport.zipPath = zipPath;
        this.metaImport.result = null;
        const overlay = this.shadowRoot.getElementById('meta-import-overlay');
        if (overlay) {
            overlay.innerHTML = this._renderMetaImportDialog();
            overlay.classList.add('visible');
            overlay._miDelegated = false;
        }
        this._bindMetaImportEvents();
    }

    _closeMetaImportModal() {
        const wasComplete = this.metaImport.phase === 'complete';
        this.metaImport.active = false;
        const overlay = this.shadowRoot.getElementById('meta-import-overlay');
        if (overlay) overlay.classList.remove('visible');
        // 导入完成后刷新分析面板
        if (wasComplete) {
            this._loadExistingMetadatas();
        }
    }

    _updateMetaImportModal() {
        const overlay = this.shadowRoot.getElementById('meta-import-overlay');
        if (!overlay || !this.metaImport.active) return;
        overlay.innerHTML = this._renderMetaImportDialog();
        overlay.classList.add('visible');
        overlay._miDelegated = false;
        this._bindMetaImportEvents();
    }

    _bindMetaImportEvents() {
        const overlay = this.shadowRoot.getElementById('meta-import-overlay');
        if (!overlay) return;

        if (overlay._miDelegated) return;
        overlay._miDelegated = true;

        bindOverlayDismiss(overlay, () => {
            if (this.metaImport.phase === 'complete') {
                this._closeMetaImportModal();
            }
        });

        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) return;
            const btn = e.target.closest('button');
            if (!btn) return;
            const id = btn.id;
            if (id === 'mi-done-btn') this._closeMetaImportModal();
        });
    }

    _updateBatchImportModal() {
        const overlay = this.shadowRoot.getElementById('batch-import-overlay');
        if (!overlay || !this.batchImport.active) return;
        // 仅替换 body/footer 的内容，不触碰 dialog 本身，避免动画重新触发
        const body = overlay.querySelector('.batch-import-body');
        if (body) body.innerHTML = this._renderBatchImportBody();
        const existingFooter = overlay.querySelector('.batch-import-footer');
        const newFooterHtml = this._renderBatchImportFooter();
        if (existingFooter) {
            if (newFooterHtml) {
                existingFooter.innerHTML = newFooterHtml
                    .replace('<div class="batch-import-footer">', '')
                    .replace('</div>', '');
            } else {
                existingFooter.remove();
            }
        } else if (newFooterHtml) {
            const dialog = overlay.querySelector('.batch-import-dialog');
            if (dialog) dialog.insertAdjacentHTML('beforeend', newFooterHtml);
        }
        this._bindBatchImportEvents();
    }

    _bindBatchImportEvents() {
        const overlay = this.shadowRoot.getElementById('batch-import-overlay');
        if (!overlay) return;

        // 事件委托：只在 dialog 上绑定一次，通过 e.target 判断点击了哪个按钮
        if (!overlay._biDelegated) {
            overlay._biDelegated = true;
            bindOverlayDismiss(overlay, () => {
                // 蒙层点击
                if (this.batchImport.phase === 'scanning' || this.batchImport.phase === 'results') {
                    this._closeBatchImportModal();
                }
            });
            overlay.addEventListener('click', (e) => {
                if (e.target === overlay) return;
                // 按钮点击
                const btn = e.target.closest('button');
                if (!btn) return;
                const id = btn.id;
                if (id === 'bi-cancel-btn') this._closeBatchImportModal();
                else if (id === 'bi-done-btn') this._closeBatchImportModal();
                else if (id === 'bi-confirm-btn') this._confirmBatchImport();
                else if (id === 'bi-stop-btn') {
                    this.batchImport.phase = 'complete';
                    this._updateBatchImportModal();
                    if (this.batchImport.importSuccess > 0) this.loadSkills();
                }
            });
        }
    }

    async _startBatchImport(dirPath) {
        // 重置状态
        this.batchImport = {
            active: true,
            phase: 'scanning',
            directory: dirPath,
            scanTotal: 0,
            scanScanned: 0,
            scanFound: 0,
            skills: [],
            importIndex: 0,
            importTotal: 0,
            importSuccess: 0,
            importFailed: 0,
            importErrors: [],
            streamSub: null
        };

        this._openBatchImportModal();
        await this._startBatchImportScan(dirPath);
    }

    async _startBatchImportScan(dirPath) {
        const api = getSkillsAPI();
        if (!api?.scanDirectoryForSkills) {
            this.batchImport.phase = 'results';
            this._updateBatchImportModal();
            return;
        }

        // 使用 streamCall 进行流式扫描
        try {
            await api.scanDirectoryForSkills(dirPath, (chunk) => {
                if (!this.batchImport.active) return;
                if (chunk.type === 'error') {
                    this.batchImport.phase = 'results';
                    this._updateBatchImportModal();
                    this._notify(
                        'error',
                        this._t('renderer.skill.error.searchFailed'),
                        chunk.message || this._t('renderer.skill.common.unknownError')
                    );
                    return;
                }
                if (chunk.type === 'scanStart') {
                    this.batchImport.scanTotal = chunk.total;
                }
                if (chunk.type === 'progress') {
                    this.batchImport.scanScanned = chunk.scanned;
                    this.batchImport.scanFound = chunk.found;
                    this._updateBatchImportModal();
                }
                if (chunk.type === 'complete') {
                    this.batchImport.scanScanned = chunk.scanned;
                    this.batchImport.scanFound = chunk.found;
                    this.batchImport.skills = chunk.skills || [];
                    this.batchImport.phase = 'results';
                    this._updateBatchImportModal();
                }
            });
        } catch (e) {
            if (!this.batchImport.active) return;
            this.batchImport.phase = 'results';
            this._updateBatchImportModal();
            this._notify(
                'error',
                this._t('renderer.skill.error.searchFailed'),
                e?.message || this._t('renderer.skill.common.unknownError')
            );
        }
    }

    async _confirmBatchImport() {
        const skills = this.batchImport.skills;
        if (skills.length === 0) return;

        this.batchImport.phase = 'importing';
        this.batchImport.importTotal = skills.length;
        this.batchImport.importIndex = 0;
        this.batchImport.importSuccess = 0;
        this.batchImport.importFailed = 0;
        this.batchImport.importErrors = [];
        this._updateBatchImportModal();

        const api = getSkillsAPI();
        if (!api?.batchImportSkills) return;

        try {
            await api.batchImportSkills(skills, (chunk) => {
                if (!this.batchImport.active) return;
                if (chunk.type === 'progress') {
                    this.batchImport.importIndex = chunk.index;
                    this.batchImport.importSuccess = chunk.success;
                    this.batchImport.importFailed = chunk.failed;
                    this._updateBatchImportModal();
                }
                if (chunk.type === 'complete') {
                    this.batchImport.importIndex = chunk.total;
                    this.batchImport.importSuccess = chunk.success;
                    this.batchImport.importFailed = chunk.failed;
                    if (chunk.errors) {
                        this.batchImport.importErrors = chunk.errors.map((e) => ({
                            index: e.index,
                            message: e.error
                        }));
                    }
                    this.batchImport.phase = 'complete';
                    this._updateBatchImportModal();
                }
            });
        } catch (e) {
            if (!this.batchImport.active) return;
            this.batchImport.importFailed = skills.length - this.batchImport.importSuccess;
            this.batchImport.phase = 'complete';
            this._updateBatchImportModal();
        }

        // 刷新技能列表（只刷新一次）
        if (this.batchImport.importSuccess > 0) {
            await this.loadSkills();
        }
    }

    _updateDropdown() {
        const el = this.shadowRoot.querySelector('.add-dropdown');
        if (el) el.classList.toggle('visible', this.showAddDropdown);
    }

    _getSkillInitial(name) {
        return getSkillInitial(name || '');
    }

    _getSkillPastel(name) {
        return getSkillPastel(name || '');
    }

    _getSkillColor(name) {
        return this._getSkillPastel(name).bg;
    }

    _renderRegistryCards(results, tabId) {
        return results
            .map((s) => {
                const isInstalling = this.installingRegistryIds.has(s.id);
                const downloadsStr = formatDownloads(s.downloads);
                const color = this._getSkillPastel(s.name || s.id);
                return `
            <div class="skill-card" data-skill-id="${escapeHtml(s.id)}" data-skill-name="${escapeHtml(s.name)}" data-registry-tab="${tabId}">
              <div class="card-header">
                <div class="card-icon" style="background:${color.bg};color:${color.text}">${this._getSkillInitial(s.name || s.id)}</div>
                <div class="card-info">
                  <div class="card-title">${escapeHtml(s.name || s.id)}</div>
                  ${s.author ? `<div class="card-author">@${escapeHtml(s.author)}</div>` : ''}
                  ${isInstalling ? '<div class="progress-bar-wrap"><div class="progress-bar-indeterminate"></div></div>' : ''}
                </div>
              </div>
              ${s.description ? `<div class="card-desc">${escapeHtml(s.description)}</div>` : ''}
              <div class="card-footer">
                <div class="card-meta">
                  ${s.stars ? `<span class="tag-pill tag-star">★ ${s.stars}</span>` : ''}
                  ${downloadsStr ? `<span class="tag-pill tag-download">↓ ${downloadsStr}</span>` : ''}
                  ${s.score ? `<span class="tag-pill tag-score">${this._t('renderer.skill.analyze.matchScore', { score: typeof s.score === 'number' ? s.score.toFixed(2) : s.score })}</span>` : ''}
                </div>
                <button type="button" class="install-btn ${isInstalling ? 'installing' : ''}"
                  data-install-url="${escapeHtml(s.installUrl || '')}"
                  ${!s.canInstall || isInstalling ? 'disabled' : ''}>
                  ${isInstalling ? '<span class="installing-dots"><span>.</span><span>.</span><span>.</span></span> ' + this._t('renderer.skill.common.installing') : s.canInstall ? this._t('renderer.skill.common.install') : this._t('renderer.skill.tag.unavailable')}
                </button>
              </div>
            </div>`;
            })
            .join('');
    }

    _registryCountText(tabId, state) {
        if (state.searching || state.message?.isError) return '';
        const text = state.message?.text || '';
        if (!['matrix', 'modelscope', 'skillhub', 'clawhub'].includes(tabId)) return text;
        const range = /^显示 (\d+) \/ (\d+) 个结果$/.exec(text);
        if (range) return this._t('renderer.skill.search.resultCount', { count: range[1], total: range[2] });
        const total = /^共 (\d+) 个(?:搜索)?结果$/.exec(text);
        if (total) return this._t('renderer.skill.search.totalResults', { count: total[1] });
        const empty = /^未找到匹配"([\s\S]*)"的技能$/.exec(text);
        return empty ? this._t('renderer.skill.search.noResultsFor', { query: empty[1] }) : text;
    }

    _renderRegistryPanel(tabId) {
        const state = this.registryStates[tabId];
        if (!state) return '';
        const tabInfo = REGISTRY_TABS.find((t) => t.id === tabId);
        const countText = this._registryCountText(tabId, state);
        const countHtml = this._registryCountHtml(state, countText);
        const countTitle = countText ? ` title="${escapeHtml(countText)}"` : '';

        return `
        <div class="registry-panel">
          <div class="search-bar">
            <div class="search-input-wrap ${countHtml ? 'has-count' : ''}">
              <input type="text" class="search-input" data-search-tab="${tabId}"
                placeholder="${this._t('renderer.skill.search.placeholder', { label: tabInfo?.label || '' })}"
                value="${escapeHtml(state.query)}" ${state.searching ? 'disabled' : ''} />
              ${countHtml ? `<span class="search-count ${state.searching ? 'is-busy' : ''}"${countTitle}>${countHtml}</span>` : ''}
              <button type="button" class="search-clear" data-clear-tab="${tabId}" title="${this._t('renderer.skill.common.clearSearch')}">×</button>
            </div>
            <button type="button" class="search-btn" data-search-btn="${tabId}" ${state.searching ? 'disabled' : ''}>
              ${state.searching ? this._t('renderer.skill.search.searching') : this._t('renderer.skill.common.search')}
            </button>
          </div>
          <div class="registry-body">${this._renderRegistryBody(tabId)}</div>
        </div>`;
    }

    /* 搜索框右端的结果计数：搜索中就地显示转圈提示，避免整块内容区被 loading 取代 */
    _registryCountHtml(state, countText) {
        if (state.searching) {
            return `<span class="mini-spinner"></span>${this._t('renderer.skill.search.refreshing')}`;
        }
        // 非错误提示（注册源常用来回传「显示 x / y 个结果」）内嵌到搜索框右端，不再单独占一行
        return escapeHtml(countText);
    }

    /* registry 面板搜索结果区（信息条 + 结果列表）；单独成函数以便搜索完成后局部替换 */
    _renderRegistryBody(tabId) {
        const state = this.registryStates[tabId];
        if (!state) return '';
        const tabInfo = REGISTRY_TABS.find((t) => t.id === tabId);
        const isDefaultView = state.hasSearched && state.results.length > 0 && !state.query.trim();
        const hasError = Boolean(state.message?.isError);
        const hasResults = state.results.length > 0;

        // 已有结果时的加载更多失败：错误横幅独立一行（不遮盖结果），避免被输入框宽度截断
        const errHtml =
            hasError && hasResults ? `<div class="registry-msg error">${escapeHtml(state.message.text)}</div>` : '';

        // 构建筛选滑块 HTML（仅当 registry 声明了 filters 时）
        const tabFilters = tabInfo?.filters;
        let filterHtml = '';
        if (tabFilters && tabFilters.length > 0) {
            filterHtml = tabFilters
                .map((f) => {
                    const isActive = state.activeFilter === f.categoryValue;
                    return `<div class="registry-filter-seg" data-filter-tab="${tabId}">
                    <button type="button" class="registry-filter-item ${!isActive ? 'active' : ''}" data-filter-value="">${escapeHtml(f.labelOff)}</button>
                    <button type="button" class="registry-filter-item ${isActive ? 'active' : ''}" data-filter-value="${escapeHtml(f.categoryValue)}">${escapeHtml(f.labelOn)}</button>
                </div>`;
                })
                .join('');
        }

        const infoBarHtml = errHtml || filterHtml ? `<div class="registry-info-bar">${errHtml}${filterHtml}</div>` : '';

        let contentHtml = '';
        if (hasError && !hasResults && !state.searching) {
            // 搜索失败（含断网）且没有可展示的结果：内容区醒目错误态，而不是「未找到匹配的技能」空态
            contentHtml = this._renderRegistryErrorState(tabId);
        } else if (state.searching && state.results.length === 0) {
            contentHtml = `<div class="loading-state"><div class="loading-spinner"></div><span>${this._t('renderer.skill.search.searching')}</span></div>`;
        } else if (state.hasSearched && state.results.length > 0) {
            if (isDefaultView) {
                const slogan = this._t(tabInfo?.sloganKey || DEFAULT_SLOGAN_KEY);
                contentHtml = `<div class="hero-title">${escapeHtml(slogan)}</div>`;
            }
            contentHtml += `<div class="skills-grid">${this._renderRegistryCards(state.results, tabId)}</div>`;
            if (state.hasMore) {
                contentHtml += `<div class="loading-more" id="loading-more-${tabId}" style="${state.loadingMore ? '' : 'display:none'}"><div class="loading-spinner" style="margin:0 auto 8px;width:20px;height:20px;"></div>${this._t('renderer.skill.common.loadingMore')}</div>`;
            }
            contentHtml += `<div class="scroll-sentinel" data-tab="${tabId}"></div>`;
        } else if (state.hasSearched) {
            contentHtml = `<div class="empty-state"><div class="empty-icon">🔍</div><div class="empty-title">${this._t('renderer.skill.empty.noMatch')}</div><div class="empty-hint">${this._t('renderer.skill.empty.noMatchTry')}</div></div>`;
        } else {
            contentHtml = `<div class="loading-state"><div class="loading-spinner"></div><span>${this._t('renderer.skill.common.loading')}</span></div>`;
        }

        return `${infoBarHtml}${contentHtml}`;
    }

    /* 搜索失败且无结果可展示时的内容区醒目错误态：按错误归类给本地化标题与建议，
       原始明细（如 getaddrinfo ENOTFOUND…）以小字附在下方，并提供重试入口 */
    _renderRegistryErrorState(tabId) {
        const state = this.registryStates[tabId];
        const raw = String(state?.message?.text || '');
        const kind = classifyErrorText(raw);
        const title =
            kind === 'network'
                ? this._t('renderer.skill.error.networkTitle')
                : kind === 'timeout'
                  ? this._t('renderer.skill.error.searchTimeout')
                  : this._t('renderer.skill.error.searchFailed');
        const icon = kind === 'generic' ? '⚠️' : '📡';
        const hint =
            kind === 'network'
                ? `<div class="empty-hint">${escapeHtml(this._t('renderer.skill.error.networkHint'))}</div>`
                : '';
        const detail = raw && raw !== title ? `<div class="error-detail">${escapeHtml(raw)}</div>` : '';
        return `<div class="empty-state registry-error-state">
            <div class="empty-icon">${icon}</div>
            <div class="empty-title">${escapeHtml(title)}</div>
            ${hint}
            ${detail}
            <button type="button" class="error-retry-btn" data-retry-tab="${escapeHtml(tabId)}">${escapeHtml(this._t('renderer.skill.error.retry'))}</button>
        </div>`;
    }

    /* 错误态重试按钮：结果区局部替换后需要重新绑定（与筛选滑块同理） */
    _bindRegistryErrorEvents(root = this.shadowRoot) {
        root.querySelectorAll('.error-retry-btn[data-retry-tab]').forEach((el) => {
            if (el._retryBound) return;
            el._retryBound = true;
            el.addEventListener('click', () => {
                const tabId = el.getAttribute('data-retry-tab');
                if (tabId) this.searchRegistry(tabId);
            });
        });
    }

    /* 搜索进行中/结束的局部状态同步：只动搜索框、按钮与计数，整块 body 保持旧内容不闪 */
    _syncRegistrySearchState(tabId) {
        const state = this.registryStates[tabId];
        const panel = this.shadowRoot?.querySelector(`#panel-${tabId}`);
        if (!state || !panel) return;
        const input = panel.querySelector(`.search-input[data-search-tab="${tabId}"]`);
        if (input) input.disabled = state.searching;
        const btn = panel.querySelector(`.search-btn[data-search-btn="${tabId}"]`);
        if (btn) {
            btn.disabled = state.searching;
            btn.textContent = state.searching
                ? this._t('renderer.skill.search.searching')
                : this._t('renderer.skill.common.search');
        }
        const wrap = panel.querySelector('.search-input-wrap');
        if (!wrap) return;
        const countText = this._registryCountText(tabId, state);
        const countHtml = this._registryCountHtml(state, countText);
        const countTitle = countText;
        const count = wrap.querySelector('.search-count');
        if (!countHtml) {
            count?.remove();
        } else if (count) {
            count.innerHTML = countHtml;
            count.classList.toggle('is-busy', state.searching);
            if (countTitle) count.setAttribute('title', countTitle);
            else count.removeAttribute('title');
        } else {
            const clearBtn = wrap.querySelector('.search-clear');
            if (clearBtn) {
                const titleAttr = countTitle ? ` title="${escapeHtml(countTitle)}"` : '';
                clearBtn.insertAdjacentHTML(
                    'beforebegin',
                    `<span class="search-count ${state.searching ? 'is-busy' : ''}"${titleAttr}>${countHtml}</span>`
                );
            }
        }
        wrap.classList.toggle('has-count', !!countHtml);
    }

    /* 搜索完成后局部替换结果区：先淡出旧结果再淡入新结果，避免整块内容闪一下 */
    _syncRegistryBody(tabId, { fade = false, resetScroll = false } = {}) {
        const panel = this.shadowRoot?.querySelector(`#panel-${tabId}`);
        const body = panel?.querySelector('.registry-body');
        if (!panel || !body) return;
        this._swapResultArea(body, {
            fade,
            resetScroll,
            renderHtml: () => this._renderRegistryBody(tabId),
            afterApply: (el) => {
                this._bindCardEvents(el);
                this._bindRegistryFilterEvents(el);
                this._bindRegistryErrorEvents(el);
                this._bindScrollObservers();
            }
        });
    }

    /* ⋯ 菜单项图标：24px 网格 · 2px 描边线性风格（OpenDesk 图标规范） */
    _batchMenuIcons() {
        return {
            pick: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>',
            clear: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="9" x2="15" y2="15"/><line x1="15" y1="9" x2="9" y2="15"/></svg>',
            enable: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/></svg>',
            disable:
                '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>',
            trash: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>'
        };
    }

    _batchCheckHtml(scope, skill, selection) {
        const checked = selection.has(skill.id);
        return `<label class="batch-check" title="${this._t('renderer.skill.batch.check')}">
                  <input type="checkbox" data-batch-check="${scope}" data-check-id="${escapeHtml(skill.id)}" ${checked ? 'checked' : ''}>
                  <span class="batch-box"><svg width="11" height="11" viewBox="0 0 12 12"><path d="M2.5 6.5l2.4 2.4L9.5 3.6" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
                </label>`;
    }

    /* ⋯ 菜单内容：批量选择（全选 / 选择搜索结果 / 取消全部选择）+ 批量执行（作用于已选，智能置灰） */
    _batchDropdownItemsHtml(scope) {
        const isBuiltin = scope === 'builtin';
        const t = this._t;
        const state = isBuiltin ? this.builtinState : this.installedState;
        const selection = state.selection;
        const filtered = this._getFilteredSkills(scope);
        const searching = state.query.trim().length > 0;
        const total = (isBuiltin ? this.builtinSkills : this.skills).length;
        const visNew = filtered.filter((s) => !selection.has(s.id)).length;
        const icons = this._batchMenuIcons();

        let pickItem;
        if (!searching) {
            pickItem =
                selection.size === total
                    ? {
                          act: '',
                          nm: t('renderer.skill.batch.menu.pickAll'),
                          hint: t('renderer.skill.batch.menu.pickAllHintDone', { count: total })
                      }
                    : {
                          act: 'pick-all',
                          nm: t('renderer.skill.batch.menu.pickAll'),
                          hint: selection.size
                              ? t('renderer.skill.batch.menu.pickAllHintProgress', {
                                    total,
                                    count: selection.size,
                                    remaining: total - selection.size
                                })
                              : t('renderer.skill.batch.menu.pickAllHintTotal', { count: total })
                      };
        } else if (!filtered.length) {
            pickItem = {
                act: '',
                nm: t('renderer.skill.batch.menu.pickVisible'),
                hint: t('renderer.skill.batch.menu.pickVisibleHintNone')
            };
        } else if (!visNew) {
            pickItem = {
                act: '',
                nm: t('renderer.skill.batch.menu.pickVisible'),
                hint: t('renderer.skill.batch.menu.pickVisibleHintDone', { count: filtered.length })
            };
        } else {
            pickItem = {
                act: 'pick-vis',
                nm: t('renderer.skill.batch.menu.pickVisible'),
                hint: t('renderer.skill.batch.menu.pickVisibleHintAdd', {
                    count: filtered.length,
                    added: visNew,
                    total: selection.size + visNew
                })
            };
        }

        const clearItem = selection.size
            ? `<button type="button" class="add-dropdown-item" data-batch-action="clear-sel" data-batch-scope="${scope}">
                 <span class="icon clear">${icons.clear}</span>
                 <span class="item-info"><span class="item-name">${t('renderer.skill.batch.menu.clear')}</span><span class="item-hint">${t('renderer.skill.batch.menu.clearHint', { count: selection.size })}</span></span>
               </button>`
            : '';

        const execItems = selection.size
            ? `
            <button type="button" class="add-dropdown-item ${this._batchBtnDis(scope, 'enable') ? 'dis' : ''}" data-batch-action="enable-sel" data-batch-scope="${scope}">
              <span class="icon enable">${icons.enable}</span>
              <span class="item-info"><span class="item-name">${t('renderer.skill.batch.menu.enable')}</span><span class="item-hint">${t('renderer.skill.batch.menu.enableHint', { count: selection.size })}</span></span>
            </button>
            <button type="button" class="add-dropdown-item ${this._batchBtnDis(scope, 'disable') ? 'dis' : ''}" data-batch-action="disable-sel" data-batch-scope="${scope}">
              <span class="icon disable">${icons.disable}</span>
              <span class="item-info"><span class="item-name">${t('renderer.skill.batch.menu.disable')}</span><span class="item-hint">${t('renderer.skill.batch.menu.disableHint', { count: selection.size })}</span></span>
            </button>${
                isBuiltin
                    ? ''
                    : `<button type="button" class="add-dropdown-item" data-batch-action="delete-sel" data-batch-scope="${scope}">
                        <span class="icon delete">${icons.trash}</span>
                        <span class="item-info"><span class="item-name" style="color:#DF4436;">${t('renderer.skill.batch.menu.delete')}</span><span class="item-hint">${t('renderer.skill.batch.menu.deleteHint', { count: selection.size })}</span></span>
                      </button>`
            }`
            : `<div class="batch-menu-empty">${t('renderer.skill.batch.menu.empty')}</div>`;

        return `
          <div class="add-dropdown-section">
            <div class="batch-menu-head">${t('renderer.skill.batch.menu.headPick')}</div>
            <button type="button" class="add-dropdown-item ${pickItem.act ? '' : 'dis'}" ${pickItem.act ? `data-batch-action="${pickItem.act}" data-batch-scope="${scope}"` : ''}>
              <span class="icon pick">${icons.pick}</span>
              <span class="item-info"><span class="item-name">${pickItem.nm}</span><span class="item-hint">${pickItem.hint}</span></span>
            </button>
            ${clearItem}
          </div>
          <div class="add-dropdown-section">
            <div class="batch-menu-head">${t('renderer.skill.batch.menu.headExec')}</div>
            ${execItems}
          </div>`;
    }

    /* installed / builtin 两个 tab 共用的批量搜索栏：搜索框 + ⋯（角标显示已选数） */
    _renderBatchSearchBar(scope) {
        const isBuiltin = scope === 'builtin';
        const state = isBuiltin ? this.builtinState : this.installedState;
        const selection = state.selection;
        const t = this._t;
        const badge = selection.size > 0 ? `<i class="more-badge">${selection.size}</i>` : '';

        return `
          <div class="search-bar">
            <div class="search-input-wrap">
              <input type="text" class="search-input" data-search-tab="${scope}"
                placeholder="${t(isBuiltin ? 'renderer.skill.search.placeholder.builtin' : 'renderer.skill.search.placeholder.installed')}"
                value="${escapeHtml(state.query)}" />
              <button type="button" class="search-clear" data-clear-tab="${scope}" title="${t('renderer.skill.common.clearSearch')}">×</button>
            </div>
            <button type="button" class="search-btn" data-search-btn="${scope}">${t('renderer.skill.common.search')}</button>
            <div class="batch-dropdown-anchor">
              <button type="button" class="more-btn" data-more-tab="${scope}" title="${t('renderer.skill.batch.more')}">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>
                ${badge}
              </button>
              <div class="batch-dropdown ${this.showBatchMenu ? 'visible' : ''}">${this._batchDropdownItemsHtml(scope)}</div>
            </div>
          </div>`;
    }

    /* 已选托盘：常驻展示全部已选技能芯片（含当前搜索看不到的），× 撤销单个、✕ 清空 */
    _renderTrayHtml(scope) {
        const selection = this._getSelection(scope);
        if (!selection.size) return '';
        const t = this._t;
        const chips = [...selection].map((id) => this._renderTrayChipHtml(scope, id)).join('');
        return `<div class="batch-tray" data-tray-scope="${scope}">
          <span class="tray-label">${t('renderer.skill.batch.tray.label', { count: selection.size })}</span>
          <div class="tray-chips">${chips}</div>
          <button type="button" class="tray-clear" data-tray-clear="${scope}" title="${t('renderer.skill.batch.tray.clear')}">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>`;
    }

    /* 单个已选芯片：整条渲染与增量同步共用同一份 HTML，避免两条路径产出不一致 */
    _renderTrayChipHtml(scope, id) {
        const source = scope === 'builtin' ? this.builtinSkills : this.skills;
        const skill = source.find((x) => x.id === id);
        if (!skill) return '';
        const color = this._getSkillPastel(skill.name || skill.id);
        const t = this._t;
        return `<span class="tray-chip" data-chip-id="${escapeHtml(id)}">
                  <span class="tray-chip-icon" style="background:${color.bg};color:${color.text}">${this._getSkillInitial(skill.name || skill.id)}</span>
                  <span class="tray-chip-name">${escapeHtml(skill.name || skill.id)}</span>
                  <button type="button" class="tray-chip-x" data-tray-remove="${scope}" data-remove-id="${escapeHtml(id)}" title="${t('renderer.skill.batch.tray.remove')}"><svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
                </span>`;
    }

    _renderInstalledPanel() {
        const state = this.installedState;
        if (this.loading)
            return `<div class="registry-panel"><div class="loading-state"><div class="loading-spinner"></div><span>${this._t('renderer.skill.common.loading')}</span></div></div>`;
        if (this.error)
            return `<div class="registry-panel"><div class="empty-state"><div class="empty-icon">⚠️</div><div class="empty-title">${escapeHtml(this.error)}</div></div></div>`;
        if (this.skills.length === 0 && this.installedPluginSkills.length === 0)
            return `<div class="registry-panel"><div class="empty-state"><div class="empty-icon">📦</div><div class="empty-title">${this._t('renderer.skill.empty.installed')}</div><div class="empty-hint">${this._t('renderer.skill.empty.installedHint')}</div>${this.skillsDir ? `<code class="empty-dir">${escapeHtml(this.skillsDir)}</code>` : ''}</div></div>`;

        const q = state.query.trim().toLowerCase();
        const filtered = this._getFilteredSkills('installed');
        // 插件贡献的技能与普通已安装技能混排进同一网格，只靠卡片上的归属胶囊区分（不设独立分区）；
        // 插件卡不渲染勾选圈/开关/删除，批量选择与删除仍只作用于 this.skills
        const pluginSkills = q
            ? this.installedPluginSkills.filter(
                  (s) =>
                      (s.name || '').toLowerCase().includes(q) ||
                      (s.description || '').toLowerCase().includes(q) ||
                      (s.pluginName || s.pluginId || '').toLowerCase().includes(q)
              )
            : this.installedPluginSkills;
        const merged = [...filtered, ...pluginSkills];
        const selection = state.selection;

        const total = merged.length;
        const visible = merged.slice(0, state.page * state.pageSize);
        const hasMore = visible.length < total;

        let contentHtml;
        if (merged.length === 0) {
            contentHtml = `<div class="empty-state"><div class="empty-icon">🔍</div><div class="empty-title">${this._t('renderer.skill.analyze.noMatch')}</div><div class="empty-hint">${this._t('renderer.skill.empty.noMatchTry')}</div></div>`;
        } else {
            const heroHtml =
                !q && state.page === 1
                    ? `<div class="hero-title">${this._t('renderer.skill.count.installed', { count: merged.length })}</div>`
                    : '';
            contentHtml = `
                ${heroHtml}
                <div class="skills-grid">${visible
                    .map((s) => {
                        if (s.pluginSource === 'local' && s.pluginId) {
                            const color = this._getSkillPastel(s.name || s.id);
                            return `
                <div class="skill-card installed-card" data-view-plugin-skill="${escapeHtml(s.id)}">
                  <div class="card-header">
                    <div class="card-icon" style="background:${color.bg};color:${color.text}">${this._getSkillInitial(s.name || s.id)}</div>
                    <div class="card-info">
                      <div class="card-title">${escapeHtml(s.name || s.id || '')}</div>
                    </div>
                  </div>
                  ${s.description ? `<div class="card-desc">${escapeHtml(this._installedSkillDescription(s))}</div>` : ''}
                  <div class="card-footer">
                    ${this._renderPluginOwnerPill(s)}
                  </div>
                </div>`;
                        }
                        const color = this._getSkillPastel(s.name || s.id);
                        const isEnabled = s.enabled !== false;
                        const isBlacklisted = s.blacklisted === true;
                        const borderStyle = isBlacklisted
                            ? 'border:1.5px solid #DC2626;box-shadow:0 0 0 1px rgba(220,38,38,0.15);'
                            : '';
                        const blacklistHint =
                            isBlacklisted && s.blacklistEvidence ? escapeHtml(s.blacklistEvidence) : '';
                        return `
                <div class="skill-card installed-card ${selection.has(s.id) ? 'sel' : ''}" data-view-skill="${escapeHtml(s.id)}" style="${borderStyle}" title="${blacklistHint}">
                  ${this._batchCheckHtml('installed', s, selection)}
                  <div class="card-header">
                    <div class="card-icon" style="background:${color.bg};color:${color.text}">${this._getSkillInitial(s.name || s.id)}</div>
                    <div class="card-info">
                      <div class="card-title">
                        ${escapeHtml(s.name || s.id || '')}
                        ${isBlacklisted ? `<span style="display:inline-block;font-size:10px;font-weight:600;color:#DC2626;background:#FEF2F2;border:1px solid #FECACA;border-radius:4px;padding:0 5px;margin-left:6px;vertical-align:middle;">${this._t('renderer.skill.badge.blacklist')}</span>` : ''}
                      </div>
                    </div>
                  </div>
                  ${s.description ? `<div class="card-desc">${escapeHtml(this._installedSkillDescription(s))}</div>` : ''}
                  ${isBlacklisted && s.blacklistEvidence ? `<div style="font-size:11px;color:#DC2626;background:#FEF2F2;border-radius:6px;padding:6px 8px;margin-top:2px;line-height:1.4;border:1px solid #FECACA;">${escapeHtml(s.blacklistEvidence).slice(0, 200)}</div>` : ''}
                  <div class="card-footer">
                    <label class="skill-toggle" title="${isBlacklisted ? this._t('renderer.skill.toggle.blacklistHint') : isEnabled ? this._t('renderer.skill.toggle.enableHint') : this._t('renderer.skill.toggle.disableHint')}">
                      <input type="checkbox" data-toggle-id="${escapeHtml(s.id)}" ${isEnabled ? 'checked' : ''}>
                      <span class="skill-toggle-slider" style="${isBlacklisted ? 'opacity:0.4;' : ''}"></span>
                    </label>
                    <button type="button" class="btn btn-sm btn-danger" data-delete="${escapeHtml(s.id)}" ${this.deletingId === s.id ? 'disabled' : ''}>${this.deletingId === s.id ? '…' : this._t('renderer.skill.common.delete')}</button>
                  </div>
                </div>`;
                    })
                    .join('')}</div>`;
            if (hasMore) {
                contentHtml += `<div class="loading-more" id="loading-more-installed" style="display:none"><div class="loading-spinner" style="margin:0 auto 8px;width:20px;height:20px;"></div>${this._t('renderer.skill.common.loadingMore')}</div>`;
            }
            if (hasMore) {
                contentHtml += `<div class="scroll-sentinel" data-tab="installed"></div>`;
            }
        }

        return `
        <div class="registry-panel">
          ${this._renderBatchSearchBar('installed')}
          ${this._renderTrayHtml('installed')}
          <div class="panel-body">${contentHtml}</div>
        </div>`;
    }

    _renderExternalPanel() {
        const state = this.externalState;
        if (this.loading)
            return `<div class="registry-panel"><div class="loading-state"><div class="loading-spinner"></div><span>${this._t('renderer.skill.common.loading')}</span></div></div>`;
        if (this.error)
            return `<div class="registry-panel"><div class="empty-state"><div class="empty-icon">⚠️</div><div class="empty-title">${escapeHtml(this.error)}</div></div></div>`;
        if (this.externalSkills.length === 0)
            return `<div class="registry-panel"><div class="empty-state"><div class="empty-icon">🗂️</div><div class="empty-title">${this._t('renderer.skill.empty.external')}</div><div class="empty-hint">${this._t('renderer.skill.empty.externalHint')}</div></div></div>`;

        const q = state.query.trim().toLowerCase();
        const filtered = q
            ? this.externalSkills.filter(
                  (s) =>
                      (s.name || '').toLowerCase().includes(q) ||
                      (s.id || '').toLowerCase().includes(q) ||
                      (s.description || '').toLowerCase().includes(q) ||
                      (s.skillDir || '').toLowerCase().includes(q)
              )
            : this.externalSkills;

        const total = filtered.length;
        const visible = filtered.slice(0, state.page * state.pageSize);
        const hasMore = visible.length < total;

        let contentHtml;
        if (filtered.length === 0) {
            contentHtml = `<div class="empty-state"><div class="empty-icon">🔍</div><div class="empty-title">${this._t('renderer.skill.empty.noMatch')}</div><div class="empty-hint">${this._t('renderer.skill.empty.noMatchTry')}</div></div>`;
        } else {
            const externalCount = this.externalSkills.length;
            const heroHtml =
                !q && state.page === 1
                    ? `<div class="hero-title">${this._t('renderer.skill.count.external', { count: externalCount })}</div>`
                    : '';
            contentHtml = `
                ${heroHtml}
                <div class="skills-grid">${visible
                    .map((s) => {
                        const color = this._getSkillPastel(s.name || s.id);
                        return `
                <div class="skill-card external-card" data-external-skill="${escapeHtml(s.id)}">
                  <div class="card-header">
                    <div class="card-icon" style="background:${color.bg};color:${color.text}">${this._getSkillInitial(s.name || s.id)}</div>
                    <div class="card-info">
                      <div class="card-title">${escapeHtml(s.name || s.id || '')}</div>
                    </div>
                  </div>
                  ${s.description ? `<div class="card-desc">${escapeHtml(this._installedSkillDescription(s))}</div>` : ''}
                  <div class="card-footer">
                    <div class="card-meta">
                      <span class="tag-pill tag-score">${this._t('renderer.skill.analyze.tag.external')}</span>
                    </div>
                  </div>
                </div>`;
                    })
                    .join('')}</div>`;
            if (hasMore) {
                contentHtml += `<div class="loading-more" id="loading-more-external" style="display:none"><div class="loading-spinner" style="margin:0 auto 8px;width:20px;height:20px;"></div>${this._t('renderer.skill.common.loadingMore')}</div>`;
                contentHtml += `<div class="scroll-sentinel" data-tab="external"></div>`;
            }
        }

        return `
        <div class="registry-panel">
          <div class="search-bar">
            <div class="search-input-wrap">
              <input type="text" class="search-input" data-search-tab="external"
                placeholder="${this._t('renderer.skill.search.placeholder.external')}"
                value="${escapeHtml(state.query)}" />
              <button type="button" class="search-clear" data-clear-tab="external" title="${this._t('renderer.skill.common.clearSearch')}">×</button>
            </div>
            <button type="button" class="search-btn" data-search-btn="external">${this._t('renderer.skill.common.search')}</button>
          </div>
          <div class="panel-body">${contentHtml}</div>
        </div>`;
    }

    _renderBuiltinPanel() {
        if (this.builtinLoading)
            return `<div class="registry-panel"><div class="loading-state"><div class="loading-spinner"></div><span>${this._t('renderer.skill.common.loading')}</span></div></div>`;
        if (this.builtinError)
            return `<div class="registry-panel"><div class="empty-state"><div class="empty-icon">⚠️</div><div class="empty-title">${escapeHtml(this.builtinError)}</div></div></div>`;
        if (this.builtinSkills.length === 0)
            return `<div class="registry-panel"><div class="empty-state"><div class="empty-icon">🔌</div><div class="empty-title">${this._t('renderer.skill.empty.builtin')}</div><div class="empty-hint">${this._t('renderer.skill.empty.builtinHint')}</div></div></div>`;

        const state = this.builtinState;
        const q = state.query.trim().toLowerCase();
        const filtered = this._getFilteredSkills('builtin');
        const selection = state.selection;

        let contentHtml;
        if (filtered.length === 0) {
            contentHtml = `<div class="empty-state"><div class="empty-icon">🔍</div><div class="empty-title">${this._t('renderer.skill.empty.noMatch')}</div><div class="empty-hint">${this._t('renderer.skill.empty.noMatchTry')}</div></div>`;
        } else {
            const builtinCount = this.builtinSkills.length;
            const heroHtml = !q
                ? `<div class="hero-title">${this._t('renderer.skill.count.builtin', { count: builtinCount })}</div>`
                : '';
            contentHtml = `
                ${heroHtml}
                <div class="skills-grid">${filtered
                    .map((s) => {
                        const color = this._getSkillPastel(s.name || s.id);
                        const toolCount = (s.tools && s.tools.length) || 0;
                        const isEnabled = s.enabled !== false;
                        const skillOwner = s.pluginName || s.pluginId || s.bundleName || '';
                        const description = s.pluginId
                            ? s.description
                            : getBuiltinSkillDescription(s.bundleName, s.name, s.description, this._t);
                        // 插件注册的 skill：左下角显示「由插件 xxx 注册和管理」（高亮归属 pill）；
                        // 宿主内置技能保持原有 bundleName 灰 pill
                        const scopeControl = s.readOnly
                            ? s.pluginId
                                ? this._renderPluginOwnerPill(s)
                                : `<span class="tag-pill tag-score">${escapeHtml(s.bundleName || '')}</span>`
                            : `<label class="skill-toggle" title="${isEnabled ? this._t('renderer.skill.toggle.enableHint') : this._t('renderer.skill.toggle.disableHint')}">
                  <input type="checkbox" data-toggle-id="${escapeHtml(s.id)}" ${isEnabled ? 'checked' : ''}>
                  <span class="skill-toggle-slider"></span>
                </label>`;
                        return `
            <div class="skill-card builtin-card ${selection.has(s.id) ? 'sel' : ''}" data-builtin-skill="${escapeHtml(s.id)}">
              ${s.readOnly ? '' : this._batchCheckHtml('builtin', s, selection)}
              <div class="card-header">
                <div class="card-icon" style="background:${color.bg};color:${color.text}">${this._getSkillInitial(s.name || s.id)}</div>
                <div class="card-info">
                  <div class="card-title">${escapeHtml(s.name || s.id)}</div>
                  ${skillOwner ? `<div class="card-author">${escapeHtml(skillOwner)}${toolCount > 0 ? ' · ' + this._t('renderer.skill.analyze.toolCount', { count: toolCount }) : ''}</div>` : ''}
                </div>
              </div>
              ${description ? `<div class="card-desc">${escapeHtml(description)}</div>` : ''}
              <div class="card-footer">
                ${scopeControl}
                <span class="tag-pill tag-score">${this._t('renderer.skill.analyze.tag.builtin')}</span>
              </div>
            </div>`;
                    })
                    .join('')}</div>`;
        }

        return `
        <div class="registry-panel">
          ${this._renderBatchSearchBar('builtin')}
          ${this._renderTrayHtml('builtin')}
          <div class="panel-body">${contentHtml}</div>
        </div>`;
    }

    _renderAnalyzePagination(state, totalPages, totalCount, selectedCount) {
        const pageSizeOptions = [10, 20, 30, 50];
        return `
            <div class="analyze-pagination">
                <div class="analyze-pagination-info">${this._t('renderer.skill.analyze.totalSkills', { count: totalCount })}${selectedCount > 0 ? this._t('renderer.skill.analyze.selectedSuffix', { count: selectedCount }) : ''}</div>
                <div class="analyze-pagination-controls">
                    <span style="font-size:12px;color:#999;">${this._t('renderer.skill.analyze.perPage')}</span>
                    ${renderDropdownSelect({
                        id: 'skill-analysis-page-size',
                        label: this._t('renderer.skill.analyze.perPage'),
                        value: String(state.pageSize),
                        options: pageSizeOptions.map((size) => ({ value: String(size), label: String(size) })),
                        compact: true,
                        attributes: 'data-analyze-page-size'
                    })}
                    <button type="button" class="page-btn" data-analyze-page="first" ${state.page <= 1 ? 'disabled' : ''}>${this._t('renderer.skill.analyze.page.first')}</button>
                    <button type="button" class="page-btn" data-analyze-page="prev" ${state.page <= 1 ? 'disabled' : ''}>${this._t('renderer.skill.analyze.page.prev')}</button>
                    <input type="number" class="page-jump-input" data-analyze-page-jump value="${state.page}" min="1" max="${totalPages}" />
                    <span class="page-num">/ ${totalPages}</span>
                    <button type="button" class="page-btn" data-analyze-page="next" ${state.page >= totalPages ? 'disabled' : ''}>${this._t('renderer.skill.analyze.page.next')}</button>
                    <button type="button" class="page-btn" data-analyze-page="last" ${state.page >= totalPages ? 'disabled' : ''}>${this._t('renderer.skill.analyze.page.last')}</button>
                </div>
            </div>`;
    }

    _renderAnalyzePanel() {
        const state = this.analyzeState;
        const allSkills = [...this.skills];
        if (state.sortBy === 'name')
            allSkills.sort((a, b) =>
                (a.name || a.id || '').toLowerCase().localeCompare((b.name || b.id || '').toLowerCase())
            );
        const ws = state.workerStatus;
        const isAnalyzing = ws && ws.running;

        if (allSkills.length === 0) {
            return `<div class="analyze-panel"><div class="analyze-empty"><div class="empty-icon">📋</div><div class="empty-title">${this._t('renderer.skill.analyze.empty')}</div><div class="empty-hint">${this._t('renderer.skill.analyze.emptyHint')}</div></div></div>`;
        }

        const q = state.query.trim().toLowerCase();
        const filtered = q
            ? allSkills.filter(
                  (s) =>
                      (s.name || '').toLowerCase().includes(q) ||
                      (s.id || '').toLowerCase().includes(q) ||
                      (s.description || '').toLowerCase().includes(q)
              )
            : allSkills;

        const totalPages = Math.ceil(filtered.length / state.pageSize) || 1;
        if (state.page > totalPages) state.page = totalPages;
        const start = (state.page - 1) * state.pageSize;
        const visible = filtered.slice(start, start + state.pageSize);
        const selectedCount = [...state.selected].filter((id) => filtered.some((s) => s.id === id)).length;

        // 进度条 + 停止按钮 HTML
        let progressHtml = '';
        if (isAnalyzing) {
            const pct = ws.total > 0 ? Math.round((ws.completed / ws.total) * 100) : 0;
            let taskLabel;
            if (ws.taskType === 'testrun') taskLabel = this._t('renderer.skill.analyze.task.testrun');
            else if (ws.taskType === 'testgen') taskLabel = this._t('renderer.skill.analyze.task.testgen');
            else taskLabel = this._t('renderer.skill.analyze.task.analyze');
            progressHtml = `
            <div class="analyze-progress-bar-wrap">
                <div class="analyze-progress-label">
                    <span class="analyze-progress-title">${taskLabel}</span>
                    <span class="analyze-progress-stats">${ws.completed} / ${ws.total}</span>
                </div>
                <div class="analyze-progress-bar">
                    <div class="analyze-progress-fill" style="width:${pct}%"></div>
                </div>
                <button type="button" class="analyze-stop-btn" data-analyze-stop>${ws.taskType === 'testrun' ? this._t('renderer.skill.analyze.stopTest') : this._t('renderer.skill.analyze.stopAnalyze')}</button>
            </div>`;
        }

        // Toolbar definition
        const tools = [
            {
                id: 'analyze-deps',
                label: this._t('renderer.skill.analyze.menu.analyze'),
                icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="5" r="2"/><circle cx="5" cy="19" r="2"/><circle cx="19" cy="19" r="2"/><path d="M6.5 17.5L10.3 7M13.7 7l3.8 10.5M12 7v3"/></svg>',
                items: [
                    { id: 'analyze-deps-selected', label: this._t('renderer.skill.analyze.menu.analyzeSelected') },
                    { id: 'analyze-deps-all', label: this._t('renderer.skill.analyze.menu.analyzeAll') }
                ]
            },
            {
                id: 'gen-test',
                label: this._t('renderer.skill.analyze.menu.genTest'),
                icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 12l2 2 4-4"/></svg>',
                items: [
                    { id: 'gen-test-selected', label: this._t('renderer.skill.analyze.menu.genTestSelected') },
                    { id: 'gen-test-all', label: this._t('renderer.skill.analyze.menu.genTestAll') }
                ]
            },
            {
                id: 'run-test',
                label: this._t('renderer.skill.analyze.menu.runTest'),
                icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"/></svg>',
                items: [
                    { id: 'run-test-selected', label: this._t('renderer.skill.analyze.menu.runTestSelected') },
                    { id: 'run-test-all', label: this._t('renderer.skill.analyze.menu.runTestAll') },
                    {
                        id: 'run-test-unpassed-selected',
                        label: this._t('renderer.skill.analyze.menu.runTestUnpassedSelected')
                    },
                    { id: 'run-test-unpassed-all', label: this._t('renderer.skill.analyze.menu.runTestUnpassedAll') }
                ]
            },
            {
                id: 'test-report',
                label: this._t('renderer.skill.analyze.menu.stats'),
                icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 3v18h18"/><rect x="7" y="11" width="3" height="6" rx="1"/><rect x="12" y="7" width="3" height="10" rx="1"/><rect x="17" y="4" width="3" height="13" rx="1"/></svg>',
                noDropdown: true,
                actionId: 'show-test-report'
            },
            {
                id: 'refresh-metadata',
                label: '',
                icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>',
                noDropdown: true,
                actionId: 'refresh-metadata'
            },
            {
                id: 'export',
                label: this._t('renderer.skill.analyze.menu.export'),
                icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>',
                items: [
                    { id: 'export-meta-selected', label: this._t('renderer.skill.analyze.menu.exportMetaSelected') },
                    { id: 'export-meta-all', label: this._t('renderer.skill.analyze.menu.exportMetaAll') },
                    { id: 'export-analyze-html', label: this._t('renderer.skill.analyze.menu.exportHtml') }
                ]
            },
            {
                id: 'import',
                label: this._t('renderer.skill.analyze.menu.import'),
                icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
                noDropdown: true,
                actionId: 'import-meta'
            },
            {
                id: 'prompts',
                label: this._t('renderer.skill.analyze.menu.prompts'),
                icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a4 4 0 0 1-4 4H7l-4 4V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z"/><path d="M8 9h8"/><path d="M8 13h6"/></svg>',
                noDropdown: true,
                actionId: 'manage-prompts'
            },
            {
                id: 'delete-meta',
                label: this._t('renderer.skill.analyze.menu.delete'),
                icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>',
                items: [
                    { id: 'delete-meta-selected', label: this._t('renderer.skill.analyze.menu.deleteMetaSelected') },
                    { id: 'delete-meta-all', label: this._t('renderer.skill.analyze.menu.deleteMetaAll') }
                ]
            }
        ];

        // 分析运行时禁用分析相关按钮
        const disabledTools = new Set(isAnalyzing ? ['analyze-deps', 'gen-test', 'run-test'] : []);

        // 未选中技能时禁用「选中技能」相关下拉项
        const selectedRequiredActions = new Set([
            'analyze-deps-selected',
            'gen-test-selected',
            'run-test-selected',
            'run-test-unpassed-selected',
            'show-test-report',
            'export-meta-selected',
            'delete-meta-selected'
        ]);

        const toolbarHtml = tools
            .map((tool) => {
                if (tool.noDropdown) {
                    const disabled =
                        disabledTools.has(tool.id) ||
                        (selectedRequiredActions.has(tool.actionId) && selectedCount === 0);
                    return `
                <div class="tool-dropdown-anchor">
                    <button type="button" class="analyze-tool-btn" data-analyze-action="${tool.actionId}" ${disabled ? 'disabled' : ''}>
                        ${tool.icon} ${tool.label}
                    </button>
                </div>`;
                }
                return `
                <div class="tool-dropdown-anchor">
                    <button type="button" class="analyze-tool-btn" data-analyze-tool="${tool.id}" ${disabledTools.has(tool.id) ? 'disabled' : ''}>
                        ${tool.icon} ${tool.label}
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:10px;height:10px;flex-shrink:0"><polyline points="6 9 12 15 18 9"/></svg>
                    </button>
                    <div class="analyze-tool-dropdown ${state.activeDropdown === tool.id ? 'visible' : ''}" data-analyze-dropdown="${tool.id}">
                        ${tool.items
                            .map(
                                (item) =>
                                    `<button type="button" class="analyze-tool-dropdown-item" data-analyze-action="${item.id}" ${disabledTools.has(tool.id) || (selectedRequiredActions.has(item.id) && selectedCount === 0) ? 'disabled' : ''}>${item.label}</button>`
                            )
                            .join('')}
                    </div>
                </div>`;
            })
            .join('');

        const listHtml =
            visible.length === 0
                ? `<div class="analyze-empty"><div class="empty-icon">🔍</div><div class="empty-title">${this._t('renderer.skill.analyze.noMatch')}</div><div class="empty-hint">${this._t('renderer.skill.empty.noMatchTry')}</div></div>`
                : `<div class="analyze-list">${visible
                      .map((s) => {
                          const color = this._getSkillPastel(s.name || s.id);
                          const isSelected = state.selected.has(s.id);
                          // 检查该技能的 Worker 分析结果
                          const skillResult = ws?.results?.[s.id];
                          const hasDeps =
                              skillResult?.dependencies &&
                              ((skillResult.dependencies.envVars && skillResult.dependencies.envVars.length > 0) ||
                                  (skillResult.dependencies.pythonPackages &&
                                      skillResult.dependencies.pythonPackages.length > 0) ||
                                  (skillResult.dependencies.npmPackages &&
                                      skillResult.dependencies.npmPackages.length > 0) ||
                                  (skillResult.dependencies.binaries && skillResult.dependencies.binaries.length > 0));
                          const hasTestCases = skillResult?.testCases && skillResult.testCases.length > 0;

                          // 操作按钮
                          let actionBtns = '';
                          if (skillResult) {
                              if (skillResult.error) {
                                  actionBtns = `<button type="button" class="analyze-row-btn analyze-row-error-btn" data-view-error="${escapeHtml(s.id)}">${this._t('renderer.skill.analyze.viewError')}</button>`;
                              } else {
                                  if (hasDeps) {
                                      actionBtns += `<button type="button" class="analyze-row-btn" data-view-deps="${escapeHtml(s.id)}">${this._t('renderer.skill.analyze.deps')}</button>`;
                                  }
                                  if (hasTestCases) {
                                      actionBtns += `<button type="button" class="analyze-row-btn" data-view-tests="${escapeHtml(s.id)}">${this._t('renderer.skill.analyze.testCases')}${escapeHtml(this._getTestCaseStats(skillResult))}</button>`;
                                  }
                                  if (!hasDeps && !hasTestCases) {
                                      actionBtns = `<span class="analyze-row-action analyze-row-none">—</span>`;
                                  }
                              }
                          } else if (isAnalyzing && isSelected) {
                              actionBtns = `<span class="analyze-row-action analyze-row-waiting">⏳</span>`;
                          }

                          if (!isSelected && !skillResult) {
                              actionBtns = `<span class="analyze-row-action analyze-row-none">—</span>`;
                          }

                          return `
                    <div class="analyze-row ${isSelected ? 'selected' : ''}" data-analyze-skill="${escapeHtml(s.id)}">
                        <span class="analyze-checkbox">${isSelected ? '✓' : ''}</span>
                        <span class="analyze-row-icon" style="background:${color.bg};color:${color.text}">${this._getSkillInitial(s.name || s.id)}</span>
                        <div class="analyze-row-info">
                            <div class="analyze-row-name">${escapeHtml(s.name || s.id)}</div>
                            ${s.description ? `<div class="analyze-row-desc">${escapeHtml(s.description)}</div>` : ''}
                        </div>
                        <span class="analyze-row-actions">${actionBtns}</span>
                    </div>`;
                      })
                      .join('')}</div>`;

        const paginationHtml = this._renderAnalyzePagination(state, totalPages, filtered.length, selectedCount);

        const scrollAreaHtml = this._renderAnalyzeScrollArea(
            progressHtml,
            listHtml,
            paginationHtml,
            state,
            filtered,
            selectedCount
        );

        return `
        <div class="analyze-panel">
            <div class="analyze-toolbar-area">
                <div class="analyze-toolbar">
                    ${toolbarHtml}
                    <div class="analyze-concurrency-wrap">
                        <label class="analyze-concurrency-label">${this._t('renderer.skill.analyze.concurrency')}</label>
                        <input type="number" class="analyze-concurrency-input" data-analyze-concurrency
                            value="${state.concurrency}" min="1" max="10"
                            ${isAnalyzing ? 'disabled' : ''} />
                        <label class="analyze-concurrency-label">${this._t('renderer.skill.analyze.timeout')}</label>
                        <input type="number" class="analyze-concurrency-input" data-analyze-timeout-minutes
                            value="${state.timeoutMinutes ?? ''}" min="1" step="1" placeholder="${this._t('renderer.skill.analyze.timeoutPlaceholder')}"
                            ${isAnalyzing ? 'disabled' : ''} />
                    </div>
                </div>
            </div>
            ${scrollAreaHtml}
        </div>`;
    }

    /**
     * 仅渲染分析面板的可滚动区域（toolbar 以下部分）。
     * 用于轮询更新时局部刷新，避免重建 toolbar DOM 导致下拉菜单闪烁。
     */
    _renderAnalyzeScrollArea(progressHtml, listHtml, paginationHtml, state, filtered, selectedCount) {
        if (selectedCount === undefined) {
            selectedCount = [...state.selected].filter((id) => filtered.some((s) => s.id === id)).length;
        }
        return `
            <div class="analyze-filter-bar">
                <div class="search-input-wrap">
                    <input type="text" class="search-input" data-analyze-search
                        placeholder="${this._t('renderer.skill.search.placeholder.analyze')}"
                        value="${escapeHtml(state.query)}" />
                    <button type="button" class="search-clear" data-analyze-clear title="${this._t('renderer.skill.common.clearSearch')}">×</button>
                </div>
                <div class="analyze-sort-wrap">
                    <span class="analyze-sort-label">${this._t('renderer.skill.analyze.sort')}</span>
                    ${renderDropdownSelect({
                        id: 'skill-analysis-sort',
                        label: this._t('renderer.skill.analyze.sort'),
                        value: state.sortBy,
                        options: ['addedAt', 'name'].map((value) => ({
                            value,
                            label: this._t(`renderer.skill.analyze.sort.${value}`)
                        })),
                        compact: true,
                        matchTriggerWidth: false,
                        minPanelWidth: 130,
                        attributes: 'data-analyze-sort'
                    })}
                </div>
                <div class="analyze-select-actions">
                    <button type="button" class="analyze-select-btn" data-analyze-select-all ${filtered.length === 0 ? 'disabled' : ''}>${this._t('renderer.skill.analyze.selectAll')}</button>
                    <button type="button" class="analyze-select-btn" data-analyze-select-page ${filtered.length === 0 ? 'disabled' : ''}>${this._t('renderer.skill.analyze.selectAllPage')}</button>
                    <button type="button" class="analyze-select-btn" data-analyze-deselect-all ${selectedCount === 0 ? 'disabled' : ''}>${selectedCount > 0 ? this._t('renderer.skill.analyze.deselectWithCount', { count: selectedCount }) : this._t('renderer.skill.analyze.deselect')}</button>
                </div>
            </div>
            <div class="analyze-scroll-area">
                ${progressHtml}
                <div class="analyze-list-wrap">
                    ${listHtml}
                    ${filtered.length > 0 ? paginationHtml : ''}
                </div>
            </div>`;
    }

    render() {
        const scrollPositions = {};
        [
            ...REGISTRY_TABS.map((t) => `panel-${t.id}`),
            'panel-installed',
            'panel-external',
            'panel-builtin',
            'panel-analyze'
        ].forEach((id) => {
            const el = this.shadowRoot.querySelector(`#${id}`);
            if (el) scrollPositions[id] = el.scrollTop;
        });
        // 同时保存 analyze 面板内 .analyze-scroll-area 的滚动位置
        const analyzeScrollArea = this.shadowRoot.querySelector('#panel-analyze .analyze-scroll-area');
        const analyzeScrollTop = analyzeScrollArea ? analyzeScrollArea.scrollTop : 0;
        this._disconnectObservers();

        // 防止 innerHTML 替换期间出现白屏闪烁：在替换前设置宿主元素内联背景
        const effectiveTheme =
            this.dataset.theme ||
            document.documentElement.dataset.theme ||
            this.closest('[data-theme]')?.dataset?.theme ||
            'light';
        syncShadowHostTheme(this, effectiveTheme);
        const isDark = effectiveTheme === 'dark';
        this.style.backgroundColor = isDark ? '#1e1e1e' : '#fff';

        const skillCount = this.skills.length;
        const externalCount = this.externalSkills.length;
        const builtinCount = this.builtinSkills.length;
        if (this.activeTab === 'external' && externalCount === 0) this.activeTab = 'installed';
        const tabsHtml =
            REGISTRY_TABS.map(
                (t) =>
                    `<button type="button" class="seg-item ${this.activeTab === t.id ? 'active' : ''}" data-tab="${t.id}"><span class="seg-icon">${t.icon}</span> ${t.label}</button>`
            ).join('') +
            `<button type="button" class="seg-item ${this.activeTab === 'installed' ? 'active' : ''}" data-tab="installed"><span class="seg-icon">📦</span> ${this._t('renderer.skill.tab.installed')}${skillCount > 0 ? ` <span class="seg-badge">${skillCount}</span>` : ''}</button>` +
            (externalCount > 0
                ? `<button type="button" class="seg-item ${this.activeTab === 'external' ? 'active' : ''}" data-tab="external"><span class="seg-icon">🗂️</span> ${this._t('renderer.skill.tab.external')} <span class="seg-badge">${externalCount}</span></button>`
                : '') +
            `<button type="button" class="seg-item ${this.activeTab === 'builtin' ? 'active' : ''}" data-tab="builtin"><span class="seg-icon">⚙️</span> ${this._t('renderer.skill.tab.builtin')}${builtinCount > 0 ? ` <span class="seg-badge">${builtinCount}</span>` : ''}</button>` +
            `<button type="button" class="seg-item ${this.activeTab === 'analyze' ? 'active' : ''}" data-tab="analyze"><span class="seg-icon">🔬</span> ${this._t('renderer.skill.tab.analyze')}</button>`;

        const panelsHtml =
            REGISTRY_TABS.map(
                (t) =>
                    `<div class="tab-panel ${this.activeTab === t.id ? 'active' : ''}" id="panel-${t.id}">${this._renderRegistryPanel(t.id)}</div>`
            ).join('') +
            `<div class="tab-panel ${this.activeTab === 'installed' ? 'active' : ''}" id="panel-installed">${this._renderInstalledPanel()}</div>` +
            (externalCount > 0
                ? `<div class="tab-panel ${this.activeTab === 'external' ? 'active' : ''}" id="panel-external">${this._renderExternalPanel()}</div>`
                : '') +
            `<div class="tab-panel ${this.activeTab === 'builtin' ? 'active' : ''}" id="panel-builtin">${this._renderBuiltinPanel()}</div>` +
            `<div class="tab-panel ${this.activeTab === 'analyze' ? 'active' : ''}" id="panel-analyze">${this._renderAnalyzePanel()}</div>`;

        this.shadowRoot.innerHTML = `
        <style>${STYLE}${dropdownCss}</style>
        <div class="header-area">
            <div class="header-title">${this._t('app.name')}</div>
            <div class="seg-row">
                <button type="button" class="seg-scroll-btn seg-scroll-btn-left" aria-label="${this._t('renderer.skill.scrollLeft')}">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <polyline points="15 18 9 12 15 6"></polyline>
                    </svg>
                </button>
                <div class="seg-control-container">
                    <div class="seg-control">${tabsHtml}</div>
                </div>
                <button type="button" class="seg-scroll-btn seg-scroll-btn-right" aria-label="${this._t('renderer.skill.scrollRight')}">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <polyline points="9 18 15 12 9 6"></polyline>
                    </svg>
                </button>
                <div class="header-actions">
                    <button type="button" class="action-btn" id="refresh-btn" title="${this._t('renderer.skill.common.refresh')}" ${this.loading || this._refreshing ? 'disabled' : ''}>${this._refreshing ? '<span class="mini-spinner"></span>' : '↻'}</button>
                    <div class="add-dropdown-anchor">
                        <button type="button" class="action-btn" id="add-btn" title="${this._t('renderer.skill.action.add')}">+</button>
                        <div class="add-dropdown" id="add-dropdown">
                            <div class="add-dropdown-section">
                                <label class="add-dropdown-item ${this.addingFromPath ? 'disabled' : ''}">
                                    <input type="file" id="add-from-path-input" webkitdirectory directory style="display:none" ${this.addingFromPath ? 'disabled' : ''} />
                                    <span class="icon folder">📁</span>
                                    <span class="item-info"><span class="item-name">${this._t('renderer.skill.add.fromDir')}</span><span class="item-hint">${this._t('renderer.skill.add.fromDirHint')}</span></span>
                                </label>
                                <label class="add-dropdown-item ${this.addingFromZip ? 'disabled' : ''}">
                                    <input type="file" id="add-from-zip-input" accept=".zip" style="display:none" ${this.addingFromZip ? 'disabled' : ''} />
                                    <span class="icon zip">📦</span>
                                    <span class="item-info"><span class="item-name">${this._t('renderer.skill.add.fromZip')}</span><span class="item-hint">${this._t('renderer.skill.add.fromZipHint')}</span></span>
                                </label>
                                <button type="button" class="add-dropdown-item" id="batch-import-item">
                                    <span class="icon import">📥</span>
                                    <span class="item-info"><span class="item-name">${this._t('renderer.skill.add.batchImport')}</span><span class="item-hint">${this._t('renderer.skill.add.batchImportHint')}</span></span>
                                </button>
                            </div>
                            <div class="add-dropdown-section">
                                <button type="button" class="add-dropdown-item" id="add-url-item">
                                    <span class="icon url">🔗</span>
                                    <span class="item-info"><span class="item-name">${this._t('renderer.skill.add.fromUrl')}</span><span class="item-hint">${this._t('renderer.skill.add.fromUrlHint')}</span></span>
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
        <div class="content">${panelsHtml}</div>
        <div class="url-dialog-overlay od-overlay" id="url-dialog-overlay">
            <div class="modal-dialog">
                <h3>${this._t('renderer.skill.url.title')}</h3>
                <div class="hint">${this._t('renderer.skill.url.hint')}</div>
                <input type="url" id="url-dialog-input" placeholder="https://..." value="${escapeHtml(this.addUrl)}" />
                <div class="dialog-actions">
                    <button type="button" class="btn" id="url-dialog-cancel">${this._t('renderer.skill.common.cancel')}</button>
                    <button type="button" class="btn btn-primary" id="url-dialog-ok" ${this.addingFromUrl ? 'disabled' : ''}>${this.addingFromUrl ? this._t('renderer.skill.common.installingDots') : this._t('renderer.skill.common.install')}</button>
                </div>
            </div>
        </div>
        <div class="batch-import-overlay od-overlay" id="batch-import-overlay">
            ${this._renderBatchImportDialog()}
        </div>
        <div class="batch-import-overlay od-overlay" id="meta-import-overlay">
            ${this._renderMetaImportDialog()}
        </div>
        <div class="analyze-modal-overlay od-overlay ${this.analyzeState.modalVisible ? 'visible' : ''}" id="analyze-modal-overlay">
            <div class="analyze-modal-dialog ${this.analyzeState._modalType === 'testReport' ? TEST_RESULTS_REPORT_MODAL_CLASS : ''}">
                <div class="analyze-modal-header info">
                    <div class="analyze-modal-banner-icon">${renderIcon('fa-flask')}</div>
                    <div class="analyze-modal-banner-text"><h3>${escapeHtml(this.analyzeState.modalTitle)}</h3></div>
                    <button type="button" class="analyze-modal-close" id="analyze-modal-close"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
                </div>
                <div class="analyze-modal-body">${this.analyzeState.modalContent}</div>
                ${this.analyzeState.modalFooter ? `<div class="analyze-modal-footer">${this.analyzeState.modalFooter}</div>` : ''}
            </div>
        </div>`;

        this._bindEvents();
        Object.entries(scrollPositions).forEach(([id, top]) => {
            const el = this.shadowRoot.querySelector(`#${id}`);
            if (el) el.scrollTop = top;
        });
        // 恢复 analyze 面板内 .analyze-scroll-area 的滚动位置
        if (this.activeTab === 'analyze' && analyzeScrollTop > 0) {
            const newAnalyzeScrollArea = this.shadowRoot.querySelector('#panel-analyze .analyze-scroll-area');
            if (newAnalyzeScrollArea) newAnalyzeScrollArea.scrollTop = analyzeScrollTop;
        }
        this._bindScrollObservers();
        // innerHTML 会抹掉 Shadow 内的主题 <style>，每次重绘后须重新注入
        syncShadowHostTheme(this, effectiveTheme);
        // 清除 innerHTML 替换期间的临时内联背景色。延后一帧，避免当前帧露出默认白底。
        requestAnimationFrame(() => {
            if (this.dataset.theme === effectiveTheme) {
                this.style.backgroundColor = '';
            }
        });
    }

    // ----- Seg-control scroll -----

    _initSegScrollObserver() {
        const container = this.shadowRoot?.querySelector('.seg-control-container');
        const segControl = this.shadowRoot?.querySelector('.seg-control');

        if (!container || !segControl) return;

        if (this._segScrollResizeObserver) {
            this._segScrollResizeObserver.disconnect();
        }

        this._segScrollResizeObserver = new ResizeObserver(() => {
            this._updateSegScrollButtons();
        });
        this._segScrollResizeObserver.observe(container);

        segControl.addEventListener('scroll', () => this._updateSegScrollButtons());

        requestAnimationFrame(() => this._updateSegScrollButtons());
        setTimeout(() => this._updateSegScrollButtons(), 100);
    }

    _updateSegScrollButtons() {
        const segControl = this.shadowRoot?.querySelector('.seg-control');
        const leftBtn = this.shadowRoot?.querySelector('.seg-scroll-btn-left');
        const rightBtn = this.shadowRoot?.querySelector('.seg-scroll-btn-right');

        if (!segControl || !leftBtn || !rightBtn) return;

        const { scrollLeft, scrollWidth, clientWidth } = segControl;
        const needsScroll = scrollWidth > clientWidth + 1;
        const canScrollLeft = scrollLeft > 0;
        const canScrollRight = scrollLeft + clientWidth < scrollWidth - 1;

        leftBtn.style.display = needsScroll && canScrollLeft ? 'flex' : 'none';
        rightBtn.style.display = needsScroll && canScrollRight ? 'flex' : 'none';
    }

    _bindScrollObservers() {
        this._disconnectObservers();
        this.shadowRoot.querySelectorAll('.scroll-sentinel').forEach((sentinel) => {
            const tabId = sentinel.dataset.tab;
            const panel = sentinel.closest('.tab-panel');
            if (!panel || !tabId) return;
            const obs = new IntersectionObserver(
                (entries) => {
                    if (entries[0].isIntersecting) {
                        if (tabId === 'installed') this._loadMoreInstalled();
                        else if (tabId === 'external') this._loadMoreExternal();
                        else this.loadMoreRegistry(tabId);
                    }
                },
                { rootMargin: '300px', root: panel }
            );
            obs.observe(sentinel);
            this._scrollObservers.push(obs);
        });
    }

    _bindEvents() {
        const $ = (sel) => this.shadowRoot.querySelector(sel);
        const $$ = (sel) => this.shadowRoot.querySelectorAll(sel);

        $('#refresh-btn')?.addEventListener('click', () => this.refresh());
        $('#add-btn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.showAddDropdown = !this.showAddDropdown;
            this._updateDropdown();
        });

        const pathInput = $('#add-from-path-input');
        if (pathInput)
            pathInput.addEventListener('change', (e) => {
                const f = e.target.files?.[0];
                if (f) this.onPathPicked(f);
                e.target.value = '';
            });
        const zipInput = $('#add-from-zip-input');
        if (zipInput)
            zipInput.addEventListener('change', (e) => {
                const f = e.target.files?.[0];
                if (f) this.onZipPicked(f);
                e.target.value = '';
            });

        // 批量导入：点击后通过原生对话框选择目录
        $('#batch-import-item')?.addEventListener('click', async () => {
            this.showAddDropdown = false;
            this._updateDropdown();
            const dirPath = await window.fsAPI.selectDirectory();
            if (!dirPath) return;
            await this._startBatchImport(dirPath);
        });

        $('#add-url-item')?.addEventListener('click', () => {
            this.showAddDropdown = false;
            this._updateDropdown();
            $('#url-dialog-overlay')?.classList.add('visible');
            setTimeout(() => $('#url-dialog-input')?.focus(), 50);
        });
        $('#url-dialog-cancel')?.addEventListener('click', () => $('#url-dialog-overlay')?.classList.remove('visible'));
        const urlDialogOverlay = $('#url-dialog-overlay');
        if (urlDialogOverlay) {
            // URL 输入弹窗属于表单类，禁用遮罩关闭防止误关丢失输入
            bindOverlayDismiss(urlDialogOverlay, () => urlDialogOverlay.classList.remove('visible'), undefined, false);
        }
        const urlInput = $('#url-dialog-input');
        if (urlInput) {
            urlInput.addEventListener('input', (e) => {
                this.addUrl = e.target.value;
            });
            urlInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.isComposing) this.addFromUrl();
            });
        }
        $('#url-dialog-ok')?.addEventListener('click', () => this.addFromUrl());

        $$('.seg-item').forEach((btn) => btn.addEventListener('click', () => this.switchTab(btn.dataset.tab)));

        // 滚动按钮事件
        const segControl = $('.seg-control');
        const segLeftBtn = $('.seg-scroll-btn-left');
        const segRightBtn = $('.seg-scroll-btn-right');
        if (segLeftBtn && segControl) {
            segLeftBtn.addEventListener('click', () => {
                segControl.scrollBy({ left: -100, behavior: 'smooth' });
            });
        }
        if (segRightBtn && segControl) {
            segRightBtn.addEventListener('click', () => {
                segControl.scrollBy({ left: 100, behavior: 'smooth' });
            });
        }

        // 鼠标滚轮横向滚动
        const segRow = $('.seg-row');
        if (segRow && segControl) {
            segRow.addEventListener('wheel', (e) => {
                if (Math.abs(e.deltaX) < Math.abs(e.deltaY)) {
                    e.preventDefault();
                    segControl.scrollBy({ left: e.deltaY, behavior: 'auto' });
                }
            });
        }

        // 初始化 seg-control 滚动观察器
        this._initSegScrollObserver();

        for (const tab of REGISTRY_TABS) {
            const si = $(`[data-search-tab="${tab.id}"]`);
            if (si) {
                si.addEventListener('input', (e) => {
                    this.registryStates[tab.id].query = e.target.value;
                });
                si.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter' && !e.isComposing) this.searchRegistry(tab.id);
                });
            }
            $(`[data-search-btn="${tab.id}"]`)?.addEventListener('click', () => this.searchRegistry(tab.id));
            $(`[data-clear-tab="${tab.id}"]`)?.addEventListener('click', () => this.clearAndReload(tab.id));
        }

        // 注册源筛选滑块事件
        this._bindRegistryFilterEvents();
        // 注册源错误态重试按钮
        this._bindRegistryErrorEvents();

        // 已安装面板搜索
        const installedSi = $(`[data-search-tab="installed"]`);
        if (installedSi) {
            installedSi.addEventListener('input', (e) => {
                this.installedState.query = e.target.value;
            });
            installedSi.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.isComposing) this._searchInstalled();
            });
        }
        $(`[data-search-btn="installed"]`)?.addEventListener('click', () => this._searchInstalled());
        $(`[data-clear-tab="installed"]`)?.addEventListener('click', () => this._clearInstalledSearch());

        // 批量操作。菜单项与托盘芯片会被 innerHTML/outerHTML 重建（状态实时刷新），
        // 事件必须委托到稳定容器（面板根节点）而非逐项绑定，否则重建后监听丢失
        $$('[data-more-tab]').forEach((el) => {
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                this.showBatchMenu = !this.showBatchMenu;
                this._updateBatchDropdown();
            });
        });
        $$('.registry-panel').forEach((panel) => {
            if (panel._batchDelegated) return;
            panel._batchDelegated = true;
            panel.addEventListener('click', async (e) => {
                const trayX = e.target.closest?.('[data-tray-remove]');
                if (trayX) {
                    const scope = trayX.getAttribute('data-tray-remove');
                    this._getSelection(scope).delete(trayX.getAttribute('data-remove-id'));
                    this._syncBatchSelectionDom(scope);
                    return;
                }
                const trayClear = e.target.closest?.('[data-tray-clear]');
                if (trayClear) {
                    this._batchClearSelection(trayClear.getAttribute('data-tray-clear'));
                    return;
                }
                const item = e.target.closest?.('[data-batch-action]');
                if (!item) return;
                const action = item.getAttribute('data-batch-action');
                const scope = item.getAttribute('data-batch-scope');
                this.showBatchMenu = false;
                this._updateBatchDropdown();
                if (action === 'pick-all') this._batchPickAll(scope);
                else if (action === 'pick-vis') this._batchPickVisible(scope);
                else if (action === 'clear-sel') this._batchClearSelection(scope);
                else if (action === 'enable-sel') await this._batchSetStatus(scope, true);
                else if (action === 'disable-sel') await this._batchSetStatus(scope, false);
                else if (action === 'delete-sel') this._batchDeleteSelected(scope);
            });
        });
        // 外部技能面板搜索
        const externalSi = $(`[data-search-tab="external"]`);
        if (externalSi) {
            externalSi.addEventListener('input', (e) => {
                this.externalState.query = e.target.value;
            });
            externalSi.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.isComposing) this._searchExternal();
            });
        }
        $(`[data-search-btn="external"]`)?.addEventListener('click', () => this._searchExternal());
        $(`[data-clear-tab="external"]`)?.addEventListener('click', () => this._clearExternalSearch());

        // 内置技能面板搜索
        const builtinSi = $(`[data-search-tab="builtin"]`);
        if (builtinSi) {
            builtinSi.addEventListener('input', (e) => {
                this.builtinState.query = e.target.value;
            });
            builtinSi.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.isComposing) this._searchBuiltin();
            });
        }
        $(`[data-search-btn="builtin"]`)?.addEventListener('click', () => this._searchBuiltin());
        $(`[data-clear-tab="builtin"]`)?.addEventListener('click', () => this._clearBuiltinSearch());

        $$('.install-btn').forEach((el) => {
            const url = el.getAttribute('data-install-url');
            const card = el.closest('.skill-card');
            const id = card?.getAttribute('data-skill-id');
            const name = card?.getAttribute('data-skill-name');
            if (url && name)
                el.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.installFromRegistry(url, id, name);
                });
        });

        $$('[data-registry-tab]').forEach((el) => {
            el.addEventListener('click', (e) => {
                if (e.target.closest('.install-btn')) return;
                const skillId = el.getAttribute('data-skill-id');
                const tabId = el.getAttribute('data-registry-tab');
                if (skillId && tabId) this.showRegistrySkillDetail(skillId, tabId);
            });
        });

        this._bindSkillCardEvents();

        // ── Analyze panel events ──
        this._bindAnalyzeEvents();

        // Close dropdowns on outside click (handled globally via _onDocClick)
    }

    /**
     * 分析面板的工具栏、局部列表和弹窗事件分开绑定，避免局部刷新重复挂载持久 DOM 监听器。
     */
    _getAnalyzeSelectedRequiredActions() {
        return new Set([
            'analyze-deps-selected',
            'gen-test-selected',
            'run-test-selected',
            'run-test-unpassed-selected',
            'show-test-report',
            'export-meta-selected',
            'delete-meta-selected'
        ]);
    }

    _getAnalyzeFilteredSkills() {
        const q = this.analyzeState.query.trim().toLowerCase();
        const allSkills = [...this.skills];
        if (this.analyzeState.sortBy === 'name')
            allSkills.sort((a, b) =>
                (a.name || a.id || '').toLowerCase().localeCompare((b.name || b.id || '').toLowerCase())
            );
        return q
            ? allSkills.filter(
                  (s) =>
                      (s.name || '').toLowerCase().includes(q) ||
                      (s.id || '').toLowerCase().includes(q) ||
                      (s.description || '').toLowerCase().includes(q)
              )
            : allSkills;
    }

    _syncAnalyzeToolbarState(filteredSkills, selectedCount) {
        const filtered = filteredSkills || this._getAnalyzeFilteredSkills();
        const selected =
            selectedCount === undefined
                ? [...this.analyzeState.selected].filter((id) => filtered.some((s) => s.id === id)).length
                : selectedCount;
        const isAnalyzing = this.analyzeState.workerStatus?.running;
        const disabledTools = new Set(isAnalyzing ? ['analyze-deps', 'gen-test', 'run-test'] : []);
        const selectedRequiredActions = this._getAnalyzeSelectedRequiredActions();

        this.shadowRoot.querySelectorAll('[data-analyze-tool]').forEach((btn) => {
            const toolId = btn.getAttribute('data-analyze-tool');
            btn.disabled = disabledTools.has(toolId);
            if (btn.disabled && this.analyzeState.activeDropdown === toolId) {
                this.analyzeState.activeDropdown = null;
            }
        });

        this.shadowRoot.querySelectorAll('[data-analyze-action]').forEach((btn) => {
            const actionId = btn.getAttribute('data-analyze-action');
            const toolBtn = btn.closest('.tool-dropdown-anchor')?.querySelector('[data-analyze-tool]');
            const toolId = toolBtn?.getAttribute('data-analyze-tool');
            btn.disabled = disabledTools.has(toolId) || (selectedRequiredActions.has(actionId) && selected === 0);
        });

        this._setAnalyzeDropdown(this.analyzeState.activeDropdown);
    }

    _setAnalyzeDropdown(toolId) {
        this.analyzeState.activeDropdown = toolId;
        this.shadowRoot.querySelectorAll('[data-analyze-dropdown]').forEach((dropdown) => {
            dropdown.classList.toggle('visible', dropdown.getAttribute('data-analyze-dropdown') === toolId);
        });
        this.shadowRoot.querySelectorAll('[data-analyze-tool]').forEach((btn) => {
            btn.setAttribute('aria-expanded', btn.getAttribute('data-analyze-tool') === toolId ? 'true' : 'false');
        });
    }

    _closeAnalyzeModal() {
        if (this.analyzeState.promptSaving) return;
        if (this.analyzeState._modalType === 'prompts') {
            this._promptLoadRequestId++;
        }
        this.analyzeState.modalVisible = false;
        this.analyzeState.modalFooter = '';
        this.analyzeState._modalType = null;
        this.analyzeState.modalSkillId = null;
        this.analyzeState.modalExpandedTestCaseIndex = null;
        this.analyzeState.promptSaving = false;
        this._pendingDeleteSkillIds = null;
        this._pendingExportSkillIds = null;
        this._pendingExportActionId = null;
        this.render();
    }

    _bindAnalyzeEvents() {
        bindDropdownSelects(this.shadowRoot);
        const $ = (sel) => this.shadowRoot.querySelector(sel);
        const $$ = (sel) => this.shadowRoot.querySelectorAll(sel);

        const analyzeSearch = $('[data-analyze-search]');
        if (analyzeSearch) {
            analyzeSearch.addEventListener('input', (e) => {
                this.analyzeState.query = e.target.value;
                this.analyzeState.page = 1;
                this._updateAnalyzeScrollArea();
            });
        }
        $('[data-analyze-clear]')?.addEventListener('click', () => {
            this.analyzeState.query = '';
            this.analyzeState.page = 1;
            this._updateAnalyzeScrollArea();
        });

        // Sort by
        $('[data-analyze-sort]')?.addEventListener('change', (e) => {
            this.analyzeState.sortBy = e.target.value;
            this.analyzeState.page = 1;
            this._updateAnalyzeScrollArea();
        });

        // Select all / deselect all
        $('[data-analyze-select-all]')?.addEventListener('click', () => {
            // 全选所有匹配的技能，而非仅当前页
            this._getAnalyzeFilteredSkills().forEach((s) => this.analyzeState.selected.add(s.id));
            this._updateAnalyzeScrollArea();
        });
        // Select current page
        $('[data-analyze-select-page]')?.addEventListener('click', () => {
            const filtered = this._getAnalyzeFilteredSkills();
            const state = this.analyzeState;
            const start = (state.page - 1) * state.pageSize;
            const visible = filtered.slice(start, start + state.pageSize);
            visible.forEach((s) => state.selected.add(s.id));
            this._updateAnalyzeScrollArea();
        });
        $('[data-analyze-deselect-all]')?.addEventListener('click', () => {
            // 取消全选所有已选技能
            this.analyzeState.selected.clear();
            this._updateAnalyzeScrollArea();
        });

        // Toolbar dropdown toggles
        $$('[data-analyze-tool]').forEach((btn) => {
            if (btn.dataset.analyzeToolBound === '1') return;
            btn.dataset.analyzeToolBound = '1';
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                // 禁用状态下不处理
                if (btn.disabled) return;
                const toolId = btn.getAttribute('data-analyze-tool');
                this._setAnalyzeDropdown(this.analyzeState.activeDropdown === toolId ? null : toolId);
            });
        });

        // Toolbar dropdown items
        $$('[data-analyze-action]').forEach((btn) => {
            if (btn.dataset.analyzeActionBound === '1') return;
            btn.dataset.analyzeActionBound = '1';
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (btn.disabled) return;
                const actionId = btn.getAttribute('data-analyze-action');
                this._setAnalyzeDropdown(null);
                this._handleAnalyzeAction(actionId);
            });
        });

        // Concurrency input
        $('[data-analyze-concurrency]')?.addEventListener('change', (e) => {
            const val = parseInt(e.target.value, 10);
            if (val >= 1 && val <= 10) {
                this.analyzeState.concurrency = val;
            } else {
                e.target.value = this.analyzeState.concurrency;
            }
        });

        // Timeout input (minutes)
        $('[data-analyze-timeout-minutes]')?.addEventListener('change', (e) => {
            const raw = e.target.value.trim();
            if (raw === '') {
                this.analyzeState.timeoutMinutes = null;
                return;
            }
            const val = Number(raw);
            if (Number.isFinite(val) && val > 0) {
                this.analyzeState.timeoutMinutes = val;
            } else {
                e.target.value = this.analyzeState.timeoutMinutes ?? '';
            }
        });

        this._syncAnalyzeToolbarState();
        this._bindAnalyzeScrollAreaEvents();
        this._bindAnalyzeModalEvents();
    }

    _bindAnalyzeScrollAreaEvents() {
        bindDropdownSelects(this.shadowRoot);
        const root = this.shadowRoot.querySelector('#panel-analyze .analyze-scroll-area');
        if (!root) return;
        const $ = (sel) => root.querySelector(sel);
        const $$ = (sel) => root.querySelectorAll(sel);

        // Checkbox toggle — 仅点击复选框区域时切换选中状态
        $$('[data-analyze-skill]').forEach((el) => {
            const checkbox = el.querySelector('.analyze-checkbox');
            if (checkbox) {
                checkbox.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const skillId = el.getAttribute('data-analyze-skill');
                    if (this.analyzeState.selected.has(skillId)) {
                        this.analyzeState.selected.delete(skillId);
                    } else {
                        this.analyzeState.selected.add(skillId);
                    }
                    this._updateAnalyzeScrollArea();
                });
            }
            // 行点击（排除按钮、复选框）：打开技能详情
            el.addEventListener('click', (e) => {
                if (e.target.closest('button, .analyze-checkbox')) return;
                const skillId = el.getAttribute('data-analyze-skill');
                this.showSkillDetail(skillId);
            });
        });

        // Stop analysis button
        $('[data-analyze-stop]')?.addEventListener('click', async (e) => {
            e.stopPropagation();
            try {
                const api = getSkillsAPI();
                await api?.stopAnalysis?.();
            } catch (err) {
                console.error('[SkillMgr] stopAnalysis failed:', err);
            }
        });

        // View dependencies / test cases buttons
        $$('[data-view-deps]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const skillId = btn.getAttribute('data-view-deps');
                this._showDependenciesModal(skillId);
            });
        });
        $$('[data-view-tests]').forEach((btn) => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const skillId = btn.getAttribute('data-view-tests');
                if (!skillId) return;
                await this._loadExistingMetadatas();
                this._showTestCasesModal(skillId);
            });
        });
        $$('[data-view-error]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const skillId = btn.getAttribute('data-view-error');
                this._showErrorModal(skillId);
            });
        });

        // Pagination
        $('[data-analyze-page="first"]')?.addEventListener('click', () => {
            this.analyzeState.page = 1;
            this._updateAnalyzeScrollArea();
        });
        $('[data-analyze-page="prev"]')?.addEventListener('click', () => {
            if (this.analyzeState.page > 1) {
                this.analyzeState.page--;
                this._updateAnalyzeScrollArea();
            }
        });
        $('[data-analyze-page="next"]')?.addEventListener('click', () => {
            const filtered = this._getAnalyzeFilteredSkills();
            const totalPages = Math.ceil(filtered.length / this.analyzeState.pageSize) || 1;
            if (this.analyzeState.page < totalPages) {
                this.analyzeState.page++;
                this._updateAnalyzeScrollArea();
            }
        });
        $('[data-analyze-page="last"]')?.addEventListener('click', () => {
            const filtered = this._getAnalyzeFilteredSkills();
            const totalPages = Math.ceil(filtered.length / this.analyzeState.pageSize) || 1;
            this.analyzeState.page = totalPages;
            this._updateAnalyzeScrollArea();
        });
        const jumpInput = $('[data-analyze-page-jump]');
        if (jumpInput) {
            const doJump = () => {
                const filtered = this._getAnalyzeFilteredSkills();
                const totalPages = Math.ceil(filtered.length / this.analyzeState.pageSize) || 1;
                let v = parseInt(jumpInput.value, 10);
                if (isNaN(v) || v < 1) v = 1;
                if (v > totalPages) v = totalPages;
                jumpInput.value = v;
                if (v !== this.analyzeState.page) {
                    this.analyzeState.page = v;
                    this._updateAnalyzeScrollArea();
                }
            };
            jumpInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.isComposing) {
                    e.preventDefault();
                    doJump();
                }
            });
            jumpInput.addEventListener('blur', () => {
                // 失焦时恢复为当前页码（用户必须按回车确认）
                jumpInput.value = this.analyzeState.page;
            });
        }
        $('[data-analyze-page-size]')?.addEventListener('change', (e) => {
            this.analyzeState.pageSize = parseInt(e.target.value, 10);
            this.analyzeState.page = 1;
            this._updateAnalyzeScrollArea();
        });
    }

    _bindAnalyzeModalEvents() {
        const $ = (sel) => this.shadowRoot.querySelector(sel);
        const $$ = (sel) => this.shadowRoot.querySelectorAll(sel);

        // Modal close
        $('#analyze-modal-close')?.addEventListener('click', () => this._closeAnalyzeModal());
        const analyzeModalOverlay = $('#analyze-modal-overlay');
        if (analyzeModalOverlay) {
            bindOverlayDismiss(analyzeModalOverlay, () => this._closeAnalyzeModal());
        }

        // Modal footer buttons
        $('[data-modal-cancel]')?.addEventListener('click', () => this._closeAnalyzeModal());
        $('[data-modal-confirm-delete]')?.addEventListener('click', () => {
            this._executeDeleteMeta();
        });
        $('[data-modal-confirm-export]')?.addEventListener('click', () => {
            this._executeExportWithOptions();
        });
        $('[data-modal-save-prompts]')?.addEventListener('click', () => {
            this._savePromptManager();
        });

        this._bindPromptManagerEvents();

        // Accordion toggle for test cases
        $$('[data-accordion-toggle]').forEach((header) => {
            header.addEventListener('click', (e) => {
                e.stopPropagation();
                const index = header.getAttribute('data-accordion-toggle');
                const body = this.shadowRoot.querySelector(`[data-accordion-body="${index}"]`);
                const arrow = header.querySelector('.accordion-arrow');
                if (body) {
                    const isOpen = body.style.display !== 'none';
                    body.style.display = isOpen ? 'none' : 'block';
                    if (arrow) arrow.style.transform = isOpen ? 'rotate(0deg)' : 'rotate(90deg)';
                }
            });
        });

        // Goto task button
        $$('[data-goto-task]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const taskId = btn.getAttribute('data-goto-task');
                if (taskId) {
                    window.parent.postMessage({ type: 'openTask', taskId }, '*');
                }
            });
        });

        // Rerun single test button
        $$('[data-rerun-skill]').forEach((btn) => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const skillId = btn.getAttribute('data-rerun-skill');
                const testCaseIndex = parseInt(btn.getAttribute('data-rerun-index'), 10);
                if (!skillId || isNaN(testCaseIndex)) return;

                const api = getSkillsAPI();
                if (!api?.runSingleSkillTest) {
                    this._showNotification(this._t('renderer.skill.common.apiUnavailable'));
                    return;
                }

                try {
                    btn.disabled = true;
                    btn.textContent = this._t('renderer.skill.analyze.rerunRunning');
                    const timeoutMs =
                        this.analyzeState.timeoutMinutes === null
                            ? undefined
                            : this.analyzeState.timeoutMinutes * 60_000;
                    const status = await api.runSingleSkillTest(skillId, testCaseIndex, { timeoutMs });
                    // 合并结果到当前状态
                    const existing = this.analyzeState.workerStatus?.results || {};
                    this.analyzeState.workerStatus = { ...status, results: { ...existing, ...status.results } };
                    if (this.analyzeState._modalType === 'testCases' && this.analyzeState.modalSkillId === skillId) {
                        await this._loadExistingMetadatas();
                        this._showTestCasesModal(skillId, testCaseIndex);
                        return;
                    }
                } catch (err) {
                    console.error('[SkillMgr] runSingleSkillTest failed:', err);
                    this._showNotification(
                        this._t('renderer.skill.analyze.rerunFailed', {
                            message: err?.message || this._t('renderer.skill.common.unknownError')
                        })
                    );
                } finally {
                    btn.disabled = false;
                    btn.textContent = this._t('renderer.skill.analyze.rerun');
                }
                this.render();
            });
        });

        // 导出选项模态窗口 - 选项变更事件
        this._bindExportOptionEvents($, $$);
    }

    _capturePromptManagerTextarea() {
        const textarea = this.shadowRoot.querySelector('[data-prompt-textarea]');
        const key = textarea?.getAttribute('data-prompt-textarea');
        if (!key) return;
        this.analyzeState.prompts[key] = textarea.value;
    }

    _updatePromptManagerContent() {
        this.analyzeState.modalContent = this._renderPromptManagerContent();
        const body = this.shadowRoot.querySelector('.analyze-modal-body');
        if (!body) {
            this.render();
            return;
        }
        body.innerHTML = this.analyzeState.modalContent;
        this._bindPromptManagerEvents(body);
    }

    _bindPromptManagerEvents(root = this.shadowRoot) {
        root.querySelectorAll('[data-prompt-tab]').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (btn.disabled) return;
                const tabId = btn.getAttribute('data-prompt-tab');
                if (!tabId || this.analyzeState.promptActiveTab === tabId) return;
                this._capturePromptManagerTextarea();
                this.analyzeState.promptActiveTab = tabId;
                this._updatePromptManagerContent();
            });
        });

        const textarea = root.querySelector('[data-prompt-textarea]');
        textarea?.addEventListener('input', (e) => {
            const key = e.target.getAttribute('data-prompt-textarea');
            if (!key) return;
            this.analyzeState.prompts[key] = e.target.value;
        });
    }

    /**
     * 绑定导出元数据选项表单的事件。
     */
    _bindExportOptionEvents($, $$) {
        // 依赖信息复选框
        const depCheckbox = $('[data-export-opt="includeDependencies"]');
        if (depCheckbox) {
            depCheckbox.addEventListener('change', (e) => {
                this.analyzeState.exportOptions.includeDependencies = e.target.checked;
            });
        }

        // 测试用例单选按钮
        const testCaseRadios = $$('[data-export-opt="includeTestCases"]');
        const resultCheckbox = $('[data-export-opt="includeTestResults"]');
        const resultLabel = resultCheckbox?.closest('.export-option-checkbox');

        testCaseRadios.forEach((radio) => {
            radio.addEventListener('change', (e) => {
                const value = e.target.value;
                this.analyzeState.exportOptions.includeTestCases = value;

                // 直接操作 DOM 更新"包含运行结果"的禁用状态，避免重新渲染导致闪烁
                if (resultCheckbox && resultLabel) {
                    if (value === 'none') {
                        this.analyzeState.exportOptions.includeTestResults = false;
                        resultCheckbox.checked = false;
                        resultCheckbox.disabled = true;
                        resultLabel.classList.add('export-option-disabled');
                    } else {
                        resultCheckbox.disabled = false;
                        resultLabel.classList.remove('export-option-disabled');
                    }
                }
            });
        });

        // 运行结果复选框 - 复用上面已查询的 resultCheckbox
        if (resultCheckbox) {
            resultCheckbox.addEventListener('change', (e) => {
                this.analyzeState.exportOptions.includeTestResults = e.target.checked;
            });
        }
    }

    /**
     * 处理分析工具栏的动作。
     */
    async _handleAnalyzeAction(actionId) {
        console.log('[SkillMgr] _handleAnalyzeAction called:', actionId);
        const allSkills = [...this.skills];
        let skillIds = [];

        switch (actionId) {
            case 'analyze-deps-selected':
                skillIds = [...this.analyzeState.selected];
                if (skillIds.length === 0) {
                    console.warn('[SkillMgr] analyze-deps-selected: no skills selected');
                    this._showNotification(this._t('renderer.skill.analyze.selectFirst'));
                    return;
                }
                break;
            case 'analyze-deps-all':
                skillIds = allSkills.map((s) => s.id);
                console.log('[SkillMgr] analyze-deps-all: analyzing', skillIds.length, 'skills');
                break;
            case 'gen-test-selected':
                skillIds = [...this.analyzeState.selected];
                if (skillIds.length === 0) {
                    this._showNotification(this._t('renderer.skill.analyze.selectFirstTestgen'));
                    return;
                }
                break;
            case 'gen-test-all':
                skillIds = allSkills.map((s) => s.id);
                break;
            case 'run-test-selected':
            case 'run-test-all':
            case 'run-test-unpassed-selected':
            case 'run-test-unpassed-all':
                this._handleRunTests(actionId);
                return;
            case 'show-test-report':
                await this._showSelectedTestReportModal();
                return;
            case 'refresh-metadata':
                await this._loadExistingMetadatas();
                this.render();
                return;
            case 'export-meta-selected':
            case 'export-meta-all':
                this._handleExportMeta(actionId);
                return;
            case 'export-analyze-html':
                await this._handleExportAnalyzePage();
                return;
            case 'import-meta':
                this._handleImportMeta();
                return;
            case 'manage-prompts':
                this._showPromptManagerModal();
                return;
            case 'delete-meta-selected':
            case 'delete-meta-all':
                this._handleDeleteMeta(actionId);
                return;
            default:
                console.log('[SkillMgr] unhandled action:', actionId);
                this.render();
                return;
        }

        if (skillIds.length === 0) {
            this.render();
            return;
        }

        const isTestGen = actionId === 'gen-test-selected' || actionId === 'gen-test-all';
        const isTestRun = actionId === 'run-test-selected' || actionId === 'run-test-all';
        console.log(
            `[SkillMgr] calling ${isTestRun ? 'runSkillTests' : isTestGen ? 'generateSkillTests' : 'analyzeSkillDependencies'} with`,
            skillIds.length,
            'skills'
        );
        try {
            const api = getSkillsAPI();
            const fn = isTestRun
                ? api?.runSkillTests
                : isTestGen
                  ? api?.generateSkillTests
                  : api?.analyzeSkillDependencies;
            if (!fn) {
                this._showNotification(this._t('renderer.skill.common.apiUnavailable'));
                this.render();
                return;
            }
            const status = await fn(skillIds, this.analyzeState.concurrency);
            console.log(
                `[SkillMgr] ${isTestRun ? 'runSkillTests' : isTestGen ? 'generateSkillTests' : 'analyzeSkillDependencies'} returned:`,
                JSON.stringify(status)
            );
            const existing = this.analyzeState.workerStatus?.results || {};
            this.analyzeState.workerStatus = { ...status, results: { ...existing, ...status.results } };
        } catch (err) {
            console.error('[SkillMgr] analyzeSkillDependencies failed:', err);
            this._showNotification(
                this._t('renderer.skill.analyze.startFailed', {
                    message: err?.message || this._t('renderer.skill.common.unknownError')
                })
            );
        }
        this.render();
    }

    /**
     * 处理导出独立 HTML 页面操作。
     */
    async _handleExportAnalyzePage() {
        try {
            const result = await window.fsAPI.saveFile({
                title: this._t('renderer.skill.export.htmlDialogTitle'),
                defaultPath: `skills-analysis-${new Date().toISOString().slice(0, 10)}.html`,
                filters: [{ name: 'HTML', extensions: ['html'] }]
            });
            if (result.canceled || !result.filePath) return;

            const api = getSkillsAPI();
            if (!api?.exportAnalyzePage) {
                this._showNotification(this._t('renderer.skill.common.apiUnavailable'));
                return;
            }

            const skillIds = [...this.analyzeState.selected];
            const exportResult = await api.exportAnalyzePage(result.filePath, skillIds);
            this._showExportResultModal({
                success: exportResult.success,
                successCount:
                    exportResult.success && typeof exportResult.skillCount === 'number'
                        ? exportResult.skillCount
                        : exportResult.success
                          ? skillIds.length
                          : 0,
                errorCount: exportResult.success ? 0 : 1,
                errors: exportResult.error ? [exportResult.error] : []
            });
        } catch (err) {
            console.error('[SkillMgr] exportAnalyzePage failed:', err);
            this._showExportResultModal({
                success: false,
                successCount: 0,
                errorCount: 1,
                errors: [err?.message || this._t('renderer.skill.common.unknownError')]
            });
        }
    }

    /**
     * 处理运行测试操作。
     */
    async _handleRunTests(actionId) {
        const allSkills = [...this.skills];
        let skillIds;
        const selectedOnly = actionId === 'run-test-selected' || actionId === 'run-test-unpassed-selected';
        const unpassedOnly = actionId === 'run-test-unpassed-selected' || actionId === 'run-test-unpassed-all';

        if (selectedOnly) {
            skillIds = [...this.analyzeState.selected];
            if (skillIds.length === 0) {
                this._showNotification(this._t('renderer.skill.analyze.selectFirstRunTest'));
                return;
            }
        } else {
            skillIds = allSkills.map((s) => s.id);
        }

        console.log(
            `[SkillMgr] ${unpassedOnly ? 'runUnpassedSkillTests' : 'runSkillTests'}:`,
            skillIds.length,
            'skills'
        );
        try {
            const api = getSkillsAPI();
            const fn = unpassedOnly ? api?.runUnpassedSkillTests : api?.runSkillTests;
            if (!fn) {
                this._showNotification(this._t('renderer.skill.common.apiUnavailable'));
                this.render();
                return;
            }
            const timeoutMs =
                this.analyzeState.timeoutMinutes === null ? undefined : this.analyzeState.timeoutMinutes * 60_000;
            const status = await fn(skillIds, this.analyzeState.concurrency, { timeoutMs });
            console.log(
                `[SkillMgr] ${unpassedOnly ? 'runUnpassedSkillTests' : 'runSkillTests'} returned:`,
                JSON.stringify(status)
            );
            const existing = this.analyzeState.workerStatus?.results || {};
            this.analyzeState.workerStatus = { ...status, results: { ...existing, ...status.results } };
        } catch (err) {
            console.error(`[SkillMgr] ${unpassedOnly ? 'runUnpassedSkillTests' : 'runSkillTests'} failed:`, err);
            const key = 'renderer.skill.analyze.noRunnableCases';
            const message =
                err?.message === zhCn[key]
                    ? this._t(key)
                    : err?.message || this._t('renderer.skill.common.unknownError');
            this._showNotification(this._t('renderer.skill.analyze.testStartFailed', { message }));
        }
        this.render();
    }

    /**
     * 处理导出元数据操作 - 弹出导出选项模态窗口。
     */
    async _handleExportMeta(actionId) {
        const allSkills = [...this.skills];
        let skillIds;

        if (actionId === 'export-meta-selected') {
            skillIds = [...this.analyzeState.selected];
            if (skillIds.length === 0) {
                this._showNotification(this._t('renderer.skill.analyze.selectFirstExport'));
                return;
            }
        } else {
            skillIds = allSkills.map((s) => s.id);
        }

        // 存储待导出的 skillIds 和 actionId，供模态窗口确认后使用
        this._pendingExportSkillIds = skillIds;
        this._pendingExportActionId = actionId;

        // 重置导出选项为默认值
        this.analyzeState.exportOptions = {
            includeDependencies: true,
            includeTestCases: 'all',
            includeTestResults: true
        };

        // 显示导出选项模态窗口
        this._showExportOptionsModal();
    }

    /**
     * 显示导出元数据选项模态窗口。
     */
    _showExportOptionsModal() {
        const opts = this.analyzeState.exportOptions;
        const testNone = opts.includeTestCases === 'none';

        this.analyzeState.modalTitle = this._t('renderer.skill.export.modalTitle');
        this.analyzeState.modalContent = `
            <div class="export-options-form">
                <div class="export-option-row">
                    <label class="export-option-checkbox">
                        <input type="checkbox" data-export-opt="includeDependencies"
                            ${opts.includeDependencies ? 'checked' : ''}>
                        <span>${this._t('renderer.skill.export.includeDeps')}</span>
                    </label>
                </div>
                <div class="export-option-row">
                    <div class="export-option-label">${this._t('renderer.skill.export.testCases')}</div>
                    <div class="export-option-radio-group">
                        <label class="export-option-radio">
                            <input type="radio" name="exportTestCases" value="all"
                                data-export-opt="includeTestCases"
                                ${opts.includeTestCases === 'all' ? 'checked' : ''}>
                            <span>${this._t('renderer.skill.export.testAll')}</span>
                        </label>
                        <label class="export-option-radio">
                            <input type="radio" name="exportTestCases" value="passed"
                                data-export-opt="includeTestCases"
                                ${opts.includeTestCases === 'passed' ? 'checked' : ''}>
                            <span>${this._t('renderer.skill.export.testPassed')}</span>
                        </label>
                        <label class="export-option-radio">
                            <input type="radio" name="exportTestCases" value="none"
                                data-export-opt="includeTestCases"
                                ${testNone ? 'checked' : ''}>
                            <span>${this._t('renderer.skill.export.testNone')}</span>
                        </label>
                    </div>
                </div>
                <div class="export-option-row">
                    <label class="export-option-checkbox ${testNone ? 'export-option-disabled' : ''}">
                        <input type="checkbox" data-export-opt="includeTestResults"
                            ${opts.includeTestResults ? 'checked' : ''}
                            ${testNone ? 'disabled' : ''}>
                        <span>${this._t('renderer.skill.export.includeResults')}</span>
                    </label>
                </div>
            </div>`;
        this.analyzeState.modalFooter = `
            <button type="button" class="analyze-modal-btn analyze-modal-btn-cancel" data-modal-cancel>${this._t('renderer.skill.common.cancel')}</button>
            <button type="button" class="analyze-modal-btn analyze-modal-btn-primary" data-modal-confirm-export>${this._t('renderer.skill.export.button')}</button>`;

        this.analyzeState.modalVisible = true;
        this.analyzeState._modalType = 'export';
        this.render();
    }

    /**
     * 导出选项模态确认后，打开保存对话框并执行导出。
     */
    async _executeExportWithOptions() {
        this.analyzeState.modalVisible = false;
        this.analyzeState.modalFooter = '';
        this.analyzeState._modalType = null;
        this.render();

        const skillIds = this._pendingExportSkillIds;
        if (!skillIds || skillIds.length === 0) return;

        try {
            // 打开保存对话框
            const result = await window.fsAPI.saveFile({
                title: this._t('renderer.skill.export.dialogTitle'),
                defaultPath: `skill-metadata-${new Date().toISOString().slice(0, 10)}.zip`,
                filters: [{ name: 'ZIP', extensions: ['zip'] }]
            });
            if (result.canceled || !result.filePath) return;

            const api = getSkillsAPI();
            if (!api?.exportSkillMetadatas) {
                this._showNotification(this._t('renderer.skill.common.apiUnavailable'));
                return;
            }

            const exportResult = await api.exportSkillMetadatas(
                skillIds,
                result.filePath,
                this.analyzeState.exportOptions
            );
            this._showExportResultModal(exportResult);
        } catch (err) {
            console.error('[SkillMgr] exportSkillMetadatas failed:', err);
            this._showExportResultModal({
                success: false,
                successCount: 0,
                errorCount: 1,
                errors: [err?.message || this._t('renderer.skill.common.unknownError')]
            });
        } finally {
            this._pendingExportSkillIds = null;
        }
    }

    /**
     * 显示导出结果模态弹窗。
     */
    _showExportResultModal(result) {
        if (result.success) {
            this.analyzeState.modalVisible = true;
            this.analyzeState.modalTitle = this._t('renderer.skill.export.success.title');
            this.analyzeState.modalContent = `
                <div style="padding:16px 0;">
                    <div style="font-size:15px;color:#1d1d1f;font-weight:600;">${this._t('renderer.skill.export.success.message', { count: result.successCount })}</div>
                    ${result.errorCount > 0 ? `<div style="font-size:12px;color:#E06060;margin-top:8px;">${this._t('renderer.skill.export.success.failedSuffix', { count: result.errorCount })}</div>` : ''}
                </div>`;
        } else {
            this.analyzeState.modalVisible = true;
            this.analyzeState.modalTitle = this._t('renderer.skill.export.failed.title');
            this.analyzeState.modalContent = `
                <div style="padding:16px 0;">
                    <div style="font-size:15px;color:#E06060;font-weight:600;">${this._t('renderer.skill.export.failed.title')}</div>
                    <div style="font-size:12px;color:#999;margin-top:8px;max-height:120px;overflow-y:auto;">
                        ${(result.errors || []).map((e) => `<div>• ${escapeHtml(e)}</div>`).join('')}
                    </div>
                </div>`;
        }
        this.analyzeState.modalFooter = `
            <button type="button" class="analyze-modal-btn analyze-modal-btn-primary" data-modal-cancel>${this._t('renderer.skill.common.confirm')}</button>`;
        this.analyzeState._modalType = null;
        this.render();
    }

    /**
     * 处理导入元数据操作。
     */
    async _handleImportMeta() {
        try {
            // 打开文件选择对话框
            const filePaths = await window.fsAPI.selectFile();
            if (!filePaths || filePaths.length === 0) return;

            const zipPath = filePaths[0];
            if (!zipPath.toLowerCase().endsWith('.zip')) {
                this._showNotification(this._t('renderer.skill.export.selectZip'));
                return;
            }

            // 等待一帧，确保 native 文件对话框已完全关闭再弹出模态窗口
            await new Promise((r) => setTimeout(r, 100));

            // 显示导入进度模态框
            this._openMetaImportModal(zipPath);

            const api = getSkillsAPI();
            if (!api?.importSkillMetadatas) {
                this._closeMetaImportModal();
                this._showNotification(this._t('renderer.skill.common.apiUnavailable'));
                return;
            }

            // 更新进度
            this.metaImport.phase = 'importing';
            this._updateMetaImportModal();

            const result = await api.importSkillMetadatas(zipPath);

            // 显示结果
            this.metaImport.phase = 'complete';
            this.metaImport.result = result;
            this._updateMetaImportModal();
        } catch (err) {
            console.error('[SkillMgr] importSkillMetadatas failed:', err);
            this.metaImport.phase = 'complete';
            this.metaImport.result = {
                success: false,
                successCount: 0,
                failedCount: 1,
                skippedCount: 0,
                details: [],
                error: err?.message || this._t('renderer.skill.common.unknownError')
            };
            this._updateMetaImportModal();
        }
    }

    _getPromptTabs() {
        return [
            {
                id: 'dependencyAnalysis',
                label: this._t('renderer.skill.prompts.deps.label'),
                title: this._t('renderer.skill.prompts.deps.title'),
                hint: this._t('renderer.skill.prompts.deps.hint'),
                placeholder: this._t('renderer.skill.prompts.deps.placeholder')
            },
            {
                id: 'testGeneration',
                label: this._t('renderer.skill.prompts.testgen.label'),
                title: this._t('renderer.skill.prompts.testgen.title'),
                hint: this._t('renderer.skill.prompts.testgen.hint'),
                placeholder: this._t('renderer.skill.prompts.testgen.placeholder')
            },
            {
                id: 'testRun',
                label: this._t('renderer.skill.prompts.testrun.label'),
                title: this._t('renderer.skill.prompts.testrun.title'),
                hint: this._t('renderer.skill.prompts.testrun.hint'),
                placeholder: this._t('renderer.skill.prompts.testrun.placeholder')
            },
            {
                id: 'runtimeDependencyAnalysis',
                label: this._t('renderer.skill.prompts.runtime.label'),
                title: this._t('renderer.skill.prompts.runtime.title'),
                hint: this._t('renderer.skill.prompts.runtime.hint'),
                placeholder: this._t('renderer.skill.prompts.runtime.placeholder')
            }
        ];
    }

    _renderPromptManagerFooter() {
        return `
            <button type="button" class="analyze-modal-btn analyze-modal-btn-cancel" data-modal-cancel ${this.analyzeState.promptSaving ? 'disabled' : ''}>${this._t('renderer.skill.common.cancel')}</button>
            <button type="button" class="analyze-modal-btn analyze-modal-btn-primary" data-modal-save-prompts ${this.analyzeState.promptSaving ? 'disabled' : ''}>${this.analyzeState.promptSaving ? this._t('renderer.skill.common.saving') : this._t('renderer.skill.common.save')}</button>`;
    }

    _renderPromptManagerContent() {
        const tabs = this._getPromptTabs();
        const activeTab = tabs.find((tab) => tab.id === this.analyzeState.promptActiveTab) || tabs[0];
        const prompts = this.analyzeState.prompts || {};
        const value = prompts[activeTab.id] || '';

        return `
            <div class="prompt-manager">
                <div class="prompt-tabs">
                    ${tabs
                        .map(
                            (tab) =>
                                `<button type="button" class="prompt-tab-btn ${tab.id === activeTab.id ? 'active' : ''}" data-prompt-tab="${escapeHtml(tab.id)}" ${this.analyzeState.promptSaving ? 'disabled' : ''}>${escapeHtml(tab.label)}</button>`
                        )
                        .join('')}
                </div>
                <div class="prompt-editor">
                    <div class="prompt-editor-title">${escapeHtml(activeTab.title)}</div>
                    <div class="prompt-editor-hint">${escapeHtml(activeTab.hint)}</div>
                    <textarea class="prompt-textarea" data-prompt-textarea="${escapeHtml(activeTab.id)}" placeholder="${escapeHtml(activeTab.placeholder)}" ${this.analyzeState.promptSaving ? 'disabled' : ''}>${escapeHtml(value)}</textarea>
                </div>
            </div>`;
    }

    async _showPromptManagerModal() {
        const requestId = ++this._promptLoadRequestId;
        this.analyzeState.promptSaving = false;
        this.analyzeState.promptActiveTab = 'dependencyAnalysis';
        this.analyzeState.modalTitle = this._t('renderer.skill.prompts.title');
        this.analyzeState.modalContent =
            '<div class="prompt-loading">' + this._t('renderer.skill.common.loading') + '</div>';
        this.analyzeState.modalFooter = this._renderPromptManagerFooter();
        this.analyzeState.modalVisible = true;
        this.analyzeState._modalType = 'prompts';
        this.render();

        try {
            const api = getSkillsAPI();
            if (!api?.getAnalysisPrompts) {
                throw new Error(this._t('renderer.skill.common.apiUnavailable'));
            }
            const prompts = await api.getAnalysisPrompts();
            if (
                requestId !== this._promptLoadRequestId ||
                this.analyzeState._modalType !== 'prompts' ||
                !this.analyzeState.modalVisible
            ) {
                return;
            }
            this.analyzeState.prompts = {
                dependencyAnalysis: prompts?.dependencyAnalysis || '',
                testGeneration: prompts?.testGeneration || '',
                testRun: prompts?.testRun || '',
                runtimeDependencyAnalysis: prompts?.runtimeDependencyAnalysis || ''
            };
            this.analyzeState.modalContent = this._renderPromptManagerContent();
        } catch (err) {
            if (
                requestId !== this._promptLoadRequestId ||
                this.analyzeState._modalType !== 'prompts' ||
                !this.analyzeState.modalVisible
            ) {
                return;
            }
            this.analyzeState.modalContent = `
                <div style="padding:16px 0;color:#E06060;font-size:13px;">
                    ${this._t('renderer.skill.prompts.loadFailed', { message: escapeHtml(err?.message || this._t('renderer.skill.common.unknownError')) })}
                </div>`;
        }
        this.analyzeState.modalFooter = this._renderPromptManagerFooter();
        this.render();
    }

    async _savePromptManager() {
        if (this.analyzeState.promptSaving) return;

        try {
            const api = getSkillsAPI();
            if (!api?.saveAnalysisPrompts) {
                throw new Error(this._t('renderer.skill.common.apiUnavailable'));
            }

            this.analyzeState.promptSaving = true;
            this.analyzeState.modalFooter = this._renderPromptManagerFooter();
            this.render();

            const saved = await api.saveAnalysisPrompts(this.analyzeState.prompts);
            this.analyzeState.prompts = {
                dependencyAnalysis: saved?.dependencyAnalysis || '',
                testGeneration: saved?.testGeneration || '',
                testRun: saved?.testRun || '',
                runtimeDependencyAnalysis: saved?.runtimeDependencyAnalysis || ''
            };
            this.analyzeState.modalVisible = false;
            this.analyzeState.modalFooter = '';
            this.analyzeState._modalType = null;
            this.analyzeState.promptSaving = false;
            this._showNotification(this._t('renderer.skill.prompts.saved'));
        } catch (err) {
            this.analyzeState.promptSaving = false;
            this.analyzeState.modalContent = `
                ${this._renderPromptManagerContent()}
                <div style="margin-top:12px;color:#E06060;font-size:12px;">${this._t('renderer.skill.prompts.saveFailed', { message: escapeHtml(err?.message || this._t('renderer.skill.common.unknownError')) })}</div>`;
            this.analyzeState.modalFooter = this._renderPromptManagerFooter();
        }
        this.render();
    }

    /**
     * 处理删除元数据操作。
     */
    async _handleDeleteMeta(actionId) {
        const allSkills = [...this.skills];
        let skillIds;
        let confirmMsg;

        if (actionId === 'delete-meta-selected') {
            skillIds = [...this.analyzeState.selected];
            if (skillIds.length === 0) {
                this._showNotification(this._t('renderer.skill.analyze.selectFirstDeleteMeta'));
                return;
            }
            confirmMsg = this._t('renderer.skill.metaDelete.confirmSelected', { count: skillIds.length });
        } else {
            skillIds = allSkills.map((s) => s.id);
            confirmMsg = this._t('renderer.skill.metaDelete.confirmAll', { count: skillIds.length });
        }

        // 显示确认弹窗
        this.analyzeState.modalVisible = true;
        this.analyzeState.modalTitle = this._t('renderer.skill.metaDelete.title');
        this.analyzeState.modalContent = `<div style="padding:8px 0;font-size:14px;line-height:1.8;">${confirmMsg}</div>`;
        this.analyzeState.modalFooter = `
            <button type="button" class="analyze-modal-footer-btn btn-cancel" data-modal-cancel>${this._t('renderer.skill.common.cancel')}</button>
            <button type="button" class="analyze-modal-footer-btn btn-danger" data-modal-confirm-delete>${this._t('renderer.skill.metaDelete.confirmButton')}</button>`;
        this.analyzeState._modalType = 'delete';
        this._pendingDeleteSkillIds = skillIds;
        this.render();
    }

    /**
     * 执行实际的元数据删除（确认弹窗回调）。
     */
    async _executeDeleteMeta() {
        const skillIds = this._pendingDeleteSkillIds || [];
        this._pendingDeleteSkillIds = null;
        this.analyzeState.modalVisible = false;
        this.analyzeState.modalFooter = '';
        this.analyzeState._modalType = null;
        this.render();

        try {
            const api = getSkillsAPI();
            if (!api?.deleteSkillMetadatas) {
                this._showNotification(this._t('renderer.skill.common.apiUnavailable'));
                return;
            }

            const result = await api.deleteSkillMetadatas(skillIds);
            const msg =
                this._t('renderer.skill.metaDelete.done', { deleted: result.deleted }) +
                (result.notFound > 0
                    ? this._t('renderer.skill.metaDelete.notFoundSuffix', { count: result.notFound })
                    : '') +
                (result.errors.length > 0
                    ? this._t('renderer.skill.metaDelete.failedSuffix', { count: result.errors.length })
                    : '');
            this._showNotification(msg);

            // 刷新分析面板中的元数据展示
            this._loadExistingMetadatas();
        } catch (err) {
            console.error('[SkillMgr] deleteSkillMetadatas failed:', err);
            this._showNotification(
                this._t('renderer.skill.metaDelete.failed', {
                    message: err?.message || this._t('renderer.skill.common.unknownError')
                })
            );
        }
    }

    /**
     * 显示依赖项模态弹窗。
     */
    _showDependenciesModal(skillId) {
        const ws = this.analyzeState.workerStatus;
        const result = ws?.results?.[skillId];
        if (!result || !result.dependencies) return;

        const deps = result.dependencies;
        const skill = [...this.skills, ...this.builtinSkills].find((s) => s.id === skillId);
        const skillName = skill?.name || skillId;

        let html = `<div class="analyze-modal-section"><div class="analyze-modal-section-title">${this._t('renderer.skill.deps.of', { name: escapeHtml(skillName) })}</div>`;

        // 环境变量
        if (deps.envVars && deps.envVars.length > 0) {
            html += `<div class="analyze-modal-subsection"><div class="analyze-modal-subsection-title">${this._t('renderer.skill.deps.env')}</div>`;
            html += `<table class="analyze-modal-table"><thead><tr><th>${this._t('renderer.skill.deps.col.name')}</th><th>${this._t('renderer.skill.deps.col.required')}</th><th>${this._t('renderer.skill.deps.col.desc')}</th></tr></thead><tbody>`;
            for (const ev of deps.envVars) {
                html += `<tr><td><code>${escapeHtml(ev.name)}</code></td><td>${ev.required ? '✅' : '❌'}</td><td>${escapeHtml(ev.description || '—')}</td></tr>`;
            }
            html += `</tbody></table></div>`;
        }

        // Python 包
        if (deps.pythonPackages && deps.pythonPackages.length > 0) {
            html += `<div class="analyze-modal-subsection"><div class="analyze-modal-subsection-title">${this._t('renderer.skill.deps.python')}</div>`;
            html += `<table class="analyze-modal-table"><thead><tr><th>${this._t('renderer.skill.deps.col.package')}</th><th>${this._t('renderer.skill.deps.col.version')}</th><th>${this._t('renderer.skill.deps.col.desc')}</th></tr></thead><tbody>`;
            for (const pkg of deps.pythonPackages) {
                html += `<tr><td><code>${escapeHtml(pkg.name)}</code></td><td>${escapeHtml(pkg.version || '—')}</td><td>${escapeHtml(pkg.description || '—')}</td></tr>`;
            }
            html += `</tbody></table></div>`;
        }

        // npm 包
        if (deps.npmPackages && deps.npmPackages.length > 0) {
            html += `<div class="analyze-modal-subsection"><div class="analyze-modal-subsection-title">${this._t('renderer.skill.deps.npm')}</div>`;
            html += `<table class="analyze-modal-table"><thead><tr><th>${this._t('renderer.skill.deps.col.package')}</th><th>${this._t('renderer.skill.deps.col.version')}</th><th>${this._t('renderer.skill.deps.col.desc')}</th></tr></thead><tbody>`;
            for (const pkg of deps.npmPackages) {
                html += `<tr><td><code>${escapeHtml(pkg.name)}</code></td><td>${escapeHtml(pkg.version || '—')}</td><td>${escapeHtml(pkg.description || '—')}</td></tr>`;
            }
            html += `</tbody></table></div>`;
        }

        // 二进制命令
        if (deps.binaries && deps.binaries.length > 0) {
            html += `<div class="analyze-modal-subsection"><div class="analyze-modal-subsection-title">${this._t('renderer.skill.deps.commands')}</div>`;
            html += `<table class="analyze-modal-table"><thead><tr><th>${this._t('renderer.skill.deps.col.command')}</th><th>${this._t('renderer.skill.deps.col.desc')}</th></tr></thead><tbody>`;
            for (const bin of deps.binaries) {
                html += `<tr><td><code>${escapeHtml(bin.name)}</code></td><td>${escapeHtml(bin.description || '—')}</td></tr>`;
            }
            html += `</tbody></table></div>`;
        }

        if (
            !deps.envVars?.length &&
            !deps.pythonPackages?.length &&
            !deps.npmPackages?.length &&
            !deps.binaries?.length
        ) {
            html += `<div class="analyze-modal-empty">${this._t('renderer.skill.deps.none')}</div>`;
        }

        html += `</div>`;

        this.analyzeState.modalTitle = this._t('renderer.skill.deps.title');
        this.analyzeState.modalContent = html;
        this.analyzeState.modalFooter = '';
        this.analyzeState.modalVisible = true;
        this.analyzeState._modalType = null;
        this.analyzeState.modalSkillId = null;
        this.analyzeState.modalExpandedTestCaseIndex = null;
        this.analyzeState.promptSaving = false;
        this.render();
    }

    /**
     * 显示错误信息模态弹窗。
     */
    _showErrorModal(skillId) {
        const ws = this.analyzeState.workerStatus;
        const result = ws?.results?.[skillId];
        if (!result || !result.error) return;

        const skill = [...this.skills, ...this.builtinSkills].find((s) => s.id === skillId);
        const skillName = skill?.name || skillId;

        const html = `<div class="analyze-modal-section">
            <div class="analyze-modal-section-title">${this._t('renderer.skill.errorDetail.of', { name: escapeHtml(skillName) })}</div>
            <div class="analyze-modal-error-box">
                <div class="analyze-modal-error-icon">⚠️</div>
                <div class="analyze-modal-error-msg">${escapeHtml(result.error)}</div>
            </div>
        </div>`;

        this.analyzeState.modalTitle = this._t('renderer.skill.errorDetail.title');
        this.analyzeState.modalContent = html;
        this.analyzeState.modalFooter = '';
        this.analyzeState.modalVisible = true;
        this.analyzeState._modalType = null;
        this.analyzeState.modalSkillId = null;
        this.analyzeState.modalExpandedTestCaseIndex = null;
        this.analyzeState.promptSaving = false;
        this.render();
    }

    /**
     * 计算测试用例统计信息字符串。
     * @returns {string} 如 " (共3条，2通过，1失败)" 或空字符串
     */
    _getTestCaseStats(skillResult) {
        if (!skillResult?.testCases || skillResult.testCases.length === 0) return '';
        const tcs = skillResult.testCases;
        const total = tcs.length;
        const passed = tcs.filter((tc) => tc.status === 'passed').length;
        const failed = tcs.filter((tc) => tc.status === 'failed').length;
        return this._t('renderer.skill.testStats.summary', { total, passed, failed });
    }

    _formatTestFailureReasonCategory(category) {
        if (!category) return '';
        const key = TEST_FAILURE_REASON_CATEGORY_KEYS[category];
        return key ? this._t(key) : String(category);
    }

    async _showSelectedTestReportModal() {
        const skillIds = [...this.analyzeState.selected];
        if (skillIds.length === 0) {
            this._showNotification(this._t('renderer.skill.analyze.selectFirstStats'));
            return;
        }

        await this._loadExistingMetadatas();
        const report = buildSelectedSkillTestReportPage({
            t: this._t,
            skillIds,
            skills: this.skills,
            results: this.analyzeState.workerStatus?.results || {}
        });
        if (!report.hasTestInfo) {
            this._showNotification(this._t('renderer.skill.analyze.noTestInfo'));
            return;
        }

        this.analyzeState.modalTitle = this._t('renderer.skill.testStats.title');
        this.analyzeState.modalContent = report.html;
        this.analyzeState.modalFooter = '';
        this.analyzeState.modalVisible = true;
        this.analyzeState._modalType = 'testReport';
        this.analyzeState.modalSkillId = null;
        this.analyzeState.modalExpandedTestCaseIndex = null;
        this.analyzeState.promptSaving = false;
        this.render();
    }

    /**
     * 显示测试用例模态弹窗。
     */
    _showTestCasesModal(skillId, expandedTestCaseIndex = null) {
        const ws = this.analyzeState.workerStatus;
        const result = ws?.results?.[skillId];
        if (!result || !result.testCases) return;

        const testCases = result.testCases;
        const skill = [...this.skills, ...this.builtinSkills].find((s) => s.id === skillId);
        const skillName = skill?.name || skillId;

        const statusLabels = {
            pending: this._t('renderer.skill.testStats.pending'),
            passed: this._t('renderer.skill.testStats.passed'),
            failed: this._t('renderer.skill.testStats.failed'),
            skipped: this._t('renderer.skill.testStats.skipped')
        };

        let html = `<div class="analyze-modal-section"><div class="analyze-modal-section-title">${this._t('renderer.skill.testStats.of', { name: escapeHtml(skillName), count: testCases.length })}</div>`;

        for (const tc of testCases) {
            const promptHtml = renderTestCaseMarkdown(tc.prompt);
            const expectedHtml = renderTestCaseMarkdown(tc.expectedResult);
            const actualHtml = tc.actualResult ? renderTestCaseMarkdown(tc.actualResult) : '';
            const errorHtml = tc.error ? renderTestCaseMarkdown(tc.error) : '';
            const failureReasonLabel = this._formatTestFailureReasonCategory(tc.failureReasonCategory);
            const failureReasonHtml = failureReasonLabel
                ? `<div class="testcase-failure-category"><span class="testcase-failure-category-label">${this._t('renderer.skill.testStats.failureCategory')}</span><span class="testcase-failure-category-chip">${escapeHtml(failureReasonLabel)}</span></div>`
                : '';
            const failureDetailHtml =
                errorHtml || failureReasonHtml
                    ? `<div class="accordion-field accordion-field-error"><span class="label">${this._t('renderer.skill.testStats.error')}</span>${failureReasonHtml}${errorHtml ? `<div class="accordion-markdown">${errorHtml}</div>` : ''}</div>`
                    : '';
            const isExpanded = expandedTestCaseIndex != null && String(tc.index) === String(expandedTestCaseIndex);
            const taskId = tc.taskId || '';

            html += `
            <div class="accordion-item">
                <div class="accordion-header" data-accordion-toggle="${escapeHtml(String(tc.index))}">
                    <span class="accordion-arrow" style="${isExpanded ? 'transform:rotate(90deg)' : ''}">${CHEVRON_RIGHT_SVG}</span>
                    <span class="accordion-index">#${tc.index}</span>
                    <span class="accordion-title">${escapeHtml(tc.title)}</span>
                    <span class="analyze-modal-testcase-status status-${tc.status}">${statusLabels[tc.status] || tc.status}</span>
                </div>
                <div class="accordion-body" data-accordion-body="${escapeHtml(String(tc.index))}" style="display:${isExpanded ? 'block' : 'none'}">
                    <div class="accordion-field"><span class="label">${this._t('renderer.skill.testStats.prompt')}</span><div class="accordion-markdown">${promptHtml}</div></div>
                    <div class="accordion-field"><span class="label">${this._t('renderer.skill.testStats.expected')}</span><div class="accordion-markdown">${expectedHtml}</div></div>
                    ${actualHtml ? `<div class="accordion-field"><span class="label">${this._t('renderer.skill.testStats.actual')}</span><div class="accordion-markdown">${actualHtml}</div></div>` : ''}
                    ${failureDetailHtml}
                    <div class="accordion-field" style="margin-top:12px;padding-top:10px;border-top:1px solid rgba(0,0,0,0.06);display:flex;gap:8px;flex-wrap:wrap;">
                        ${taskId ? `<button type="button" class="analyze-goto-task-btn" data-goto-task="${escapeHtml(taskId)}" title="${this._t('renderer.skill.testcase.gotoTask')}">${this._t('renderer.skill.testcase.viewTask')}</button>` : ''}
                        <button type="button" class="analyze-rerun-btn" data-rerun-skill="${escapeHtml(skillId)}" data-rerun-index="${tc.index}" title="${this._t('renderer.skill.testcase.rerunHint')}">${this.analyzeState.workerStatus?.running ? '⏳' : '🔄'}${this._t('renderer.skill.testcase.rerunLabel')}</button>
                    </div>
                </div>
            </div>`;
        }

        html += `</div>`;

        this.analyzeState.modalTitle = this._t('renderer.skill.testcase.title');
        this.analyzeState.modalContent = html;
        this.analyzeState.modalFooter = '';
        this.analyzeState.modalVisible = true;
        this.analyzeState._modalType = 'testCases';
        this.analyzeState.modalSkillId = skillId;
        this.analyzeState.modalExpandedTestCaseIndex = expandedTestCaseIndex;
        this.analyzeState.promptSaving = false;
        this.render();
    }

    /**
     * 显示简要通知（使用 SweetAlert2 Toast 风格或简单的 alert）。
     */
    _showNotification(message) {
        // 使用简单的控制台输出，后续可替换为 Toast 组件
        console.log(`[SkillMgr] ${message}`);
        // 尝试发送系统通知
        try {
            const api = getSkillsAPI();
            api?.sendNotification?.('info', this._t('renderer.skill.notify.title'), message);
        } catch {
            // 静默忽略
        }
    }
}

customElements.define('skillmgr-entry-widget', SkillMgrEntryWidget);
