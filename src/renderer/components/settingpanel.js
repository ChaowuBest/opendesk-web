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

import { NativeBridgeProxy } from '../../platforms/bridges/renderer.js';
import { escapeHtml } from '../../common/utils/escape.js';
import {
    createRendererTranslator,
    getLocalePackSnapshot,
    onLocalePacksChanged,
    resolveRendererLocale
} from '../locale.ts';
import { activeLocalePackKey } from '../scripts/application-locale-refresh.js';
import {
    isApplicationDisabledByFeature,
    isFeatureDisabled,
    onFeaturesChanged,
    whenFeatureStateReady
} from '../features.js';
import { formatLocaleDisplayName, orderLocaleOptions } from '../../common/locale/pack.js';
import { createTranslatorForSearch } from '../../main/applications/search/locale/renderer.ts';
import { bindDropdownSelects, renderDropdownSelect, updateDropdownSelect } from './dropdown-select.js';
import { createModelSelect } from '../utils/model-select.js';

import { normalizeProviderType, providerTypeLabel, providerTypeOptions } from '../../common/provider-protocol.js';
import { notifySettingSideEffectFailures } from '../utils/setting-side-effect-notice.ts';
import { selectSupportedShell } from '../../common/shells.js';
import {
    DEFAULT_INTERACTION_TIMEOUT_SEC,
    MAX_INTERACTION_TIMEOUT_SEC,
    MIN_INTERACTION_TIMEOUT_SEC,
    parseInteractionTimeoutSec
} from '../../common/interaction-timeout.js';
import { ACP_AGENT_PRESETS, createAcpAgentPresetDraft } from '../../common/acp/agentPresets.ts';
import { AcpAgentFormError, buildAcpAgentProfile } from './acpAgentSettings.ts';
import {
    showConfirmModal,
    showWhatsNewModal,
    escapeModalText,
    MODAL_CSS,
    MODAL_ANIM_DURATION_OUT,
    detectDarkMode,
    bindOverlayDismiss
} from './confirmModal.ts';
import { applyResolvedTheme } from '../theme/theme-renderer.ts';
import { OPENDESK_THEME_CHANGED } from '../theme/theme-iframe-bridge.js';
import './channelSettings.js';
import './benchmarkChannelSettings.js';
import './pluginChannelSettings.js';
import { showTaskTransfer } from './taskTransferDialog.js';
import {
    parseTokenCount,
    isInvalidTokenCount,
    parseTimeoutSeconds,
    isInvalidTimeoutSeconds
} from '../../utils/model.ts';

const CLOSE_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

/**
 * 设置面板的全部页签 id（顺序即左栏导航顺序）。
 * initial-tab 白名单与 _switchTab 的显隐循环共用这一份，避免新增页签时漏改一处导致「点页签不切换」。
 * 侧边栏图标与文案见 renderTabs。
 */
const SETTING_TAB_IDS = [
    'general',
    'models',
    'tasks',
    'memory',
    'channels',
    'security',
    'agents',
    'search',
    'registries',
    'wizard'
];

const SP_MODAL_EXTRA_CSS = `
.od-confirm-modal-card.od-sp-wide { width: 480px; max-width: 92vw; }
.od-confirm-modal-card.od-sp-wider { width: 560px; max-width: 92vw; }
.od-confirm-modal-card.od-sp-largest { width: 720px; max-width: 94vw; }
.od-confirm-modal-body.od-sp-scroll { max-height: 60vh; overflow-y: auto; }
.od-sp-fg { margin-bottom: 14px; }
.od-sp-fg:last-child { margin-bottom: 0; }
.od-sp-fl { display: block; font-size: 11.5px; font-weight: 600; color: var(--mc-ink2); margin-bottom: 5px; }
.od-sp-fc { display: flex; align-items: center; gap: 8px; margin-bottom: 14px; }
.od-sp-fc input[type="checkbox"] { width: 15px; height: 15px; accent-color: var(--mc-accent); cursor: pointer; }
.od-sp-fc label { font-size: 13px; color: var(--mc-ink2); cursor: pointer; }
.od-sp-field-error { margin-top: 5px; font-size: 11px; line-height: 1.4; color: var(--mc-red); }
.od-sp-fr { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 10px; }
.od-sp-stack { display: flex; flex-direction: column; gap: 8px; max-height: 180px; overflow-y: auto; padding: 10px; border: 1px solid var(--sp-color-border); border-radius: 6px; }
.od-sp-stack .od-sp-fc { min-width: 0; margin-bottom: 0; flex-wrap: wrap; font-size: 13px; color: var(--mc-ink2); }
.od-sp-stack .od-sp-fc span { min-width: 0; overflow-wrap: anywhere; }
.od-sp-key-wrap { position: relative; }
.od-sp-key-toggle { position: absolute; right: 10px; top: 50%; transform: translateY(-50%); border: none; background: transparent; cursor: pointer; color: var(--mc-ink3); padding: 2px; transition: color 0.15s; }
.od-sp-key-toggle:hover { color: var(--mc-ink2); }
.od-sp-template-grid { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 10px; max-height: 360px; overflow-y: auto; }
.od-sp-template-card { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 14px; border-radius: 10px; border: 1px solid var(--mc-line); background: var(--mc-card-bg); cursor: pointer; text-align: center; transition: border-color 0.15s, background 0.15s; }
.od-sp-template-card:hover { border-color: var(--mc-accent); background: var(--mc-hover); }
.od-sp-template-card .name { font-size: 13px; font-weight: 600; color: var(--mc-ink); }
.od-sp-template-card .url { font-size: 11px; color: var(--mc-ink3); margin-top: 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.od-sp-template-card .badge { font-size: 10px; color: #14B8A6; margin-top: 4px; }
.od-sp-template-custom { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 14px; border-radius: 10px; border: 1px dashed var(--mc-line); background: transparent; cursor: pointer; transition: border-color 0.15s, background 0.15s; }
.od-sp-template-custom:hover { border-color: var(--mc-accent); background: var(--mc-hover); }
.od-sp-template-custom i { color: var(--mc-ink3); margin-bottom: 4px; }
.od-sp-template-custom span { font-size: 12px; color: var(--mc-ink3); }
.od-sp-agent-template-grid { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 10px; }
.od-sp-agent-template-card { align-items: flex-start; justify-content: flex-start; min-height: 116px; text-align: left; }
.od-sp-agent-template-card .description { color: var(--mc-ink3); font-size: 11px; line-height: 1.45; margin-top: 5px; }
.od-sp-agent-template-card .package { color: var(--mc-ink4); font-family: 'SF Mono', 'Fira Code', 'Consolas', monospace; font-size: 10px; margin-top: auto; overflow: hidden; padding-top: 8px; text-overflow: ellipsis; white-space: nowrap; width: 100%; }
.od-sp-agent-custom { min-height: 116px; }
.od-sp-agent-catalog-description { color: var(--mc-ink3); font-size: 12px; line-height: 1.5; margin-bottom: 14px; }
.od-sp-agent-preset-notice { align-items: flex-start; background: rgba(184,117,3,0.08); border: 1px solid rgba(184,117,3,0.24); border-radius: 8px; color: var(--mc-ink2); display: flex; font-size: 11.5px; gap: 8px; line-height: 1.5; margin-bottom: 14px; padding: 10px 12px; }
.od-sp-agent-preset-notice i { color: #B87503; margin-top: 2px; }
.od-sp-model-error[hidden] { display: none; }
.od-sp-model-error { color: var(--mc-red); font-size: 11.5px; margin: 5px 0 0; }
.od-sp-header-item { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.od-sp-header-item input { flex: 1; }
.od-sp-header-remove { width: 28px; height: 28px; display: flex; align-items: center; justify-content: center; border: none; background: transparent; color: var(--mc-ink3); cursor: pointer; border-radius: 6px; transition: color 0.15s, background 0.15s; flex-shrink: 0; }
.od-sp-header-remove:hover { color: var(--mc-red); background: var(--mc-hover); }
.od-sp-add-header { width: 100%; padding: 7px; font-size: 12px; color: var(--mc-ink3); background: var(--mc-bg); border: 1px dashed var(--mc-line); border-radius: 8px; cursor: pointer; transition: background 0.15s; margin-top: 6px; font-family: inherit; }
.od-sp-add-header:hover { background: var(--mc-hover); }
.od-sp-hint { font-size: 11px; color: var(--mc-ink4); margin-top: 6px; }
.od-sp-empty-hint { font-size: 11px; color: var(--mc-ink4); font-style: italic; }
.od-sp-verify-result { margin: 0 24px 4px; padding: 10px 12px; font-size: 12px; border-radius: 8px; max-height: 180px; overflow-y: auto; line-height: 1.5; }
.od-sp-verify-info { color: var(--mc-accent); background: var(--mc-hover); border: 1px solid var(--mc-line); }
.od-sp-verify-success { color: #1F9D66; background: #E7F5EE; border: 1px solid rgba(31,157,102,0.3); }
.od-modal-dark .od-sp-verify-success { color: #3DBF82; background: rgba(61,191,130,0.12); border-color: rgba(61,191,130,0.3); }
.od-sp-verify-error { color: var(--mc-red); background: rgba(220,38,38,0.08); border: 1px solid var(--mc-red); }
.model-auth-device-code-box { display: flex; align-items: center; gap: 12px; margin: 14px 0 10px; padding: 12px 14px; border: 1px solid var(--mc-line); border-radius: 10px; background: var(--mc-bg); }
.model-auth-device-code-value { flex: 1; min-width: 0; font-family: 'SF Mono', 'Fira Code', 'Consolas', monospace; font-size: 22px; font-weight: 600; letter-spacing: 3px; color: var(--mc-ink); overflow-wrap: anywhere; }
.model-auth-copy-code { flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 6px 9px; border: none; border-radius: 6px; background: transparent; color: var(--mc-accent); font-family: inherit; font-size: 12px; font-weight: 600; cursor: pointer; transition: background 0.15s, color 0.15s; }
.model-auth-copy-code:hover { background: var(--mc-hover); }
.model-auth-copy-code.is-copied { color: #1F9D66; }
.model-auth-copy-code.is-copied::before { content: '✓'; font-size: 11px; }
.od-modal-dark .model-auth-copy-code.is-copied { color: #3DBF82; }
.model-auth-verification-row { display: flex; align-items: flex-start; gap: 10px; }
.model-auth-verification-url { flex: 1; min-width: 0; padding: 8px 10px; border-radius: 8px; background: var(--mc-hover); color: var(--mc-ink3); font-family: 'SF Mono', 'Fira Code', 'Consolas', monospace; font-size: 11px; line-height: 1.5; overflow-wrap: anywhere; }
.model-auth-verification-row .od-confirm-btn { flex-shrink: 0; }
.od-sp-export-btns { display: flex; gap: 10px; margin-bottom: 14px; }
.od-sp-export-opt { flex: 1; padding: 10px; font-size: 13px; font-weight: 500; color: var(--mc-ink2); background: var(--mc-card-bg); border: 1px solid var(--mc-line); border-radius: 8px; cursor: pointer; transition: border-color 0.15s, background 0.15s; font-family: inherit; }
.od-sp-export-opt:hover { background: var(--mc-hover); }
.od-sp-export-opt i { margin-right: 6px; }
.od-sp-import-result { font-size: 13px; margin-bottom: 14px; min-height: 20px; }
.od-sp-success-text { color: #1F9D66; }
.od-modal-dark .od-sp-success-text { color: #3DBF82; }
.od-sp-error-text { color: var(--mc-red); }
.od-sp-loading-text { color: var(--mc-ink3); }
.od-sp-fs { margin: 18px 0 10px; padding-top: 14px; border-top: 1px solid var(--mc-line); font-size: 12px; font-weight: 650; color: var(--mc-ink2); }
.od-sp-two-col { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
@media (max-width: 620px) { .od-sp-two-col, .od-sp-agent-template-grid { grid-template-columns: 1fr; } }
`;

class SettingPanel extends HTMLElement {
    constructor() {
        super();
        this.currentData = null;
        this.providerTemplates = [];
        this.modelAuthProviders = [];
        this._modelAuthFlowId = null;
        this._modelAuthPollTimer = null;
        this._modelAuthCopiedCode = null;
        this._modelAuthCopyPendingCode = null;
        this._modelAuthRenderedStateKey = null;
        this._saveTimeout = null;
        this._saveDelay = 600;
        this._saving = false;
        this._pendingSave = false;
        this._editingProviderIndex = -1;
        this._editingModelIndex = -1;
        this.appVersion = null;
        this.buildTime = null;
        this.updateState = { status: 'unsupported' };
        this._updateStateUnsubscribe = null;
        this._activeTab = 'general';
        this._environEntries = [];
        this.gatewayHostOptions = [];
        this.launchAtLoginState = { supported: false, enabled: null };
        this.supportedShells = [];
        this.visionSupportMap = {};
        this._hasRendered = false;
        /** 安全中心内嵌应用页的窗口尺寸监听退订函数 */
        this._securityResizeUnsub = null;
        /** 安全中心内嵌应用页的主题变更监听退订函数 */
        this._securityThemeUnsub = null;
        this._featuresUnsubscribe = null;
        this._t = createRendererTranslator();
    }

    connectedCallback() {
        const initialTab = this.getAttribute('initial-tab');
        if (SETTING_TAB_IDS.includes(initialTab)) {
            this._activeTab = initialTab;
        }
        (async () => {
            await this.loadData();
            // 特性状态就绪后再渲染：避免遥测特性已禁用时首帧仍闪出遥测设置块
            await whenFeatureStateReady();
            // loadData 期间元素可能已被移除（快速开关设置页），此时放弃渲染与订阅，
            // 否则 onStateChanged 订阅将因 disconnectedCallback 已执行而永不退订
            if (!this.isConnected) return;
            this.render();
            this._applicationListUnsubscribe = window.applicationRegistryAPI?.onApplicationListChanged?.((apps) =>
                this._refreshExperimentalApplicationRows(apps)
            );
            this.setUpEventListeners();
            this._updateStateUnsubscribe = window.updateAPI?.onStateChanged((state) => {
                this.updateState = state;
                this.refreshUpdateSection();
            });
            // 语言包安装/卸载、生效语言变化的订阅与刷新（含"自动"模式解析结果纠正）
            this._subscribeLocaleChanges();
            // 遥测特性门控：插件启用/停用 telemetry 时整块遥测设置入口跟随显隐
            this._featuresUnsubscribe = onFeaturesChanged(() => {
                if (!this.isConnected) return;
                this._syncRepositorySettingsTab();
                this.refreshTelemetrySection();
                const debugSection = this.querySelector('#debug-mode-section');
                const shouldShowExperiments = !isFeatureDisabled('experimental_features');
                if (
                    debugSection &&
                    !!debugSection.querySelector('#experimental-features-section') !== shouldShowExperiments
                ) {
                    debugSection.outerHTML = this.renderDebugModeSection();
                    this._bindDebugModeEvents();
                }
            });
        })();
    }

    /**
     * 订阅语言相关变化并同步刷新面板。
     *
     * - locale:packsChanged（语言包安装/卸载/词条更新）：拉取 main 权威 resolved_locale
     *   后重建翻译器——不能直接用面板 currentData 里可能滞留的旧值，否则切到"自动"
     *   时会按旧语言解析、面板不跟随（侧边栏用广播对象所以不受影响）。
     * - setting:changed：main 广播的 locale / resolved_locale 是权威值；仅在语言字段
     *   实际变化时重建刷新，避免无关配置项保存触发全面板重建。
     */
    _subscribeLocaleChanges() {
        if (this._localePacksUnsubscribe) return;
        let previousSnapshot = getLocalePackSnapshot();
        this._localePacksUnsubscribe = onLocalePacksChanged((snapshot) => {
            if (!this.isConnected || !snapshot) return;
            const locale = resolveRendererLocale(this.currentData);
            const translationsChanged =
                activeLocalePackKey(previousSnapshot, locale) !== activeLocalePackKey(snapshot, locale);
            const localesChanged =
                JSON.stringify(previousSnapshot?.availableLocales) !== JSON.stringify(snapshot.availableLocales);
            previousSnapshot = snapshot;
            // 首次保存主题也可能重发语言包快照。仅在词条或可选语言改变时重建，保留打开的控件。
            if (!translationsChanged && !localesChanged) return;
            void window.settingAPI
                ?.loadSettingObject?.()
                .then((data) => {
                    if (!this.isConnected || !this.currentData) return;
                    if (typeof data?.resolved_locale === 'string') {
                        this.currentData.resolved_locale = data.resolved_locale;
                    }
                    this._t = createRendererTranslator(this.currentData);
                    this.refreshAll();
                })
                .catch(() => {});
        });
        this._settingUnsubscribe = window.settingAPI?.onSettingChanged?.((data) => {
            if (!this.isConnected || !data || typeof data !== 'object' || !this.currentData) return;
            let localeChanged = false;
            if (typeof data.locale === 'string' && data.locale !== this.currentData.locale) {
                this.currentData.locale = data.locale;
                localeChanged = true;
            }
            if (typeof data.resolved_locale === 'string' && data.resolved_locale !== this.currentData.resolved_locale) {
                this.currentData.resolved_locale = data.resolved_locale;
                localeChanged = true;
            }
            // OAuth 插件可能在后台刷新模型；没有弹窗时同步 provider/model 区，
            // 避免用户必须重开设置页才能看到新模型。
            if (!this._modalOverlay && (Array.isArray(data.providers) || Array.isArray(data.models))) {
                const providersChanged =
                    Array.isArray(data.providers) &&
                    JSON.stringify(data.providers) !== JSON.stringify(this.currentData.providers);
                const modelsChanged =
                    Array.isArray(data.models) &&
                    JSON.stringify(data.models) !== JSON.stringify(this.currentData.models);
                if (providersChanged || modelsChanged) {
                    if (Array.isArray(data.providers)) this.currentData.providers = data.providers;
                    if (Array.isArray(data.models)) this.currentData.models = data.models;
                    for (const field of [
                        'default_model',
                        'default_quick_model',
                        'default_embedding_model',
                        'default_reranker_model',
                        'default_intent_parsing_model',
                        'default_vision_model'
                    ]) {
                        if (data[field] !== undefined) this.currentData[field] = data[field];
                    }
                    this.refreshProvidersSection();
                    this.refreshModelsSection();
                    this.refreshDefaultModelsSection();
                }
            }
            if (!localeChanged) return;
            this._t = createRendererTranslator(this.currentData);
            this.refreshAll();
        });
    }

    /**
     * 把主进程里的仓库配置同步进 currentData。
     *
     * 测评集仓库 / 插件仓库由各自的仓库组件直接写进主进程的 `applications.<bundleName>`，
     * 面板手里的副本会因此变旧；保存前必须先对齐，否则会把刚加/删的仓库整块写回旧值。
     * 只覆盖仓库所在的那几个应用配置，不整份重新载入，避免冲掉其它 Tab 里还没保存的输入。
     */
    async _syncChannelConfigs() {
        try {
            const data = await window.settingAPI.loadSettingObject();
            if (!this.currentData) return;
            for (const bundleName of ['benchmark', 'pluginmgr']) {
                const appConfig = data?.applications?.[bundleName];
                if (!appConfig) continue;
                if (!this.currentData.applications) this.currentData.applications = {};
                this.currentData.applications[bundleName] = {
                    ...(this.currentData.applications[bundleName] || {}),
                    ...appConfig
                };
            }
        } catch (error) {
            console.warn('[setting] failed to sync channel configs:', error);
        }
    }

    disconnectedCallback() {
        this._clearStartupListeners();
        this._applicationListUnsubscribe?.();
        this._applicationListUnsubscribe = null;
        this._securityResizeUnsub?.();
        this._securityResizeUnsub = null;
        this._securityThemeUnsub?.();
        this._securityThemeUnsub = null;
        this._updateStateUnsubscribe?.();
        this._updateStateUnsubscribe = null;
        this._localePacksUnsubscribe?.();
        this._localePacksUnsubscribe = null;
        this._settingUnsubscribe?.();
        this._settingUnsubscribe = null;
        this._featuresUnsubscribe?.();
        this._featuresUnsubscribe = null;
        this._scaleFactorChangeUnsub?.();
        this._scaleFactorChangeUnsub = null;
        if (this._modelAuthPollTimer) {
            clearTimeout(this._modelAuthPollTimer);
            this._modelAuthPollTimer = null;
        }
        this._modelAuthFlowId = null;
        this._modelAuthCopiedCode = null;
        this._modelAuthCopyPendingCode = null;
        this._modelAuthRenderedStateKey = null;
        if (this._modalEscHandler) {
            document.removeEventListener('keydown', this._modalEscHandler, true);
            this._modalEscHandler = null;
        }
    }

    async loadData() {
        this.currentData = await window.settingAPI.loadSettingObject('stored');
        this._t = createRendererTranslator(this.currentData);
        try {
            this.supportedShells = await window.settingAPI.listShells();
        } catch (error) {
            console.warn('Failed to load supported shells:', error);
            this.supportedShells = [];
        }
        await this.refreshVisionSupport();
        this.providerTemplates = await window.settingAPI.getProviderTemplates();
        try {
            this.modelAuthProviders = await window.settingAPI.listModelAuthProviders();
            // 插件初始化时会把 OAuth provider/model 同步进设置；重新载入一次拿到合并结果。
            this.currentData = await window.settingAPI.loadSettingObject();
            this._t = createRendererTranslator(this.currentData);
            await this.refreshVisionSupport();
        } catch (error) {
            console.warn('Failed to load model auth providers:', error);
            this.modelAuthProviders = [];
        }
        try {
            this.gatewayHostOptions = await window.settingAPI.getGatewayHostOptions();
        } catch (e) {
            console.warn('Failed to load gateway host options:', e);
            this.gatewayHostOptions = [
                { value: 'none', label: this._t('sp.gateway.host.none') },
                { value: '127.0.0.1', label: this._t('sp.gateway.host.localhost') },
                { value: '0.0.0.0', label: this._t('sp.gateway.host.all') }
            ];
        }
        try {
            this.appVersion = await window.settingAPI.getVersion();
        } catch (e) {
            console.warn('Failed to load version:', e);
        }
        try {
            if (window.updateAPI) this.updateState = await window.updateAPI.getState();
        } catch (e) {
            console.warn('Failed to load update state:', e);
        }
        try {
            const info = await window.settingAPI.getBuildTime();
            if (info) {
                const formatted = new Date(info.time).toLocaleString(undefined, {
                    year: 'numeric',
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit'
                });
                this.buildTime = { dev: info.dev, formatted };
            }
        } catch (e) {
            console.warn('Failed to load build time:', e);
        }
    }

    render() {
        if (this._hasRendered) {
            this._syncRepositorySettingsTab();
            this._switchTab(this._activeTab);
            return;
        }
        const svg = (p) =>
            `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${p}</svg>`;
        const tabs = [
            {
                id: 'general',
                label: this._t('sp.tab.general'),
                iconSvg: svg(
                    '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>'
                )
            },
            {
                id: 'models',
                label: this._t('sp.tab.models'),
                iconSvg: svg(
                    '<rect x="4" y="4" width="16" height="16" rx="3"/><rect x="9" y="9" width="6" height="6"/>'
                )
            },
            {
                id: 'tasks',
                label: this._t('sp.tab.tasks'),
                iconSvg: svg(
                    '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>'
                )
            },
            {
                id: 'memory',
                label: this._t('sp.tab.memory'),
                iconSvg: svg(
                    '<path d="M12 3l8 4.5-8 4.5-8-4.5L12 3Z"/><path d="M4 12l8 4.5 8-4.5"/><path d="M4 16.5L12 21l8-4.5"/>'
                )
            },
            {
                id: 'channels',
                label: this._t('sp.tab.channels'),
                iconSvg: svg('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>')
            },
            {
                // 安全网关：从侧边栏「应用」菜单迁来，排在「消息设置」之后
                id: 'security',
                label: this._t('sp.tab.security'),
                iconSvg: svg('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>')
            },
            {
                id: 'agents',
                label: this._t('sp.tab.agents'),
                iconSvg: svg(
                    '<circle cx="12" cy="8" r="3"/><path d="M6 20v-2a6 6 0 0 1 12 0v2"/><path d="M4 9H2v6h2M20 9h2v6h-2"/>'
                )
            },
            {
                id: 'search',
                label: this._t('sp.tab.search'),
                iconSvg: svg('<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>')
            },
            {
                // 仓库设置：测评集仓库与插件仓库共用这一个页签（顺序见下方 render()）
                id: 'registries',
                label: this._t('sp.tab.registryChannels'),
                iconSvg: svg('<path d="M12 3 3 8l9 5 9-5-9-5Z"/><path d="M3 13l9 5 9-5"/>')
            },
            {
                id: 'wizard',
                label: this._t('sp.tab.wizard'),
                iconSvg: svg(
                    '<circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/>'
                )
            }
        ];

        const tabButtons = tabs
            .map((t) => {
                const active = t.id === this._activeTab;
                return `<button class="sp-nav-item ${active ? 'active' : ''}" data-tab="${t.id}">
                ${t.iconSvg} <span class="sp-nav-label">${t.label}</span>
            </button>`;
            })
            .join('');

        this.innerHTML = `
        <style>
            /* ═══ CSS Variables ═══ */
            :root {
                --sp-color-primary: #DF4436;
                --sp-color-primary-hover: #C83A2D;
                --sp-color-primary-light: #FDEEEC;
                --sp-color-primary-bg: #FEF9F8;
                --sp-color-text: #1C1917;
                --sp-color-text-secondary: #4A4642;
                --sp-color-text-tertiary: #8A8580;
                --sp-color-text-quaternary: #B4AFA9;
                --sp-color-border: #E7E5E2;
                --sp-color-border-light: #EFEEEA;
                --sp-color-bg: #FFFFFF;
                --sp-color-bg-page: #F5F4F2;
                --sp-color-bg-sidebar: #FAF9F7;
                --sp-color-bg-hover: #F0EFEC;
                --sp-color-success: #1F9D66;
                --sp-color-success-light: #E7F5EE;
                --sp-color-danger: #ef4444;
                --sp-color-warning: #B87503;
                --sp-color-warning-light: #FDF3E3;
                --sp-color-blue: #4267B2;
                --sp-color-blue-light: #EBF1FB;
                --sp-radius-sm: 8px;
                --sp-radius-md: 8px;
                --sp-radius-lg: 12px;
                --sp-radius-xl: 14px;
                --sp-shadow-sm: 0 1px 2px rgba(0,0,0,0.04);
                --sp-shadow-md: 0 1px 2px rgba(28,25,23,.04), 0 8px 24px rgba(28,25,23,.05);
            }

            /* Dark theme overrides — use app-level variables */
            /* Dark theme overrides (design spec dark mode) */
            html[data-theme='dark'] {
                --sp-color-primary: #E8563F;
                --sp-color-primary-hover: #D93826;
                --sp-color-primary-light: rgba(232,86,63,.16);
                --sp-color-primary-bg: rgba(232,86,63,.09);
                --sp-color-text: #EFEDEA;
                --sp-color-text-secondary: #D5D1CB;
                --sp-color-text-tertiary: #9B968F;
                --sp-color-text-quaternary: #6F6A63;
                --sp-color-border: #3B3835;
                --sp-color-border-light: #33302D;
                --sp-color-bg: #2A2826;
                --sp-color-bg-page: var(--od-bg);
                --sp-color-bg-sidebar: var(--od-bg-muted);
                --sp-color-bg-hover: #33302D;
                --sp-color-success: #3DBF82;
                --sp-color-success-light: rgba(61,191,130,.15);
                --sp-color-warning: #E2A23B;
                --sp-color-warning-light: rgba(226,162,59,.15);
                --sp-color-blue: #7AA2E8;
                --sp-color-blue-light: rgba(122,162,232,.16);
                --sp-shadow-sm: 0 1px 2px rgba(0,0,0,0.25);
                --sp-shadow-md: 0 1px 2px rgba(0,0,0,.25), 0 8px 24px rgba(0,0,0,.3);
            }

            /* ── Left sidebar navigation (Tabs) ── */
            .sp-nav {
                /* 宽度跟随最长文案自适应（下限维持原 164px 设计宽度），上限封顶，超出部分由文案省略号收敛 */
                width: auto; min-width: 164px; max-width: 220px; flex: none;
                display: flex; flex-direction: column; gap: 2px;
            }
            .sp-nav-item[hidden] { display: none; }
            .sp-nav-item {
                width: 100%; justify-content: flex-start;
                background: none; border: 0; border-radius: 8px;
                padding: 8px 10px; font-family: inherit; font-size: 12.5px;
                color: var(--sp-color-text-secondary); cursor: pointer;
                display: inline-flex; align-items: center; gap: 6px;
                transition: background .15s ease, color .15s ease;
                white-space: nowrap;
            }
            .sp-nav-item svg {
                flex-shrink: 0;
            }
            .sp-nav-label {
                /* 导航列达到上限仍放不下时省略号截断，避免长文本语言（如德语）溢出导航列 */
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .sp-nav-item:hover {
                background: var(--sp-color-bg-hover, #F0EFEC);
            }
            .sp-nav-item:focus-visible {
                outline: 2px solid var(--sp-color-primary);
                outline-offset: 2px;
            }
            .sp-nav-item.active {
                background: var(--sp-color-primary-light, #FDEEEC);
                color: var(--sp-color-primary, #DF4436);
            }
            html[data-theme='dark'] .sp-nav-item:hover {
                background: #33302D;
            }
            html[data-theme='dark'] .sp-nav-item.active {
                background: rgba(232, 86, 63, .16);
                color: #E8563F;
            }

            /* ── Section ── */
            .sp-section {
                margin-bottom: 20px;
            }
            .sp-section-card {
                background: var(--sp-color-bg);
                border: 1px solid var(--sp-color-border);
                border-radius: var(--sp-radius-lg);
                padding: 14px;
            }
            .sp-section-title {
                font-size: 14px;
                font-weight: 600;
                color: var(--sp-color-text);
                margin-bottom: 10px;
                display: flex;
                align-items: center;
                gap: 8px;
            }
            .sp-section-subtitle {
                font-size: 11.5px;
                color: var(--sp-color-text-tertiary);
                margin-left: 6px;
                font-weight: 400;
            }
            .sp-section-desc {
                font-size: 11.5px;
                color: var(--sp-color-text-tertiary);
                margin-bottom: 20px;
            }
            .sp-section-divider {
                border: none;
                border-top: 1px solid var(--sp-color-border);
                margin: 20px 0;
            }

            /* ── Form Elements ── */
            .sp-form-group { margin-bottom: 16px; }
            .sp-form-label {
                display: block;
                font-size: 13px;
                font-weight: 600;
                color: var(--sp-color-text);
                margin-bottom: 4px;
            }
            .sp-form-label .sp-required {
                color: var(--sp-color-danger);
                margin-left: 2px;
            }
            .sp-form-hint {
                font-size: 12px;
                color: var(--sp-color-text-secondary);
                margin-bottom: 6px;
            }
            .sp-form-group .od-sp-field-error { margin-top: 5px; font-size: 11px; line-height: 1.4; color: var(--sp-color-danger); }

            /* ── Toggle Switch ── */
            .sp-follow-up-options { display: flex; gap: 4px; padding: 3px; border-radius: 20px; background: var(--sp-color-border-light); flex-shrink: 0; }
            .sp-follow-up-options button { border: none; border-radius: 16px; padding: 4px 16px; font-size: 13px; line-height: 1.4; background: transparent; color: var(--sp-color-text-secondary); cursor: pointer; }
            .sp-follow-up-options button[aria-pressed="true"] { background: var(--sp-color-bg); color: var(--sp-color-text); box-shadow: 0 1px 4px #0002; }
            .sp-follow-up-options button:focus-visible { outline: 2px solid var(--sp-color-text-secondary); outline-offset: 2px; }
            .sp-toggle-row {
                display: flex;
                align-items: center;
                gap: 14px;
                padding: 13px 0;
                border-bottom: 1px solid var(--sp-color-border-light);
            }
            .sp-toggle-row:last-child { border-bottom: none; }
            .sp-toggle-info { flex: 1; min-width: 0; }
            .sp-update-row { flex-wrap: wrap; }
            .sp-update-row .sp-toggle-info { flex-basis: 140px; }
            .sp-update-actions {
                display: flex;
                flex-wrap: wrap;
                justify-content: flex-end;
                gap: 8px;
                margin-left: auto;
            }
            .sp-toggle-label {
                font-size: 13px;
                font-weight: 500;
                color: var(--sp-color-text);
            }
            .sp-toggle-desc {
                font-size: 11.5px;
                color: var(--sp-color-text-tertiary);
                margin-top: 3px;
            }
            .sp-toggle-switch {
                position: relative;
                width: 36px;
                height: 20px;
                flex-shrink: 0;
                margin-left: 14px;
            }
            .sp-toggle-switch input {
                opacity: 0;
                width: 0;
                height: 0;
            }
            .sp-toggle-track {
                position: absolute;
                inset: 0;
                background: #D8D4CE;
                border-radius: 999px;
                cursor: pointer;
                transition: background 0.2s;
            }
            .sp-toggle-track::after {
                content: '';
                position: absolute;
                top: 2px;
                left: 2px;
                width: 16px;
                height: 16px;
                background: #fff;
                border-radius: 50%;
                transition: transform 0.2s;
                box-shadow: var(--sp-shadow-sm);
            }
            .sp-toggle-switch input:checked + .sp-toggle-track {
                background: var(--sp-color-primary);
            }
            .sp-toggle-switch input:checked + .sp-toggle-track::after {
                transform: translateX(16px);
            }
            html[data-theme='dark'] .sp-toggle-track { background: #4A4642; }

            /* ── Buttons ── */
            .sp-btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 4px;
                padding: 6px 14px;
                font-size: 12px;
                font-weight: 600;
                border-radius: var(--sp-radius-sm);
                border: none;
                cursor: pointer;
                transition: all 0.15s;
                font-family: var(--font-sans);
                text-decoration: none;
            }
            .sp-btn-primary {
                background: var(--sp-color-primary);
                color: #fff;
            }
            .sp-btn-primary:hover { background: var(--sp-color-primary-hover); }
            .sp-btn-secondary {
                background: var(--sp-color-bg);
                color: var(--sp-color-text);
                border: 1px solid var(--sp-color-border);
            }
            .sp-btn-secondary:hover { background: rgba(0,0,0,0.04); }
            html[data-theme='dark'] .sp-btn-secondary:hover { background: rgba(255,255,255,0.06); }
            .sp-btn-ghost {
                background: transparent;
                color: var(--sp-color-text-secondary);
                padding: 6px 10px;
            }
            .sp-btn-ghost:hover { color: var(--sp-color-text); background: rgba(0,0,0,0.04); }
            .sp-btn-danger {
                background: #fef2f2;
                color: var(--sp-color-danger);
                border: 1px solid #fecaca;
            }
            .sp-btn-danger:hover { background: rgba(239,68,68,0.08); }
            html[data-theme='dark'] .sp-btn-danger {
                background: rgba(239,68,68,0.12);
                border-color: rgba(239,68,68,0.25);
            }
            html[data-theme='dark'] .sp-btn-danger:hover { background: rgba(239,68,68,0.15); }
            .sp-btn-block { width: 100%; }
            .sp-btn-sm { padding: 4px 10px; font-size: 11.5px; }

            /* ── Cards (Provider / Model / Search) ── */
            .sp-card {
                background: var(--sp-color-bg);
                border: 1px solid var(--sp-color-border);
                border-radius: var(--sp-radius-lg);
                padding: 11px 13px;
                box-sizing: border-box;
                min-width: 0;
                max-width: 100%;
            }
            .sp-provider-heading {
                display: flex;
                flex-direction: column;
                align-items: flex-start;
                gap: 3px;
            }
            .sp-provider-heading h3 {
                margin: 0;
                font-size: 14px;
                font-weight: 600;
                color: var(--sp-color-text);
            }
            .sp-provider-tags {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 4px;
                min-width: 0;
            }
            .sp-provider-tags > .sp-tag {
                max-width: 100%;
                white-space: normal;
            }
            .sp-provider-title {
                display: flex;
                align-items: center;
                gap: 8px;
                min-width: 0;
            }
            .sp-acp-agent-card-body { min-width: 0; }
            .sp-acp-agent-summary {
                display: -webkit-box;
                -webkit-box-orient: vertical;
                -webkit-line-clamp: 2;
                overflow: hidden;
                overflow-wrap: anywhere;
                word-break: break-word;
                white-space: normal;
                line-height: 1.4;
            }
            .sp-card-actions { display: flex; gap: 4px; }
            .sp-oauth-btn {
                display: inline-flex;
                align-items: center;
                gap: 5px;
                margin-top: 8px;
                padding: 4px 10px;
                border: 1px solid var(--sp-color-border);
                border-radius: 6px;
                background: transparent;
                color: var(--sp-color-text-secondary);
                font-size: 12px;
                font-weight: 500;
                font-family: inherit;
                cursor: pointer;
                transition: color 0.15s, border-color 0.15s, background 0.15s;
            }
            .sp-oauth-btn:hover {
                color: var(--sp-color-primary);
                border-color: var(--sp-color-primary);
                background: var(--sp-color-primary-light);
            }
            .sp-oauth-btn:active { transform: scale(0.98); }
            .sp-card-actions .sp-oauth-btn { margin-top: 0; }
            .sp-card-action-btn {
                width: 32px; height: 32px;
                display: flex; align-items: center; justify-content: center;
                border-radius: var(--sp-radius-sm);
                border: 1px solid var(--sp-color-border);
                background: var(--sp-color-bg);
                color: var(--sp-color-text-secondary);
                cursor: pointer;
                transition: all 0.15s;
            }
            .sp-card-action-btn:hover { background: rgba(0,0,0,0.04); }
            html[data-theme='dark'] .sp-card-action-btn:hover { background: rgba(255,255,255,0.06); }
            .sp-delete-btn:hover { background: rgba(0,0,0,0.04); }
            html[data-theme='dark'] .sp-delete-btn:hover { background: rgba(255,255,255,0.06); }

            /* ── Add button (dashed border) ── */
            .sp-add-btn {
                width: 100%;
                padding: 12px;
                font-size: 12.5px;
                color: var(--sp-color-text-tertiary);
                background: transparent;
                border: 1.5px dashed #D8D4CE;
                border-radius: var(--sp-radius-lg);
                cursor: pointer;
                transition: all 0.15s;
                font-family: var(--font-sans);
            }
            .sp-add-btn:hover {
                color: var(--sp-color-primary);
                border-color: var(--sp-color-primary);
            }
            html[data-theme='dark'] .sp-add-btn:hover {
                background: rgba(255,255,255,0.03);
            }

            /* ── Tags / Badges ── */
            .sp-tag {
                display: inline-flex;
                align-items: center;
                padding: 1px 7px;
                font-size: 10px;
                font-weight: 500;
                border-radius: 5px;
                white-space: nowrap;
                flex-shrink: 0;
            }
            .sp-tag-primary {
                background: var(--sp-color-primary-light);
                color: var(--sp-color-primary);
                border: 1px solid #c7d2fe;
            }
            .sp-tag-success {
                background: var(--sp-color-success-light);
                color: var(--sp-color-success);
                border: none;
            }
            .sp-tag-warning {
                background: var(--sp-color-warning-light);
                color: var(--sp-color-warning);
                border: none;
            }
            .sp-tag-neutral {
                background: #F1EFEC;
                color: var(--sp-color-text-tertiary);
                border: none;
            }
            .sp-tag-blue {
                background: var(--sp-color-blue-light);
                color: var(--sp-color-blue);
                border: none;
            }
            .sp-tag-sky {
                background: #f0f9ff;
                color: #0284c7;
                border: 1px solid #bae6fd;
            }
            .sp-tag-emerald {
                background: #ecfdf5;
                color: #059669;
                border: 1px solid #a7f3d0;
            }
            .sp-tag-teal {
                background: #f0fdfa;
                color: #0d9488;
                border: 1px solid #99f6e4;
            }
            html[data-theme='dark'] .sp-tag-teal {
                background: rgba(13, 148, 136, 0.12);
                color: #5eead4;
                border-color: rgba(13, 148, 136, 0.3);
            }
            html[data-theme='dark'] .sp-tag-blue {
                background: rgba(59, 130, 246, 0.12);
                color: #93c5fd;
                border-color: rgba(59, 130, 246, 0.3);
            }
            html[data-theme='dark'] .sp-tag-emerald {
                background: rgba(5, 150, 105, 0.12);
                color: #6ee7b7;
                border-color: rgba(5, 150, 105, 0.3);
            }

            /* ── Telemetry URL Input ── */
            .sp-telemetry-url {
                flex: 1;
                min-width: 0;
                font-family: var(--sp-font-mono, 'Maple Mono', 'Cascadia Code', 'Fira Code', 'JetBrains Mono', 'Consolas', 'Monaco', monospace);
                font-size: 13px;
                color: var(--sp-color-text);
                background: transparent;
                border: 1px solid transparent;
                border-radius: var(--sp-radius-sm, 6px);
                padding: 4px 8px;
                outline: none;
                transition: border-color 0.15s, background 0.15s;
            }
            .sp-telemetry-url:hover {
                background: rgba(0,0,0,0.03);
            }
            html[data-theme='dark'] .sp-telemetry-url:hover {
                background: rgba(255,255,255,0.04);
            }
            .sp-telemetry-url:focus {
                border-color: var(--sp-color-primary);
                background: var(--sp-color-bg);
                outline: none;
            }
            .sp-telemetry-delete-btn:hover {
                color: var(--sp-color-danger, #ef4444) !important;
                background: rgba(239, 68, 68, 0.08) !important;
            }

            /* ── Telemetry Endpoint Row ── */
            .sp-telemetry-row {
                display: flex;
                align-items: center;
                gap: 12px;
                padding: 10px 14px;
                border-radius: var(--sp-radius-md, 8px);
                border: 1px solid var(--sp-color-border-light);
                background: var(--sp-color-bg-page, #F5F4F2);
                transition: border-color 0.15s, box-shadow 0.15s;
            }
            .sp-telemetry-row:hover {
                border-color: var(--sp-color-border);
                box-shadow: var(--sp-shadow-sm, 0 1px 2px rgba(0,0,0,0.05));
            }
            html[data-theme='dark'] .sp-telemetry-row {
                background: rgba(255,255,255,0.03);
                border-color: var(--od-border, #1f2937);
            }
            html[data-theme='dark'] .sp-telemetry-row:hover {
                border-color: var(--od-border-strong, #374151);
                background: rgba(255,255,255,0.05);
            }
            .sp-telemetry-row .sp-toggle-switch {
                margin-left: 0;
            }
            .sp-tag-purple {
                background: #faf5ff;
                color: #7c3aed;
                border: 1px solid #e9d5ff;
            }
            .sp-tag-amber {
                background: #fffbeb;
                color: #d97706;
                border: 1px solid #fde68a;
            }

            /* ── Divider with text ── */
            .sp-divider-text {
                display: flex;
                align-items: center;
                gap: 16px;
                margin: 24px 0;
                color: var(--sp-color-text-tertiary);
                font-size: 13px;
                font-weight: 500;
            }
            .sp-divider-text::before,
            .sp-divider-text::after {
                content: '';
                flex: 1;
                border-top: 1px dashed var(--sp-color-border);
            }

            /* ── Color Swatch ── */
            .sp-color-options {
                display: flex;
                gap: 8px;
                padding: 8px 0;
            }
            .sp-color-swatch {
                width: 32px;
                height: 32px;
                border-radius: 50%;
                cursor: pointer;
                border: 3px solid transparent;
                transition: all 0.15s;
                position: relative;
            }
            .sp-color-swatch:hover { transform: scale(1.1); }
            .sp-color-swatch.selected {
                border-color: var(--sp-color-primary);
                box-shadow: 0 0 0 2px var(--sp-color-bg), 0 0 0 4px var(--sp-color-primary);
                transform: scale(1.05);
            }

            /* ── Slider ── */
            .sp-slider-row {
                display: flex;
                align-items: center;
                gap: 16px;
                padding: 10px 0;
            }
            .sp-slider-row input[type="range"] {
                flex: 1;
                accent-color: var(--sp-color-primary);
                height: 4px;
                cursor: pointer;
            }
            .sp-slider-value {
                font-size: 14px;
                font-weight: 600;
                min-width: 36px;
                text-align: right;
                color: var(--sp-color-text);
            }

            /* ── Keyboard Shortcut ── */
            .sp-shortcut { display: inline-flex; align-items: center; gap: 4px; }
            .sp-shortcut kbd {
                display: inline-block;
                padding: 2px 8px;
                font-size: 12px;
                font-family: var(--font-sans);
                font-weight: 600;
                background: var(--sp-color-bg);
                border: 1px solid var(--sp-color-border);
                border-radius: 4px;
                box-shadow: 0 1px 0 var(--sp-color-border);
                color: var(--sp-color-text-secondary);
            }

            /* ── 安全中心：内嵌安全网关应用页 ── */
            .sp-security-host { display: block; }
            .sp-security-frame {
                display: block; width: 100%; border: 0;
                /* 内嵌页是完整页面，会自己画浅灰底与白色卡片；iframe 本身保持透明，
                   由内容区的 22px 内边距露出这层底，卡片才不会顶到窗口边缘。
                   不套外框，避免「卡片套卡片」多出一层。 */
                background: transparent;
                /* 内容区已经自带滚动条，内嵌页自己滚，外层不再多一条 */
                overflow: hidden;
            }
            .sp-security-hint {
                margin: 0; font-size: 12.5px; line-height: 1.6;
                color: var(--sp-color-text-secondary, #4A4642);
            }

            /* ── Scrollbar ── */
            .sp-scroll-content { min-width: 0; padding: 16px 22px 8px; }
            /* 安全中心是整页铺满的内嵌应用，底部要贴住版本栏：
               留着 8px 下内边距会在 iframe 与版本栏之间露出一条底色缝，
               看起来像内容没铺到底。左右与上方的内边距保留，卡片不贴窗口边缘。 */
            .sp-scroll-content[data-flush-bottom='1'] { padding-bottom: 0; }
            .sp-scroll-content::-webkit-scrollbar { width: 6px; }
            .sp-scroll-content::-webkit-scrollbar-track { background: transparent; }
            .sp-scroll-content::-webkit-scrollbar-thumb {
                background: #d1d5db;
                border-radius: 3px;
            }
            .sp-scroll-content::-webkit-scrollbar-thumb:hover { background: #9ca3af; }
            html[data-theme='dark'] setting-panel .sp-scroll-content::-webkit-scrollbar-thumb {
                background: rgba(255, 255, 255, 0.18);
            }
            html[data-theme='dark'] setting-panel .sp-scroll-content::-webkit-scrollbar-thumb:hover {
                background: rgba(255, 255, 255, 0.28);
            }

            /* ── Header ── */
            .sp-header {
                position: sticky; top: 0; z-index: 10;
                background: color-mix(in srgb, var(--sp-color-bg-page) 88%, transparent);
                backdrop-filter: blur(12px);
                border-bottom: 1px solid var(--sp-color-border);
            }
            html[data-theme='dark'] .sp-header {
                background: color-mix(in srgb, var(--od-bg) 85%, transparent);
                border-bottom-color: #3B3835;
            }
            .sp-header-title {
                font-size: 17px;
                font-weight: 650;
                color: var(--sp-color-text);
            }

            /* ── Footer ── */
            .sp-footer {
                flex-shrink: 0;
                padding: 10px 22px 12px;
                /* 与内容区同底色（页面灰），不再用纯白：
                   白底横带夹在浅灰内容区下方，会读成"另一块面板"；
                   改用页面底色 + 极淡上边框，让它像是内容区的收尾而非独立区域。 */
                border-top: 1px solid var(--sp-color-border-light);
                text-align: center;
                background: var(--sp-color-bg-page);
            }
            .sp-footer-text {
                font-size: 11px;
                color: var(--sp-color-text-quaternary);
            }
            .sp-footer-link {
                font-size: 11px;
                color: var(--sp-color-primary, #DF4436);
                cursor: pointer;
                text-decoration: none;
                margin-left: 16px;
            }
            .sp-footer-link:hover {
                text-decoration: underline;
            }

            /* ── Dark mode component overrides (design spec) ── */
            html[data-theme='dark'] .sp-add-btn {
                border-color: #4A4642;
            }
            html[data-theme='dark'] .sp-tag-neutral {
                background: #2E2B28;
            }
            html[data-theme='dark'] .sp-telemetry-row {
                background: rgba(255,255,255,0.03);
                border-color: var(--od-border, #33302D);
            }
            html[data-theme='dark'] .sp-telemetry-row:hover {
                border-color: var(--od-border-strong, #3B3835);
                background: rgba(255,255,255,0.05);
            }
        </style>
        <div class="w-full h-full overflow-hidden flex flex-col" style="background:var(--sp-color-bg-page)">
            <!-- 固定在右上角的工具栏 -->
            <div id="setting-panel-toolbar" class="sp-fixed-toolbar"></div>

            <!-- 顶部标题栏 -->
            <div class="sp-header">
                <div class="px-6 py-4 flex items-center">
                    <h1 class="sp-header-title">${this._t('sp.title')}</h1>
                    <span id="save-indicator" class="ml-4 text-xs text-green-500 opacity-0 transition-opacity duration-300 flex items-center gap-1">
                        <i class="fas fa-check-circle"></i> ${this._t('sp.saved')}
                    </span>
                </div>
            </div>

            <!-- 主体：左栏导航 + 内容区 -->
            <div class="flex-1 flex overflow-hidden">
                <!-- 左栏导航：延伸到面板底部，不与右列共享底栏 -->
                <nav class="sp-nav" style="background:var(--sp-color-bg-sidebar); border-right:1px solid var(--sp-color-border); padding:16px 12px;">
                    ${tabButtons}
                </nav>

                <!-- 右列：可滚动内容区 + 底栏。
                     底栏放在这一列而不是横跨整宽：横跨会把左侧导航在底栏上方截断，
                     导航底边与面板底边之间多出一条白色横带，两种底色直接相邻，
                     看上去像是左栏没铺满。 -->
                <div class="flex-1 flex flex-col min-w-0 overflow-hidden">
                    <!-- 可滚动内容区 -->
                    <div class="sp-scroll-content flex-1 overflow-y-auto">
                        <div id="tab-general" class="${this._activeTab === 'general' ? '' : 'hidden'} space-y-5">
                            ${this.renderUpdateSection()}
                            <div id="general-sections">${this.renderGeneralSection()}</div>
                        </div>
                        <div id="tab-models" class="${this._activeTab === 'models' ? '' : 'hidden'} space-y-5">
                            ${this.renderProvidersSection()}
                            ${this.renderModelsSection()}
                            ${this.renderDefaultModelsSection()}
                        </div>
                        <div id="tab-tasks" class="${this._activeTab === 'tasks' ? '' : 'hidden'} space-y-5">
                            ${this.renderTaskSection()}
                        </div>
                        <div id="tab-memory" class="${this._activeTab === 'memory' ? '' : 'hidden'} space-y-5">
                            ${this.renderMemorySection()}
                        </div>
                        <div id="tab-channels" class="${this._activeTab === 'channels' ? '' : 'hidden'} space-y-5">
                            <channel-settings-panel></channel-settings-panel>
                        </div>
                        <div id="tab-security" class="${this._activeTab === 'security' ? '' : 'hidden'} space-y-5">
                            ${this.renderSecuritySection()}
                        </div>
                        <div id="tab-agents" class="${this._activeTab === 'agents' ? '' : 'hidden'} space-y-5">
                            ${this.renderAcpAgentsSection()}
                        </div>
                        <div id="tab-search" class="${this._activeTab === 'search' ? '' : 'hidden'} space-y-5">
                            ${this.renderSearchSection()}
                        </div>
                        <div id="tab-registries" class="${this._activeTab === 'registries' ? '' : 'hidden'} space-y-5"></div>
                        <div id="tab-wizard" class="${this._activeTab === 'wizard' ? '' : 'hidden'} space-y-5">
                            ${this.renderWizardSection()}
                        </div>
                    </div>

                    <!-- 底部版本信息栏：只属于右列，宽度与内容区一致 -->
                    <div class="sp-footer">
                        <span class="sp-footer-text">OpenDesk v${this.appVersion || '...'} · ${this.buildTime ? `${this._t(this.buildTime.dev ? 'sp.build.dev' : 'sp.build.time')} ${this.buildTime.formatted}` : ''}</span>
                        <a class="sp-footer-link" id="privacy-link">${this._t('sp.privacy')}</a>
                    </div>
                </div>
            </div>
        </div>

        `;

        this._syncRepositorySettingsTab();
        this._createSettingPanelToolbar();
        this._hasRendered = true;
        // 直接以「安全中心」作为初始页签时（initial-tab）也要挂上内嵌页
        if (this._activeTab === 'security') this._mountSecurityApp();
    }

    _createSettingPanelToolbar() {
        const container = this.querySelector('#setting-panel-toolbar');
        if (!container) return;
        // toolbar is now empty (buttons moved to inline button group)
    }

    /**
     * 「安全中心」页签内容。
     *
     * 安全网关（agentgate）整套界面是独立应用（Dashboard 表格、AgentMoss 策略控制台 iframe、
     * 配置表单，共 3.4k 行），不适合在设置面板里重写一遍，因此这里嵌它的应用页：与侧边栏
     * 「应用」里打开的是同一个 application.html 壳，主题/字体/语言都通过既有子 frame 通道同步。
     *
     * 插件通过 ctx.features.disableApplication('agentgate') 禁用该应用时不再挂载：此时
     * callMainWorld 一律返回 disabled 错误，挂上去只会是一屏报错。
     */
    renderSecuritySection() {
        if (isApplicationDisabledByFeature('agentgate')) {
            return `<section class="sp-section">
                <div class="sp-section-card">
                    <p class="sp-security-hint">${escapeHtml(this._t('sp.security.disabledHint'))}</p>
                </div>
            </section>`;
        }
        return '<div id="security-app-host" class="sp-security-host"></div>';
    }

    /** 首次切到「安全中心」时才创建应用 iframe：不打开该页就不必拉起 AgentGate 界面 */
    _mountSecurityApp() {
        const host = this.querySelector('#security-app-host');
        if (!host || host.dataset.mounted === '1') return;
        const frame = document.createElement('iframe');
        frame.id = 'security-app-frame';
        frame.className = 'sp-security-frame';
        frame.title = this._t('sp.tab.security');
        // 与侧边栏「应用」打开内置应用走同一个壳页面（applicationBundleName 决定加载哪个 entry）
        // highlightEventId 直接放进 URL：entry 初始化时就能读到，直接把「实时状态」
        // 渲染为默认页——否则要先渲染配置页、等 800ms 补发消息后才切过去（可见闪烁）。
        const hl = this.getAttribute('initial-highlight-event');
        frame.src =
            './application.html?applicationBundleName=agentgate' +
            (hl ? `&highlightEventId=${encodeURIComponent(hl)}` : '');
        host.dataset.mounted = '1';
        host.replaceChildren(frame);
        this._syncSecurityFrameHeight();
        this._syncSecurityFrameChrome();
        this._postPendingHighlight();
    }

    /**
     * 补发「高亮某条拦截记录」请求。
     *
     * 浮窗点「查看详情」时要求直接定位到那条记录，但内嵌页是懒加载的，此刻 iframe 里的 entry
     * 还没起来。application-host 要先拉配置、动态 import entry 才挂监听，所以等一个延时再发；
     * entry 对这种消息幂等（只是切到 dashboard 并设高亮 id），重复接收无害。
     */
    _postPendingHighlight() {
        const highlightEventId = this.getAttribute('initial-highlight-event');
        if (!highlightEventId) return;
        // 内嵌页懒加载（application-host 先拉配置、动态 import entry 才挂监听），
        // 固定 800ms 在慢机器上可能早于监听就绪 → 消息丢失、高亮不出现。
        // entry 对 HIGHLIGHT_EVENT 幂等（切 dashboard + 设高亮 id），
        // 因此用「首发 + 重试兜底」而不是精确等待。
        const send = () => {
            const win = this.querySelector('#security-app-frame')?.contentWindow;
            if (win) win.postMessage({ type: 'HIGHLIGHT_EVENT', highlightEventId }, '*');
        };
        [800, 2000, 4000].forEach((ms) => setTimeout(send, ms));
    }

    /**
     * 让应用 iframe 精确填满内容区可视高度。
     *
     * 内容区是 overflow-y-auto，若 iframe 用固定高度会与页面滚动条叠成两层滚动条；
     * 用 clientHeight 减 padding 换算，缩放（scale_factor）变化时同样正确。
     */
    _syncSecurityFrameHeight() {
        const frame = this.querySelector('#security-app-frame');
        const content = this.querySelector('.sp-scroll-content');
        if (!frame || !content) return;
        const styles = getComputedStyle(content);
        const inner =
            content.clientHeight - (parseFloat(styles.paddingTop) || 0) - (parseFloat(styles.paddingBottom) || 0);
        frame.style.height = `${Math.max(420, Math.round(inner))}px`;
    }

    /**
     * 把字体预设 / 主题转发给内嵌的安全网关页。
     *
     * 主窗口的 broadcastFontSettings / broadcastThemeSettings 只遍历 appFrameCache（侧边栏「应用」
     * 打开的 iframe），设置面板里的这个 frame 不在那张表里，不补发就会停在旧字体/旧配色上。
     */
    _forwardChromeToSecurityFrame(payload) {
        const frame = this.querySelector('#security-app-frame');
        frame?.contentWindow?.postMessage(payload, '*');
    }

    /**
     * iframe 初次加载后补一次当前字体 / 主题。
     *
     * 内嵌页启动时会自己向 themeAPI 取主题、向 settingAPI 取字体预设，正常已是最新；
     * 但 onload 恰好早于本面板写 currentData 时可能取到旧值，这里再推一次做兜底。
     */
    _syncSecurityFrameChrome() {
        const frame = this.querySelector('#security-app-frame');
        const win = frame?.contentWindow;
        if (!win) return;
        const theme = document.documentElement.dataset.theme;
        const preset = document.documentElement.getAttribute('data-font-preset');
        // iframe 里 entry 的监听要到动态 import 之后才装好，跟着 load 事件再多等一拍
        setTimeout(() => {
            const cw = this.querySelector('#security-app-frame')?.contentWindow;
            if (!cw) return;
            if (theme) cw.postMessage({ type: 'THEME_SETTINGS', theme }, '*');
            if (preset) cw.postMessage({ type: 'FONT_SETTINGS', fontPreset: preset }, '*');
        }, 300);
    }

    _syncRepositorySettingsTab() {
        const tab = this.querySelector('#tab-registries');
        if (!tab) return;
        const disabled = isFeatureDisabled('repository_settings');
        const navItem = this.querySelector('.sp-nav-item[data-tab="registries"]');
        if (navItem) navItem.hidden = disabled;
        if (disabled) {
            if (this._activeTab === 'registries') this._switchTab('general');
            tab.replaceChildren();
        } else if (!tab.firstElementChild) {
            tab.innerHTML = `
                <benchmark-channel-settings style="display:block"></benchmark-channel-settings>
                <plugin-channel-settings style="display:block"></plugin-channel-settings>`;
        }
    }

    _switchTab(tab) {
        if (tab === 'registries' && isFeatureDisabled('repository_settings')) tab = 'general';
        this._activeTab = tab;
        this.querySelectorAll('.sp-nav-item[data-tab]').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.tab === tab);
        });
        for (const id of SETTING_TAB_IDS) {
            const el = this.querySelector(`#tab-${id}`);
            if (el) el.classList.toggle('hidden', id !== tab);
        }
        // 安全中心整页铺满，底部不留白以贴住版本栏；其他页签恢复常规下内边距。
        // 用 setAttribute 赋 '1' 而不是 toggleAttribute：后者产出空值属性，
        // 与 CSS 里的 [data-flush-bottom='1'] 匹配不上。
        const scrollEl = this.querySelector('.sp-scroll-content');
        if (scrollEl) {
            if (tab === 'security') scrollEl.setAttribute('data-flush-bottom', '1');
            else scrollEl.removeAttribute('data-flush-bottom');
        }
        if (tab === 'security') {
            this._mountSecurityApp();
            // 切走再切回时内容区 padding 变了，iframe 高度要跟着重算
            this._syncSecurityFrameHeight();
        }
        this._startupController?.setGeneralVisible(tab === 'general');
    }

    renderWizardSection() {
        return `
        <section class="sp-section">
            <h2 class="sp-section-title">${this._t('sp.wizard.title')}</h2>
            <div class="sp-section-card">
            <div class="sp-toggle-row">
                <div class="sp-toggle-info">
                    <div class="sp-toggle-label">${this._t('sp.wizard.rerun')}</div>
                    <div class="sp-toggle-desc">${this._t('sp.wizard.rerun.desc')}</div>
                </div>
                <button class="sp-btn sp-btn-secondary" id="run-wizard-btn">${this._t('sp.wizard.run')}</button>
            </div>
            </div>
        </section>
        `;
    }

    _getAcpAgents() {
        const agents = this.currentData?.applications?.acpmgr?.agents;
        return Array.isArray(agents) ? agents : [];
    }

    renderAcpAgentsSection() {
        const agents = this._getAcpAgents();
        const cards = agents
            .map((agent, index) => {
                const isHttp = agent.transport?.type === 'streamableHttp';
                const executionLocation = agent.execution?.location || (isHttp ? 'agent' : 'client');
                const endpoint = isHttp
                    ? agent.transport.url
                    : [agent.transport?.command, ...(agent.transport?.args || [])].filter(Boolean).join(' ');
                return `
                <div class="sp-card sp-acp-agent-card">
                    <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:14px;min-width:0">
                        <div class="sp-acp-agent-card-body" style="flex:1">
                            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                                <h3 style="font-size:14px;font-weight:600;color:var(--sp-color-text)">${escapeHtml(agent.name)}</h3>
                                <span class="sp-tag sp-tag-neutral">${isHttp ? 'Streamable HTTP' : 'stdio'}</span>
                                <span class="sp-tag sp-tag-neutral">ACP v${agent.protocolVersion === 2 ? '2' : '1'}</span>
                                <span class="sp-tag sp-tag-neutral">${
                                    executionLocation === 'client'
                                        ? this._t('sp.agents.execution.client')
                                        : this._t('sp.agents.execution.agent')
                                }</span>
                                <span class="sp-tag ${agent.enabled === false ? 'sp-tag-neutral' : 'sp-tag-success'}">
                                    ${agent.enabled === false ? this._t('sp.agents.disabled') : this._t('sp.agents.enabled')}
                                </span>
                                ${agent.dispatchable ? `<span class="sp-tag sp-tag-neutral">${this._t('sp.agents.dispatchable')}</span>` : ''}
                            </div>
                            <div class="sp-acp-agent-summary" style="font-size:12px;color:var(--sp-color-text-secondary);margin-top:5px" title="${escapeHtml(endpoint)}">${escapeHtml(endpoint)}</div>
                            ${agent.whenToUse ? `<p style="font-size:12px;color:var(--sp-color-text-tertiary);margin-top:5px">${escapeHtml(agent.whenToUse)}</p>` : ''}
                        </div>
                        <div style="display:flex;gap:6px;flex-shrink:0">
                            <button class="edit-acp-agent-btn sp-btn sp-btn-sm sp-btn-secondary" data-index="${index}">${this._t('sp.agents.edit')}</button>
                            <button class="delete-acp-agent-btn sp-btn sp-btn-sm sp-btn-danger" data-index="${index}">${this._t('sp.agents.delete')}</button>
                        </div>
                    </div>
                </div>`;
            })
            .join('');

        return `
        <section class="sp-section">
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:16px">
                <div>
                    <h2 class="sp-section-title">${this._t('sp.agents.title')}</h2>
                    <p class="sp-section-desc" style="margin-bottom:0">${this._t('sp.agents.desc')}</p>
                </div>
                <button id="add-acp-agent-btn" class="sp-btn sp-btn-primary" style="flex-shrink:0">
                    <i class="fas fa-plus"></i> ${this._t('sp.agents.add')}
                </button>
            </div>
            <div style="display:grid;gap:12px">
                ${cards || `<div class="sp-section-card" style="text-align:center;color:var(--sp-color-text-tertiary);font-size:13px;padding:28px">${this._t('sp.agents.empty')}</div>`}
            </div>
            <p class="sp-form-hint" style="margin-top:12px"><i class="fas fa-shield-halved" style="margin-right:5px"></i>${this._t('sp.agents.secretHint')}</p>
        </section>`;
    }

    _bindAcpAgentEvents() {
        this.querySelector('#add-acp-agent-btn')?.addEventListener('click', () => {
            this.showAcpAgentPresetModal();
        });
        this.querySelectorAll('.edit-acp-agent-btn').forEach((button) => {
            button.addEventListener('click', () => {
                this.showAcpAgentEditModal(Number(button.dataset.index));
            });
        });
        this.querySelectorAll('.delete-acp-agent-btn').forEach((button) => {
            button.addEventListener('click', () => {
                void this.deleteAcpAgent(Number(button.dataset.index));
            });
        });
    }

    showAcpAgentPresetModal() {
        const presetCards = ACP_AGENT_PRESETS.map(
            (preset) => `
                <button class="acp-agent-preset-btn od-sp-template-card od-sp-agent-template-card" data-preset-id="${preset.id}">
                    <span class="name">${escapeHtml(preset.name)}</span>
                    <span class="description">${escapeHtml(this._t(preset.descriptionKey))}</span>
                    <span class="package">${escapeHtml(preset.packageName)}</span>
                </button>
            `
        ).join('');

        this.showModal(`
            <div class="od-confirm-modal-card od-sp-largest">
                <div class="od-confirm-modal-banner info">
                    <div class="od-confirm-modal-icon"><i class="fas fa-robot"></i></div>
                    <div class="od-confirm-modal-banner-text">
                        <div class="od-confirm-modal-title">${this._t('sp.agents.catalog.title')}</div>
                    </div>
                    <button class="od-confirm-modal-close modal-close-btn">${CLOSE_SVG}</button>
                </div>
                <div class="od-confirm-modal-body od-sp-scroll">
                    <p class="od-sp-agent-catalog-description">${this._t('sp.agents.catalog.description')}</p>
                    <div class="od-sp-agent-template-grid">
                        ${presetCards}
                        <button class="acp-agent-custom-btn od-sp-template-custom od-sp-agent-custom">
                            <i class="fas fa-plus"></i>
                            <span>${this._t('sp.agents.catalog.custom')}</span>
                        </button>
                    </div>
                </div>
                <div class="od-confirm-modal-footer">
                    <button class="od-confirm-btn od-confirm-btn-cancel modal-close-btn">${this._t('common.close')}</button>
                </div>
            </div>
        `);

        this.querySelectorAll('.acp-agent-preset-btn').forEach((button) => {
            button.addEventListener('click', () => {
                const presetId = button.dataset.presetId;
                const preset = ACP_AGENT_PRESETS.find((candidate) => candidate.id === presetId);
                if (!preset) return;
                const platform = window.systemInfo?.platform || 'linux';
                const draft = createAcpAgentPresetDraft(preset.id, platform, (key) => this._t(key));
                this.closeModal();
                this.showAcpAgentEditModal(-1, draft, {
                    showDownloadNotice: preset.requiresDownloadNotice
                });
            });
        });
        this.querySelector('.acp-agent-custom-btn')?.addEventListener('click', () => {
            this.closeModal();
            this.showAcpAgentEditModal(-1);
        });
        this.querySelectorAll('.modal-close-btn').forEach((button) => {
            button.addEventListener('click', () => this.closeModal());
        });
    }

    _readAcpAgentForm(profileId = '') {
        return buildAcpAgentProfile({
            id: profileId,
            name: this.querySelector('#acp-agent-name')?.value || '',
            enabled: this.querySelector('#acp-agent-enabled')?.checked === true,
            dispatchable: this.querySelector('#acp-agent-dispatchable')?.checked === true,
            whenToUse: this.querySelector('#acp-agent-when-to-use')?.value || '',
            protocolVersion: this.querySelector('#acp-agent-protocol-version')?.getAttribute('value') || '1',
            transportType: this.querySelector('#acp-agent-transport')?.getAttribute('value') || 'stdio',
            command: this.querySelector('#acp-agent-command')?.value || '',
            argsJson: this.querySelector('#acp-agent-args')?.value || '[]',
            cwd: this.querySelector('#acp-agent-cwd')?.getAttribute('value') || 'workspace',
            fixedCwd: this.querySelector('#acp-agent-fixed-cwd')?.value || '',
            envJson: this.querySelector('#acp-agent-env')?.value || '{}',
            inheritEnv: this.querySelector('#acp-agent-inherit-env')?.checked === true,
            url: this.querySelector('#acp-agent-url')?.value || '',
            headersJson: this.querySelector('#acp-agent-headers')?.value || '{}',
            cookies: this.querySelector('#acp-agent-cookies')?.getAttribute('value') || 'include',
            modeId: this.querySelector('#acp-agent-mode')?.value || '',
            configOptionsJson: this.querySelector('#acp-agent-config-options')?.value || '{}',
            mcpPolicy: this.querySelector('#acp-agent-mcp-policy')?.getAttribute('value') || 'none',
            mcpServerIds: this.querySelector('#acp-agent-mcp-server-choices')
                ? Array.from(this.querySelectorAll('[data-acp-mcp-server-id]:checked'))
                      .map((input) => input.dataset.acpMcpServerId)
                      .filter(Boolean)
                      .join(',')
                : this.querySelector('#acp-agent-mcp-servers')?.value || '',
            executionLocation: this.querySelector('#acp-agent-execution-location')?.getAttribute('value') || 'client',
            agentWorkspaceStrategy:
                this.querySelector('#acp-agent-agent-workspace-strategy')?.getAttribute('value') || 'fixed',
            remotePlatform: this.querySelector('#acp-agent-remote-platform')?.getAttribute('value') || 'posix',
            remoteCwd: this.querySelector('#acp-agent-remote-cwd')?.value || '',
            mappingLocalRoot: this.querySelector('#acp-agent-mapping-local-root')?.value || '',
            mappingRemoteRoot: this.querySelector('#acp-agent-mapping-remote-root')?.value || '',
            clientWorkspaceStrategy:
                this.querySelector('#acp-agent-client-workspace-strategy')?.getAttribute('value') || 'task',
            clientFixedCwd: this.querySelector('#acp-agent-client-fixed-cwd')?.value || '',
            clientCompatibility: this.querySelector('#acp-agent-client-compatibility')?.value || 'preferred',
            clientAgentCwd: this.querySelector('#acp-agent-client-agent-cwd')?.value || '',
            clientAgentPlatform:
                this.querySelector('#acp-agent-client-agent-platform')?.getAttribute('value') || 'posix',
            authMethodId: this.querySelector('#acp-agent-auth-method')?.getAttribute('value') || '',
            connectTimeoutMs: this.querySelector('#acp-agent-connect-timeout')?.value || '30000',
            promptTimeoutMs: this.querySelector('#acp-agent-prompt-timeout')?.value || '1800000',
            reconnectEnabled: this.querySelector('#acp-agent-reconnect')?.checked === true,
            maxAttempts: this.querySelector('#acp-agent-max-attempts')?.value || '',
            initialDelayMs: this.querySelector('#acp-agent-initial-delay')?.value || '',
            maxDelayMs: this.querySelector('#acp-agent-max-delay')?.value || ''
        });
    }

    _showAcpAgentFormError(error) {
        const code = error instanceof AcpAgentFormError ? error.code : 'unknown';
        const key = `sp.agents.error.${code}`;
        window.notificationAPI.sendNotification(
            'error',
            this._t('sp.agents.validationFailed'),
            error instanceof AcpAgentFormError ? this._t(key) : error.message
        );
    }

    showAcpAgentEditModal(index, template = null, options = {}) {
        const isEdit = index >= 0;
        const profile = isEdit ? this._getAcpAgents()[index] : template;
        const transport = profile?.transport || {
            type: 'stdio',
            command: '',
            args: [],
            cwd: 'workspace',
            env: {},
            inheritEnv: true
        };
        const reconnect = profile?.reconnect || {
            enabled: true,
            maxAttempts: 3,
            initialDelayMs: 500,
            maxDelayMs: 5000
        };
        const timeouts = profile?.timeouts || { connectMs: 30000, promptMs: 1800000 };
        const session = profile?.session || { configOptions: {}, mcpPolicy: 'none', mcpServerIds: [] };
        const isHttp = transport.type === 'streamableHttp';
        const execution =
            profile?.execution ||
            (isHttp
                ? { location: 'agent', workspace: { strategy: 'legacy' } }
                : { location: 'client', workspace: { strategy: 'task' }, compatibility: 'preferred' });
        const executionLocation = execution.location === 'agent' ? 'agent' : 'client';
        const agentWorkspace = executionLocation === 'agent' ? execution.workspace : { strategy: 'fixed' };
        const clientWorkspace = executionLocation === 'client' ? execution.workspace : { strategy: 'task' };
        const mcpBindings =
            session.mcpBindings || (session.mcpServerIds || []).map((serverId) => ({ serverId, location: 'agent' }));
        const mcpPolicy = session.mcpPolicy || (mcpBindings.length > 0 ? 'custom' : 'none');
        const selectedMcpIds = new Set(
            mcpBindings.filter((binding) => binding.location === 'agent').map((binding) => binding.serverId)
        );
        const configuredMcpServers = Array.isArray(this.currentData.applications?.mcpmgr?.servers)
            ? this.currentData.applications.mcpmgr.servers
            : [];
        const mcpChoices = [
            ...configuredMcpServers.map((server) => ({
                id: server.id,
                name: server.name || server.id,
                enabled: server.enabled
            })),
            ...[...selectedMcpIds]
                .filter((id) => !configuredMcpServers.some((server) => server.id === id))
                .map((id) => ({ id, name: id, enabled: false }))
        ];
        const savedAuthMethodId = session.authMethodId || '';
        const dispatchableChecked = isEdit ? profile?.dispatchable === true : profile?.dispatchable !== false;
        const json = (value) => escapeHtml(JSON.stringify(value || {}, null, 2));

        this.showModal(`
            <div class="od-confirm-modal-card od-sp-largest">
                <div class="od-confirm-modal-banner info">
                    <div class="od-confirm-modal-icon"><i class="fas fa-robot"></i></div>
                    <div class="od-confirm-modal-banner-text">
                        <div class="od-confirm-modal-title">${isEdit ? this._t('sp.agents.modal.edit') : this._t('sp.agents.modal.add')}</div>
                    </div>
                    <button class="od-confirm-modal-close modal-close-btn">${CLOSE_SVG}</button>
                </div>
                <div class="od-confirm-modal-body od-sp-scroll">
                    ${
                        options.showDownloadNotice
                            ? `<div id="acp-agent-preset-download-notice" class="od-sp-agent-preset-notice"><i class="fas fa-circle-info"></i><span>${this._t('sp.agents.catalog.downloadNotice')}</span></div>`
                            : ''
                    }
                    <div class="od-sp-two-col">
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('sp.agents.field.name')}</label>
                            <input id="acp-agent-name" class="od-sp-fi" value="${escapeHtml(profile?.name || '')}" placeholder="Codex">
                        </div>
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('sp.agents.field.transport')}</label>
                            ${renderDropdownSelect({
                                id: 'acp-agent-transport',
                                label: this._t('sp.agents.field.transport'),
                                value: isHttp ? 'streamableHttp' : 'stdio',
                                options: [
                                    { value: 'stdio', label: 'stdio JSON-RPC' },
                                    { value: 'streamableHttp', label: 'Streamable HTTP' }
                                ]
                            })}
                        </div>
                    </div>
                    <div class="od-sp-fc">
                        <input id="acp-agent-enabled" type="checkbox" ${profile?.enabled === false ? '' : 'checked'}>
                        <label for="acp-agent-enabled">${this._t('sp.agents.field.enabled')}</label>
                    </div>
                    <div class="od-sp-fc">
                        <input id="acp-agent-dispatchable" type="checkbox" ${dispatchableChecked ? 'checked' : ''}>
                        <label for="acp-agent-dispatchable">${this._t('sp.agents.field.dispatchable')}</label>
                    </div>
                    <div class="od-sp-fg">
                        <label class="od-sp-fl">${this._t('sp.agents.field.whenToUse')}</label>
                        <textarea id="acp-agent-when-to-use" class="od-sp-fi" placeholder="${this._t('sp.agents.field.whenToUse.placeholder')}">${escapeHtml(profile?.whenToUse || '')}</textarea>
                    </div>
                    <div class="od-sp-fg">
                        <label class="od-sp-fl">${this._t('sp.agents.field.protocolVersion')}</label>
                        ${renderDropdownSelect({
                            id: 'acp-agent-protocol-version',
                            label: this._t('sp.agents.field.protocolVersion'),
                            value: profile?.protocolVersion === 2 ? '2' : '1',
                            options: [
                                { value: '1', label: 'ACP v1' },
                                { value: '2', label: `ACP v2 (${this._t('sp.agents.protocol.experimental')})` }
                            ]
                        })}
                        <div class="od-sp-hint">${this._t('sp.agents.field.protocolVersion.hint')}</div>
                    </div>

                    <div id="acp-agent-stdio-fields" ${isHttp ? 'hidden' : ''}>
                        <div class="od-sp-fs">${this._t('sp.agents.section.stdio')}</div>
                        <div class="od-sp-two-col">
                            <div class="od-sp-fg">
                                <label class="od-sp-fl">${this._t('sp.agents.field.command')}</label>
                                <input id="acp-agent-command" class="od-sp-fi" value="${escapeHtml(isHttp ? '' : transport.command)}" placeholder="codex">
                            </div>
                            <div class="od-sp-fg">
                                <label class="od-sp-fl">${this._t('sp.agents.field.cwd')}</label>
                                ${renderDropdownSelect({
                                    id: 'acp-agent-cwd',
                                    label: this._t('sp.agents.field.cwd'),
                                    value: !isHttp && transport.cwd === 'fixed' ? 'fixed' : 'workspace',
                                    options: [
                                        { value: 'workspace', label: this._t('sp.agents.cwd.workspace') },
                                        { value: 'fixed', label: this._t('sp.agents.cwd.fixed') }
                                    ]
                                })}
                            </div>
                        </div>
                        <div id="acp-agent-fixed-cwd-field" class="od-sp-fg" ${!isHttp && transport.cwd === 'fixed' ? '' : 'hidden'}>
                            <label class="od-sp-fl">${this._t('sp.agents.field.fixedCwd')}</label>
                            <input id="acp-agent-fixed-cwd" class="od-sp-fi" value="${escapeHtml(isHttp ? '' : transport.fixedCwd || '')}">
                        </div>
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('sp.agents.field.args')}</label>
                            <textarea id="acp-agent-args" class="od-sp-fi od-sp-code" spellcheck="false">${json(isHttp ? [] : transport.args)}</textarea>
                            <div class="od-sp-hint">${this._t('sp.agents.field.args.hint')}</div>
                        </div>
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('sp.agents.field.env')}</label>
                            <textarea id="acp-agent-env" class="od-sp-fi od-sp-code" spellcheck="false">${json(isHttp ? {} : transport.env)}</textarea>
                            <div class="od-sp-hint">${this._t('sp.agents.field.template.hint')}</div>
                        </div>
                        <div class="od-sp-fc">
                            <input id="acp-agent-inherit-env" type="checkbox" ${isHttp || transport.inheritEnv !== false ? 'checked' : ''}>
                            <label for="acp-agent-inherit-env">${this._t('sp.agents.field.inheritEnv')}</label>
                        </div>
                    </div>

                    <div id="acp-agent-http-fields" ${isHttp ? '' : 'hidden'}>
                        <div class="od-sp-fs">${this._t('sp.agents.section.http')}</div>
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('sp.agents.field.url')}</label>
                            <input id="acp-agent-url" class="od-sp-fi" value="${escapeHtml(isHttp ? transport.url : '')}" placeholder="https://agent.example.com/acp">
                            <div class="od-sp-hint">${this._t('sp.agents.field.url.securityHint')}</div>
                        </div>
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('sp.agents.field.headers')}</label>
                            <textarea id="acp-agent-headers" class="od-sp-fi od-sp-code" spellcheck="false">${json(isHttp ? transport.headers : {})}</textarea>
                            <div class="od-sp-hint">${this._t('sp.agents.field.template.hint')}</div>
                        </div>
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('sp.agents.field.cookies')}</label>
                            ${renderDropdownSelect({
                                id: 'acp-agent-cookies',
                                label: this._t('sp.agents.field.cookies'),
                                value: isHttp && transport.cookies === 'omit' ? 'omit' : 'include',
                                options: [
                                    { value: 'include', label: this._t('sp.agents.cookies.include') },
                                    { value: 'omit', label: this._t('sp.agents.cookies.omit') }
                                ]
                            })}
                        </div>
                    </div>

                    <div class="od-sp-fs">${this._t('sp.agents.section.execution')}</div>
                    <div class="od-sp-fg">
                        <label class="od-sp-fl">${this._t('sp.agents.field.executionLocation')}</label>
                        ${renderDropdownSelect({
                            id: 'acp-agent-execution-location',
                            label: this._t('sp.agents.field.executionLocation'),
                            value: executionLocation,
                            options: [
                                { value: 'agent', label: this._t('sp.agents.execution.agent') },
                                { value: 'client', label: this._t('sp.agents.execution.client') }
                            ]
                        })}
                        <div class="od-sp-hint">${this._t('sp.agents.field.executionLocation.hint')}</div>
                        <div id="acp-agent-client-runtime-warning" class="od-sp-agent-preset-notice" ${executionLocation === 'client' ? '' : 'hidden'}>
                            <i class="fas fa-triangle-exclamation"></i>
                            <span>${this._t('sp.agents.execution.client.compatibilityWarning')}</span>
                        </div>
                    </div>
                    <div id="acp-agent-agent-execution-fields" ${executionLocation === 'agent' ? '' : 'hidden'}>
                        ${
                            agentWorkspace.strategy === 'legacy'
                                ? `<div class="od-sp-agent-preset-notice"><i class="fas fa-triangle-exclamation"></i><span>${this._t('sp.agents.execution.legacyWarning')}</span></div>`
                                : ''
                        }
                        <div class="od-sp-two-col">
                            <div class="od-sp-fg">
                                <label class="od-sp-fl">${this._t('sp.agents.field.agentWorkspaceStrategy')}</label>
                                ${renderDropdownSelect({
                                    id: 'acp-agent-agent-workspace-strategy',
                                    label: this._t('sp.agents.field.agentWorkspaceStrategy'),
                                    value: agentWorkspace.strategy === 'mapped' ? 'mapped' : 'fixed',
                                    options: [
                                        { value: 'fixed', label: this._t('sp.agents.workspace.fixedRemote') },
                                        { value: 'mapped', label: this._t('sp.agents.workspace.mapped') }
                                    ]
                                })}
                            </div>
                            <div class="od-sp-fg">
                                <label class="od-sp-fl">${this._t('sp.agents.field.remotePlatform')}</label>
                                ${renderDropdownSelect({
                                    id: 'acp-agent-remote-platform',
                                    label: this._t('sp.agents.field.remotePlatform'),
                                    value: agentWorkspace.platform === 'windows' ? 'windows' : 'posix',
                                    options: [
                                        { value: 'posix', label: 'POSIX' },
                                        { value: 'windows', label: 'Windows' }
                                    ]
                                })}
                            </div>
                        </div>
                        <div id="acp-agent-remote-cwd-field" class="od-sp-fg" ${agentWorkspace.strategy === 'mapped' ? 'hidden' : ''}>
                            <label class="od-sp-fl">${this._t('sp.agents.field.remoteCwd')}</label>
                            <input id="acp-agent-remote-cwd" class="od-sp-fi" value="${escapeHtml(agentWorkspace.strategy === 'fixed' ? agentWorkspace.path : '')}" placeholder="/workspace/project">
                            <div class="od-sp-hint">${this._t('sp.agents.field.remoteCwd.hint')}</div>
                        </div>
                        <div id="acp-agent-mapping-fields" ${agentWorkspace.strategy === 'mapped' ? '' : 'hidden'}>
                            <div class="od-sp-two-col">
                                <div class="od-sp-fg">
                                    <label class="od-sp-fl">${this._t('sp.agents.field.mappingLocalRoot')}</label>
                                    <input id="acp-agent-mapping-local-root" class="od-sp-fi" value="${escapeHtml(agentWorkspace.strategy === 'mapped' ? agentWorkspace.localRoot : '')}">
                                </div>
                                <div class="od-sp-fg">
                                    <label class="od-sp-fl">${this._t('sp.agents.field.mappingRemoteRoot')}</label>
                                    <input id="acp-agent-mapping-remote-root" class="od-sp-fi" value="${escapeHtml(agentWorkspace.strategy === 'mapped' ? agentWorkspace.remoteRoot : '')}">
                                </div>
                            </div>
                        </div>
                    </div>
                    <div id="acp-agent-client-execution-fields" ${executionLocation === 'client' ? '' : 'hidden'}>
                        <div class="od-sp-two-col">
                            <div class="od-sp-fg">
                                <label class="od-sp-fl">${this._t('sp.agents.field.clientWorkspaceStrategy')}</label>
                                ${renderDropdownSelect({
                                    id: 'acp-agent-client-workspace-strategy',
                                    label: this._t('sp.agents.field.clientWorkspaceStrategy'),
                                    value: clientWorkspace.strategy === 'fixed' ? 'fixed' : 'task',
                                    options: [
                                        { value: 'task', label: this._t('sp.agents.workspace.taskLocal') },
                                        { value: 'fixed', label: this._t('sp.agents.workspace.fixedLocal') }
                                    ]
                                })}
                            </div>
                        </div>
                        <div id="acp-agent-client-fixed-cwd-field" class="od-sp-fg" ${clientWorkspace.strategy === 'fixed' ? '' : 'hidden'}>
                            <label class="od-sp-fl">${this._t('sp.agents.field.clientFixedCwd')}</label>
                            <input id="acp-agent-client-fixed-cwd" class="od-sp-fi" value="${escapeHtml(clientWorkspace.strategy === 'fixed' ? clientWorkspace.path : '')}">
                        </div>
                        <div id="acp-agent-v2-client-mcp-status" class="od-sp-agent-preset-notice" ${profile?.protocolVersion === 2 ? '' : 'hidden'}>
                            <i class="fas fa-plug"></i>
                            <span>${this._t('sp.agents.v2ClientMcp.auto')}<br><span class="od-sp-hint">${this._t('sp.agents.v2ClientMcp.hint')}</span></span>
                        </div>
                        <div id="acp-agent-v2-session-cwd-fields" ${profile?.protocolVersion === 2 && isHttp ? '' : 'hidden'}>
                            <div class="od-sp-two-col">
                                <div class="od-sp-fg">
                                    <label class="od-sp-fl">${this._t('sp.agents.field.v2AgentSessionCwd')}</label>
                                    <input id="acp-agent-client-agent-cwd" class="od-sp-fi" value="${escapeHtml(execution.location === 'client' ? execution.agentSessionCwd?.path || '' : '')}" placeholder="/workspace">
                                </div>
                                <div class="od-sp-fg">
                                    <label class="od-sp-fl">${this._t('sp.agents.field.remotePlatform')}</label>
                                    ${renderDropdownSelect({
                                        id: 'acp-agent-client-agent-platform',
                                        label: this._t('sp.agents.field.remotePlatform'),
                                        value:
                                            execution.location === 'client' &&
                                            execution.agentSessionCwd?.platform === 'windows'
                                                ? 'windows'
                                                : 'posix',
                                        options: [
                                            { value: 'posix', label: 'POSIX' },
                                            { value: 'windows', label: 'Windows' }
                                        ]
                                    })}
                                </div>
                            </div>
                            <div class="od-sp-hint">${this._t('sp.agents.field.v2AgentSessionCwd.hint')}</div>
                        </div>
                        <div class="od-sp-hint">${this._t('sp.agents.execution.client.hint')}</div>
                    </div>

                    <div class="od-sp-fs">${this._t('sp.agents.section.session')}</div>
                    <div class="od-sp-two-col">
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('sp.agents.field.authMethod')}</label>
                            ${renderDropdownSelect({
                                id: 'acp-agent-auth-method',
                                label: this._t('sp.agents.field.authMethod'),
                                value: savedAuthMethodId || '',
                                options: [
                                    { value: '', label: this._t('sp.agents.auth.none') },
                                    ...(savedAuthMethodId
                                        ? [{ value: savedAuthMethodId, label: savedAuthMethodId }]
                                        : [])
                                ]
                            })}
                            <div class="od-sp-hint">${this._t('sp.agents.field.authMethod.hint')}</div>
                        </div>
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('sp.agents.field.mode')}</label>
                            <input id="acp-agent-mode" class="od-sp-fi" value="${escapeHtml(session.modeId || '')}" placeholder="code">
                        </div>
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('sp.agents.field.mcpPolicy')}</label>
                            ${renderDropdownSelect({
                                id: 'acp-agent-mcp-policy',
                                label: this._t('sp.agents.field.mcpPolicy'),
                                value: mcpPolicy,
                                options: [
                                    { value: 'none', label: this._t('sp.agents.mcpPolicy.none') },
                                    { value: 'enabled', label: this._t('sp.agents.mcpPolicy.enabled') },
                                    { value: 'custom', label: this._t('sp.agents.mcpPolicy.custom') }
                                ]
                            })}
                            <div class="od-sp-hint">${this._t('sp.agents.field.mcpPolicy.hint')}</div>
                            <div class="od-sp-hint">${this._t('sp.agents.field.mcpPolicy.securityHint')}</div>
                        </div>
                    </div>
                    <div id="acp-agent-custom-mcp-fields" class="od-sp-fg" ${mcpPolicy === 'custom' ? '' : 'hidden'}>
                        <label class="od-sp-fl">${this._t('sp.agents.field.mcpServers')}</label>
                        ${
                            mcpChoices.length > 0
                                ? `<div id="acp-agent-mcp-server-choices" class="od-sp-stack">${mcpChoices
                                      .map(
                                          (server) =>
                                              `<label class="od-sp-fc"><input type="checkbox" data-acp-mcp-server-id="${escapeHtml(server.id)}" ${selectedMcpIds.has(server.id) ? 'checked' : ''}><span>${escapeHtml(server.name)}</span>${server.enabled ? '' : `<span class="od-sp-hint">${this._t('sp.agents.mcp.disabled')}</span>`}</label>`
                                      )
                                      .join('')}</div>`
                                : `<div id="acp-agent-mcp-server-choices" class="od-sp-stack"><div class="od-sp-hint">${this._t('sp.agents.mcp.noneConfigured')}</div></div>`
                        }
                        <div class="od-sp-hint">${this._t('sp.agents.field.mcpServers.hint')}</div>
                    </div>
                    <div class="od-sp-fg">
                        <label class="od-sp-fl">${this._t('sp.agents.field.configOptions')}</label>
                        <textarea id="acp-agent-config-options" class="od-sp-fi od-sp-code" spellcheck="false">${json(session.configOptions)}</textarea>
                        <div class="od-sp-hint">${this._t('sp.agents.field.configOptions.hint')}</div>
                    </div>
                    <div id="acp-agent-discovered-config" class="od-sp-fg" hidden>
                        <label class="od-sp-fl">${this._t('sp.agents.config.discovered')}</label>
                        <div id="acp-agent-discovered-config-controls"></div>
                        <div class="od-sp-hint">${this._t('sp.agents.config.discovered.hint')}</div>
                    </div>

                    <div class="od-sp-fs">${this._t('sp.agents.section.reconnect')}</div>
                    <div class="od-sp-two-col">
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('sp.agents.field.connectTimeout')}</label>
                            <input id="acp-agent-connect-timeout" type="number" min="100" max="300000" class="od-sp-fi" value="${timeouts.connectMs}">
                        </div>
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('sp.agents.field.promptTimeout')}</label>
                            <input id="acp-agent-prompt-timeout" type="number" min="100" max="86400000" class="od-sp-fi" value="${timeouts.promptMs}">
                        </div>
                    </div>
                    <div class="od-sp-fc">
                        <input id="acp-agent-reconnect" type="checkbox" ${reconnect.enabled === false ? '' : 'checked'}>
                        <label for="acp-agent-reconnect">${this._t('sp.agents.field.reconnect')}</label>
                    </div>
                    <div class="od-sp-fr">
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('sp.agents.field.maxAttempts')}</label>
                            <input id="acp-agent-max-attempts" type="number" min="0" max="20" class="od-sp-fi" value="${reconnect.maxAttempts ?? 3}">
                        </div>
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('sp.agents.field.initialDelay')}</label>
                            <input id="acp-agent-initial-delay" type="number" min="0" max="60000" class="od-sp-fi" value="${reconnect.initialDelayMs ?? 500}">
                        </div>
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('sp.agents.field.maxDelay')}</label>
                            <input id="acp-agent-max-delay" type="number" min="0" max="300000" class="od-sp-fi" value="${reconnect.maxDelayMs ?? 5000}">
                        </div>
                    </div>
                    <div id="acp-agent-test-result" class="od-sp-verify-result od-sp-verify-info" hidden></div>
                </div>
                <div class="od-confirm-modal-footer">
                    <button class="od-confirm-btn od-confirm-btn-cancel modal-close-btn">${this._t('common.cancel')}</button>
                    <button id="test-acp-agent-btn" class="od-confirm-btn od-confirm-btn-cancel">${this._t('sp.agents.test')}</button>
                    <button id="save-acp-agent-btn" class="od-confirm-btn od-confirm-btn-primary">${this._t('sp.agents.save')}</button>
                </div>
            </div>
        `);

        const updateV2SessionCwdFields = () => {
            const v2 = this.querySelector('#acp-agent-protocol-version')?.getAttribute('value') === '2';
            const http = this.querySelector('#acp-agent-transport')?.getAttribute('value') === 'streamableHttp';
            this.querySelector('#acp-agent-v2-session-cwd-fields').hidden = !v2 || !http;
            this.querySelector('#acp-agent-v2-client-mcp-status').hidden = !v2;
        };
        const updateExecutionFields = () => {
            const agent = this.querySelector('#acp-agent-execution-location')?.getAttribute('value') === 'agent';
            this.querySelector('#acp-agent-agent-execution-fields').hidden = !agent;
            this.querySelector('#acp-agent-client-execution-fields').hidden = agent;
            const clientRuntimeWarning = this.querySelector('#acp-agent-client-runtime-warning');
            if (clientRuntimeWarning) clientRuntimeWarning.hidden = agent;
        };
        const updateAgentWorkspaceFields = () => {
            const mapped =
                this.querySelector('#acp-agent-agent-workspace-strategy')?.getAttribute('value') === 'mapped';
            this.querySelector('#acp-agent-remote-cwd-field').hidden = mapped;
            this.querySelector('#acp-agent-mapping-fields').hidden = !mapped;
        };
        const updateClientWorkspaceFields = () => {
            this.querySelector('#acp-agent-client-fixed-cwd-field').hidden =
                this.querySelector('#acp-agent-client-workspace-strategy')?.getAttribute('value') !== 'fixed';
        };
        const updateTransportFields = () => {
            const http = this.querySelector('#acp-agent-transport')?.getAttribute('value') === 'streamableHttp';
            this.querySelector('#acp-agent-stdio-fields').hidden = http;
            this.querySelector('#acp-agent-http-fields').hidden = !http;
            updateV2SessionCwdFields();
        };
        const updateProtocolFields = () => {
            updateV2SessionCwdFields();
        };
        const updateCwdField = () => {
            this.querySelector('#acp-agent-fixed-cwd-field').hidden =
                this.querySelector('#acp-agent-cwd')?.getAttribute('value') !== 'fixed';
        };
        const updateMcpPolicyFields = () => {
            this.querySelector('#acp-agent-custom-mcp-fields').hidden =
                this.querySelector('#acp-agent-mcp-policy')?.getAttribute('value') !== 'custom';
        };
        this.querySelector('#acp-agent-transport')?.addEventListener('change', updateTransportFields);
        this.querySelector('#acp-agent-protocol-version')?.addEventListener('change', updateProtocolFields);
        this.querySelector('#acp-agent-cwd')?.addEventListener('change', updateCwdField);
        this.querySelector('#acp-agent-mcp-policy')?.addEventListener('change', updateMcpPolicyFields);
        this.querySelector('#acp-agent-execution-location')?.addEventListener('change', updateExecutionFields);
        this.querySelector('#acp-agent-agent-workspace-strategy')?.addEventListener(
            'change',
            updateAgentWorkspaceFields
        );
        this.querySelector('#acp-agent-client-workspace-strategy')?.addEventListener(
            'change',
            updateClientWorkspaceFields
        );
        this.querySelectorAll('.modal-close-btn').forEach((button) => {
            button.addEventListener('click', () => this.closeModal());
        });
        this.querySelector('#save-acp-agent-btn')?.addEventListener('click', () => {
            try {
                const nextProfile = this._readAcpAgentForm(profile?.id || '');
                this._saveAcpAgent(index, nextProfile);
            } catch (error) {
                this._showAcpAgentFormError(error);
            }
        });
        this.querySelector('#test-acp-agent-btn')?.addEventListener('click', () => {
            void this._testAcpAgent(profile?.id || '');
        });
    }

    _saveAcpAgent(index, profile) {
        if (!this.currentData.applications) this.currentData.applications = {};
        if (!this.currentData.applications.acpmgr) this.currentData.applications.acpmgr = { agents: [] };
        if (!Array.isArray(this.currentData.applications.acpmgr.agents)) {
            this.currentData.applications.acpmgr.agents = [];
        }
        if (index >= 0) {
            this.currentData.applications.acpmgr.agents[index] = profile;
        } else {
            this.currentData.applications.acpmgr.agents.push(profile);
        }
        this.closeModal();
        this.refreshAcpAgentsSection();
        void this.saveImmediately();
    }

    _getAcpConfigOptionValues() {
        const field = this.querySelector('#acp-agent-config-options');
        if (!field) return {};
        try {
            const parsed = JSON.parse(field.value || '{}');
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        } catch {
            return {};
        }
    }

    _setAcpConfigOptionValue(configId, value) {
        const field = this.querySelector('#acp-agent-config-options');
        if (!field) return;
        const values = this._getAcpConfigOptionValues();
        values[configId] = value;
        field.value = JSON.stringify(values, null, 2);
    }

    _renderAcpSessionConfigOptions(configOptions) {
        const section = this.querySelector('#acp-agent-discovered-config');
        const controls = this.querySelector('#acp-agent-discovered-config-controls');
        if (!section || !controls) return;
        section.hidden = false;
        if (!Array.isArray(configOptions) || configOptions.length === 0) {
            controls.innerHTML = `<div class="od-sp-hint">${this._t('sp.agents.config.none')}</div>`;
            return;
        }

        const configured = this._getAcpConfigOptionValues();
        const describeOption = (option, group) => ({
            value: option.value,
            label: option.name,
            title: option.description,
            group
        });
        const describeOptions = (options) =>
            (Array.isArray(options) ? options : []).flatMap((option) => {
                if (Array.isArray(option?.options)) {
                    return option.options.map((entry) => describeOption(entry, option.name || option.group));
                }
                return typeof option?.value === 'string' ? [describeOption(option)] : [];
            });

        const rendered = configOptions
            .map((option, index) => {
                if (!option || typeof option.id !== 'string' || typeof option.name !== 'string') return '';
                const configuredValue = configured[option.id];
                const optionId = escapeHtml(option.id);
                const description = option.description
                    ? `<div class="od-sp-hint">${escapeHtml(option.description)}</div>`
                    : '';
                if (option.type === 'boolean') {
                    const checked =
                        typeof configuredValue === 'boolean' ? configuredValue : option.currentValue === true;
                    return `<div class="od-sp-fc"><input type="checkbox" data-acp-config-option-id="${optionId}" data-acp-config-option-type="boolean" ${checked ? 'checked' : ''}><label>${escapeHtml(option.name)}</label>${description}</div>`;
                }
                if (option.type !== 'select') return '';
                const selectedValue = typeof configuredValue === 'string' ? configuredValue : option.currentValue;
                const options = describeOptions(option.options);
                if (
                    typeof configuredValue === 'string' &&
                    configuredValue &&
                    !options.some((entry) => entry.value === selectedValue)
                ) {
                    options.unshift({
                        value: configuredValue,
                        label: `${this._t('sp.agents.config.savedUnavailable')}: ${configuredValue}`
                    });
                }
                return `<div class="od-sp-fg"><label class="od-sp-fl" for="acp-config-option-${index}">${escapeHtml(option.name)}</label>
                    ${renderDropdownSelect({
                        id: `acp-config-option-${index}`,
                        label: option.name,
                        value: options.some((entry) => entry.value === selectedValue)
                            ? selectedValue
                            : (options[0]?.value ?? ''),
                        options,
                        attributes: `data-acp-config-option-id="${optionId}" data-acp-config-option-type="select"`
                    })}
                    ${description}</div>`;
            })
            .filter(Boolean)
            .join('');

        controls.innerHTML = rendered || `<div class="od-sp-hint">${this._t('sp.agents.config.none')}</div>`;
        bindDropdownSelects(controls);
        controls.querySelectorAll('[data-acp-config-option-id]').forEach((control) => {
            control.addEventListener('change', () => {
                const configId = control.dataset.acpConfigOptionId;
                if (!configId) return;
                const value =
                    control.dataset.acpConfigOptionType === 'boolean' ? control.checked : control.getAttribute('value');
                this._setAcpConfigOptionValue(configId, value);
            });
        });
    }

    _renderAcpAuthMethods(authMethods) {
        const select = this.querySelector('#acp-agent-auth-method');
        if (!select || !Array.isArray(authMethods)) return;
        const selected = select.getAttribute('value') || '';
        const options = [{ value: '', label: this._t('sp.agents.auth.none') }];
        for (const method of authMethods) {
            const value = method?.id || method?.methodId;
            if (!value) continue;
            const type = method.type || 'agent';
            const disabled = type !== 'agent';
            const label = `${method.name || value}${disabled ? ` (${this._t('sp.agents.auth.external', { type })})` : ''}`;
            options.push({ value, label, disabled });
        }
        if (selected && !options.some((option) => option.value === selected)) {
            options.splice(1, 0, { value: selected, label: selected });
        }
        updateDropdownSelect(select, selected, options);
    }

    async _testAcpAgent(profileId) {
        const result = this.querySelector('#acp-agent-test-result');
        const button = this.querySelector('#test-acp-agent-btn');
        try {
            if (button) button.disabled = true;
            const profile = this._readAcpAgentForm(profileId);
            const discoveredConfig = this.querySelector('#acp-agent-discovered-config');
            const discoveredControls = this.querySelector('#acp-agent-discovered-config-controls');
            if (discoveredConfig) discoveredConfig.hidden = true;
            if (discoveredControls) discoveredControls.innerHTML = '';
            result.hidden = false;
            result.className = 'od-sp-verify-result od-sp-verify-info';
            result.textContent = this._t('sp.agents.test.running');
            const response = await window.applicationRegistryAPI.callMainWorld('acpmgr', 'testAgent', profile);
            const agentName = response?.agentInfo?.name || profile.name;
            const configOptions = Array.isArray(response?.configOptions) ? response.configOptions : [];
            this._renderAcpSessionConfigOptions(configOptions);
            const authMethods = Array.isArray(response?.authMethods) ? response.authMethods : [];
            this._renderAcpAuthMethods(authMethods);
            result.className = response?.authenticationRequired
                ? 'od-sp-verify-result od-sp-verify-info'
                : 'od-sp-verify-result od-sp-verify-success';
            const messages = [
                response?.authenticationRequired
                    ? this._t('sp.agents.test.authenticationRequired', { name: agentName })
                    : this._t('sp.agents.test.success', { name: agentName, count: configOptions.length })
            ];
            if (configOptions.length === 0) messages.push(this._t('sp.agents.test.noOptions'));
            if (authMethods.length > 0) {
                const methods = authMethods
                    .map((method) => method?.description || method?.name || method?.id)
                    .filter(Boolean)
                    .join('; ');
                if (methods) messages.push(this._t('sp.agents.test.authMethods', { methods }));
            }
            result.textContent = messages.join(' ');
        } catch (error) {
            if (error instanceof AcpAgentFormError) {
                this._showAcpAgentFormError(error);
                return;
            }
            result.hidden = false;
            result.className = 'od-sp-verify-result od-sp-verify-error';
            result.textContent = this._t('sp.agents.test.failed', { message: error.message });
        } finally {
            if (button) button.disabled = false;
        }
    }

    async deleteAcpAgent(index) {
        const agent = this._getAcpAgents()[index];
        if (!agent) return;
        const confirmed = await showConfirmModal({
            icon: 'fa-trash-can',
            iconBg: '#FDEEEC',
            iconColor: '#DF4436',
            title: this._t('sp.agents.delete.title'),
            message: this._t('sp.agents.delete.message', { name: agent.name }),
            confirmText: this._t('sp.agents.delete'),
            cancelText: this._t('common.cancel')
        });
        if (!confirmed) return;
        this._getAcpAgents().splice(index, 1);
        this.refreshAcpAgentsSection();
        void this.saveImmediately();
    }

    refreshAcpAgentsSection() {
        const tab = this.querySelector('#tab-agents');
        if (!tab) return;
        tab.innerHTML = this.renderAcpAgentsSection();
        this._bindAcpAgentEvents();
    }

    renderMemorySection() {
        const memoryEnabled = this.currentData?.gui_config?.memory_enabled !== false;

        return `
        <section class="sp-section">
            <h2 class="sp-section-title">${this._t('sp.memory.title')}</h2>
            <div class="sp-section-card">
            <div class="sp-toggle-row">
                <div class="sp-toggle-info">
                    <div class="sp-toggle-label">${this._t('sp.memory.enabled')}</div>
                    <div class="sp-toggle-desc">${this._t('sp.memory.enabledDesc')}</div>
                </div>
                <label class="sp-toggle-switch">
                    <input id="memory-enabled-toggle" type="checkbox" ${memoryEnabled ? 'checked' : ''}>
                    <span class="sp-toggle-track"></span>
                </label>
            </div>
            </div>
        </section>
        `;
    }

    renderTaskSection() {
        const taskConfig = this.currentData?.task_config || {};
        const autoRetry = taskConfig.auto_retry !== false;
        const generateTaskname = taskConfig.generate_taskname !== false;
        const terminationCheck = taskConfig.termination_check !== false;
        const evidenceCardEnabled = taskConfig.evidence_card === true;
        const interactionTimeoutSec =
            parseInteractionTimeoutSec(taskConfig.interaction_timeout_sec) ?? DEFAULT_INTERACTION_TIMEOUT_SEC;

        return `
        <section class="sp-section">
            <h2 class="sp-section-title">${this._t('sp.task.harness.title')}</h2>
            <div class="sp-section-card">
            <div class="sp-toggle-row">
                <div class="sp-toggle-info">
                    <div class="sp-toggle-label">${this._t('sp.task.autoRetry')}</div>
                    <div class="sp-toggle-desc">${this._t('sp.task.autoRetry.desc')}</div>
                </div>
                <label class="sp-toggle-switch">
                    <input id="task-auto-retry-toggle" type="checkbox" ${autoRetry ? 'checked' : ''}>
                    <span class="sp-toggle-track"></span>
                </label>
            </div>
            <div class="sp-toggle-row">
                <div class="sp-toggle-info">
                    <div class="sp-toggle-label">${this._t('sp.task.terminationCheck')}</div>
                    <div class="sp-toggle-desc">${this._t('sp.task.terminationCheck.desc')}</div>
                </div>
                <label class="sp-toggle-switch">
                    <input id="task-termination-check-toggle" type="checkbox" ${terminationCheck ? 'checked' : ''}>
                    <span class="sp-toggle-track"></span>
                </label>
            </div>
            <div class="sp-toggle-row">
                <div class="sp-toggle-info">
                    <div class="sp-toggle-label">${this._t('sp.task.evidenceCard')}</div>
                    <div class="sp-toggle-desc">${this._t('sp.task.evidenceCard.desc')}</div>
                </div>
                <label class="sp-toggle-switch">
                    <input id="task-evidence-card-toggle" type="checkbox" ${evidenceCardEnabled ? 'checked' : ''}>
                    <span class="sp-toggle-track"></span>
                </label>
            </div>
            </div>
        </section>
        <section class="sp-section">
            <h2 class="sp-section-title">${this._t('sp.task.interaction.title')}</h2>
            <div class="sp-section-card">
            <div class="sp-toggle-row">
                <div class="sp-toggle-info">
                    <div class="sp-toggle-label">${this._t('sp.task.autoTaskname')}</div>
                    <div class="sp-toggle-desc">${this._t('sp.task.autoTaskname.desc')}</div>
                </div>
                <label class="sp-toggle-switch">
                    <input id="task-generate-taskname-toggle" type="checkbox" ${generateTaskname ? 'checked' : ''}>
                    <span class="sp-toggle-track"></span>
                </label>
            </div>
            <div class="sp-toggle-row">
                <div class="sp-toggle-info">
                    <label class="sp-toggle-label" for="task-interaction-timeout-input">${this._t('sp.task.interactionTimeout')}</label>
                    <div class="sp-toggle-desc" id="task-interaction-timeout-desc">${this._t('sp.task.interactionTimeout.desc')}</div>
                </div>
                <div class="sp-form-group" style="margin-bottom:0;flex-shrink:0">
                    <div style="display:flex;align-items:center;gap:6px">
                        <input id="task-interaction-timeout-input" type="number" class="sp-form-input" style="width:96px;text-align:right"
                            aria-describedby="task-interaction-timeout-desc"
                            min="${MIN_INTERACTION_TIMEOUT_SEC}" max="${MAX_INTERACTION_TIMEOUT_SEC}" step="1"
                            value="${interactionTimeoutSec}">
                        <span style="font-size:13px;color:var(--sp-color-text-tertiary)">${this._t('sp.task.interactionTimeout.unit')}</span>
                    </div>
                </div>
            </div>
            </div>
            <h3 class="sp-section-title" style="margin-top:24px">${this._t('taskTransfer.title')}</h3>
            <div class="sp-section-card">
                <div class="sp-toggle-row">
                    <div class="sp-toggle-info"><div class="sp-toggle-label">${this._t('taskTransfer.import')}</div>
                    <div class="sp-toggle-desc">${this._t('taskTransfer.importDescription')}</div></div>
                    <button id="task-import-button" class="sp-btn sp-btn-secondary">${this._t('taskTransfer.import')}</button>
                </div>
                <div class="sp-toggle-row">
                    <div class="sp-toggle-info"><div class="sp-toggle-label">${this._t('taskTransfer.export')}</div>
                    <div class="sp-toggle-desc">${this._t('taskTransfer.exportDescription')}</div></div>
                    <button id="task-export-button" class="sp-btn sp-btn-secondary">${this._t('taskTransfer.choose')}</button>
                </div>
            </div>
        </section>
        <section class="sp-section">
            <h2 class="sp-section-title">${this._t('sp.task.terminal.title')}</h2>
            <div class="sp-section-card">
                <div id="task-shell-settings">${this._renderShellSettings()}</div>
            </div>
        </section>
        `;
    }

    _renderShellSettings() {
        const selected = selectSupportedShell(this.supportedShells, this.currentData?.task_config);
        const paths = [...new Map(this.supportedShells.map((shell) => [shell.path, shell])).values()];
        const displayKind = (kind) => (kind === 'pwsh' || kind === 'powershell' ? 'powershell' : kind);
        const supportsSandbox = this.supportedShells.some((shell) => shell.path === selected?.path && shell.sandboxed);
        // 沙箱/回收站语义随平台不同：OpenHarmony 是 LD_PRELOAD 沙箱 + 家目录 .trash
        const isOpenHarmony = window.systemInfo?.isOpenHarmony === true;
        return `
            <label class="sp-form-label" for="task-shell-path">${this._t('sp.task.terminal.shell')}</label>
            ${renderDropdownSelect({
                id: 'task-shell-path',
                label: this._t('sp.task.terminal.shell'),
                value: selected?.path ?? '',
                options: paths.length
                    ? paths.map((shell) => ({ value: shell.path, label: `${displayKind(shell.kind)} — ${shell.path}` }))
                    : [{ value: '', label: this._t('sp.task.terminal.noShells') }],
                disabled: !selected
            })}
            <div class="sp-toggle-desc">${this._t('sp.task.terminal.shell.desc')}</div>
            ${
                supportsSandbox
                    ? `
            <div class="sp-toggle-row">
                <div class="sp-toggle-info">
                    <label class="sp-toggle-label" for="task-shell-sandboxed">${this._t('sp.task.terminal.sandbox')}</label>
                    <div class="sp-toggle-desc">${this._t(isOpenHarmony ? 'sp.task.terminal.sandbox.desc.ohos' : 'sp.task.terminal.sandbox.desc')}</div>
                </div>
                <label class="sp-toggle-switch">
                    <input id="task-shell-sandboxed" type="checkbox" ${selected.sandboxed ? 'checked' : ''}>
                    <span class="sp-toggle-track"></span>
                </label>
            </div>
            ${
                selected.sandboxed
                    ? `
            <div class="sp-toggle-row">
                <div class="sp-toggle-info">
                    <div class="sp-toggle-label-row" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <label class="sp-toggle-label" for="task-shell-del-to-trash">${this._t('sp.task.terminal.sandbox.delToTrash')}</label>
                        <button id="task-shell-open-trash" type="button" class="sp-nav-item" style="width:auto;flex:none;background:var(--sp-color-primary-light,#FDEEEC);color:var(--sp-color-primary,#DF4436);font-size:12px;padding:3px 8px;border-radius:6px;">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
                            ${this._t('sp.task.terminal.sandbox.openTrash')}
                        </button>
                    </div>
                    <div class="sp-toggle-desc">${this._t(isOpenHarmony ? 'sp.task.terminal.sandbox.delToTrash.desc.ohos' : 'sp.task.terminal.sandbox.delToTrash.desc')}</div>
                </div>
                <label class="sp-toggle-switch">
                    <input id="task-shell-del-to-trash" type="checkbox" ${this.currentData?.task_config?.shell_sandbox_del_to_trash === true ? 'checked' : ''}>
                    <span class="sp-toggle-track"></span>
                </label>
            </div>`
                    : ''
            }`
                    : ''
            }
        `;
    }

    _bindShellSettingsEvents() {
        bindDropdownSelects(this);
        const save = (selection, extras = {}) => {
            const shell = selectSupportedShell(this.supportedShells, selection);
            if (!shell) return;
            this.currentData.task_config = {
                ...this.currentData.task_config,
                shell_path: shell.path,
                shell_sandboxed: shell.sandboxed,
                ...extras
            };
            this.saveImmediately();
        };
        const rerender = () => {
            this.querySelector('#task-shell-settings').innerHTML = this._renderShellSettings();
            bindDropdownSelects(this.querySelector('#task-shell-settings'));
            this._bindShellSettingsEvents();
        };
        this.querySelector('#task-shell-path')?.addEventListener('change', (event) => {
            save({ shell_path: event.target.getAttribute('value'), shell_sandboxed: false });
            rerender();
            this.querySelector('#task-shell-path')?.focus();
        });
        this.querySelector('#task-shell-sandboxed')?.addEventListener('change', (event) => {
            save({
                shell_path: this.querySelector('#task-shell-path').getAttribute('value'),
                shell_sandboxed: event.target.checked
            });
            rerender();
            this.querySelector('#task-shell-sandboxed')?.focus();
        });
        this.querySelector('#task-shell-del-to-trash')?.addEventListener('change', (event) => {
            save(
                { shell_path: this.querySelector('#task-shell-path').getAttribute('value'), shell_sandboxed: true },
                { shell_sandbox_del_to_trash: event.target.checked }
            );
        });
        // “打开回收站”：打开文件回收站应用（全局视角，不定位具体任务）
        this.querySelector('#task-shell-open-trash')?.addEventListener('click', () => {
            window.globalControlAPI?.openApplication('filetrash');
        });
    }

    renderSearchSection() {
        const searchT = createTranslatorForSearch(this.currentData);
        const searchConfig = this._getSearchConfig();
        const channels = searchConfig.channels || {};
        const defaultWeb = searchConfig.defaultWebSearch || 'bing';
        const defaultAcademic = searchConfig.defaultAcademicSearch || 'arxiv';
        const webSearchEnabled = searchConfig.webSearchEnabled !== false; // 默认 true
        const academicSearchEnabled = searchConfig.academicSearchEnabled !== false; // 默认 true
        const bingChannels = channels.bing || {};
        const bingLang = bingChannels.lang || 'zh';

        const webChannels = [
            {
                id: 'duckduckgo',
                name: 'DuckDuckGo',
                desc: searchT('sp.search.channel.duckduckgo.desc'),
                needsKey: false
            },
            { id: 'bing', name: 'Bing', desc: searchT('sp.search.channel.bing.desc'), needsKey: false },
            {
                id: 'baidu',
                name: searchT('sp.search.channel.baidu.name'),
                desc: searchT('sp.search.channel.baidu.desc'),
                needsKey: false
            },
            { id: 'tavily', name: 'Tavily', desc: searchT('sp.search.channel.tavily.desc'), needsKey: true },
            { id: 'brave', name: 'Brave', desc: searchT('sp.search.channel.brave.desc'), needsKey: true },
            {
                id: 'bocha',
                name: searchT('sp.search.channel.bocha.name'),
                desc: searchT('sp.search.channel.bocha.desc'),
                needsKey: true
            },
            { id: 'exa', name: 'Exa', desc: searchT('sp.search.channel.exa.desc'), needsKey: true },
            {
                id: 'deepseek',
                name: 'DeepSeek',
                desc: searchT('sp.search.channel.deepseek.desc'),
                needsKey: true
            },
            {
                id: 'doubao',
                name: searchT('sp.search.channel.doubao.name'),
                desc: searchT('sp.search.channel.doubao.desc'),
                needsKey: true
            }
        ];

        const webChannelCards = webChannels
            .map((ch) => {
                const apiKey = channels[ch.id]?.api_key || '';
                const hasKey = apiKey !== '';
                const isDefault = ch.id === defaultWeb;
                const canSelect = !ch.needsKey || hasKey;
                const statusColor = canSelect ? (isDefault ? 'text-emerald-600' : 'text-gray-400') : 'text-orange-400';
                const statusText = isDefault
                    ? searchT('sp.search.status.default')
                    : canSelect
                      ? searchT('sp.search.status.available')
                      : searchT('sp.search.status.needsKey');
                const borderColor = isDefault ? 'border-emerald-200/60' : '';
                const bgColor = isDefault ? 'bg-emerald-50/30' : '';

                return `
            <div class="sp-card" style="display:flex;flex-direction:column;${isDefault ? 'border-color:var(--sp-color-primary);background:var(--sp-color-primary-bg)' : ''}">
                <div class="flex items-start justify-between">
                    <div class="flex-1 min-w-0">
                        <div class="flex items-center gap-2">
                            <h3 style="font-size:14px;font-weight:600;color:var(--sp-color-text)">${ch.name}</h3>
                            <span class="sp-tag ${isDefault ? 'sp-tag-success' : canSelect ? 'sp-tag-neutral' : 'sp-tag-warning'}">${statusText}</span>
                        </div>
                        <p style="font-size:13px;color:var(--sp-color-text-secondary);margin-top:2px">${ch.desc}</p>
                    </div>
                    ${
                        canSelect && !isDefault
                            ? `
                    <button class="search-set-default-btn sp-btn sp-btn-sm sp-btn-secondary" data-channel="${ch.id}" data-type="web">${searchT('sp.search.setDefault')}</button>
                    `
                            : ''
                    }
                </div>
                ${
                    ch.needsKey
                        ? `
                <div style="margin-top:auto;padding-top:12px;display:flex;align-items:center;gap:8px">
                    <input type="password" class="search-api-key-input sp-form-input" style="flex:1" value="${escapeHtml(apiKey)}" placeholder="API Key" data-channel="${ch.id}">
                    <button class="search-set-key-btn sp-btn sp-btn-sm sp-btn-primary" data-channel="${ch.id}">${searchT('sp.search.save')}</button>
                </div>
                `
                        : ''
                }
                ${
                    ch.id === 'bing'
                        ? `
                <div style="margin-top:auto;padding-top:12px;display:flex;align-items:center;gap:8px">
                    <label style="font-size:13px;color:var(--sp-color-text-secondary);flex-shrink:0">${searchT('sp.search.region')}</label>
                    ${renderDropdownSelect({
                        id: 'bing-lang-select',
                        label: searchT('sp.search.region'),
                        value: bingLang,
                        options: [
                            { value: 'zh', label: searchT('sp.search.region.cn') },
                            { value: 'en', label: searchT('sp.search.region.global') }
                        ],
                        attributes: 'data-bing-lang',
                        matchTriggerWidth: false,
                        panelAlign: 'end',
                        style: 'flex: 1'
                    })}
                </div>
                `
                        : ''
                }
            </div>
            `;
            })
            .join('');

        const academicChannels = [
            { id: 'arxiv', name: 'arXiv', desc: searchT('sp.search.channel.arxiv.desc') },
            { id: 'dblp', name: 'DBLP', desc: searchT('sp.search.channel.dblp.desc') }
        ];
        const academicChannelCards = academicChannels
            .map((ch) => {
                const isDefault = ch.id === defaultAcademic;
                return `
            <div class="sp-card" style="${isDefault ? 'border-color:var(--sp-color-primary);background:var(--sp-color-primary-bg)' : ''}">
                <div class="flex items-start justify-between">
                    <div>
                        <div class="flex items-center gap-2">
                            <h3 style="font-size:14px;font-weight:600;color:var(--sp-color-text)">${ch.name}</h3>
                            <span class="sp-tag ${isDefault ? 'sp-tag-success' : 'sp-tag-neutral'}">${isDefault ? searchT('sp.search.status.default') : searchT('sp.search.status.available')}</span>
                        </div>
                        <p style="font-size:13px;color:var(--sp-color-text-secondary);margin-top:2px">${ch.desc}</p>
                    </div>
                    ${
                        !isDefault
                            ? `
                    <button class="search-set-default-btn sp-btn sp-btn-sm sp-btn-secondary" data-channel="${ch.id}" data-type="academic">${searchT('sp.search.setDefault')}</button>
                    `
                            : ''
                    }
                </div>
            </div>
            `;
            })
            .join('');

        return `
        <!-- 网页搜索引擎 -->
        <section class="sp-section">
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:16px">
                <h2 class="sp-section-title" style="margin-bottom:0">${searchT('sp.search.webTitle')}</h2>
                <span class="sp-section-subtitle">${searchT('sp.search.webSubtitle')}</span>
                <label class="search-toggle-label sp-toggle-switch" data-type="web" style="margin-left:auto">
                    <input type="checkbox" class="search-toggle-checkbox" ${webSearchEnabled ? 'checked' : ''}>
                    <span class="sp-toggle-track"></span>
                </label>
            </div>
            <div class="${webSearchEnabled ? '' : 'hidden'}">
                <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:12px">
                    ${webChannelCards}
                </div>
                <p style="font-size:13px;color:var(--sp-color-text-secondary);margin-top:12px;display:flex;align-items:center;gap:4px">
                    <i class="fas fa-info-circle"></i>
                    ${searchT('sp.search.webHint')}
                </p>
            </div>
            ${!webSearchEnabled ? `<p class="sp-form-hint" style="margin-top:12px;display:flex;align-items:center;gap:4px"><i class="fas fa-info-circle"></i>${searchT('sp.search.webDisabled')}</p>` : ''}
        </section>

        <!-- 学术搜索引擎 -->
        <section class="sp-section">
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:16px">
                <h2 class="sp-section-title" style="margin-bottom:0">${searchT('sp.search.academicTitle')}</h2>
                <span class="sp-section-subtitle">${searchT('sp.search.academicSubtitle')}</span>
                <label class="search-toggle-label sp-toggle-switch" data-type="academic" style="margin-left:auto">
                    <input type="checkbox" class="search-toggle-checkbox" ${academicSearchEnabled ? 'checked' : ''}>
                    <span class="sp-toggle-track"></span>
                </label>
            </div>
            <div class="${academicSearchEnabled ? '' : 'hidden'}">
                <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:12px">
                    ${academicChannelCards}
                </div>
            </div>
            ${!academicSearchEnabled ? `<p class="sp-form-hint" style="margin-top:12px;display:flex;align-items:center;gap:4px"><i class="fas fa-info-circle"></i>${searchT('sp.search.academicDisabled')}</p>` : ''}
        </section>
        `;
    }

    _getSearchConfig() {
        const apps = this.currentData?.applications || {};
        return apps.search || {};
    }

    _normalizeGatewayHost(host) {
        const value = String(host || '').trim();
        if (!value) return '127.0.0.1';
        const lower = value.toLowerCase();
        if (lower === 'none' || lower === 'off' || lower === 'disabled' || value === '无') return 'none';
        if (value === '*') return '0.0.0.0';
        return value;
    }

    _getGatewayConfig() {
        const raw = this.currentData?.applications?.devicemgr || {};
        const host = this._normalizeGatewayHost(raw.host || '127.0.0.1');
        const disabled = raw.enabled === false || host === 'none';
        const port = Number.isInteger(raw.port) && raw.port > 0 ? raw.port : 19010;
        return {
            enabled: !disabled,
            host: disabled ? 'none' : host,
            port,
            autoApproveLocal: raw.autoApproveLocal !== false
        };
    }

    _getGatewayHostOptions(currentHost) {
        const fixed = new Map([
            ['none', 'sp.gateway.host.none'],
            ['127.0.0.1', 'sp.gateway.host.localhost'],
            ['0.0.0.0', 'sp.gateway.host.all']
        ]);
        const hostOptions =
            Array.isArray(this.gatewayHostOptions) && this.gatewayHostOptions.length
                ? this.gatewayHostOptions
                : Array.from(fixed.keys(), (value) => ({ value }));
        const options = hostOptions.map((option) => {
            const key = fixed.get(option.value);
            if (key) return { ...option, label: this._t(key) };
            return option;
        });

        if (!options.some((option) => option.value === currentHost)) {
            options.push({ value: currentHost, label: this._t('sp.gateway.host.custom', { host: currentHost }) });
        }
        return options;
    }

    renderGatewaySection() {
        const config = this._getGatewayConfig();
        const hostOptions = this._getGatewayHostOptions(config.host);
        const statusText = config.enabled ? `${config.host}:${config.port}` : this._t('sp.gateway.disabled');
        const statusClass = config.enabled ? 'bg-emerald-100/70 text-emerald-700' : 'bg-gray-100 text-gray-500';

        return `
        <section class="sp-section">
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:20px">
                <h2 class="sp-section-title" style="margin-bottom:0">${this._t('sp.gateway.title')}</h2>
                <span class="sp-tag ${config.enabled ? 'sp-tag-success' : 'sp-tag-neutral'}">${escapeHtml(statusText)}</span>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:16px">
                <div class="sp-form-group" style="margin-bottom:0">
                    <label class="sp-form-label">${this._t('sp.gateway.host')}</label>
                    ${renderDropdownSelect({
                        id: 'gateway-host-select',
                        label: this._t('sp.gateway.host'),
                        value: config.host,
                        options: hostOptions,
                        triggerBackground: 'var(--sp-field-background)'
                    })}
                </div>
                <div class="sp-form-group" style="margin-bottom:0">
                    <label class="sp-form-label">${this._t('sp.gateway.port')}</label>
                    <input id="gateway-port-input" type="number" min="1" max="65535" step="1" value="${config.port}" ${config.enabled ? '' : 'disabled'} class="sp-form-input" style="${config.enabled ? '' : 'opacity:0.5'}">
                </div>
                <div class="sp-form-group sp-gateway-auto-approve">
                    <label style="display:flex;align-items:center;gap:8px;font-size:14px;color:var(--sp-color-text);${config.enabled ? '' : 'opacity:0.5'}">
                        <input id="gateway-auto-approve-input" type="checkbox" ${config.autoApproveLocal ? 'checked' : ''} ${config.enabled ? '' : 'disabled'} style="width:16px;height:16px;accent-color:var(--sp-color-primary)">
                        ${this._t('sp.gateway.autoApprove')}
                    </label>
                </div>
            </div>
        </section>
        `;
    }

    renderGeneralSection() {
        const currentLocale = this.currentData?.locale || 'auto';
        // 语言选项动态化：内置语言 + 已启用语言包注册的语言（preload 快照；不可用时退回内置）
        // 顺序：默认（跟随系统）→ 中文 → 其余按字母序
        const builtinLocaleLabels = { 'zh-CN': '中文', 'en-US': 'English' };
        const availableLocales = orderLocaleOptions(
            window.localeAPI?.getLocalePacks?.()?.availableLocales?.length > 0
                ? window.localeAPI.getLocalePacks().availableLocales
                : Object.keys(builtinLocaleLabels)
        );
        const localeOptions = [
            { value: 'auto', label: this._t('sp.general.language.system') },
            ...availableLocales.map((tag) => ({
                value: tag,
                label: builtinLocaleLabels[tag] ?? formatLocaleDisplayName(tag)
            }))
        ];
        const systemStartupSettings = this.launchAtLoginState?.mode === 'system-settings';
        const fontPreset = this.currentData?.gui_config?.font_preset || 'default';
        const themePreference = this.currentData?.gui_config?.theme_preference || 'system';
        const scaleFactor = this.currentData?.gui_config?.scale_factor ?? 1;
        const guiReasonDisplay = this.currentData?.gui_config?.gui_reason_display || 'inline';
        const guiOutputMode = this.currentData?.gui_config?.output_mode || 'minimal';
        const ctrlEnterSend = this.currentData?.gui_config?.ctrl_enter_send || false;
        const quickCaptureEnabled = this.currentData?.gui_config?.quick_capture_enabled !== false;
        const onMainWindowClose = this.currentData?.gui_config?.on_mainwindow_close;
        const rawFloatingWindowMode = this.currentData?.gui_config?.floating_window_mode;
        const floatingWindowMode =
            rawFloatingWindowMode === 'card' ? 'card' : rawFloatingWindowMode === 'pill' ? 'pill' : 'off';
        const rawFloatingWindowPosition = this.currentData?.gui_config?.floating_window_position;
        const floatingWindowPosition = ['top-left', 'top-right', 'bottom-left', 'bottom-right'].includes(
            rawFloatingWindowPosition
        )
            ? rawFloatingWindowPosition
            : 'bottom-right';
        const networkConfig = this.currentData?.network_config || {};
        const noSsl = networkConfig.no_ssl !== false;
        const useProxy = networkConfig.use_proxy || 'system';
        const customProxyAddr = networkConfig.custom_proxy_addr || '';
        const noProxy = networkConfig.no_proxy || '';

        // Locale-aware string picker: zh side when not explicitly en-US
        const isEn = (this.currentData?.resolved_locale || currentLocale) === 'en-US';

        // 环境变量
        const environ = this.currentData?.environ || {};
        const environEntries = Object.entries(environ);

        const renderEnvironList = () => {
            const items = environEntries
                .map(
                    (entry, i) => `
                <div class="environ-item flex items-center gap-2 mb-2" data-index="${i}">
                    <input type="text" class="environ-key sp-form-input" value="${escapeHtml(entry[0])}" placeholder="${this._t('sp.environ.keyPlaceholder')}">
                    <span class="text-gray-400 text-xs">=</span>
                    <input type="text" class="environ-value sp-form-input" value="${escapeHtml(entry[1])}" placeholder="${this._t('sp.environ.valuePlaceholder')}">
                    <button class="remove-environ-btn sp-card-action-btn sp-delete-btn" data-index="${i}">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
            `
                )
                .join('');
            return items || `<p class="od-sp-empty-hint">${this._t('sp.environ.empty')}</p>`;
        };

        // “开发与调试”必须保持为通用设置的最后一个分区；以后新增的通用设置项应放在它前面。
        const generalSelect = (id, field, value, choices) => {
            const key = `sp.general.${field}`;
            const label = escapeHtml(this._t(key));
            const labelId = `${id}-label`;
            const options = choices.map((choice) =>
                typeof choice === 'string' ? { value: choice, label: this._t(`${key}.${choice}`) } : choice
            );
            return `<div class="sp-form-group" style="margin-bottom:0">
                <label class="sp-form-label" id="${labelId}" for="${id}">${label}</label>
                ${renderDropdownSelect({ id, labelId, value, options })}
            </div>`;
        };

        return `
        <section class="sp-section">
            <h2 class="sp-section-title">${this._t('sp.general.startup')}</h2>
            <div class="sp-section-card">
            <div class="sp-toggle-row" style="padding:0">
                <div class="sp-toggle-info">
                    <label id="launch-at-login-label" class="sp-toggle-label" ${systemStartupSettings ? '' : 'for="launch-at-login"'}>${this._t('sp.general.launchAtLogin')}</label>
                    <div id="launch-at-login-status" class="sp-toggle-desc" role="status" ${systemStartupSettings ? '' : 'hidden'}>${systemStartupSettings ? this._t('sp.general.launchAtLogin.harmony.desc') : ''}</div>
                </div>
                <span id="launch-at-login-state" class="sp-tag sp-tag-neutral" aria-live="polite" style="display:${systemStartupSettings ? '' : 'none'}">${this._t('sp.general.launchAtLogin.unknown')}</span>
                <button id="launch-at-login-manage" type="button" class="sp-btn sp-btn-secondary" style="display:${systemStartupSettings ? '' : 'none'}" disabled>${this._t('sp.general.launchAtLogin.manage')}</button>
                <label id="launch-at-login-toggle" class="sp-toggle-switch" style="display:${this.launchAtLoginState?.mode === 'toggle' ? '' : 'none'}">
                    <input id="launch-at-login" type="checkbox" aria-labelledby="launch-at-login-label" ${this.launchAtLoginState?.enabled ? 'checked' : ''} disabled>
                    <span class="sp-toggle-track"></span>
                </label>
            </div>
            </div>
        </section>
        <section class="sp-section">
            <h2 class="sp-section-title">${this._t('sp.general.display')}</h2>
            <div class="sp-section-card">
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:16px">
                ${generalSelect('locale-select', 'language', availableLocales.includes(currentLocale) ? currentLocale : 'auto', localeOptions)}
                ${generalSelect('font-preset-select', 'font', fontPreset, [
                    'default',
                    { value: 'lxgwwenkai', label: this._t('sp.general.font.lxgw') }
                ])}
                ${generalSelect('theme-preference-select', 'theme', themePreference, ['system', 'light', 'dark'])}
                ${generalSelect('gui-reason-display-select', 'reasoningDisplay', guiReasonDisplay, ['inline', 'bubble'])}
                ${generalSelect('gui-output-mode-select', 'outputMode', guiOutputMode, ['minimal', 'verbose'])}
                <div class="sp-form-group" style="margin-bottom:0">
                    <label class="sp-form-label" for="scale-factor-input">${this._t('sp.general.displaySize')}</label>
                    <div style="display:flex;align-items:center;gap:8px">
                        <div style="display:flex;align-items:center;gap:4px;flex:1;min-width:0;overflow:hidden">
                            <input type="number" id="scale-factor-input" value="${Math.round(scaleFactor * 100)}" min="50" max="200" step="5" style="flex:0 1 64px;min-width:60px;text-align:right" class="sp-form-input">
                            <span style="font-size:13px;color:var(--sp-color-text-tertiary);flex-shrink:0">%</span>
                        </div>
                        <span style="margin-left:auto;flex-shrink:0;font-size:11px;color:var(--sp-color-text-tertiary);display:flex;align-items:center;gap:3px;white-space:nowrap">
                            ${navigator.platform?.includes('Mac') ? '⌘' : 'Ctrl'} + <kbd style="padding:1px 4px;background:var(--sp-color-border-light);border-radius:3px;font-size:11px;color:var(--sp-color-text-secondary)">+</kbd> / <kbd style="padding:1px 4px;background:var(--sp-color-border-light);border-radius:3px;font-size:11px;color:var(--sp-color-text-secondary)">-</kbd>
                        </span>
                    </div>
                </div>
            </div>
            <hr class="sp-section-divider" style="margin:12px 0">
            <div class="sp-toggle-row">
                <div class="sp-toggle-info">
                    <div id="follow-up-label" class="sp-toggle-label">${this._t('chat.followUp.title')}</div>
                    <div id="follow-up-description" class="sp-toggle-desc">${this._t('chat.followUp.description')}</div>
                </div>
                <div class="sp-follow-up-options" role="group" aria-labelledby="follow-up-label" aria-describedby="follow-up-description">
                    <button type="button" data-follow-up="queue" aria-pressed="${this.currentData?.task_config?.follow_up_behavior !== 'steer'}">${this._t('chat.followUp.queue')}</button>
                    <button type="button" data-follow-up="steer" aria-pressed="${this.currentData?.task_config?.follow_up_behavior === 'steer'}">${this._t('chat.followUp.steer')}</button>
                </div>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:16px;margin-top:12px">
                ${generalSelect('send-shortcut-select', 'sendShortcut', ctrlEnterSend ? 'ctrl-enter' : 'enter', [
                    'enter',
                    { value: 'ctrl-enter', label: this._t('sp.general.sendShortcut.ctrlEnter') }
                ])}
                ${
                    window.systemInfo?.isOpenHarmony || window.systemInfo?.isWindows
                        ? generalSelect('quick-capture-select', 'quickCapture', quickCaptureEnabled ? 'on' : 'off', [
                              'off',
                              'on'
                          ])
                        : ''
                }
                ${generalSelect('on-mainwindow-close-select', 'closeWindowBehavior', onMainWindowClose || 'ask', ['ask', 'quit', 'minimize'])}
                ${generalSelect('floating-window-mode-select', 'floatingWindow', floatingWindowMode, ['pill', 'card', 'off'])}
                ${generalSelect(
                    'floating-window-position-select',
                    'floatingWindowPosition',
                    floatingWindowPosition,
                    [
                        ['top-left', 'topLeft'],
                        ['top-right', 'topRight'],
                        ['bottom-left', 'bottomLeft'],
                        ['bottom-right', 'bottomRight']
                    ].map(([value, label]) => ({ value, label: this._t(`sp.general.floatingWindowPosition.${label}`) }))
                )}
            </div>
            </div>
        </section>

        <section class="sp-section">
            <h2 class="sp-section-title">${this._t('sp.network.title')}</h2>
            <div class="sp-section-card">
            <div class="sp-toggle-row">
                <div class="sp-toggle-info">
                    <div class="sp-toggle-label">${this._t('sp.network.noSsl')}</div>
                    <div class="sp-toggle-desc">${this._t('sp.network.noSsl.desc')}</div>
                </div>
                <label class="sp-toggle-switch">
                    <input id="network-no-ssl-toggle" type="checkbox" ${noSsl ? 'checked' : ''}>
                    <span class="sp-toggle-track"></span>
                </label>
            </div>
            <div style="display:grid;grid-template-columns:120px 1fr;align-items:center;gap:16px;padding:12px 0;border-bottom:1px solid var(--sp-color-border-light)">
                <label style="font-size:13px;color:var(--sp-color-text-secondary)">${this._t('sp.network.proxy')}</label>
                ${renderDropdownSelect({
                    id: 'network-use-proxy-select',
                    label: this._t('sp.network.proxy'),
                    value: useProxy,
                    options: [
                        { value: 'none', label: this._t('sp.network.proxy.none') },
                        { value: 'system', label: this._t('sp.network.proxy.system') },
                        { value: 'custom', label: this._t('sp.network.proxy.custom') }
                    ]
                })}
            </div>
            <div id="network-custom-proxy-group" style="display:grid;grid-template-columns:120px 1fr;align-items:center;gap:16px;padding:12px 0;border-bottom:1px solid var(--sp-color-border-light);${useProxy === 'custom' ? '' : 'display:none;'}">
                <label style="font-size:13px;color:var(--sp-color-text-secondary)">${this._t('sp.network.proxyAddr')}</label>
                <input id="network-custom-proxy-addr-input" type="text" class="sp-form-input" value="${escapeHtml(customProxyAddr)}" placeholder="http://proxy.example.com:8080" style="margin:0">
            </div>
            <div id="network-no-proxy-group" style="display:grid;grid-template-columns:120px 1fr;align-items:start;gap:16px;padding:12px 0;${useProxy === 'custom' ? '' : 'display:none;'}">
                <label style="font-size:13px;color:var(--sp-color-text-secondary);padding-top:8px">${this._t('sp.network.noProxy')}</label>
                <div>
                    <input id="network-no-proxy-input" type="text" class="sp-form-input" value="${escapeHtml(noProxy)}" placeholder="localhost,127.0.0.1,.local" style="margin:0">
                    <p style="font-size:12px;color:var(--sp-color-text-tertiary);margin-top:4px">${this._t('sp.network.noProxy.hint')}</p>
                </div>
            </div>
            </div>
        </section>

        ${this.renderGatewaySection()}

        <section class="sp-section">
            <h2 class="sp-section-title">${this._t('sp.environ.title')}<span class="sp-section-subtitle">${this._t('sp.environ.subtitle')}</span></h2>
            <div class="sp-section-card">
            <div id="environ-list" style="margin-bottom:12px">
                ${renderEnvironList()}
            </div>
            <button id="add-environ-btn" class="sp-add-btn">
                <i class="fas fa-plus" style="margin-right:8px"></i>${this._t('sp.environ.add')}
            </button>
            <p style="font-size:13px;color:var(--sp-color-text-secondary);margin-top:8px">${this._t('sp.environ.hint')}</p>
            </div>
        </section>

        ${this.renderConfigManagementSection()}

        ${this.renderTelemetrySection()}

        ${this.renderDebugModeSection()}
        `;
    }

    renderUpdateSection() {
        const state = this.updateState || { status: 'idle' };
        if (state.status === 'unsupported') return '';
        // 未设置视为开启；关闭后启动/周期检查全部跳过，新版本仅手动「检查更新」发现
        const autoDownload = this.currentData?.gui_config?.update_auto_download !== false;
        let statusText = this._t('sp.update.status.idle');
        let disabled = false;
        let actionText = this._t('sp.update.check');
        let primary = false;
        if (state.status === 'checking') {
            statusText = this._t('sp.update.status.checking');
            disabled = true;
        } else if (state.status === 'upToDate') {
            statusText = this._t('sp.update.status.upToDate');
        } else if (state.status === 'downloading') {
            const percent = state.totalBytes
                ? ` (${Math.min(100, Math.round((state.receivedBytes / state.totalBytes) * 100))}%)`
                : '';
            statusText = this._t('sp.update.status.downloading', { version: state.version, progress: percent });
            disabled = true;
        } else if (state.status === 'available') {
            // 关闭自动下载后：检测到新版本只提示，由用户点「立即下载」显式拉取安装包
            statusText = this._t('sp.update.status.available', { version: state.version });
            actionText = this._t('sp.update.download');
        } else if (state.status === 'ready') {
            // 安装包下载校验完成后停在 ready，由用户确认安装（macOS 挂载 DMG 替换 .app，Windows 提交系统更新服务）
            statusText = this._t('sp.update.status.manualReady', { version: state.version });
            actionText = this._t('sp.update.installNow');
        } else if (state.status === 'installing') {
            statusText = this._t('sp.update.status.manualInstalling', { version: state.version });
            actionText = this._t('sp.update.installing');
            disabled = true;
        } else if (state.status === 'installed') {
            statusText = this._t('sp.update.status.installed', { version: state.version });
            actionText = this._t('sp.update.restart');
            primary = true;
        } else if (state.status === 'restarting') {
            statusText = this._t('sp.update.status.restarting', { version: state.version });
            actionText = this._t('sp.update.restart');
            disabled = true;
            primary = true;
        } else if (state.status === 'error') {
            const errorKeys = {
                update_service_unavailable: 'sp.update.status.serviceUnavailable',
                update_service_busy: 'sp.update.status.serviceBusy',
                update_package_rejected: 'sp.update.status.packageRejected',
                update_install_failed: 'sp.update.status.installFailed',
                update_restart_failed: 'sp.update.status.restartFailed'
            };
            statusText = this._t(errorKeys[state.code] || 'sp.update.status.error');
        }
        return `
        <section class="sp-section" id="software-update-section">
            <h2 class="sp-section-title">${this._t('sp.update.title')}</h2>
            <div class="sp-section-card">
                <div class="sp-toggle-row sp-update-row">
                    <div class="sp-toggle-info">
                        <div class="sp-toggle-label">${this._t('sp.update.currentVersion', { version: this.appVersion || '...' })}</div>
                        <div class="sp-toggle-desc">${statusText}</div>
                    </div>
                    <div class="sp-update-actions">
                        <button id="software-update-action" class="sp-btn ${primary ? 'sp-btn-primary sp-update-primary' : 'sp-btn-secondary'}" ${disabled ? 'disabled' : ''}>
                            <i class="fas ${primary ? 'fa-power-off' : 'fa-arrows-rotate'}"></i>
                            ${actionText}
                        </button>
                        <button id="view-current-release-notes" class="sp-btn sp-btn-secondary">
                            <i class="fas fa-file-lines"></i>
                            ${this._t('sp.update.viewCurrentNotes')}
                        </button>
                        ${
                            'version' in state
                                ? `
                        <button id="view-latest-release-notes" class="sp-btn sp-btn-secondary">
                            <i class="fas fa-arrow-up"></i>
                            ${this._t('sp.update.viewLatestNotes')}
                        </button>`
                                : ''
                        }
                    </div>
                </div>
                <div class="sp-toggle-row">
                    <div class="sp-toggle-info">
                        <div class="sp-toggle-label">${this._t('sp.update.autoDownload')}</div>
                        <div class="sp-toggle-desc">${this._t('sp.update.autoDownload.desc')}</div>
                    </div>
                    <label class="sp-toggle-switch">
                        <input id="update-auto-download-toggle" type="checkbox" ${autoDownload ? 'checked' : ''}>
                        <span class="sp-toggle-track"></span>
                    </label>
                </div>
            </div>
        </section>`;
    }

    refreshUpdateSection() {
        // 「软件更新」区块住在通用设置里，刷新时只替换这一块（找不到就补到通用 Tab 最前面），
        // 绝不整页重建：整页重建会连带把模型/仓库等区块的 DOM 与状态一起丢掉。
        const current = this.querySelector('#software-update-section');
        const html = this.renderUpdateSection();
        if (current) {
            if (html) current.outerHTML = html;
            else current.remove();
        } else if (html) {
            this.querySelector('#tab-general')?.insertAdjacentHTML('afterbegin', html);
        }
        this._bindUpdateEvent();
    }

    _bindUpdateEvent() {
        this.querySelector('#software-update-action')?.addEventListener('click', async () => {
            if (this.updateState?.status === 'installed') {
                const hasActiveTasks = Number(this.updateState.activeTaskCount) > 0;
                const confirmed = await showConfirmModal({
                    variant: 'info',
                    icon: 'fa-power-off',
                    title: this._t('update.installed.title'),
                    message: this._t(hasActiveTasks ? 'update.installed.activeMessage' : 'update.installed.message', {
                        version: this.updateState.version
                    }),
                    confirmText: this._t(
                        hasActiveTasks ? 'update.installed.stopAndRestart' : 'update.installed.restart'
                    ),
                    cancelText: this._t('update.installed.later'),
                    mountTarget: this
                });
                if (confirmed) await window.updateAPI.restart();
                return;
            }
            if (this.updateState?.status === 'ready') {
                // 手动安装：macOS 挂载已下载的 DMG 替换 .app，Windows 提交系统更新服务，进度与结果经 onStateChanged 刷新
                await window.updateAPI.applyManual();
                return;
            }
            if (this.updateState?.status === 'available') {
                // 关闭自动下载后：用户显式下载安装包
                this.updateState = { status: 'checking' };
                this.refreshUpdateSection();
                this.updateState = await window.updateAPI.download();
                this.refreshUpdateSection();
                return;
            }
            this.updateState = { status: 'checking' };
            this.refreshUpdateSection();
            this.updateState = await window.updateAPI.check();
            this.refreshUpdateSection();
        });
        this.querySelector('#update-auto-download-toggle')?.addEventListener('change', async (e) => {
            // 事件对象在分发结束后会被复用，跨 await 前先同步捕获勾选值
            const enabled = e.target.checked;
            if (!this.currentData.gui_config) this.currentData.gui_config = {};
            this.currentData.gui_config.update_auto_download = enabled;
            await this.saveImmediately();
            if (!enabled) return;
            // 勾选从关到开：等配置落盘后立即检查一次（主进程会现读开关并自动下载），免受最长 4 小时的周期等待；
            // ready/installed 已有结果或 checking/downloading/installing 进行中时跳过，避免重复请求
            const status = this.updateState?.status;
            if (status !== 'idle' && status !== 'available' && status !== 'error') return;
            this.updateState = { status: 'checking' };
            this.refreshUpdateSection();
            this.updateState = await window.updateAPI.check();
            this.refreshUpdateSection();
        });
        // 设置页"查看版本说明"：仅展示更新内容，不调用 dismissReleaseNotes 落账
        this.querySelector('#view-current-release-notes')?.addEventListener('click', () => {
            if (this.appVersion) this._showReleaseNotesModal(this.appVersion);
        });
        this.querySelector('#view-latest-release-notes')?.addEventListener('click', () => {
            const state = this.updateState;
            if (state && 'version' in state) this._showReleaseNotesModal(state.version);
        });
    }

    _showReleaseNotesModal(version) {
        void (async () => {
            let notes;
            try {
                ({ notes } = (await window.updateAPI.getReleaseNotes(version)) ?? {});
            } catch {
                notes = undefined; // 断网 / 社区无条目统一走 noNotes 占位文案
            }
            await showWhatsNewModal({
                title: this._t('update.whatsNew.title', { version }),
                notes: notes ?? '',
                noNotesText: this._t('update.whatsNew.noNotes'),
                communityText: this._t('update.whatsNew.community'),
                communityLinkText: this._t('update.whatsNew.communityLink'),
                communityUrl: 'https://opendesk.matrix.openharmony.cn',
                confirmText: this._t('update.whatsNew.confirm'),
                mountTarget: this
            });
        })();
    }

    renderConfigManagementSection() {
        return `
        <section class="sp-section">
            <h2 class="sp-section-title">${this._t('renderer.settings.configManagement')}</h2>
            <p class="sp-section-desc">${this._t('sp.configManagement.desc')}</p>
            <div style="display:flex;flex-wrap:nowrap;gap:8px;overflow-x:auto">
                <button id="export-config-json-btn" class="sp-btn sp-btn-secondary" style="flex:1;min-width:128px;white-space:nowrap">
                    <i class="fa-solid fa-file-export" style="margin-right:6px"></i>${this._t('renderer.settings.exportConfigJson')}
                </button>
                <button id="import-config-json-btn" class="sp-btn sp-btn-secondary" style="flex:1;min-width:128px;white-space:nowrap">
                    <i class="fa-solid fa-file-import" style="margin-right:6px"></i>${this._t('renderer.settings.importConfigJson')}
                </button>
                <button id="export-config-quickpass-btn" class="sp-btn sp-btn-secondary" style="flex:1;min-width:128px;white-space:nowrap">
                    <i class="fa-solid fa-key" style="margin-right:6px"></i>${this._t('renderer.settings.exportConfigQuickpass')}
                </button>
                <button id="import-config-quickpass-btn" class="sp-btn sp-btn-secondary" style="flex:1;min-width:128px;white-space:nowrap">
                    <i class="fa-solid fa-key" style="margin-right:6px"></i>${this._t('renderer.settings.importConfigQuickpass')}
                </button>
        </section>
        `;
    }

    renderDebugModeSection() {
        const debugConfig = this.currentData?.debug || {};
        const debugDevMode = !!debugConfig.developer_mode;
        const debugLogRawLlm = !!debugConfig.log_raw_llm_request;
        const debugLogEnabled = !!debugConfig.debug_log;

        return `
        <section id="debug-mode-section" class="sp-section">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:12px">
                <h2 class="sp-section-title" style="margin-bottom:0">${this._t('renderer.settings.debugMode')}</h2>
                <label class="sp-toggle-switch">
                    <input type="checkbox" ${debugDevMode ? 'checked' : ''} id="debug-mode-toggle-hidden" aria-label="${this._t('renderer.settings.developerMode')}">
                    <span id="debug-mode-toggle" class="sp-toggle-track" style="cursor:pointer" data-key="developer_mode"></span>
                </label>
            </div>
            <div id="debug-mode-settings" class="sp-section-card" style="${debugDevMode ? '' : 'display:none;'}">
                <div class="sp-toggle-row">
                    <div class="sp-toggle-info">
                        <div class="sp-toggle-label">${this._t('renderer.settings.debugLog')}</div>
                    </div>
                    <label class="sp-toggle-switch">
                        <input type="checkbox" ${debugLogEnabled ? 'checked' : ''} id="debug-log-toggle-hidden">
                        <span id="debug-log-toggle" class="sp-toggle-track" style="cursor:pointer" data-key="debug_log"></span>
                    </label>
                </div>
                <div class="sp-toggle-row">
                    <div class="sp-toggle-info">
                        <div class="sp-toggle-label">${this._t('config.debug.field.log_raw_llm_request')}</div>
                    </div>
                    <label class="sp-toggle-switch">
                        <input type="checkbox" ${debugLogRawLlm ? 'checked' : ''} id="log-raw-llm-toggle-hidden">
                        <span id="log-raw-llm-toggle" class="sp-toggle-track" style="cursor:pointer" data-key="log_raw_llm_request"></span>
                    </label>
                </div>
                ${this.renderExperimentalFeaturesSection(debugConfig)}
            </div>
        </section>
        `;
    }

    renderExperimentalFeaturesSection(debugConfig) {
        if (isFeatureDisabled('experimental_features')) return '';
        const experimentalFeatures = debugConfig.experimental_features || {};
        const experimentalAccount = !!experimentalFeatures.account;
        const experimentalImmersiveDesktop = !!experimentalFeatures.immersive_desktop;
        const experimentalBuiltinTerminal = !!experimentalFeatures.builtin_terminal;
        return `<div id="experimental-features-section" style="margin-top:8px;padding-top:12px">
                    <h3 class="sp-section-subtitle" style="display:block;margin:0 0 4px">${this._t('renderer.settings.experimentalFeatures')}</h3>
                    <div data-experimental-applications></div>
                    <div class="sp-toggle-row">
                        <div class="sp-toggle-info">
                            <div class="sp-toggle-label">${this._t('renderer.settings.experimentalAccount')}</div>
                        </div>
                        <label class="sp-toggle-switch">
                            <input type="checkbox" ${experimentalAccount ? 'checked' : ''} id="experimental-account-toggle-hidden" data-experimental-feature="account">
                            <span id="experimental-account-toggle" class="sp-toggle-track" style="cursor:pointer" data-key="account"></span>
                        </label>
                    </div>
                    <div class="sp-toggle-row">
                        <div class="sp-toggle-info">
                            <div class="sp-toggle-label">${this._t('renderer.settings.experimentalImmersiveDesktop')}</div>
                        </div>
                        <label class="sp-toggle-switch">
                            <input type="checkbox" ${experimentalImmersiveDesktop ? 'checked' : ''} id="experimental-immersive-desktop-toggle-hidden" data-experimental-feature="immersive_desktop">
                            <span id="experimental-immersive-desktop-toggle" class="sp-toggle-track" style="cursor:pointer" data-key="immersive_desktop"></span>
                        </label>
                    </div>
                    <div class="sp-toggle-row">
                        <div class="sp-toggle-info">
                            <div class="sp-toggle-label">${this._t('renderer.settings.experimentalBuiltinTerminal')}</div>
                        </div>
                        <label class="sp-toggle-switch">
                            <input type="checkbox" ${experimentalBuiltinTerminal ? 'checked' : ''} id="experimental-builtin-terminal-toggle-hidden" data-experimental-feature="builtin_terminal">
                            <span id="experimental-builtin-terminal-toggle" class="sp-toggle-track" style="cursor:pointer" data-key="builtin_terminal"></span>
                        </label>
                    </div>
                </div>`;
    }

    async _refreshExperimentalApplicationRows(apps) {
        const container = this.querySelector('[data-experimental-applications]');
        if (!container) return;
        // 注册表推送可能早于首次 IPC 返回，以最近一次刷新为准。
        const request = Symbol();
        this._experimentalApplicationsRequest = request;
        try {
            apps ??= await window.applicationRegistryAPI?.getApplicationList?.();
        } catch (error) {
            console.warn('Failed to load experimental applications:', error);
            return;
        }
        if (this._experimentalApplicationsRequest !== request || !Array.isArray(apps)) return;
        const enabled = this.currentData?.debug?.experimental_features?.applications;
        container.innerHTML = apps
            .filter((app) => app.isExperimental === true)
            .map(({ bundleName, name }) => {
                const label = escapeHtml(name || bundleName);
                return `<div class="sp-toggle-row">
                    <div class="sp-toggle-info"><div class="sp-toggle-label">${label}</div></div>
                    <label class="sp-toggle-switch">
                        <input type="checkbox" data-experimental-application="${escapeHtml(bundleName)}"
                            aria-label="${label}" ${enabled?.[bundleName] === true ? 'checked' : ''}>
                        <span class="sp-toggle-track"></span>
                    </label>
                </div>`;
            })
            .join('');
    }

    _clearStartupListeners() {
        this._startupController?.dispose();
        this._startupController = null;
    }

    _createStartupController() {
        const kit = new NativeBridgeProxy().getStartupKit();
        let generalActive = false;
        let disposed = false;
        let busy = false;
        let inFlight = null;
        let pendingRead = false;
        let generation = 0;
        let settingsTrip = null;
        const notify = (type, key) => {
            if (disposed) return;
            window.notificationAPI.sendNotification(
                type,
                this._t('config.main.title'),
                this._t('sp.general.launchAtLogin'),
                this._t(key)
            );
        };
        const visible = () =>
            !disposed &&
            generalActive &&
            this.isConnected &&
            document.visibilityState !== 'hidden' &&
            !this.closest('.hidden, [hidden]') &&
            (this.checkVisibility?.() ?? true);
        const render = () => {
            if (disposed) return;
            const state = this.launchAtLoginState;
            const input = this.querySelector('#launch-at-login');
            const manage = this.querySelector('#launch-at-login-manage');
            const badge = this.querySelector('#launch-at-login-state');
            const status = this.querySelector('#launch-at-login-status');
            if (!input || !manage || !status) return;
            const systemSettings = state.mode === 'system-settings';
            this.querySelector('#launch-at-login-toggle').style.display = state.mode === 'toggle' ? '' : 'none';
            manage.style.display = badge.style.display = systemSettings ? '' : 'none';
            this.querySelector('#launch-at-login-label').htmlFor = systemSettings ? '' : 'launch-at-login';
            input.checked = state.enabled === true;
            input.disabled =
                busy || !!inFlight || !state.supported || typeof state.enabled !== 'boolean' || systemSettings;
            manage.disabled = busy;
            badge.textContent = this._t(
                !state.supported || state.enabled === null
                    ? 'sp.general.launchAtLogin.unknown'
                    : state.enabled
                      ? 'sp.general.launchAtLogin.on'
                      : 'sp.general.launchAtLogin.off'
            );
            let statusKey;
            if (state.reason === 'unsupported') statusKey = 'sp.general.launchAtLogin.unsupported';
            else if (systemSettings) statusKey = 'sp.general.launchAtLogin.harmony.desc';
            else if (state.reason === 'windows-unverified') statusKey = 'sp.general.launchAtLogin.windowsUnverified';
            else if (state.enabled === false && state.otherEntryEnabled)
                statusKey = 'sp.general.launchAtLogin.windowsOtherEnabled';
            status.textContent = statusKey ? this._t(statusKey) : '';
            status.hidden = !status.textContent;
        };
        const drain = () => {
            if (!pendingRead || busy || inFlight || !visible()) return;
            pendingRead = false;
            void read();
        };
        const read = (verifying = false) => {
            const errorKey = verifying ? 'sp.general.launchAtLogin.verifyError' : 'sp.general.launchAtLogin.readError';
            const version = generation;
            inFlight = (async () => {
                try {
                    const state = await (await kit).getState();
                    if (disposed || version !== generation) return;
                    this.launchAtLoginState = state;
                    if (state.reason === 'unavailable') notify('error', errorKey);
                    return state;
                } catch {
                    if (disposed || version !== generation) return;
                    this.launchAtLoginState = { ...this.launchAtLoginState, enabled: null, reason: 'unavailable' };
                    notify('error', errorKey);
                } finally {
                    inFlight = null;
                    render();
                    drain();
                }
            })();
            render();
            return inFlight;
        };
        const refresh = () => {
            pendingRead = true;
            drain();
        };
        // One delegated settings trip consumes one return, even if both DOM events arrive.
        const consumeReturn = () => {
            if (!settingsTrip?.succeeded || !settingsTrip.returned || busy || !visible()) return;
            settingsTrip = null;
            refresh();
        };
        const away = () => {
            if (settingsTrip) {
                settingsTrip.away = true;
                settingsTrip.returned = false;
            }
        };
        const returned = () => {
            if (settingsTrip?.away) settingsTrip.returned = true;
            consumeReturn();
            drain();
        };
        const visibilityChanged = () => {
            if (document.visibilityState === 'hidden') away();
            else returned();
        };
        window.addEventListener('blur', away);
        window.addEventListener('focus', returned);
        document.addEventListener('visibilitychange', visibilityChanged);
        return {
            render,
            setGeneralVisible(active) {
                if (disposed || active === generalActive) return;
                generalActive = active;
                ++generation;
                pendingRead = false;
                if (active) {
                    settingsTrip = null;
                    refresh();
                }
            },
            async toggle(enabled) {
                if (disposed || busy || inFlight) return;
                busy = true;
                ++generation;
                render();
                try {
                    const startup = await kit;
                    await startup.delegateSetting(enabled);
                    if (disposed) return;
                    // This read also satisfies an entry queued while the setting was changing.
                    pendingRead = false;
                    const state = await read(true);
                    if (state?.reason === 'windows-unverified') {
                        notify('error', 'sp.general.launchAtLogin.windowsUnverified');
                        return;
                    }
                    if (typeof state?.enabled !== 'boolean') return;
                    if (state.enabled === enabled) {
                        if (!enabled && state.otherEntryEnabled)
                            notify('warning', 'sp.general.launchAtLogin.windowsOtherEnabled');
                        return;
                    }
                    const enableErrors = {
                        'windows-disabled': 'sp.general.launchAtLogin.windowsDisabled',
                        'windows-not-found': 'sp.general.launchAtLogin.windowsNotFound',
                        'windows-other-entry': 'sp.general.launchAtLogin.windowsOtherEntry'
                    };
                    const key = enabled
                        ? (enableErrors[state.reason] ?? 'sp.general.launchAtLogin.stillOff')
                        : 'sp.general.launchAtLogin.stillOn';
                    notify('error', key);
                } catch (error) {
                    if (error?.message?.includes('STARTUP_DEV_MODE'))
                        notify('warning', 'sp.general.launchAtLogin.devMode');
                    else notify('error', 'sp.general.launchAtLogin.writeError');
                } finally {
                    busy = false;
                    render();
                    drain();
                }
            },
            async openSettings() {
                if (disposed || busy) return;
                const trip = { succeeded: false, away: false, returned: false };
                settingsTrip = trip;
                busy = true;
                ++generation;
                render();
                try {
                    await (await kit).delegateSetting();
                    trip.succeeded = true;
                } catch {
                    if (settingsTrip === trip) settingsTrip = null;
                    notify('error', 'sp.general.launchAtLogin.settingsError');
                } finally {
                    busy = false;
                    render();
                    consumeReturn();
                    drain();
                }
            },
            dispose() {
                disposed = true;
                ++generation;
                pendingRead = false;
                settingsTrip = null;
                window.removeEventListener('blur', away);
                window.removeEventListener('focus', returned);
                document.removeEventListener('visibilitychange', visibilityChanged);
            }
        };
    }

    _bindLaunchAtLoginEvents() {
        const input = this.querySelector('#launch-at-login');
        const manage = this.querySelector('#launch-at-login-manage');
        if (!input || !manage) return;
        this._startupController ??= this._createStartupController();
        const controller = this._startupController;
        input.addEventListener('change', () => {
            if (!input.disabled) void controller.toggle(input.checked);
        });
        manage.addEventListener('click', () => {
            if (!manage.disabled) void controller.openSettings();
        });
        controller.render();
        controller.setGeneralVisible(this._activeTab === 'general');
    }

    _bindQuickCaptureEvents() {
        const select = this.querySelector('#quick-capture-select');
        if (!select) return;
        let busy = false;
        select.addEventListener('change', async () => {
            if (busy) return;
            busy = true;
            try {
                const kit = await new NativeBridgeProxy().getQuickCaptureKit();
                const state = await kit.setEnabled(select.getAttribute('value') === 'on');
                if (!this.currentData.gui_config) this.currentData.gui_config = {};
                this.currentData.gui_config.quick_capture_enabled = state.enabled;
                updateDropdownSelect(select, state.enabled ? 'on' : 'off');
                this.saveImmediately();
            } catch {
                updateDropdownSelect(
                    select,
                    this.currentData?.gui_config?.quick_capture_enabled !== false ? 'on' : 'off'
                );
            } finally {
                busy = false;
            }
        });
    }

    _bindDebugModeEvents() {
        this.querySelector('#debug-mode-toggle-hidden')?.addEventListener('change', (e) => {
            if (!this.currentData.debug) this.currentData.debug = {};
            this.currentData.debug.developer_mode = e.target.checked;
            const panel = this.querySelector('#debug-mode-settings');
            if (!e.target.checked) {
                this.currentData.debug.debug_log = false;
                this.currentData.debug.log_raw_llm_request = false;
                this.currentData.debug.experimental_features = {
                    applications: {},
                    account: false,
                    immersive_desktop: false,
                    builtin_terminal: false
                };
                panel?.querySelectorAll('input[type="checkbox"]').forEach((toggle) => {
                    toggle.checked = false;
                });
            }
            if (panel) panel.style.display = e.target.checked ? '' : 'none';
            this.saveImmediately();
        });

        const bindDebugBoolean = (selector, key) => {
            this.querySelector(selector)?.addEventListener('change', (e) => {
                if (!this.currentData.debug) this.currentData.debug = {};
                this.currentData.debug[key] = e.target.checked;
                this.saveImmediately();
            });
        };

        bindDebugBoolean('#debug-log-toggle-hidden', 'debug_log');
        this.querySelector('#log-raw-llm-toggle-hidden')?.addEventListener('change', async (e) => {
            const toggle = e.currentTarget;
            if (toggle.disabled) {
                toggle.checked = !!this.currentData.debug?.log_raw_llm_request;
                return;
            }
            const enabled = toggle.checked;
            if (enabled && !this.currentData.debug?.log_raw_llm_request) {
                // 确认前保持配置和开关关闭，其他自动保存也不会提前开启日志。
                toggle.checked = false;
                toggle.disabled = true;
                let confirmed;
                try {
                    confirmed = await showConfirmModal({
                        variant: 'warn',
                        title: this._t('config.debug.raw_llm.confirm.title'),
                        message: escapeModalText(this._t('config.debug.raw_llm.confirm.message')),
                        confirmText: this._t('config.debug.raw_llm.confirm.enable'),
                        cancelText: this._t('common.cancel'),
                        mountTarget: this
                    });
                } finally {
                    toggle.disabled = false;
                }
                if (
                    !confirmed ||
                    !this.currentData.debug?.developer_mode ||
                    this.querySelector('#log-raw-llm-toggle-hidden') !== toggle
                ) {
                    return;
                }
            }
            if (!this.currentData.debug) this.currentData.debug = {};
            this.currentData.debug.log_raw_llm_request = enabled;
            toggle.checked = enabled;
            this.saveImmediately();
        });

        const onExperimentalChange = async (e) => {
            const toggle = e.target;
            const applicationKey = toggle.dataset.experimentalApplication;
            const key = toggle.dataset.experimentalFeature;
            if (!applicationKey && !key) return;
            if (toggle.checked) {
                const confirmed = await showConfirmModal({
                    icon: 'fa-triangle-exclamation',
                    iconBg: '#FFFBEB',
                    iconColor: '#D97706',
                    title: this._t('sp.experimental.title'),
                    message: this._t('sp.experimental.message'),
                    confirmText: this._t('sp.experimental.confirm'),
                    cancelText: this._t('sp.experimental.cancel')
                });
                if (!confirmed || !this.currentData.debug?.developer_mode) {
                    toggle.checked = false;
                    return;
                }
            }
            if (isFeatureDisabled('experimental_features') || !this.contains(toggle)) return;
            if (!this.currentData.debug) this.currentData.debug = {};
            const currentExperimentalFeatures = this.currentData.debug.experimental_features || {};
            this.currentData.debug.experimental_features = applicationKey
                ? {
                      ...currentExperimentalFeatures,
                      applications: {
                          ...(currentExperimentalFeatures.applications || {}),
                          [applicationKey]: toggle.checked
                      }
                  }
                : { ...currentExperimentalFeatures, [key]: toggle.checked };
            this.saveImmediately();
        };

        this.querySelector('#experimental-features-section')?.addEventListener('change', onExperimentalChange);
        void this._refreshExperimentalApplicationRows();
    }

    renderTelemetrySection() {
        // 遥测特性被插件禁用（ctx.features.disableFeature('telemetry')）后不再提供设置入口：
        // 用户无法再主动增删/修改端点，但配置本身留在设置文件里，插件停用后原样恢复
        if (isFeatureDisabled('telemetry')) return '';
        const endpoints = this.getTelemetryEndpointEntries();

        return `
        <section id="telemetry-section" class="sp-section">
            <h2 class="sp-section-title">${this._t('renderer.settings.telemetry')}</h2>
            <div class="sp-section-card">
                <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:14px">
                    <div>
                        <h3 style="font-size:15px;font-weight:600;color:var(--sp-color-text)">${this._t('config.telemetry.endpoints')}</h3>
                        <p style="font-size:12px;color:var(--sp-color-text-secondary);margin-top:3px">${this._t('config.telemetry.title.hint')}</p>
                    </div>
                    <span class="sp-tag sp-tag-teal">${this._t('renderer.settings.telemetryEndpointCount', { count: endpoints.length })}</span>
                </div>
                <div id="telemetry-list" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px">
                    ${endpoints.map((entry) => this.renderTelemetryCard(entry)).join('')}
                </div>
                <button id="telemetry-add-btn" class="sp-add-btn" style="margin-top:16px">
                    <i class="fas fa-plus" style="margin-right:8px"></i>${this._t('renderer.settings.telemetryAddEndpoint')}
                </button>
            </div>
        </section>
        `;
    }

    getTelemetryEndpointEntries() {
        const openTelemetryEndpoints = this.currentData?.telemetry?.opentelemetry?.endpoints;
        const langfuseEndpoints = this.currentData?.telemetry?.langfuse?.endpoints;
        return [
            ...(Array.isArray(openTelemetryEndpoints)
                ? openTelemetryEndpoints.map((endpoint, index) => ({
                      protocol: 'opentelemetry',
                      index,
                      endpoint
                  }))
                : []),
            ...(Array.isArray(langfuseEndpoints)
                ? langfuseEndpoints.map((endpoint, index) => ({
                      protocol: 'langfuse',
                      index,
                      endpoint
                  }))
                : [])
        ];
    }

    renderTelemetryCard({ endpoint, protocol, index }) {
        const enabled = !!endpoint.enabled;
        const url = protocol === 'langfuse' ? endpoint.base_url || 'https://cloud.langfuse.com' : endpoint.url || '';
        const name = endpoint.name || '';
        const protocolLabel = protocol === 'opentelemetry' ? 'OpenTelemetry' : 'Langfuse';
        const displayName = name || url || this._t('renderer.settings.telemetryEndpointUnset');

        return `
        <div class="sp-card" data-telemetry-protocol="${protocol}" data-telemetry-index="${index}">
            <div class="flex items-start justify-between">
                <div class="flex-1 min-w-0">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                        <h3 style="font-size:14px;font-weight:600;color:var(--sp-color-text);word-break:break-all">${escapeHtml(displayName)}</h3>
                        <span class="sp-tag sp-tag-teal">${escapeHtml(protocolLabel)}</span>
                        <span class="sp-tag ${enabled ? 'sp-tag-success' : 'sp-tag-neutral'}">${this._t(enabled ? 'config.telemetry.status.enabled' : 'config.telemetry.status.disabled')}</span>
                    </div>
                    <p style="font-size:13px;color:var(--sp-color-text-secondary);margin-top:4px;font-family:var(--sp-font-mono,'Maple Mono','Cascadia Code','Fira Code','JetBrains Mono','Consolas','Monaco',monospace)">${escapeHtml(url || 'http://localhost:4318/v1/traces')}</p>
                </div>
                <div class="sp-card-actions">
                    <button class="edit-telemetry-btn sp-card-action-btn" data-protocol="${protocol}" data-index="${index}" title="${this._t('renderer.settings.telemetryEdit')}">
                        <i class="fas fa-pen" style="font-size:12px"></i>
                    </button>
                    <button class="delete-telemetry-btn sp-card-action-btn sp-delete-btn" data-protocol="${protocol}" data-index="${index}" title="${this._t('renderer.settings.telemetryDeleteEndpoint')}">
                        <i class="fas fa-trash" style="font-size:12px"></i>
                    </button>
                </div>
            </div>
        </div>
        `;
    }

    getLangfuseConfig() {
        return {
            endpoints: [],
            environment: 'development',
            max_payload_chars: 20000,
            ...(this.currentData?.telemetry?.langfuse || {})
        };
    }

    showTelemetryEditModal(index, initialProtocol = 'opentelemetry') {
        const isEdit = index >= 0;
        const protocol = initialProtocol === 'langfuse' ? 'langfuse' : 'opentelemetry';
        const langfuseConfig = this.getLangfuseConfig();
        const endpoint =
            (isEdit
                ? protocol === 'langfuse'
                    ? langfuseConfig.endpoints?.[index]
                    : this.currentData?.telemetry?.opentelemetry?.endpoints?.[index]
                : undefined) ||
            (protocol === 'langfuse'
                ? {
                      name: '',
                      protocol: 'langfuse',
                      enabled: true,
                      base_url: '',
                      public_key: '',
                      secret_key: '',
                      export_mode: 'batched',
                      flush_at: 50,
                      flush_interval_seconds: 5
                  }
                : { name: '', url: '', protocol: 'opentelemetry', enabled: true });

        this._editingTelemetryIndex = index;
        this._editingTelemetryProtocol = protocol;

        this.showModal(`
            <div class="od-confirm-modal-card od-sp-wide">
                <div class="od-confirm-modal-banner info">
                    <div class="od-confirm-modal-icon"><i class="fas fa-satellite-dish"></i></div>
                    <div class="od-confirm-modal-banner-text">
                        <div class="od-confirm-modal-title">${isEdit ? this._t('config.telemetry.edit') : this._t('config.telemetry.add_title')}</div>
                    </div>
                    <button class="od-confirm-modal-close modal-close-btn">${CLOSE_SVG}</button>
                </div>
                <div class="od-confirm-modal-body od-sp-scroll">
                    <div class="od-sp-fg">
                        <label class="od-sp-fl">${this._t('config.telemetry.field.name')}</label>
                        <input id="telemetry-name-input" type="text" value="${escapeHtml(endpoint.name)}" class="od-sp-fi" placeholder="${this._t('config.telemetry.field.name')}">
                    </div>
                    <div class="od-sp-fg">
                        <label class="od-sp-fl">${this._t('config.telemetry.protocol')}</label>
                        ${renderDropdownSelect({
                            id: 'telemetry-protocol-input',
                            label: this._t('config.telemetry.protocol'),
                            value: protocol,
                            options: [
                                { value: 'opentelemetry', label: 'OpenTelemetry (OTLP)' },
                                { value: 'langfuse', label: 'Langfuse' }
                            ]
                        })}
                    </div>
                    <div id="telemetry-opentelemetry-fields" class="od-sp-fg">
                        <label class="od-sp-fl">${this._t('config.telemetry.endpoint')}</label>
                        <input id="telemetry-url-input" type="text" value="${escapeHtml(endpoint.url || '')}" class="od-sp-fi" placeholder="${this._t('renderer.settings.telemetryEndpointPlaceholder')}">
                    </div>
                    <div id="telemetry-langfuse-fields">
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('config.telemetry.langfuse.field.base_url')}</label>
                            <input id="telemetry-langfuse-base-url-input" type="text" value="${escapeHtml(endpoint.base_url || '')}" class="od-sp-fi" placeholder="https://cloud.langfuse.com">
                        </div>
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('config.telemetry.langfuse.field.public_key')}</label>
                            <input id="telemetry-langfuse-public-key-input" type="text" value="${escapeHtml(endpoint.public_key || '')}" class="od-sp-fi" placeholder="pk-lf-...">
                        </div>
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('config.telemetry.langfuse.field.secret_key')}</label>
                            <input id="telemetry-langfuse-secret-key-input" type="password" value="${escapeHtml(endpoint.secret_key || '')}" class="od-sp-fi" placeholder="sk-lf-...">
                        </div>
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('config.telemetry.langfuse.field.environment')}</label>
                            <input id="telemetry-langfuse-environment-input" type="text" value="${escapeHtml(langfuseConfig.environment)}" class="od-sp-fi" placeholder="development">
                        </div>
                        <div class="od-sp-fg">
                            <label class="od-sp-fl">${this._t('config.telemetry.langfuse.field.export_mode')}</label>
                            ${renderDropdownSelect({
                                id: 'telemetry-langfuse-export-mode-input',
                                label: this._t('config.telemetry.langfuse.field.export_mode'),
                                value: endpoint.export_mode === 'immediate' ? 'immediate' : 'batched',
                                options: [
                                    {
                                        value: 'batched',
                                        label: this._t('config.telemetry.langfuse.option.export_mode.batched')
                                    },
                                    {
                                        value: 'immediate',
                                        label: this._t('config.telemetry.langfuse.option.export_mode.immediate')
                                    }
                                ]
                            })}
                        </div>
                        <div class="od-sp-fr">
                            <div class="od-sp-fg">
                                <label class="od-sp-fl">${this._t('config.telemetry.langfuse.field.max_payload_chars')}</label>
                                <input id="telemetry-langfuse-max-payload-chars-input" type="number" min="1" step="1" value="${escapeHtml(langfuseConfig.max_payload_chars)}" class="od-sp-fi">
                            </div>
                            <div class="od-sp-fg">
                                <label class="od-sp-fl">${this._t('config.telemetry.langfuse.field.flush_at')}</label>
                                <input id="telemetry-langfuse-flush-at-input" type="number" min="1" step="1" value="${escapeHtml(endpoint.flush_at || 50)}" class="od-sp-fi">
                            </div>
                            <div class="od-sp-fg">
                                <label class="od-sp-fl">${this._t('config.telemetry.langfuse.field.flush_interval_seconds')}</label>
                                <input id="telemetry-langfuse-flush-interval-input" type="number" min="1" step="1" value="${escapeHtml(endpoint.flush_interval_seconds || 5)}" class="od-sp-fi">
                            </div>
                        </div>
                    </div>
                    <div class="od-sp-fc">
                        <input id="telemetry-enabled-input" type="checkbox" ${endpoint.enabled ? 'checked' : ''}>
                        <label for="telemetry-enabled-input">${this._t('config.telemetry.field.enabled')}</label>
                    </div>
                </div>
                <div class="od-confirm-modal-footer">
                    <button id="telemetry-modal-cancel" class="od-confirm-btn od-confirm-btn-cancel">${this._t('renderer.settings.telemetryCancelAdd')}</button>
                    <button id="telemetry-modal-save" class="od-confirm-btn od-confirm-btn-primary">${this._t('renderer.settings.telemetryConfirmAdd')}</button>
                </div>
            </div>
        `);

        // 绑定事件
        this.querySelector('.modal-close-btn')?.addEventListener('click', () => this.closeModal());
        this.querySelector('#telemetry-modal-cancel')?.addEventListener('click', () => this.closeModal());
        this.querySelector('#telemetry-modal-save')?.addEventListener('click', () => this.saveTelemetryEndpoint());
        this.querySelector('#telemetry-protocol-input')?.addEventListener('change', () =>
            this.updateTelemetryProtocolFields()
        );
        this.querySelector('#telemetry-url-input')?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.isComposing) {
                e.preventDefault();
                this.saveTelemetryEndpoint();
            }
        });
        this.updateTelemetryProtocolFields();
    }

    updateTelemetryProtocolFields() {
        const protocol = this.querySelector('#telemetry-protocol-input')?.getAttribute('value');
        const openTelemetryFields = this.querySelector('#telemetry-opentelemetry-fields');
        const langfuseFields = this.querySelector('#telemetry-langfuse-fields');
        if (openTelemetryFields) openTelemetryFields.style.display = protocol === 'langfuse' ? 'none' : '';
        if (langfuseFields) langfuseFields.style.display = protocol === 'langfuse' ? '' : 'none';
    }

    saveTelemetryEndpoint() {
        const name = this.querySelector('#telemetry-name-input')?.value?.trim() || '';
        const protocol =
            this.querySelector('#telemetry-protocol-input')?.getAttribute('value') === 'langfuse'
                ? 'langfuse'
                : 'opentelemetry';
        const enabled = this.querySelector('#telemetry-enabled-input')?.checked ?? true;
        const index = this._editingTelemetryIndex;
        const previousProtocol = this._editingTelemetryProtocol;

        if (!this.currentData.telemetry) this.currentData.telemetry = {};
        if (!this.currentData.telemetry.opentelemetry) {
            this.currentData.telemetry.opentelemetry = { endpoints: [] };
        }
        if (!Array.isArray(this.currentData.telemetry.opentelemetry.endpoints)) {
            this.currentData.telemetry.opentelemetry.endpoints = [];
        }
        const langfuseConfig = this.getLangfuseConfig();
        if (!Array.isArray(langfuseConfig.endpoints)) langfuseConfig.endpoints = [];
        this.currentData.telemetry.langfuse = langfuseConfig;

        let endpoint;
        if (protocol === 'opentelemetry') {
            const url = this.querySelector('#telemetry-url-input')?.value?.trim();
            this.clearFieldErrors();
            if (!url) {
                this.showFieldError(
                    this.querySelector('#telemetry-url-input'),
                    this._t('config.telemetry.validation.endpoint_required')
                );
                return;
            }
            endpoint = { name, url, protocol, enabled };
        } else {
            const positiveInteger = (selector) => {
                const value = Number(this.querySelector(selector)?.value);
                return Number.isInteger(value) && value > 0 ? value : undefined;
            };
            const maxPayloadChars = positiveInteger('#telemetry-langfuse-max-payload-chars-input');
            const flushAt = positiveInteger('#telemetry-langfuse-flush-at-input');
            const flushIntervalSeconds = positiveInteger('#telemetry-langfuse-flush-interval-input');
            const publicKey = this.querySelector('#telemetry-langfuse-public-key-input')?.value || '';
            const secretKey = this.querySelector('#telemetry-langfuse-secret-key-input')?.value || '';
            this.clearFieldErrors();
            if (!maxPayloadChars || !flushAt || !flushIntervalSeconds) {
                const msg = this._t('config.telemetry.langfuse.validation.positive_integer');
                if (!maxPayloadChars) {
                    this.showFieldError(this.querySelector('#telemetry-langfuse-max-payload-chars-input'), msg);
                }
                if (!flushAt) {
                    this.showFieldError(this.querySelector('#telemetry-langfuse-flush-at-input'), msg);
                }
                if (!flushIntervalSeconds) {
                    this.showFieldError(this.querySelector('#telemetry-langfuse-flush-interval-input'), msg);
                }
                return;
            }
            if (enabled && (!publicKey.trim() || !secretKey.trim())) {
                const msg = this._t('config.telemetry.langfuse.validation.keys_required');
                this.showFieldError(this.querySelector('#telemetry-langfuse-public-key-input'), msg);
                this.showFieldError(this.querySelector('#telemetry-langfuse-secret-key-input'), msg);
                return;
            }
            endpoint = {
                name,
                protocol,
                enabled,
                base_url: this.querySelector('#telemetry-langfuse-base-url-input')?.value?.trim() || '',
                public_key: publicKey,
                secret_key: secretKey,
                export_mode:
                    this.querySelector('#telemetry-langfuse-export-mode-input')?.getAttribute('value') === 'immediate'
                        ? 'immediate'
                        : 'batched',
                flush_at: flushAt,
                flush_interval_seconds: flushIntervalSeconds
            };
            langfuseConfig.environment =
                this.querySelector('#telemetry-langfuse-environment-input')?.value?.trim() || 'development';
            langfuseConfig.max_payload_chars = maxPayloadChars;
        }

        const previousEndpoints =
            previousProtocol === 'langfuse'
                ? langfuseConfig.endpoints
                : this.currentData.telemetry.opentelemetry.endpoints;
        const nextEndpoints =
            protocol === 'langfuse' ? langfuseConfig.endpoints : this.currentData.telemetry.opentelemetry.endpoints;
        if (index >= 0 && previousProtocol === protocol && index < nextEndpoints.length) {
            nextEndpoints[index] = endpoint;
        } else {
            if (index >= 0 && index < previousEndpoints.length) {
                previousEndpoints.splice(index, 1);
            }
            nextEndpoints.push(endpoint);
        }

        this.closeModal();
        this.saveImmediately();
        this.refreshTelemetrySection();
    }

    deleteTelemetryEndpoint(protocol, index) {
        if (!this.currentData.telemetry) this.currentData.telemetry = {};
        const endpoints =
            protocol === 'langfuse'
                ? this.currentData.telemetry.langfuse?.endpoints
                : this.currentData.telemetry.opentelemetry?.endpoints;
        if (Array.isArray(endpoints) && index >= 0 && index < endpoints.length) {
            endpoints.splice(index, 1);
            this.saveImmediately();
            this.refreshTelemetrySection();
        }
    }

    _bindTelemetryEvents() {
        // 添加端点按钮
        this.querySelector('#telemetry-add-btn')?.addEventListener('click', () => {
            this.showTelemetryEditModal(-1, 'opentelemetry');
        });

        // 编辑端点
        this.querySelectorAll('.edit-telemetry-btn').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                const index = parseInt(e.currentTarget.dataset.index);
                this.showTelemetryEditModal(index, e.currentTarget.dataset.protocol);
            });
        });

        // 删除端点
        this.querySelectorAll('.delete-telemetry-btn').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                const index = parseInt(e.currentTarget.dataset.index);
                this.deleteTelemetryEndpoint(e.currentTarget.dataset.protocol, index);
            });
        });
    }

    refreshTelemetrySection() {
        // 先移除旧块再按当前门控状态重插：telemetry 特性启用/停用都能双向生效
        this.querySelector('#telemetry-section')?.remove();
        const html = this.renderTelemetrySection();
        if (!html) return;
        // 遥测块固定在「开发与调试」之前，恢复显示时按同一位置插回，保持设置页章节顺序
        const anchor = this.querySelector('#debug-mode-section');
        if (anchor) {
            anchor.insertAdjacentHTML('beforebegin', html);
        } else {
            // 兜底：锚点缺失（如调试区块调整）时退回通用页容器末尾，避免门控恢复后块整体丢失
            const generalSections = this.querySelector('#general-sections');
            if (!generalSections) return;
            generalSections.insertAdjacentHTML('beforeend', html);
        }
        this._bindTelemetryEvents();
    }

    renderProvidersSection() {
        // 商用登录 Provider 优先，其次是插件注册的 ModelProvider，最后是用户手动配置。
        const providers = (this.currentData?.providers || []).map((provider, index) => ({ provider, index }));
        const authById = new Map(this.modelAuthProviders.map((auth) => [auth.id, auth]));
        const rank = ({ provider }) => {
            const auth = provider.auth_provider ? authById.get(provider.auth_provider) : null;
            if (auth?.commercial) return 0;
            return provider.auth_provider ? 1 : 2;
        };
        providers.sort((a, b) => rank(a) - rank(b) || a.index - b.index);
        return `
        <section class="sp-section" id="providers-section">
            <h2 class="sp-section-title">${this._t('sp.providers.title')}<span class="sp-section-subtitle">${this._t('sp.providers.configured', { count: providers.length })}</span></h2>
            <div id="provider-list" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px">
                ${providers.map(({ provider, index }) => this.renderProviderCard(provider, index)).join('')}
            </div>
            <button id="add-provider-btn" class="sp-add-btn" style="margin-top:16px">
                <i class="fas fa-plus" style="margin-right:8px"></i>${this._t('sp.providers.add')}
            </button>
        </section>
        `;
    }

    renderProviderCard(provider, index) {
        const maskedKey = this.maskApiKey(provider.api_key);
        const providerType = normalizeProviderType(provider.provider_type);
        const label = providerTypeLabel(providerType, this._t);
        const authProvider = provider.auth_provider
            ? this.modelAuthProviders.find((candidate) => candidate.id === provider.auth_provider)
            : null;
        const commercial = Boolean(authProvider?.commercial);
        const authStatus = authProvider?.status;
        const accountName =
            authStatus?.account?.displayName || authStatus?.account?.username || authStatus?.account?.email || '';
        const accountLabel = accountName || authProvider?.displayName || authProvider?.id || '';
        const authStatusText = commercial
            ? authStatus?.loggedIn
                ? this._t('sp.providers.oauth.loggedIn', { account: accountLabel })
                : this._t('sp.providers.oauth.loggedOut')
            : '';
        const iconHtml = authProvider?.iconUrl
            ? `<img src="${escapeHtml(authProvider.iconUrl)}" alt="" style="width:18px;height:18px;border-radius:4px;object-fit:contain">`
            : '';
        const actions = commercial
            ? `
                <div class="sp-card-actions" style="gap:8px">
                    ${
                        authStatus?.loggedIn
                            ? `<button class="sp-oauth-btn model-auth-logout-btn" data-index="${index}" title="${this._t('sp.providers.oauth.logout')}">
                                <i class="fas fa-right-from-bracket"></i>${this._t('sp.providers.oauth.logout')}
                            </button>`
                            : `<button class="sp-oauth-btn model-auth-login-btn" data-index="${index}">
                                <i class="fas fa-right-to-bracket"></i>${this._t('sp.providers.oauth.login')}
                            </button>`
                    }
                </div>`
            : authProvider
              ? ''
              : `
                <div class="sp-card-actions">
                    <button class="edit-provider-btn sp-card-action-btn" data-index="${index}">
                        <i class="fas fa-pen" style="font-size:12px"></i>
                    </button>
                    <button class="delete-provider-btn sp-card-action-btn sp-delete-btn" data-index="${index}">
                        <i class="fas fa-trash" style="font-size:12px"></i>
                    </button>
                </div>`;
        return `
        <div class="sp-card" data-provider-index="${index}">
            <div class="flex items-start justify-between">
                <div class="flex-1 min-w-0">
                    <div class="sp-provider-heading">
                        <div class="sp-provider-title">${iconHtml}<h3>${escapeHtml(authProvider?.displayName || provider.name)}</h3></div>
                        <div class="sp-provider-tags"><span class="sp-tag ${providerType === 'anthropic' ? 'sp-tag-teal' : 'sp-tag-blue'}">${escapeHtml(label)}</span>${commercial ? `<span class="sp-tag sp-tag-purple">OAuth</span>` : ''}</div>
                    </div>
                    <p style="font-size:13px;color:var(--sp-color-text-secondary);margin-top:4px">${escapeHtml(provider.base_url)}</p>
                    ${
                        commercial
                            ? `<p style="font-size:13px;color:var(--sp-color-text-secondary)">${escapeHtml(authStatusText)}</p>`
                            : authProvider
                              ? ''
                              : `<p style="font-size:13px;color:var(--sp-color-text-secondary)">${maskedKey}</p>`
                    }
                    ${provider.no_proxy ? `<span class="sp-tag sp-tag-amber" style="margin-top:4px">${this._t('sp.providers.tag.noProxy')}</span>` : ''}
                    ${provider.no_ssl ? `<span class="sp-tag sp-tag-red" style="margin-top:4px">${this._t('sp.providers.tag.noSsl')}</span>` : ''}
                </div>
                ${actions}
            </div>
        </div>
        `;
    }

    renderModelsSection() {
        const authProviderNames = new Set(
            (this.currentData?.providers || [])
                .filter((provider) => provider.auth_provider)
                .map((provider) => provider.name)
        );
        const models = (this.currentData?.models || [])
            .map((model, index) => ({ model, index }))
            .filter(({ model }) => !authProviderNames.has(model.provider_name));
        return `
	        <section class="sp-section" id="models-section">
	            <h2 class="sp-section-title">${escapeHtml(this._t('config.model.title'))}<span class="sp-section-subtitle">${escapeHtml(this._t('config.model.configured_count', { count: models.length }))}</span></h2>
            <div id="model-list" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px">
	                ${models.map(({ model, index }) => this.renderModelCard(model, index)).join('')}
	            </div>
	            <button id="add-model-btn" class="sp-add-btn" style="margin-top:16px">
	                <i class="fas fa-plus" style="margin-right:8px"></i>${escapeHtml(this._t('config.model.add.label'))}
	            </button>
	        </section>
	        `;
    }

    renderModelCard(model, index) {
        const modelType = this.normalizeModelType(model.model_type);
        const typeLabel = this.getModelTypeLabel(modelType);
        const typeBadge =
            modelType === 'embedding'
                ? `<span class="sp-tag sp-tag-emerald">${typeLabel}</span>`
                : `<span class="sp-tag sp-tag-sky">${typeLabel}</span>`;
        const effortLabel = this.getEffortLabel(model.reasoning_effort);
        const ctxLabel =
            modelType === 'chat' && model.context_length && model.context_length > 0
                ? model.context_length >= 1000
                    ? `${Math.round(model.context_length / 1000)}k`
                    : String(model.context_length)
                : '';
        const maxOutLabel =
            modelType === 'chat' && model.max_output_tokens && model.max_output_tokens > 0
                ? model.max_output_tokens >= 1000
                    ? `${Math.round(model.max_output_tokens / 1000)}k`
                    : String(model.max_output_tokens)
                : '';
        return `
        <div class="sp-card" data-model-index="${index}">
            <div style="display:flex;align-items:flex-start;justify-content:space-between">
                <div style="flex:1;min-width:0">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                        <h3 style="font-size:14px;font-weight:600;color:var(--sp-color-text)">${escapeHtml(model.alias)}</h3>
                        ${typeBadge}
                        ${modelType === 'chat' && effortLabel ? `<span class="sp-tag sp-tag-purple">${effortLabel}</span>` : ''}
                        ${ctxLabel ? `<span class="sp-tag sp-tag-blue">${ctxLabel} ctx</span>` : ''}
                        ${maxOutLabel ? `<span class="sp-tag sp-tag-blue">${maxOutLabel} out</span>` : ''}
                    </div>
                    <p style="font-size:13px;color:var(--sp-color-text-secondary);margin-top:4px">${escapeHtml(model.provider_name)} / ${escapeHtml(model.model_name)} · ${typeLabel}</p>
                </div>
                <div class="sp-card-actions">
                    <button class="edit-model-btn sp-card-action-btn" data-index="${index}">
                        <i class="fas fa-pen" style="font-size:12px"></i>
                    </button>
                    <button class="delete-model-btn sp-card-action-btn sp-delete-btn" data-index="${index}">
                        <i class="fas fa-trash" style="font-size:12px"></i>
                    </button>
                </div>
            </div>
        </div>
        `;
    }

    normalizeModelType(modelType) {
        return modelType === 'embedding' || modelType === 'embed' ? 'embedding' : 'chat';
    }

    getModelTypeLabel(modelType) {
        return this.normalizeModelType(modelType) === 'embedding'
            ? this._t('config.model.type.embedding')
            : this._t('config.model.type.chat');
    }

    getModelsByType(type) {
        const target = this.normalizeModelType(type);
        return (this.currentData?.models || []).filter((model) => this.normalizeModelType(model.model_type) === target);
    }

    async refreshVisionSupport() {
        try {
            this.visionSupportMap = await window.settingAPI.checkVisionSupport(this.getModelsByType('chat'));
        } catch (error) {
            console.warn('Failed to load model vision capabilities:', error);
            this.visionSupportMap = {};
        }
    }

    getVisionModels() {
        return this.getModelsByType('chat').filter((model) => this.visionSupportMap[model.alias] === true);
    }

    renderDefaultModelsSection() {
        const modelOptions = (models) => [
            { value: '', label: this._t('common.none') },
            ...models.map(({ alias }) => ({ value: alias, label: alias }))
        ];
        const chatModelOptions = modelOptions(this.getModelsByType('chat'));
        const embeddingModelOptions = modelOptions(this.getModelsByType('embedding'));
        const visionModelOptions = modelOptions(this.getVisionModels());
        const fields = this.getDefaultModelFieldMap();
        const renderField = (id, labelKey, options) => `
            <div class="sp-form-group" style="margin-bottom:0">
                <label class="sp-form-label" id="${id}-label" for="${id}">${this._t(labelKey)}</label>
                ${renderDropdownSelect({
                    id,
                    labelId: `${id}-label`,
                    value: this.currentData?.[fields[id]] || '',
                    options
                })}
            </div>
        `;

        return `
        <section class="sp-section" id="default-models-section">
            <h2 class="sp-section-title">${this._t('sp.defaultModels.title')}</h2>
            <p class="sp-section-desc">${this._t('sp.defaultModels.desc')}</p>
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:16px">
                ${renderField('default-model-select', 'config.defaultmodel.field.default_model', chatModelOptions)}
                ${renderField('default-quick-model-select', 'config.defaultmodel.field.quick_model', chatModelOptions)}
                ${renderField('default-embedding-model-select', 'config.defaultmodel.field.embedding_model', embeddingModelOptions)}
                ${renderField('default-vision-model-select', 'config.defaultmodel.field.vision_model', visionModelOptions)}

            </div>
        </section>
        `;
    }

    setUpEventListeners() {
        bindDropdownSelects(this);
        this._bindUpdateEvent();
        // 监听缩放系数变化（快捷键调整时同步更新输入框）
        if (window.displayAPI?.onScaleFactorChanged) {
            // setUpEventListeners 可能被 refreshAll 多次触发，先退订旧订阅避免回调累积
            this._scaleFactorChangeUnsub?.();
            this._scaleFactorChangeUnsub = window.displayAPI.onScaleFactorChanged(async () => {
                if (!this.currentData?.gui_config) return;
                // 回调收到的是 effective zoom（含平台补偿），需要读取用户设定的 scale_factor
                const userScale = await window.displayAPI?.getScaleFactor();
                if (typeof userScale === 'number') {
                    this.currentData.gui_config.scale_factor = userScale;
                    const input = this.querySelector('#scale-factor-input');
                    if (input) input.value = Math.round(userScale * 100);
                }
            });
        }

        // Tab 切换
        this.querySelectorAll('.sp-nav-item[data-tab]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const newTab = btn.dataset.tab;
                if (newTab === this._activeTab) return;
                this._switchTab(newTab);
            });
        });

        // 窗口尺寸变化时重算安全中心内嵌页的高度（面板可能被 refreshAll 重建，先退订旧监听）
        this._securityResizeUnsub?.();
        const onResize = () => this._syncSecurityFrameHeight();
        window.addEventListener('resize', onResize);
        this._securityResizeUnsub = () => window.removeEventListener('resize', onResize);

        // 主题变化时同步给安全中心内嵌页。
        // 侧边栏的主题切换按钮只走 broadcastThemeSettings，而它只遍历 appFrameCache（侧边栏「应用」
        // 打开的 iframe），设置面板里这个 frame 不在那张表里，不接这个事件就会停在外层切深色、
        // 内嵌页仍是浅色。opendesk-theme-changed 是主窗口应用主题后统一派发的，系统主题联动同样走它。
        this._securityThemeUnsub?.();
        const onThemeChanged = (event) => {
            const effective = event?.detail?.effective || document.documentElement.dataset.theme;
            if (effective) this._forwardChromeToSecurityFrame({ type: 'THEME_SETTINGS', theme: effective });
        };
        document.addEventListener(OPENDESK_THEME_CHANGED, onThemeChanged);
        this._securityThemeUnsub = () => document.removeEventListener(OPENDESK_THEME_CHANGED, onThemeChanged);

        // 设置向导：运行向导按钮
        this.querySelector('#run-wizard-btn')?.addEventListener('click', () => {
            window.globalControlAPI.openWizard();
        });

        // 隐私协议
        this.querySelector('#privacy-link')?.addEventListener('click', () => {
            const url =
                'https://agreement-drcn.hispace.dbankcloud.cn/index.html?lang=zh&agreementId=1990542080371379008';
            window.globalControlAPI.openApplication('browser');
            const doNavigate = () => {
                const browserWidget = document.querySelector('#nonAppSlot > browser-entry-widget');
                if (browserWidget && typeof browserWidget.navigateTo === 'function') {
                    browserWidget.navigateTo(url);
                } else {
                    setTimeout(doNavigate, 100);
                }
            };
            setTimeout(doNavigate, 300);
        });

        this.querySelector('#task-import-button')?.addEventListener('click', () => {
            void showTaskTransfer(this, this._t, 'import');
        });
        this.querySelector('#task-export-button')?.addEventListener('click', () => {
            void showTaskTransfer(this, this._t, 'export');
        });
        this.querySelector('#task-auto-retry-toggle')?.addEventListener('change', (e) => {
            if (!this.currentData.task_config) this.currentData.task_config = {};
            this.currentData.task_config.auto_retry = e.target.checked;
            this.saveImmediately();
        });

        this.querySelector('#task-generate-taskname-toggle')?.addEventListener('change', (e) => {
            if (!this.currentData.task_config) this.currentData.task_config = {};
            this.currentData.task_config.generate_taskname = e.target.checked;
            this.saveImmediately();
        });

        const interactionTimeoutInput = this.querySelector('#task-interaction-timeout-input');
        interactionTimeoutInput?.addEventListener('input', () => this.clearFieldError(interactionTimeoutInput));
        interactionTimeoutInput?.addEventListener('change', (e) => {
            // 非法输入不落盘：回显当前已保存值并给出错误提示，避免把越界值写进 setting.json
            const seconds = parseInteractionTimeoutSec(e.target.value);
            if (seconds === null) {
                this.showFieldError(e.target, this._t('sp.task.interactionTimeout.invalid'), false);
                e.target.value = String(
                    parseInteractionTimeoutSec(this.currentData.task_config?.interaction_timeout_sec) ??
                        DEFAULT_INTERACTION_TIMEOUT_SEC
                );
                return;
            }
            this.clearFieldError(e.target);
            if (!this.currentData.task_config) this.currentData.task_config = {};
            this.currentData.task_config.interaction_timeout_sec = seconds;
            this.saveImmediately();
        });

        this.querySelector('#task-termination-check-toggle')?.addEventListener('change', (e) => {
            if (!this.currentData.task_config) this.currentData.task_config = {};
            this.currentData.task_config.termination_check = e.target.checked;
            this.saveImmediately();
        });

        this.querySelector('#task-evidence-card-toggle')?.addEventListener('change', (e) => {
            if (!this.currentData.task_config) this.currentData.task_config = {};
            this.currentData.task_config.evidence_card = e.target.checked;
            this.saveImmediately();
        });

        this.querySelector('#memory-enabled-toggle')?.addEventListener('change', (e) => {
            if (!this.currentData.gui_config) this.currentData.gui_config = {};
            this.currentData.gui_config.memory_enabled = e.target.checked;
            this.saveImmediately();
        });

        this._bindShellSettingsEvents();

        this._bindAcpAgentEvents();

        // 搜索设置 - API Key 保存按钮
        this.querySelectorAll('.search-set-key-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const channel = btn.dataset.channel;
                const input = this.querySelector(`.search-api-key-input[data-channel="${channel}"]`);
                const apiKey = input?.value?.trim() || '';
                this._saveSearchChannelApiKey(channel, apiKey);
            });
        });

        // 搜索设置 - 设为默认按钮
        this.querySelectorAll('.search-set-default-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const channel = btn.dataset.channel;
                const type = btn.dataset.type;
                this._setDefaultSearchChannel(channel, type);
            });
        });

        // 搜索设置 - 开关切换
        this.querySelectorAll('.search-toggle-checkbox').forEach((checkbox) => {
            checkbox.addEventListener('change', (e) => {
                const label = e.target.closest('.search-toggle-label');
                const type = label?.dataset.type;
                if (type === 'web') {
                    this._setWebSearchEnabled(e.target.checked);
                } else if (type === 'academic') {
                    this._setAcademicSearchEnabled(e.target.checked);
                }
            });
        });

        // Bing 搜索语言/区域切换
        this.querySelectorAll('[data-bing-lang]').forEach((select) => {
            select.addEventListener('change', (e) => {
                this._setBingLang(e.target.value);
            });
        });

        // 默认模型选择框变化时立即保存
        this._bindDefaultModelSelectEvents();

        this._bindGeneralSectionEvents();

        // 添加提供方按钮
        this.querySelector('#add-provider-btn')?.addEventListener('click', () => {
            this.showProviderTemplateModal();
        });
        this._bindProviderActions();

        // 添加模型按钮
        this.querySelector('#add-model-btn')?.addEventListener('click', () => {
            this.showModelEditModal(-1);
        });

        // 编辑/删除模型
        this.querySelectorAll('.edit-model-btn').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                const index = parseInt(e.currentTarget.dataset.index);
                this.showModelEditModal(index);
            });
        });
        this.querySelectorAll('.delete-model-btn').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                const index = parseInt(e.currentTarget.dataset.index);
                this.deleteModel(index);
            });
        });
    }

    _saveSearchChannelApiKey(channel, apiKey) {
        if (!this.currentData.applications) this.currentData.applications = {};
        if (!this.currentData.applications.search) this.currentData.applications.search = {};
        const searchConfig = this.currentData.applications.search;
        if (!searchConfig.channels) searchConfig.channels = {};
        if (!searchConfig.channels[channel]) searchConfig.channels[channel] = {};
        searchConfig.channels[channel].api_key = apiKey;
        this.saveImmediately();
        // 刷新搜索 tab
        this.refreshSearchSection();
    }

    _setDefaultSearchChannel(channel, type) {
        if (!this.currentData.applications) this.currentData.applications = {};
        if (!this.currentData.applications.search) this.currentData.applications.search = {};
        const searchConfig = this.currentData.applications.search;
        if (type === 'web') {
            searchConfig.defaultWebSearch = channel;
        } else if (type === 'academic') {
            searchConfig.defaultAcademicSearch = channel;
        }
        this.saveImmediately();
        this.refreshSearchSection();
    }

    _setWebSearchEnabled(enabled) {
        if (!this.currentData.applications) this.currentData.applications = {};
        if (!this.currentData.applications.search) this.currentData.applications.search = {};
        this.currentData.applications.search.webSearchEnabled = enabled;
        this.saveImmediately();
        this.refreshSearchSection();
    }

    _setAcademicSearchEnabled(enabled) {
        if (!this.currentData.applications) this.currentData.applications = {};
        if (!this.currentData.applications.search) this.currentData.applications.search = {};
        this.currentData.applications.search.academicSearchEnabled = enabled;
        this.saveImmediately();
        this.refreshSearchSection();
    }

    _setBingLang(lang) {
        if (!this.currentData.applications) this.currentData.applications = {};
        if (!this.currentData.applications.search) this.currentData.applications.search = {};
        const searchConfig = this.currentData.applications.search;
        if (!searchConfig.channels) searchConfig.channels = {};
        if (!searchConfig.channels.bing) searchConfig.channels.bing = {};
        searchConfig.channels.bing.lang = lang;
        this.saveImmediately();
    }

    refreshSearchSection() {
        const tabSearch = this.querySelector('#tab-search');
        if (tabSearch) {
            tabSearch.innerHTML = this.renderSearchSection();
            bindDropdownSelects(tabSearch);
            // 重新绑定搜索设置事件
            this.querySelectorAll('.search-set-key-btn').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const channel = btn.dataset.channel;
                    const input = this.querySelector(`.search-api-key-input[data-channel="${channel}"]`);
                    const apiKey = input?.value?.trim() || '';
                    this._saveSearchChannelApiKey(channel, apiKey);
                });
            });
            this.querySelectorAll('.search-set-default-btn').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const channel = btn.dataset.channel;
                    const type = btn.dataset.type;
                    this._setDefaultSearchChannel(channel, type);
                });
            });
            this.querySelectorAll('.search-toggle-checkbox').forEach((checkbox) => {
                checkbox.addEventListener('change', (e) => {
                    const label = e.target.closest('.search-toggle-label');
                    const type = label?.dataset.type;
                    if (type === 'web') {
                        this._setWebSearchEnabled(e.target.checked);
                    } else if (type === 'academic') {
                        this._setAcademicSearchEnabled(e.target.checked);
                    }
                });
            });
            this.querySelectorAll('[data-bing-lang]').forEach((select) => {
                select.addEventListener('change', (e) => {
                    this._setBingLang(e.target.value);
                });
            });
        }
    }

    _bindDefaultModelSelectEvents() {
        for (const [id, field] of Object.entries(this.getDefaultModelFieldMap())) {
            this.querySelector(`#${id}`)?.addEventListener('change', (e) => {
                this.currentData[field] = e.currentTarget.getAttribute('value');
                this.saveImmediately();
            });
        }
    }

    getDefaultModelFieldMap() {
        return {
            'default-model-select': 'default_model',
            'default-quick-model-select': 'default_quick_model',
            'default-embedding-model-select': 'default_embedding_model',
            'default-vision-model-select': 'default_vision_model'
        };
    }

    // --- 自动保存机制 ---
    scheduleSave() {
        if (this._saveTimeout) clearTimeout(this._saveTimeout);
        this._saveTimeout = setTimeout(() => {
            this.saveCurrentData();
        }, this._saveDelay);
    }

    saveImmediately() {
        if (this._saveTimeout) clearTimeout(this._saveTimeout);
        return this.saveCurrentData();
    }

    async saveCurrentData() {
        if (this._saving) {
            this._pendingSave = true;
            return;
        }
        this._saving = true;
        let sideEffectFailures = [];
        try {
            // 仓库配置由主进程直接写盘：保存整份配置前先对齐一次，
            // 否则这次保存会把刚加/删的仓库冲掉
            await this._syncChannelConfigs();
            const result = await window.settingAPI.saveSettingObjectDetailed(this.currentData);
            const savedData = result.data;
            sideEffectFailures = result.sideEffectFailures;
            if (savedData && typeof savedData === 'object' && typeof savedData.resolved_locale === 'string') {
                this.currentData.resolved_locale = savedData.resolved_locale;
            }
            this.showSaveIndicator();
        } catch (error) {
            window.notificationAPI.sendNotification(
                'error',
                this._t('sp.title'),
                this._t('sp.save.failed'),
                error.message
            );
        } finally {
            this._saving = false;
            if (this._pendingSave) {
                this._pendingSave = false;
                this.scheduleSave();
            }
        }
        // 配置已保存成功，只是部分生效步骤失败（如后台同步）：单独提示，不报「保存失败」。
        // 提示放在 catch 之外，避免提示自身出错被误报成保存失败。
        if (sideEffectFailures.length > 0) {
            notifySettingSideEffectFailures(sideEffectFailures, this._t);
        }
    }

    showSaveIndicator() {
        const indicator = this.querySelector('#save-indicator');
        if (indicator) {
            indicator.classList.remove('opacity-0');
            indicator.classList.add('opacity-100');
            setTimeout(() => {
                indicator.classList.remove('opacity-100');
                indicator.classList.add('opacity-0');
            }, 2000);
        }
    }

    _syncCurrentEnvironFromDom() {
        if (!this.currentData) return;
        const items = Array.from(this.querySelectorAll('.environ-item'));
        if (items.length === 0) return;

        const environ = {};
        this._environEntries = items.map((item) => {
            const key = item.querySelector('.environ-key')?.value || '';
            const value = item.querySelector('.environ-value')?.value || '';
            if (key && value) {
                environ[key] = value;
            }
            return { key, value };
        });
        this.currentData.environ = Object.keys(environ).length > 0 ? environ : {};
    }

    _getExportableSettingData() {
        this._syncCurrentEnvironFromDom();
        const data = { ...(this.currentData || {}) };
        delete data.resolved_locale;
        return data;
    }

    async exportSettingJson() {
        const content = JSON.stringify(this._getExportableSettingData(), null, 2);
        try {
            if (typeof window.showSaveFilePicker === 'function') {
                const handle = await window.showSaveFilePicker({
                    suggestedName: 'setting.json',
                    types: [
                        {
                            description: this._t('renderer.settings.jsonFile'),
                            accept: { 'application/json': ['.json'] }
                        }
                    ]
                });
                const writable = await handle.createWritable();
                await writable.write(content);
                await writable.close();
            } else if (window.fsAPI?.saveFile && window.fsAPI?.writeTextFile) {
                const result = await window.fsAPI.saveFile({
                    defaultPath: 'setting.json',
                    filters: [{ name: this._t('renderer.settings.jsonFile'), extensions: ['json'] }]
                });
                if (!result || result.canceled || !result.filePath) {
                    return;
                }
                await window.fsAPI.writeTextFile(result.filePath, content);
            } else {
                const blob = new Blob([content], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'setting.json';
                a.click();
                URL.revokeObjectURL(url);
            }
            window.notificationAPI.sendNotification(
                'info',
                this._t('renderer.settings.notificationTitle'),
                this._t('renderer.settings.exportSuccess'),
                this._t('renderer.settings.exportJsonSuccess')
            );
        } catch (error) {
            if (error?.name === 'AbortError') return;
            window.notificationAPI.sendNotification(
                'error',
                this._t('renderer.settings.notificationTitle'),
                this._t('renderer.settings.exportFailed'),
                error?.message || String(error)
            );
        }
    }

    async _readSettingJsonFileText() {
        if (typeof window.showOpenFilePicker === 'function') {
            const [fileHandle] = await window.showOpenFilePicker({
                types: [
                    {
                        description: this._t('renderer.settings.jsonFile'),
                        accept: { 'application/json': ['.json'] }
                    }
                ],
                multiple: false
            });
            if (!fileHandle) return null;
            const file = await fileHandle.getFile();
            return file.text();
        }

        return new Promise((resolve, reject) => {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.json,application/json';
            input.addEventListener('change', () => {
                const file = input.files?.[0];
                if (!file) {
                    resolve(null);
                    return;
                }
                file.text().then(resolve).catch(reject);
            });
            input.addEventListener('cancel', () => {
                resolve(null);
            });
            input.click();
        });
    }

    async importSettingJson() {
        try {
            const text = await this._readSettingJsonFileText();
            if (!text) return;

            let jsonData;
            try {
                jsonData = JSON.parse(text);
            } catch (error) {
                window.notificationAPI.sendNotification(
                    'error',
                    this._t('renderer.settings.notificationTitle'),
                    this._t('renderer.settings.importFailed'),
                    this._t('renderer.settings.invalidJson', { message: error?.message || String(error) })
                );
                return;
            }

            const { sideEffectFailures } = await window.settingAPI.saveSettingObjectDetailed(jsonData);
            await this.loadData();
            this.refreshAll();
            window.notificationAPI.sendNotification(
                'info',
                this._t('renderer.settings.notificationTitle'),
                this._t('renderer.settings.importSuccess'),
                this._t('renderer.settings.importJsonSuccess')
            );
            // 导入已落盘，但部分改动没能立即生效：单独告知，避免用户以为导入完全生效
            notifySettingSideEffectFailures(sideEffectFailures, this._t);
        } catch (error) {
            if (error?.name === 'AbortError') return;
            window.notificationAPI.sendNotification(
                'error',
                this._t('renderer.settings.notificationTitle'),
                this._t('renderer.settings.importFailed'),
                error?.message || String(error)
            );
        }
    }

    _bindConfigManagementEvents() {
        this.querySelector('#export-config-json-btn')?.addEventListener('click', () => {
            void this.exportSettingJson();
        });

        this.querySelector('#import-config-json-btn')?.addEventListener('click', () => {
            void this.importSettingJson();
        });

        this.querySelector('#export-config-quickpass-btn')?.addEventListener('click', () => {
            this.showExportQuickPassModal();
        });

        this.querySelector('#import-config-quickpass-btn')?.addEventListener('click', () => {
            this.showImportQuickPassModal();
        });
    }

    _bindScaleEvents() {
        const scaleInput = this.querySelector('#scale-factor-input');
        if (scaleInput) {
            const applyScaleValue = async (val) => {
                const clamped = Math.max(0.5, Math.min(2.0, Math.round(val * 100) / 100));
                if (window.displayAPI?.setScaleFactor) {
                    try {
                        await window.displayAPI.setScaleFactor(clamped);
                    } catch (error) {
                        // 主进程写配置失败（如配置目录只读）：先提示，且不动本地值，
                        // 否则界面显示的缩放与实际生效值不一致
                        window.notificationAPI.sendNotification(
                            'error',
                            this._t('sp.title'),
                            this._t('sp.save.failed'),
                            error.message
                        );
                        this.refreshGeneralSection();
                        return;
                    }
                }
                if (!this.currentData.gui_config) this.currentData.gui_config = {};
                this.currentData.gui_config.scale_factor = clamped;
                this.refreshGeneralSection();
                this.saveImmediately();
            };
            scaleInput.addEventListener('change', async () => {
                await applyScaleValue((parseFloat(scaleInput.value) || 100) / 100);
            });
        }
    }

    // --- 提供方管理 ---
    showProviderTemplateModal() {
        const templates = this.providerTemplates;
        const templateCards = templates
            .map(
                (t, i) => `
            <button class="provider-template-btn od-sp-template-card" data-index="${i}">
                <span class="name">${escapeHtml(t.displayName)}</span>
                <span class="url">${escapeHtml(t.base_url)}</span>
                ${t.provider_type === 'anthropic' || t.provider_type === 'openai-response' ? `<span class="badge">${escapeHtml(providerTypeLabel(t.provider_type, this._t))}</span>` : ''}
            </button>
        `
            )
            .join('');

        this.showModal(`
            <div class="od-confirm-modal-card od-sp-wider">
                <div class="od-confirm-modal-banner info">
                    <div class="od-confirm-modal-icon"><i class="fas fa-layer-group"></i></div>
                    <div class="od-confirm-modal-banner-text">
                        <div class="od-confirm-modal-title">${this._t('sp.providers.template.title')}</div>
                    </div>
                    <button class="od-confirm-modal-close modal-close-btn">${CLOSE_SVG}</button>
                </div>
                <div class="od-confirm-modal-body od-sp-scroll">
                    <div class="od-sp-template-grid">
                        ${templateCards}
                        <button class="provider-custom-btn od-sp-template-custom">
                            <i class="fas fa-plus"></i>
                            <span>${this._t('sp.providers.template.custom')}</span>
                        </button>
                    </div>
                </div>
                <div class="od-confirm-modal-footer">
                    <button class="od-confirm-btn od-confirm-btn-cancel modal-close-btn">${this._t('common.close')}</button>
                </div>
            </div>
        `);

        // 绑定模板选择事件
        this.querySelectorAll('.provider-template-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const index = parseInt(btn.dataset.index);
                const template = templates[index];
                this.closeModal();
                this.showProviderEditModal(-1, template);
            });
        });
        this.querySelector('.provider-custom-btn')?.addEventListener('click', () => {
            this.closeModal();
            this.showProviderEditModal(-1, null);
        });
        this.querySelectorAll('.modal-close-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                this.closeModal();
            });
        });
    }

    showProviderEditModal(index, template = null) {
        const isEdit = index >= 0;
        const provider = isEdit
            ? this.currentData.providers[index]
            : template || {
                  name: '',
                  provider_type: 'openai',
                  base_url: '',
                  api_key: '',
                  no_proxy: false,
                  no_ssl: false
              };
        const providerType = normalizeProviderType(provider.provider_type);
        this._editingProviderIndex = index;

        this.showModal(`
            <div class="od-confirm-modal-card od-sp-wide">
                <div class="od-confirm-modal-banner info">
                    <div class="od-confirm-modal-icon"><i class="fas fa-server"></i></div>
                    <div class="od-confirm-modal-banner-text">
                        <div class="od-confirm-modal-title">${isEdit ? this._t('sp.providers.edit.title.edit') : this._t('sp.providers.edit.title.add')}</div>
                    </div>
                    <button class="od-confirm-modal-close modal-close-btn">${CLOSE_SVG}</button>
                </div>
                <div class="od-confirm-modal-body od-sp-scroll">
                    <div class="od-sp-fg">
                        <label class="od-sp-fl">${this._t('sp.providers.field.name')}</label>
                        <input id="provider-name-input" type="text" value="${escapeHtml(provider.name)}" class="od-sp-fi" placeholder="${this._t('sp.providers.field.name.placeholder')}">
                    </div>
                    <div class="od-sp-fg">
                        <label class="od-sp-fl">${this._t('sp.providers.field.type')}</label>
                        ${renderDropdownSelect({
                            id: 'provider-type-input',
                            label: this._t('sp.providers.field.type'),
                            value: providerType,
                            options: providerTypeOptions(this._t)
                        })}
                    </div>
                    <div class="od-sp-fg">
                        <label class="od-sp-fl">${this._t('sp.providers.field.url')}</label>
                        <input id="provider-url-input" type="text" value="${escapeHtml(provider.base_url)}" class="od-sp-fi" placeholder="https://api.example.com/v1">
                    </div>
                    <div class="od-sp-fg">
                        <label class="od-sp-fl">${this._t('sp.providers.field.key')}</label>
                        <div class="od-sp-key-wrap">
                            <input id="provider-key-input" type="password" value="${escapeHtml(provider.api_key)}" class="od-sp-fi" placeholder="sk-...">
                            <button id="toggle-key-visibility" class="od-sp-key-toggle">
                                <i class="fas fa-eye" style="font-size:12px"></i>
                            </button>
                        </div>
                    </div>
                    <div class="od-sp-fc">
                        <input id="provider-no-proxy-input" type="checkbox" ${provider.no_proxy ? 'checked' : ''}>
                        <label for="provider-no-proxy-input">${this._t('sp.providers.field.noProxy')}</label>
                    </div>
                    <div class="od-sp-fc">
                        <input id="provider-no-ssl-input" type="checkbox" ${provider.no_ssl ? 'checked' : ''}>
                        <label for="provider-no-ssl-input">${this._t('sp.providers.field.noSsl')}</label>
                    </div>
                </div>
                <div class="od-confirm-modal-footer">
                    <button class="od-confirm-btn od-confirm-btn-cancel modal-close-btn">${this._t('sp.providers.cancel')}</button>
                    <button id="save-provider-btn" class="od-confirm-btn od-confirm-btn-primary">${isEdit ? this._t('sp.providers.save') : this._t('sp.providers.addBtn')}</button>
                </div>
            </div>
        `);

        // 绑定事件
        this.querySelectorAll('.modal-close-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                this.closeModal();
            });
        });
        this.querySelector('#toggle-key-visibility')?.addEventListener('click', () => {
            const input = this.querySelector('#provider-key-input');
            const icon = this.querySelector('#toggle-key-visibility i');
            if (input.type === 'password') {
                input.type = 'text';
                icon.classList.remove('fa-eye');
                icon.classList.add('fa-eye-slash');
            } else {
                input.type = 'password';
                icon.classList.remove('fa-eye-slash');
                icon.classList.add('fa-eye');
            }
        });
        this.querySelector('#save-provider-btn')?.addEventListener('click', () => {
            this.saveProvider();
        });
    }

    saveProvider() {
        const name = this.querySelector('#provider-name-input')?.value?.trim();
        const provider_type = normalizeProviderType(this.querySelector('#provider-type-input')?.getAttribute('value'));
        const base_url = this.querySelector('#provider-url-input')?.value?.trim();
        const api_key = this.querySelector('#provider-key-input')?.value || '';
        const no_proxy = this.querySelector('#provider-no-proxy-input')?.checked || false;
        const no_ssl = this.querySelector('#provider-no-ssl-input')?.checked || false;

        this.clearFieldErrors();

        if (!name) {
            this.showFieldError(this.querySelector('#provider-name-input'), this._t('sp.providers.nameRequired'));
            return;
        }

        const duplicateIndex = (this.currentData.providers || []).findIndex(
            (p, i) => p.name === name && i !== this._editingProviderIndex
        );
        if (duplicateIndex !== -1) {
            this.showFieldError(this.querySelector('#provider-name-input'), this._t('sp.providers.nameExists'));
            return;
        }

        const provider = { name, provider_type, base_url, api_key, no_proxy, no_ssl };

        if (this._editingProviderIndex >= 0) {
            const oldName = this.currentData.providers[this._editingProviderIndex]?.name;
            this.currentData.providers[this._editingProviderIndex] = provider;
            if (oldName && oldName !== name && Array.isArray(this.currentData.models)) {
                this.currentData.models = this.currentData.models.map((m) =>
                    m.provider_name === oldName ? { ...m, provider_name: name } : m
                );
                this.refreshModelsSection();
                this.refreshDefaultModelsSection();
            }
        } else {
            if (!this.currentData.providers) this.currentData.providers = [];
            this.currentData.providers.push(provider);
        }

        this.closeModal();
        this.refreshProvidersSection();
        this.scheduleSave();
    }

    deleteProvider(index) {
        const provider = this.currentData.providers[index];
        const modelsUsingProvider = this.currentData.models?.filter((m) => m.provider_name === provider.name) || [];

        const modelCount = modelsUsingProvider.length;
        const message =
            modelCount > 0
                ? this._t('sp.providers.delete.confirmWithModels', { name: provider.name, count: modelCount })
                : this._t('sp.providers.delete.confirm', { name: provider.name });

        this.showModal(`
            <div class="od-confirm-modal-card">
                <div class="od-confirm-modal-banner ${modelCount > 0 ? 'warn' : 'danger'}">
                    <div class="od-confirm-modal-icon"><i class="fas ${modelCount > 0 ? 'fa-triangle-exclamation' : 'fa-trash-can'}"></i></div>
                    <div class="od-confirm-modal-banner-text">
                        <div class="od-confirm-modal-title">${this._t('sp.providers.delete.title')}</div>
                    </div>
                    <button class="od-confirm-modal-close modal-close-btn">${CLOSE_SVG}</button>
                </div>
                <div class="od-confirm-modal-body">
                    <div>${message}</div>
                    ${
                        modelCount > 0
                            ? `
                    <div style="margin-top:10px;font-size:11px;color:var(--mc-ink4);background:var(--mc-bg);border-radius:8px;padding:8px 10px;">
                        ${modelsUsingProvider.map((m) => `<div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">· ${escapeHtml(m.alias || m.model_name)}</div>`).join('')}
                    </div>`
                            : ''
                    }
                </div>
                <div class="od-confirm-modal-footer">
                    <button class="od-confirm-btn od-confirm-btn-cancel modal-close-btn">${this._t('sp.providers.delete.cancel')}</button>
                    <button id="confirm-delete-provider-btn" class="od-confirm-btn od-confirm-btn-danger">${this._t('sp.providers.delete.confirmBtn')}</button>
                </div>
            </div>
        `);

        this.querySelectorAll('.modal-close-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                this.closeModal();
            });
        });
        this.querySelector('#confirm-delete-provider-btn')?.addEventListener('click', () => {
            if (modelCount > 0) {
                this.currentData.models = this.currentData.models.filter((m) => m.provider_name !== provider.name);
                this.refreshModelsSection();
                this.refreshDefaultModelsSection();
            }
            this.currentData.providers.splice(index, 1);
            this.closeModal();
            this.refreshProvidersSection();
            this.scheduleSave();
        });
    }

    refreshProvidersSection() {
        // #tab-models 内第一个 section 是条件渲染的软件更新区块，不能按索引定位
        const providersSection = this.querySelector('#providers-section');
        if (!providersSection) return;
        providersSection.outerHTML = this.renderProvidersSection();
        // 重新绑定事件
        this.querySelector('#add-provider-btn')?.addEventListener('click', () => {
            this.showProviderTemplateModal();
        });
        this._bindProviderActions();
    }

    _bindProviderActions() {
        this.querySelectorAll('.edit-provider-btn').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                const index = parseInt(e.currentTarget.dataset.index);
                this.showProviderEditModal(index);
            });
        });
        this.querySelectorAll('.delete-provider-btn').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                const index = parseInt(e.currentTarget.dataset.index);
                this.deleteProvider(index);
            });
        });
        this.querySelectorAll('.model-auth-login-btn').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                const index = parseInt(e.currentTarget.dataset.index);
                void this.showModelAuthLoginModal(index);
            });
        });
        this.querySelectorAll('.model-auth-logout-btn').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                const index = parseInt(e.currentTarget.dataset.index);
                void this.logoutModelAuthProvider(index);
            });
        });
    }

    // --- OAuth 模型账号 ---
    async _refreshModelAuthProviders() {
        try {
            this.modelAuthProviders = await window.settingAPI.listModelAuthProviders();
            const fresh = await window.settingAPI.loadSettingObject();
            if (this.currentData && fresh && typeof fresh === 'object') {
                // 只合并 OAuth 同步会改动的字段，避免冲掉其它 Tab 里尚未保存的输入。
                this.currentData.providers = fresh.providers;
                this.currentData.models = fresh.models;
                for (const field of [
                    'default_model',
                    'default_quick_model',
                    'default_embedding_model',
                    'default_reranker_model',
                    'default_intent_parsing_model',
                    'default_vision_model'
                ]) {
                    this.currentData[field] = fresh[field];
                }
            } else {
                this.currentData = fresh;
            }
            this._t = createRendererTranslator(this.currentData);
        } catch (error) {
            console.warn('Failed to refresh model auth providers:', error);
        }
        this.refreshProvidersSection();
        this.refreshModelsSection();
        this.refreshDefaultModelsSection();
    }

    _findModelAuthProvider(index) {
        const provider = this.currentData?.providers?.[index];
        if (!provider?.auth_provider) return null;
        return {
            provider,
            auth: this.modelAuthProviders.find((candidate) => candidate.id === provider.auth_provider) || null
        };
    }

    async showModelAuthLoginModal(index) {
        const found = this._findModelAuthProvider(index);
        if (!found?.auth?.commercial || found.auth.methods.length === 0) return;
        const { provider, auth } = found;
        if (auth.methods.length > 1) {
            this.showModelAuthMethodPicker(provider, auth);
            return;
        }
        await this._startModelAuthFlow(provider, auth, auth.methods[0]);
    }

    showModelAuthMethodPicker(provider, auth) {
        this.showModal(`
            <div class="od-confirm-modal-card od-sp-wide">
                <div class="od-confirm-modal-banner info">
                    <div class="od-confirm-modal-icon"><i class="fas fa-right-to-bracket"></i></div>
                    <div class="od-confirm-modal-banner-text">
                        <div class="od-confirm-modal-title">${escapeHtml(this._t('sp.providers.oauth.loginTitle', { name: auth.displayName }))}</div>
                    </div>
                    <button class="od-confirm-modal-close modal-close-btn">${CLOSE_SVG}</button>
                </div>
                <div class="od-confirm-modal-body od-sp-scroll">
                    <div class="od-sp-template-grid">
                        ${auth.methods
                            .map(
                                (method, methodIndex) => `
                            <button class="model-auth-method-btn od-sp-template-card" data-method-index="${methodIndex}">
                                <span class="name">${escapeHtml(method.displayName)}</span>
                                <span class="url">${escapeHtml(method.type)}</span>
                            </button>`
                            )
                            .join('')}
                    </div>
                </div>
                <div class="od-confirm-modal-footer">
                    <button class="od-confirm-btn od-confirm-btn-cancel modal-close-btn">${this._t('common.cancel')}</button>
                </div>
            </div>
        `);
        this.querySelectorAll('.model-auth-method-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const method = auth.methods[Number(btn.dataset.methodIndex)];
                this.closeModal();
                if (method) void this._startModelAuthFlow(provider, auth, method);
            });
        });
        this.querySelectorAll('.modal-close-btn').forEach((btn) => {
            btn.addEventListener('click', () => this.closeModal());
        });
    }

    async _startModelAuthFlow(provider, auth, method) {
        this._modelAuthCopiedCode = null;
        this._modelAuthCopyPendingCode = null;
        this._modelAuthRenderedStateKey = null;
        try {
            const started = await window.settingAPI.startModelAuthLogin(auth.id, method.id);
            this._modelAuthFlowId = started.flowId;
            this._renderModelAuthFlowModal(auth, started.state);
            this._scheduleModelAuthPoll(auth);
        } catch (error) {
            this.showModal(`
                <div class="od-confirm-modal-card">
                    <div class="od-confirm-modal-banner danger">
                        <div class="od-confirm-modal-icon"><i class="fas fa-triangle-exclamation"></i></div>
                        <div class="od-confirm-modal-banner-text">
                            <div class="od-confirm-modal-title">${this._t('sp.providers.oauth.loginTitle', { name: auth.displayName })}</div>
                        </div>
                    </div>
                    <div class="od-confirm-modal-body">
                        <div>${escapeHtml(this._t('sp.providers.oauth.failed', { error: error?.message || String(error) }))}</div>
                    </div>
                    <div class="od-confirm-modal-footer">
                        <button class="od-confirm-btn od-confirm-btn-cancel modal-close-btn">${this._t('common.close')}</button>
                    </div>
                </div>
            `);
            this.querySelectorAll('.modal-close-btn').forEach((btn) => {
                btn.addEventListener('click', () => this.closeModal());
            });
        }
    }

    _modelAuthStateKey(state) {
        switch (state?.status) {
            case 'device-code':
                return `device-code:${state.code}:${state.verificationUrl}`;
            case 'opening-browser':
                return `opening-browser:${state.url}`;
            case 'completed': {
                const account = state.account || {};
                return `completed:${account.id || ''}:${account.username || ''}:${account.displayName || ''}`;
            }
            case 'failed':
                return `failed:${state.errorCode || ''}`;
            case 'waiting':
                return 'waiting';
            default:
                return String(state?.status || 'unknown');
        }
    }

    _renderModelAuthFlowModal(auth, state) {
        const stateKey = this._modelAuthStateKey(state);
        // 轮询每秒都会回到同一个 waiting/device-code 状态；复用已有弹窗，避免整页重建闪烁。
        if (this._modalOverlay && this._modelAuthRenderedStateKey === stateKey) {
            void this._autoCopyModelAuthDeviceCode(state);
            return;
        }
        this._modelAuthRenderedStateKey = stateKey;

        const statusHtml = (() => {
            switch (state.status) {
                case 'device-code': {
                    const copied = this._modelAuthCopiedCode === String(state.code || '').trim();
                    return `
                        <p class="sp-section-desc">${this._t('sp.providers.oauth.deviceCodeHint')}</p>
                        <div class="model-auth-device-code-box">
                            <code class="model-auth-device-code-value">${escapeHtml(state.code)}</code>
                            <button type="button" class="model-auth-copy-code${copied ? ' is-copied' : ''}" data-device-code="${escapeHtml(state.code)}">${this._t(copied ? 'sp.providers.oauth.deviceCodeCopied' : 'sp.providers.oauth.copyCode')}</button>
                        </div>
                        <div class="model-auth-verification-row">
                            <span class="model-auth-verification-url">${escapeHtml(state.verificationUrl)}</span>
                            <button type="button" class="od-confirm-btn od-confirm-btn-cancel model-auth-open-url" data-url="${escapeHtml(state.verificationUrl)}">${this._t('sp.providers.oauth.openUrl')}</button>
                        </div>
                    `;
                }
                case 'opening-browser':
                    return `<p class="sp-section-desc">${this._t('sp.providers.oauth.browserHint')}</p>
                        <p style="word-break:break-all;font-size:12px">${escapeHtml(state.url)}</p>`;
                case 'waiting':
                    return `<p class="sp-section-desc">${this._t('sp.providers.oauth.waiting')}</p>`;
                case 'completed': {
                    const account =
                        state.account?.displayName ||
                        state.account?.username ||
                        state.account?.email ||
                        auth.displayName ||
                        auth.id ||
                        '';
                    return `<p class="sp-section-desc">${this._t('sp.providers.oauth.loggedIn', { account })}</p>`;
                }
                case 'failed':
                    return `<p class="sp-section-desc">${escapeHtml(this._modelAuthErrorMessage(state))}</p>`;
                default:
                    return `<p class="sp-section-desc">${this._t('sp.providers.oauth.waiting')}</p>`;
            }
        })();

        this.showModal(`
            <div class="od-confirm-modal-card od-sp-wide">
                <div class="od-confirm-modal-banner info">
                    <div class="od-confirm-modal-icon"><i class="fas fa-right-to-bracket"></i></div>
                    <div class="od-confirm-modal-banner-text">
                        <div class="od-confirm-modal-title">${escapeHtml(this._t('sp.providers.oauth.loginTitle', { name: auth.displayName }))}</div>
                    </div>
                </div>
                <div class="od-confirm-modal-body od-sp-scroll">${statusHtml}</div>
                <div class="od-confirm-modal-footer">
                    <button class="od-confirm-btn od-confirm-btn-primary model-auth-close-btn">${this._t('common.close')}</button>
                </div>
            </div>
        `);
        this.querySelector('.model-auth-copy-code')?.addEventListener('click', () => {
            if (state.status === 'device-code') {
                void this._copyModelAuthDeviceCode(state.code, { force: true });
            }
        });
        this.querySelector('.model-auth-open-url')?.addEventListener('click', (event) => {
            const url = event.currentTarget?.dataset?.url;
            if (url) void window.settingAPI.openExternal(url).catch(() => undefined);
        });
        this.querySelector('.model-auth-close-btn')?.addEventListener('click', () => {
            void this._cancelModelAuthFlow();
        });
        void this._autoCopyModelAuthDeviceCode(state);
    }

    /**
     * 设备码出现时自动写入剪贴板。只按设备码去重，轮询重渲染不会反复覆盖剪贴板；
     * 复制成功后在设备码旁显示「已复制」，不额外弹窗。
     */
    async _autoCopyModelAuthDeviceCode(state) {
        if (state?.status !== 'device-code') return;
        const code = String(state.code || '').trim();
        if (!code || this._modelAuthCopiedCode === code || this._modelAuthCopyPendingCode === code) return;
        await this._copyModelAuthDeviceCode(code);
    }

    async _copyModelAuthDeviceCode(code, { force = false } = {}) {
        const text = String(code || '').trim();
        if (!text) return;
        if (!force && this._modelAuthCopiedCode === text) {
            this._showModelAuthCopied(text);
            return;
        }
        if (this._modelAuthCopyPendingCode === text) return;

        this._modelAuthCopyPendingCode = text;
        const copied = await this._writeClipboardText(text);
        if (this._modelAuthCopyPendingCode === text) this._modelAuthCopyPendingCode = null;
        if (!copied) return;

        this._modelAuthCopiedCode = text;
        this._showModelAuthCopied(text);
    }

    async _writeClipboardText(text) {
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(text);
                return true;
            }
        } catch {
            // navigator.clipboard 可能因权限或非用户手势失败，继续走 preload 桥
        }
        try {
            window.dispatchEvent(new CustomEvent('od-clipboard-write', { detail: { text } }));
            return true;
        } catch {
            return false;
        }
    }

    _showModelAuthCopied(code) {
        const button = Array.from(this.querySelectorAll('.model-auth-copy-code')).find(
            (node) => node.getAttribute('data-device-code') === code
        );
        if (!button) return;
        button.textContent = this._t('sp.providers.oauth.deviceCodeCopied');
        button.classList.add('is-copied');
    }

    _modelAuthErrorMessage(state) {
        return this._t('sp.providers.oauth.failed', { error: state?.errorCode || '' });
    }

    _scheduleModelAuthPoll(auth) {
        if (this._modelAuthPollTimer) clearTimeout(this._modelAuthPollTimer);
        const flowId = this._modelAuthFlowId;
        if (!flowId) return;
        this._modelAuthPollTimer = setTimeout(async () => {
            this._modelAuthPollTimer = null;
            if (this._modelAuthFlowId !== flowId) return;
            try {
                const state = await window.settingAPI.pollModelAuthLogin(flowId);
                if (this._modelAuthFlowId !== flowId) return;
                this._renderModelAuthFlowModal(auth, state);
                if (state.status === 'completed' || state.status === 'failed') {
                    this._modelAuthFlowId = null;
                    void this._refreshModelAuthProviders();
                    return;
                }
                this._scheduleModelAuthPoll(auth);
            } catch (error) {
                this._modelAuthFlowId = null;
                this._renderModelAuthFlowModal(auth, {
                    status: 'failed',
                    errorCode: error?.message || String(error)
                });
                void this._refreshModelAuthProviders();
            }
        }, 1000);
    }

    async _cancelModelAuthFlow() {
        const flowId = this._modelAuthFlowId;
        this._modelAuthFlowId = null;
        this._modelAuthRenderedStateKey = null;
        if (this._modelAuthPollTimer) {
            clearTimeout(this._modelAuthPollTimer);
            this._modelAuthPollTimer = null;
        }
        this.closeModal();
        if (flowId) {
            try {
                await window.settingAPI.cancelModelAuthLogin(flowId);
            } catch {
                // 取消失败不阻塞界面关闭
            }
        }
    }

    async logoutModelAuthProvider(index) {
        const found = this._findModelAuthProvider(index);
        if (!found?.auth?.commercial) return;
        try {
            await window.settingAPI.logoutModelAuthProvider(found.auth.id);
        } catch (error) {
            console.warn('Failed to logout model auth provider:', error);
        }
        await this._refreshModelAuthProviders();
    }

    // --- 模型管理 ---
    showModelEditModal(index) {
        const isEdit = index >= 0;
        const model = isEdit
            ? { ...this.currentData.models[index] }
            : {
                  alias: '',
                  provider_name: '',
                  model_name: '',
                  model_type: 'chat',
                  reasoning_effort: '',
                  context_length: undefined,
                  max_output_tokens: undefined,
                  timeout: undefined,
                  custom_headers: undefined
              };
        model.model_type = this.normalizeModelType(model.model_type);
        this._editingModelIndex = index;

        const providers = this.currentData?.providers || [];
        const providerOptions = providers.map((provider) => ({ value: provider.name, label: provider.name }));

        // 将 custom_headers 转换为 JSON 字符串用于编辑
        // 将 custom_headers 转换为键值对数组
        const headersArray = model.custom_headers
            ? Object.entries(model.custom_headers).map(([k, v]) => ({ key: k, value: v }))
            : [];
        this._customHeaders = headersArray;

        // 生成 headers 列表的 HTML
        const renderHeadersList = () => {
            const items = this._customHeaders
                .map(
                    (h, i) => `
	                <div class="header-item od-sp-header-item" data-index="${i}">
	                    <input type="text" class="header-key od-sp-fi" value="${escapeHtml(h.key)}" placeholder="${escapeHtml(this._t('config.model.header.key'))}">
	                    <input type="text" class="header-value od-sp-fi" value="${escapeHtml(h.value)}" placeholder="${escapeHtml(this._t('config.model.header.value'))}">
	                    <button class="remove-header-btn od-sp-header-remove" data-index="${i}">
	                        <i class="fas fa-times"></i>
	                    </button>
	                </div>
	            `
                )
                .join('');
            return items || `<p class="od-sp-empty-hint">${escapeHtml(this._t('config.model.header.empty_list'))}</p>`;
        };

        this.showModal(`
            <div class="od-confirm-modal-card od-sp-wide">
                <div class="od-confirm-modal-banner info">
                    <div class="od-confirm-modal-icon"><i class="fas fa-microchip"></i></div>
                    <div class="od-confirm-modal-banner-text">
                        <div class="od-confirm-modal-title">${escapeHtml(this._t(isEdit ? 'config.model.edit.title.edit' : 'config.model.edit.title.add'))}</div>
                    </div>
                    <button class="od-confirm-modal-close modal-close-btn">${CLOSE_SVG}</button>
                </div>
                <div class="od-confirm-modal-body od-sp-scroll">
                    <div class="od-sp-fg">
                        <label class="od-sp-fl">${escapeHtml(this._t('config.model.field.alias'))}</label>
                        <input id="model-alias-input" type="text" value="${escapeHtml(model.alias)}" class="od-sp-fi" placeholder="${escapeHtml(this._t('config.model.field.alias.placeholder'))}">
                    </div>
                    <div class="od-sp-fg">
                        <label class="od-sp-fl">${escapeHtml(this._t('config.model.field.provider'))}</label>
                        ${renderDropdownSelect({
                            id: 'model-provider-input',
                            label: this._t('config.model.field.provider'),
                            value: model.provider_name || '',
                            options: [
                                { value: '', label: this._t('config.model.field.provider.placeholder') },
                                ...providerOptions
                            ]
                        })}
                    </div>
                    <div class="od-sp-fg">
                        <label class="od-sp-fl">${this._t('config.model.field.model_type')}</label>
                        ${renderDropdownSelect({
                            id: 'model-type-input',
                            label: this._t('config.model.field.model_type'),
                            value: model.model_type === 'embedding' ? 'embedding' : 'chat',
                            options: [
                                { value: 'chat', label: this._t('config.model.type.chat') },
                                { value: 'embedding', label: this._t('config.model.type.embedding') }
                            ]
                        })}
                    </div>
                    <div class="od-sp-fg">
                        <label class="od-sp-fl" id="model-name-label" for="model-name-input">${escapeHtml(this._t('config.model.field.model_name'))}</label>
                        <div class="od-dropdown" id="model-name-combo">
                            <input id="model-name-input" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="model-name-suggestions" class="od-dropdown-control" disabled autocomplete="off" aria-describedby="model-name-error" aria-labelledby="model-name-label">
                            <button id="model-name-input-toggle" class="od-dropdown-toggle" type="button" tabindex="-1" popovertarget="model-name-suggestions" disabled aria-label="${escapeHtml(this._t('config.model.discovery.showSuggestions'))}"><span class="od-dropdown-chevron" aria-hidden="true"></span></button>
                            <div id="model-name-suggestions" class="od-dropdown-panel" role="listbox" aria-labelledby="model-name-label" hidden></div>
                            <span id="model-name-loading" class="od-dropdown-loading" hidden role="status"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i></span>
                        </div>
                        <p id="model-name-error" class="od-sp-model-error" role="alert" hidden></p>
                    </div>
                    <div class="chat-model-field od-sp-fg">
                        <label class="od-sp-fl">${escapeHtml(this._t('config.model.field.reasoning_effort'))}</label>
                        ${renderDropdownSelect({
                            id: 'model-effort-input',
                            label: this._t('config.model.field.reasoning_effort'),
                            value: model.reasoning_effort || '',
                            options: this.buildEffortOptions([model.reasoning_effort || '']),
                            disabled: true
                        })}
                    </div>
                    <div class="chat-model-field od-sp-fg">
                        <label class="od-sp-fl">${escapeHtml(this._t('config.model.field.context_length'))}</label>
                        <input id="model-context-length-input" type="text" inputmode="numeric" pattern="[0-9]+[kK]?" value="${model.context_length || ''}" class="od-sp-fi" placeholder="${escapeHtml(this._t('config.model.field.context_length.placeholder'))}">
                    </div>
                    <div class="chat-model-field od-sp-fg">
                        <label class="od-sp-fl">${escapeHtml(this._t('config.model.field.max_output_tokens'))}</label>
                        <input id="model-max-output-tokens-input" type="text" inputmode="numeric" pattern="[0-9]+[kK]?" value="${model.max_output_tokens || ''}" class="od-sp-fi" placeholder="${escapeHtml(this._t('config.model.field.max_output_tokens.placeholder'))}">
                    </div>
                    <div class="od-sp-fg">
                        <label class="od-sp-fl">${escapeHtml(this._t('config.model.field.timeout'))}</label>
                        <input id="model-timeout-input" type="text" inputmode="numeric" pattern="[0-9]+" value="${model.timeout || ''}" class="od-sp-fi" placeholder="${escapeHtml(this._t('config.model.field.timeout.placeholder'))}">
                        <p class="od-sp-hint">${escapeHtml(this._t('config.model.field.timeout_hint'))}</p>
                    </div>
                    <div class="chat-model-field od-sp-fg">
                        <label class="od-sp-fl">${escapeHtml(this._t('config.model.field.vision'))}</label>
                        ${renderDropdownSelect({
                            id: 'model-vision-input',
                            label: this._t('config.model.field.vision'),
                            value: model.vision === undefined ? '' : String(model.vision),
                            options: [
                                { value: '', label: this._t('config.model.vision.auto') },
                                { value: 'true', label: this._t('config.model.vision.supported') },
                                { value: 'false', label: this._t('config.model.vision.unsupported') }
                            ]
                        })}
                    </div>
                    <div class="chat-model-field od-sp-fc">
                        <input id="model-auto-parse-think-input" type="checkbox" ${model.auto_parse_think_tags ? 'checked' : ''}>
                        <label for="model-auto-parse-think-input">${escapeHtml(this._t('config.model.field.auto_parse_think_tags'))}</label>
                    </div>
                    <div class="od-sp-fg">
                        <label class="od-sp-fl">${escapeHtml(this._t('config.model.field.custom_headers'))}</label>
                        <div id="headers-list">
                            ${renderHeadersList()}
                        </div>
                        <button id="add-header-btn" class="od-sp-add-header">
                            <i class="fas fa-plus" style="margin-right:6px"></i>${escapeHtml(this._t('config.model.header.add_title'))}
                        </button>
                        <p class="od-sp-hint">${escapeHtml(this._t('config.model.field.custom_headers_hint'))}</p>
                    </div>
                </div>
                <div id="model-verify-result" class="hidden"></div>
                <div class="od-confirm-modal-footer">
                    <button class="od-confirm-btn od-confirm-btn-cancel modal-close-btn">${escapeHtml(this._t('common.cancel'))}</button>
                    <button id="save-model-without-verify-btn" class="od-confirm-btn od-confirm-btn-cancel"><i class="fas fa-save" style="margin-right:6px"></i>${escapeHtml(this._t('config.model.action.save_without_verify'))}</button>
                    <button id="save-model-btn" class="od-confirm-btn od-confirm-btn-primary"><i class="fas fa-check-double" style="margin-right:6px"></i>${this._t(isEdit ? 'config.model.verify.save' : 'config.model.verify.add')}</button>
                </div>
            </div>
        `);

        // Headers 列表操作
        const syncHeadersFromDom = () => {
            this.querySelectorAll('.header-item').forEach((item) => {
                const idx = parseInt(item.dataset.index);
                if (!isNaN(idx) && idx >= 0 && idx < this._customHeaders.length) {
                    this._customHeaders[idx].key = item.querySelector('.header-key')?.value || '';
                    this._customHeaders[idx].value = item.querySelector('.header-value')?.value || '';
                }
            });
        };

        const refreshHeadersList = () => {
            syncHeadersFromDom();
            const container = this.querySelector('#headers-list');
            if (container) {
                container.innerHTML = renderHeadersList();
                bindHeaderItemEvents();
            }
        };

        const bindHeaderItemEvents = () => {
            this.querySelectorAll('.remove-header-btn').forEach((btn) => {
                btn.addEventListener('click', (e) => {
                    const idx = parseInt(e.currentTarget.dataset.index);
                    this._customHeaders.splice(idx, 1);
                    refreshHeadersList();
                });
            });
        };

        this.querySelector('#add-header-btn')?.addEventListener('click', () => {
            this._customHeaders.push({ key: '', value: '' });
            refreshHeadersList();
        });

        bindHeaderItemEvents();

        this.querySelectorAll('.modal-close-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                this.closeModal();
            });
        });
        this.querySelector('#save-model-btn')?.addEventListener('click', () => {
            this.verifyAndSaveModel();
        });
        this.querySelector('#save-model-without-verify-btn')?.addEventListener('click', () => {
            this.saveModel();
        });

        // 模型选择：提供方确定后加载列表。
        const nameInput = this.querySelector('#model-name-input');
        const providerSelect = this.querySelector('#model-provider-input');
        const modelTypeSelect = this.querySelector('#model-type-input');
        const refreshModelEffort = () =>
            this.refreshEffortOptions(
                nameInput?.value,
                providerSelect.getAttribute('value'),
                this.querySelector('#model-effort-input')
            );

        // 模型名变化时，实时估算上下文大小并更新 placeholder
        const contextLengthInput = this.querySelector('#model-context-length-input');
        const updateContextPlaceholder = async (modelName) => {
            if (!contextLengthInput) return;
            const trimmed = (modelName || '').trim();
            if (!trimmed) {
                contextLengthInput.placeholder = this._t('config.model.field.context_length.placeholder');
                return;
            }
            try {
                const size = await window.settingAPI.estimateContextSize(trimmed);
                if (size > 0) {
                    const k = Math.round(size / 1000);
                    contextLengthInput.placeholder = this._t('sp.model.contextPlaceholder', { k });
                } else {
                    contextLengthInput.placeholder = this._t('sp.model.contextFallback');
                }
            } catch {
                contextLengthInput.placeholder = this._t('config.model.field.context_length.placeholder');
            }
        };

        // 模型名变化时，实时估算最大补全长度并更新 placeholder
        const maxOutputTokensInput = this.querySelector('#model-max-output-tokens-input');
        const updateMaxOutputTokensPlaceholder = async (modelName) => {
            if (!maxOutputTokensInput) return;
            const trimmed = (modelName || '').trim();
            if (!trimmed) {
                maxOutputTokensInput.placeholder = this._t('config.model.field.max_output_tokens.placeholder');
                return;
            }
            try {
                const tokens = await window.settingAPI.estimateMaxOutputTokens(trimmed);
                if (tokens > 0) {
                    const k = Math.round(tokens / 1000);
                    maxOutputTokensInput.placeholder = this._t('sp.model.maxOutputPlaceholder', { k });
                } else {
                    maxOutputTokensInput.placeholder = this._t('sp.model.maxOutputFallback');
                }
            } catch {
                maxOutputTokensInput.placeholder = this._t('config.model.field.max_output_tokens.placeholder');
            }
        };
        nameInput?.addEventListener('change', () => {
            updateContextPlaceholder(nameInput.value);
            updateMaxOutputTokensPlaceholder(nameInput.value);
            refreshModelEffort();
        });
        const syncModelTypeFields = () => {
            const isEmbedding = modelTypeSelect?.getAttribute('value') === 'embedding';
            this.querySelectorAll('.chat-model-field').forEach((field) => {
                field.classList.toggle('hidden', isEmbedding);
            });
            const saveBtn = this.querySelector('#save-model-btn');
            if (saveBtn) {
                saveBtn.innerHTML = isEmbedding
                    ? `<i class="fas fa-check-double mr-2"></i>${this._t(isEdit ? 'config.model.verify.embedding.save' : 'config.model.verify.embedding.add')}`
                    : `<i class="fas fa-check-double mr-2"></i>${this._t(isEdit ? 'config.model.verify.save' : 'config.model.verify.add')}`;
            }
        };
        modelTypeSelect?.addEventListener('change', syncModelTypeFields);
        syncModelTypeFields();

        const modelSelect = createModelSelect({
            input: nameInput,
            suggestions: this.querySelector('#model-name-suggestions'),
            toggle: this.querySelector('#model-name-input-toggle'),
            loading: this.querySelector('#model-name-loading'),
            error: this.querySelector('#model-name-error'),
            t: (key, params) => this._t(key, params)
        });
        modelSelect.reset('config.model.discovery.providerFirst');
        const fetchModelsForProvider = (providerName, selected = '') => {
            const provider = this.currentData?.providers?.find((p) => p.name === providerName);
            modelSelect.reset(provider ? 'config.model.discovery.select' : 'config.model.discovery.providerFirst');
            nameInput.value = selected;
            nameInput.disabled = !provider;
            if (!provider) return;
            void modelSelect.load(() =>
                window.settingAPI.fetchProviderModels({
                    base_url: provider.base_url,
                    api_key: provider.api_key || '',
                    provider_type: normalizeProviderType(provider.provider_type),
                    no_proxy: !!provider.no_proxy,
                    no_ssl: !!provider.no_ssl
                })
            );
        };
        providerSelect.addEventListener('change', () => {
            fetchModelsForProvider(providerSelect.getAttribute('value'));
            updateContextPlaceholder('');
            updateMaxOutputTokensPlaceholder('');
            refreshModelEffort();
        });

        // 初始加载时立即估算，保留已保存的模型名称；切换提供方时不能沿用旧提供方的名称。
        if (providerSelect.getAttribute('value')) {
            fetchModelsForProvider(providerSelect.getAttribute('value'), model.model_name);
            updateContextPlaceholder(model.model_name);
            updateMaxOutputTokensPlaceholder(model.model_name);
            refreshModelEffort();
        }
    }

    async verifyAndSaveModel() {
        const alias = this.querySelector('#model-alias-input')?.value?.trim();
        const provider_name = this.querySelector('#model-provider-input')?.getAttribute('value') || '';
        const model_name = this.querySelector('#model-name-input')?.value?.trim();
        const model_type = this.normalizeModelType(
            this.querySelector('#model-type-input')?.getAttribute('value') || 'chat'
        );
        const resultDiv = this.querySelector('#model-verify-result');
        const saveBtn = this.querySelector('#save-model-btn');

        this.clearFieldErrors();

        if (!alias) {
            this.showFieldError(
                this.querySelector('#model-alias-input'),
                this._t('config.model.validation.alias_required')
            );
            return;
        }
        if (!provider_name) {
            this.showFieldError(
                this.querySelector('#model-provider-input'),
                this._t('config.model.validation.provider_required')
            );
            return;
        }
        if (!model_name) {
            this.showFieldError(
                this.querySelector('#model-name-input'),
                this._t('config.model.validation.model_name_required')
            );
            return;
        }

        // 提前检查别名是否重复，避免验证通过后才发现无法保存
        const existingIdx = this.currentData.models?.findIndex((m) => m.alias === alias);
        if (existingIdx !== undefined && existingIdx !== -1 && existingIdx !== this._editingModelIndex) {
            this.showFieldError(
                this.querySelector('#model-alias-input'),
                this._t('config.model.validation.alias_exists')
            );
            return;
        }

        // 从键值对列表收集自定义 headers
        const headersItems = this.querySelectorAll('.header-item');
        const custom_headers = {};
        for (const item of headersItems) {
            const key = item.querySelector('.header-key')?.value?.trim();
            const value = item.querySelector('.header-value')?.value?.trim();
            if (key && value) {
                custom_headers[key] = value;
            }
        }
        this._parsedCustomHeaders = Object.keys(custom_headers).length > 0 ? custom_headers : undefined;

        const provider = this.currentData?.providers?.find((p) => p.name === provider_name);
        if (!provider) {
            this.showFieldError(
                this.querySelector('#model-provider-input'),
                this._t('config.model.validation.provider_not_found')
            );
            return;
        }

        const origText = saveBtn.innerHTML;
        saveBtn.disabled = true;
        saveBtn.innerHTML = `<i class="fas fa-spinner fa-spin mr-2"></i>${escapeHtml(
            this._t(
                model_type === 'embedding' ? 'config.model.verify.status.embedding' : 'config.model.verify.status.chat'
            )
        )}`;
        if (resultDiv) {
            resultDiv.classList.remove('hidden');
            resultDiv.className = 'od-sp-verify-result od-sp-verify-info';
            resultDiv.innerHTML =
                model_type === 'embedding'
                    ? `<i class="fas fa-info-circle mr-2"></i>${this._t('config.model.verify.status.embedding')}`
                    : `<i class="fas fa-info-circle mr-2"></i>${this._t('config.model.verify.status.chat')}`;
        }

        try {
            await window.settingAPI.verifyModel({
                base_url: provider.base_url,
                api_key: provider.api_key,
                provider_type: normalizeProviderType(provider.provider_type),
                model_name: model_name,
                model_type,
                custom_headers: this._parsedCustomHeaders,
                no_proxy: !!provider.no_proxy,
                no_ssl: !!provider.no_ssl
            });
            if (resultDiv) {
                resultDiv.className = 'od-sp-verify-result od-sp-verify-success';
                resultDiv.innerHTML = `<i class="fas fa-check-circle mr-2"></i>${escapeHtml(this._t('config.model.verify.status.saving'))}`;
            }
            await this.saveModel();
        } catch (error) {
            if (resultDiv) {
                resultDiv.className = 'od-sp-verify-result od-sp-verify-error';
                resultDiv.innerHTML = `<i class="fas fa-times-circle mr-2"></i>${escapeHtml(
                    this._t('config.model.verify.failed', { message: error.message || '' })
                )}`;
            }
        } finally {
            saveBtn.disabled = false;
            saveBtn.innerHTML = origText;
        }
    }

    async saveModel() {
        const alias = this.querySelector('#model-alias-input')?.value?.trim();
        const provider_name = this.querySelector('#model-provider-input')?.getAttribute('value') || '';
        const model_name = this.querySelector('#model-name-input')?.value?.trim();
        const model_type = this.normalizeModelType(
            this.querySelector('#model-type-input')?.getAttribute('value') || 'chat'
        );
        const reasoning_effort = this.querySelector('#model-effort-input')?.getAttribute('value') || '';
        const contextLengthRaw = this.querySelector('#model-context-length-input')?.value?.trim();
        const contextLengthNum = parseTokenCount(contextLengthRaw);
        const maxOutputTokensRaw = this.querySelector('#model-max-output-tokens-input')?.value?.trim();
        const maxOutputTokensNum = parseTokenCount(maxOutputTokensRaw);
        const timeoutRaw = this.querySelector('#model-timeout-input')?.value?.trim();
        const timeoutNum = parseTimeoutSeconds(timeoutRaw);
        const visionRaw = this.querySelector('#model-vision-input')?.getAttribute('value');
        const vision = visionRaw === 'true' ? true : visionRaw === 'false' ? false : undefined;
        const auto_parse_think_tags = this.querySelector('#model-auto-parse-think-input')?.checked ?? false;

        this.clearFieldErrors();

        if (!alias) {
            this.showFieldError(
                this.querySelector('#model-alias-input'),
                this._t('config.model.validation.alias_required')
            );
            return;
        }

        if (isInvalidTokenCount(contextLengthRaw)) {
            this.showFieldError(
                this.querySelector('#model-context-length-input'),
                this._t('config.model.validation.context_length_invalid')
            );
            return;
        }

        if (isInvalidTokenCount(maxOutputTokensRaw)) {
            this.showFieldError(
                this.querySelector('#model-max-output-tokens-input'),
                this._t('config.model.validation.max_output_tokens_invalid')
            );
            return;
        }

        if (isInvalidTimeoutSeconds(timeoutRaw)) {
            this.showFieldError(
                this.querySelector('#model-timeout-input'),
                this._t('config.model.validation.timeout_invalid')
            );
            return;
        }

        if (!provider_name) {
            this.showFieldError(
                this.querySelector('#model-provider-input'),
                this._t('config.model.validation.provider_required')
            );
            return;
        }
        if (!model_name) {
            this.showFieldError(
                this.querySelector('#model-name-input'),
                this._t('config.model.validation.model_name_required')
            );
            return;
        }

        // 检查别名是否重复
        const existingIndex = this.currentData.models?.findIndex((m) => m.alias === alias);
        if (existingIndex !== undefined && existingIndex !== -1 && existingIndex !== this._editingModelIndex) {
            this.showFieldError(
                this.querySelector('#model-alias-input'),
                this._t('config.model.validation.alias_exists')
            );
            return;
        }

        // 从 DOM 收集自定义 headers
        const custom_headers = {};
        const headersItems = this.querySelectorAll('.header-item');
        for (const item of headersItems) {
            const key = item.querySelector('.header-key')?.value?.trim();
            const value = item.querySelector('.header-value')?.value?.trim();
            if (key && value) {
                custom_headers[key] = value;
            }
        }

        const model = {
            alias,
            provider_name,
            model_name,
            model_type,
            reasoning_effort: model_type === 'chat' ? reasoning_effort : '',
            auto_parse_think_tags
        };
        if (model_type === 'chat' && contextLengthNum && contextLengthNum > 0) {
            model.context_length = contextLengthNum;
        }
        if (model_type === 'chat' && maxOutputTokensNum && maxOutputTokensNum > 0) {
            model.max_output_tokens = maxOutputTokensNum;
        }
        if (model_type === 'chat' && vision !== undefined) {
            model.vision = vision;
        }
        if (timeoutNum && timeoutNum > 0) {
            model.timeout = timeoutNum;
        }
        if (Object.keys(custom_headers).length > 0) {
            model.custom_headers = custom_headers;
        }

        if (this._editingModelIndex >= 0) {
            this.currentData.models[this._editingModelIndex] = model;
        } else {
            if (!this.currentData.models) this.currentData.models = [];
            this.currentData.models.push(model);
        }

        this.closeModal();
        await this.refreshVisionSupport();
        this.refreshModelsSection();
        this.refreshDefaultModelsSection();
        this.scheduleSave();
    }

    deleteModel(index) {
        const model = this.currentData.models[index];

        // 检查是否是默认模型
        // 默认模型页已不再暴露 default_reranker_model（无 UI 入口可解除引用），
        // 因此不把它纳入删除保护：删除后由主进程 normalizeDefaultModelReferences
        // 清空失效的 reranker 引用，避免用户在有旧配置时陷入“删不掉又改不了”。
        const isDefault = ['default_model', 'default_embedding_model', 'default_vision_model'].some(
            (field) => this.currentData[field] === model.alias
        );

        if (isDefault) {
            window.notificationAPI.sendNotification(
                'warning',
                this._t('config.main.title'),
                this._t('config.model.delete.default.title'),
                this._t('config.model.delete.default.message')
            );
            return;
        }

        this.currentData.models.splice(index, 1);
        this.refreshModelsSection();
        this.refreshDefaultModelsSection();
        this.scheduleSave();
    }

    refreshModelsSection() {
        const modelsSection = this.querySelector('#models-section');
        if (!modelsSection) return;
        modelsSection.outerHTML = this.renderModelsSection();
        this.querySelector('#add-model-btn')?.addEventListener('click', () => {
            this.showModelEditModal(-1);
        });
        this.querySelectorAll('.edit-model-btn').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                const index = parseInt(e.currentTarget.dataset.index);
                this.showModelEditModal(index);
            });
        });
        this.querySelectorAll('.delete-model-btn').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                const index = parseInt(e.currentTarget.dataset.index);
                this.deleteModel(index);
            });
        });
    }

    refreshAll() {
        this._hasRendered = false;
        this.render();
        this.setUpEventListeners();
    }

    refreshGeneralSection() {
        // 只重建「通用设置」自己的区块容器：#tab-general 里还有一个独立的「软件更新」
        // 区块，按 section 整体清空会把它一起删掉（自动更新入口从此消失）。
        const container = this.querySelector('#general-sections');
        if (!container) return;
        container.innerHTML = this.renderGeneralSection();
        this._bindGeneralSectionEvents();
    }

    _bindFollowUpBehavior() {
        this.querySelectorAll('[data-follow-up]').forEach((button) => {
            button.onclick = () => {
                this.currentData.task_config ??= {};
                this.currentData.task_config.follow_up_behavior = button.dataset.followUp;
                this.querySelectorAll('[data-follow-up]').forEach((option) => {
                    option.setAttribute('aria-pressed', String(option === button));
                });
                this.saveImmediately();
            };
        });
    }

    /** 绑定通用设置区块内的事件；区块被重建（refreshGeneralSection）后必须重绑一次 */
    _bindGeneralSectionEvents() {
        bindDropdownSelects(this);
        this.querySelector('#locale-select')?.addEventListener('change', (e) => {
            this.currentData.locale = e.currentTarget.getAttribute('value');
            // 等主进程推送新语言快照再重建翻译器和界面，避免短暂回退到英文。
            void this.saveImmediately();
        });
        this.querySelector('#font-preset-select')?.addEventListener('change', (e) => {
            const preset = e.target.value;
            if (!this.currentData.gui_config) this.currentData.gui_config = {};
            this.currentData.gui_config.font_preset = preset;
            document.documentElement.setAttribute('data-font-preset', preset);
            window.broadcastFontSettings?.(preset);
            // 设置面板里的内嵌应用页不在 appFrameCache 中，上面那句广播覆盖不到它
            this._forwardChromeToSecurityFrame({ type: 'FONT_SETTINGS', fontPreset: preset });
            this.saveImmediately();
        });
        this.querySelector('#theme-preference-select')?.addEventListener('change', async (e) => {
            const pref = e.target.value;
            if (!this.currentData.gui_config) this.currentData.gui_config = {};
            this.currentData.gui_config.theme_preference = pref;
            if (window.themeAPI?.setPreference) {
                try {
                    const result = await window.themeAPI.setPreference(pref);
                    if (result.status === 'ok' && result.data) {
                        // applyResolvedTheme 会派发 opendesk-theme-changed，内嵌安全网关页由上面的监听转达
                        applyResolvedTheme(result.data);
                        window.broadcastThemeSettings?.(result.data);
                    }
                } catch (err) {
                    console.warn('[setting] theme setPreference failed', err);
                }
            }
            this.saveImmediately();
        });
        this.querySelector('#gui-reason-display-select')?.addEventListener('change', (e) => {
            if (!this.currentData.gui_config) this.currentData.gui_config = {};
            this.currentData.gui_config.gui_reason_display = e.target.value;
            this.saveImmediately();
        });
        this.querySelector('#gui-output-mode-select')?.addEventListener('change', (e) => {
            if (!this.currentData.gui_config) this.currentData.gui_config = {};
            this.currentData.gui_config.output_mode = e.target.value;
            this.saveImmediately();
        });
        this._bindFollowUpBehavior();
        this.querySelector('#send-shortcut-select')?.addEventListener('change', (e) => {
            if (!this.currentData.gui_config) this.currentData.gui_config = {};
            this.currentData.gui_config.ctrl_enter_send = e.target.value === 'ctrl-enter';
            this.saveImmediately();
            window.broadcastCtrlEnterSend?.(e.target.value === 'ctrl-enter');
        });
        this.querySelector('#on-mainwindow-close-select')?.addEventListener('change', (e) => {
            if (!this.currentData.gui_config) this.currentData.gui_config = {};
            const val = e.target.value;
            if (val === 'ask') {
                delete this.currentData.gui_config.on_mainwindow_close;
            } else {
                this.currentData.gui_config.on_mainwindow_close = val;
            }
            this.saveImmediately();
        });
        this.querySelector('#floating-window-mode-select')?.addEventListener('change', (e) => {
            if (!this.currentData.gui_config) this.currentData.gui_config = {};
            this.currentData.gui_config.floating_window_mode = e.target.value;
            this.saveImmediately();
        });
        this.querySelector('#floating-window-position-select')?.addEventListener('change', (e) => {
            if (!this.currentData.gui_config) this.currentData.gui_config = {};
            this.currentData.gui_config.floating_window_position = e.target.value;
            this.saveImmediately();
        });
        this._bindLaunchAtLoginEvents();
        this._bindQuickCaptureEvents();
        this._bindDebugModeEvents();

        this._bindTelemetryEvents();

        this._bindConfigManagementEvents();

        this._bindScaleEvents();
        this._bindGatewayEvents();
        this._bindEnvironEvents();
        this._bindNetworkEvents();
    }

    refreshDefaultModelsSection() {
        const defaultModelsSection = this.querySelector('#default-models-section');
        if (!defaultModelsSection) return;
        defaultModelsSection.outerHTML = this.renderDefaultModelsSection();
        bindDropdownSelects(this);
        this._bindDefaultModelSelectEvents();
    }

    // --- QuickPass 模态框 ---
    showExportQuickPassModal() {
        this.showModal(`
            <div class="od-confirm-modal-card od-sp-wide">
                <div class="od-confirm-modal-banner info">
                    <div class="od-confirm-modal-icon"><i class="fas fa-file-export"></i></div>
                    <div class="od-confirm-modal-banner-text">
                        <div class="od-confirm-modal-title">${this._t('sp.quickpass.export.title')}</div>
                    </div>
                    <button class="od-confirm-modal-close modal-close-btn">${CLOSE_SVG}</button>
                </div>
                <div class="od-confirm-modal-body">
                    <div class="od-sp-export-btns">
                        <button id="export-base-btn" class="od-sp-export-opt">
                            <i class="fas fa-cog" style="color:#4267B2"></i>${this._t('sp.quickpass.export.base')}
                        </button>
                        <button id="export-all-btn" class="od-sp-export-opt">
                            <i class="fas fa-box" style="color:#7C3AED"></i>${this._t('sp.quickpass.export.all')}
                        </button>
                    </div>
                    <textarea id="export-result" readonly class="od-sp-fi od-sp-code" style="height:120px" placeholder="${this._t('sp.quickpass.export.placeholder')}"></textarea>
                    <div style="margin-top:14px">
                        <button id="copy-quickpass-btn" class="od-confirm-btn od-confirm-btn-primary" style="width:100%" disabled>
                            <i class="fas fa-copy" style="margin-right:6px"></i>${this._t('sp.quickpass.export.copy')}
                        </button>
                    </div>
                </div>
                <div class="od-confirm-modal-footer">
                    <button class="od-confirm-btn od-confirm-btn-cancel modal-close-btn">${this._t('common.close')}</button>
                </div>
            </div>
        `);

        this.querySelectorAll('.modal-close-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                this.closeModal();
            });
        });
        this.querySelector('#export-base-btn')?.addEventListener('click', async () => {
            try {
                const quickpass = await window.quickpassAPI.exportBaseConfig();
                this.querySelector('#export-result').value = quickpass;
                this.querySelector('#copy-quickpass-btn').disabled = false;
            } catch (error) {
                window.notificationAPI.sendNotification(
                    'error',
                    this._t('sp.title'),
                    this._t('sp.quickpass.export.failed'),
                    error.message
                );
            }
        });
        this.querySelector('#export-all-btn')?.addEventListener('click', async () => {
            try {
                const quickpass = await window.quickpassAPI.exportAllConfig();
                this.querySelector('#export-result').value = quickpass;
                this.querySelector('#copy-quickpass-btn').disabled = false;
            } catch (error) {
                window.notificationAPI.sendNotification(
                    'error',
                    this._t('sp.title'),
                    this._t('sp.quickpass.export.failed'),
                    error.message
                );
            }
        });
        this.querySelector('#copy-quickpass-btn')?.addEventListener('click', async () => {
            const text = this.querySelector('#export-result')?.value;
            if (text) {
                await navigator.clipboard.writeText(text);
                window.notificationAPI.sendNotification(
                    'info',
                    this._t('sp.title'),
                    this._t('sp.quickpass.export.success'),
                    this._t('sp.quickpass.export.copied')
                );
            }
        });
    }

    showImportQuickPassModal() {
        this.showModal(`
            <div class="od-confirm-modal-card od-sp-wide">
                <div class="od-confirm-modal-banner info">
                    <div class="od-confirm-modal-icon"><i class="fas fa-file-import"></i></div>
                    <div class="od-confirm-modal-banner-text">
                        <div class="od-confirm-modal-title">${this._t('sp.quickpass.import.title')}</div>
                    </div>
                    <button class="od-confirm-modal-close modal-close-btn">${CLOSE_SVG}</button>
                </div>
                <div class="od-confirm-modal-body">
                    <textarea id="import-input" class="od-sp-fi od-sp-code" style="height:120px" placeholder="${this._t('sp.quickpass.import.placeholder')}"></textarea>
                    <div id="import-result" class="od-sp-import-result"></div>
                </div>
                <div class="od-confirm-modal-footer">
                    <button class="od-confirm-btn od-confirm-btn-cancel modal-close-btn">${this._t('common.cancel')}</button>
                    <button id="import-quickpass-confirm-btn" class="od-confirm-btn od-confirm-btn-primary">
                        <i class="fas fa-check" style="margin-right:6px"></i>${this._t('sp.quickpass.import.btn')}
                    </button>
                </div>
            </div>
        `);

        this.querySelectorAll('.modal-close-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                this.closeModal();
            });
        });
        this.querySelector('#import-quickpass-confirm-btn')?.addEventListener('click', async () => {
            const quickpass = this.querySelector('#import-input')?.value?.trim();
            if (!quickpass) {
                this.showFieldError(this.querySelector('#import-input'), this._t('sp.quickpass.import.empty'));
                return;
            }

            const resultDiv = this.querySelector('#import-result');
            resultDiv.innerHTML =
                '<span class="od-sp-loading-text"><i class="fas fa-spinner fa-spin mr-2"></i>' +
                this._t('sp.quickpass.import.importing') +
                '</span>';

            try {
                const result = await window.quickpassAPI.importQuickPass(quickpass);
                const hasApps = result.hasApplications;
                resultDiv.innerHTML = `<span class="od-sp-success-text"><i class="fas fa-check-circle mr-2"></i>${this._t('sp.quickpass.import.success', { name: escapeHtml(result.name) })}${hasApps ? this._t('sp.quickpass.import.success.apps') : this._t('sp.quickpass.import.success.base')}</span>`;

                // 刷新数据
                await this.loadData();
                this.refreshAll();
            } catch (error) {
                resultDiv.innerHTML = `<span class="od-sp-error-text"><i class="fas fa-times-circle mr-2"></i>${this._t('sp.quickpass.import.failed', { message: escapeHtml(error.message) })}</span>`;
            }
        });
    }

    // --- 设备网关设置 ---
    _saveGatewayConfig(config) {
        if (!this.currentData.applications) this.currentData.applications = {};
        const existing = this.currentData.applications.devicemgr || {};
        this.currentData.applications.devicemgr = {
            ...existing,
            enabled: config.enabled,
            host: config.host,
            port: config.port,
            autoApproveLocal: config.autoApproveLocal
        };
        this.saveImmediately();
    }

    _bindGatewayEvents() {
        this.querySelector('#gateway-host-select')?.addEventListener('change', (e) => {
            const host = this._normalizeGatewayHost(e.target.value);
            const current = this._getGatewayConfig();
            this._saveGatewayConfig({
                ...current,
                enabled: host !== 'none',
                host
            });
            this.refreshGeneralSection();
        });

        this.querySelector('#gateway-port-input')?.addEventListener('change', (e) => {
            this.clearFieldError(e.target);
            const port = parseInt(e.target.value, 10);
            if (!Number.isInteger(port) || port < 1 || port > 65535) {
                this.showFieldError(e.target, this._t('sp.gateway.portInvalid'));
                e.target.value = String(this._getGatewayConfig().port);
                return;
            }
            const current = this._getGatewayConfig();
            this._saveGatewayConfig({
                ...current,
                port
            });
            this.refreshGeneralSection();
        });

        this.querySelector('#gateway-auto-approve-input')?.addEventListener('change', (e) => {
            const current = this._getGatewayConfig();
            this._saveGatewayConfig({
                ...current,
                autoApproveLocal: e.target.checked
            });
        });
    }

    // --- 环境变量管理 ---
    _bindEnvironEvents() {
        const syncEnvironFromDom = () => {
            this.querySelectorAll('.environ-item').forEach((item) => {
                const idx = parseInt(item.dataset.index);
                if (!isNaN(idx) && idx >= 0 && idx < this._environEntries.length) {
                    this._environEntries[idx].key = item.querySelector('.environ-key')?.value || '';
                    this._environEntries[idx].value = item.querySelector('.environ-value')?.value || '';
                }
            });
        };

        const refreshEnvironList = () => {
            syncEnvironFromDom();
            // 保存到 currentData
            const environ = {};
            for (const entry of this._environEntries) {
                if (entry.key && entry.value) {
                    environ[entry.key] = entry.value;
                }
            }
            this.currentData.environ = Object.keys(environ).length > 0 ? environ : {};
            this.saveImmediately();

            const container = this.querySelector('#environ-list');
            if (container) {
                const items = this._environEntries
                    .map(
                        (entry, i) => `
                    <div class="environ-item flex items-center gap-2 mb-2" data-index="${i}">
                        <input type="text" class="environ-key sp-form-input" value="${escapeHtml(entry.key)}" placeholder="${this._t('sp.environ.keyPlaceholder')}">
                        <span class="text-gray-400 text-xs">=</span>
                        <input type="text" class="environ-value sp-form-input" value="${escapeHtml(entry.value)}" placeholder="${this._t('sp.environ.valuePlaceholder')}">
                        <button class="remove-environ-btn sp-card-action-btn sp-delete-btn" data-index="${i}">
                            <i class="fas fa-times"></i>
                        </button>
                    </div>
                `
                    )
                    .join('');
                container.innerHTML = items || `<p class="od-sp-empty-hint">${this._t('sp.environ.empty')}</p>`;
                bindEnvironItemEvents();
            }
        };

        const bindEnvironItemEvents = () => {
            this.querySelectorAll('.remove-environ-btn').forEach((btn) => {
                btn.addEventListener('click', (e) => {
                    const idx = parseInt(e.currentTarget.dataset.index);
                    this._environEntries.splice(idx, 1);
                    refreshEnvironList();
                });
            });
            // 监听输入变化，自动保存
            this.querySelectorAll('.environ-key, .environ-value').forEach((input) => {
                input.addEventListener('change', () => {
                    refreshEnvironList();
                });
            });
        };

        // 初始填充 _environEntries
        const environ = this.currentData?.environ || {};
        this._environEntries = Object.entries(environ).map(([k, v]) => ({ key: k, value: v }));

        this.querySelector('#add-environ-btn')?.addEventListener('click', () => {
            this._environEntries.push({ key: '', value: '' });
            refreshEnvironList();
        });

        bindEnvironItemEvents();
    }

    _bindNetworkEvents() {
        // 跳过 SSL 证书校验
        this.querySelector('#network-no-ssl-toggle')?.addEventListener('change', (e) => {
            if (!this.currentData.network_config) this.currentData.network_config = {};
            this.currentData.network_config.no_ssl = e.target.checked;
            this.saveImmediately();
        });

        // 使用代理
        this.querySelector('#network-use-proxy-select')?.addEventListener('change', (e) => {
            if (!this.currentData.network_config) this.currentData.network_config = {};
            this.currentData.network_config.use_proxy = e.target.value;
            // 切换自定义代理地址和 no_proxy 输入框的显示
            const isCustom = e.target.value === 'custom';
            const customGroup = this.querySelector('#network-custom-proxy-group');
            if (customGroup) {
                customGroup.style.display = isCustom ? 'grid' : 'none';
            }
            const noProxyGroup = this.querySelector('#network-no-proxy-group');
            if (noProxyGroup) {
                noProxyGroup.style.display = isCustom ? 'grid' : 'none';
            }
            this.saveImmediately();
        });

        // 自定义代理地址
        this.querySelector('#network-custom-proxy-addr-input')?.addEventListener('change', (e) => {
            if (!this.currentData.network_config) this.currentData.network_config = {};
            this.currentData.network_config.custom_proxy_addr = e.target.value;
            this.saveImmediately();
        });

        // 不代理的地址
        this.querySelector('#network-no-proxy-input')?.addEventListener('change', (e) => {
            if (!this.currentData.network_config) this.currentData.network_config = {};
            this.currentData.network_config.no_proxy = e.target.value;
            this.saveImmediately();
        });
    }

    // --- 模态框工具方法 ---
    showModal(content, options = {}) {
        const hasFormControls = /<input\b|<textarea\b|data-od-select\b/i.test(content);
        const { dismissOnOverlay = !hasFormControls } = options;
        if (this._modalOverlay) {
            this._modalOverlay.remove();
            this._modalOverlay = null;
        }

        const overlay = document.createElement('div');
        overlay.className = 'od-confirm-modal-overlay';
        if (detectDarkMode(this)) {
            overlay.classList.add('od-modal-dark');
        }
        overlay.innerHTML = `<style>${MODAL_CSS}${SP_MODAL_EXTRA_CSS}</style>${content}`;

        bindOverlayDismiss(
            overlay,
            () => {
                this.closeModal();
            },
            undefined,
            dismissOnOverlay
        );

        this.appendChild(overlay);
        this._modalOverlay = overlay;
        bindDropdownSelects(overlay);

        if (this._modalEscHandler) {
            document.removeEventListener('keydown', this._modalEscHandler, true);
        }
        this._modalEscHandler = (e) => {
            if (e.key === 'Escape') {
                // Let an expanded dropdown consume Escape before dismissing the form.
                const openDropdown = '[role="combobox"][aria-expanded="true"]';
                if (
                    e.target?.closest?.(openDropdown) ||
                    e.composedPath?.().some((node) => node.matches?.(openDropdown))
                )
                    return;
                e.preventDefault();
                e.stopPropagation();
                this.closeModal();
            }
        };
        document.addEventListener('keydown', this._modalEscHandler, true);
    }

    closeModal() {
        if (!this._modalOverlay) return;
        const overlay = this._modalOverlay;
        this._modalOverlay = null;

        overlay.classList.add('od-modal-leaving');
        setTimeout(() => {
            overlay.remove();
        }, MODAL_ANIM_DURATION_OUT);

        if (this._modalEscHandler) {
            document.removeEventListener('keydown', this._modalEscHandler, true);
            this._modalEscHandler = null;
        }
    }

    // --- 表单校验错误提示 ---
    showFieldError(inputEl, message, clearOnEdit = true) {
        if (!inputEl) return;
        if (inputEl.classList.contains('sp-form-input')) {
            inputEl.classList.add('sp-form-input-error');
        } else {
            inputEl.classList.add('od-sp-fi-error');
        }
        const group = inputEl.closest('.od-sp-fg') || inputEl.closest('.sp-form-group') || inputEl.parentElement;
        if (!group) return;
        let errEl = group.querySelector('.od-sp-field-error');
        if (!errEl) {
            errEl = document.createElement('p');
            errEl.className = 'od-sp-field-error';
            group.appendChild(errEl);
        }
        errEl.textContent = message;
        if (!clearOnEdit) return;
        const clear = () => this.clearFieldError(inputEl);
        inputEl.addEventListener('input', clear, { once: true });
        inputEl.addEventListener('change', clear, { once: true });
    }

    clearFieldError(inputEl) {
        inputEl.classList.remove('od-sp-fi-error');
        inputEl.classList.remove('sp-form-input-error');
        const group = inputEl.closest('.od-sp-fg') || inputEl.closest('.sp-form-group');
        group?.querySelector('.od-sp-field-error')?.remove();
    }

    clearFieldErrors() {
        this.querySelectorAll('.od-sp-fi-error').forEach((el) => el.classList.remove('od-sp-fi-error'));
        this.querySelectorAll('.sp-form-input-error').forEach((el) => el.classList.remove('sp-form-input-error'));
        this.querySelectorAll('.od-sp-field-error').forEach((el) => el.remove());
    }

    // --- 工具方法 ---
    maskApiKey(key) {
        if (!key) return this._t('sp.provider.keyNotSet');
        if (key.length <= 8) return '****';
        return key.substring(0, 4) + '****' + key.substring(key.length - 4);
    }

    getEffortLabel(effort) {
        const labels = {
            none: this._t('sp.model.effort.none'),
            low: this._t('sp.model.effort.low'),
            medium: this._t('sp.model.effort.medium'),
            high: this._t('sp.model.effort.high'),
            max: this._t('sp.model.effort.max')
        };
        return labels[effort] || '';
    }

    buildEffortOptions(values) {
        return values.map((value) => ({
            value,
            label: value === '' ? this._t('config.model.option.default') : this._t(`sp.model.effort.${value}`) || value
        }));
    }

    /**
     * 查询指定模型名支持的推理档位值（含 '' 默认项）。
     * 查询不可用时仅提供默认档位。
     */
    async fetchModelEffortValues(modelName, providerName) {
        const trimmed = (modelName || '').trim();
        if (!trimmed || !window.settingAPI?.checkReasoningEfforts) {
            return [''];
        }
        try {
            const map = await window.settingAPI.checkReasoningEfforts([
                { alias: '__edit__', model_name: trimmed, provider_name: providerName }
            ]);
            if (Array.isArray(map.__edit__) && map.__edit__.length > 0) {
                return map.__edit__;
            }
        } catch {
            /* 查询失败时仅提供默认档位。 */
        }
        return [''];
    }

    /** 按模型名刷新推理档位下拉框选项（保留当前选中值） */
    async refreshEffortOptions(modelName, providerName, selectEl) {
        if (!selectEl) return;
        const request = (this._effortRequest || 0) + 1;
        this._effortRequest = request;
        const values = await this.fetchModelEffortValues(modelName, providerName);
        if (!selectEl.isConnected || this._effortRequest !== request) return;
        const currentValue = selectEl.getAttribute('value') || '';
        const stillCurrent = values.includes(currentValue) ? currentValue : '';
        updateDropdownSelect(selectEl, stillCurrent, this.buildEffortOptions(values), false);
    }
}

customElements.define('setting-panel', SettingPanel);
