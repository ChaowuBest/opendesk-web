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
import { INSPIRATION_PREVIEW_PARTITION, localizeInspirationText, OFFICIAL_INSPIRATION_CHANNEL_ID } from '../common.js';
import type { CommunityDownloadState } from '../community.js';
import type { InspirationChannelView } from '../channels.js';
import { resolveInspirationInstallState, type InspirationInstallState } from '../catalog-common.js';
import { escapeHtml } from '../../../../common/utils/escape.js';
import { resolveRendererLocale } from '../../../../renderer/locale.js';
import { showConfirmModal } from '../../../../renderer/components/confirmModal';
import { createInspirationTranslator } from '../locale/renderer.js';
import { launchInspiration } from './launch.js';
import { renderInspirationMarkdown } from './markdown.js';
import inspirationCss from './styles.css?raw';

const FAVORITES_KEY = 'opendesk-inspiration-favorites';
const STAR =
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="m12 3 2.8 5.7 6.3.9-4.6 4.4 1.1 6.3-5.6-3-5.6 3 1.1-6.3L3 9.6l6.2-.9Z"/></svg>';
const ARROW =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6"/></svg>';

/**
 * 用户在本会话内选择的语言筛选（语言码或 'all'）；初始默认“全部语言”。
 * 放在模块级而非实例字段：inspiration-page 元素可能被复用/重建，会话内选择不应丢失。
 */
let sessionLanguageFilter = 'all';

/** 测试辅助：重置模块级会话语言筛选，避免用例间状态残留 */
export function resetInspirationSessionLanguageFilter(): void {
    sessionLanguageFilter = 'all';
}

/**
 * 用户在本会话内选中的灵感社区来源（渠道 id）；初始 undefined 表示未选择，
 * 校正逻辑会回落到第一个启用来源（通常是官方来源），全部禁用时回落「已安装」页签。
 * 放在模块级而非实例字段：inspiration-page 元素可能被复用/重建，会话内选择不应丢失。
 */
let sessionActiveChannelId: string | undefined;

/** 测试辅助：重置模块级会话来源选择，避免用例间状态残留 */
export function resetInspirationSessionChannelId(): void {
    sessionActiveChannelId = undefined;
}

/**
 * 固定「已安装」页签的哨兵 id（全局库视图）。
 * 渠道 id 由主进程按 UUID 派生，与该哨兵不会冲突；选择状态与渠道 id 共用
 * sessionActiveChannelId 存储，切换页签后跨页面重建保持。
 */
const INSTALLED_TAB_ID = 'installed';

/** web 预览的心跳间隔：主进程以 30 秒为窗口判定预览是否仍在展示，间隔取窗口的一半 */
const PREVIEW_HEARTBEAT_MS = 15_000;

type LaunchAction = 'task' | 'chat' | 'attach';

/** 已安装案例（内置 + 社区安装）：社区安装的带 installedChannelId（安装来源渠道） */
type InstalledCase = InspirationCase & { installedChannelId?: string };

/** 目录网格里的卡片来源：内置/已安装案例走完整详情，未安装社区条目走下载详情 */
type CardModel = { source: 'case'; item: InstalledCase } | { source: 'community'; entry: InspirationCommunityCaseCard };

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
    /** web 预览展示期间的定时心跳句柄；为 null 表示当前没有需要续期的预览进程 */
    private _heartbeatTimer: number | null = null;
    /** 当前预览资源在案例内的声明路径；外部打开按钮据此定位文件 */
    private _previewSourcePath = '';
    private _prompt = '';
    private _inputPaths: Record<string, string> = {};
    private _textInputs: Record<string, string> = {};
    private _useSamples = true;
    private _launching = false;
    private _requestId: string | null = null;
    private _requestSignature = '';
    private _targets: { taskId: string; title: string }[] = [];
    private _targetId = '';
    private _community: InspirationCommunityCaseCard[] = [];
    private _downloads = new Map<string, CommunityDownloadState>();
    private _downloadsUnsubscribe?: () => void;
    private _selectedCommunity: InspirationCommunityCaseCard | null = null;
    private _settingUnsubscribe?: () => void;
    /** 灵感社区来源页签列表（含禁用渠道，渲染时过滤）；渠道管理是可选增强，拉不到时保持空 */
    private _channels: InspirationChannelView[] = [];
    private _channelsUnsubscribe?: () => void;
    /** 当前停留的页签 id：某个启用渠道的 id，或 INSTALLED_TAB_ID（已安装页签）；undefined 时按官方来源加载 */
    private _activeChannelId: string | undefined;

    connectedCallback(): void {
        this.addEventListener('click', this._handleClick);
        this.addEventListener('input', this._handleInput);
        this.addEventListener('change', this._handleChange);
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
        if (this._cases.length) this._render();
        else void this._load();
    }

    disconnectedCallback(): void {
        this._previewRevision += 1;
        this._stopWebPreviewHeartbeat();
        this._settingUnsubscribe?.();
        this._downloadsUnsubscribe?.();
        this._downloadsUnsubscribe = undefined;
        this._channelsUnsubscribe?.();
        this._channelsUnsubscribe = undefined;
        this.removeEventListener('click', this._handleClick);
        this.removeEventListener('input', this._handleInput);
        this.removeEventListener('change', this._handleChange);
    }

    /**
     * 订阅渠道变更事件（设置界面增删/启停/改名来源后主进程广播）。
     * registry 桥未暴露或订阅失败时静默跳过：来源页签不会实时刷新，但目录浏览不受影响。
     */
    private async _subscribeChannels(): Promise<void> {
        try {
            const unsubscribe = await window.applicationRegistryAPI?.subscribeEvent?.(
                'inspiration',
                'channelsChanged',
                () => void this._loadChannels(false)
            );
            if (!this.isConnected) {
                unsubscribe?.();
                return;
            }
            this._channelsUnsubscribe = unsubscribe;
        } catch {
            this._channelsUnsubscribe = undefined;
        }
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

    /** 语言筛选选项：由当前渠道可见案例（含未安装社区条目）的 languages 并集生成，按首现顺序排列 */
    private _languageOptions(): string[] {
        const channelCases = this._activeChannelCases();
        const sources = [
            ...channelCases,
            ...this._community.filter((entry) => this._installState(entry) !== 'installed')
        ];
        const seen = new Set<string>();
        for (const source of sources) {
            for (const code of source.languages) seen.add(code);
        }
        return [...seen];
    }

    /** 生效语言筛选：默认“全部语言”；所选语言不在当前选项中时不按语言过滤 */
    private _effectiveLanguage(options: string[]): string {
        return options.includes(sessionLanguageFilter) ? sessionLanguageFilter : 'all';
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
            // 来源页签是可选增强：registry 桥未暴露时渠道列表保持空，社区目录仍按官方来源加载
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
     * 拉取灵感社区来源列表并校正当前生效来源。
     * 初载（initial 为 true）只更新数据，由调用方继续加载流程；之后由 channelsChanged
     * 事件触发：当前来源被删/禁时回落到第一个启用来源并重拉清单，否则仅重绘页签。
     */
    private async _loadChannels(initial: boolean): Promise<void> {
        try {
            const channels = await window.applicationRegistryAPI?.callMainWorld?.(
                'inspiration',
                'listInspirationChannels'
            );
            if (Array.isArray(channels)) this._channels = channels as InspirationChannelView[];
        } catch {
            // 渠道列表拉取失败：保留现有页签，目录浏览不受影响
        }
        const previous = this._activeChannelId;
        this._syncActiveChannel();
        if (initial || !this.isConnected) return;
        if (this._activeChannelId !== previous) {
            void this._loadCommunity();
            return;
        }
        this._render();
    }

    /**
     * 校正当前停留页签：会话选择失效（渠道被删/禁）时回落到第一个启用来源，「已安装」页签始终有效。
     * 全部来源被禁用时停留「已安装」页签（渠道列表非空代表用户主动全禁）；渠道列表为空的
     * 旧环境没有渠道管理，保持 undefined 按官方来源加载。
     */
    private _syncActiveChannel(): void {
        const enabled = this._channels.filter((channel) => channel.isEnabled);
        const preferred = sessionActiveChannelId;
        this._activeChannelId =
            preferred === INSTALLED_TAB_ID || enabled.some((channel) => channel.id === preferred)
                ? preferred
                : (enabled[0]?.id ?? (this._channels.length > 0 ? INSTALLED_TAB_ID : undefined));
    }

    /** 是否停留在「已安装」页签：全局库视图，只看已安装案例，不叠加社区清单 */
    private get _installedView(): boolean {
        return this._activeChannelId === INSTALLED_TAB_ID;
    }

    /** 当前生效渠道：渠道列表为空（旧环境/拉取失败）时按官方 */
    private get _channel(): string {
        // 已安装页签不渲染未安装条目，没有下载入口；防御性按官方，避免页签哨兵 id 被记进 channel.json
        if (this._installedView) return OFFICIAL_INSPIRATION_CHANNEL_ID;
        return this._activeChannelId ?? OFFICIAL_INSPIRATION_CHANNEL_ID;
    }

    /**
     * 当前页签可见的已安装案例。已安装页签是全局库视图：内置案例与所有渠道的
     * 社区案例都可见，不按归属过滤。渠道页签严格按安装来源渠道隔离：历史案例
     * （无渠道记录）按官方归属，跨渠道安装的案例回到各自来源的页签查看；
     * 来源渠道已被删除/禁用（悬空归属）的案例不在任何渠道页签兜底展示，
     * 只保留在「已安装」页签。渠道列表为空的旧环境退回完整库视图（全量展示）。
     */
    private _activeChannelCases(): InstalledCase[] {
        if (this._installedView) return this._cases;
        // 渠道列表为空（无渠道桥旧环境，此时页签 id 为 undefined）：没有可归属的渠道页签，全量展示不按归属过滤
        if (!this._channels.some((channel) => channel.isEnabled)) return this._cases;
        return this._cases.filter((item) => {
            const owner = item.installedChannelId ?? OFFICIAL_INSPIRATION_CHANNEL_ID;
            return owner === this._channel;
        });
    }

    /**
     * 按当前页签拉社区清单到 _community。已安装页签是纯库视图，不拉清单；
     * 来源不可用（被禁/被删）或桥未暴露时清空社区条目，内置案例照常工作。
     */
    private async _fetchCommunity(): Promise<void> {
        if (this._installedView) {
            this._community = [];
            return;
        }
        try {
            this._community = (await window.inspirationAPI?.getCommunityCatalog?.(this._activeChannelId)) ?? [];
        } catch {
            this._community = [];
        }
    }

    /** 按当前页签拉社区清单并重绘；切页签/来源变更后的目录刷新入口 */
    private async _loadCommunity(): Promise<void> {
        await this._fetchCommunity();
        if (!this.isConnected) return;
        this._render();
    }

    private _render(): void {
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
        const channelCases = this._activeChannelCases();
        // 待下载计数与卡片排除同口径：未安装与可更新的社区条目都算进目录规模
        const pending = this._community.filter((entry) => this._installState(entry) !== 'installed').length;
        const languageFilter = this._renderLanguageFilter();
        return `<section class="inspiration-catalog">
            <header class="inspiration-heading"><div><div class="inspiration-eyebrow">${this._label('eyebrow')}</div><h1>${this._label('title')}</h1><p>${this._label('subtitle')}</p></div><span class="inspiration-count">${this._label('caseCount', { count: channelCases.length + pending })}</span></header>
            ${this._renderChannels()}
            <div class="inspiration-toolbar"><nav class="inspiration-filters" aria-label="${this._label('categories')}">${categories.map((category) => `<button type="button" data-category="${category}" class="${this._category === category ? 'active' : ''}" aria-pressed="${this._category === category}">${category === 'favorites' ? STAR : ''}${this._label(`category.${category}`)}</button>`).join('')}</nav>${languageFilter}<label class="inspiration-search"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></svg><input data-search type="search" value="${escapeHtml(this._search)}" placeholder="${this._label('search')}" aria-label="${this._label('search')}"/></label></div>
            <div class="inspiration-scroll"><div class="inspiration-grid" data-cards></div><p class="inspiration-footnote">${this._label('catalogNote')}</p></div>
        </section>`;
    }

    /**
     * 来源页签：只要有启用来源就显示（单官方来源也显示「官方 | 已安装」两枚）。
     * 全部来源被禁用时仅剩「已安装」页签（默认停留其上）：它与来源启停无关，
     * 用户全禁来源时最需要的就是只看已安装的过滤入口，不应随之消失。
     * 渠道列表为空（无渠道桥旧环境/拉取失败）时隐藏页签，页面退回完整库视图。
     * 悬停提示展示来源地址，帮助用户区分多个自定义来源。
     * 末尾固定「已安装」页签：跨渠道的全局库视图（与插件市场的已安装页签同先例），带已装计数。
     */
    private _renderChannels(): string {
        const enabled = this._channels.filter((channel) => channel.isEnabled);
        // 渠道列表为空（无渠道桥旧环境/拉取失败）时不渲染页签；全禁时 buttons 为空串，导航仅剩已安装页签
        if (this._channels.length === 0) return '';
        const buttons = enabled
            .map(
                (channel) =>
                    `<button type="button" data-channel="${escapeHtml(channel.id)}" class="${this._activeChannelId === channel.id ? 'active' : ''}" aria-pressed="${this._activeChannelId === channel.id}" title="${escapeHtml(channel.url)}">${escapeHtml(channel.name)}</button>`
            )
            .join('');
        const installedTab = `<button type="button" data-channel="${INSTALLED_TAB_ID}" class="${this._installedView ? 'active' : ''}" aria-pressed="${this._installedView}">${this._label('installedTab')}<span class="inspiration-channel-count">${this._cases.length}</span></button>`;
        return `<nav class="inspiration-channels" aria-label="${this._label('channelTabs')}">${buttons}${installedTab}</nav>`;
    }

    /** 工具栏语言筛选下拉框：选项为“全部语言”加已加载案例的语言并集，单选，默认中文 */
    private _renderLanguageFilter(): string {
        const options = this._languageOptions();
        if (!options.length) return '';
        const selected = this._effectiveLanguage(options);
        const choices = [
            `<option value="all"${selected === 'all' ? ' selected' : ''}>${this._label('languageAll')}</option>`,
            ...options.map(
                (code) =>
                    `<option value="${escapeHtml(code)}"${code === selected ? ' selected' : ''}>${escapeHtml(this._languageName(code))}</option>`
            )
        ];
        return `<label class="inspiration-language-filter"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M4 12h16"/><ellipse cx="12" cy="12" rx="4.5" ry="8"/></svg><select data-language-select aria-label="${this._label('languages')}">${choices.join('')}</select></label>`;
    }

    private _renderCards(): void {
        const cards = this.querySelector('[data-cards]');
        if (!cards) return;
        const query = this._search.trim().toLocaleLowerCase();
        const channelCases = this._activeChannelCases();
        const models: CardModel[] = [
            ...channelCases.map((item) => ({ source: 'case' as const, item })),
            // 已装的社区条目不重复展示；清单比本地新时与已装卡片并列显示（更新入口）
            ...this._community
                .filter((entry) => this._installState(entry) !== 'installed')
                .map((entry) => ({ source: 'community' as const, entry }))
        ];
        const languageFilter = this._effectiveLanguage(this._languageOptions());
        const visible = models.filter((card) => {
            const id = card.source === 'case' ? card.item.id : card.entry.id;
            const category = card.source === 'case' ? card.item.category : card.entry.category;
            const languages = card.source === 'case' ? card.item.languages : card.entry.languages;
            const text =
                card.source === 'case'
                    ? `${this._localize(card.item.title, card.item.languages)} ${this._localize(card.item.description, card.item.languages)} ${this._localize(card.item.author.name, card.item.languages)}`
                    : `${this._localize(card.entry.title, card.entry.languages)} ${this._localize(card.entry.description, card.entry.languages)}`;
            if (this._category === 'favorites' && (card.source !== 'case' || !this._favorites.has(id))) return false;
            if (!['all', 'favorites'].includes(this._category) && category !== this._category) return false;
            // 语言匹配为精确语义：案例须支持所选语言才保留；选"全部语言"时不按语言过滤
            if (languageFilter !== 'all' && !languages.includes(languageFilter)) return false;
            return !query || text.toLocaleLowerCase().includes(query);
        });
        cards.innerHTML = visible.length
            ? visible
                  .map((card) =>
                      card.source === 'case' ? this._renderCaseCard(card.item) : this._renderCommunityCard(card.entry)
                  )
                  .join('')
            : `<div class="inspiration-empty"><h2>${this._label('empty')}</h2><p>${this._label('emptyHint')}</p></div>`;
    }

    /**
     * 案例封面。thumbnail 为社区清单的缩略图（主进程预取后的 data URL）；未声明或
     * 下载失败时为 undefined，显示内置默认封面。
     */
    private _renderCover(category: string, kindKey: 'recipe' | 'template', title: string, thumbnail?: string): string {
        if (thumbnail) {
            return `<div class="inspiration-cover inspiration-cover-${category}" aria-hidden="true"><img class="inspiration-cover-image" src="${escapeHtml(thumbnail)}" alt=""/><span class="inspiration-kind">${this._label(kindKey)}</span></div>`;
        }
        return `<div class="inspiration-cover inspiration-cover-${category}" aria-hidden="true"><div class="inspiration-cover-window"><div class="inspiration-cover-dots"><i></i><i></i><i></i></div><div class="inspiration-cover-sheet"><div class="inspiration-cover-kicker">${this._label(`category.${category}`)}</div><strong>${escapeHtml(title)}</strong><div class="inspiration-cover-lines"><i></i><i></i></div><div class="inspiration-cover-art"><i></i><i></i><i></i><i></i><i></i></div></div></div><span class="inspiration-kind">${this._label(kindKey)}</span></div>`;
    }

    private _renderCaseCard(item: InspirationCase): string {
        return `<article class="inspiration-card" data-case-id="${escapeHtml(item.id)}">
            <button type="button" class="inspiration-card-open" data-open="${escapeHtml(item.id)}" aria-label="${escapeHtml(this._localize(item.title, item.languages))}">
                ${this._renderCover(item.category, item.template ? 'template' : 'recipe', this._localize(item.title, item.languages))}
                <div class="inspiration-card-body"><h2>${escapeHtml(this._localize(item.title, item.languages))}</h2><p>${escapeHtml(this._localize(item.description, item.languages))}</p></div>
            </button>
            <footer class="inspiration-card-footer"><span>${escapeHtml(this._localize(item.author.name, item.languages))}<span class="inspiration-dot">·</span>${this._label('artifactCount', { count: item.outputs.length })}</span><span class="inspiration-language-list">${this._renderLanguageBadges(item.languages)}</span><button type="button" class="inspiration-favorite ${this._favorites.has(item.id) ? 'active' : ''}" data-favorite="${escapeHtml(item.id)}" title="${this._label(this._favorites.has(item.id) ? 'unfavorite' : 'favorite')}" aria-label="${this._label(this._favorites.has(item.id) ? 'unfavorite' : 'favorite')}" aria-pressed="${this._favorites.has(item.id)}">${STAR}</button></footer>
        </article>`;
    }

    private _renderCommunityCard(entry: InspirationCommunityCaseCard): string {
        return `<article class="inspiration-card" data-case-id="${escapeHtml(entry.id)}">
            <button type="button" class="inspiration-card-open" data-community-open="${escapeHtml(entry.id)}" aria-label="${escapeHtml(this._localize(entry.title, entry.languages))}">
                ${this._renderCover(entry.category, 'recipe', this._localize(entry.title, entry.languages), entry.thumbnail)}
                <div class="inspiration-card-body"><h2>${escapeHtml(this._localize(entry.title, entry.languages))}</h2><p>${escapeHtml(this._localize(entry.description, entry.languages))}</p></div>
            </button>
            <footer class="inspiration-card-footer"><span class="inspiration-community-badge">${this._label('community')}</span><span class="inspiration-language-list">${this._renderLanguageBadges(entry.languages)}</span>${this._renderDownloadAction(entry, this._installState(entry))}</footer>
        </article>`;
    }

    /** 社区条目的动作按钮：未装显示下载 / 可更新显示更新 / 下载中·安装中显示进度 / 已完成 / 失败重试 */
    private _renderDownloadAction(entry: InspirationCommunityCaseCard, installState: InspirationInstallState): string {
        const state = this._downloads.get(entry.id);
        if (!state) {
            const actionKey = installState === 'update-available' ? 'update' : 'download';
            return `<button type="button" class="inspiration-text-button" data-community-download="${escapeHtml(entry.id)}">${this._label(actionKey)}</button>`;
        }
        if (state.status === 'downloading' || state.status === 'installing') return this._renderDownloadProgress(state);
        if (state.status === 'done') return `<span>${this._label('installed')}</span>`;
        return `<span class="inspiration-download-failed" role="alert">${this._label('downloadFailed')}</span><button type="button" class="inspiration-text-button" data-community-download="${escapeHtml(entry.id)}">${this._label('retry')}</button>`;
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
        const downloadArea = !state
            ? `<button class="inspiration-button inspiration-primary" type="button" data-community-download="${escapeHtml(entry.id)}">${this._label(actionKey)}${ARROW}</button>`
            : state.status === 'downloading' || state.status === 'installing'
              ? this._renderDownloadProgress(state)
              : state.status === 'done'
                ? `<span>${this._label('installed')}</span>`
                : `<p class="inspiration-field-note" role="alert">${this._label('downloadFailed')}</p><button class="inspiration-button" type="button" data-community-download="${escapeHtml(entry.id)}">${this._label('retry')}</button>`;
        return `<section class="inspiration-detail">
            <header class="inspiration-detail-header"><button type="button" class="inspiration-back" data-back><span aria-hidden="true">←</span>${this._label('back')}</button><span>${this._label(`category.${entry.category}`)}</span></header>
            <div class="inspiration-detail-body"><div class="inspiration-preview-column">${this._renderCover(entry.category, 'recipe', this._localize(entry.title, entry.languages), entry.thumbnail)}</div>
            <div class="inspiration-recipe-column"><div class="inspiration-eyebrow">${this._label('community')}</div><h1>${escapeHtml(this._localize(entry.title, entry.languages))}</h1><p class="inspiration-description">${escapeHtml(this._localize(entry.description, entry.languages))}</p><p class="inspiration-author">${this._label('version', { version })}<span class="inspiration-dot">·</span><span class="inspiration-language-list">${this._renderLanguageBadges(entry.languages)}</span></p>
            <section class="inspiration-section"><h2>${this._label(actionKey)}</h2>${downloadArea}<p class="inspiration-field-note">${this._label('downloadHint')}</p></section>
            </div></div></section>`;
    }

    private _renderDetail(item: InstalledCase): string {
        // installedChannelId 标记案例安装自社区来源：仅这类已装案例提供卸载入口，内置案例不卸载
        const uninstallArea =
            item.installedChannelId !== undefined
                ? `<p class="inspiration-field-note"><button type="button" class="inspiration-text-button" data-community-delete="${escapeHtml(item.id)}">${this._label('uninstall')}</button></p>`
                : '';
        // 预览页签与 previewEntries 一一对应：file 按扩展名预览，web 内嵌本地服务页面，command 点击后才执行
        const previewTabs = item.previewEntries
            .map((preview, index) => {
                const active = index === this._previewIndex;
                const label = escapeHtml(this._localize(preview.title, item.languages));
                return `<button type="button" data-preview="${index}" class="${active ? 'active' : ''}" aria-pressed="${active}">${label}</button>`;
            })
            .join('');
        const institution = item.institution
            ? `<span class="inspiration-dot">·</span>${escapeHtml(this._localize(item.institution.name, item.languages))}`
            : '';
        return `<section class="inspiration-detail">
            <header class="inspiration-detail-header"><button type="button" class="inspiration-back" data-back><span aria-hidden="true">←</span>${this._label('back')}</button><span>${this._label(`category.${item.category}`)}</span><button type="button" class="inspiration-favorite ${this._favorites.has(item.id) ? 'active' : ''}" data-favorite="${escapeHtml(item.id)}" title="${this._label('favorite')}" aria-label="${this._label('favorite')}" aria-pressed="${this._favorites.has(item.id)}">${STAR}</button></header>
            <div class="inspiration-detail-body"><div class="inspiration-preview-column"><div class="inspiration-preview-heading"><span>${this._label('preview')}</span><div class="inspiration-preview-heading-side"><span class="inspiration-muted" data-preview-note></span><button type="button" class="inspiration-text-button" data-preview-external hidden title="${this._label('openInBrowser')}" aria-label="${this._label('openInBrowser')}">${this._label('openInBrowser')}</button></div></div><nav class="inspiration-preview-tabs" aria-label="${this._label('preview')}">${previewTabs}</nav><div class="inspiration-preview-stage" data-preview-stage></div><div class="inspiration-output-list"><span>${this._label('outputs')}</span>${item.outputs.map((output) => `<code>${escapeHtml(output)}</code>`).join('')}</div></div>
            <div class="inspiration-recipe-column"><div class="inspiration-eyebrow">${this._label(item.template ? 'template' : 'recipe')}</div><h1>${escapeHtml(this._localize(item.title, item.languages))}</h1><p class="inspiration-description">${escapeHtml(this._localize(item.description, item.languages))}</p><p class="inspiration-author">${escapeHtml(this._localize(item.author.name, item.languages))}${institution}<span class="inspiration-dot">·</span>${this._label('version', { version: item.version })}<span class="inspiration-dot">·</span><span class="inspiration-language-list">${this._renderLanguageBadges(item.languages)}</span></p>
            <div class="inspiration-agent"><strong>${this._label('mainAgent')}</strong><span>${this._label(item.recipe.agentRef ? 'reservedExpert' : 'mainAgentHint')}</span></div>
            ${item.recipe.skills.length ? `<section class="inspiration-section"><h2>${this._label('skills')}</h2><div class="inspiration-skill-list">${item.recipe.skills.map((skill) => `<code>${escapeHtml(skill.bundleName)} / ${escapeHtml(skill.name)}</code>`).join('')}</div></section>` : ''}
            ${this._renderInputs(item)}
            <section class="inspiration-section"><label class="inspiration-section-title" for="inspiration-prompt">${this._label('prompt')}</label><textarea id="inspiration-prompt" data-prompt rows="7">${escapeHtml(this._prompt)}</textarea><p class="inspiration-field-note">${this._label(item.template ? 'templateHint' : 'promptHint')}</p></section>
            <div class="inspiration-launch-status" data-status role="status" aria-live="polite"></div>
            <div class="inspiration-actions"><button class="inspiration-button inspiration-primary" type="button" data-launch="task">${this._label('makeYours')}${ARROW}</button><button class="inspiration-button" type="button" data-launch="chat">${this._label('sendToChat')}</button><button class="inspiration-button inspiration-secondary" type="button" data-target-picker>${this._label('sendToTask')}</button></div><div data-target-container></div><p class="inspiration-field-note">${this._label('draftHint')}</p>${uninstallArea}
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

    private _renderInputs(item: InspirationCase): string {
        if (!item.inputs.length) return '';
        const hasSamples = item.inputs.some((input) => input.samplePath);
        return `<section class="inspiration-section"><h2>${this._label('inputs')}</h2>${hasSamples ? `<label class="inspiration-sample-toggle"><input type="checkbox" data-use-samples ${this._useSamples ? 'checked' : ''}/><span>${this._label('useSamples')}</span></label>` : ''}<div class="inspiration-input-list">${item.inputs.map((input) => `<div class="inspiration-input"><label for="inspiration-input-${input.id}">${escapeHtml(this._localize(input.label))}${input.required ? `<span class="inspiration-required">${this._label('required')}</span>` : ''}</label>${input.type === 'text' ? `<input id="inspiration-input-${input.id}" data-text-input="${input.id}" value="${escapeHtml(this._textInputs[input.id] || '')}"/>` : `<div class="inspiration-file-row"><span data-input-name="${input.id}">${escapeHtml(this._inputPaths[input.id]?.split(/[\\/]/).pop() || (this._useSamples && input.samplePath ? this._t('renderer.inspiration.sampleFile', { name: input.samplePath.split('/').pop() || '' }) : this._t('renderer.inspiration.noFile')))}</span><button type="button" class="inspiration-text-button" data-input-file="${input.id}" id="inspiration-input-${input.id}">${this._label('chooseFile')}</button></div>${this._inputPaths[input.id] ? `<button type="button" class="inspiration-text-button" data-clear-input="${input.id}">${this._label('clearFile')}</button>` : ''}`}</div>`).join('')}</div></section>`;
    }

    private async _loadPreview(): Promise<void> {
        const item = this._selected;
        const preview = item?.previewEntries[this._previewIndex];
        const stage = this.querySelector('[data-preview-stage]');
        const revision = ++this._previewRevision;
        // 离开当前页签就停止心跳：主进程在心跳超时后回收不再展示的预览进程
        this._stopWebPreviewHeartbeat();
        if (!item || !preview || !stage) return;
        // 旧 webview 必须先移除：仅从 DOM 摘掉的页面脚本仍会继续跑
        stage.replaceChildren();
        this._previewSourcePath = preview.type === 'file' ? preview.path : '';
        // 「在浏览器中打开」只对案例包内的示例文件有意义
        this.querySelector('[data-preview-external]')?.toggleAttribute('hidden', preview.type !== 'file');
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
            // PDF 需要启用内置 PDF 查看器（plugins），其余隔离设置与案例 HTML 一致
            let plugins = false;
            if (preview.type === 'web') {
                url = (await window.inspirationAPI.startWebPreview(item.id, this._previewIndex)).url;
            } else {
                const result = await window.inspirationAPI.getPreview(item.id, preview.path);
                if (result.type === 'markdown') {
                    if (revision !== this._previewRevision || !this.isConnected) return;
                    // markdown 示例文档渲染为富文本（原始 HTML 一律按文字显示，图片不加载）
                    stage.innerHTML = renderInspirationMarkdown(result.content);
                    return;
                }
                if (result.type === 'image') {
                    if (revision !== this._previewRevision || !this.isConnected) return;
                    const image = document.createElement('img');
                    image.className = 'inspiration-preview-image';
                    image.alt = title;
                    image.src = result.url;
                    stage.replaceChildren(image);
                    return;
                }
                if (result.type === 'text' || result.type === 'csv') {
                    if (revision !== this._previewRevision || !this.isConnected) return;
                    const content = document.createElement('pre');
                    content.textContent = result.content;
                    stage.replaceChildren(content);
                    return;
                }
                url = result.url;
                plugins = result.type === 'pdf';
            }
            if (revision !== this._previewRevision || !this.isConnected) return;
            // 运行态预览（案例 HTML、PDF 或本地 web 服务）：资源经自定义协议由主进程按需提供，
            // 复用内置浏览器内核执行脚本（如游戏 HTML）。独立持久化 partition 隔离站点数据；
            // 禁用 nodeIntegration，也不开 allowpopups。
            const view = document.createElement('webview');
            view.title = title;
            view.setAttribute('src', url);
            view.setAttribute('partition', INSPIRATION_PREVIEW_PARTITION);
            view.setAttribute('webpreferences', `nodeIntegration=no,contextIsolation=yes${plugins ? ',plugins' : ''}`);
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
            stage.innerHTML = `<div class="inspiration-status" role="alert"><p>${this._t(`renderer.inspiration.${messageKey}`)}</p><button class="inspiration-button" type="button" data-preview-retry>${this._label('retry')}</button></div>`;
        }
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
        try {
            await window.inspirationAPI.openPreviewExternal(caseId, assetPath);
        } catch {
            this._showStatus(this._t('renderer.inspiration.previewExternalFailed'), true);
        }
    }

    private _handleClick = (event: Event): void => {
        const button = (event.target as Element)?.closest<HTMLButtonElement>('button');
        if (!button || !this.contains(button)) return;
        if (button.hasAttribute('data-reload')) void this._load();
        if (button.hasAttribute('data-preview-retry')) void this._loadPreview();
        if (button.dataset.channel) {
            const channelId = button.dataset.channel;
            if (channelId !== this._activeChannelId) {
                // 切换来源：会话内记住选择；详情态属于具体条目，回到目录视图重新加载
                sessionActiveChannelId = channelId;
                this._activeChannelId = channelId;
                this._selected = null;
                this._selectedCommunity = null;
                // 先重绘让页签立即高亮，清单数据到达后由 _loadCommunity 再整体刷新
                this._render();
                void this._loadCommunity();
            }
        }
        if (button.hasAttribute('data-preview-external')) {
            const item = this._selected;
            if (item && this._previewSourcePath) void this._openPreviewExternal(item.id, this._previewSourcePath);
        }
        if (button.dataset.category) {
            this._category = button.dataset.category;
            this.querySelectorAll<HTMLButtonElement>('[data-category]').forEach((element) => {
                const active = element.dataset.category === this._category;
                element.classList.toggle('active', active);
                element.setAttribute('aria-pressed', String(active));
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
            this._prompt = this._localize(this._selected.recipe.prompt, this._selected.languages);
            this._inputPaths = {};
            this._textInputs = {};
            this._useSamples = true;
            this._requestId = null;
            this._targetId = '';
            this._markCaseViewed(this._selected);
            this._render();
        }
        if (button.dataset.communityOpen) {
            const entry = this._community.find((item) => item.id === button.dataset.communityOpen) || null;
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
            this._render();
        }
        if (button.dataset.preview !== undefined) {
            this._previewIndex = Number(button.dataset.preview);
            this._updatePreviewControls();
            void this._loadPreview();
        }
        if (button.dataset.previewCommand !== undefined && this._selected) {
            // command 条目由用户主动点击触发；失败原因显示在状态条，不打断浏览
            const caseId = this._selected.id;
            void window.inspirationAPI
                .runPreviewCommand(caseId, Number(button.dataset.previewCommand))
                .catch((error: unknown) => {
                    const code = (error as { code?: string } | null)?.code;
                    this._showStatus(
                        this._t(
                            `renderer.inspiration.${code === 'interpreterNotFound' ? 'interpreterNotFound' : 'commandStartFailed'}`
                        ),
                        true
                    );
                });
        }
        if (button.dataset.inputFile && !this._launching) void this._chooseFile(button.dataset.inputFile);
        if (button.dataset.communityDownload) {
            const entry = this._community.find((item) => item.id === button.dataset.communityDownload);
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
        if (input.hasAttribute('data-language-select')) {
            // 下拉框单选：所选语言在本会话内保持，未识别值回落到不过滤
            sessionLanguageFilter = input.value || 'all';
            this._renderCards();
        }
        if (input.hasAttribute('data-use-samples')) {
            this._useSamples = input.checked;
            this._refreshInputs();
        }
        if (input.hasAttribute('data-target')) this._targetId = input.value;
    };

    private _refreshInputs(): void {
        const section =
            this.querySelector('[data-use-samples]')?.closest('.inspiration-section') ||
            this.querySelector('.inspiration-input-list')?.closest('.inspiration-section');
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
                this._prompt = this._localize(installed.recipe.prompt, installed.languages);
                this._markCaseViewed(installed);
            }
            this._render();
            return;
        }
        if (!this._selected) this._renderCards();
    }

    private async _downloadCommunityCase(entry: InspirationCommunityCaseCard): Promise<void> {
        try {
            // 记录安装来源渠道，渠道页签据此过滤展示
            await window.inspirationAPI.downloadCase(entry, this._channel);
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
                    : this._inputPaths[input.id] || (this._useSamples && input.samplePath);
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
            useSampleInputs: this._useSamples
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
