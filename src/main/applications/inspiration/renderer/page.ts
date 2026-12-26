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

import type { InspirationCase, InspirationCommunityCaseCard, InspirationLocalizedText } from '../common.js';
import {
    INSPIRATION_PREVIEW_PARTITION,
    isPluginInspirationChannelId,
    localizeInspirationText,
    OFFICIAL_INSPIRATION_CHANNEL_ID
} from '../common.js';
import type { CommunityDownloadState } from '../community.js';
import type { InspirationChannelView } from '../channels.js';
import { resolveInspirationInstallState, type InspirationInstallState } from '../catalog-common.js';
import { escapeHtml } from '../../../../common/utils/escape.js';
import { officePreviewUrl, OPENDESK_OFFICE_PARTITION } from '../../../../common/officeWebview.js';
import { resolveRendererLocale } from '../../../../renderer/locale.js';
import { showConfirmModal } from '../../../../renderer/components/confirmModal';
import { createInspirationTranslator } from '../locale/renderer.js';
import { launchInspiration } from './launch.js';
import { renderInspirationMarkdown } from './markdown.js';
import inspirationCss from './styles.css?raw';

const FAVORITES_KEY = 'opendesk-inspiration-favorites';
/** 语言筛选档位的持久化键：与收藏同一 localStorage，跨会话保持用户选择 */
const LANGUAGE_FILTER_KEY = 'opendesk-inspiration-language-filter';

type LanguageFilterMode = 'current' | 'all';

/** 会话内缓存：档位切换时写穿 localStorage，读取走缓存，元素重建/重启后回源 */
let sessionLanguageFilter: LanguageFilterMode | null = null;

/** 语言筛选档位：默认“仅当前语言”；未记录或存储值非法时回落默认 */
function loadLanguageFilter(): LanguageFilterMode {
    if (!sessionLanguageFilter) {
        let stored: string | null = null;
        try {
            stored = localStorage.getItem(LANGUAGE_FILTER_KEY);
        } catch {
            /* 存储不可用时按默认档位 */
        }
        sessionLanguageFilter = stored === 'all' ? 'all' : 'current';
    }
    return sessionLanguageFilter;
}

/** 记录用户选择的档位：写入持久化存储，浏览器重启后仍然保持 */
function saveLanguageFilter(mode: LanguageFilterMode): void {
    sessionLanguageFilter = mode;
    try {
        localStorage.setItem(LANGUAGE_FILTER_KEY, mode);
    } catch {
        /* 存储满时仅本会话生效 */
    }
}

/** 测试辅助：清空会话缓存，让下一次读取回到持久化的档位，避免用例间状态残留 */
export function resetInspirationSessionLanguageFilter(): void {
    sessionLanguageFilter = null;
}
const STAR =
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="m12 3 2.8 5.7 6.3.9-4.6 4.4 1.1 6.3-5.6-3-5.6 3 1.1-6.3L3 9.6l6.2-.9Z"/></svg>';
const ARROW =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6"/></svg>';
/** 返回箭头：线宽与圆角风格对齐侧边栏导航图标 */
const BACK =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5"/><path d="m12 19-7-7 7-7"/></svg>';
/** 预览区操作按钮图标：线宽/圆角/尺寸与侧边栏导航图标一致 */
const MAXIMIZE_ICON =
    '<svg class="inspiration-preview-action-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6"/><path d="m20 4-7 7"/><path d="M10 20H4v-6"/><path d="m4 20 7-7"/></svg>';
const MAXIMIZE_EXIT_ICON =
    '<svg class="inspiration-preview-action-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 14h6v6"/><path d="m10 14-7 7"/><path d="M20 10h-6V4"/><path d="m14 10 7-7"/></svg>';
const FULLSCREEN_ICON =
    '<svg class="inspiration-preview-action-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V5a1 1 0 0 1 1-1h4"/><path d="M15 4h4a1 1 0 0 1 1 1v4"/><path d="M20 15v4a1 1 0 0 1-1 1h-4"/><path d="M9 20H5a1 1 0 0 1-1-1v-4"/></svg>';
const FULLSCREEN_EXIT_ICON =
    '<svg class="inspiration-preview-action-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4v4a1 1 0 0 1-1 1H4"/><path d="M15 4v4a1 1 0 0 0 1 1h4"/><path d="M20 15h-4a1 1 0 0 0-1 1v4"/><path d="M4 15h4a1 1 0 0 1 1 1v4"/></svg>';

/**
 * 预览内容（webview guest 文档）内部的滚动条样式。
 * 宿主页的滚动条规则进不到 guest 文档，默认会退回 15px 带箭头的系统样式，
 * 所以在 webview dom-ready 时经 insertCSS 注入。尺寸与配色沿用滚动条规范的一级滚动条
 * （4px 宽、透明轨道、圆头滑块），颜色取中性半透明灰，明暗内容的页面都适用。
 */
const PREVIEW_SCROLLBAR_CSS = `
*::-webkit-scrollbar {
    width: 4px;
    height: 4px;
}
*::-webkit-scrollbar-track {
    background: transparent;
}
*::-webkit-scrollbar-thumb {
    background: rgba(128, 128, 128, 0.45);
    border-radius: 999px;
}
*::-webkit-scrollbar-thumb:hover {
    background: rgba(128, 128, 128, 0.7);
}
*::-webkit-scrollbar-corner {
    background: transparent;
}
`;

/** web 预览的心跳间隔：主进程以 30 秒为窗口判定预览是否仍在展示，间隔取窗口的一半 */
const PREVIEW_HEARTBEAT_MS = 15_000;
const PREVIEW_TOAST_MS = 4_000;

type LaunchAction = 'task' | 'chat' | 'attach';

/** 已安装案例（内置 + 社区安装）：社区安装的带 installedChannelId（安装来源渠道） */
type InstalledCase = InspirationCase & { installedChannelId?: string };

/** 社区清单条目：合并多个来源后逐条打上来源渠道 id，下载安装时据此归属 */
type CommunityEntry = InspirationCommunityCaseCard & { channelId?: string };

/** 目录网格里的卡片来源：内置/已安装案例走完整详情，未安装社区条目走下载详情 */
type CardModel = { source: 'case'; item: InstalledCase } | { source: 'community'; entry: CommunityEntry };

export class InspirationPage extends HTMLElement {
    private _cases: InstalledCase[] = [];
    private _favorites = new Set<string>();
    private _locale = resolveRendererLocale();
    private _t = createInspirationTranslator(this._locale);
    private _category = 'all';
    private _search = '';
    private _selected: InspirationCase | null = null;
    private _previewIndex = 0;
    private _previewRevision = 0;
    private _previewToastTimer: number | undefined;
    /** 「放大」状态：预览列占满当前页面内容区（隐藏详情头与右侧配方列） */
    private _previewExpanded = false;
    /** web 预览展示期间的定时心跳句柄；为 null 表示当前没有需要续期的预览进程 */
    private _heartbeatTimer: number | null = null;
    /** 当前预览资源在案例内的声明路径；外部打开按钮据此定位文件 */
    private _previewSourcePath = '';
    private _prompt = '';
    private _inputPaths: Record<string, string> = {};
    private _textInputs: Record<string, string> = {};
    private _launching = false;
    private _requestId: string | null = null;
    private _requestSignature = '';
    private _targets: { taskId: string; title: string }[] = [];
    private _targetId = '';
    private _community: CommunityEntry[] = [];
    private _downloads = new Map<string, CommunityDownloadState>();
    private _downloadsUnsubscribe?: () => void;
    private _selectedCommunity: CommunityEntry | null = null;
    private _settingUnsubscribe?: () => void;
    /** 灵感社区来源渠道列表（含禁用渠道，目录聚合时只用启用的）；渠道管理是可选增强，拉不到时保持空 */
    private _channels: InspirationChannelView[] = [];
    private _channelSubscriptions: (() => void)[] = [];
    private _channelsRevision = 0;
    private _communityRevision = 0;

    connectedCallback(): void {
        this.addEventListener('click', this._handleClick);
        this.addEventListener('input', this._handleInput);
        this.addEventListener('change', this._handleChange);
        document.addEventListener('fullscreenchange', this._handleFullscreenChange);
        try {
            const saved = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]');
            this._favorites = new Set(Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : []);
        } catch {
            this._favorites = new Set();
        }
        this._settingUnsubscribe = window.settingAPI?.onSettingChanged?.((setting) => {
            const locale = resolveRendererLocale(setting);
            if (locale === this._locale) return;
            const defaultPrompt =
                this._selected && this._localize(this._selected.recipe.prompt, this._selected.languages);
            this._locale = locale;
            this._t = createInspirationTranslator(locale);
            if (this._selected && this._prompt === defaultPrompt)
                this._prompt = this._localize(this._selected.recipe.prompt, this._selected.languages);
            this._render();
        });
        this._downloadsUnsubscribe =
            window.inspirationAPI?.onDownloadsChanged?.((states) => this._handleDownloadsChanged(states)) ?? undefined;
        void this._subscribeChannels();
        if (this._cases.length) {
            this._render();
            void this._loadChannels(false, true);
        } else void this._load();
    }

    disconnectedCallback(): void {
        this._previewRevision += 1;
        window.clearTimeout(this._previewToastTimer);
        this._previewToastTimer = undefined;
        this._stopWebPreviewHeartbeat();
        this._settingUnsubscribe?.();
        this._downloadsUnsubscribe?.();
        this._downloadsUnsubscribe = undefined;
        this._channelSubscriptions.forEach((unsubscribe) => unsubscribe());
        this._channelSubscriptions = [];
        document.removeEventListener('fullscreenchange', this._handleFullscreenChange);
        this.removeEventListener('click', this._handleClick);
        this.removeEventListener('input', this._handleInput);
        this.removeEventListener('change', this._handleChange);
    }

    /** 用户配置和插件生命周期都可能改变社区目录的来源。 */
    private async _subscribeChannels(): Promise<void> {
        const subscriptions = this._channelSubscriptions;
        await Promise.all(
            [
                ['inspiration', 'channelsChanged'],
                ['pluginmgr', 'pluginsChanged']
            ].map(async ([bundle, event]) => {
                try {
                    const unsubscribe = await window.applicationRegistryAPI?.subscribeEvent?.(
                        bundle,
                        event,
                        () => void this._loadChannels(false, bundle === 'pluginmgr')
                    );
                    if (!unsubscribe) return;
                    if (this._channelSubscriptions === subscriptions) subscriptions.push(unsubscribe);
                    else unsubscribe();
                } catch {
                    // 无事件桥时仍能正常读取目录。
                }
            })
        );
    }

    /** 按界面语言取文案；languages 为案例声明的支持语言，决定回退顺序 */
    private _localize(value: InspirationLocalizedText, languages?: readonly string[]): string {
        return localizeInspirationText(value, languages ?? ['zh-CN'], this._locale);
    }

    private _label(key: string, params?: Record<string, string | number>): string {
        return escapeHtml(this._t(`renderer.inspiration.${key}`, params));
    }

    /**
     * 清单条目相对本地已装案例的状态。按全局已装案例判定而非当前页签：
     * 主进程下载闸门是全局判定，页签只是展示隔离，不能让跨渠道已装的案例
     * 在别的页签里显示一个点了必被拒的下载按钮（与 catalog-common 同口径）。
     */
    private _installState(entry: InspirationCommunityCaseCard): InspirationInstallState {
        const installed = this._cases.find((item) => item.id === entry.id);
        return resolveInspirationInstallState(!!installed, installed?.version, entry.version);
    }

    /** 生效语言筛选档位：默认“仅当前语言”，用户切换后持久化保持 */
    private _languageMode(): 'current' | 'all' {
        return loadLanguageFilter();
    }

    /** 常见语言码显示本地化语言名，未收录的语言码原样展示 */
    private _languageName(code: string): string {
        const key = `renderer.inspiration.language.${code}`;
        const text = this._t(key);
        return text === key ? code : text;
    }

    private _renderLanguageBadges(codes: string[]): string {
        return codes
            .map((code) => `<span class="inspiration-language-badge">${escapeHtml(this._languageName(code))}</span>`)
            .join('');
    }

    private async _load(): Promise<void> {
        this.innerHTML = `<style>${inspirationCss}</style><div class="inspiration-status" role="status">${this._label('loading')}</div>`;
        try {
            const setting = await window.settingAPI?.loadSettingObject?.();
            this._locale = resolveRendererLocale(setting);
            this._t = createInspirationTranslator(this._locale);
            if (!window.inspirationAPI) throw new Error(this._t('renderer.inspiration.errorUnavailable'));
            this._cases = await window.inspirationAPI.listCases();
            // 渠道列表是可选增强：registry 桥未暴露时保持空，社区目录仍按官方来源加载
            await this._loadChannels(true);
            // 社区目录是可选增强：桥未暴露或主进程未配置社区存储时，内置案例照常工作
            await this._fetchCommunity();
            try {
                const states = (await window.inspirationAPI.listCommunityDownloads?.()) ?? [];
                this._downloads = new Map(states.map((state) => [state.caseId, state]));
            } catch {
                this._downloads.clear();
            }
            if (this.isConnected) this._render();
        } catch {
            if (!this.isConnected) return;
            this.innerHTML = `<style>${inspirationCss}</style><div class="inspiration-status" role="alert"><p>${this._label('loadFailed')}</p><button class="inspiration-button" data-reload>${this._label('retry')}</button></div>`;
        }
    }

    /**
     * 拉取灵感社区来源渠道列表。初载（initial 为 true）只更新数据，由调用方继续加载流程；
     * 之后由 channelsChanged 事件触发：渠道增删/启禁会改变聚合目录的来源集合，重拉清单。
     */
    private async _loadChannels(initial: boolean, onlyIfChanged = false): Promise<void> {
        const revision = ++this._channelsRevision;
        const previous = this._channels;
        let next: InspirationChannelView[] | undefined;
        try {
            const channels = await window.applicationRegistryAPI?.callMainWorld?.(
                'inspiration',
                'listInspirationChannels'
            );
            if (Array.isArray(channels)) next = [...channels] as InspirationChannelView[];
        } catch {
            // 渠道列表拉取失败：保留现有来源，目录浏览不受影响
        }
        // 多次事件并发拉取时只采纳最后一次请求的结果，避免旧响应把渠道列表盖回旧值
        if (revision !== this._channelsRevision) return;
        if (next !== undefined) this._channels = next;
        if (initial || !this.isConnected) return;
        if (onlyIfChanged && JSON.stringify(previous) === JSON.stringify(this._channels)) return;
        await this._loadCommunity();
    }

    /** 聚合所有启用来源渠道的社区清单；单个来源不可用（被删/网络失败）时不拖垮其他来源 */
    private async _fetchCommunity(): Promise<void> {
        const revision = ++this._communityRevision;
        // 渠道列表为空（旧环境/桥未暴露）退回官方来源；undefined 在 IPC 层即按官方处理。
        // 渠道列表非空但全部禁用：用户显式关闭全部来源，目录退化为纯库视图，不拉任何清单。
        const enabled = this._channels.filter((channel) => channel.isEnabled);
        const targets = this._channels.length === 0 ? [undefined] : enabled.map((channel) => channel.id);
        const batches = await Promise.all(
            targets.map(async (channelId) => {
                try {
                    const entries = (await window.inspirationAPI?.getCommunityCatalog?.(channelId)) ?? [];
                    return entries.map((entry) => ({ ...entry, channelId }));
                } catch {
                    return [] as CommunityEntry[];
                }
            })
        );
        if (revision === this._communityRevision) this._community = batches.flat();
    }

    /** 拉取聚合社区清单并重绘；渠道变更后的目录刷新入口 */
    private async _loadCommunity(): Promise<void> {
        await this._fetchCommunity();
        if (!this.isConnected) return;
        this._render();
    }

    private _render(): void {
        // 上游来源被禁用/移除后，已打开的详情也要退出，避免本地副本或缓存条目继续露出
        if (this._selected && !this._isInstalledCaseVisible(this._selected)) {
            this._previewRevision += 1;
            this._stopWebPreviewHeartbeat();
            this._selected = null;
            this._previewExpanded = false;
        }
        if (this._selectedCommunity && !this._isSourceChannelVisible(this._entryChannelId(this._selectedCommunity))) {
            this._selectedCommunity = null;
        }
        this.innerHTML = `<style>${inspirationCss}</style>${
            this._selected
                ? this._renderDetail(this._selected)
                : this._selectedCommunity
                  ? this._renderCommunityDetail(this._selectedCommunity)
                  : this._renderCatalog()
        }`;
        if (this._selected) {
            void this._loadPreview();
        } else if (!this._selectedCommunity) {
            this._renderCards();
        }
    }

    private _renderCatalog(): string {
        const categories = [
            'all',
            'analysis',
            'productivity',
            'website',
            'games',
            'image',
            'video',
            'music',
            '3d-model',
            'other',
            'favorites'
        ];
        const languageFilter = this._renderLanguageFilter();
        return `<section class="inspiration-catalog">
            <header class="inspiration-heading">
                <div><h1>${this._label('title')}</h1><p class="inspiration-subtitle">${this._label('subtitle')}</p></div>
                <label class="inspiration-search"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></svg><input data-search type="search" value="${escapeHtml(this._search)}" placeholder="${this._label('search')}" aria-label="${this._label('search')}"/></label>
            </header>
            <div class="inspiration-toolbar">
                <nav class="inspiration-filters" aria-label="${this._label('categories')}">${categories.map((category) => `<button type="button" data-category="${category}">${category === 'favorites' ? STAR : ''}${this._label(`category.${category}`)}</button>`).join('')}</nav>
                ${languageFilter}
            </div>
            <div class="inspiration-scroll"><div data-featured></div><h2 class="inspiration-grid-heading" hidden>${this._label('browseCases')}</h2><div class="inspiration-grid" data-cards></div><p class="inspiration-footnote">${this._label('catalogNote')}</p></div>
        </section>`;
    }

    /** 工具栏语言筛选胶囊：“仅当前语言 | 全部语言”二档切换，样式对齐侧边栏任务历史的分组切换 */
    private _renderLanguageFilter(): string {
        const mode = this._languageMode();
        const buttons = (
            [
                { value: 'current', key: 'languageCurrent' },
                { value: 'all', key: 'languageAll' }
            ] as const
        )
            .map(
                (item) =>
                    `<button type="button" data-language-mode="${item.value}" aria-pressed="${mode === item.value}">${this._label(item.key)}</button>`
            )
            .join('');
        return `<div class="inspiration-language-filter" role="group" aria-label="${this._label('languages')}">${buttons}</div>`;
    }

    /**
     * 来源渠道是否仍可见（启用中）：无渠道桥（旧环境）没有来源信息，按可见处理。
     * 上游社区被禁用或移除后，从该来源安装/缓存的内容都不应继续展示。
     */
    private _isSourceChannelVisible(channelId: string): boolean {
        if (this._channels.length === 0) return true;
        return this._channels.some((channel) => channel.id === channelId && channel.isEnabled);
    }

    /**
     * 已安装案例是否进入目录：社区安装的案例（带 installedChannelId）只在其来源渠道仍启用时展示，
     * 上游社区被禁用或移除后不再把本地副本当成本地内容露出；内置/手动导入案例无来源渠道，始终展示。
     */
    private _isInstalledCaseVisible(item: InstalledCase): boolean {
        if (item.installedChannelId === undefined) return true;
        return this._isSourceChannelVisible(item.installedChannelId);
    }

    /**
     * 目录卡片模型：本地已装案例（全量，不再按安装来源隔离）+ 各来源清单中未安装的条目。
     * 非插件来源沿用同名案例（本地化标题一致）合并、版本高者优先；
     * 插件仓库来源按「渠道 + 案例 id」独立保留：不同插件渠道的同名条目都能看到、
     * 互不顶替，已装案例也按安装来源渠道区分。
     */
    private _mergedCardModels(): CardModel[] {
        const models: CardModel[] = [
            ...this._cases
                .filter((item) => this._isInstalledCaseVisible(item))
                .map((item) => ({ source: 'case' as const, item })),
            // 已装的社区条目不重复展示；清单比本地新时与已装卡片并列显示（更新入口）
            ...this._community
                .filter((entry) => this._installState(entry) !== 'installed')
                .map((entry) => ({ source: 'community' as const, entry }))
        ];
        const byKey = new Map<string, CardModel>();
        for (const model of models) {
            const version = model.source === 'case' ? model.item.version : model.entry.version;
            const key = this._cardModelKey(model);
            const existing = byKey.get(key);
            if (!existing) {
                byKey.set(key, model);
                continue;
            }
            const existingVersion = existing.source === 'case' ? existing.item.version : existing.entry.version;
            if (version > existingVersion) byKey.set(key, model);
        }
        return [...byKey.values()];
    }

    /** 卡片合并键：插件渠道按渠道与案例 id 独立，其余来源按本地化标题合并 */
    private _cardModelKey(model: CardModel): string {
        const channelId = model.source === 'case' ? model.item.installedChannelId : model.entry.channelId;
        if (isPluginInspirationChannelId(channelId)) {
            const caseId = model.source === 'case' ? model.item.id : model.entry.id;
            return `channel:${channelId}:${caseId}`;
        }
        const source = model.source === 'case' ? model.item : model.entry;
        const title = this._localize(source.title, source.languages).trim().toLocaleLowerCase();
        return `title:${title}`;
    }

    /** 社区条目的来源渠道（历史数据/旧桥可能不带 channelId，按官方渠道兜底） */
    private _entryChannelId(entry: { channelId?: string }): string {
        return entry.channelId ?? OFFICIAL_INSPIRATION_CHANNEL_ID;
    }

    /** 按案例 id 与来源渠道定位社区条目：不同渠道同 id 条目互不串台 */
    private _findCommunityEntry(id: string | undefined, channelId: string | undefined): CommunityEntry | undefined {
        if (!id) return undefined;
        const channel = channelId ?? OFFICIAL_INSPIRATION_CHANNEL_ID;
        return this._community.find((item) => item.id === id && this._entryChannelId(item) === channel);
    }

    private _renderCards(): void {
        const cards = this.querySelector('[data-cards]');
        const featured = this.querySelector('[data-featured]');
        const gridHeading = this.querySelector<HTMLElement>('.inspiration-grid-heading');
        if (!cards || !featured || !gridHeading) return;
        const query = this._search.trim().toLocaleLowerCase();
        const languageMode = this._languageMode();
        const categories = new Set(['all']);
        const matching = this._mergedCardModels().filter((card) => {
            const item = card.source === 'case' ? card.item : card.entry;
            // 语言匹配为精确语义：“仅当前语言”要求案例声明支持界面语言；“全部语言”不过滤
            if (languageMode === 'current' && !item.languages.includes(this._locale)) return false;
            if (query) {
                const author = card.source === 'case' ? this._localize(card.item.author.name, item.languages) : '';
                const text = `${this._localize(item.title, item.languages)} ${this._localize(item.description, item.languages)} ${author}`;
                if (!text.toLocaleLowerCase().includes(query)) return false;
            }
            categories.add(item.category);
            if (card.source === 'case' && this._favorites.has(item.id)) categories.add('favorites');
            return true;
        });
        if (!categories.has(this._category)) this._category = 'all';
        this.querySelectorAll<HTMLButtonElement>('[data-category]').forEach((button) => {
            const category = button.dataset.category!;
            const active = category === this._category;
            button.hidden = !categories.has(category);
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
        });
        const visible = matching.filter((card) => {
            if (this._category === 'all') return true;
            if (this._category === 'favorites') return card.source === 'case' && this._favorites.has(card.item.id);
            return (card.source === 'case' ? card.item.category : card.entry.category) === this._category;
        });
        let highlight: { card: CardModel; thumbnail?: string } | undefined;
        if (!query) {
            for (const card of visible) {
                const thumbnail =
                    card.source === 'case' ? this._communityThumbnail(card.item.id) : card.entry.thumbnail;
                if (!highlight || thumbnail) highlight = { card, thumbnail };
                if (thumbnail) break;
            }
        }
        featured.innerHTML = highlight ? this._renderFeaturedCase(highlight.card, highlight.thumbnail) : '';
        gridHeading.hidden = !visible.length;
        cards.innerHTML = visible.length
            ? visible
                  .map((card) =>
                      card.source === 'case' ? this._renderCaseCard(card.item) : this._renderCommunityCard(card.entry)
                  )
                  .join('')
            : `<div class="inspiration-empty"><h2>${this._label('empty')}</h2><p>${this._label('emptyHint')}</p></div>`;
    }

    private _renderFeaturedCase(card: CardModel, thumbnail?: string): string {
        const item = card.source === 'case' ? card.item : card.entry;
        const title = this._localize(item.title, item.languages);
        const action = card.source === 'case' ? 'data-open' : 'data-community-open';
        const channelAttr =
            card.source === 'community' ? ` data-source-channel="${escapeHtml(this._entryChannelId(card.entry))}"` : '';
        return `<article class="inspiration-featured ${thumbnail ? 'has-thumbnail' : ''}">
            ${this._renderCover(item.category, title, thumbnail)}
            <div class="inspiration-featured-content">
                <div class="inspiration-featured-meta"><span>${this._label('featuredCase')}</span>${this._label(`category.${item.category}`)}</div>
                <h2>${escapeHtml(title)}</h2>
                <p>${escapeHtml(this._localize(item.description, item.languages))}</p>
                <button type="button" class="inspiration-featured-open" ${action}="${escapeHtml(item.id)}"${channelAttr} aria-label="${this._label('viewCase')}: ${escapeHtml(title)}">${this._label('viewCase')}${ARROW}</button>
            </div>
        </article>`;
    }

    /**
     * 案例封面。thumbnail 为社区清单的缩略图（主进程预取后的 data URL）；未声明或
     * 下载失败时为 undefined，显示内置默认封面。
     */
    private _renderCover(category: string, title: string, thumbnail?: string): string {
        const artwork = thumbnail
            ? `<img class="inspiration-cover-image" src="${escapeHtml(thumbnail)}" alt=""/>`
            : `<div class="inspiration-cover-window"><div class="inspiration-cover-dots"><i></i><i></i><i></i></div><div class="inspiration-cover-sheet"><div class="inspiration-cover-kicker">${this._label(`category.${category}`)}</div><strong>${escapeHtml(title)}</strong><div class="inspiration-cover-lines"><i></i><i></i></div><div class="inspiration-cover-art"><i></i><i></i><i></i><i></i><i></i></div></div></div>`;
        return `<div class="inspiration-cover inspiration-cover-${category}" aria-hidden="true">${artwork}</div>`;
    }

    /** 社区清单预取的缩略图按案例 id 关联：已装案例封面继承清单缩略图，下载安装后首页卡片不丢图 */
    private _communityThumbnail(id: string, channelId?: string): string | undefined {
        const entry = this._findCommunityEntry(id, channelId) ?? this._community.find((item) => item.id === id);
        return entry?.thumbnail;
    }

    private _renderCaseCard(item: InstalledCase): string {
        return `<article class="inspiration-card" data-case-id="${escapeHtml(item.id)}">
            <button type="button" class="inspiration-card-open" data-open="${escapeHtml(item.id)}" aria-label="${escapeHtml(this._localize(item.title, item.languages))}">
                ${this._renderCover(item.category, this._localize(item.title, item.languages), this._communityThumbnail(item.id, item.installedChannelId))}
                <div class="inspiration-card-body"><h2>${escapeHtml(this._localize(item.title, item.languages))}</h2><p>${escapeHtml(this._localize(item.description, item.languages))}</p></div>
            </button>
            <footer class="inspiration-card-footer"><span>${escapeHtml(this._localize(item.author.name, item.languages))}<span class="inspiration-dot">·</span>${this._label('artifactCount', { count: item.outputs.length })}</span><span class="inspiration-language-list">${this._renderLanguageBadges(item.languages)}</span><button type="button" class="inspiration-favorite ${this._favorites.has(item.id) ? 'active' : ''}" data-favorite="${escapeHtml(item.id)}" title="${this._label(this._favorites.has(item.id) ? 'unfavorite' : 'favorite')}" aria-label="${this._label(this._favorites.has(item.id) ? 'unfavorite' : 'favorite')}" aria-pressed="${this._favorites.has(item.id)}">${STAR}</button></footer>
        </article>`;
    }

    private _renderCommunityCard(entry: InspirationCommunityCaseCard): string {
        const channel = escapeHtml(this._entryChannelId(entry));
        return `<article class="inspiration-card" data-case-id="${escapeHtml(entry.id)}" data-source-channel="${channel}">
            <button type="button" class="inspiration-card-open" data-community-open="${escapeHtml(entry.id)}" data-source-channel="${channel}" aria-label="${escapeHtml(this._localize(entry.title, entry.languages))}">
                ${this._renderCover(entry.category, this._localize(entry.title, entry.languages), entry.thumbnail)}
                <div class="inspiration-card-body"><h2>${escapeHtml(this._localize(entry.title, entry.languages))}</h2><p>${escapeHtml(this._localize(entry.description, entry.languages))}</p></div>
            </button>
            <footer class="inspiration-card-footer"><span class="inspiration-community-badge">${this._label('community')}</span><span class="inspiration-language-list">${this._renderLanguageBadges(entry.languages)}</span></footer>
        </article>`;
    }

    /** 社区条目的动作按钮：未装显示下载 / 可更新显示更新 / 下载中·安装中显示进度 / 已完成 / 失败重试 */
    private _renderDownloadAction(entry: InspirationCommunityCaseCard, installState: InspirationInstallState): string {
        const state = this._downloads.get(entry.id);
        const channel = escapeHtml(this._entryChannelId(entry));
        if (!state) {
            const actionKey = installState === 'update-available' ? 'update' : 'download';
            return `<button type="button" class="inspiration-text-button" data-community-download="${escapeHtml(entry.id)}" data-source-channel="${channel}">${this._label(actionKey)}</button>`;
        }
        if (state.status === 'downloading' || state.status === 'installing') return this._renderDownloadProgress(state);
        if (state.status === 'done') return `<span>${this._label('installed')}</span>`;
        return `<span class="inspiration-download-failed" role="alert">${this._label('downloadFailed')}</span><button type="button" class="inspiration-text-button" data-community-download="${escapeHtml(entry.id)}" data-source-channel="${channel}">${this._label('retry')}</button>`;
    }

    private _renderDownloadProgress(state: CommunityDownloadState): string {
        const percent = state.totalBytes
            ? Math.min(100, Math.round((state.receivedBytes / state.totalBytes) * 100))
            : null;
        const label = state.status === 'installing' ? this._label('installing') : this._label('downloading');
        return `<div class="inspiration-download" data-community-state="${escapeHtml(state.caseId)}" role="status"><div class="inspiration-download-bar"${percent === null ? ' data-indeterminate' : ''}><i style="width: ${percent ?? 100}%"></i></div><span>${percent === null ? label : `${label} ${percent}%`}</span></div>`;
    }

    private _renderCommunityDetail(entry: InspirationCommunityCaseCard): string {
        const state = this._downloads.get(entry.id);
        const installState = this._installState(entry);
        const installed =
            installState === 'not-installed' ? null : this._cases.find((item) => item.id === entry.id) || null;
        // 详情页以本地已装版本为准：可更新条目显示当前版本，清单版本只在未安装时可见
        const version = installed ? installed.version : entry.version;
        const actionKey = installState === 'update-available' ? 'update' : 'download';
        const channel = escapeHtml(this._entryChannelId(entry));
        const downloadArea = !state
            ? `<button class="inspiration-button inspiration-primary" type="button" data-community-download="${escapeHtml(entry.id)}" data-source-channel="${channel}">${this._label(actionKey)}${ARROW}</button>`
            : state.status === 'downloading' || state.status === 'installing'
              ? this._renderDownloadProgress(state)
              : state.status === 'done'
                ? `<span>${this._label('installed')}</span>`
                : `<p class="inspiration-field-note" role="alert">${this._label('downloadFailed')}</p><button class="inspiration-button" type="button" data-community-download="${escapeHtml(entry.id)}" data-source-channel="${channel}">${this._label('retry')}</button>`;
        const title = escapeHtml(this._localize(entry.title, entry.languages));
        return `<section class="inspiration-detail">
            <header class="inspiration-detail-header"><button type="button" class="inspiration-back" data-back>${BACK}${this._label('back')}</button><div class="inspiration-detail-heading"><h1 class="inspiration-detail-title" title="${title}">${title}</h1><span class="inspiration-category-pill">${this._label(`category.${entry.category}`)}</span></div></header>
            <div class="inspiration-detail-body"><div class="inspiration-preview-column">${this._renderCover(entry.category, this._localize(entry.title, entry.languages), entry.thumbnail)}</div>
            <div class="inspiration-recipe-column"><p class="inspiration-description">${escapeHtml(this._localize(entry.description, entry.languages))}</p><p class="inspiration-author">${this._label('version', { version })}<span class="inspiration-dot">·</span><span class="inspiration-language-list">${this._renderLanguageBadges(entry.languages)}</span></p>
            <section class="inspiration-section"><h2>${this._label(actionKey)}</h2>${downloadArea}<p class="inspiration-field-note">${this._label('downloadHint')}</p></section>
            </div></div></section>`;
    }

    private _renderDetail(item: InstalledCase): string {
        // 预览页签与 previewEntries 一一对应：file 按扩展名预览，web 内嵌本地服务页面，command 点击后才执行
        const previewTabs = item.previewEntries
            .map((preview, index) => {
                const active = index === this._previewIndex;
                const label = escapeHtml(this._localize(preview.title, item.languages));
                return `<button type="button" data-preview="${index}" class="${active ? 'active' : ''}" aria-pressed="${active}">${label}</button>`;
            })
            .join('');
        const title = escapeHtml(this._localize(item.title, item.languages));
        const institution = item.institution
            ? `<span class="inspiration-dot">·</span>${escapeHtml(this._localize(item.institution.name, item.languages))}`
            : '';
        return `<section class="inspiration-detail${this._previewExpanded ? ' inspiration-detail--preview-expanded' : ''}">
            <header class="inspiration-detail-header"><button type="button" class="inspiration-back" data-back>${BACK}${this._label('back')}</button><div class="inspiration-detail-heading"><h1 class="inspiration-detail-title" title="${title}">${title}</h1><span class="inspiration-category-pill">${this._label(`category.${item.category}`)}</span></div><button type="button" class="inspiration-favorite ${this._favorites.has(item.id) ? 'active' : ''}" data-favorite="${escapeHtml(item.id)}" title="${this._label('favorite')}" aria-label="${this._label('favorite')}" aria-pressed="${this._favorites.has(item.id)}">${STAR}</button></header>
            <div class="inspiration-detail-body"><div class="inspiration-preview-column"><div class="inspiration-preview-header"><nav class="inspiration-preview-tabs" aria-label="${this._label('preview')}">${previewTabs}</nav>${this._renderPreviewActions()}</div><div class="inspiration-preview-stage" data-preview-stage></div><div class="inspiration-preview-toast" data-preview-toast role="alert"></div><div class="inspiration-preview-caption">${this._label('preview')}</div></div>
            <div class="inspiration-recipe-column"><p class="inspiration-description">${escapeHtml(this._localize(item.description, item.languages))}</p><p class="inspiration-author">${escapeHtml(this._localize(item.author.name, item.languages))}${institution}<span class="inspiration-dot">·</span>${this._label('version', { version: item.version })}<span class="inspiration-dot">·</span><span class="inspiration-language-list">${this._renderLanguageBadges(item.languages)}</span></p>
            ${item.recipe.skills.length ? `<section class="inspiration-section"><h2>${this._label('skills')}</h2><div class="inspiration-skill-list">${item.recipe.skills.map((skill) => `<code>${escapeHtml(skill.bundleName)} / ${escapeHtml(skill.name)}</code>`).join('')}</div></section>` : ''}
            ${this._renderInputs(item)}
            ${this._renderOutputs(item)}
            <section class="inspiration-section"><label class="inspiration-section-title" for="inspiration-prompt">${this._label('prompt')}</label><textarea id="inspiration-prompt" data-prompt rows="7">${escapeHtml(this._prompt)}</textarea><p class="inspiration-field-note">${this._label(item.template ? 'templateHint' : 'promptHint')}</p></section>
            <div class="inspiration-launch-status" data-status role="status" aria-live="polite"></div>
            <div class="inspiration-actions"><button class="inspiration-button inspiration-primary" type="button" data-launch="task">${this._label('makeYours')}${ARROW}</button></div><div data-target-container></div><p class="inspiration-field-note">${this._label('draftHint')}</p>
            </div></div></section>`;
    }

    /** 同步预览页签高亮（切换页签后调用，不整体重绘） */
    private _updatePreviewControls(): void {
        this.querySelectorAll<HTMLButtonElement>('[data-preview]').forEach((element) => {
            const active = Number(element.dataset.preview) === this._previewIndex;
            element.classList.toggle('active', active);
            element.setAttribute('aria-pressed', String(active));
        });
    }

    /** 当前是否处于预览区全屏状态（全屏元素就是本页的预览列） */
    private _isPreviewFullscreen(): boolean {
        const fullscreen = document.fullscreenElement as Element | null | undefined;
        const column = this.querySelector('.inspiration-preview-column');
        return !!fullscreen && !!column && fullscreen === column;
    }

    /** 预览区右上角操作按钮：放大（预览内容占满窗口）+ 全屏（预览区全屏） */
    private _renderPreviewActions(): string {
        const expanded = this._previewExpanded;
        const maximizeLabel = this._label(expanded ? 'restore' : 'maximize');
        const fullscreen = this._isPreviewFullscreen();
        const fullscreenLabel = this._label(fullscreen ? 'exitFullscreen' : 'fullscreen');
        return `<div class="inspiration-preview-actions"><button type="button" class="inspiration-preview-action" data-preview-maximize aria-pressed="${expanded}" title="${maximizeLabel}" aria-label="${maximizeLabel}">${expanded ? MAXIMIZE_EXIT_ICON : MAXIMIZE_ICON}<span>${maximizeLabel}</span></button><button type="button" class="inspiration-preview-action" data-preview-fullscreen aria-pressed="${fullscreen}" title="${fullscreenLabel}" aria-label="${fullscreenLabel}">${fullscreen ? FULLSCREEN_EXIT_ICON : FULLSCREEN_ICON}<span>${fullscreenLabel}</span></button></div>`;
    }

    /** 全屏状态变化（含 Esc 退出）时同步「全屏 / 退出全屏」按钮文案与图标 */
    private _handleFullscreenChange = (): void => {
        const button = this.querySelector<HTMLButtonElement>('[data-preview-fullscreen]');
        if (!button) return;
        const fullscreen = this._isPreviewFullscreen();
        if (button.getAttribute('aria-pressed') === String(fullscreen)) return;
        const label = this._t(`renderer.inspiration.${fullscreen ? 'exitFullscreen' : 'fullscreen'}`);
        button.setAttribute('aria-pressed', String(fullscreen));
        button.setAttribute('title', label);
        button.setAttribute('aria-label', label);
        button.innerHTML = `${fullscreen ? FULLSCREEN_EXIT_ICON : FULLSCREEN_ICON}<span>${escapeHtml(label)}</span>`;
    };

    /** 「放大 / 还原」：切换预览占满窗口的页内布局，不整体重绘（保留已加载的预览内容） */
    private _togglePreviewExpanded(): void {
        const detail = this.querySelector<HTMLElement>('.inspiration-detail');
        if (!detail) return;
        this._previewExpanded = !this._previewExpanded;
        detail.classList.toggle('inspiration-detail--preview-expanded', this._previewExpanded);
        const button = this.querySelector<HTMLButtonElement>('[data-preview-maximize]');
        if (!button) return;
        const label = this._t(`renderer.inspiration.${this._previewExpanded ? 'restore' : 'maximize'}`);
        button.setAttribute('aria-pressed', String(this._previewExpanded));
        button.setAttribute('title', label);
        button.setAttribute('aria-label', label);
        button.innerHTML = `${this._previewExpanded ? MAXIMIZE_EXIT_ICON : MAXIMIZE_ICON}<span>${escapeHtml(label)}</span>`;
    }

    /** 「全屏」：把预览区整体切入/退出全屏预览；Esc 由浏览器原生退出 */
    private async _togglePreviewFullscreen(): Promise<void> {
        const column = this.querySelector<HTMLElement>('.inspiration-preview-column');
        if (!column) return;
        try {
            if (this._isPreviewFullscreen()) await document.exitFullscreen?.();
            else await column.requestFullscreen?.();
        } catch {
            /* 全屏请求被拒绝时保持当前布局 */
        }
    }

    private _renderInputs(item: InspirationCase): string {
        if (!item.inputs.length) return '';
        return `<section class="inspiration-section"><h2>${this._label('sampleFiles')}</h2><div class="inspiration-input-list">${item.inputs.map((input) => `<div class="inspiration-input"><label for="inspiration-input-${input.id}">${escapeHtml(this._localize(input.label))}${input.required ? `<span class="inspiration-required">${this._label('required')}</span>` : ''}</label>${input.type === 'text' ? `<input id="inspiration-input-${input.id}" data-text-input="${input.id}" value="${escapeHtml(this._textInputs[input.id] || '')}"/>` : `<div class="inspiration-file-row"><span data-input-name="${input.id}">${escapeHtml(this._inputPaths[input.id]?.split(/[\\/]/).pop() || (input.samplePath ? this._t('renderer.inspiration.sampleFile', { name: input.samplePath.split('/').pop() || '' }) : this._t('renderer.inspiration.noFile')))}</span><button type="button" class="inspiration-text-button" data-input-file="${input.id}" id="inspiration-input-${input.id}">${this._label('chooseFile')}</button></div>${this._inputPaths[input.id] ? `<button type="button" class="inspiration-text-button" data-clear-input="${input.id}">${this._label('clearFile')}</button>` : ''}`}</div>`).join('')}</div></section>`;
    }

    /** 预期输出文件清单：只做说明，不承载任何预览动作 */
    private _renderOutputs(item: InspirationCase): string {
        if (!item.outputs.length) return '';
        return `<section class="inspiration-section"><h2>${this._label('outputs')}</h2><div class="inspiration-output-list">${item.outputs.map((output) => `<code>${escapeHtml(output)}</code>`).join('')}</div></section>`;
    }

    private async _loadPreview(): Promise<void> {
        const item = this._selected;
        const preview = item?.previewEntries[this._previewIndex];
        const stage = this.querySelector('[data-preview-stage]');
        const revision = ++this._previewRevision;
        this.querySelector('[data-preview-toast]')?.replaceChildren();
        // 离开当前页签就停止心跳：主进程在心跳超时后回收不再展示的预览进程
        this._stopWebPreviewHeartbeat();
        if (!item || !preview || !stage) return;
        // 旧 webview 必须先移除：仅从 DOM 摘掉的页面脚本仍会继续跑
        stage.replaceChildren();
        const caption = this.querySelector('.inspiration-preview-caption');
        if (caption) caption.textContent = this._t('renderer.inspiration.preview');
        this._previewSourcePath = preview.type === 'file' ? preview.path : '';
        const title = this._localize(preview.title, item.languages);
        if (preview.type === 'unsupported') {
            // 新版本清单带来的未知预览类型：只提示升级，不发起任何预览请求
            stage.innerHTML = `<div class="inspiration-status" role="status">${this._label('previewUnsupported', { type: preview.originalType })}</div>`;
            return;
        }
        if (preview.type === 'command') {
            // command 条目不自动执行：用户点击后才运行这条一次性命令
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'inspiration-button inspiration-primary';
            button.dataset.previewCommand = String(this._previewIndex);
            button.textContent = this._label('openEntry', { title });
            const holder = document.createElement('div');
            holder.className = 'inspiration-status';
            holder.append(button);
            stage.replaceChildren(holder);
            return;
        }
        stage.innerHTML = `<div class="inspiration-status" role="status">${this._label('loadingPreview')}</div>`;
        try {
            let url: string;
            if (preview.type === 'web') {
                url = (await window.inspirationAPI.startWebPreview(item.id, this._previewIndex)).url;
            } else {
                const result = await window.inspirationAPI.getPreview(item.id, preview.path);
                if (revision !== this._previewRevision || !this.isConnected) return;
                if (result.type === 'office') {
                    const prepared = await window.officeHostAPI.prepare(result.kind);
                    if (revision !== this._previewRevision || !this.isConnected) return;
                    if (!prepared) return this._renderPreviewFailure(stage, 'previewFailed');
                    if (caption) {
                        caption.textContent = this._t('renderer.inspiration.officePreview');
                        if (result.csvLimit)
                            caption.textContent += ' ' + this._t('renderer.inspiration.csvLimit', result.csvLimit);
                    }
                    const view = document.createElement('webview');
                    view.title = title;
                    view.setAttribute('partition', OPENDESK_OFFICE_PARTITION);
                    view.setAttribute('src', officePreviewUrl(result.kind, result.filePath));
                    view.addEventListener('did-fail-load', (event) => {
                        const failure = event as Event & { isMainFrame: boolean; errorCode: number };
                        if (!failure.isMainFrame || failure.errorCode === -3 || !view.isConnected) return;
                        this._renderPreviewFailure(stage, 'previewFailed');
                    });
                    stage.replaceChildren(view);
                    return;
                }
                if (result.type === 'markdown') {
                    // markdown 示例文档渲染为富文本（原始 HTML 一律按文字显示，图片不加载）
                    stage.innerHTML = renderInspirationMarkdown(result.content);
                    return;
                }
                if (result.type === 'image') {
                    const image = document.createElement('img');
                    image.className = 'inspiration-preview-image';
                    image.alt = title;
                    image.addEventListener('error', () => {
                        if (revision !== this._previewRevision || !image.isConnected) return;
                        this._renderPreviewFailure(stage, 'previewFailed');
                    });
                    image.src = result.url;
                    stage.replaceChildren(image);
                    return;
                }
                if (result.type === 'text') {
                    const content = document.createElement('pre');
                    content.textContent = result.content;
                    stage.replaceChildren(content);
                    return;
                }
                url = result.url;
            }
            if (revision !== this._previewRevision || !this.isConnected) return;
            // 运行态预览（案例 HTML 或本地 web 服务）：资源经自定义协议由主进程按需提供，
            // 复用内置浏览器内核执行脚本（如游戏 HTML）。独立持久化 partition 隔离站点数据；
            // 禁用 nodeIntegration，也不开 allowpopups。
            const view = document.createElement('webview');
            view.title = title;
            view.setAttribute('src', url);
            view.setAttribute('partition', INSPIRATION_PREVIEW_PARTITION);
            view.setAttribute('webpreferences', 'nodeIntegration=no,contextIsolation=yes');
            // 宿主样式进不到 guest 文档：每次页面就绪都注入细滚动条样式，替换默认的宽滚动条
            view.addEventListener('dom-ready', () => {
                const guest = view as HTMLElement & { insertCSS?: (css: string) => Promise<unknown> };
                if (typeof guest.insertCSS !== 'function') return;
                void Promise.resolve(guest.insertCSS(PREVIEW_SCROLLBAR_CSS)).catch(() => undefined);
            });
            stage.replaceChildren(view);
            if (preview.type === 'web') this._startWebPreviewHeartbeat(item.id, this._previewIndex);
        } catch (error) {
            if (revision !== this._previewRevision || !this.isConnected) return;
            const code = (error as { code?: string } | null)?.code;
            // 超过预览上限的产物重试也不会成功，直接给出明确说明；完整内容仍可在系统默认程序中打开
            if (code === 'fileTooLarge') {
                stage.innerHTML = `<div class="inspiration-status" role="alert"><p>${this._label('previewTooLarge')}</p><button class="inspiration-button" type="button" data-preview-external>${this._label('openInBrowser')}</button></div>`;
                return;
            }
            const messageKey =
                code === 'interpreterNotFound'
                    ? 'interpreterNotFound'
                    : code === 'previewStartFailed'
                      ? 'previewStartFailed'
                      : 'previewFailed';
            this._renderPreviewFailure(stage, messageKey);
        }
    }

    private _renderPreviewFailure(stage: Element, messageKey: string): void {
        stage.innerHTML = `<div class="inspiration-status" role="alert"><p>${this._label(messageKey)}</p><button class="inspiration-button" type="button" data-preview-retry>${this._label('retry')}</button></div>`;
    }

    /** web 预览展示期间定期心跳；主进程收不到心跳即回收预览进程 */
    private _startWebPreviewHeartbeat(caseId: string, entryIndex: number): void {
        this._stopWebPreviewHeartbeat();
        const revision = this._previewRevision;
        this._heartbeatTimer = window.setInterval(() => {
            if (revision !== this._previewRevision || !this.isConnected) {
                this._stopWebPreviewHeartbeat();
                return;
            }
            // 心跳失败不打断展示：预览进程退出时由主进程回收，用户可切回页签重试
            void window.inspirationAPI.heartbeatWebPreview(caseId, entryIndex).catch(() => undefined);
        }, PREVIEW_HEARTBEAT_MS);
    }

    private _stopWebPreviewHeartbeat(): void {
        if (this._heartbeatTimer === null) return;
        window.clearInterval(this._heartbeatTimer);
        this._heartbeatTimer = null;
    }

    /** 内嵌沙箱预览跑不了脚本与超限产物：交给系统默认程序（浏览器）打开完整内容 */
    private async _openPreviewExternal(caseId: string, assetPath: string): Promise<void> {
        const revision = this._previewRevision;
        try {
            await window.inspirationAPI.openPreviewExternal(caseId, assetPath);
        } catch {
            this._showPreviewError('previewExternalFailed', revision);
        }
    }

    private _showPreviewError(key: string, revision: number): void {
        if (revision !== this._previewRevision || !this.isConnected) return;
        const toast = this.querySelector('[data-preview-toast]');
        if (!toast) return;
        window.clearTimeout(this._previewToastTimer);
        toast.textContent = this._t(`renderer.inspiration.${key}`);
        this._previewToastTimer = window.setTimeout(() => {
            toast.replaceChildren();
            this._previewToastTimer = undefined;
        }, PREVIEW_TOAST_MS);
    }

    private _handleClick = (event: Event): void => {
        const button = (event.target as Element)?.closest<HTMLButtonElement>('button');
        if (!button || !this.contains(button)) return;
        if (button.hasAttribute('data-reload')) void this._load();
        if (button.hasAttribute('data-preview-retry')) void this._loadPreview();
        if (button.hasAttribute('data-preview-external')) {
            const item = this._selected;
            if (item && this._previewSourcePath) void this._openPreviewExternal(item.id, this._previewSourcePath);
        }
        if (button.dataset.category && !button.hidden && button.dataset.category !== this._category) {
            this._category = button.dataset.category;
            this._renderCards();
            const scroll = this.querySelector<HTMLElement>('.inspiration-scroll');
            if (scroll) scroll.scrollTop = 0;
        }
        if (button.dataset.languageMode) {
            // 胶囊二档切换：持久化用户选择，未知值回落到默认档位
            saveLanguageFilter(button.dataset.languageMode === 'all' ? 'all' : 'current');
            this.querySelectorAll<HTMLButtonElement>('[data-language-mode]').forEach((element) => {
                element.setAttribute('aria-pressed', String(element.dataset.languageMode === this._languageMode()));
            });
            this._renderCards();
        }
        if (button.dataset.favorite) {
            const id = button.dataset.favorite;
            if (this._favorites.has(id)) this._favorites.delete(id);
            else this._favorites.add(id);
            try {
                localStorage.setItem(FAVORITES_KEY, JSON.stringify([...this._favorites]));
            } catch {
                /* Browsing remains available when storage is full. */
            }
            if (this._selected) {
                button.classList.toggle('active', this._favorites.has(id));
                button.setAttribute('aria-pressed', String(this._favorites.has(id)));
            } else this._renderCards();
        }
        if (button.dataset.open) {
            // data-open 只承载已装案例；社区条目走 data-community-open，同 id 双条目时点击不产生歧义
            const id = button.dataset.open;
            this._selected = this._cases.find((item) => item.id === id) || null;
            if (!this._selected) return;
            this._previewIndex = 0;
            this._previewExpanded = false;
            this._prompt = this._localize(this._selected.recipe.prompt, this._selected.languages);
            this._inputPaths = {};
            this._textInputs = {};
            this._requestId = null;
            this._targetId = '';
            this._markCaseViewed(this._selected);
            this._render();
        }
        if (button.dataset.communityOpen) {
            const entry = this._findCommunityEntry(button.dataset.communityOpen, button.dataset.sourceChannel) || null;
            if (!entry) return;
            this._selectedCommunity = entry;
            this._render();
            // 只有未安装条目进入详情页即静默下载：下载中/安装中/已完成不重复触发，
            // 失败后再次进入自动重试；可更新条目等用户点更新按钮手动升级；
            // 完成后由 downloadsChanged 推送自动切换到已安装详情
            const state = this._downloads.get(entry.id);
            if ((!state || state.status === 'failed') && this._installState(entry) === 'not-installed') {
                void this._downloadCommunityCase(entry);
            }
        }
        if (button.hasAttribute('data-back') && !this._launching) {
            this._previewRevision += 1;
            this._stopWebPreviewHeartbeat();
            this._selected = null;
            this._selectedCommunity = null;
            this._previewExpanded = false;
            this._render();
        }
        if (button.dataset.preview !== undefined) {
            this._previewIndex = Number(button.dataset.preview);
            this._updatePreviewControls();
            void this._loadPreview();
        }
        if (button.hasAttribute('data-preview-maximize')) this._togglePreviewExpanded();
        if (button.hasAttribute('data-preview-fullscreen')) void this._togglePreviewFullscreen();
        if (button.dataset.previewCommand !== undefined && this._selected) {
            const revision = this._previewRevision;
            void window.inspirationAPI
                .runPreviewCommand(this._selected.id, Number(button.dataset.previewCommand))
                .catch((error: unknown) => {
                    const code = (error as { code?: string } | null)?.code;
                    this._showPreviewError(
                        code === 'interpreterNotFound' ? 'interpreterNotFound' : 'commandStartFailed',
                        revision
                    );
                });
        }
        if (button.dataset.inputFile && !this._launching) void this._chooseFile(button.dataset.inputFile);
        if (button.dataset.communityDownload) {
            const entry = this._findCommunityEntry(button.dataset.communityDownload, button.dataset.sourceChannel);
            if (entry) void this._downloadCommunityCase(entry);
        }
        if (button.dataset.communityDelete && this._selected?.id === button.dataset.communityDelete) {
            void this._deleteCommunityCase(this._selected.id, this._localize(this._selected.title));
        }
        if (button.dataset.clearInput && !this._launching) {
            delete this._inputPaths[button.dataset.clearInput];
            this._refreshInputs();
        }
        if (button.hasAttribute('data-target-picker') && !this._launching) void this._showTargets();
        if (button.dataset.launch) void this._launch(button.dataset.launch as LaunchAction);
    };

    private _handleInput = (event: Event): void => {
        const input = event.target as HTMLInputElement;
        if (input.hasAttribute('data-search')) {
            this._search = input.value;
            this._renderCards();
        }
        if (input.hasAttribute('data-prompt')) this._prompt = input.value;
        if (input.dataset.textInput) this._textInputs[input.dataset.textInput] = input.value;
    };

    private _handleChange = (event: Event): void => {
        const input = event.target as HTMLInputElement;
        if (input.hasAttribute('data-target')) this._targetId = input.value;
    };

    private _refreshInputs(): void {
        const section = this.querySelector('.inspiration-input-list')?.closest('.inspiration-section');
        if (section && this._selected) section.outerHTML = this._renderInputs(this._selected);
    }

    private async _chooseFile(inputId: string): Promise<void> {
        try {
            const paths = await window.fsAPI?.selectFile?.();
            if (paths?.length) {
                this._inputPaths[inputId] = paths[0];
                this._refreshInputs();
            }
        } catch {
            this._showStatus(this._t('renderer.inspiration.fileFailed'), true);
        }
    }

    private async _showTargets(): Promise<void> {
        const container = this.querySelector('[data-target-container]');
        if (!container) return;
        container.innerHTML = `<p class="inspiration-field-note">${this._label('loading')}</p>`;
        try {
            this._targets = await window.inspirationAPI.listTargets();
            if (!this._targets.length) {
                container.innerHTML = `<p class="inspiration-field-note">${this._label('noTasks')}</p>`;
                return;
            }
            this._targetId = this._targets[0].taskId;
            container.innerHTML = `<div class="inspiration-target"><select data-target aria-label="${this._label('chooseTask')}">${this._targets.map((target) => `<option value="${escapeHtml(target.taskId)}">${escapeHtml(target.title)}</option>`).join('')}</select><button type="button" class="inspiration-button" data-launch="attach">${this._label('addToTask')}</button></div>`;
        } catch {
            container.innerHTML = `<p class="inspiration-field-note" role="alert">${this._label('tasksFailed')}</p>`;
        }
    }

    /** 下载进度推送：安装完成要重拉案例列表，其余状态只刷新受影响的视图 */
    private _handleDownloadsChanged(states: CommunityDownloadState[]): void {
        this._downloads = new Map(states.map((state) => [state.caseId, state]));
        if (states.some((state) => state.status === 'done')) {
            void this._refreshInstalledCases();
            return;
        }
        if (this._selectedCommunity) {
            this._render();
            return;
        }
        if (this._selected) return;
        this._renderCards();
    }

    private async _refreshInstalledCases(): Promise<void> {
        try {
            this._cases = await window.inspirationAPI.listCases();
        } catch {
            return;
        }
        if (!this.isConnected) return;
        const entry = this._selectedCommunity;
        if (entry) {
            const installed = this._cases.find((item) => item.id === entry.id) || null;
            if (installed) {
                this._selectedCommunity = null;
                this._selected = installed;
                this._previewIndex = 0;
                this._previewExpanded = false;
                this._prompt = this._localize(installed.recipe.prompt, installed.languages);
                this._markCaseViewed(installed);
            }
            this._render();
            return;
        }
        if (!this._selected) this._renderCards();
    }

    private async _downloadCommunityCase(entry: CommunityEntry): Promise<void> {
        try {
            // 记录安装来源渠道（目录里每个条目携带自己的来源），历史视图据此归属展示
            await window.inspirationAPI.downloadCase(entry, entry.channelId ?? OFFICIAL_INSPIRATION_CHANNEL_ID);
            // 后续进度与结果都由 downloadsChanged 推送驱动
        } catch (error) {
            if ((error as { code?: string })?.code === 'downloadInProgress') return;
            // 条目本身来自主进程下发的清单，其余失败（如服务未配置）不阻塞目录浏览
        }
    }

    /**
     * 卸载社区案例：危险操作先过确认弹窗。删除成功后本地缓存立即失效并重拉案例列表，
     * 详情退回目录网格（downloadsChanged 推送有节流，先自行刷新避免界面残留已装状态）；
     * 删除被拒（下载中/已在别处卸载等）时刷新详情页状态提示条，不打断浏览。
     */
    private async _deleteCommunityCase(caseId: string, title: string): Promise<void> {
        const confirmed = await showConfirmModal({
            title: this._label('uninstallConfirmTitle'),
            message: escapeHtml(this._label('uninstallConfirm', { name: title })),
            confirmText: this._label('uninstall'),
            cancelText: this._label('cancel'),
            danger: true
        });
        if (!confirmed) return;
        try {
            await window.inspirationAPI.deleteCase(caseId);
            this._downloads.delete(caseId);
            this._selected = null;
            await this._refreshInstalledCases();
            this._render();
        } catch {
            this._showStatus(this._label('uninstallFailed'), true);
        }
    }

    /** 记录「打开详情」时间戳（三个使用时间戳之一）：仅社区安装的案例有记录，记录失败不影响浏览 */
    private _markCaseViewed(item: InstalledCase): void {
        if (item.installedChannelId === undefined) return;
        void window.inspirationAPI.markCaseViewed?.(item.id).catch(() => undefined);
    }

    private _showStatus(message: string, error = false): void {
        const status = this.querySelector<HTMLElement>('[data-status]');
        if (!status) return;
        status.textContent = message;
        status.classList.toggle('error', error);
    }

    private async _launch(action: LaunchAction): Promise<void> {
        const item = this._selected;
        if (!item || this._launching) return;
        if (!this._prompt.trim()) {
            this._showStatus(this._t('renderer.inspiration.promptRequired'), true);
            return;
        }
        for (const input of item.inputs) {
            if (!input.required) continue;
            const provided =
                input.type === 'text'
                    ? this._textInputs[input.id]?.trim()
                    : this._inputPaths[input.id] || input.samplePath;
            if (!provided) {
                this._showStatus(
                    this._t('renderer.inspiration.inputRequired', {
                        name: this._localize(input.label, item.languages)
                    }),
                    true
                );
                return;
            }
        }
        const request = {
            caseId: item.id,
            action,
            ...(action === 'attach' ? { targetTaskId: this._targetId } : {}),
            prompt: this._prompt,
            inputPaths: { ...this._inputPaths },
            inputValues: { ...this._textInputs },
            useSampleInputs: true
        };
        const signature = JSON.stringify(request);
        if (signature !== this._requestSignature || !this._requestId) {
            this._requestSignature = signature;
            this._requestId = crypto.randomUUID();
        }
        this._launching = true;
        this.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
            'button, input, textarea, select'
        ).forEach((element) => {
            element.disabled = true;
        });
        this._showStatus(this._t('renderer.inspiration.preparing'));
        try {
            await launchInspiration({ ...request, requestId: this._requestId });
            this._showStatus(this._t('renderer.inspiration.prepared'));
        } catch (error) {
            if ((error as { code?: string })?.code === 'invalidReceipt') this._requestId = null;
            this._showStatus(
                error instanceof Error ? error.message : this._t('renderer.inspiration.errorPrepare'),
                true
            );
        } finally {
            this._launching = false;
            this.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
                'button, input, textarea, select'
            ).forEach((element) => {
                element.disabled = false;
            });
        }
    }
}

if (!customElements.get('inspiration-page')) customElements.define('inspiration-page', InspirationPage);
