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

import './statustags';
import { updateDropdownSelect } from './dropdown-select.js';
import { ElasticToolbarWidget } from './toolbar.ts';
import {
    showConfirmModal,
    bindOverlayDismiss,
    MODAL_CSS,
    renderIcon,
    CLOSE_SVG,
    detectDarkMode,
    MODAL_ANIM_DURATION_OUT
} from './confirmModal.ts';
import { showFeedbackModal } from './feedbackModal.ts';
import { showContextUsageModal } from './contextUsageModal.ts';
import { displayTaskName, createRendererTranslator, onLocalePacksChanged, resolveRendererLocale } from '../locale.ts';
import { formatSidebarTaskDate, measureTimeColumnWidth, usableIntlLocale } from '../sidebarTimeColumn.js';
import { automationTaskIds } from '../../common/automation.js';
import { busyTaskRoots, isTaskTreeBusy, resolveRootTaskId, taskParentMap } from '../../common/utils/taskRoot.js';
import { escapeHtml } from '../../common/utils/escape.js';
import { CHEVRON_RIGHT_SVG } from '../../common/ui-icons.js';
import { isApplicationVisibleInMenu } from '../utils/application-visibility.ts';
import { fixedLayerOrigin, visibleViewportRect } from '../utils/window-frame.js';
import { formatHomePath, getSystemHomePath } from '../utils/format.js';
import { initFeatureState, isFeatureDisabled, isApplicationDisabledByFeature, onFeaturesChanged } from '../features.js';
import {
    buildSidebarTaskGroups,
    countGroupRunningTasks,
    countGroupUnreadTasks,
    getTaskActivityTimestamp,
    selectVisibleRootTasks,
    getSidebarRunningTasks,
    getSidebarTaskStatus,
    normalizeWorkspace
} from '../sidebarTaskGroups.js';
import { BROWSER_ACTIVE_ICON_PRUNE_INTERVAL_MS, pruneBrowserActiveTasks } from '../browserActiveIndicators.ts';
import { captureSidebarScrollState, restoreSidebarScrollState } from '../sidebarScrollState.js';
import { attachSidebarSwipeDelete } from '../sidebarSwipeDelete.js';
import { attachSidebarMultiSelect } from '../sidebarMultiSelectController.js';
import { ctrlToggleId, rangeByAnchor } from '../sidebarMultiSelect.js';
import { TaskListRefreshScheduler } from './taskListRefreshScheduler.js';
import { TaskSearchDialog } from './taskSearchDialog.js';
import { createInspirationAppEntry } from '../../main/applications/inspiration/renderer/app-entry.js';

const TASK_PAGE_SIZE = 30;
const HISTORY_SUBTASK_PREVIEW_SIZE = 3;
/** 收起态最近任务菜单的条目上限：运行中任务优先占位，剩余额度补最近任务 */
const RECENT_TASKS_MENU_LIMIT = 10;
const TASK_VIEW_STORAGE_KEY = 'opendesk-sidebar-task-view';
// Keep the existing storage key so saved favorites become pins automatically.
const PINNED_TASKS_STORAGE_KEY = 'od_favorited_tasks';
const READ_COMPLETIONS_STORAGE_KEY = 'opendesk-sidebar-read-completions';
const TRACK_COMPLETIONS_SINCE_STORAGE_KEY = 'opendesk-sidebar-track-completions-since';
/** 默认品牌名；插件声明 appearance capability 后可通过 setAppTitle 覆盖 */
const DEFAULT_APP_TITLE = 'OpenDesk';

function generateChallengeCode() {
    const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    let code = '';
    for (let i = 0; i < 6; i++) {
        code += chars[Math.floor(Math.random() * chars.length)];
    }
    return code;
}

const HISTORY_ICON_PATHS = {
    folder:
        '<path class="sb-folder-closed" d="M3.5 9V6.8a2 2 0 0 1 2-2H9l2 2h7.5a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V9Zm0 1h17"/>' +
        '<path class="sb-folder-open" d="M3.5 17.5V6.8a2 2 0 0 1 2-2H9l2 2h7a2 2 0 0 1 2 2v1.5M5.2 20h12.5a2 2 0 0 0 1.8-1.2l2.3-6.7a1.3 1.3 0 0 0-1.2-1.7H8.7a2 2 0 0 0-1.8 1.1l-3 5.9A1.8 1.8 0 0 0 5.2 20Z"/>',
    task: '<path d="M5.5 17.3 4 20l4-1.6c1.2.5 2.5.7 4 .7 4.5 0 8-3.1 8-7s-3.5-7-8-7-8 3.1-8 7c0 2 .6 3.6 1.5 5.2Z"/>',
    pin: '<g transform="rotate(42 12 12)"><path class="sb-history-pin-head" d="M8.5 3.5h7a1 1 0 0 1 1 1v1.3l-1.7 1.5v4.1l1.5 2.1V15H7.7v-1.5l1.5-2.1V7.3L7.5 5.8V4.5a1 1 0 0 1 1-1Z"/><path d="M12 15v6"/></g>',
    calendar:
        '<rect class="sb-calendar-frame" x="3.5" y="5" width="17" height="15.5" rx="2.5"/>' +
        '<path d="M3.5 9.5h17M8.5 3.5V7M15.5 3.5V7"/>',
    trash: '<path d="M4.5 7h15m-10-2V3.8h5V5M6.5 7l.9 11.4a2 2 0 0 0 2 1.8h5.2a2 2 0 0 0 2-1.8L17.5 7m-7.3 3.5v6m3.6-6v6"/>',
    globe: '<circle cx="12" cy="12" r="8.5"/><ellipse cx="12" cy="12" rx="3.5" ry="8.5"/><path d="M3.5 12h17"/>',
    running: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 1.8"/>',
    fail: '<path d="m7.5 7.5 9 9m0-9-9 9"/>',
    ask: '<circle cx="12" cy="12" r="8"/><path d="M9.7 9.3a2.4 2.4 0 1 1 3.6 2.1c-.8.5-1.3 1-1.3 1.8m0 2.7h.01"/>',
    success: '<path d="m5.5 12.5 4.2 4.2 8.8-9.4"/>',
    stopped: '<rect x="7" y="7" width="10" height="10" rx="2"/>',
    pending: '<circle cx="12" cy="12" r="7"/>',
    // 归档箱：与置顶的图钉同级，用于"已归档"分组标题
    archive:
        '<rect x="3.5" y="4.5" width="17" height="4.5" rx="1.3"/>' +
        '<path d="M5 9v9.2a1.8 1.8 0 0 0 1.8 1.8h10.4a1.8 1.8 0 0 0 1.8-1.8V9M10 13h4"/>',
    unarchive: '<path d="M4 11v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8M4 12h4l1 3h6l1-3h4M12 11V3m-4 4 4-4 4 4"/>',
    // 垂直三点：与置顶按钮并排，点击后弹出与右键相同的任务菜单。
    // 用圆点填充而非描边，12/19/5 三个 cy 的间距按 14px 下可辨认的极限取值。
    more: '<circle cx="12" cy="5" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.6" fill="currentColor" stroke="none"/>'
};

function historyIcon(name, className = '', label = '') {
    const accessibility = label ? `role="img" aria-label="${escapeHtml(label)}"` : 'aria-hidden="true"';
    return `<svg class="sb-history-icon${className ? ` ${className}` : ''}" width="14" height="14" viewBox="0 0 24 24"
        fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
        ${accessibility} focusable="false">${HISTORY_ICON_PATHS[name]}</svg>`;
}

/** 运行中的转圈：单个圆环（浅色轨道 + 红色旋转弧），由 CSS 绘制，不再叠加图标自带的圆圈 */
function spinnerIcon(label = '') {
    const accessibility = label ? `role="img" aria-label="${escapeHtml(label)}"` : 'aria-hidden="true"';
    return `<span class="sb-running-spinner" ${accessibility}></span>`;
}

/**
 * 任务状态图标：任务历史行、子任务分支与收起态最近任务菜单共用同一套视觉语言。
 * 运行中为单圈转环；等待确认/需补充信息（未读）/失败/未读完成各有专属图标。
 *
 * `showSettledStatus` 区分两种已定型状态的画法：
 * - 任务历史行与菜单是结果流，只有未读结果才值得强调，已读完成回落气泡图标；
 * - 子任务行右侧本来就有状态文案，图标始终表达当前状态（完成对勾 / 停止 / 未开始）。
 */
function taskStatusIcon(status, { unread = false, label = '', unreadLabel = '', showSettledStatus = false } = {}) {
    if (status === 'running') return spinnerIcon(label);
    if (status === 'waiting') return historyIcon('running', 'sb-task-result', label);
    if (status === 'blocked' || (status === 'ask' && (unread || showSettledStatus))) {
        return historyIcon('ask', 'sb-task-result is-question', label);
    }
    if (status === 'fail') return historyIcon('fail', 'sb-task-result is-failed', label);
    if (unread) return historyIcon('success', 'sb-task-result is-unread', unreadLabel || label);
    if (showSettledStatus && (status === 'success' || status === 'stopped' || status === 'pending')) {
        return historyIcon(status, 'sb-task-result', label);
    }
    return historyIcon('task', 'sb-history-task-icon');
}

const TASK_STATUS_LABELS = {
    running: 'renderer.sidebar.running',
    waiting: 'renderer.sidebar.waiting',
    fail: 'renderer.sidebar.historyStatusFailed',
    ask: 'renderer.sidebar.historyStatusNeedsInput',
    success: 'renderer.sidebar.historyStatusCompleted',
    stopped: 'renderer.sidebar.historyStatusStopped',
    pending: 'renderer.sidebar.historyStatusPending',
    blocked: 'goal.label.status.blocked'
};

const THEME_SUN_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`;
const THEME_MOON_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
const THEME_CONTRAST_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18V3z" fill="currentColor" stroke="none"/></svg>`;
const FEEDBACK_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.4V15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h9.6"/><circle class="sb-feedback-dot" cx="19.4" cy="5.6" r="2.9" stroke="none"/></svg>`;
const THEME_ICON_MAP = { light: THEME_SUN_SVG, dark: THEME_MOON_SVG, system: THEME_CONTRAST_SVG };
const AUTOMATION_NAV_ICON =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 1.8"/></svg>';
// 「标为已读」图标：信封右下角让位给对勾，比 fa-check-double 更贴近“已读”语义。
const MARK_READ_ICON = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M20.5 12V6.5A2.5 2.5 0 0 0 18 4H6a2.5 2.5 0 0 0-2.5 2.5v11A2.5 2.5 0 0 0 6 20h7"/>
    <path d="m3.5 7.2 8 5.3a1.8 1.8 0 0 0 2 0l7.5-5.3"/>
    <path d="m14.5 17.4 2.2 2.2 4.6-5"/>
</svg>`;
const APPS_NAV_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="3" y="3" width="7" height="7" rx="3.5"/><rect x="14" y="3" width="7" height="7" rx="3.5"/>
    <rect x="14" y="14" width="7" height="7" rx="3.5"/><rect x="3" y="14" width="7" height="7" rx="3.5"/>
</svg>`;
const THEME_CYCLE = ['light', 'dark', 'system'];
const THEME_LABEL_KEY = {
    light: 'renderer.sidebar.themeLight',
    dark: 'renderer.sidebar.themeDark',
    system: 'renderer.sidebar.themeSystem'
};

class SideBar extends HTMLElement {
    static get observedAttributes() {
        return ['data-collapsed'];
    }

    constructor() {
        super();

        /**
         * The current task id
         * @type {string | null}
         */
        this.currentTaskId = null;
        this.taskList = [];
        /** 正在等待用户确认的任务 ID 集合 */
        this._waitingTaskIds = new Set();
        /** 浏览器处于活跃状态的任务 ID 集合 */
        this._browserActiveTaskIds = new Set();
        /** taskId -> 最后一次确认浏览器活跃的时间戳，用于过期兜底清理 */
        this._browserActiveAt = new Map();
        /** 浏览器活跃图标过期扫描定时器 */
        this._browserActivePruneTimer = null;
        this._appListUnsubscribe = null;
        this._settingUnsubscribe = null;
        this._taskListUnsubscribe = null;
        this._developerMode = false;
        this._experimentalFeatures = {};
        this._bottomToolbar = null;
        this._localeSetting = undefined;
        this._t = createRendererTranslator(this._localeSetting);
        /**
         * 时间列渲染与测量共用的 locale（唯一来源，由 reloadTaskList 每次重渲染时刷新）。
         *
         * 不走系统 locale：Intl 在 locale 为 [] / undefined 时取 navigator.language，
         * app 语言切换不会改变它，于是「界面 en-US + 系统 zh-CN」会按 en-US 量宽度、
         * 却渲染 zh-CN 的时间。这里统一用 app locale；但它必须是 Chromium 的 Intl 认识
         * 的 tag，否则 toLocaleTimeString 直接抛 RangeError（语言包是可安装的，
         * 例如 pack 装了一个 Intl 不支持的方言 tag），因此先用 supportedLocalesOf 过一遍。
         */
        this._timeLocale = usableIntlLocale(resolveRendererLocale());
        /** {locale, width}：已实测的列宽，按 locale 命中可跳过强制布局的测量 */
        this._timeColumnCache = null;
        this._collapsed = false;
        /**
         * 分组口径：按工作空间（workspace）还是按时间（time）。
         *
         * localStorage 里那份只是首帧镜像：主进程回包前先用它把上次的视图渲染出来，
         * 避免冷启动先渲染默认视图再跳变。回包后以 task_view.json 的 default_view 为准（见 _applyTaskView）。
         */
        this._taskView = localStorage.getItem(TASK_VIEW_STORAGE_KEY) === 'workspace' ? 'workspace' : 'time';
        /**
         * 工作空间分组收起集合的基线，来自 task_view.json 或用户首次切换时的默认集合。
         * null 表示还没有记录，此时按默认策略只展开第一个工作空间（见 _collapsedWorkspaceGroupsFor）。
         */
        this._collapsedWorkspaceGroupIds = null;
        /**
         * 日期分组（置顶/已归档/今天/更早）收起集合的基线。
         * 置顶恢复落盘状态，今天/更早只保留会话内状态，已归档只在当前视图内保留展开状态。
         * 初值就把 archived 记成收起，
         * 避免冷启动首帧先闪出一个展开的"已归档"分组。
         */
        this._collapsedDateGroupIds = new Set(['archived']);
        /**
         * 本次会话里用户的折叠操作，按分组 id 记（collapse 收起、expand 展开）。
         *
         * 读回记录前内存里还没有用户上次的状态，直接改基线等于用局部状态覆盖整份记录
         * （例如只在时间视图折叠了"今天"，工作空间的收起集合就会被写成"全部展开"）。
         * 因此用户操作一律记在这里，渲染与落盘都按"基线 + 增量"算有效集合；
         * 读回后也不需要把增量合并回基线，两者叠加的结果始终一致。
         */
        this._groupToggleIntent = { collapse: new Set(), expand: new Set() };
        /** 折叠记录是否已从主进程读回；读回前不落盘，避免用局部状态覆盖用户已有记录 */
        this._collapsedGroupsLoaded = false;
        /** 记录读回前挂起的折叠态上报，读回后补发 */
        this._collapsedGroupsSavePending = false;
        /** 最近排队的折叠态落盘 */
        this._collapsedGroupsSavePromise = null;
        this._pinnedTaskIds = new Set();
        /** 已归档的根任务 id，与置顶同源（主进程 task_view.json），异步载入 */
        this._archivedTaskIds = new Set();
        this._membershipGeneration = 0;
        /** 批量删除和置顶切换需等待启动时加载置顶列表 */
        this._pinnedTasksLoadPromise = null;
        this._pinnedTasksLoading = false;
        /** 两种操作都会改写置顶和归档集合，按点击顺序共用一个队列。 */
        this._taskGroupTogglePromise = null;
        /** 最近排队的视图口径落盘 */
        this._taskViewSavePromise = null;
        // 置顶以主进程 task_view.json 为单一来源，启动后异步载入（见 _loadPinnedTasks）
        this._readCompletions = new Map();
        this._trackCompletionsSince = Date.now();
        try {
            const stored = JSON.parse(localStorage.getItem(READ_COMPLETIONS_STORAGE_KEY) || '{}');
            if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
                this._readCompletions = new Map(
                    Object.entries(stored).filter(([, stamp]) => typeof stamp === 'string')
                );
            }
        } catch {
            // Ignore invalid local read state.
        }
        try {
            const since = Number(localStorage.getItem(TRACK_COMPLETIONS_SINCE_STORAGE_KEY));
            if (Number.isFinite(since) && since > 0) this._trackCompletionsSince = since;
            else localStorage.setItem(TRACK_COMPLETIONS_SINCE_STORAGE_KEY, String(this._trackCompletionsSince));
        } catch {
            // Without local storage, keep the cutoff for this session.
        }
        this._groupPages = new Map();
        this._collapsedHistoryBranch = null;
        this._expandedHistorySubtasksFor = null;
        this._groupScrollObservers = new Map();
        this._appListRequestId = 0;
        /** 任务列表触摸左滑删除手势控制器 */
        this._swipeDeleteController = null;
        /** 任务列表多选/框选控制器 */
        this._multiSelectController = null;
        /** 多选状态：当前处于多选形态 */
        this._multiSelect = false;
        /** 多选状态：已选中的任务 id 集合 */
        this._multiSelectIds = new Set();
        /** 多选状态：Shift 区间选的锚点任务 id */
        this._multiSelectAnchorId = null;
        this._loadingTaskGroups = new Set();
        this._themePreference = 'system';
        this._themeUnsubscribe = null;
        /** 插件外观覆盖（{ appTitle?, appDescription?, appLogoUrl? 等 }），来自 pluginmgr 的 appearance capability */
        this._appearance = {};
        this._appearanceUnsubscribe = null;
    }

    attributeChangedCallback(name, oldValue, newValue) {
        if (name === 'data-collapsed') {
            const collapsed = newValue !== null;
            if (collapsed !== this._collapsed) {
                this._collapsed = collapsed;
                this._updateBannerForTheme();
                this._dismissAppPopover();
                // 收起/展开状态切换时关闭最近任务菜单
                this._dismissRecentTasksMenu();
                // 折叠时 .sb-full-wrapper 是 display:none，容器量不出宽度，缓存只能保持空值；
                // 冷启动即为折叠态（折叠状态持久化在 localStorage）时，首次渲染拿不到任何列宽，
                // 展开后就会退回兜底 2.8em、置顶按钮不再共线。因此展开后必须补测一次。
                if (!collapsed) {
                    if (this._groupToggleIntent.expand.delete('archived')) this.reloadTaskList();
                    this._syncTimeColumnWidth(this.querySelector('#task-list-container'), { force: true });
                    this._updateHeaderFit();
                }
            }
        }
    }

    connectedCallback() {
        this.render();
        this._observeHeaderFit();
        this._timeColumnFontsUnsubscribe = this._observeTimeColumnFonts();
        this._initTaskSwipeDelete();
        this._initMultiSelect();
        this._membershipUnsubscribe = window.taskManagerAPI?.subscribeTaskMembership?.((membership) => {
            this._membershipGeneration++;
            this._applyMembership(membership);
            this._refreshScheduler?.schedule();
        });
        this._startLoadingPinnedTasks();

        // 插件禁用记忆/文件系统特性时同步隐藏底部工具栏对应入口
        initFeatureState();
        if (window.featuresAPI?.onChanged) {
            this._featuresUnsubscribe = onFeaturesChanged(() => this._syncBottomToolbarWithFeatures());
        }
        this.querySelector('#collapse-sidebar-btn')?.addEventListener('click', () => {
            this._dismissAppPopover();
            this.dispatchEvent(
                new CustomEvent('sidebar-collapse-request', {
                    detail: { collapsed: true },
                    bubbles: true
                })
            );
        });

        // 主题切换按钮：点击循环 light -> dark -> system -> light
        this.querySelector('#theme-toggle-btn')?.addEventListener('click', async () => {
            if (!window.themeAPI?.setPreference) return;
            const nextIdx = (THEME_CYCLE.indexOf(this._themePreference) + 1) % THEME_CYCLE.length;
            const next = THEME_CYCLE[nextIdx];
            try {
                const result = await window.themeAPI.setPreference(next);
                if (result.status === 'ok' && result.data) {
                    this._themePreference = result.data.preference;
                    this._updateThemeToggleIcon();
                    // 同步设置面板中的主题下拉框
                    const themeSelect = document.querySelector('#theme-preference-select');
                    if (themeSelect) updateDropdownSelect(themeSelect, this._themePreference);
                }
            } catch (err) {
                console.warn('[sidebar] theme setPreference failed', err);
            }
        });

        // 初始化主题偏好，并监听变化（来自设置面板或系统切换）
        if (window.themeAPI?.getResolvedTheme) {
            window.themeAPI
                .getResolvedTheme()
                .then((result) => {
                    if (result.status === 'ok' && result.data) {
                        this._themePreference = result.data.preference;
                        this._updateThemeToggleIcon();
                    }
                })
                .catch(() => {});
        }
        if (window.themeAPI?.onThemeChanged) {
            this._themeUnsubscribe = window.themeAPI.onThemeChanged((resolved) => {
                if (resolved.preference !== this._themePreference) {
                    this._themePreference = resolved.preference;
                    this._updateThemeToggleIcon();
                }
            });
        }

        // 先建立订阅再获取列表，避免 getTaskList 返回与订阅建立之间的竞态窗口
        // 导致期间创建的任务更新被永久丢弃
        this.setUpEventListeners();
        window.permissionAPI?.onPermissionDismiss(this._onPermissionDismiss);
        window.permissionAPI?.onPermissionRequest(this._onPermissionRequest);
        window.taskManagerAPI.getTaskList().then((taskList) => {
            this._acceptTasks(taskList);
            this.reloadTaskList();
            this.subscribeToUnreadCounts();
            this.subscribeToAutomation();
        });

        document.addEventListener('task-waiting-state', (e) => {
            const { taskId, waiting } = e.detail;
            const changed = waiting
                ? !this._waitingTaskIds.has(taskId) && (this._waitingTaskIds.add(taskId), true)
                : this._waitingTaskIds.delete(taskId);
            if (changed) this._refreshWaitingTags();
        });

        document.addEventListener('browser-visibility-changed', (e) => {
            const { taskId, visible } = e.detail;
            // 记录最后活跃时间：事件可能在中途丢失，过期后由扫描兜底清理图标
            if (visible) this._browserActiveAt.set(taskId, Date.now());
            else this._browserActiveAt.delete(taskId);
            const changed = visible
                ? !this._browserActiveTaskIds.has(taskId) && (this._browserActiveTaskIds.add(taskId), true)
                : this._browserActiveTaskIds.delete(taskId);
            if (changed) this._refreshBrowserIcons();
            this._syncBrowserActivePruneTimer();
        });

        // 当打开其他应用时，清除任务高亮
        document.addEventListener('application-opened', () => {
            this._updateTaskHighlight(false);
        });

        if (window.applicationRegistryAPI?.onApplicationListChanged) {
            this._appListUnsubscribe = window.applicationRegistryAPI.onApplicationListChanged(() => {
                this.reloadApplicationList();
            });
        }
        this._settingUnsubscribe = this._subscribeSidebarSettings();

        // 加载插件外观覆盖（自定义应用名/Logo），并订阅后续变化。
        // 先建立订阅再拉取当前值，避免拉取返回与订阅建立之间的变更被漏掉；
        // 整体 try/catch 防止 API 局部缺失时的同步异常中断后续初始化
        if (window.applicationRegistryAPI?.callMainWorld) {
            try {
                Promise.resolve(window.applicationRegistryAPI.ensureFullyLoaded?.())
                    .then(() =>
                        window.applicationRegistryAPI.subscribeEvent?.(
                            'pluginmgr',
                            'appearanceChanged',
                            (appearance) => {
                                this._applyAppearance(appearance);
                            }
                        )
                    )
                    .then((unsubscribe) => {
                        if (this.isConnected) this._appearanceUnsubscribe = unsubscribe;
                        else unsubscribe?.();
                        this._loadAppearance();
                    })
                    .catch((err) => console.warn('[sidebar] loading plugin appearance failed', err));
            } catch (err) {
                console.warn('[sidebar] subscribing plugin appearance failed', err);
            }
        }

        // 监听深色模式切换，更新 banner 图片
        this._themeObserver = new MutationObserver(() => {
            this._updateBannerForTheme();
        });
        this._themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['data-theme']
        });

        // 监听视图切换，更新底部导航栏激活态
        this._viewChangedHandler = (e) => {
            const view = e.detail?.view;
            if (typeof view === 'string' && !view.startsWith('task:')) this._updateTaskHighlight(null);
            this._updateNavActive(view, e.detail?.appBundle);
        };
        window.addEventListener('od-view-changed', this._viewChangedHandler);
    }

    disconnectedCallback() {
        this._membershipUnsubscribe?.();
        this._membershipUnsubscribe = null;
        this._headerResizeObserver?.disconnect();
        this._headerResizeObserver = null;
        this._swipeDeleteController?.destroy();
        this._swipeDeleteController = null;
        this._multiSelectController?.destroy();
        this._multiSelectController = null;
        if (this._featuresUnsubscribe) {
            this._featuresUnsubscribe();
            this._featuresUnsubscribe = null;
        }
        this._dismissMultiSelectMenu();
        this._dismissContextMenu();
        this._taskSearchDialog?.destroy();
        this._taskSearchDialog = null;
        this._dismissRecentTasksMenu();
        if (this._chatBadgeTimer) {
            clearTimeout(this._chatBadgeTimer);
            this._chatBadgeTimer = null;
        }
        if (this._browserActivePruneTimer !== null) {
            clearInterval(this._browserActivePruneTimer);
            this._browserActivePruneTimer = null;
        }
        this._automationUnsubscribe?.();
        window.permissionAPI?.offPermissionRequest(this._onPermissionRequest);
        window.permissionAPI?.offPermissionDismiss(this._onPermissionDismiss);
        this._pendingPermissions.clear();
        if (this.unreadCountsUnsubscribe) {
            this.unreadCountsUnsubscribe();
        }
        if (this._appListUnsubscribe) {
            this._appListUnsubscribe();
            this._appListUnsubscribe = null;
        }
        if (this._settingUnsubscribe) {
            this._settingUnsubscribe();
            this._settingUnsubscribe = null;
        }
        this._timeColumnFontsUnsubscribe?.();
        this._timeColumnFontsUnsubscribe = null;
        this._timeColumnCache = null;
        if (this._taskListUnsubscribe) {
            this._taskListUnsubscribe();
            this._taskListUnsubscribe = null;
        }
        if (this._themeObserver) {
            this._themeObserver.disconnect();
            this._themeObserver = null;
        }
        if (this._themeUnsubscribe) {
            this._themeUnsubscribe();
            this._themeUnsubscribe = null;
        }
        if (this._appearanceUnsubscribe) {
            this._appearanceUnsubscribe();
            this._appearanceUnsubscribe = null;
        }
        if (this._viewChangedHandler) {
            window.removeEventListener('od-view-changed', this._viewChangedHandler);
            this._viewChangedHandler = null;
        }
        if (this._appPopoverDismissHandler) {
            document.removeEventListener('click', this._appPopoverDismissHandler, true);
            this._appPopoverDismissHandler = null;
        }
        if (this._appPopoverBlurHandler) {
            window.removeEventListener('blur', this._appPopoverBlurHandler);
            this._appPopoverBlurHandler = null;
        }
        if (this._debugMenuDismissHandler) {
            document.removeEventListener('click', this._debugMenuDismissHandler, true);
            this._debugMenuDismissHandler = null;
        }
        this._disconnectGroupScrollObservers();
    }

    /**
     * 当前生效的应用标题：插件外观覆盖优先，未覆盖时回退默认品牌名
     */
    _appTitle() {
        return this._appearance?.appTitle || DEFAULT_APP_TITLE;
    }

    /**
     * 当前生效的应用描述：插件外观覆盖优先，未覆盖时回退默认标语
     */
    _appDescription() {
        return this._appearance?.appDescription || this._t('renderer.sidebar.tagline');
    }

    /**
     * 拉取当前插件外观覆盖并应用。
     *
     * 标题/描述按当前界面语言在主进程解析，设置/语言切换后重新拉取即可切换译名。
     */
    _loadAppearance() {
        const api = window.applicationRegistryAPI;
        if (!api?.callMainWorld) return;
        Promise.resolve(api.callMainWorld('pluginmgr', 'getAppearance'))
            .then((appearance) => this._applyAppearance(appearance))
            .catch((err) => console.warn('[sidebar] loading plugin appearance failed', err));
    }

    /**
     * 应用插件外观覆盖（标题/描述/Logo），更新品牌区 DOM
     */
    _applyAppearance(appearance) {
        this._appearance = appearance && typeof appearance === 'object' ? appearance : {};
        const bannerEl = this.querySelector('#sidebar-banner');
        if (bannerEl) {
            bannerEl.textContent = this._appTitle();
        }
        const subtitleEl = this.querySelector('[data-sidebar-subtitle]');
        if (subtitleEl) {
            subtitleEl.textContent = this._appDescription();
        }
        this._updateBannerForTheme();
        // 标题/描述文案变化会改变头部所需宽度，需按新文案重新决策右侧按钮显隐
        this._updateHeaderFit();
    }

    /**
     * 监听头部宽度变化（侧栏拖拽、窗口缩放、折叠展开）以及字体就绪后重测一次
     */
    _observeHeaderFit() {
        const header = this.querySelector('.sb-header');
        if (header && typeof ResizeObserver === 'function') {
            this._headerResizeObserver?.disconnect();
            this._headerResizeObserver = new ResizeObserver(() => this._updateHeaderFit());
            this._headerResizeObserver.observe(header);
        }
        // 字体加载完成前后文字宽度不同，就绪后补测一次
        document.fonts?.ready?.then(() => this._updateHeaderFit()).catch(() => {});
        this._updateHeaderFit();
    }

    /**
     * 头部空间不足时的降级顺序：先隐藏主题切换按钮，再隐藏折叠侧栏按钮，仍放不下才截断标题/描述。
     * 每次从「全部显示」开始判断，保证决策单调，避免在同一宽度下反复显隐抖动。
     */
    _updateHeaderFit() {
        const header = this.querySelector('.sb-header');
        // 折叠态或尚未布局时量不出宽度，跳过
        if (!header?.clientWidth) return;
        const actions = header.querySelector('.sb-header-actions');
        const themeBtn = header.querySelector('#theme-toggle-btn');
        const collapseBtn = header.querySelector('#collapse-sidebar-btn');
        if (!actions || !themeBtn || !collapseBtn) return;

        actions.hidden = false;
        themeBtn.hidden = false;
        collapseBtn.hidden = false;
        if (!this._isHeaderContentClipped(header)) return;

        themeBtn.hidden = true;
        if (!this._isHeaderContentClipped(header)) return;

        collapseBtn.hidden = true;
        // 两个按钮都隐藏后整块 actions 不再占据 flex gap，给文案腾出最后的空间
        actions.hidden = true;
    }

    _isHeaderContentClipped(header) {
        return ['#sidebar-banner', '[data-sidebar-subtitle]'].some((selector) => {
            const el = header.querySelector(selector);
            return el ? el.scrollWidth > el.clientWidth : false;
        });
    }

    /**
     * 根据当前主题更新左上角 icon 和 banner；插件自定义 Logo 存在时不随主题切换，
     * 主题变体形式（appLogoDarkUrl/appLogoLightUrl）按主题选用，单图形式（appLogoUrl）兜底
     */
    _updateBannerForTheme() {
        const isDark = document.documentElement.dataset.theme === 'dark';
        const themedVariant = isDark ? this._appearance?.appLogoDarkUrl : this._appearance?.appLogoLightUrl;
        const hideLogo = this._appearance?.appLogoUrl === null;
        const logoSrc =
            themedVariant ||
            this._appearance?.appLogoUrl ||
            (isDark ? './images/icon_round_dark.png' : './images/icon_round.png');
        for (const icon of document.querySelectorAll('#sidebar-icon, #sidebar-icon-collapsed')) {
            icon.hidden = hideLogo;
            if (hideLogo) icon.removeAttribute('src');
            else icon.src = logoSrc;
        }
        const expandIcon = this.querySelector('#sidebar-expand-icon');
        if (expandIcon) expandIcon.hidden = !hideLogo;
    }

    _updateThemeToggleIcon() {
        const btn = this.querySelector('#theme-toggle-btn');
        if (!btn) return;
        const svg = THEME_ICON_MAP[this._themePreference] || THEME_CONTRAST_SVG;
        const currentLabel = this._t(THEME_LABEL_KEY[this._themePreference] || THEME_LABEL_KEY.system);
        btn.innerHTML = `${svg}<span class="sb-hover-label">${currentLabel}</span>`;
        // tooltip 提示下一次点击将切换到的模式
        const nextIdx = (THEME_CYCLE.indexOf(this._themePreference) + 1) % THEME_CYCLE.length;
        const next = THEME_CYCLE[nextIdx];
        const labelKey =
            next === 'light'
                ? 'renderer.sidebar.themeToggleToLight'
                : next === 'dark'
                  ? 'renderer.sidebar.themeToggleToDark'
                  : 'renderer.sidebar.themeToggleToSystem';
        const label = this._t(labelKey);
        btn.setAttribute('title', label);
        btn.setAttribute('aria-label', label);
    }

    _acceptTasks(tasks) {
        const previous = this._automationTasks;
        const ids = (this._automationTasks = automationTaskIds(tasks));
        if (this._pendingPermissions.size) this._renderAutomationCount();
        this.taskList = tasks.filter((task) => !ids.has(task.task_id));
        for (const id of previous ?? []) if (!ids.has(id)) window.globalControlAPI?.removeTaskViewCache?.(id, true);
    }

    isAutomationTask(id) {
        return this._automationTasks?.has(id);
    }

    setUpEventListeners() {
        // 刷新调度（RAF 防抖 + setTimeout 兜底 + 隐藏期待刷新标记）抽到独立模块，便于单测
        this._refreshScheduler = new TaskListRefreshScheduler({
            refresh: () => this.reloadTaskList(),
            isWindowVisible: () => Boolean(window.__isWindowVisible),
            log: (level, message) => window.taskManagerAPI?.log?.(level, message)
        });
        window.taskManagerAPI
            .subscribeTaskListUpdate((taskList) => {
                const previousTasks = this.taskList;
                this._acceptTasks(taskList);
                const aliveIds = new Set(taskList.map((task) => task.task_id));
                for (const task of previousTasks) {
                    if (!aliveIds.has(task.task_id)) window.globalControlAPI?.removeTaskViewCache?.(task.task_id, true);
                }
                // 多选态下剔除已消失的任务 id，避免菜单/确认弹窗计数虚高
                if (this._multiSelect && this._multiSelectIds.size > 0) {
                    const pruned = new Set([...this._multiSelectIds].filter((id) => aliveIds.has(id)));
                    if (pruned.size !== this._multiSelectIds.size) {
                        this._multiSelectIds = pruned;
                        this._multiSelectController?.syncAfterRender();
                    }
                }
                this._refreshScheduler.schedule();
                document.dispatchEvent(new CustomEvent('task-list-updated', { detail: taskList }));
            })
            .then((unsubscribe) => {
                this._taskListUnsubscribe = unsubscribe;
            })
            .catch((err) => {
                console.error('subscribing task list update failed', err);
            });

        // 窗口恢复可见时，如有待刷新的任务列表则刷新
        window.addEventListener('openDesk:visibilityChanged', (e) => {
            if (e.detail && this._refreshScheduler?.consumePendingRefreshWhileHidden()) {
                this.reloadTaskList();
            }
        });
        this.querySelector('#create-task-btn').addEventListener('click', () => {
            window.globalControlAPI.openHomePage();
            this._updateTaskHighlight(null);
        });
        const openAutomation = () => {
            const automationTaskId = this._pendingAutomationTask();
            if (automationTaskId) window.globalControlAPI.openApplication('todomgr', { automationTaskId });
            else window.globalControlAPI.openApplication('todomgr');
        };
        for (const el of document.querySelectorAll('.sb-automation-count')) el.parentElement.onclick = openAutomation;

        this.querySelector('#open-task-search-btn').addEventListener('click', () => {
            if (!this._taskSearchDialog) {
                this._taskSearchDialog = new TaskSearchDialog({
                    getTasks: () => this.taskList,
                    search: (query, limit) => window.taskManagerAPI.searchTasks(query, limit),
                    subscribe: (callback) => window.taskManagerAPI.subscribeSearchUpdates(callback),
                    translate: (key, params) => this._t(key, params),
                    open: async (hit) => {
                        await window.globalControlAPI.openTask(hit.taskId);
                        if (!hit.messageId) return;
                        const taskView = [...document.querySelectorAll('task-view')].find(
                            (view) => view.getAttribute('task_id') === hit.taskId
                        );
                        if (!taskView || !(await taskView.scrollToMessage(hit.messageId, { behavior: 'instant' }))) {
                            throw new Error('Search message is no longer available');
                        }
                    }
                });
            }
            this._taskSearchDialog.show();
        });

        const moreButtons = [...this.querySelectorAll('#open-apps-btn, #sb-collapsed-apps')];
        const popover = this.querySelector('#app-popover');
        for (const button of moreButtons) {
            button.addEventListener('click', (event) => {
                event.stopPropagation();
                if (popover.classList.contains('sb-app-popover-hidden')) {
                    this._showAppPopoverAt(button, event.detail === 0);
                } else {
                    this._dismissAppPopover();
                }
            });
        }
        const dismissOnEscape = (event) => {
            if (event.key !== 'Escape' || popover.classList.contains('sb-app-popover-hidden')) return;
            event.preventDefault();
            const trigger = moreButtons.find((button) => button.getAttribute('aria-expanded') === 'true');
            this._dismissAppPopover();
            trigger?.focus();
        };
        for (const element of [...moreButtons, popover]) element.addEventListener('keydown', dismissOnEscape);
        this._appPopoverDismissHandler = (e) => {
            const path = e.composedPath();
            if (!path.includes(popover) && !moreButtons.some((button) => path.includes(button))) {
                this._dismissAppPopover();
            }
        };
        document.addEventListener('click', this._appPopoverDismissHandler, true);
        // iframe 内部点击不会冒泡到父窗口，需通过 window blur 兜底关闭
        this._appPopoverBlurHandler = () => {
            const popoverEl = this.querySelector('#app-popover');
            if (popoverEl && !popoverEl.classList.contains('sb-app-popover-hidden')) {
                this._dismissAppPopover();
            }
        };
        window.addEventListener('blur', this._appPopoverBlurHandler);
    }

    _showAppPopoverAt(anchorBtn, focusFirst) {
        const popover = this.querySelector('#app-popover');
        if (!popover || !anchorBtn) return;

        popover.classList.remove('sb-app-popover-hidden');
        popover.classList.add('sb-app-popover-visible');
        anchorBtn.classList.add('sb-nav-btn-active');
        anchorBtn.setAttribute('aria-expanded', 'true');

        // 初始 offscreen 定位，避免 popover 在 DOM 默认位置闪现一帧
        popover.style.position = 'fixed';
        popover.style.left = '-9999px';
        popover.style.top = '-9999px';

        requestAnimationFrame(() => {
            if (anchorBtn.getAttribute('aria-expanded') !== 'true') return;
            // 以 taskview 区域（rightPanel 左边缘，即分隔线右侧）为基准，展开/收起间距一致，
            // 避免展开态被拖拽条（resizer）挤占导致菜单紧贴分割线
            const btnRect = anchorBtn.getBoundingClientRect();
            const popRect = popover.getBoundingClientRect();
            const rightPanel =
                this.closest?.('splitter-widget')?.querySelector?.('[slot="right"]') ||
                this.parentElement?.nextElementSibling;
            const panelEl = this.parentElement;
            const dividerX = rightPanel
                ? rightPanel.getBoundingClientRect().left
                : panelEl
                  ? panelEl.getBoundingClientRect().right
                  : btnRect.right;
            // 防溢出修正基于可视内容区，避免把菜单收进阴影边距（见 window-frame.ts）
            const view = visibleViewportRect();
            let left = dividerX + 8;
            if (left + popRect.width > view.right) {
                left = Math.max(view.left + 8, view.right - popRect.width - 8);
            }
            let top = btnRect.top;
            if (top + popRect.height > view.bottom) {
                top = view.bottom - popRect.height - 8;
            }
            if (top < view.top + 8) top = view.top + 8;
            // popover 挂在 #app-root 子树内，fixed 坐标原点是内容区而非视口（window-rounded
            // 下内缩一个阴影边距），视口坐标需换算后写入
            const origin = fixedLayerOrigin(popover);
            popover.style.left = `${left - origin.x}px`;
            popover.style.top = `${top - origin.y}px`;
            if (focusFirst) popover.querySelector('.sb-app-popover-item')?.focus({ preventScroll: true });
        });
    }

    _dismissAppPopover() {
        const popover = this.querySelector('#app-popover');
        if (popover) {
            popover.classList.add('sb-app-popover-hidden');
            popover.classList.remove('sb-app-popover-visible');
            // 清除 inline style，避免残留影响下次定位
            popover.style.position = '';
            popover.style.left = '';
            popover.style.top = '';
        }
        this.querySelectorAll('#open-apps-btn, #sb-collapsed-apps').forEach((button) => {
            button.classList.remove('sb-nav-btn-active');
            button.setAttribute('aria-expanded', 'false');
        });
    }

    render() {
        this.innerHTML = `
        <!-- 完整侧边栏 -->
        <div class="sb-full-wrapper h-full flex flex-col">
            <header class="sb-header flex flex-row items-center flex-shrink-0">
                <img id="sidebar-icon" alt="${escapeHtml(this._appTitle())}" class="sb-header-logo"/>
                <div class="sb-header-title flex flex-col items-start justify-center flex-1 min-w-0">
                    <span id="sidebar-banner" class="font-bold" style="color: var(--od-text);">${escapeHtml(this._appTitle())}</span>
                    <p data-sidebar-subtitle class="whitespace-nowrap">${escapeHtml(this._appDescription())}</p>
                </div>
                <div class="sb-header-actions flex flex-row flex-shrink-0">
                <button
                    id="theme-toggle-btn"
                    class="sidebar-collapse-btn"
                    type="button"
                    title="${this._t('renderer.sidebar.themeSystem')}"
                    aria-label="${this._t('renderer.sidebar.themeSystem')}"
                >
                    ${THEME_CONTRAST_SVG}
                    <span class="sb-hover-label">${this._t(THEME_LABEL_KEY[this._themePreference] || THEME_LABEL_KEY.system)}</span>
                </button>
                <button
                    id="collapse-sidebar-btn"
                    class="sidebar-collapse-btn"
                    type="button"
                    title="${this._t('renderer.sidebar.collapse')}"
                    aria-label="${this._t('renderer.sidebar.collapse')}"
                    aria-controls="leftPanel"
                    aria-expanded="true"
                >
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M6.5 3v10"/></svg>
                    <span class="sb-hover-label">${this._t('renderer.sidebar.collapse')}</span>
                </button>
                </div>
            </header>

            <div class="sb-nav-row">
                <button
                    id="create-task-btn"
                    class="sb-nav-btn"
                    type="button"
                    title="${this._t('renderer.sidebar.newTask')}"
                >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10.5 12 3.5l8 7V20a1 1 0 0 1-1 1h-4v-6a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v6H5a1 1 0 0 1-1-1z"/></svg>
                    <span data-sidebar-label="new-task">${this._t('renderer.sidebar.newTask')}</span>
                </button>
                <button
                    id="open-task-search-btn"
                    class="sb-nav-btn"
                    type="button"
                    title="${this._t('renderer.sidebar.search')}"
                    aria-haspopup="dialog"
                >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 4.5 4.5"/></svg>
                    <span data-sidebar-label="search">${this._t('renderer.sidebar.search')}</span>
                </button>
                <div class="sb-automation"><button
                    id="open-automation-btn"
                    class="sb-nav-btn"
                    type="button"
                    title="${this._t('renderer.sidebar.automations')}"
                    data-sidebar-app="todomgr"
                >
                    ${AUTOMATION_NAV_ICON}
                    <span data-sidebar-label="automations">${this._t('renderer.sidebar.automations')}</span>
                <span class="sb-automation-count"></span></button>
                <button type="button" class="sb-automation-read" hidden>${MARK_READ_ICON}<span class="sb-automation-read-label"></span></button></div>
                <button
                    id="open-apps-btn"
                    class="sb-nav-btn"
                    type="button"
                    title="${this._t('renderer.sidebar.more')}"
                    aria-controls="app-popover"
                    aria-expanded="false"
                >
                    ${APPS_NAV_ICON}
                    <span data-sidebar-label="more">${this._t('renderer.sidebar.more')}</span>
                </button>
            </div>

            <div id="task-list-container" class="sb-task-container">
            </div>

            <div id="sidebar-bottom-toolbar" class="flex-shrink-0 w-full flex justify-start items-center pt-0 pb-3">
            </div>
        </div>

        <!-- App popover（独立于展开/折叠容器，避免折叠时父容器 display:none 导致不可见） -->
        <div id="app-popover" class="sb-app-popover sb-app-popover-hidden"></div>

        <!-- 折叠窄条 -->
        <div class="sb-collapsed-wrapper h-full flex flex-col items-center">
            <div class="sb-collapsed-top flex flex-col items-center flex-1">
                <button id="sb-collapsed-logo" class="sb-collapsed-logo-btn" title="${this._t('renderer.sidebar.expand')}" aria-label="${this._t('renderer.sidebar.expand')}">
                    <img id="sidebar-icon-collapsed" alt="${escapeHtml(this._appTitle())}" />
                    <span id="sidebar-expand-icon" aria-hidden="true" hidden>
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M6.5 3v10"/></svg>
                    </span>
                </button>
                <button id="sb-collapsed-new-task" class="sb-collapsed-btn" title="${this._t('renderer.sidebar.newTask')}">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10.5 12 3.5l8 7V20a1 1 0 0 1-1 1h-4v-6a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v6H5a1 1 0 0 1-1-1z"/></svg>
                </button>
                <button id="sb-collapsed-chat" class="sb-collapsed-btn" title="${this._t('renderer.sidebar.chat')}">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/><path d="M8 11h.01M12 11h.01M16 11h.01"/></svg>
                    <span class="sb-chat-badge"></span>
                </button>
                <button id="sb-collapsed-automation" class="sb-collapsed-btn sb-automation" type="button" title="${this._t('renderer.sidebar.automations')}" data-sidebar-app="todomgr">
                    ${AUTOMATION_NAV_ICON}
                    <span class="sb-automation-count"></span>
                </button>
                <button id="sb-collapsed-apps" class="sb-collapsed-btn" type="button" title="${this._t('renderer.sidebar.more')}"
                    aria-controls="app-popover" aria-expanded="false">
                    ${APPS_NAV_ICON}
                </button>
            </div>
            <div class="sb-collapsed-bottom flex flex-col items-center">
                <button id="sb-collapsed-settings" class="sb-collapsed-btn" title="${this._t('renderer.toolbar.settings')}">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
                </button>
                <button id="sb-collapsed-personal" class="sb-collapsed-btn" title="${this._t('renderer.toolbar.personalCenter')}">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
                </button>
            </div>
        </div>
        `;
        this._createBottomToolbar();
        this.reloadApplicationList();
        this._updateBannerForTheme();
        this._bindCollapsedButtons();
    }

    _getBottomToolbarButtons() {
        const svg = (path) =>
            `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
        const buttons = [];
        // 记忆/文件系统入口按插件特性禁用状态显隐（ctx.features.disableFeature）
        if (!isFeatureDisabled('memory')) {
            buttons.push({
                id: 'open-memory-btn',
                icon: '',
                iconSvg: svg(
                    '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5"/><path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3"/>'
                ),
                label: this._t('renderer.toolbar.memory'),
                action: () => {
                    window.globalControlAPI.openMemory();
                }
            });
        }
        if (!isFeatureDisabled('filesystem') && !isApplicationDisabledByFeature('filemgr')) {
            buttons.push({
                id: 'open-file-system-btn',
                icon: '',
                iconSvg: svg('<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>'),
                label: this._t('renderer.toolbar.fileSystem'),
                action: () => {
                    window.globalControlAPI.openApplication('filemgr');
                }
            });
        }
        buttons.push({
            id: 'open-setting-editor-btn',
            icon: '',
            iconSvg: svg(
                '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'
            ),
            label: this._t('renderer.toolbar.settings'),
            action: () => {
                window.globalControlAPI.openSettingEditor();
            }
        });
        if (this._developerMode) {
            buttons.push({
                id: 'open-debug-btn',
                icon: '',
                iconSvg: svg(
                    '<path d="M4 3v5a5 5 0 0 0 10 0V3"/><path d="M4 3H2M14 3h2"/><path d="M9 13v3a5 5 0 0 0 10 0v-2"/><circle cx="19" cy="11" r="2"/>'
                ),
                label: this._t('renderer.toolbar.debug'),
                action: (event) => {
                    this._showDebugMenu(event);
                }
            });
        }
        buttons.push({
            id: 'open-personal-center-btn',
            icon: '',
            iconSvg: svg('<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>'),
            label: this._t('renderer.toolbar.personalCenter'),
            action: () => {
                window.globalControlAPI.openPersonalCenter();
            }
        });
        // 反馈按钮：文字常显 + 墨灰中性样式（与相邻导航图标一致），点击弹出反馈入口选择弹窗
        buttons.push({
            id: 'open-feedback-btn',
            icon: '',
            iconSvg: FEEDBACK_SVG,
            label: this._t('renderer.sidebar.feedback'),
            labelStayVisible: true,
            className: 'sb-feedback-btn',
            action: () => {
                showFeedbackModal(this._t);
            }
        });
        return buttons;
    }

    _createBottomToolbar() {
        const buttons = this._getBottomToolbarButtons();
        const toolbar = new ElasticToolbarWidget(buttons);
        this._bottomToolbar = toolbar;
        this._bottomToolbarButtonIds = buttons.map((button) => button.id).join(',');

        // 覆盖默认样式以匹配侧边栏毛玻璃风格
        toolbar.classList.add('sidebar-bottom');
        const container = this.querySelector('#sidebar-bottom-toolbar');
        if (container) {
            container.appendChild(toolbar);
        }
    }

    /** 插件特性禁用状态变化后，底部工具栏按钮集合与之前不同时才重建（ElasticToolbarWidget 幂等重建） */
    _syncBottomToolbarWithFeatures() {
        const container = this.querySelector('#sidebar-bottom-toolbar');
        if (!container || !this._bottomToolbar) return;
        const buttonIds = this._getBottomToolbarButtons()
            .map((button) => button.id)
            .join(',');
        if (this._bottomToolbarButtonIds === buttonIds) return;
        this._bottomToolbarButtonIds = buttonIds;
        this._bottomToolbar.remove();
        this._createBottomToolbar();
    }

    /** 根据当前视图更新底部导航栏的激活态 */
    _updateNavActive(view, appBundle) {
        const toolbar = this.querySelector('elastic-toolbar-widget.sidebar-bottom');
        if (!toolbar?.setActiveButton) return;

        // 映射视图到导航按钮 ID
        let activeId = null;
        if (view === 'application') {
            if (appBundle === 'filemgr') activeId = 'open-file-system-btn';
        } else if (view === 'memory') activeId = 'open-memory-btn';
        else if (view === 'setting' || view === 'wizard') activeId = 'open-setting-editor-btn';
        else if (view === 'personal-center') activeId = 'open-personal-center-btn';

        toolbar.setActiveButton(activeId);
    }

    _bindCollapsedButtons() {
        this.querySelector('#sb-collapsed-logo')?.addEventListener('click', () => {
            this.dispatchEvent(
                new CustomEvent('sidebar-collapse-request', {
                    detail: { collapsed: false },
                    bubbles: true
                })
            );
        });

        this.querySelector('#sb-collapsed-new-task')?.addEventListener('click', () => {
            window.globalControlAPI.openHomePage();
            this._updateTaskHighlight(false);
        });

        this.querySelector('#sb-collapsed-chat')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this._toggleRecentTasksMenu();
        });

        this.querySelector('#sb-collapsed-settings')?.addEventListener('click', () => {
            window.globalControlAPI.openSettingEditor();
        });

        this.querySelector('#sb-collapsed-personal')?.addEventListener('click', () => {
            window.globalControlAPI.openPersonalCenter();
        });
    }

    /** 取最近更新的可见根任务（按 updated_at 降序，最多 limit 个；子任务并入父任务，不单独出现） */
    _getRecentTasks(limit) {
        return selectVisibleRootTasks(this.taskList, this._archivedTaskIds).slice(0, limit);
    }

    /**
     * 更新对话图标右上角角标状态：
     * - 有运行中的顶层任务：显示任务数
     * - 任务刚结束、仍在最近完成窗口内：显示 ✓（失败任务显示 ×），避免结束后失去视觉反馈
     * - 最近任务也消失后：隐藏角标
     *
     * 问号只在「确实有等你补充的信息」时出现，与任务行图标（taskStatusIcon）同一口径：
     * ask 必须未读，读过就不再提醒，否则早已答复过的任务会一直挂着问号；
     * blocked 是目标被阻塞的持久状态，任务行也无条件画问号，这里保持一致。
     */
    _updateChatBadge(runningZone = getSidebarRunningTasks(this.taskList, new Date(), this._archivedTaskIds)) {
        const badge = this.querySelector('#sb-collapsed-chat .sb-chat-badge');
        if (!badge) return;
        const runningCount = runningZone.filter((item) => !item.recentlyCompleted).length;
        const recentCompleted = runningZone.filter((item) => item.recentlyCompleted);
        const recentStatuses = new Set(recentCompleted.map(({ task }) => getSidebarTaskStatus(task)));
        const promptsQuestion = recentCompleted.some(({ task }) => {
            const status = getSidebarTaskStatus(task);
            if (status === 'blocked') return true;
            return status === 'ask' && this._getUnreadResultStamp(task) !== undefined;
        });

        if (runningCount > 0) {
            this._setChatBadge(badge, runningCount > 99 ? '99+' : String(runningCount));
        } else if (recentStatuses.has('fail')) {
            this._setChatBadge(badge, '×');
        } else if (promptsQuestion) {
            this._setChatBadge(badge, '?');
        } else if (recentStatuses.has('success')) {
            this._setChatBadge(badge, '✓');
        } else {
            this._hideChatBadge(badge);
        }
        this._scheduleChatBadgeRefresh(recentCompleted);
    }

    _setChatBadge(badge, text) {
        badge.classList.toggle('sb-chat-badge-check', text === '✓');
        badge.classList.toggle('sb-chat-badge-failed', text === '×');
        const wasVisible = badge.classList.contains('sb-chat-badge-show');
        const contentChanged = badge.textContent !== text;
        badge.textContent = text;
        if (!wasVisible) {
            badge.classList.add('sb-chat-badge-show');
        } else if (contentChanged) {
            // 内容变化（如数字↔对号）：强制重播从左下角展开的动画
            badge.classList.remove('sb-chat-badge-show');
            void badge.offsetWidth;
            badge.classList.add('sb-chat-badge-show');
        }
    }

    _hideChatBadge(badge) {
        badge.classList.remove('sb-chat-badge-show');
    }

    /** 最近完成窗口到期后重新计算角标（任务列表无更新时也要让 ✓ 自动消失） */
    _scheduleChatBadgeRefresh(recentCompleted) {
        if (this._chatBadgeTimer) {
            clearTimeout(this._chatBadgeTimer);
            this._chatBadgeTimer = null;
        }
        if (recentCompleted.length === 0) return;
        const WINDOW_MS = 5 * 60 * 1000;
        const now = Date.now();
        let remaining = WINDOW_MS;
        for (const item of recentCompleted) {
            const finishedAt = new Date(item.task.finished_at || 0).getTime();
            remaining = Math.min(remaining, WINDOW_MS - (now - finishedAt));
        }
        this._chatBadgeTimer = setTimeout(
            () => {
                this._chatBadgeTimer = null;
                // 窗口隐藏时遵循省电设计：只标记待刷新，由窗口恢复可见事件触发更新
                if (!window.__isWindowVisible) {
                    this._refreshScheduler?.markPendingRefreshWhileHidden();
                    return;
                }
                this._updateChatBadge();
            },
            Math.max(0, remaining)
        );
    }

    _toggleRecentTasksMenu(anchorBtn = this.querySelector('#sb-collapsed-chat')) {
        if (!anchorBtn) return;
        if (this.querySelector('#recent-tasks-menu')) {
            this._dismissRecentTasksMenu();
        } else {
            this._showRecentTasksMenu(anchorBtn);
        }
    }

    _showRecentTasksMenu(anchorBtn) {
        this._dismissRecentTasksMenu();

        const menu = document.createElement('div');
        menu.id = 'recent-tasks-menu';
        menu.className = 'ctx-menu';
        menu.style.minWidth = '220px';

        // 运行中任务置顶：它们可能因长时间未更新而落到最近 10 条之外，
        // 收起态没有其它入口，菜单必须保证能直接跳到正在跑的任务。
        // 运行中任务有多少显示多少、不截断；最近任务只在有余量时补足到 10 条。
        const running = getSidebarRunningTasks(this.taskList, new Date(), this._archivedTaskIds)
            .filter((item) => !item.recentlyCompleted)
            .map((item) => item.task);
        const runningIds = new Set(running.map((task) => task.task_id));
        const recentSlots = Math.max(0, RECENT_TASKS_MENU_LIMIT - running.length);
        const roots = this._getRecentTasks();
        const recentTasks = [
            ...running,
            ...roots.filter((task) => !runningIds.has(task.task_id)).slice(0, recentSlots)
        ];
        // 与菜单列表口径一致：仅根任务（子任务不单独出现）、排除自动化（internal）任务、排除已归档任务
        const hasMore = roots.length > recentTasks.length;

        if (recentTasks.length === 0) {
            menu.innerHTML = `<div class="ctx-empty">${this._t('renderer.sidebar.noTasks')}</div>`;
        } else {
            const rows = recentTasks
                .map((task) => {
                    const status = getSidebarTaskStatus(task);
                    const resultIcon = taskStatusIcon(status, {
                        unread: this._getUnreadResultStamp(task) !== undefined,
                        label: this._t(TASK_STATUS_LABELS[status])
                    });
                    const name = escapeHtml(displayTaskName(task.task_name, this._t));
                    return `<button class="ctx-item" data-task-id="${escapeHtml(task.task_id)}">
                        <span class="ctx-icon-sm">${resultIcon}</span>
                        <span class="ctx-label">${name}</span>
                    </button>`;
                })
                .join('');

            const viewMore = hasMore
                ? `<div class="ctx-divider"></div>
                       <button class="ctx-item" data-action="view-more">
                           <span class="ctx-icon-sm"><i class="fa-solid fa-angles-right"></i></span>
                           <span class="ctx-label">${this._t('renderer.sidebar.viewMoreTasks')}</span>
                       </button>`
                : '';

            // 任务列表放入可滚动区域：窗口变矮时菜单内容在区域内滚动，不超出视口
            menu.innerHTML = `<div class="ctx-menu-list">${rows}</div>${viewMore}`;
        }

        this.appendChild(menu);

        // 定位：菜单左边越过分割线（侧边栏面板右边缘）一小段距离，使菜单主体不落在侧边栏区域内
        requestAnimationFrame(() => {
            const btnRect = anchorBtn.getBoundingClientRect();
            const panelEl = this.parentElement;
            const dividerX = panelEl ? panelEl.getBoundingClientRect().right : btnRect.right;
            // 防溢出修正基于可视内容区，坐标换算见 window-frame.ts（菜单挂在 #app-root 子树内）
            const view = visibleViewportRect();
            const origin = fixedLayerOrigin(menu);
            let left = dividerX + 8;
            if (left + menu.offsetWidth > view.right) {
                left = Math.max(view.left + 8, view.right - menu.offsetWidth - 8);
            }
            // 限制菜单最大高度：任务列表需要时出现滚动条，保证下边缘不超出窗口
            menu.style.maxHeight = `${Math.max(120, view.bottom - view.top - 16)}px`;
            let top = btnRect.top;
            if (top + menu.offsetHeight > view.bottom - 8) {
                top = view.bottom - menu.offsetHeight - 8;
            }
            if (top < view.top + 8) top = view.top + 8;
            menu.style.left = `${left - origin.x}px`;
            menu.style.top = `${top - origin.y}px`;
        });

        // 点击任务：直接切换到指定任务，不展开侧边栏
        menu.querySelectorAll('[data-task-id]').forEach((item) => {
            item.addEventListener('click', () => {
                const taskId = item.dataset.taskId;
                this._dismissRecentTasksMenu();
                if (!this.taskList.some((task) => task.task_id === taskId)) return;
                window.globalControlAPI.openTask(taskId);
                this._updateTaskHighlight(taskId);
            });
        });

        // 查看更多任务：展开侧边栏
        menu.querySelector('[data-action="view-more"]')?.addEventListener('click', () => {
            this._dismissRecentTasksMenu();
            this.dispatchEvent(
                new CustomEvent('sidebar-collapse-request', { detail: { collapsed: false }, bubbles: true })
            );
        });

        // 点击菜单外部关闭（排除按钮自身，按钮负责开关）
        this._recentTasksMenuDismissHandler = (e) => {
            const path = e.composedPath();
            if (!path.includes(menu) && !path.includes(anchorBtn)) {
                this._dismissRecentTasksMenu();
            }
        };
        setTimeout(() => {
            if (this._recentTasksMenuDismissHandler) {
                document.addEventListener('click', this._recentTasksMenuDismissHandler, true);
            }
        }, 0);

        // Escape 关闭
        this._recentTasksMenuEscHandler = (e) => {
            if (e.key === 'Escape') this._dismissRecentTasksMenu();
        };
        document.addEventListener('keydown', this._recentTasksMenuEscHandler);
    }

    _dismissRecentTasksMenu() {
        const menu = this.querySelector('#recent-tasks-menu');
        if (menu) menu.remove();
        if (this._recentTasksMenuDismissHandler) {
            document.removeEventListener('click', this._recentTasksMenuDismissHandler, true);
            this._recentTasksMenuDismissHandler = null;
        }
        if (this._recentTasksMenuEscHandler) {
            document.removeEventListener('keydown', this._recentTasksMenuEscHandler);
            this._recentTasksMenuEscHandler = null;
        }
    }

    _subscribeSidebarSettings() {
        let revision = 0;
        const refresh = async () => {
            const pendingRevision = ++revision;
            let setting;
            try {
                setting = await window.settingAPI?.loadSettingObject?.();
            } catch (err) {
                console.warn('Failed to load developer mode setting:', err);
            }
            if (pendingRevision === revision) this._applySidebarSettings(setting ?? this._localeSetting);
        };
        const unsubscribeSetting = window.settingAPI?.onSettingChanged?.((setting) => {
            revision++;
            this._applySidebarSettings(setting);
        });
        // 语言包变更会重新解析 auto，但只推快照，不推设置广播。
        const unsubscribePacks = onLocalePacksChanged(refresh);
        if (window.settingAPI?.loadSettingObject) void refresh();

        return () => {
            revision++;
            unsubscribeSetting?.();
            unsubscribePacks();
        };
    }

    _applySidebarSettings(setting) {
        this._developerMode = !!setting?.debug?.developer_mode;
        this._experimentalFeatures = setting?.debug?.experimental_features || {};
        this._localeSetting = setting;
        this._t = createRendererTranslator(this._localeSetting);
        this._updateLocalizedChrome();
        this.reloadTaskList();
        this.reloadApplicationList();
    }

    _updateLocalizedChrome() {
        this._taskSearchDialog?.refreshTranslations();
        const navLabels = {
            'create-task-btn': 'renderer.sidebar.newTask',
            'open-task-search-btn': 'renderer.sidebar.search',
            'open-automation-btn': 'renderer.sidebar.automations',
            'open-apps-btn': 'renderer.sidebar.more',
            'sb-collapsed-new-task': 'renderer.sidebar.newTask',
            'sb-collapsed-automation': 'renderer.sidebar.automations',
            'sb-collapsed-apps': 'renderer.sidebar.more'
        };
        for (const [id, key] of Object.entries(navLabels)) {
            const button = this.querySelector('#' + id);
            if (!button) continue;
            const label = this._t(key);
            button.setAttribute('title', label);
            const text = button.querySelector('[data-sidebar-label]');
            if (text) text.textContent = label;
        }
        this._renderAutomationCount();
        const collapsedLabels = {
            'sb-collapsed-logo': 'renderer.sidebar.expand',
            'sb-collapsed-chat': 'renderer.sidebar.chat',
            'sb-collapsed-settings': 'renderer.toolbar.settings',
            'sb-collapsed-personal': 'renderer.toolbar.personalCenter'
        };
        for (const [id, key] of Object.entries(collapsedLabels)) {
            const button = this.querySelector('#' + id);
            if (!button) continue;
            const label = this._t(key);
            button.setAttribute('title', label);
            button.setAttribute('aria-label', label);
        }
        const collapseButton = this.querySelector('#collapse-sidebar-btn');
        if (collapseButton) {
            const label = this._t('renderer.sidebar.collapse');
            collapseButton.setAttribute('title', label);
            collapseButton.setAttribute('aria-label', label);
            const hoverLabel = collapseButton.querySelector('.sb-hover-label');
            if (hoverLabel) hoverLabel.textContent = label;
        }
        this._updateThemeToggleIcon();
        const subtitle = this.querySelector('[data-sidebar-subtitle]');
        if (subtitle) {
            subtitle.textContent = this._appDescription();
        }
        const toolbar = this._bottomToolbar ?? this.querySelector('elastic-toolbar-widget.sidebar-bottom');
        if (toolbar?.setButtons) {
            toolbar.setButtons(this._getBottomToolbarButtons());
        }
        // 界面语言可能已切换：本地化的插件应用名需按新语言重新解析
        this._loadAppearance();
    }

    async reloadApplicationList() {
        const popover = this.querySelector('#app-popover');
        if (!popover) return;
        const requestId = ++this._appListRequestId;
        const grid = document.createElement('div');
        grid.className = 'sb-app-popover-grid';
        grid.append(
            createInspirationAppEntry({
                title: this._t('renderer.inspiration.title'),
                open: () => {
                    this.currentTaskId = null;
                    this._updateTaskHighlight();
                    window.globalControlAPI.openInspiration();
                },
                dismiss: () => this._dismissAppPopover()
            })
        );
        popover.replaceChildren(grid);
        let appList;
        try {
            appList = await window.applicationRegistryAPI.getApplicationList();
        } catch (error) {
            console.error('Failed to load applications:', error);
            return;
        }
        if (requestId !== this._appListRequestId || grid.parentElement !== popover) return;
        // skillmgr / agentgate 不提供独立入口（见 application-visibility），这里只按可见性过滤
        const visibleApps = appList.filter((app) =>
            isApplicationVisibleInMenu(app, this._experimentalFeatures, 'sidebar')
        );
        // 侧边栏一级导航里已占独立入口的应用，不再重复出现在「更多」弹层里。
        // 约定：导航按钮用 data-sidebar-app 标注对应 bundleName，两个入口的显隐都由此派生，
        // 新增独立入口时只改按钮标记即可，无需再改这里。
        const navEntries = [...this.querySelectorAll('[data-sidebar-app]')];
        const visibleBundles = new Set(visibleApps.map((app) => app.bundleName));
        for (const button of navEntries) {
            // 应用被插件禁用/隐藏（主进程给出 showIcon=false）时，一级入口同步消失
            button.toggleAttribute('hidden', !visibleBundles.has(button.dataset.sidebarApp));
        }
        const navBundles = new Set(navEntries.map((button) => button.dataset.sidebarApp));
        const menuApps = visibleApps.filter((app) => !navBundles.has(app.bundleName));
        if (menuApps.length === 0) {
            // 「更多」弹层里有常驻的灵感入口：没有可展示的菜单应用时保留弹层内容，
            // 不隐藏「更多」按钮，也不清空弹层
            return;
        }

        let gridHtml = '';
        for (const app of menuApps) {
            const isMailbox = app.bundleName === 'mailbox';
            const iconUrl = app.iconUrl || `./applications/${app.bundleName}/icon.svg`;
            const appSource = app.source || '';
            // 应用名 / bundleName / iconUrl 都可能来自外部（后装应用 manifest），
            // 未转义地拼进 innerHTML 会让 displayName 里的 <img onerror=...> 执行，
            // 表现为每次刷新列表弹出注入脚本（如 alert(1)）。注意 HTML 转义挡不住
            // 内联 JS 字符串里的引号（属性解析会把 &#039; 还原成 '），所以 bundleName
            // 不进 onerror 的源码，改由 img 自己的 data-bundle-name 在运行期读取。
            const safeName = escapeHtml(app.name);
            const safeBundleName = escapeHtml(app.bundleName);
            const safeIconUrl = escapeHtml(iconUrl);
            gridHtml += `
            <button type="button" class="sb-app-popover-item" data-bundle-name="${safeBundleName}" data-app-source="${escapeHtml(appSource)}">
                <span class="sb-app-popover-icon-wrap">
                    <img src="${safeIconUrl}" alt="" data-bundle-name="${safeBundleName}" class="${/\.svg$/i.test(iconUrl) ? 'sb-app-icon-svg' : ''}" onerror="if(!this.dataset.fb1){this.dataset.fb1='1';this.src='./applications/'+this.dataset.bundleName+'/icon.png';}else if(!this.dataset.fb2){this.dataset.fb2='1';this.src='./applications/default_icon.png';}">
                    ${isMailbox ? '<span class="mailbox-unread-badge">0</span>' : ''}
                </span>
                <span class="sb-app-popover-label">${safeName}</span>
            </button>
            `;
        }
        grid.insertAdjacentHTML('beforeend', gridHtml);

        grid.querySelectorAll('.sb-app-popover-item[data-bundle-name]').forEach((item) => {
            item.addEventListener('click', () => {
                const bundleName = item.dataset.bundleName;
                window.globalControlAPI.openApplication(bundleName);
                this._dismissAppPopover();
            });
            item.addEventListener('contextmenu', (event) => {
                event.preventDefault();
                event.stopPropagation();
                const bundleName = event.currentTarget.dataset.bundleName;
                const appSource = event.currentTarget.dataset.appSource;
                this._showAppContextMenu(event.clientX, event.clientY, bundleName, appSource);
            });
        });

        this.updateMailboxBadge();
    }

    async updateMailboxBadge() {
        try {
            const counts = await window.applicationRegistryAPI.call('mailbox', 'getAllNewEmailCounts');
            const total = Object.values(counts || {}).reduce((sum, count) => sum + (count || 0), 0);
            this._applyMailboxBadge(total);
        } catch (error) {
            console.error('Failed to update mailbox badge:', error);
        }
    }

    _applyMailboxBadge(total) {
        const mailboxApp = this.querySelector('[data-bundle-name="mailbox"]');
        if (!mailboxApp) return;
        const badge = mailboxApp.querySelector('.mailbox-unread-badge');
        if (!badge) return;
        if (total > 0) {
            badge.textContent = total > 99 ? '99+' : total.toString();
            badge.classList.add('visible');
        } else {
            badge.classList.remove('visible');
        }
    }

    // 权限请求会重播，也可能早于任务列表到达。只保留定位所需的信息。
    _pendingPermissions = new Map();
    _onPermissionRequest = (id, { taskId, expiresAt }) => {
        if (!taskId || this._pendingPermissions.has(id)) return;
        this._pendingPermissions.set(id, { taskId, expiresAt });
        this._renderAutomationCount();
    };
    _onPermissionDismiss = (id) => {
        if (this._pendingPermissions.delete(id)) this._renderAutomationCount();
    };

    _pendingAutomationTask() {
        for (const { taskId, expiresAt } of this._pendingPermissions.values()) {
            if (this.isAutomationTask(taskId) && (!expiresAt || expiresAt > Date.now())) return taskId;
        }
    }

    async subscribeToAutomation() {
        const api = window.applicationRegistryAPI;
        if (!api?.callMainWorld) return;
        const refresh = async () => {
            const request = (this._countRequest = {});
            try {
                const unread = await api.callMainWorld('todomgr', 'getUnreadRuns');
                if (request !== this._countRequest || !Array.isArray(unread)) return;
                this._unreadRuns = unread;
                this._renderAutomationCount();
            } catch (error) {
                console.warn('Automation count unavailable', error);
            }
        };
        for (const button of document.querySelectorAll('.sb-automation-read')) {
            button.onclick = () => this._markAutomationRead(this._unreadRuns, true);
        }
        this._automationUnsubscribe = await api.subscribeEvent?.('todomgr', 'scheduledRunsUpdated', refresh);
        if (!this.isConnected) return this._automationUnsubscribe?.();
        await refresh();
    }

    async _markAutomationRead(targets, read) {
        if (!targets?.length) return;
        const source = escapeHtml(this._t('renderer.sidebar.automations'));
        try {
            const changed = await window.applicationRegistryAPI.callMainWorld(
                'todomgr',
                'setScheduledRead',
                targets,
                read
            );
            if (!read || !changed.length) return;
            const title = escapeHtml(this._t('renderer.automation.marked', { count: changed.length }));
            document.querySelector('notification-panel')?.onNotificationReceived('info', source, title, '', {
                label: this._t('renderer.filemgr.selection.undo'),
                onClick: () => this._markAutomationRead(changed, false)
            });
        } catch {
            window.notificationAPI?.sendNotification(
                'error',
                source,
                escapeHtml(this._t('renderer.automation.readError')),
                ''
            );
        }
    }

    _renderAutomationCount() {
        const count = this._unreadRuns?.length || 0;
        const pending = Boolean(this._pendingAutomationTask());
        const unread = count ? this._t('renderer.sidebar.groupUnreadCount', { count }) : '';
        const label = pending ? this._t('renderer.sidebar.automationPending') : unread;
        for (const clear of document.querySelectorAll('.sb-automation-read')) {
            clear.hidden = pending || !count;
            // 文案与提示统一成动作式（与可见文字同一个 key），避免一处状态一处动作
            clear.title = this._t('renderer.sidebar.markRead');
            clear.setAttribute('aria-label', clear.title);
            const label = clear.querySelector('.sb-automation-read-label');
            if (label) label.textContent = this._t('renderer.sidebar.markRead');
        }
        for (const el of document.querySelectorAll('.sb-automation-count')) {
            const button = el.parentElement;
            button.setAttribute('aria-label', this._t('renderer.sidebar.automations') + label);
            el.classList.toggle('pending', pending);
            el.textContent = button.classList.contains('sb-collapsed-btn') ? (pending ? '!' : count || '') : label;
        }
    }

    async subscribeToUnreadCounts() {
        try {
            this.unreadCountsUnsubscribe = await window.applicationRegistryAPI.subscribeEvent(
                'mailbox',
                'newEmailCountsUpdated',
                (counts) => {
                    const total = Object.values(counts || {}).reduce((sum, count) => sum + (count || 0), 0);
                    this._applyMailboxBadge(total);
                }
            );
            this.updateMailboxBadge();
        } catch (error) {
            console.error('Failed to subscribe to new email counts:', error);
        }
    }

    _refreshWaitingTags() {
        this.reloadTaskList();
    }

    _refreshBrowserIcons() {
        this.reloadTaskList();
    }

    /**
     * 浏览器活跃图标的时间兜底：集合非空时保持扫描定时器运行，空集合时停掉避免空转。
     */
    _syncBrowserActivePruneTimer() {
        if (this._browserActiveTaskIds.size > 0) {
            if (this._browserActivePruneTimer !== null) return;
            this._browserActivePruneTimer = setInterval(
                () => this._pruneBrowserActiveIcons(),
                BROWSER_ACTIVE_ICON_PRUNE_INTERVAL_MS
            );
            return;
        }
        if (this._browserActivePruneTimer !== null) {
            clearInterval(this._browserActivePruneTimer);
            this._browserActivePruneTimer = null;
        }
    }

    /**
     * 丢弃过期的浏览器活跃记录：任务结束超过保有期仍未收到新的活跃确认时清理，
     * 避免 browser-visibility-changed 事件丢失（task-view 被回收等）导致图标永久闪烁。
     */
    _pruneBrowserActiveIcons() {
        if (this._browserActiveTaskIds.size === 0) {
            this._syncBrowserActivePruneTimer();
            return;
        }
        const { removed } = pruneBrowserActiveTasks(this._browserActiveAt, this.taskList, Date.now());
        if (removed.length === 0) return;
        for (const taskId of removed) {
            this._browserActiveTaskIds.delete(taskId);
        }
        this._refreshBrowserIcons();
        this._syncBrowserActivePruneTimer();
    }

    static buildWaitingTag(taskId, waitingSet, t) {
        if (!waitingSet.has(taskId)) return '';
        return `<span class="waiting-tag inline-flex items-center px-2 py-1 rounded fs-xs leading-none font-medium whitespace-nowrap bg-orange-100 text-orange-600 border-orange-200 flex-shrink-0">${escapeHtml(t('renderer.sidebar.historyWaitingConfirmation'))}</span>`;
    }

    /**
     * 同步侧边栏任务高亮。
     * 这是任务高亮的唯一入口：既兼容历史调用 `_updateTaskHighlight()`（同步当前实例状态），
     * 也支持统一由 openTask 传入 taskId 并通过 revealCurrentTask 展开分组、滚动到可见。
     * @param {string | number | null} [taskId] 省略时沿用 this.currentTaskId
     * @param {{ revealCurrentTask?: boolean, openedAt?: number }} [options]
     * @returns {boolean | undefined} reveal 时表示任务是否在任务列表中，否则 undefined
     */
    _updateTaskHighlight(taskId, options) {
        const previousTaskId = this.currentTaskId;
        if (taskId !== undefined) this.currentTaskId = taskId;
        const container = this.querySelector('#task-list-container');
        if (!container) return false;

        const markedRead = this._markResultRead(taskId, options?.openedAt);
        const highlightChanged = previousTaskId !== this.currentTaskId;
        if (highlightChanged && this._collapsedHistoryBranch !== this.currentTaskId) {
            this._collapsedHistoryBranch = null;
        }
        // 纯选中态变化优先就地同步：整树重建会把所有运行中任务的圆环节点换掉，
        // CSS 动画从头开始，表现为点任一任务时全部转圈同时「重新转一次」
        const syncedInPlace = highlightChanged && !markedRead && this._syncTaskHighlightInPlace(this.currentTaskId);

        // 定位旧任务时可能跳过前几页，离开时恢复这些分组的最新任务。
        // 就地同步没有重建列表、DOM 仍停在原分页，不能提前清空分页状态，
        // 否则会出现「界面在深分页、内部状态已归零」的不一致
        if (!syncedInPlace && previousTaskId && previousTaskId !== this.currentTaskId) {
            for (const [groupId, page] of this._groupPages) {
                if (page.start > 0) this._groupPages.delete(groupId);
            }
        }
        const shouldRender = (highlightChanged || markedRead) && !syncedInPlace;
        if (shouldRender) this.reloadTaskList();
        if (!options?.revealCurrentTask) return undefined;
        return this._revealCurrentTask(container, shouldRender);
    }

    /**
     * 就地同步选中态：只改 is-current / aria-current / is-current-branch，不重建 DOM。
     * 返回 false 表示这次变化没法就地表达（需要换页或增删子任务分支），调用方退回整树重渲染。
     */
    _syncTaskHighlightInPlace(taskId) {
        const container = this.querySelector('#task-list-container');
        if (!container || !taskId) return false;
        // 已渲染子任务分支时，切换选中任务要整段增删分支，只能重建
        if (container.querySelector('.sb-history-branch')) return false;

        const rows = [...container.querySelectorAll('.task-item')];
        const target = rows.find((row) => row.dataset.task_id === taskId && !row.closest('[inert]'));
        // 目标行不在当前分页内：需要换页后重建
        if (!target) return false;
        // 选中带子任务的根任务需要展开它的分支，同样只能重建
        const item = this._getTaskHistoryGroups()
            .flatMap((group) => group.items)
            .find((candidate) => candidate.task.task_id === taskId);
        if (item?.children?.length) return false;

        for (const row of rows) {
            const current = row === target;
            row.classList.toggle('is-current', current);
            if (current) row.setAttribute('aria-current', 'true');
            else row.removeAttribute('aria-current');
        }
        for (const card of container.querySelectorAll('.sb-history-card.is-current-branch')) {
            card.classList.remove('is-current-branch');
            const disclosure = card.querySelector('.sb-task-name[aria-expanded]');
            disclosure?.removeAttribute('aria-expanded');
            disclosure?.querySelector('.sb-history-branch-chevron')?.remove();
        }
        target.closest('.sb-history-card')?.classList.add('is-current-branch');
        return true;
    }

    static getTaskResultStamp(task) {
        if (!task) return undefined;
        const status = getSidebarTaskStatus(task);
        if (status === 'success' || status === 'ask') return task.finished_at;
    }

    _getUnreadResultStamp(task) {
        const stamp = SideBar.getTaskResultStamp(task);
        if (
            stamp &&
            Date.parse(stamp) > this._trackCompletionsSince &&
            this._readCompletions.get(task.task_id) !== stamp
        ) {
            return stamp;
        }
    }

    _markResultRead(taskId, openedAt) {
        if (
            typeof taskId !== 'string' ||
            !taskId ||
            !Number.isFinite(openedAt) ||
            window.__isWindowVisible === false ||
            this.ownerDocument.visibilityState === 'hidden'
        ) {
            return false;
        }
        const task = this.taskList.find((item) => item.task_id === taskId);
        const stamp = this._getUnreadResultStamp(task);
        if (stamp === undefined || Date.parse(stamp) > openedAt) return false;
        this._readCompletions.set(taskId, stamp);
        this._persistReadCompletions();
        return true;
    }

    _persistReadCompletions() {
        try {
            localStorage.setItem(
                READ_COMPLETIONS_STORAGE_KEY,
                JSON.stringify(Object.fromEntries(this._readCompletions))
            );
        } catch {
            // Keep the read state available for this session if persistence fails.
        }
    }

    _revealCurrentTask(container, didRender) {
        const taskId = this.currentTaskId;
        if (!taskId) return false;
        const findRow = () =>
            [...container.querySelectorAll('.task-item')].find(
                (row) => row.dataset.task_id === taskId && !row.closest('[inert]')
            );
        let row = findRow();
        if (!row) {
            if (!this._ensureTaskRowRendered(taskId)) return false;
            row = findRow();
            didRender = true;
        }
        if (!row) return false;
        const scrollToRow = () => {
            if (!container.isConnected || this.currentTaskId !== taskId) return;
            const currentRow = row.isConnected ? row : findRow();
            const transition = currentRow
                ?.closest('.sb-history-branch.is-animating')
                ?.getAnimations?.()
                .find((animation) => animation.playState === 'running');
            if (transition) {
                // 展开后滚动容器才有足够的行程定位到分支末尾。
                transition.finished.then(scrollToRow, scrollToRow);
                return;
            }
            currentRow?.scrollIntoView?.({ block: 'nearest' });
        };
        // Scroll after the rebuild restores the previous viewport position.
        if (didRender && typeof requestAnimationFrame === 'function') requestAnimationFrame(scrollToRow);
        else scrollToRow();
        return true;
    }

    /**
     * @param {string} [view] 分组口径，默认跟随当前视图；固定折叠基线时按工作空间视图取，
     *                        避免在时间视图下把"谁是第一个工作空间"算成空。
     */
    _getTaskHistoryGroups(view = this._taskView) {
        return buildSidebarTaskGroups(this.taskList, view, new Date(), this._pinnedTaskIds, this._archivedTaskIds);
    }

    _ensureTaskRowRendered(taskId, { revealArchived = true } = {}) {
        const matches = (item) =>
            item.task.task_id === taskId || item.children.some((child) => child.task_id === taskId);
        const groups = this._getTaskHistoryGroups();
        const group = groups.find((candidate) => candidate.items.some(matches));
        if (!group || (!revealArchived && group.id === 'archived')) return false;
        const index = group.items.findIndex(matches);
        if (index < 0) return false;
        const page = this._getGroupPage(group.id);
        if (index < page.start || index >= page.end) {
            const start = Math.floor(index / TASK_PAGE_SIZE) * TASK_PAGE_SIZE;
            this._groupPages.set(group.id, { start, end: start + TASK_PAGE_SIZE });
        }
        // 定位任务是明确的展开意图：记一次增量，紧随其后的重渲染就会让分组保持展开
        const collapsed = this._isWorkspaceGroupId(group.id)
            ? this._collapsedWorkspaceGroupsFor(groups)
            : this._collapsedDateGroupsFor();
        if (collapsed.has(group.id)) this._setGroupsCollapsed([group.id], false);
        this.reloadTaskList();
        return true;
    }

    _dismissContextMenu() {
        const cleanup = this._contextMenuCleanup;
        this._contextMenuCleanup = null;
        cleanup?.();
    }

    _attachContextMenu(menu, x, y) {
        this.appendChild(menu);

        // menu 挂在 #app-root 子树内，fixed 坐标原点是内容区而非视口（见 window-frame.ts）
        const origin = fixedLayerOrigin(menu);
        menu.style.left = `${x - origin.x}px`;
        menu.style.top = `${y - origin.y}px`;

        requestAnimationFrame(() => {
            if (!menu.isConnected) return;
            const view = visibleViewportRect();
            const rect = menu.getBoundingClientRect();
            if (rect.right > view.right) {
                menu.style.left = `${Math.max(view.left, view.right - rect.width - 8) - origin.x}px`;
            }
            if (rect.bottom > view.bottom) {
                menu.style.top = `${Math.max(view.top, view.bottom - rect.height - 8) - origin.y}px`;
            }
        });

        const doc = menu.ownerDocument;
        const dismissHandler = (event) => {
            if (!menu.contains(event.target)) this._dismissContextMenu();
        };
        const timer = setTimeout(() => doc.addEventListener('click', dismissHandler, true), 0);
        this._contextMenuCleanup = () => {
            clearTimeout(timer);
            doc.removeEventListener('click', dismissHandler, true);
            menu.remove();
        };
    }

    /**
     * 构造并挂载一个 .ctx-menu 上下文菜单（与任务行右键菜单同一套 DOM 与视觉）。
     *
     * @param {number} x 视口坐标（由调用方从 contextmenu 事件取）
     * @param {number} y
     * @param {{ id: string, items: Array<{ id: string, icon: string, label: string, danger?: boolean, sepBefore?: boolean }>, actions: Record<string, () => void>, restoreFocus?: () => void }} options
     *        items 决定条目与顺序，sepBefore 表示本条之前插一条分隔线；actions 按 data-action 绑定点击。
     */
    _mountContextMenu(x, y, { id, items, actions, restoreFocus }) {
        this._dismissContextMenu();
        this._dismissMultiSelectMenu();

        const menu = document.createElement('div');
        menu.id = id;
        menu.className = 'ctx-menu';
        menu.style.minWidth = '180px';
        menu.innerHTML = items
            .map((item) => {
                const sep = item.sepBefore ? '<div class="ctx-divider"></div>' : '';
                const itemCls = `ctx-item${item.danger ? ' danger' : ''}`;
                return (
                    `${sep}<button class="${itemCls}" data-action="${item.id}">` +
                    `<span class="ctx-icon-sm"><i class="${item.icon}"></i></span>` +
                    `<span class="ctx-label">${escapeHtml(item.label)}</span></button>`
                );
            })
            .join('');

        const closeFromMenu = () => {
            this._dismissContextMenu();
            restoreFocus?.();
        };
        for (const [action, handler] of Object.entries(actions)) {
            menu.querySelector(`[data-action="${action}"]`)?.addEventListener('click', () => {
                closeFromMenu();
                handler();
            });
        }
        if (restoreFocus) {
            menu.addEventListener('keydown', (event) => {
                if (event.key !== 'Escape') return;
                event.preventDefault();
                event.stopPropagation();
                closeFromMenu();
            });
            menu.addEventListener('focusout', (event) => {
                if (menu.isConnected && !menu.contains(event.relatedTarget)) this._dismissContextMenu();
            });
        }
        this._attachContextMenu(menu, x, y);
        if (restoreFocus) menu.querySelector('.ctx-item')?.focus({ preventScroll: true });
    }

    _dismissDebugMenu() {
        const existing = this.querySelector('#debug-context-menu');
        if (existing) existing.remove();
        document.removeEventListener('click', this._debugMenuDismissHandler, true);
        this._debugMenuDismissHandler = null;
    }

    _showDebugMenu(event) {
        this._dismissDebugMenu();

        const targetEl = event.target?.closest?.('button') || event.target;
        const rect = targetEl.getBoundingClientRect();

        const menu = document.createElement('div');
        menu.id = 'debug-context-menu';
        menu.className = 'ctx-menu';
        menu.style.cssText = 'position:fixed;z-index:99999;min-width:180px;';

        const svgIcon = (path) =>
            `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;

        const items = [
            {
                id: 'dev-tools',
                icon: svgIcon('<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>'),
                label: this._t('renderer.toolbar.developerTools'),
                action: () => {
                    window.settingAPI.openDevTools();
                }
            },
            {
                id: 'logs',
                icon: svgIcon(
                    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>'
                ),
                label: this._t('renderer.toolbar.logs'),
                action: () => {
                    window.settingAPI.openLogWindow();
                }
            },
            {
                id: 'config-dir',
                icon: svgIcon(
                    '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>'
                ),
                label: this._t('renderer.toolbar.openConfigDir'),
                action: () => {
                    window.settingAPI.openConfigDirectory();
                }
            },
            {
                id: 'adminconsole',
                icon: svgIcon('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>'),
                label: this._t('renderer.toolbar.admin'),
                action: () => {
                    // 管理后台是 showIcon=false 的应用：不进应用列表，只从调试菜单进入
                    window.globalControlAPI.openApplication('adminconsole');
                }
            }
        ];

        menu.innerHTML = items
            .map(
                (item) =>
                    `<button class="ctx-item" data-action="${item.id}">
                        <span class="ctx-icon-sm">${item.icon}</span>
                        <span class="ctx-label">${item.label}</span>
                    </button>`
            )
            .join('');

        this.appendChild(menu);

        // Position: above the button, aligned to its left edge
        requestAnimationFrame(() => {
            const view = visibleViewportRect();
            const origin = fixedLayerOrigin(menu);
            const menuRect = menu.getBoundingClientRect();
            let left = rect.left;
            let top = rect.top - menuRect.height - 4;
            if (left + menuRect.width > view.right) {
                left = view.right - menuRect.width - 8;
            }
            if (top < view.top) {
                top = rect.bottom + 4;
            }
            menu.style.left = `${left - origin.x}px`;
            menu.style.top = `${top - origin.y}px`;
        });

        // Bind actions
        items.forEach((item) => {
            menu.querySelector(`[data-action="${item.id}"]`).addEventListener('click', () => {
                this._dismissDebugMenu();
                item.action();
            });
        });

        // Dismiss on outside click
        this._debugMenuDismissHandler = (e) => {
            if (!menu.contains(e.target)) {
                this._dismissDebugMenu();
            }
        };
        setTimeout(() => {
            if (this._debugMenuDismissHandler) {
                document.addEventListener('click', this._debugMenuDismissHandler, true);
            }
        }, 0);
    }

    _showTaskInfoModal(taskId) {
        const t = (key) => this._t(key);
        const overlay = document.createElement('div');
        overlay.className = 'od-taskinfo-overlay od-confirm-modal-overlay';
        if (detectDarkMode()) {
            overlay.classList.add('od-modal-dark');
        }
        overlay.innerHTML = `
<style>${MODAL_CSS}
    /* 任务信息弹窗 · 基于 MODAL_CSS 顶部色带风格扩展（设计规范见 docs/designs/modal.html） */
    .od-taskinfo-overlay {
        /* 弹窗内显式声明 UI 字体，不依赖文档继承链 */
        font-family: var(--font-sans, 'HarmonyOS Sans', 'PingFang SC', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif);
        /* 复制成功反馈色（浅/深） */
        --ti-success: #1F9D66;
    }
    .od-taskinfo-overlay.od-modal-dark { --ti-success: #3DBF82; }
    .od-taskinfo-overlay .od-confirm-modal-card { width: 480px; }
    .od-taskinfo-rows { padding: 4px 0; }
    .od-taskinfo-row {
        display: flex; align-items: center; gap: 10px;
        padding: 9px 0;
        border-bottom: 1px solid var(--mc-line-soft);
    }
    .od-taskinfo-row:last-child { border-bottom: none; }
    .od-taskinfo-label {
        font-size: 11.5px; font-weight: 500; color: var(--mc-ink3);
        min-width: 76px; flex-shrink: 0;
    }
    .od-taskinfo-value {
        font-size: 12.5px; color: var(--mc-ink2); line-height: 1.5;
        /* 西文走全局等宽栈；等宽字体普遍缺中文字形，monospace 之前插入 UI 中文字体，
           避免任务名等中文内容回退到系统默认等宽字体（Windows 下为宋体） */
        font-family: 'Maple Mono', 'Cascadia Code', 'Fira Code', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, 'HarmonyOS Sans', 'PingFang SC', 'Microsoft YaHei', monospace;
        flex: 1; min-width: 0; word-break: break-all; margin-right: 6px;
    }
    .od-taskinfo-copy-btn {
        width: 28px; height: 28px; border-radius: 7px; border: none; padding: 0;
        background: transparent; cursor: pointer; flex-shrink: 0;
        display: flex; align-items: center; justify-content: center;
        color: var(--mc-ink4); transition: background 0.15s, color 0.15s;
    }
    .od-taskinfo-copy-btn:hover { background: var(--mc-hover); color: var(--mc-ink2); }
    .od-taskinfo-copy-btn:active { transform: scale(0.92); }
    .od-taskinfo-copy-btn i { font-size: 13px; }
    .od-taskinfo-copy-btn.copied i { color: var(--ti-success); }
    .od-taskinfo-loading {
        text-align: center; padding: 28px; color: var(--mc-ink3); font-size: 12.5px;
    }
    .od-taskinfo-error {
        text-align: center; padding: 28px; color: var(--mc-red); font-size: 12.5px;
    }
</style>
<div class="od-confirm-modal-card">
    <div class="od-confirm-modal-banner info">
        <div class="od-confirm-modal-icon">${renderIcon('fa-circle-info')}</div>
        <div class="od-confirm-modal-banner-text">
            <div class="od-confirm-modal-title">${t('renderer.sidebar.taskInfoTitle')}</div>
        </div>
        <button class="od-confirm-modal-close" data-action="close" aria-label="${t('renderer.sidebar.taskInfoClose')}">${CLOSE_SVG}</button>
    </div>
    <div class="od-confirm-modal-body">
        <div class="od-taskinfo-rows">
            <div class="od-taskinfo-loading">
                <i class="fas fa-spinner fa-spin"></i> ${t('renderer.sidebar.taskInfoLoading')}
            </div>
        </div>
    </div>
    <div class="od-confirm-modal-footer">
        <button class="od-confirm-btn od-confirm-btn-primary" data-action="close">${t('renderer.sidebar.taskInfoClose')}</button>
    </div>
</div>`;

        let closed = false;
        // 复制按钮的图标还原定时器登记表：连点去重、关闭弹窗时统一清理，
        // 避免句柄泄漏（在测试环境会拖住 Jest worker 的退出宽限期）
        const copyRestoreTimers = new Set();
        const close = () => {
            if (closed) return;
            closed = true;
            copyRestoreTimers.forEach((timer) => clearTimeout(timer));
            copyRestoreTimers.clear();
            overlay.classList.add('od-modal-leaving');
            setTimeout(() => overlay.remove(), MODAL_ANIM_DURATION_OUT);
            document.removeEventListener('keydown', escHandler);
        };

        const escHandler = (e) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                close();
            }
        };
        document.addEventListener('keydown', escHandler);

        bindOverlayDismiss(
            overlay,
            close,
            (tgt) => !!(tgt && tgt.classList && tgt.classList.contains('od-confirm-modal-overlay'))
        );

        overlay.querySelectorAll('[data-action="close"]').forEach((btn) => {
            btn.addEventListener('click', close);
        });

        document.body.appendChild(overlay);

        // 加载任务信息
        const rowsContainer = overlay.querySelector('.od-taskinfo-rows');
        window.taskManagerAPI
            .getTaskInfo(taskId)
            .then((info) => {
                if (closed) return;
                const rows = [
                    {
                        label: t('renderer.sidebar.taskInfoName'),
                        value: info.task_name || t('renderer.sidebar.taskInfoUnnamed')
                    },
                    { label: t('renderer.sidebar.taskInfoId'), value: info.task_id },
                    { label: t('renderer.sidebar.taskInfoStatus'), value: info.task_status },
                    { label: t('renderer.sidebar.taskInfoDataFile'), value: info.task_json_path },
                    {
                        label: t('renderer.sidebar.taskInfoModel'),
                        value: info.model || t('renderer.sidebar.taskInfoDefaultModel')
                    }
                ];
                if (info.parent_id) {
                    rows.splice(2, 0, { label: t('renderer.sidebar.taskInfoParentId'), value: info.parent_id });
                }
                rowsContainer.innerHTML = rows
                    .map((row) => {
                        const escaped = escapeHtml(row.value);
                        return `<div class="od-taskinfo-row">
                    <span class="od-taskinfo-label">${row.label}</span>
                    <span class="od-taskinfo-value">${escaped}</span>
                    <button class="od-taskinfo-copy-btn" data-copy="${escaped}" title="${t('renderer.sidebar.taskInfoCopy')}">
                        <i class="fa-regular fa-copy"></i>
                    </button>
                </div>`;
                    })
                    .join('');

                // 绑定复制按钮事件
                rowsContainer.querySelectorAll('.od-taskinfo-copy-btn').forEach((btn) => {
                    let restoreTimer = null;
                    btn.addEventListener('click', async () => {
                        const text = btn.dataset.copy;
                        try {
                            await navigator.clipboard.writeText(text);
                            btn.classList.add('copied');
                            const icon = btn.querySelector('i');
                            icon.className = 'fa-solid fa-check';
                            // 连点时先清掉上一次的还原定时器，否则最早到期的那个
                            // 会把刚切换的 ✓ 图标又还原回去
                            if (restoreTimer) {
                                clearTimeout(restoreTimer);
                                copyRestoreTimers.delete(restoreTimer);
                            }
                            const timer = setTimeout(() => {
                                restoreTimer = null;
                                copyRestoreTimers.delete(timer);
                                btn.classList.remove('copied');
                                icon.className = 'fa-regular fa-copy';
                            }, 1500);
                            restoreTimer = timer;
                            copyRestoreTimers.add(timer);
                        } catch {
                            // fallback: 选中文本让用户手动复制
                            const valueEl = btn.parentElement.querySelector('.od-taskinfo-value');
                            if (valueEl) {
                                const range = document.createRange();
                                range.selectNodeContents(valueEl);
                                const sel = window.getSelection();
                                sel.removeAllRanges();
                                sel.addRange(range);
                            }
                        }
                    });
                });
            })
            .catch((err) => {
                if (closed) return;
                rowsContainer.innerHTML = `<div class="od-taskinfo-error">
                <i class="fas fa-triangle-exclamation"></i> ${t('renderer.sidebar.taskInfoLoadFailed')}${escapeHtml(err.message || String(err))}
            </div>`;
            });
    }

    _showAppContextMenu(x, y, bundleName, appSource) {
        const isUserApp = appSource === 'user';
        const items = [
            { id: 'open', icon: 'fa-solid fa-arrow-right', label: this._t('renderer.sidebar.appMenu.open') }
        ];
        // 浏览器应用依赖 webview（iframe 内不可用），只能内联挂载在主窗口，不提供独立窗口入口
        if (bundleName !== 'browser') {
            items.push({
                id: 'new-window',
                icon: 'fa-solid fa-external-link-alt',
                label: this._t('renderer.sidebar.appMenu.newWindow')
            });
        }
        if (isUserApp) {
            items.push({
                id: 'edit',
                icon: 'fa-solid fa-pen-to-square',
                label: this._t('renderer.sidebar.appMenu.edit'),
                sepBefore: true
            });
        }

        this._mountContextMenu(x, y, {
            id: 'app-context-menu',
            items,
            actions: {
                open: () => {
                    window.globalControlAPI.openApplication(bundleName);
                    this._dismissAppPopover();
                },
                'new-window': () => {
                    this._dismissAppPopover();
                    window.applicationRegistryAPI.openInNewWindow(bundleName);
                },
                edit: () => {
                    this._dismissAppPopover();
                    window.globalControlAPI.openApplication('appmgr');
                    // 延迟通知 appmgr 打开编辑界面
                    setTimeout(() => {
                        document.dispatchEvent(new CustomEvent('appmgr:editApp', { detail: { bundleName } }));
                    }, 300);
                }
            }
        });
    }

    _getPinTarget(taskId, parents = taskParentMap(this.taskList)) {
        return resolveRootTaskId(taskId, parents);
    }

    _applyMembership(data) {
        this._pinnedTaskIds = new Set(data.favorited_tasks);
        if (Array.isArray(data.archived_tasks)) this._archivedTaskIds = new Set(data.archived_tasks);
    }

    _startLoadingPinnedTasks() {
        if (this._pinnedTasksLoading) return;
        this._pinnedTasksLoading = true;
        this._pinnedTasksLoadPromise = this._loadPinnedTasks().finally(() => {
            this._pinnedTasksLoading = false;
            if (this.isConnected) this.reloadTaskList();
        });
    }

    /**
     * 从主进程读取置顶任务与分组折叠状态，并在首次启动时把旧版 localStorage 里的置顶数据迁移过去。
     *
     * 旧版本（od_favorited_tasks）把置顶存在渲染进程 localStorage 里，会随 origin 变化
     * 丢失（dev server 的 http://localhost:5173 与构建产物的 file:// 是两套隔离存储）。
     * 现在以主进程 task_view.json 为单一来源。主进程分别确认每个 origin 的迁移，
     * 确认后渲染进程才清掉当前 origin 的旧键。
     */
    async _loadPinnedTasks() {
        const api = window.taskManagerAPI;
        if (!api?.getTaskView) return false;
        try {
            // 跨窗口推送可能先于旧快照的 IPC 回包抵达。
            const generation = this._membershipGeneration;
            const data = await api.getTaskView();
            if (generation === this._membershipGeneration) this._applyMembership(data);
            this._applyTaskView(data.default_view);
            this._applyCollapsedGroups(data);
            // 仅在主进程尚未迁移过时读取旧键，避免每次启动都做一次无效上报
            const legacyIds = data.legacy_favorites_migrated ? [] : this._readLegacyPinnedTasks();
            if (legacyIds.length === 0) return true;
            const beforeMigration = this._membershipGeneration;
            const migrated = await api.migrateLegacyFavorites(legacyIds);
            if (beforeMigration === this._membershipGeneration) this._applyMembership(migrated);
            // IPC 回包丢失时旧键仍可保留；已提交的来源不会重复并入。
            if (migrated.legacy_favorites_migrated) this._clearLegacyPinnedTasks();
            return migrated.legacy_favorites_migrated;
        } catch (error) {
            // 拉取失败时保留旧 localStorage 数据不动，避免既读不到也没有备份
            console.warn('[sidebar] Failed to load pinned tasks', error);
            return false;
        }
    }

    /**
     * 应用主进程保存的分组口径。
     *
     * task_view.json 是单一来源，回包后覆盖首帧用的 localStorage 镜像，让两者始终同值；
     * 视图变了要清掉分组分页，否则会带着另一种口径的分页状态渲染。
     * 缺省（没有记录）时保留首帧口径不动，老版本升级上来不会突然跳视图。
     */
    _applyTaskView(view) {
        if (view !== 'time' && view !== 'workspace') return;
        if (this._taskView === view) return;
        this._taskView = view;
        this._groupToggleIntent.expand.delete('archived');
        this._groupPages.clear();
        localStorage.setItem(TASK_VIEW_STORAGE_KEY, view);
    }

    /**
     * 用主进程保存的分组折叠状态初始化基线，打开界面时自动恢复原样。
     *
     * 工作空间：字段缺失时保留首次切换时的默认集合，用户尚未切换时仍按当前排序推导；
     * 空数组是用户明确展开全部分组的记录，两者必须区分，否则"全部展开"重启后会退回默认策略。
     * 置顶分组：只恢复"收起"这一个布尔，今天/更早不落盘。
     * 记录到达前用户已经做过的操作记在 _groupToggleIntent 里，按"基线 + 增量"生效，不会被这里覆盖。
     */
    _applyCollapsedGroups(data) {
        const workspaceGroups = data.collapsed_workspace_groups;
        if (Array.isArray(workspaceGroups)) this._collapsedWorkspaceGroupIds = new Set(workspaceGroups);
        // 旧版本会保存展开状态，启动时仍以收起为基线。
        const collapsedDateGroups = ['archived'];
        if (data.collapsed_pinned === true) collapsedDateGroups.push('pinned');
        this._collapsedDateGroupIds = new Set(collapsedDateGroups);
        this._collapsedGroupsLoaded = true;
        if (this._collapsedGroupsSavePending) {
            this._collapsedGroupsSavePending = false;
            this._saveCollapsedGroups();
        }
    }

    /** 分组 id 是否属于工作空间视图（其余是置顶/今天/更早这些按时间划分的分组）。 */
    _isWorkspaceGroupId(groupId) {
        return groupId.startsWith('workspace:');
    }

    /**
     * 在基线集合上叠加本次会话的折叠操作。
     *
     * @param {Set<string>} base 基线：读回的记录，或没有记录时的默认策略
     * @param {boolean} workspace 只叠加工作空间分组（false 时只叠加日期分组）的增量
     */
    _withGroupToggleIntent(base, workspace) {
        const { collapse, expand } = this._groupToggleIntent;
        if (collapse.size === 0 && expand.size === 0) return base;
        const merged = new Set(base);
        for (const id of collapse) if (this._isWorkspaceGroupId(id) === workspace) merged.add(id);
        for (const id of expand) if (this._isWorkspaceGroupId(id) === workspace) merged.delete(id);
        return merged;
    }

    /**
     * 工作空间分组当前生效的收起集合；基线为 null（没有记录）时按默认策略只展开第一个。
     *
     * @param {object[]} [groups] 工作空间视图的分组列表，只有基线为 null 时才会用到
     */
    _collapsedWorkspaceGroupsFor(groups = []) {
        const base = this._collapsedWorkspaceGroupIds ?? this._defaultCollapsedWorkspaceGroups(groups);
        return this._withGroupToggleIntent(base, true);
    }

    /** 日期分组（置顶/今天/更早）当前生效的收起集合。 */
    _collapsedDateGroupsFor() {
        return this._withGroupToggleIntent(this._collapsedDateGroupIds ?? new Set(), false);
    }

    /**
     * 没有折叠记录时的默认收起集合：只展开第一个工作空间，其余收起。
     *
     * 空分组不会出现在列表里，也就不该被记成收起——过滤放在这里，
     * 调用方不必各自再过滤一遍，避免"谁是第一个"出现两份口径。
     */
    _defaultCollapsedWorkspaceGroups(groups) {
        const workspaceGroups = groups.filter((group) => group.items.length > 0 && this._isWorkspaceGroupId(group.id));
        return new Set(workspaceGroups.slice(1).map((group) => group.id));
    }

    /**
     * 记录一次分组折叠操作，批量收起时只保存一次。
     *
     * 用户操作记录为增量，叠加在读回的记录或首次切换时的默认集合上。
     *
     * @param {string[]} groupIds 分组 id（workspace:<path> / pinned / today / earlier / archived）
     * @param {boolean} collapsed 目标状态，true 表示收起
     */
    _setGroupsCollapsed(groupIds, collapsed) {
        const workspace = groupIds.some((id) => this._isWorkspaceGroupId(id));
        if (workspace && this._collapsedWorkspaceGroupIds === null) {
            // 固定操作时看到的默认集合，避免读回偏好前工作空间重排改变其他分组的状态。
            this._collapsedWorkspaceGroupIds = this._defaultCollapsedWorkspaceGroups(
                this._getTaskHistoryGroups('workspace')
            );
        }
        const { collapse, expand } = this._groupToggleIntent;
        for (const id of groupIds) {
            (collapsed ? collapse : expand).add(id);
            (collapsed ? expand : collapse).delete(id);
        }
        // 今天/更早只保留会话内状态，归档分组的展开状态仅在本次视图内有效。
        if (workspace || groupIds.includes('pinned')) this._saveCollapsedGroups();
    }

    /**
     * 把分组折叠状态回写到主进程 task_view.json。
     *
     * 快照按"基线 + 增量"在调用当下算，由主进程按收到的顺序串行写入；写失败只打日志——
     * 内存状态仍是最新，下一次切换会把整份快照重发一次。
     * 记录还没从主进程读回来时不落盘（此刻没有基线，整份覆盖会把上次的记录清空），
     * 改为挂起，等 _applyCollapsedGroups 建立基线后补发。
     */
    _saveCollapsedGroups() {
        const api = window.taskManagerAPI;
        if (!api?.saveCollapsedGroups) return;
        if (!this._collapsedGroupsLoaded) {
            this._collapsedGroupsSavePending = true;
            this._startLoadingPinnedTasks();
            return;
        }
        // 只切换置顶分组时保留缺省的工作空间偏好。
        const collapsedWorkspaceGroups =
            this._collapsedWorkspaceGroupIds === null ? undefined : [...this._collapsedWorkspaceGroupsFor()];
        const collapsedPinned = this._collapsedDateGroupsFor().has('pinned');
        // 立即交给主进程，退出时才能等待所有已提交的快照落盘。
        this._collapsedGroupsSavePromise = api
            .saveCollapsedGroups(collapsedWorkspaceGroups, collapsedPinned)
            .catch((error) => {
                console.warn('[sidebar] Failed to save collapsed groups', error);
            });
    }

    /**
     * 把分组口径回写到主进程 task_view.json。
     *
     * 写失败只打日志：内存状态仍是最新，下次切换会重新提交。
     * localStorage 镜像由 _applyTaskView 同步更新，冷启动首帧才能直接渲染上次的视图。
     */
    _saveDefaultView(view) {
        const api = window.taskManagerAPI;
        if (!api?.saveDefaultView) return;
        this._taskViewSavePromise = api.saveDefaultView(view).catch((error) => {
            console.warn('[sidebar] Failed to save default view', error);
        });
    }

    _readLegacyPinnedTasks() {
        try {
            const stored = JSON.parse(localStorage.getItem(PINNED_TASKS_STORAGE_KEY) || '[]');
            return Array.isArray(stored) ? stored.filter((id) => typeof id === 'string' && id) : [];
        } catch {
            return [];
        }
    }

    _clearLegacyPinnedTasks() {
        try {
            localStorage.removeItem(PINNED_TASKS_STORAGE_KEY);
        } catch {
            // 清理失败只意味着旧键残留，主进程已有闸门，不会重复迁移
        }
    }

    _togglePinnedTask(taskId, desired) {
        return this._toggleTaskGroup(taskId, 'pinned', { desired });
    }

    /** 等待最近一次置顶或归档切换完成（主进程回写 + 重渲染）。 */
    _pinnedTasksToggleSettled() {
        return this._taskGroupTogglePromise ?? Promise.resolve();
    }

    _isArchiveBlocked(rootId, parents = taskParentMap(this.taskList)) {
        if (this._archivedTaskIds.has(rootId)) return false;
        return isTaskTreeBusy(rootId, this.taskList, parents, this._waitingTaskIds);
    }

    _toggleArchivedTask(taskId, desired) {
        return this._toggleTaskGroup(taskId, 'archived', { desired });
    }

    _archiveSelectedTasks() {
        const selection = this._multiSelectIds;
        if (!selection.size) return;
        const batch = { tasks: this.taskList, parents: taskParentMap(this.taskList) };
        for (const id of selection) {
            this._toggleTaskGroup(id, 'archived', { batch });
        }
        this._taskGroupTogglePromise = this._taskGroupTogglePromise.then(() => {
            if (this._multiSelectIds === selection) this._exitMultiSelect();
            else this.reloadTaskList();
        });
        return this._taskGroupTogglePromise;
    }

    _toggleTaskGroup(taskId, group, { batch, desired } = {}) {
        const pin = group === 'pinned';
        const previous = this._taskGroupTogglePromise ?? this._pinnedTasksLoadPromise ?? Promise.resolve();
        this._taskGroupTogglePromise = previous.then(async () => {
            try {
                // 列表订阅整批替换快照。复用父链索引，运行和等待状态仍逐项读取。
                if (batch && batch.tasks !== this.taskList) {
                    batch.tasks = this.taskList;
                    batch.parents = taskParentMap(this.taskList);
                }
                const parents = batch?.parents ?? taskParentMap(this.taskList);
                const id = this._getPinTarget(taskId, parents);
                // 批量归档跳过已知的归档项，主进程还会在写队列中校验最新状态。
                if (batch && this._archivedTaskIds.has(id)) return;
                const current = pin ? this._pinnedTaskIds : this._archivedTaskIds;
                const next = desired ?? !current.has(id);
                // 菜单打开后或排队期间，整棵任务树的运行状态都可能变化。
                if (!pin && next && this._isArchiveBlocked(id, parents)) {
                    window.notificationAPI?.sendNotification(
                        'info',
                        this._t('renderer.sidebar.archiveTask'),
                        this._t('renderer.sidebar.archiveTaskBusy'),
                        ''
                    );
                    return;
                }
                const generation = this._membershipGeneration;
                const result = pin
                    ? await window.taskManagerAPI.toggleFavoriteTask(id, next)
                    : await window.taskManagerAPI.toggleArchiveTask(id, next);
                if (generation === this._membershipGeneration) this._applyMembership(result);
                if (!batch && (!pin || !this._ensureTaskRowRendered(id))) this.reloadTaskList();
            } catch (error) {
                console.warn('[sidebar] Failed to update task group', group, error);
                window.notificationAPI?.sendNotification(
                    'error',
                    this._t(pin ? 'renderer.sidebar.pinTask' : 'renderer.sidebar.archiveTask'),
                    this._t(pin ? 'renderer.sidebar.pinTaskSaveFailed' : 'renderer.sidebar.archiveTaskSaveFailed'),
                    ''
                );
            }
        });
        return this._taskGroupTogglePromise;
    }

    async _waitForPinnedTasksBeforeDelete() {
        if (await this._pinnedTasksLoadPromise) {
            await this._taskGroupTogglePromise;
            return true;
        }
        window.notificationAPI?.sendNotification(
            'error',
            this._t('common.delete'),
            this._t('renderer.sidebar.pinTaskLoadFailed'),
            ''
        );
        return false;
    }

    async _deleteTasks(taskIds, expectedArchived) {
        const childrenByParent = new Map();
        for (const task of this.taskList) {
            if (!task.parent_id) continue;
            const children = childrenByParent.get(task.parent_id) ?? [];
            children.push(task.task_id);
            childrenByParent.set(task.parent_id, children);
        }
        const knownRemovedIds = new Set(taskIds);
        for (const id of knownRemovedIds) {
            for (const childId of childrenByParent.get(id) ?? []) knownRemovedIds.add(childId);
        }
        const leaveIfRemoved = (removedIds) => {
            const api = window.globalControlAPI;
            const activeTaskId = api.getActiveTaskId ? api.getActiveTaskId() : this.currentTaskId;
            if (!removedIds.has(activeTaskId)) return;
            this._updateTaskHighlight(null);
            api.openTask(null);
        };
        leaveIfRemoved(knownRemovedIds);
        for (const taskId of taskIds) {
            const removedIds =
                expectedArchived === undefined
                    ? await window.taskManagerAPI.removeTask(taskId, true)
                    : await window.taskManagerAPI.removeTask(taskId, true, expectedArchived.get(taskId));
            // 以主进程的删除结果为准，覆盖侧栏快照尚未收到的子任务。
            leaveIfRemoved(new Set(removedIds));
            for (const removedId of removedIds) window.globalControlAPI.removeTaskViewCache(removedId, true);
        }
    }

    /**
     * 删除任务的唯一入口：确认弹窗 → 清任务视图缓存 → 当前任务回首页 → 删除。
     * 右键菜单、悬停删除按钮与触摸左滑删除共用，避免文案与流程分叉。
     */
    async _confirmAndDeleteTask(taskId) {
        const task = this.taskList.find((item) => item.task_id === taskId);
        const taskName = escapeHtml(displayTaskName(task?.task_name, this._t));
        const confirmed = await showConfirmModal({
            icon: 'fa-trash-can',
            iconBg: '#FEF2F2',
            iconColor: '#DC2626',
            title: this._t('renderer.sidebar.deleteTask'),
            message: this._t('renderer.sidebar.deleteTaskConfirm', { taskName }),
            confirmText: this._t('common.delete'),
            cancelText: this._t('common.cancel'),
            danger: true
        });
        if (!confirmed) return;
        await this._deleteTasks([taskId]);
        this._exitMultiSelect();
    }

    /**
     * 批量删除多个任务：过滤置顶任务 → 确认弹窗 → 逐个清缓存删除 → 当前任务回首页 → 刷新。
     * 置顶任务不参与批量删除，与分组删除的口径一致；全部被滤除时不弹确认。
     */
    async _confirmAndDeleteTasks(taskIds) {
        if (!(await this._waitForPinnedTasksBeforeDelete())) return false;
        const parents = taskParentMap(this.taskList);
        const deletableIds = taskIds.filter((id) => !this._pinnedTaskIds.has(resolveRootTaskId(id, parents)));
        const scope = new Map(
            deletableIds.map((id) => [id, this._archivedTaskIds.has(resolveRootTaskId(id, parents))])
        );
        if (deletableIds.length === 0) {
            // 所选任务全部是置顶任务：无可删项，明确反馈而非静默
            window.notificationAPI?.sendNotification(
                'info',
                this._t('renderer.sidebar.deleteSelectedTasks'),
                this._t('renderer.sidebar.deleteSelectedTasksAllPinned'),
                ''
            );
            return false;
        }
        const code = generateChallengeCode();
        const confirmed = await showConfirmModal({
            icon: 'fa-trash',
            iconBg: '#FEF2F2',
            iconColor: '#DC2626',
            title: this._t('renderer.sidebar.deleteSelectedTasks'),
            message: this._t('renderer.sidebar.deleteSelectedTasksConfirm', { count: deletableIds.length }),
            confirmText: this._t('common.delete'),
            cancelText: this._t('common.cancel'),
            danger: true,
            challenge: code,
            challengeHint: this._t('confirm.delete.challenge_hint', { code })
        });
        if (!confirmed) return false;
        await this._deleteTasks(deletableIds, scope);
        this._exitMultiSelect();
        this.reloadTaskList();
        return true;
    }

    /**
     * 任务列表多选/框选交互：状态在 this 上，DOM 交互在独立控制器里。
     */
    _initMultiSelect() {
        this._multiSelectController?.destroy();
        this._multiSelectController = null;
        const container = this.querySelector('#task-list-container');
        if (!container) return;
        this._multiSelectController = attachSidebarMultiSelect(container, {
            isMultiSelect: () => this._multiSelect,
            setMultiSelect: (on) => (on ? this._enterMultiSelect(this._multiSelectIds) : this._exitMultiSelect()),
            getSelection: () => this._multiSelectIds,
            setSelection: (ids, anchorId) => {
                this._multiSelectIds = ids;
                this._multiSelectAnchorId = anchorId;
                this._multiSelectController?.syncAfterRender();
            }
        });
    }

    /**
     * 进入多选形态：重渲染任务列表，任务名左侧的状态图标替换为圆形选择框。
     * 不预选任何任务；进入多选不弹菜单，等用户框选/点选。
     */
    _enterMultiSelect(initialIds) {
        this._multiSelect = true;
        this._multiSelectIds = initialIds instanceof Set ? initialIds : new Set();
        this._multiSelectAnchorId = null;
        this._dismissContextMenu();
        this.reloadTaskList();
    }

    /** 退出多选形态并恢复常规渲染 */
    _exitMultiSelect() {
        if (!this._multiSelect) return;
        this._multiSelect = false;
        this._multiSelectIds = new Set();
        this._multiSelectAnchorId = null;
        this._dismissMultiSelectMenu();
        this.reloadTaskList();
    }

    _dismissMultiSelectMenu() {
        this.querySelector('#task-multi-select-menu')?.remove();
        if (this._multiSelectMenuDismissHandler) {
            document.removeEventListener('click', this._multiSelectMenuDismissHandler, true);
            this._multiSelectMenuDismissHandler = null;
        }
    }

    /**
     * 多选形态的独立右键菜单：归档或删除已选任务。
     * 菜单自身不展示选中行之外的项；退出多选的路径由多选控制器统一处理。
     */
    _showMultiSelectContextMenu(x, y) {
        this._dismissMultiSelectMenu();
        this._dismissContextMenu();
        const taskIds = Array.from(this._multiSelectIds);
        if (taskIds.length === 0) return;

        const menu = document.createElement('div');
        menu.id = 'task-multi-select-menu';
        menu.className = 'ctx-menu sb-multi-menu';
        menu.style.minWidth = '180px';
        menu.innerHTML =
            `<button class="ctx-item" data-action="archive-selected">` +
            `<span class="ctx-icon-sm"><i class="fa-solid fa-box-archive"></i></span>` +
            `<span class="ctx-label">${this._t('renderer.sidebar.archiveSelectedTasksWithCount', {
                count: taskIds.length
            })}</span></button>` +
            `<button class="ctx-item danger" data-action="delete-selected">` +
            `<span class="ctx-icon-sm"><i class="fa-solid fa-trash-can"></i></span>` +
            `<span class="ctx-label">${this._t('renderer.sidebar.deleteSelectedTasksWithCount', {
                count: taskIds.length
            })}</span></button>`;
        this.appendChild(menu);

        const origin = fixedLayerOrigin(menu);
        menu.style.left = `${x - origin.x}px`;
        menu.style.top = `${y - origin.y}px`;

        requestAnimationFrame(() => {
            const view = visibleViewportRect();
            const rect = menu.getBoundingClientRect();
            if (rect.right > view.right) {
                menu.style.left = `${view.right - rect.width - 8 - origin.x}px`;
            }
            if (rect.bottom > view.bottom) {
                menu.style.top = `${view.bottom - rect.height - 8 - origin.y}px`;
            }
        });

        menu.querySelector('[data-action="archive-selected"]').addEventListener('click', () => {
            this._dismissMultiSelectMenu();
            this._archiveSelectedTasks();
        });
        menu.querySelector('[data-action="delete-selected"]').addEventListener('click', async () => {
            this._dismissMultiSelectMenu();
            // 菜单打开期间选区可能已被外部刷新剔除部分任务，点击时现取而非用快照
            await this._confirmAndDeleteTasks(Array.from(this._multiSelectIds));
        });

        // 菜单外点击关闭菜单但保持多选状态；退出多选由控制器的选区外点击逻辑负责。
        // 延迟注册是为吞掉「打开菜单的那次右键」自身冒泡；注册时必须校验句柄仍然有效，
        // 否则菜单若在 0ms 内被关闭，这里会把 null 注册进 document 污染后续 click。
        this._multiSelectMenuDismissHandler = (e) => {
            if (!menu.contains(e.target)) {
                this._dismissMultiSelectMenu();
            }
        };
        setTimeout(() => {
            if (this._multiSelectMenuDismissHandler) {
                document.addEventListener('click', this._multiSelectMenuDismissHandler, true);
            }
        }, 0);
    }

    /**
     * 多选形态下行点击：Shift 以锚点做区间选；普通点击（含 Ctrl/Cmd 点击、触屏轻点）都是
     * toggle——已选中则取消，未选中则加选，其余已选行保留（取消到空也保持多选形态）。
     */
    _handleMultiSelectRowClick(event, taskId) {
        if (event.shiftKey) {
            // 区间选按 DOM 渲染顺序取锚点到目标的连续区间；无锚点时退化为单选目标
            const rowIds = this._visibleRowTaskIds();
            const range = rangeByAnchor(rowIds, this._multiSelectAnchorId, taskId);
            this._multiSelectIds = range.size > 0 ? range : new Set([taskId]);
            this._multiSelectController?.syncAfterRender();
            return;
        }
        this._multiSelectIds = ctrlToggleId(this._multiSelectIds, taskId);
        this._multiSelectAnchorId = taskId;
        this._multiSelectController?.syncAfterRender();
    }

    /**
     * 当前列表渲染顺序中的任务 id（Shift 区间选的基准）。
     * 只取展开分组内的行：日期分组收起后行仍保留在 DOM（data-collapsed + inert，
     * CSS 隐藏），不排除会把看不见的任务纳入区间；工作空间分组收起时 body 不渲染，
     * DOM 里本就没有行，无需排除。
     */
    _visibleRowTaskIds() {
        const hiddenRows = new Set(
            this.querySelectorAll('#task-list-container .sb-task-group[data-collapsed] .task-item.sb-task-row')
        );
        return Array.from(this.querySelectorAll('#task-list-container .task-item.sb-task-row'))
            .filter((row) => !hiddenRows.has(row))
            .map((row) => row.dataset.task_id);
    }

    /**
     * 任务列表触摸左滑删除：监听以委托方式挂在列表容器上，行由 innerHTML 重渲染不影响监听。
     */
    _initTaskSwipeDelete() {
        this._swipeDeleteController?.destroy();
        this._swipeDeleteController = null;
        const container = this.querySelector('#task-list-container');
        if (!container) return;
        this._swipeDeleteController = attachSidebarSwipeDelete(container, {
            onDelete: (taskId) => this._confirmAndDeleteTask(taskId),
            // 多选形态下挂起左滑手势，避免其 click 捕获拦截选择点击
            isSuspended: () => this._multiSelect
        });
    }

    _showContextMenu(x, y, taskId) {
        this._dismissContextMenu();
        this._dismissMultiSelectMenu();

        const menu = document.createElement('div');
        menu.id = 'task-context-menu';
        menu.className = 'ctx-menu';
        menu.style.minWidth = '180px';

        const parents = taskParentMap(this.taskList);
        const target = this._getPinTarget(taskId, parents);
        const isPinned = this._pinnedTaskIds.has(target);
        const isArchived = this._archivedTaskIds.has(target);
        // 运行中/等待确认的任务不给归档入口：归档分组默认收起，
        // 归档一个正在跑的任务等于让它的转圈和待答复完全看不见。
        const archiveBlocked = this._isArchiveBlocked(target, parents);
        const items = [
            {
                id: 'pin',
                icon: 'fa-solid fa-thumbtack',
                label: this._t(isPinned ? 'renderer.sidebar.unpinTask' : 'renderer.sidebar.pinTask')
            },
            {
                id: 'archive',
                icon: 'fa-solid fa-box-archive',
                label: this._t(isArchived ? 'renderer.sidebar.unarchiveTask' : 'renderer.sidebar.archiveTask'),
                disabled: archiveBlocked,
                hint: archiveBlocked ? this._t('renderer.sidebar.archiveTaskBusy') : ''
            },
            { id: 'fork', icon: 'fa-solid fa-code-fork', label: this._t('renderer.sidebar.forkTask') },
            { id: 'rename', icon: 'fa-solid fa-pen', label: this._t('renderer.sidebar.rename') },
            { id: 'file-trash', icon: 'fa-solid fa-trash-arrow-up', label: this._t('renderer.sidebar.fileTrash') },
            { id: 'delete', icon: 'fa-solid fa-trash-can', label: this._t('renderer.sidebar.deleteTask'), danger: true }
        ];
        // 删除任务与删除全部任务之间：删除当前分类（分组）的全部任务。
        // 置顶和已归档任务的行菜单不提供整组删除，清空归档只能从分类标题发起。
        const group = this._findGroupByTaskId(taskId);
        if (group && group.id !== 'pinned' && group.id !== 'archived') {
            items.push({
                id: 'delete-group',
                icon: 'fa-solid fa-trash-can',
                label: this._groupDeleteLabel(group),
                danger: true
            });
        }
        items.push({
            id: 'delete-all',
            icon: 'fa-solid fa-trash',
            label: this._t('renderer.sidebar.deleteAllTasks'),
            danger: true
        });
        items.push({
            id: 'multi-select',
            icon: 'fa-regular fa-circle-check',
            label: this._t('renderer.sidebar.selectMultipleTasks')
        });
        if (this._developerMode) {
            items.splice(3, 0, {
                id: 'developer-menu',
                icon: 'fa-solid fa-code',
                label: this._t('renderer.developer.menu'),
                submenu: true
            });
        }

        menu.innerHTML = items
            .map((item, _i) => {
                const needSep = item.id === 'delete';
                const sep = needSep ? '<div class="ctx-divider"></div>' : '';
                const itemCls = `ctx-item${item.danger ? ' danger' : ''}`;
                if (item.submenu) {
                    return (
                        `${sep}<div class="ctx-submenu-wrap">` +
                        `<button class="${itemCls}" data-action="${item.id}" data-submenu="1">` +
                        `<span class="ctx-icon-sm"><i class="${item.icon}"></i></span><span class="ctx-label">${item.label}</span>` +
                        `<span class="ctx-arrow">${CHEVRON_RIGHT_SVG}</span></button>` +
                        `<div class="ctx-submenu">` +
                        `<button class="ctx-item" data-action="trigger-task-review">` +
                        `<span class="ctx-icon-sm"><i class="fa-solid fa-clipboard-check"></i></span><span class="ctx-label">${this._t('renderer.developer.triggerTaskReview')}</span></button>` +
                        `<button class="ctx-item" data-action="view-task-info">` +
                        `<span class="ctx-icon-sm"><i class="fa-solid fa-circle-info"></i></span><span class="ctx-label">${this._t('renderer.developer.viewTaskInfo')}</span></button>` +
                        `<button class="ctx-item" data-action="view-context-usage">` +
                        `<span class="ctx-icon-sm"><i class="fa-solid fa-chart-pie"></i></span><span class="ctx-label">${this._t('renderer.developer.viewContextUsage')}</span></button>` +
                        '</div></div>'
                    );
                }
                return (
                    `${sep}<button class="${itemCls}${item.disabled ? ' disabled' : ''}" data-action="${item.id}"` +
                    `${item.disabled ? ' disabled aria-disabled="true"' : ''}` +
                    `${item.hint ? ` title="${escapeHtml(item.hint)}"` : ''}>` +
                    `<span class="ctx-icon-sm"><i class="${item.icon}"></i></span>` +
                    `<span class="ctx-label">${item.label}</span></button>`
                );
            })
            .join('');

        menu.querySelector('[data-action="pin"]').addEventListener('click', () => {
            this._dismissContextMenu();
            this._togglePinnedTask(taskId, !isPinned);
        });

        menu.querySelector('[data-action="archive"]').addEventListener('click', () => {
            this._dismissContextMenu();
            this._toggleArchivedTask(taskId, !isArchived);
        });

        menu.querySelector('[data-action="fork"]').addEventListener('click', async () => {
            this._dismissContextMenu();
            try {
                const forkedTaskId = await window.taskManagerAPI.forkTask(taskId);
                window.globalControlAPI.openTask(forkedTaskId);
                this._updateTaskHighlight(forkedTaskId);
                this.reloadTaskList();
            } catch (error) {
                console.error('Failed to fork task:', error);
            }
        });

        menu.querySelector('[data-action="delete"]').addEventListener('click', async () => {
            this._dismissContextMenu();
            await this._confirmAndDeleteTask(taskId);
        });

        menu.querySelector('[data-action="delete-all"]').addEventListener('click', async () => {
            this._dismissContextMenu();
            const code = generateChallengeCode();
            const confirmed = await showConfirmModal({
                icon: 'fa-trash',
                iconBg: '#FEF2F2',
                iconColor: '#DC2626',
                title: this._t('renderer.sidebar.deleteAllTasks'),
                message: this._t('renderer.sidebar.deleteAllTasksConfirm'),
                confirmText: this._t('renderer.sidebar.confirmDeleteAll'),
                cancelText: this._t('common.cancel'),
                danger: true,
                challenge: code,
                challengeHint: this._t('confirm.delete.challenge_hint', { code })
            });
            if (!confirmed) return;
            window.globalControlAPI.clearAllTaskViewCache();
            window.globalControlAPI.openHomePage();
            this._updateTaskHighlight(false);
            await window.taskManagerAPI.clearAllTasks();
            this.reloadTaskList();
        });
        menu.querySelector('[data-action="delete-group"]')?.addEventListener('click', async () => {
            this._dismissContextMenu();
            const currentGroup = this._findGroupByTaskId(taskId);
            if (!currentGroup || currentGroup.id !== group.id) return;
            await this._deleteTasksInGroup(currentGroup);
        });
        menu.querySelector('[data-action="multi-select"]')?.addEventListener('click', () => {
            this._dismissContextMenu();
            // 已处于多选态（如从运行区卡片菜单进入）时保留既有选择
            this._enterMultiSelect(this._multiSelect ? this._multiSelectIds : undefined);
        });
        menu.querySelector('[data-action="rename"]').addEventListener('click', () => {
            this._dismissContextMenu();
            this._startInlineRename(taskId);
        });
        menu.querySelector('[data-action="file-trash"]')?.addEventListener('click', () => {
            this._dismissContextMenu();
            // 打开文件回收站应用并定位到该任务：应用内其余任务自动收起
            window.globalControlAPI?.openApplication('filetrash', { focusTaskId: taskId });
        });
        menu.querySelector('[data-action="trigger-task-review"]')?.addEventListener('click', async () => {
            this._dismissContextMenu();
            try {
                await window.taskManagerAPI.triggerTaskReview(taskId);
                window.notificationAPI?.sendNotification(
                    'info',
                    this._t('renderer.developer.menu'),
                    this._t('renderer.developer.reviewTriggered'),
                    this._t('renderer.developer.reviewTriggeredDetail')
                );
            } catch (error) {
                console.error('Failed to trigger task review:', error);
                window.notificationAPI?.sendNotification(
                    'error',
                    this._t('renderer.developer.menu'),
                    this._t('renderer.developer.triggerFailed'),
                    error.message || String(error)
                );
            }
        });
        menu.querySelector('[data-action="view-task-info"]')?.addEventListener('click', () => {
            this._dismissContextMenu();
            this._showTaskInfoModal(taskId);
        });
        menu.querySelector('[data-action="view-context-usage"]')?.addEventListener('click', () => {
            this._dismissContextMenu();
            showContextUsageModal(taskId, (key) => this._t(key));
        });

        // 子菜单（如"开发者"）：触摸/点击显式展开——桌面 Chromium 触摸不产生
        // :hover，:focus-within 也不可靠；click 冒泡还可能被上层关闭逻辑误吞。
        // 用 class 切换 + 阻断冒泡，保证触摸与鼠标行为一致（再次点击收起）。
        const submenuBtn = menu.querySelector('[data-submenu="1"]');
        submenuBtn?.addEventListener('click', (event) => {
            event.stopPropagation();
            submenuBtn.parentElement?.classList.toggle('is-submenu-open');
        });

        this._attachContextMenu(menu, x, y);
    }

    _showWorkspaceContextMenu(x, y, groupId, restoreFocus) {
        const workspacePath = groupId.startsWith('workspace:') ? groupId.slice('workspace:'.length) : '';

        // 分组里有未读结果时把两个阅读动作放在最前面，其余条目顺次下移
        const items = this._groupReadMenuItems(groupId);
        items.push({
            id: 'create-task',
            icon: 'fa-solid fa-plus',
            label: this._t('renderer.sidebar.createTaskHere'),
            sepBefore: items.length > 0
        });
        if (workspacePath) {
            items.push({
                id: 'open-workspace',
                icon: 'fa-solid fa-folder-open',
                label: this._t('renderer.sidebar.openWorkspace')
            });
        }
        items.push(...this._groupCollapseMenuItems(true));
        items.push({
            id: 'archive-workspace-tasks',
            icon: 'fa-solid fa-box-archive',
            label: this._t('renderer.sidebar.archiveWorkspaceAllTasks'),
            sepBefore: true
        });
        items.push({
            id: 'delete-workspace-tasks',
            icon: 'fa-solid fa-trash',
            label: this._t('renderer.sidebar.deleteWorkspaceAllTasks'),
            danger: true
        });

        this._mountContextMenu(x, y, {
            id: 'workspace-context-menu',
            items,
            restoreFocus,
            actions: {
                ...this._groupMenuActions(groupId),
                'create-task': async () => {
                    try {
                        const taskId = await window.taskManagerAPI.createTask();
                        if (workspacePath) {
                            await window.taskManagerAPI.updateTaskWorkspace(taskId, workspacePath);
                        }
                        window.globalControlAPI.openTask(taskId);
                        this._updateTaskHighlight(taskId);
                        this.reloadTaskList();
                    } catch (error) {
                        console.error('Failed to create task in workspace:', error);
                    }
                },
                'open-workspace': () => {
                    if (workspacePath) {
                        window.fsAPI?.openPath?.(workspacePath)?.catch?.(() => {});
                    }
                },
                'archive-workspace-tasks': () => this._archiveTasksInWorkspace(workspacePath),
                'delete-workspace-tasks': async () => {
                    await this._deleteTasksInWorkspace(workspacePath);
                }
            }
        });
    }

    /** 日期、置顶和已归档分组共用阅读和收起操作。 */
    _showDateGroupContextMenu(x, y, groupId, restoreFocus) {
        const readItems = this._groupReadMenuItems(groupId);
        const items = [...readItems, ...this._groupCollapseMenuItems(readItems.length > 0)];
        if (groupId === 'archived') {
            items.push({
                id: 'delete-archived',
                icon: 'fa-solid fa-trash',
                label: this._t('renderer.sidebar.deleteArchivedTasks'),
                danger: true,
                sepBefore: true
            });
        }
        this._mountContextMenu(x, y, {
            id: 'task-group-context-menu',
            items,
            restoreFocus,
            actions: this._groupMenuActions(groupId)
        });
    }

    _groupCollapseMenuItems(sepBefore) {
        return [
            {
                id: 'collapse-group',
                icon: 'fa-solid fa-chevron-up',
                label: this._t('renderer.sidebar.collapseGroup'),
                sepBefore
            },
            {
                id: 'collapse-all-groups',
                icon: 'fa-solid fa-angles-up',
                label: this._t('renderer.sidebar.collapseAllGroups')
            }
        ];
    }

    _findTaskGroupById(groupId) {
        return this._getTaskHistoryGroups().find((candidate) => candidate.id === groupId) || null;
    }

    /**
     * 分组内的未读结果任务，顺序沿用分组内的活动时间序（最新的在前）。
     *
     * 只算根任务，与标题上的「(N 未读)」同口径（见 countGroupUnreadTasks）：
     * 子任务行不画未读标记，跳转过去也点不到任何「未读」的东西。
     */
    _unreadTasksInGroup(groupId) {
        const group = this._findTaskGroupById(groupId);
        if (!group) return [];
        return group.items.map((item) => item.task).filter((task) => this._getUnreadResultStamp(task) !== undefined);
    }

    /** 分组级阅读动作的菜单项；没有未读结果时返回空数组。工作空间与日期分组共用这一份顺序与文案。 */
    _groupReadMenuItems(groupId) {
        if (this._unreadTasksInGroup(groupId).length === 0) return [];
        return [
            { id: 'goto-unread', icon: 'fa-solid fa-eye', label: this._t('renderer.sidebar.gotoUnreadTask') },
            {
                id: 'mark-group-read',
                icon: 'fa-solid fa-check-double',
                label: this._t('renderer.sidebar.markGroupRead')
            }
        ];
    }

    /** 点击时才重新取分组，菜单停留期间列表可能已刷新。 */
    _groupMenuActions(groupId) {
        return {
            'delete-archived': async () => {
                const group = this._findTaskGroupById('archived');
                if (group) await this._deleteTasksInGroup(group);
            },
            'collapse-group': () => {
                this._setGroupsCollapsed([groupId], true);
                this.reloadTaskList();
            },
            'collapse-all-groups': () => {
                const ids = this._getTaskHistoryGroups()
                    .filter((group) => group.items.length > 0)
                    .map((group) => group.id);
                this._setGroupsCollapsed(ids, true);
                this.reloadTaskList();
            },
            'goto-unread': () => {
                const target = this._unreadTasksInGroup(groupId)[0];
                if (!target) return;
                window.globalControlAPI.openTask(target.task_id);
                this._updateTaskHighlight(target.task_id);
            },
            'mark-group-read': () => {
                if (this._markGroupResultsRead(groupId) > 0) this.reloadTaskList();
            }
        };
    }

    /**
     * 把分组内所有未读结果标为已读，写进与逐条点开同一份已读状态（localStorage 持久化）。
     *
     * @returns {number} 实际标为已读的条数
     */
    _markGroupResultsRead(groupId) {
        let count = 0;
        for (const task of this._unreadTasksInGroup(groupId)) {
            const stamp = this._getUnreadResultStamp(task);
            if (stamp === undefined) continue;
            this._readCompletions.set(task.task_id, stamp);
            count += 1;
        }
        if (count > 0) this._persistReadCompletions();
        return count;
    }

    _workspaceBulkTasks(workspacePath) {
        const targetWs = normalizeWorkspace(workspacePath);
        return this.taskList.filter((task) => {
            if (task.internal) return false;
            if (task.parent_id) return false;
            if (this._pinnedTaskIds.has(task.task_id) || this._archivedTaskIds.has(task.task_id)) return false;
            return normalizeWorkspace(task.workspace) === targetWs;
        });
    }

    _archiveTasksInWorkspace(workspacePath) {
        const previous = this._taskGroupTogglePromise ?? this._pinnedTasksLoadPromise ?? Promise.resolve();
        this._taskGroupTogglePromise = previous.then(async () => {
            try {
                const busy = busyTaskRoots(this.taskList, this._waitingTaskIds);
                const tasks = this._workspaceBulkTasks(workspacePath);
                const ids = tasks.map((task) => task.task_id).filter((id) => !busy.has(id));
                if (ids.length < tasks.length) {
                    window.notificationAPI?.sendNotification(
                        'info',
                        this._t('renderer.sidebar.archiveWorkspaceAllTasks'),
                        this._t('renderer.sidebar.archiveWorkspaceSkippedBusy'),
                        ''
                    );
                }
                if (!ids.length) return;
                const confirmed = await showConfirmModal({
                    icon: 'fa-box-archive',
                    title: this._t('renderer.sidebar.archiveWorkspaceAllTasks'),
                    message: this._t('renderer.sidebar.archiveWorkspaceTasksConfirm', { count: ids.length }),
                    confirmText: this._t('renderer.sidebar.confirmArchive'),
                    cancelText: this._t('common.cancel')
                });
                if (!confirmed) return;

                // 确认期间只允许缩小范围，不把新增或刚结束的任务纳入本次归档。
                const stillEligible = new Set(this._workspaceBulkTasks(workspacePath).map((task) => task.task_id));
                const nowBusy = busyTaskRoots(this.taskList, this._waitingTaskIds);
                const confirmedIds = ids.filter((id) => stillEligible.has(id) && !nowBusy.has(id));
                if (!confirmedIds.length) return;
                const generation = this._membershipGeneration;
                const result = await window.taskManagerAPI.archiveWorkspaceTasks(workspacePath, confirmedIds);
                if (generation === this._membershipGeneration) this._applyMembership(result);
                this.reloadTaskList();
            } catch (error) {
                console.warn('[sidebar] Failed to archive workspace tasks', error);
                window.notificationAPI?.sendNotification(
                    'error',
                    this._t('renderer.sidebar.archiveWorkspaceAllTasks'),
                    this._t('renderer.sidebar.archiveTaskSaveFailed'),
                    ''
                );
            }
        });
        return this._taskGroupTogglePromise;
    }

    async _deleteTasksInWorkspace(workspacePath) {
        if (!(await this._waitForPinnedTasksBeforeDelete())) return;
        const tasksToDelete = this._workspaceBulkTasks(workspacePath);
        if (tasksToDelete.length === 0) return;
        const code = generateChallengeCode();
        const confirmed = await showConfirmModal({
            icon: 'fa-trash',
            iconBg: '#FEF2F2',
            iconColor: '#DC2626',
            title: this._t('renderer.sidebar.deleteWorkspaceAllTasks'),
            message: this._t('renderer.sidebar.deleteWorkspaceTasksConfirm', { count: tasksToDelete.length }),
            confirmText: this._t('common.delete'),
            cancelText: this._t('common.cancel'),
            danger: true,
            challenge: code,
            challengeHint: this._t('confirm.delete.challenge_hint', { code })
        });
        if (!confirmed) return;
        await this._taskGroupTogglePromise;
        const eligible = new Set(this._workspaceBulkTasks(workspacePath).map((task) => task.task_id));
        const ids = tasksToDelete.map((task) => task.task_id).filter((id) => eligible.has(id));
        if (!ids.length) return;
        await this._deleteTasks(ids, new Map(ids.map((id) => [id, false])));
        this._exitMultiSelect();
        this.reloadTaskList();
    }

    /**
     * 找到任务当前所属的分组（按当前视图构建，找不到返回 null）。
     * 「删除当前分类全部任务」的文案与范围都来自这个分组。
     */
    _findGroupByTaskId(taskId) {
        const groups = this._getTaskHistoryGroups();
        return groups.find((g) => g.items.some((item) => item.task.task_id === taskId)) || null;
    }

    /**
     * 「删除当前分类全部任务」的菜单文案：时间视图用独立短语，
     * 工作空间视图用工作空间名拼模板。
     */
    _groupDeleteLabel(group) {
        const keyByGroup = {
            archived: 'renderer.sidebar.deleteArchivedTasks',
            today: 'renderer.sidebar.groupDeleteToday',
            earlier: 'renderer.sidebar.groupDeleteEarlier'
        };
        const key = keyByGroup[group.id];
        if (key) return this._t(key);
        return this._t('renderer.sidebar.groupDeleteWorkspace', { name: this._taskGroupLabel(group) });
    }

    /**
     * 删除当前分组下的全部任务（右键菜单「删除 xx 的任务」）。
     * 时间视图：今天或更早；工作空间视图：对应工作空间。两者均可从归档标题清空归档。
     */
    async _deleteTasksInGroup(group) {
        if (!(await this._waitForPinnedTasksBeforeDelete())) return;
        // 等待视图加载或确认期间，任务可能被归档或移出归档。
        const archived = group.id === 'archived';
        const parents = taskParentMap(this.taskList);
        const eligible = (id) => {
            const root = resolveRootTaskId(id, parents);
            return !this._pinnedTaskIds.has(root) && this._archivedTaskIds.has(root) === archived;
        };
        const taskIds = group.items.map((item) => item.task.task_id).filter(eligible);
        if (taskIds.length === 0) {
            if (
                archived ||
                group.items.some(({ task }) => this._archivedTaskIds.has(resolveRootTaskId(task.task_id, parents)))
            )
                return;
            // 分组内全部是置顶任务：无可删项，明确反馈而非静默
            window.notificationAPI?.sendNotification(
                'info',
                this._groupDeleteLabel(group),
                this._t('renderer.sidebar.deleteGroupTasksAllPinned'),
                ''
            );
            return;
        }
        const groupLabel = this._taskGroupLabel(group);
        const code = generateChallengeCode();
        const confirmed = await showConfirmModal({
            icon: 'fa-trash',
            iconBg: '#FEF2F2',
            iconColor: '#DC2626',
            title: this._groupDeleteLabel(group),
            message: this._t('renderer.sidebar.deleteGroupTasksConfirm', { group: groupLabel, count: taskIds.length }),
            confirmText: this._t('common.delete'),
            cancelText: this._t('common.cancel'),
            danger: true,
            challenge: code,
            challengeHint: this._t('confirm.delete.challenge_hint', { code })
        });
        if (!confirmed) return;
        await this._taskGroupTogglePromise;
        const confirmedIds = taskIds.filter(eligible);
        if (!confirmedIds.length) return;
        await this._deleteTasks(confirmedIds, new Map(confirmedIds.map((id) => [id, archived])));
        this._exitMultiSelect();
        this.reloadTaskList();
    }

    _bindTaskItemEvents(container) {
        container.querySelectorAll('.task-item').forEach((item) => {
            if (item._bound) return;
            item._bound = true;
            // 子任务不参与多选：不渲染圆形选择框、不在渲染顺序里（Shift 区间选
            // 找不到它），多选态下保留「点击打开任务」的原语义。
            const inMultiSelectScope = item.classList.contains('sb-task-row');
            item.addEventListener('click', (event) => {
                if (event.target.closest('input')) return;
                const taskId = event.currentTarget.dataset.task_id;
                if (this._multiSelect && inMultiSelectScope) {
                    // 多选形态下点击行是选择手势，不再打开任务
                    event.stopPropagation();
                    this._handleMultiSelectRowClick(event, taskId);
                    return;
                }
                const disclosure = item.querySelector('.sb-task-name[aria-expanded]');
                if (disclosure && item.closest('.is-current-branch')) {
                    const wasExpanded = disclosure.getAttribute('aria-expanded') === 'true';
                    this._collapsedHistoryBranch = wasExpanded ? taskId : null;
                    if (taskId === this.currentTaskId) {
                        // 就地切换分支，不走整树重渲染：innerHTML 重建不可见地销毁并重建
                        // 全部任务行，分支动画只能靠克隆节点补，观感上就是「先卡一下再展开」。
                        if (!this._toggleHistoryBranchInPlace(item.closest('.sb-history-card'), wasExpanded)) {
                            this.reloadTaskList();
                        }
                        return;
                    }
                }
                window.globalControlAPI.openTask(taskId);
                this._updateTaskHighlight(taskId);
            });
            item.addEventListener('keydown', (event) => {
                if (event.target !== item || (event.key !== 'Enter' && event.key !== ' ')) return;
                event.preventDefault();
                item.click();
            });
            item.addEventListener('contextmenu', (event) => {
                event.preventDefault();
                event.stopPropagation();
                const taskId = event.currentTarget.dataset.task_id;
                if (this._multiSelect && inMultiSelectScope) {
                    // macOS 上 Ctrl+左键会派发 contextmenu（系统右键语义）且不派发
                    // mouseup/click。多选态下这是 Ctrl 点选手势：直接执行 toggle 并吞掉
                    // 菜单；右键（无 Ctrl）才弹多选菜单。
                    if (event.ctrlKey && !event.metaKey && !event.shiftKey) {
                        this._handleMultiSelectRowClick({ ctrlKey: true, metaKey: false, shiftKey: false }, taskId);
                        return;
                    }
                    this._showMultiSelectContextMenu(event.clientX, event.clientY);
                    return;
                }
                this._showContextMenu(event.clientX, event.clientY, taskId);
            });
        });
    }

    _taskGroupLabel(group) {
        if (group.id.startsWith('workspace:')) {
            return group.label || this._t('renderer.sidebar.defaultWorkspace');
        }
        const labels = {
            pinned: 'renderer.sidebar.pinned',
            today: 'renderer.sidebar.today',
            earlier: 'renderer.sidebar.earlier',
            archived: 'renderer.sidebar.archived'
        };
        return this._t(labels[group.id]);
    }

    _formatTaskTime(task) {
        const value = getTaskActivityTimestamp(task);
        const date = value ? new Date(value) : null;
        if (!date || Number.isNaN(date.getTime())) return '';
        const now = new Date();
        const sameDay =
            date.getFullYear() === now.getFullYear() &&
            date.getMonth() === now.getMonth() &&
            date.getDate() === now.getDate();
        // locale 必须显式传入并与列宽测量（_syncTimeColumnWidth）保持一致：
        // 传 [] / undefined 时 Intl 取的是系统 locale（Electron 实测 = navigator.language，
        // 不受 <html lang> 影响），app 语言与系统语言不同（如界面切到 en-US、系统是 zh-CN）
        // 就会出现「按 en-US 量 46px、实际渲染 zh-CN 的 22:15」这种宽度与内容对不上的情况。
        // 传入的 locale 只影响日期/时间的数字与顺序，文案本身仍走 this._t。
        if (sameDay) {
            return date.toLocaleTimeString(this._timeLocale, { hour: '2-digit', minute: '2-digit' });
        }
        // 数字日期而非「12月5日」：位置有限，且要与「时:分」放进同一列宽里
        // （见 custom.css 的 .sb-task-time），中文月份标记会让日期比时间宽 40% 以上
        return formatSidebarTaskDate(date, this._timeLocale);
    }

    _buildSidebarTaskRow(item, pinned) {
        const { task, children } = item;
        const isCurrentTask = task.task_id === this.currentTaskId;
        const isCurrentBranch = isCurrentTask || children.some((child) => child.task_id === this.currentTaskId);
        const branchExpanded = isCurrentBranch && children.length > 0 && this._collapsedHistoryBranch !== task.task_id;
        // 箭头只出现在当前打开的任务上：未打开的任务没有可切换的分支形态，
        // 提前显示箭头会让「这里能展开」成为假提示（点击实际是打开任务）
        const showDisclosure = isCurrentBranch && children.length > 0 && !this._multiSelect;
        const taskId = escapeHtml(task.task_id);
        const taskName = escapeHtml(
            task.internal && task.task_name === '[记忆更新] 长期记忆'
                ? this._t('renderer.sidebar.memoryReview')
                : displayTaskName(task.task_name, this._t)
        );
        const taskTime = escapeHtml(this._formatTaskTime(task));
        const status = getSidebarTaskStatus(task);
        const unread = this._getUnreadResultStamp(task) !== undefined;
        const pinLabel = escapeHtml(this._t(pinned ? 'renderer.sidebar.unpinTask' : 'renderer.sidebar.pinTask'));
        const archived = this._archivedTaskIds.has(task.task_id);
        const archiveLabel = escapeHtml(
            this._t(archived ? 'renderer.sidebar.unarchiveTask' : 'renderer.sidebar.archiveTask')
        );
        // 三点按钮的入口文案：与右键同一套菜单，这里只描述动作
        const moreLabel = escapeHtml(this._t('renderer.sidebar.taskMoreActions'));
        const showActions = !this._multiSelect;
        const resultIcon = this._multiSelect
            ? `<span class="sb-multi-checkbox${this._multiSelectIds.has(task.task_id) ? ' is-checked' : ''}" aria-hidden="true">${historyIcon('success')}</span>`
            : taskStatusIcon(status, {
                  unread,
                  label: this._t(TASK_STATUS_LABELS[status]),
                  unreadLabel: this._t('renderer.sidebar.historyCompletedUnread')
              });
        return `
        <div class="sb-history-card${isCurrentBranch ? ' is-current-branch' : ''}">
            <div class="task-item sb-task-row${isCurrentTask ? ' is-current' : ''}" data-task_id="${taskId}" tabindex="-1"
                data-parent_id="" data-depth="0"${isCurrentTask ? ' aria-current="true"' : ''}>
                <button type="button" class="sb-swipe-delete" data-task_id="${taskId}" tabindex="-1"
                    aria-label="${this._t('renderer.sidebar.deleteTask')}">${historyIcon('trash')}</button>
                <div class="sb-task-row-main">
                    ${resultIcon}
                    <button type="button" class="sb-task-name"${showDisclosure ? ` aria-expanded="${branchExpanded}"` : ''}><span class="sb-task-name-text">${taskName}</span>${showDisclosure ? `<span class="sb-history-branch-chevron">${CHEVRON_RIGHT_SVG}</span>` : ''}</button>
                    ${SideBar.buildWaitingTag(task.task_id, this._waitingTaskIds, this._t)}
                    <div class="sb-task-meta">
                        ${this._browserActiveTaskIds.has(task.task_id) ? historyIcon('globe', 'sidebar-browser-icon') : ''}
                        ${
                            showActions
                                ? `<button type="button" class="sb-history-pin" data-pin-task="${taskId}" aria-pressed="${pinned}"
                            title="${pinLabel}" aria-label="${pinLabel}">${historyIcon('pin')}</button>
                            <button type="button" class="sb-history-archive" data-archive-task="${taskId}" aria-pressed="${archived}"
                            title="${archiveLabel}" aria-label="${archiveLabel}">${historyIcon(archived ? 'unarchive' : 'archive')}</button>
                            <button type="button" class="sb-history-more" data-task-menu="${taskId}"
                            title="${moreLabel}" aria-label="${moreLabel}" aria-haspopup="menu">${historyIcon('more')}</button>`
                                : ''
                        }
                        <span class="sb-task-time" title="${taskTime}">${taskTime}</span>
                    </div>
                </div>
            </div>
            ${branchExpanded ? this._buildHistoryBranch(task.task_id, children) : ''}
        </div>`;
    }

    _buildHistoryBranch(taskId, children) {
        const selectedIndex = children.findIndex((child) => child.task_id === this.currentTaskId);
        const showAll = this._expandedHistorySubtasksFor === taskId || selectedIndex >= HISTORY_SUBTASK_PREVIEW_SIZE;
        const visibleChildren = showAll ? children : children.slice(0, HISTORY_SUBTASK_PREVIEW_SIZE);
        const remaining = children.length - visibleChildren.length;
        return `<div class="sb-history-branch">
            <div class="sb-history-subtasks" role="group" aria-label="${this._t('renderer.sidebar.historySubtasks')}">
                ${visibleChildren.map((child) => this._buildHistorySubtaskRow(child)).join('')}
                ${
                    remaining > 0
                        ? `<button type="button" class="sb-history-subtasks-more" data-expand-history-subtasks="${escapeHtml(taskId)}">
                    ${escapeHtml(this._t('renderer.sidebar.expandRemainingSubtasks', { count: remaining }))}
                </button>`
                        : ''
                }
            </div>
        </div>`;
    }

    _buildHistorySubtaskRow(task) {
        const awaitingConfirmation = this._waitingTaskIds.has(task.task_id);
        const status = awaitingConfirmation ? 'waiting' : getSidebarTaskStatus(task);
        const statusLabel = awaitingConfirmation
            ? 'renderer.sidebar.historyWaitingConfirmation'
            : TASK_STATUS_LABELS[status];
        const current = task.task_id === this.currentTaskId;
        return `<div role="button" tabindex="0" class="task-item sb-history-subtask${current ? ' is-current' : ''}"
            data-task_id="${escapeHtml(task.task_id)}" data-parent_id="${escapeHtml(task.parent_id || '')}"
            data-depth="1" data-subtask-status="${status}"${current ? ' aria-current="true"' : ''}>
            ${taskStatusIcon(status, { showSettledStatus: true })}
            <span class="sb-subtask-name">${escapeHtml(task.task_name || this._t('renderer.sidebar.unnamedSubtask'))}</span>
            <span class="sb-subtask-status">${escapeHtml(this._t(statusLabel))}</span>
        </div>`;
    }

    /**
     * 分组标题后的「(N 运行中 · M 未读)」标记。
     *
     * 分类名本身是中性灰，这个标记用底部导航栏激活态的品牌红（--chat-accent）点出
     * 「本分类里还有任务在跑 / 还有没看过的结果」。两个数字落在同一个括号里，只有
     * 其中一项时就是原来的「(N 运行中)」「(M 未读)」，都为 0 时返回空串。
     * 计数口径见 countGroupRunningTasks（含子任务）与 countGroupUnreadTasks（只数根任务）。
     * 未读判定直接复用行图标的 _getUnreadResultStamp，保证标题数字与列表里的绿色对勾
     * 永远同源；点开某条任务后 _markResultRead 会触发重建，数字随之回落。
     */
    _groupStatusBadge(group) {
        const running = countGroupRunningTasks(group);
        const unread = countGroupUnreadTasks(group, (task) => this._getUnreadResultStamp(task) !== undefined);
        if (running === 0 && unread === 0) return '';
        const text =
            running > 0 && unread > 0
                ? this._t('renderer.sidebar.groupRunningAndUnreadCount', { running, unread })
                : running > 0
                  ? this._t('renderer.sidebar.groupRunningCount', { count: running })
                  : this._t('renderer.sidebar.groupUnreadCount', { count: unread });
        return `<span class="sb-group-badge">${escapeHtml(text)}</span>`;
    }

    _workspaceGroupSummary(group) {
        const label = escapeHtml(this._taskGroupLabel(group));
        // 家目录下的工作空间显示成 `~/...`（仅展示简化，分组数据仍是绝对路径）
        const rawPath = group.workspace || '';
        const path = escapeHtml(formatHomePath(rawPath, getSystemHomePath()));
        // 箭头与日期分组标题（置顶/今天）同一套位置与动画：紧跟分组名，展开态旋成朝下
        return `
            ${historyIcon('folder', 'sb-workspace-icon')}
            <bdi class="sb-workspace-name" title="${label}">${label}</bdi>
            ${this._groupStatusBadge(group)}
            <span class="sb-workspace-chevron" aria-hidden="true">${CHEVRON_RIGHT_SVG}</span>
            ${path ? `<bdi dir="ltr" class="sb-workspace-path" title="${escapeHtml(rawPath)}">${path}</bdi>` : ''}`;
    }

    _buildEmptyTaskHistory() {
        return `<p class="sb-history-empty">${escapeHtml(this._t('renderer.sidebar.noTasks'))}</p>`;
    }

    /**
     * 分组标题左侧的分类图标：置顶分类用图钉，已归档用归档箱，今天/更早等按时间划分的分类用日历，
     * 于是时间视图里每一行分类都有与工作空间视图的文件夹图标同级的图标。
     * 尺寸、颜色、留白都不在这里定，交给 CSS（与 .sb-workspace-icon 同一条规则）。
     */
    _taskGroupIcon(group) {
        if (group.id === 'pinned') return historyIcon('pin', 'sb-date-group-icon');
        if (group.id === 'archived') return historyIcon('archive', 'sb-date-group-icon');
        return historyIcon('calendar', 'sb-date-group-icon');
    }

    /**
     * @param {{ workspace: Set<string>, date: Set<string> }} collapsed 本次渲染生效的收起集合：
     *        workspace 是工作空间分组（没有记录时按默认策略只展开第一个），date 是置顶/已归档/今天/更早。
     *        由调用方统一算好传入，避免每个分组各自推导一份口径。
     */
    _buildTaskGroup(group, collapsed) {
        const id = escapeHtml(group.id);
        if (this._isWorkspaceGroupId(group.id)) {
            const open = !collapsed.workspace.has(group.id);
            return `<details class="sb-task-group is-workspace" data-group-id="${id}"${open ? ' open' : ''}>
                <summary>${this._workspaceGroupSummary(group)}</summary>${open ? this._buildTaskGroupBody(group, id) : ''}
            </details>`;
        }
        const isCollapsed = collapsed.date.has(group.id);
        const label = escapeHtml(this._taskGroupLabel(group));
        return `<section class="sb-task-group is-date-group" data-group-id="${id}"${isCollapsed ? ' data-collapsed' : ''}>
            <button type="button" class="sb-date-title" aria-expanded="${!isCollapsed}">
                ${this._taskGroupIcon(group)}<bdi class="sb-date-group-name" title="${label}">${label}</bdi>${this._groupStatusBadge(group)}<span class="sb-date-chevron">${CHEVRON_RIGHT_SVG}</span>
            </button>${this._buildTaskGroupBody(group, id, isCollapsed)}
        </section>`;
    }

    _getGroupPage(groupId) {
        return this._groupPages.get(groupId) ?? { start: 0, end: TASK_PAGE_SIZE };
    }

    _buildTaskGroupBody(group, id, inert = false) {
        let page = this._getGroupPage(group.id);
        const currentIndex = this.currentTaskId
            ? group.items.findIndex(
                  ({ task, children }) =>
                      task.task_id === this.currentTaskId ||
                      children.some((child) => child.task_id === this.currentTaskId)
              )
            : -1;
        if (currentIndex >= 0 && (currentIndex < page.start || currentIndex >= page.end)) {
            const start = Math.floor(currentIndex / TASK_PAGE_SIZE) * TASK_PAGE_SIZE;
            page = { start, end: start + TASK_PAGE_SIZE };
            this._groupPages.set(group.id, page);
        } else if (page.start >= group.items.length) {
            const start = Math.floor((group.items.length - 1) / TASK_PAGE_SIZE) * TASK_PAGE_SIZE;
            page = { start, end: start + TASK_PAGE_SIZE };
            this._groupPages.set(group.id, page);
        }
        const visibleItems = group.items.slice(page.start, page.end);
        // inert 在模板源头输出：收起分组的行保留在 DOM，靠它挡住键盘/AT 触达
        return `<div class="sb-task-group-body"${inert ? ' inert' : ''}>
            ${
                page.start > 0
                    ? `<button type="button" class="sb-load-more sb-load-previous" data-group-id="${id}">
                ${escapeHtml(this._t('renderer.sidebar.loadPreviousTasks'))}
            </button>`
                    : ''
            }
            ${visibleItems.map((item) => this._buildSidebarTaskRow(item, group.id === 'pinned')).join('')}
            ${
                page.end < group.items.length
                    ? `<button type="button" class="sb-load-more" data-group-id="${id}">
                ${this._t('renderer.sidebar.loadMore')}
            </button>`
                    : ''
            }
        </div>`;
    }

    _disconnectGroupScrollObservers() {
        this._groupScrollObservers.forEach((observer) => observer.disconnect());
        this._groupScrollObservers.clear();
    }

    /**
     * 就地切换工作空间分组的展开态，并带高度过渡动画。
     *
     * 之前通过 reloadTaskList() 重建整树，
     * 分组内容「瞬间出现/瞬间消失」，而置顶/今天等日期分组是 180ms 高度过渡，
     * 同一个列表里两种折叠手感不一致。这里改成与日期分组同一套做法：
     * 只在当前 DOM 上插入/动画/移除 body，不触发重渲染。
     *
     * 与其他两处（日期分组、子任务分支）共用 _playHeightTransition 的同一条曲线。
     * 收起后 body 仍从 DOM 摘除（工作空间可能有几十行，保留会白白常驻），
     * 因此展开时要现场构建 body，并用已记录的 _groupPages 保持分页位置。
     */
    _toggleWorkspaceGroupInPlace(details) {
        const groupId = details.dataset.groupId;
        const expanding = !details.hasAttribute('open');
        const existing = details.querySelector(':scope > .sb-task-group-body');

        this._setGroupsCollapsed([groupId], !expanding);
        if (!expanding) {
            if (existing) {
                const startHeight = existing.getBoundingClientRect().height;
                existing.setAttribute('inert', '');
                this._playHeightTransition(existing, startHeight, 0, () => {
                    existing.querySelectorAll('.sb-load-more').forEach((sentinel) => {
                        this._groupScrollObservers.get(sentinel)?.disconnect();
                        this._groupScrollObservers.delete(sentinel);
                    });
                    existing.remove();
                });
            }
            details.removeAttribute('open');
            return;
        }

        const startHeight = existing?.getBoundingClientRect().height ?? 0;
        details.setAttribute('open', '');
        if (existing) {
            existing.removeAttribute('inert');
            this._playHeightTransition(existing, startHeight, this._measureNaturalHeight(existing));
            return;
        }
        const group = this._getTaskHistoryGroups().find((candidate) => candidate.id === groupId);
        if (!group) return;
        const holder = this.ownerDocument.createElement('div');
        holder.innerHTML = this._buildTaskGroupBody(group, escapeHtml(group.id));
        const body = holder.firstElementChild;
        if (!body) return;
        details.appendChild(body);
        // 新插入的节点要先参与布局才量得到自然高度，否则起点恒为 0
        const targetHeight = body.getBoundingClientRect().height;
        this._playHeightTransition(body, 0, targetHeight);
        // 行是刚插入的新节点，需要重新挂一次行内交互（与整树重渲染后的绑定同源）
        this._bindTaskContent(body);
        this._multiSelectController?.syncAfterRender();
        // 翻页哨兵同样要补绑，否则就地展开后「加载更多」无响应
        const listContainer = this.querySelector('#task-list-container');
        body.querySelectorAll('.sb-load-more').forEach((sentinel) => {
            this._bindLoadMoreSentinel(sentinel, listContainer ?? this);
        });
    }

    /**
     * 在指定面板上播放一次 height 过渡，`.is-animating` 期间由 CSS 负责
     * overflow:clip + transition（见 custom.css 的 .sb-history-branch.is-animating）。
     *
     * 周期三处折叠共用：日期分组、工作空间分组、子任务分支。三者都是「一个标题行 +
     * 一块可折叠面板」，曲线必须是同一条 height 180ms ease，否则观感不一致。
     *
     * @param {HTMLElement} panel 要过渡的面板
     * @param {number} from 起始高度
     * @param {number} to 目标高度
     * @param {() => void} [onFinish] 过渡结束（含被取消）时调用
     */
    _playHeightTransition(panel, from, to, onFinish) {
        // 先收掉上一次未完成的过渡并恢复参与布局，反向点击才能从当前可见高度接续
        panel.classList.remove('is-animating');
        panel.style.height = `${from}px`;
        // 先提交起始高度，确保刚插入/刚显示的面板也会触发 CSS 过渡
        panel.getBoundingClientRect();
        panel.classList.add('is-animating');
        panel.style.height = `${to}px`;

        // 反向点击会取消上一条过渡，其 finished 的 reject 分支在 microtask 里晚于
        // 新过渡启动执行；同一面板上必须核对代际，否则旧回调会剥掉新过渡的
        // is-animating/height，动画直接跳变
        const generation = (panel._transitionGeneration ?? 0) + 1;
        panel._transitionGeneration = generation;
        const finish = () => {
            if (panel._transitionGeneration !== generation) return;
            panel.classList.remove('is-animating');
            panel.style.removeProperty('height');
            onFinish?.();
        };
        const transition = panel.getAnimations?.().find((animation) => animation.playState === 'running');
        if (transition) transition.finished.then(finish, finish);
        else finish();
    }

    _measureNaturalHeight(panel) {
        panel.classList.remove('is-animating');
        panel.style.removeProperty('height');
        return panel.getBoundingClientRect().height;
    }

    /**
     * 就地切换当前任务的分支展开态，不重建整树。
     *
     * 之前走 reloadTaskList()：innerHTML 会销毁并重建全部任务行（含运行中任务的圆环、
     * 时间列重测、滚动位置恢复），分支动画只能事后靠克隆节点补，观感就是点一下先卡顿
     * 再展开。与日期分组一样改成在当前 DOM 上切分支内容 + 高度过渡。
     *
     * @returns {boolean} 是否已就地处理；false 表示调用方应退回整树重渲染
     */
    _toggleHistoryBranchInPlace(card, wasExpanded) {
        if (!card) return false;
        const branch = card.querySelector(':scope > .sb-history-branch');
        const disclosure = card.querySelector('.sb-task-name[aria-expanded]');
        if (!wasExpanded) {
            // 收起动画还没播完又点开：节点仍在且带着 inert/0 高度，
            // 必须就地接续展开（从当前可见高度回弹），不能直接 return——
            // 否则分支会永远卡在 inert + height:0，再也打不开
            if (branch) {
                branch.removeAttribute('inert');
                branch.removeAttribute('aria-hidden');
                const startHeight = branch.getBoundingClientRect().height;
                disclosure?.setAttribute('aria-expanded', 'true');
                this._playHeightTransition(branch, startHeight, this._measureNaturalHeight(branch), () => {
                    this._revealBranchTail(branch);
                });
                return true;
            }
            const taskId = card.firstElementChild?.dataset.task_id;
            const groupId = card.closest('.sb-task-group')?.dataset.groupId;
            const item = this._getTaskHistoryGroups()
                .find((group) => group.id === groupId)
                ?.items.find((candidate) => candidate.task.task_id === taskId);
            if (!item?.children.length) return false;
            // 展开：先把分支插进 DOM，再从 0 过渡到它的自然高度
            const holder = this.ownerDocument.createElement('div');
            holder.innerHTML = this._buildHistoryBranch(taskId, item.children);
            const panel = holder.firstElementChild;
            card.appendChild(panel);
            disclosure?.setAttribute('aria-expanded', 'true');
            this._bindTaskContent(panel);
            const targetHeight = panel.getBoundingClientRect().height;
            this._playHeightTransition(panel, 0, targetHeight, () => this._revealBranchTail(panel));
            return true;
        }

        // 收起：从当前高度过渡到 0，播完再把节点摘掉
        if (!branch) {
            disclosure?.setAttribute('aria-expanded', 'false');
            return true;
        }
        disclosure?.setAttribute('aria-expanded', 'false');
        branch.setAttribute('inert', '');
        branch.setAttribute('aria-hidden', 'true');
        const startHeight = branch.getBoundingClientRect().height;
        this._playHeightTransition(branch, startHeight, 0, () => branch.remove());
        return true;
    }

    /** 分支展开后若末尾超出可视区，等过渡播完再补一次定位（提前滚会打断高度动画）。 */
    _revealBranchTail(panel) {
        const container = this.querySelector('#task-list-container .sb-task-groups');
        if (!container || !panel.isConnected || panel.closest('[inert]')) return;
        if (panel.getBoundingClientRect().bottom > container.getBoundingClientRect().bottom) {
            panel.scrollIntoView?.({ block: 'nearest' });
        }
    }

    /**
     * 切换日期分组（置顶/今天/更早）的收起态，并带高度过渡动画。
     *
     * 整树 innerHTML 重渲染会打断过渡，因此点击只在当前 DOM 上切 data-collapsed/inert
     * 并在 body 本体上播 height 过渡，不触发重渲染；与子任务分支共用同一条
     * height 180ms ease 曲线（见 _playHeightTransition 与 .sb-history-branch.is-animating）。
     * 时序敏感：目标高度必须在 data-collapsed（触发 display:none）生效前量取，
     * 动画期间靠 .is-animating 豁免 display:none 保持可见，播完才真正隐藏；
     * 再展开无需重建 DOM。
     */
    _toggleDateGroup(group) {
        const id = group.dataset.groupId;
        const body = group.querySelector(':scope > .sb-task-group-body');
        const title = group.querySelector(':scope > .sb-date-title');
        const collapsing = !group.hasAttribute('data-collapsed');
        const startHeight =
            collapsing || body.classList.contains('is-animating') ? body.getBoundingClientRect().height : 0;
        if (collapsing) {
            body.setAttribute('inert', '');
            this._playHeightTransition(body, startHeight, 0);
            group.setAttribute('data-collapsed', '');
        } else {
            group.removeAttribute('data-collapsed');
            body.removeAttribute('inert');
            this._playHeightTransition(body, startHeight, this._measureNaturalHeight(body));
        }
        title?.setAttribute('aria-expanded', collapsing ? 'false' : 'true');
        // 今天/更早按相对时间划分（今天的任务明天落到"更早"），收起态只保留在会话内；
        // 置顶分组是绝对集合，收起态要落盘，_setGroupsCollapsed 里按分组 id 区分
        this._setGroupsCollapsed([id], collapsing);
    }

    _loadMoreTaskGroup(groupId, restoreFocus = false, previous = false) {
        if (this._loadingTaskGroups.has(groupId)) return;
        this._loadingTaskGroups.add(groupId);
        const page = this._getGroupPage(groupId);
        this._groupPages.set(
            groupId,
            previous
                ? { start: Math.max(0, page.start - TASK_PAGE_SIZE), end: page.end }
                : { start: page.start, end: page.end + TASK_PAGE_SIZE }
        );
        try {
            this.reloadTaskList();
            if (restoreFocus) {
                const group = [...this.querySelectorAll('.sb-task-group')].find(
                    (item) => item.dataset.groupId === groupId
                );
                const row = group?.querySelectorAll('.sb-task-row')[previous ? 0 : page.end - page.start];
                row?.focus({ preventScroll: true });
                if (previous) row?.scrollIntoView?.({ block: 'nearest' });
            }
        } finally {
            this._loadingTaskGroups.delete(groupId);
        }
    }

    _bindTaskContent(container) {
        this._bindTaskItemEvents(container);
        container.querySelectorAll('[data-expand-history-subtasks]').forEach((button) => {
            button.addEventListener('click', () => {
                this._expandedHistorySubtasksFor = button.dataset.expandHistorySubtasks;
                this.reloadTaskList({ animateSubtaskExpansion: true });
                const subtasks = this.querySelectorAll('#task-list-container .is-current-branch .sb-history-subtask');
                subtasks[HISTORY_SUBTASK_PREVIEW_SIZE]?.focus({ preventScroll: true });
            });
        });
        container.querySelectorAll('[data-pin-task]').forEach((button) => {
            button.addEventListener('click', (event) => {
                event.stopPropagation();
                void this._togglePinnedTask(button.dataset.pinTask, button.getAttribute('aria-pressed') !== 'true');
            });
        });
        const archiveButtons = container.querySelectorAll('[data-archive-task]');
        if (archiveButtons.length) {
            const busy = busyTaskRoots(this.taskList, this._waitingTaskIds);
            archiveButtons.forEach((button) => {
                const taskId = button.dataset.archiveTask;
                const archived = button.getAttribute('aria-pressed') === 'true';
                if (!archived && busy.has(taskId)) {
                    // 禁用原因要同时落到 title 和 aria-label：只有 title 时读屏只会念出
                    // 「归档任务，不可用」，用户无从知道为什么点不了（右键菜单那条路径
                    // 已同时给出 aria-disabled 与 hint）。原生 disabled 已自带 aria-disabled 语义。
                    const reason = this._t('renderer.sidebar.archiveTaskBusy');
                    button.disabled = true;
                    button.title = reason;
                    button.setAttribute(
                        'aria-label',
                        this._t('renderer.sidebar.archiveTaskUnavailable', {
                            action: this._t('renderer.sidebar.archiveTask'),
                            reason
                        })
                    );
                    return;
                }
                button.addEventListener('click', (event) => {
                    event.stopPropagation();
                    void this._toggleArchivedTask(taskId, !archived);
                });
            });
        }
        // 三点按钮：与任务行右键弹出同一份菜单，只是锚点改成按钮自身的位置
        container.querySelectorAll('[data-task-menu]').forEach((button) => {
            button.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                const taskId = button.dataset.taskMenu;
                if (!taskId) return;
                const rect = button.getBoundingClientRect();
                // 菜单左上角对齐按钮左边、底边再往下 4px：既贴着触发点，又不遮住按钮本身
                this._showContextMenu(rect.left, rect.bottom + 4, taskId);
            });
        });
    }

    _bindSidebarTaskControls(container) {
        container.querySelectorAll('[data-task-view]').forEach((button) => {
            button.addEventListener('click', () => {
                const nextView = button.dataset.taskView;
                if (this._taskView === nextView) return;
                this._applyTaskView(nextView);
                this._saveDefaultView(nextView);
                container.querySelector('.sb-task-groups').scrollTop = 0;
                this._exitMultiSelect();
                if (this.currentTaskId && this._ensureTaskRowRendered(this.currentTaskId, { revealArchived: false })) {
                    this._revealCurrentTask(container, true);
                } else {
                    this.reloadTaskList();
                }
            });
        });
        container.querySelectorAll('.sb-task-group.is-workspace').forEach((details) => {
            const summary = details.querySelector(':scope > summary');
            summary?.addEventListener('click', (event) => {
                event.preventDefault();
                // 就地播放高度过渡，与日期分组/子任务分支同一条曲线；
                // 不做整树重渲染，避免「瞬间闪现」和其他分组的手感不一致
                this._toggleWorkspaceGroupInPlace(details);
                summary.focus({ preventScroll: true });
            });
        });
        container.querySelectorAll('.sb-task-group.is-date-group > .sb-date-title').forEach((title) => {
            title.addEventListener('click', () => {
                this._toggleDateGroup(title.parentElement);
            });
        });
        container.querySelectorAll('.sb-task-group > :is(summary, .sb-date-title)').forEach((title) => {
            const groupId = title.parentElement.dataset.groupId;
            const showMenu = (x, y, restoreFocus) => {
                if (groupId.startsWith('workspace:')) this._showWorkspaceContextMenu(x, y, groupId, restoreFocus);
                else this._showDateGroupContextMenu(x, y, groupId, restoreFocus);
            };
            // 分组使用自绘菜单；日期分组没有未读时也不弹浏览器原生菜单。
            title.addEventListener('contextmenu', (event) => {
                event.preventDefault();
                event.stopPropagation();
                showMenu(event.clientX, event.clientY);
            });
            title.addEventListener('keydown', (event) => {
                if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
                event.preventDefault();
                event.stopPropagation();
                const rect = title.getBoundingClientRect();
                showMenu(rect.left, rect.bottom, () => this._focusTaskGroupTitle(groupId));
            });
        });
        container.querySelectorAll('.sb-load-more').forEach((sentinel) => {
            this._bindLoadMoreSentinel(sentinel, container);
        });
    }

    _focusTaskGroupTitle(groupId) {
        // 等待菜单操作时，任务更新可能已经替换了原来的标题节点。
        const title = [...this.querySelectorAll('.sb-task-group > :is(summary, .sb-date-title)')].find(
            (item) => item.parentElement.dataset.groupId === groupId
        );
        title?.focus({ preventScroll: true });
    }

    /**
     * 给单独一个「加载更多」哨兵挂分页监听。
     *
     * 抽成方法是因为工作空间分组的 body 现在可能在点击展开时就地插入 DOM
     * （见 _toggleWorkspaceGroupInPlace），那些哨兵不在 _bindSidebarTaskControls
     * 的整容器查询范围内，必须单独补绑，否则就地展开后翻页按钮无响应。
     */
    _bindLoadMoreSentinel(sentinel, container) {
        const groupId = sentinel.dataset.groupId;
        if (!groupId) return;
        const previous = sentinel.classList.contains('sb-load-previous');
        const groupsContainer = container.querySelector('.sb-task-groups');
        const canLoad = () => sentinel.isConnected && !sentinel.closest('[inert]');
        const loadMore = () => {
            if (canLoad()) this._loadMoreTaskGroup(groupId, sentinel === this.ownerDocument.activeElement);
        };
        sentinel.addEventListener('click', () => {
            if (canLoad()) this._loadMoreTaskGroup(groupId, true, previous);
        });
        if (previous) return;
        const Observer = window.IntersectionObserver ?? globalThis.IntersectionObserver;
        if (typeof Observer === 'function') {
            const observer = new Observer(
                (entries) => {
                    if (entries.some((entry) => entry.isIntersecting)) loadMore();
                },
                { root: groupsContainer, threshold: 0.1 }
            );
            observer.observe(sentinel);
            this._groupScrollObservers.set(sentinel, observer);
        }
    }

    _transitionHistoryBranches(groupsContainer, previousBranches, animateSubtaskExpansion) {
        for (const card of groupsContainer.querySelectorAll('.sb-history-card')) {
            const previous = previousBranches.get(card.firstElementChild.dataset.task_id);
            const expanded = card.querySelector('.sb-history-branch');
            if (expanded && previous && !previous.animating && !animateSubtaskExpansion) continue;
            if (!expanded && !previous?.height) continue;

            // 列表重绘会替换节点，用上一次实际显示的高度接续尚未完成的过渡。
            const panel = expanded ?? previous.panel.cloneNode(true);
            if (!expanded) {
                panel.setAttribute('inert', '');
                panel.setAttribute('aria-hidden', 'true');
                card.appendChild(panel);
                this._bindTaskContent(panel);
            }
            const targetHeight = expanded?.getBoundingClientRect().height ?? 0;
            this._playHeightTransition(
                panel,
                previous?.height ?? 0,
                targetHeight,
                expanded
                    ? undefined
                    : () => {
                          panel.remove();
                      }
            );
        }
    }

    reloadTaskList({ animateSubtaskExpansion = false } = {}) {
        const taskListContainer = this.querySelector('#task-list-container');
        if (!taskListContainer) return;
        // 和翻译器共用侧边栏已加载的设置，并按最新语言包快照解析。
        this._timeLocale = usableIntlLocale(resolveRendererLocale(this._localeSetting));
        const scrollState = captureSidebarScrollState(taskListContainer);
        this._disconnectGroupScrollObservers();
        taskListContainer.classList.toggle('is-multi-select', this._multiSelect);

        if (!taskListContainer.querySelector('.sb-task-list-header')) {
            taskListContainer.innerHTML =
                '<header class="sb-task-list-header"></header><div class="sb-task-groups"></div>';
        }

        const listHeader = taskListContainer.querySelector('.sb-task-list-header');
        const groupsContainer = taskListContainer.querySelector('.sb-task-groups');
        const focused = this.ownerDocument.activeElement;
        const viewIsTime = this._taskView === 'time';
        const viewClass = viewIsTime ? 'is-time-view' : 'is-workspace-view';
        const sameView = groupsContainer.classList.contains(viewClass);
        const previousBranches = new Map();
        if (sameView) {
            for (const panel of groupsContainer.querySelectorAll('.sb-history-branch')) {
                previousBranches.set(panel.parentElement.firstElementChild.dataset.task_id, {
                    panel,
                    height: panel.getBoundingClientRect().height,
                    animating: panel.classList.contains('is-animating')
                });
            }
        }
        // 置顶集合的校正（子任务收敛到根任务、清理已删除任务）由主进程负责：
        // 渲染进程这里只有分页后的可见任务，用它校正会把不在当前页的置顶误删。
        const groups = this._getTaskHistoryGroups().filter((group) => group.items.length > 0);
        const title = escapeHtml(this._t('renderer.sidebar.taskHistory'));
        // 数量与列表同源：分组里的每个 item 就是一个根任务行（子任务挂在分支里不单独计数），
        // 口径因此和「最近任务」菜单的 countSidebarVisibleRootTasks 一致。无任务时不显示 (0)。
        const taskCount = groups.reduce((total, group) => total + group.items.length, 0);
        const count = taskCount
            ? `<span class="sb-history-count">${escapeHtml(this._t('renderer.sidebar.taskHistoryCount', { count: taskCount }))}</span>`
            : '';
        const modes = ['workspace', 'time'].map((mode) => {
            const label = this._t(
                mode === 'time' ? 'renderer.sidebar.viewByTimeShort' : 'renderer.sidebar.viewByWorkspaceShort'
            );
            return `<button type="button" data-task-view="${mode}" aria-pressed="${this._taskView === mode}">${escapeHtml(label)}</button>`;
        });
        listHeader.innerHTML = `
            <span class="sb-history-heading"><span class="sb-history-title">${title}</span>${count}</span>
            <div class="sb-history-modes" role="group" aria-label="${this._t('renderer.sidebar.taskViewLabel')}">${modes.join('')}</div>`;

        // 没有折叠记录时按默认策略渲染（只展开第一个），派生结论只在这里算，不回写任何状态
        const collapsed = {
            workspace: this._collapsedWorkspaceGroupsFor(groups),
            date: this._collapsedDateGroupsFor()
        };
        groupsContainer.className = `sb-task-groups ${viewClass}`;
        groupsContainer.innerHTML = groups.length
            ? groups.map((group) => this._buildTaskGroup(group, collapsed)).join('')
            : this._buildEmptyTaskHistory();
        if (this._expandedHistorySubtasksFor) {
            const currentBranch = groupsContainer.querySelector('.is-current-branch > .sb-task-row');
            if (this._expandedHistorySubtasksFor !== currentBranch?.dataset.task_id)
                this._expandedHistorySubtasksFor = null;
        }

        this._bindTaskContent(taskListContainer);
        this._bindSidebarTaskControls(taskListContainer);
        if (focused?.dataset.taskView) {
            listHeader.querySelector(`[data-task-view="${focused.dataset.taskView}"]`)?.focus();
        } else if (focused?.matches?.('.sb-task-group > :is(summary, .sb-date-title)')) {
            // 分组标题也是可聚焦按钮：状态更新驱动的整树重渲染不能把键盘焦点甩回 body
            this._focusTaskGroupTitle(focused.parentElement.dataset.groupId);
        } else {
            const previousRow = focused?.closest?.('.task-item');
            const row =
                previousRow &&
                [...groupsContainer.querySelectorAll('.task-item')].find(
                    (item) => item.dataset.task_id === previousRow.dataset.task_id
                );
            const control = ['button.sb-task-name', '[data-pin-task]', '[data-archive-task]', '[data-task-menu]'].find(
                (selector) => focused?.matches?.(selector)
            );
            const nextFocus = control ? row?.querySelector(control) : focused === previousRow ? row : null;
            nextFocus?.focus({ preventScroll: true });
        }
        if (sameView) this._transitionHistoryBranches(groupsContainer, previousBranches, animateSubtaskExpansion);
        // 重渲染后按当前语言和字体实测，字体就绪后由 loadingdone 补测。
        this._syncTimeColumnWidth(taskListContainer);
        this._updateChatBadge();
        // 多选态在重渲染后保持：行节点被重建，需重新标注选中行
        this._multiSelectController?.syncAfterRender();
        // 行是 innerHTML 重建的，把左滑展开态迁移到新节点，避免刷新把删除按钮收走；
        // 多选态下删除按钮被 CSS 隐藏且手势挂起，恢复展开只会留下错位行，直接丢弃
        if (!this._multiSelect) {
            this._swipeDeleteController?.restoreOpenRow();
        }
        restoreSidebarScrollState(taskListContainer, scrollState);
    }

    /**
     * 按当前 locale 实测时间列宽度并写到容器上，供 `.sb-task-time` 的 min-inline-size 使用。
     *
     * 固定 em 宽度在 en-US（「12:00 AM」约 46px，原先的 4.5em 还会把它截成省略号）
     * 与 ko-KR、bn-IN 等 locale 下都不够，硬编码只能取最宽者、又会让 zh-CN 留着大段空白。
     *
     * 量不出宽度时保留上一次的有效值，不能清掉变量：
     * `_syncTimeColumnWidth` 位于 reloadTaskList 里，而侧边栏折叠后 `.sb-full-wrapper` 是
     * display:none，此刻测量恒为 0。若把 0 当成有效结果清掉变量，折叠再展开就会退回兜底
     * 2.8em，en-US/ko-KR 下各行时间宽度不一，置顶按钮不再共线（实测 pin 左边缘从统一的
     * 174px 变成 175.29/180.23/192px 三种）。
     */
    _syncTimeColumnWidth(taskListContainer, { force = false } = {}) {
        if (!taskListContainer || this._collapsed) return;
        const cached = this._timeColumnCache;
        if (!force && cached && cached.locale === this._timeLocale) {
            taskListContainer.style.setProperty('--sb-task-time-column', `${cached.width}px`);
            return;
        }
        // 与 _formatTaskTime 共用 _timeLocale：渲染用什么格式，就按什么格式量宽度
        const width = measureTimeColumnWidth(taskListContainer, this._timeLocale);
        if (width > 0) {
            this._timeColumnCache = { locale: this._timeLocale, width };
        }
        // 容器量不出宽度时沿用上一次有效值，缓存为空时交给 CSS 兜底。
        if (this._timeColumnCache) {
            taskListContainer.style.setProperty('--sb-task-time-column', `${this._timeColumnCache.width}px`);
        }
    }

    _observeTimeColumnFonts() {
        const { documentElement, fonts } = this.ownerDocument;
        const remeasure = () => {
            this._syncTimeColumnWidth(this.querySelector('#task-list-container'), { force: true });
        };
        // 切到已加载的字体时不会触发 loadingdone，需同时观察预设切换。
        const observer = new MutationObserver(remeasure);
        observer.observe(documentElement, { attributes: true, attributeFilter: ['data-font-preset'] });
        fonts?.addEventListener('loadingdone', remeasure);
        return () => {
            observer.disconnect();
            fonts?.removeEventListener('loadingdone', remeasure);
        };
    }

    _startInlineRename(taskId) {
        const taskItem = this.querySelector(`.task-item[data-task_id="${taskId}"]`);
        if (!taskItem) return;

        const nameEl = taskItem.querySelector('.sb-task-name, .sb-subtask-name');
        if (!nameEl) return;

        const task = this.taskList.find((item) => item.task_id === taskId);
        const originalName =
            task?.internal && task.task_name === '[记忆更新] 长期记忆' ? task.task_name : nameEl.textContent;

        // Replace <p> with <input>
        const input = document.createElement('input');
        input.type = 'text';
        input.value = originalName === this._t('renderer.sidebar.unnamedTask') ? '' : originalName;
        input.className = nameEl.className;
        input.style.cssText =
            'font-size:var(--fs-md); font-weight:inherit; background:transparent; border:1px solid var(--od-border); border-radius:4px; padding:1px 4px; outline:none; width:100%; min-width:0; color:inherit; font-family:inherit;';

        nameEl.replaceWith(input);
        input.focus();
        input.select();

        const finishRename = async (save) => {
            if (save) {
                const newName = input.value.trim();
                if (newName && newName !== originalName) {
                    try {
                        await window.taskManagerAPI.renameTask(taskId, newName);
                    } catch (err) {
                        console.error('rename failed:', err);
                    }
                }
            }
            this.reloadTaskList();
        };

        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.isComposing) {
                e.preventDefault();
                finishRename(true);
            } else if (e.key === 'Escape') {
                e.preventDefault();
                finishRename(false);
            }
        });

        input.addEventListener('blur', () => {
            finishRename(true);
        });
    }
}

customElements.define('main-sidebar', SideBar);
