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

import { AgentOperableHTMLElement } from '../../widget_utils.js';
import { clearTaskInput, conversationOptions, discardCreation, openCreation, retireRunDraft } from './conversation.js';
import { escapeHtml } from '../../../../common/utils/escape.js';
import { CENTER_CSS } from './center-style.js';
import { ExecutionList, formatDate, measureRunStampWidth, type ExecutionSource } from './execution-list.js';
import { icon } from './icons.js';
import type { Run, RunTarget } from '../automation-runs.js';
import { showWorkspacePicker } from '../../../../renderer/components/workspacePicker.js';
import {
    showConfirmModal,
    showConfirmModalWithCheckbox,
    type ConfirmModalOptions
} from '../../../../renderer/components/confirmModal.js';
import {
    bindDropdownSelects,
    renderDropdownSelect,
    updateDropdownSelect
} from '../../../../renderer/components/dropdown-select.js';
import type { DropdownOption } from '../../../../renderer/utils/dropdown-list.js';
import { createRendererTranslator, onLocalePacksChanged, resolveRendererLocale } from '../../../../renderer/locale.js';
import { createTranslatorForTodoMgr } from '../locale/renderer.js';
import { TEMPLATE_CATEGORIES, TODO_TEMPLATES, type TodoTemplate } from '../templates.js';
import {
    REASONING_EFFORT_LABEL_KEYS,
    REASONING_EFFORT_UI_OPTIONS,
    type ReasoningEffort
} from '../../../../common/reasoning-effort.js';
import { getEffortIconSVG, getModelIconTile } from '../../../../renderer/utils/model-picker-icons.js';
import { bindModelPicker } from '../../../../renderer/components/model-picker.js';
import { renderDropdownButton } from '../../../../renderer/utils/dropdown-list.js';
import { Cron } from 'croner';
import { ensureOverlayStyles } from '../../../../renderer/components/overlay.js';
import { datetimeLocalToISOString, formatDatetimeLocal, getSystemTimezone, isValidTimezone } from '../timezone.js';
import { getNextTodoRecurrenceRuns } from '../todo-recurrence.js';
import {
    describeLegacyRecurrence,
    describeTodoRecurrence,
    getAdvancedCronExpression
} from '../recurrence-description.js';
import { TimeSchedulePicker, TIME_SCHEDULE_CSS } from './time-schedule-picker.js';
import { describeLegacyCronInTimezone, getLegacyRecurrenceInTimezone } from './legacy-timezone.js';
import { parseLegacyCronRecurrence } from '../legacy-cron.js';
import { updatePlanList } from './plan-list-motion.js';
import {
    LEGACY_AUTOMATION_ID,
    isRunBusy,
    isScheduledTodo,
    type GlobalTodo,
    type TodoChatModelCatalog,
    type TodoChatModelSummary,
    type TodoTrigger,
    type TodoWorkspaceConfig
} from '../common.js';

type Translator = ReturnType<typeof createTranslatorForTodoMgr>;

/* ═══════════════════════════════════════════════════
 *  TYPES
 * ═══════════════════════════════════════════════════ */

interface AppEvent {
    bundleName: string;
    appName: string;
    eventName: string;
    eventDescription: string;
}

type TriggerType = TodoTrigger['type'];

/* ═══════════════════════════════════════════════════
 *  CSS
 * ═══════════════════════════════════════════════════ */

// Match the conversation input's minimum, absolute cap and visible-height budget.
const CONTENT_MIN_HEIGHT = 56;
const CONTENT_MAX_HEIGHT = 240;
const CONTENT_HEIGHT_RATIO = 0.5;

const TODOMGR_CSS = `
:where(.tm-root) :where(button, input, select, textarea, option, optgroup) { font-family: inherit; }
${TIME_SCHEDULE_CSS}
/* ---- Root ---- */
.tm-root {
    --tm-surface: var(--od-bg-elevated);
    --tm-surface-muted: var(--chat-code-bg);
    --tm-surface-hover: var(--chat-hover);
    --tm-surface-pressed: var(--od-bg-subtle);
    --tm-border: var(--od-border);
    --tm-border-strong: var(--od-border-strong);
    --tm-text: var(--chat-ink);
    --tm-text-secondary: var(--chat-ink2);
    --tm-text-muted: var(--od-text-muted);
    --tm-text-disabled: var(--od-text-disabled);
    --tm-accent: var(--od-accent);
    --tm-accent-hover: var(--chat-blue);
    --tm-accent-soft: var(--chat-blue-soft);
    font: var(--fs-base)/1.5 var(--font-sans);
    color: var(--tm-text);
    background: var(--chat-sb-bg);
}
.tm-root :focus-visible:not(.tm-edit-input, .tm-edit-textarea, .ctx-toggle input, agent-input textarea),
.tm-root .ctx-toggle input:focus-visible + .ctx-toggle-slider {
    outline: 2px solid var(--tm-accent);
    outline-offset: 2px;
}
.tm-root [hidden] { display: none !important; }

.tm-root .ctx-toggle-slider { background: var(--tm-text-disabled); }
.tm-root .ctx-toggle input:checked + .ctx-toggle-slider { background: var(--chat-green); }
/* ---- Edit mode ---- */
.tm-edit-field {
    margin-bottom: 14px;
}
.tm-edit-error {
    margin-bottom: 14px;
    color: var(--od-error, #DC2626);
    font-size: var(--fs-base);
}
.tm-edit-label {
    display: block;
    font-size: var(--fs-base);
    font-weight: 500;
    color: var(--tm-text-secondary);
    margin-bottom: 6px;
}
.tm-edit-field > .od-dropdown, .tm-model-picker, .tm-time-schedule {
    --od-dropdown-control-height: 38px;
}
.tm-edit-field > .od-dropdown { --od-dropdown-control-bg: var(--tm-surface); }
html[data-theme='dark'] .tm-edit-field > .od-dropdown { --od-dropdown-control-bg: var(--od-bg-subtle); }
.tm-dt-time-row .od-dropdown { --od-dropdown-compact-height: 34px; }
.tm-edit-input,
.tm-edit-textarea {
    width: 100%;
    padding: 8px 10px;
    border: 1px solid var(--tm-border-strong);
    border-radius: 8px;
    font-size: var(--fs-lg);
    color: var(--tm-text);
    background: var(--tm-surface);
    outline: none;
    transition: border-color 0.15s, box-shadow 0.15s;
    font-family: inherit;
    box-sizing: border-box;
}
.tm-edit-input:focus,
.tm-edit-textarea:focus {
    border-color: var(--tm-accent);
    box-shadow: 0 0 0 1px var(--tm-accent);
}
.tm-edit-textarea {
    display: block;
    resize: none;
    min-height: 82px;
    max-height: ${CONTENT_MAX_HEIGHT}px;
    overflow-y: auto;
    line-height: 1.55;
}
.tm-model-picker {
    position: relative;
}
.tm-model-trigger-summary {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
}
.tm-model-trigger-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.tm-model-trigger-summary .agent-effort-icon { display: inline-flex; align-items: center; flex: none; }
.tm-model-trigger-summary .agent-effort-icon svg { display: block; }
.tm-model-effort-note {
    margin-top: 5px;
    color: var(--tm-text-muted);
    font-size: var(--fs-sm);
}
/* ---- Custom DateTime Picker ---- */
.tm-dt-wrapper {
    border: 1px solid var(--tm-border-strong);
    border-radius: 8px;
    background: var(--tm-surface);
    overflow: hidden;
}
.tm-dt-display {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 36px;
    padding: 6px 10px;
    cursor: pointer;
    user-select: none;
    font-size: var(--fs-base);
    color: var(--tm-text);
    transition: background 0.12s;
}
.tm-dt-display:hover { background: var(--tm-surface-hover); }
.tm-dt-display-text { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tm-dt-display-icon { color: var(--tm-text-muted); font-size: var(--fs-lg); margin-left: 8px; }
.tm-dt-placeholder { color: var(--tm-text-muted); }
.tm-dt-panel {
    scroll-margin-bottom: 12px;
    border-top: 1px solid var(--tm-border);
    background: var(--tm-surface);
    padding: 14px;
    display: none;
}
.tm-dt-panel.open { display: block; }

.tm-dt-cal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 10px;
}
.tm-dt-cal-title {
    font-size: var(--fs-base);
    font-weight: 600;
    color: var(--tm-text);
}
.tm-dt-cal-nav {
    display: flex;
    gap: 4px;
}
.tm-dt-cal-nav-btn {
    width: 28px;
    height: 28px;
    border-radius: 8px;
    border: 1px solid var(--tm-border-strong);
    background: var(--tm-surface);
    color: var(--tm-text-secondary);
    font-size: var(--fs-md);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: all 0.12s;
}
.tm-dt-cal-nav-btn:hover { background: var(--tm-surface-muted); border-color: var(--tm-border-strong); }

.tm-dt-cal-weekdays {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    gap: 2px;
    margin-bottom: 4px;
}
.tm-dt-cal-wd {
    text-align: center;
    font-size: var(--fs-sm);
    font-weight: 600;
    color: var(--tm-text-muted);
    padding: 4px 0;
}
.tm-dt-cal-days {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    gap: 2px;
}
.tm-dt-cal-day {
    text-align: center;
    font-size: var(--fs-md);
    padding: 6px 0;
    border-radius: 8px;
    cursor: pointer;
    transition: all 0.12s;
    color: var(--tm-text);
    border: none;
    background: transparent;
    font-family: inherit;
}
.tm-dt-cal-day:hover { background: var(--tm-surface-pressed); }
.tm-dt-cal-day.other-month { color: var(--tm-text-disabled); }
.tm-dt-cal-day.today { font-weight: 700; color: var(--tm-accent); }
.tm-dt-cal-day.selected { background: var(--tm-accent); color: #fff; font-weight: 600; }
.tm-dt-cal-day.selected:hover { background: var(--tm-accent-hover); }

.tm-dt-time-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--tm-border);
}
.tm-dt-time-label {
    font-size: var(--fs-md);
    color: var(--tm-text-secondary);
    font-weight: 500;
    white-space: nowrap;
}
.tm-dt-time-colon {
    font-size: var(--fs-lg);
    font-weight: 600;
    color: var(--tm-text-secondary);
}
.tm-dt-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-top: 12px;
    padding-top: 10px;
    border-top: 1px solid var(--tm-border);
}
.tm-dt-today-btn {
    font-size: var(--fs-md);
    color: var(--tm-accent);
    background: none;
    border: none;
    cursor: pointer;
    font-weight: 500;
    font-family: inherit;
    padding: 4px 8px;
    border-radius: 6px;
    transition: background 0.12s;
}
.tm-dt-today-btn:hover { background: var(--tm-accent-soft); }
.tm-dt-confirm-btn {
    padding: 7px 20px;
    border-radius: 8px;
    font-size: var(--fs-md);
    font-weight: 600;
    cursor: pointer;
    border: none;
    background: var(--tm-accent);
    color: #fff;
    font-family: inherit;
    transition: all 0.15s;
}
.tm-dt-confirm-btn:hover { background: var(--tm-accent-hover); }
.tm-dt-confirm-btn:active { transform: scale(0.97); }
.tm-dt-confirm-btn:disabled { background: var(--tm-text-disabled); cursor: not-allowed; }

/* ---- 创建流程：选择界面 ↔ 子界面横向滑动 ----
   与反馈弹窗（renderer/components/feedbackModal.ts）同一套做法：两个等宽面板并排，
   整条滑轨平移一屏完成切换。viewport 高度由 JS 按当前面板显式设置并做过渡，
   否则选择界面与子界面高度不同会让弹窗高度瞬间跳变；align-items: flex-start
   让两个面板各自保持自然高度，不会被 flex 默认的 stretch 拉成等高。
   overflow 必须用 clip 而不是 hidden：hidden 仍是滚动容器，一句话创建挂载输入框后
   的 focus() 会把屏幕外的面板滚进视野，滑轨被额外平移，面板内容挤成一列。 */
.tm-slide-viewport {
    /* flex-shrink:1 + min-height:0 让外层 .tm-editor 触及 max-h-full 时可把 viewport 压到可用高度，
       而不是被 inline 像素 height 撑破后由 overflow:hidden 裁掉底部按钮。 */
    flex: 0 1 auto;
    min-height: 0;
    max-height: 100%;
    overflow: clip;
    transition: height 0.32s cubic-bezier(0.23, 1, 0.32, 1);
}
.tm-slide-track {
    display: flex;
    align-items: flex-start;
    width: 200%;
    height: 100%;
    transition: transform 0.32s cubic-bezier(0.23, 1, 0.32, 1);
}
.tm-slide-track.is-detail { transform: translateX(-50%); }
.tm-slide-pane {
    width: 50%;
    flex: none;
    min-height: 0;
    max-height: 100%;
}
.tm-slide-pane-detail {
    display: flex;
    flex-direction: column;
}
/* 未激活的一侧不可交互，避免 Tab 焦点落到屏幕外的控件上 */
.tm-slide-track:not(.is-detail) .tm-slide-pane-detail,
.tm-slide-track.is-detail .tm-slide-pane-home { visibility: hidden; }
/* 标题栏固定在选择界面那一屏，子界面只在内容区滑动，所以关闭按钮只有一份 */
.tm-editor-header { background: light-dark(#fef7f5, #352927); }
/* 标题栏的应用图标色块：与弹窗里的红色主按钮、卡片图标同一套强调色，
   比编辑区统一的 .ico 尺寸略大，与 36px 色块更协调 */
.tm-editor .tm-editor-badge {
    background: light-dark(#cc3625, #ff8c7b);
    color: #fff;
}
.tm-editor .tm-editor-badge .ico { width: 17px; height: 17px; }
/* 子界面标题栏左侧的返回按钮：与图标色块同尺寸，箭头略大一点 */
.tm-editor #tm-back .ico { width: 18px; height: 18px; }

/* ---- 弹窗开合过渡：与侧边栏搜索弹窗（taskSearchDialog.css）同一套时长与曲线 ---- */
#tm-right { opacity: 0; transition: opacity 0.16s ease-out; }
#tm-right.is-visible { opacity: 1; }
.tm-editor {
    /* 弹窗在 CENTER_CSS 的作用域之外，color-scheme 得自己跟着主题走，否则标题栏与
       图标色块里的 light-dark() 在深色主题下仍取浅色值（浅底白字）。 */
    color-scheme: light;
    transform: translateY(-6px) scale(0.985);
    transform-origin: top center;
    transition: transform 0.16s ease-out;
}
[data-theme='dark'] .tm-editor { color-scheme: dark; }
#tm-right.is-visible .tm-editor { transform: none; }
@media (prefers-reduced-motion: reduce) {
    #tm-right, .tm-editor, .tm-slide-viewport, .tm-slide-track { transition: none; }
}
`;

/* ═══════════════════════════════════════════════════
 *  CONSTANTS
 * ═══════════════════════════════════════════════════ */

const BUTTON_BASE =
    'tm-btn inline-flex items-center justify-center gap-1.5 py-[7px] px-[13px] rounded-lg fs-md font-medium cursor-pointer border wrap-anywhere active:bg-(--tm-surface-pressed) disabled:cursor-default disabled:opacity-55';
const BUTTON = `${BUTTON_BASE} border-(--tm-border-strong) bg-(--tm-surface) text-(--tm-text) hover:bg-(--tm-surface-hover)`;
const PRIMARY = `${BUTTON_BASE} tm-btn-primary bg-[#d93827] text-white border-transparent`;
/** 选择界面 ↔ 子界面的滑动时长，与 TODOMGR_CSS 中 .tm-slide-* 的 transition 保持一致 */
const SLIDE_DURATION_MS = 320;
/** 弹窗开合过渡时长，与 TODOMGR_CSS 中 #tm-right 的 transition 保持一致 */
const EDITOR_FADE_MS = 160;
const WORKSPACE_SELECT_ISOLATED = 'isolated';
const WORKSPACE_SELECT_OTHER = 'other';
const WORKSPACE_SELECT_PATH_PREFIX = 'path:';

/* ═══════════════════════════════════════════════════
 *  HELPERS
 * ═══════════════════════════════════════════════════ */

function getTodoWorkspaceSelectValue(workspace?: TodoWorkspaceConfig): string {
    if (workspace?.type === 'isolated') return WORKSPACE_SELECT_ISOLATED;
    if (workspace?.type === 'path' && workspace.path) return `${WORKSPACE_SELECT_PATH_PREFIX}${workspace.path}`;
    return '';
}

function getWorkspaceDisplayName(workspace: TodoWorkspaceConfig | undefined, t: Translator): string {
    if (workspace?.type === 'isolated') return t('renderer.todo.workspace.isolatedName');
    if (workspace?.type === 'path' && workspace.path) return workspace.path;
    return t('renderer.todo.workspace.default');
}

function parseTodoWorkspaceSelectValue(value: string): TodoWorkspaceConfig | undefined {
    if (value === WORKSPACE_SELECT_ISOLATED) return { type: 'isolated' };
    if (value.startsWith(WORKSPACE_SELECT_PATH_PREFIX)) {
        const workspacePath = value.slice(WORKSPACE_SELECT_PATH_PREFIX.length);
        return workspacePath ? { type: 'path', path: workspacePath } : undefined;
    }
    return undefined;
}

// 部分内置应用只提供单一语言的事件描述。中心优先使用当前语言的短文案，其他事件沿用应用提供的描述。
function localizedEventLabel({ bundleName, eventName }: Pick<AppEvent, 'bundleName' | 'eventName'>, t: Translator) {
    const key = `center.event.${bundleName}.${eventName}`;
    const label = t(key);
    return label === key ? undefined : label;
}

function formatTriggerTime(date: Date, timezone: string | undefined, t: Translator) {
    if (!timezone || timezone === getSystemTimezone()) return formatDate(date, t);
    const [localDate, time] = formatDatetimeLocal(date.toISOString(), timezone).split('T');
    const [, month, day] = localDate.split('-').map(Number);
    const monthName = t(`date.month.${month}`);
    return t('date.format.monthDayTime', { month, monthName, day, time });
}

function getTriggerSummary(todo: GlobalTodo, t: Translator, events: AppEvent[]): string {
    if (!todo.trigger) return t('trigger.summary.manual');
    switch (todo.trigger.type) {
        case 'scheduled': {
            if (!todo.trigger.triggerAt) return t('trigger.summary.scheduled');
            try {
                return formatTriggerTime(new Date(todo.trigger.triggerAt), todo.trigger.timezone, t);
            } catch {
                return todo.trigger.triggerAt;
            }
        }
        case 'cron': {
            const { recurrence, cronExpression, timezone } = todo.trigger;
            if (timezone === undefined) {
                const local = getSystemTimezone();
                // 旧规则跨日时会同时标注 UTC 和本地时区，保留换算时间和日期偏移。
                return describeLegacyCronInTimezone(todo.trigger, local, t)
                    .replace(' (UTC)', '')
                    .replace(` (${local})`, '');
            }
            if (recurrence) return describeTodoRecurrence(recurrence, t, timezone, false);
            if (!cronExpression) return t('trigger.summary.cron');
            const description = describeLegacyRecurrence(cronExpression, t, timezone).replace(` (${timezone})`, '');
            // 旧式规则无法转写成自然语言时不再说「已保存的高级规则」，直接标明这是 Cron 表达式，
            // 表达式本体由 renderAdvancedCron 以 code 形式接在后面（「Cron 表达式 - 0 */2 * * 1-5」）
            return description === t('common.recurrence.legacy')
                ? t('renderer.todo.detail.attr.cronExpression')
                : description;
        }
        case 'event': {
            const label = localizedEventLabel(todo.trigger, t);
            if (label) return label;
            const { bundleName, eventName } = todo.trigger;
            const event = events.find((e) => e.bundleName === bundleName && e.eventName === eventName);
            return event?.eventDescription || t('renderer.todo.edit.triggerType.event');
        }
        default:
            return t('trigger.summary.unknown');
    }
}

function renderAdvancedCron(trigger?: GlobalTodo['trigger']): string {
    const expression = getAdvancedCronExpression(trigger);
    return expression ? `<code class="tm-legacy-cron">${escapeHtml(expression)}</code>` : '';
}

/** Build cron fields as wall-clock values in the selected timezone. */
function buildCronFromUI(
    mode: string,
    hour: number,
    minute: number,
    selectedDows: number[],
    dom: string,
    monthVal: string
): string {
    const cronDow =
        mode === 'weekly' && selectedDows.length > 0 && selectedDows.length < 7
            ? [...selectedDows].sort((a, b) => a - b).join(',')
            : '*';
    const cronDom = mode === 'monthly' && dom !== '*' ? dom : '*';
    const cronMonth = monthVal !== '*' ? monthVal : '*';
    return `${minute} ${hour} ${cronDom} ${cronMonth} ${cronDow}`;
}

/* ═══════════════════════════════════════════════════
 *  WIDGET
 * ═══════════════════════════════════════════════════ */

class TodoMgrEntryWidget extends AgentOperableHTMLElement {
    private _t: Translator = createTranslatorForTodoMgr();
    private appText = createRendererTranslator();
    private _locale: string | undefined = undefined;
    private _settingUnsubscribe: (() => void) | null = null;
    private _channelEventUnsubscribers: Array<() => void> = [];
    private _cachedEvents: AppEvent[] = [];
    private _eventsReady?: Promise<void>;
    private cardDefaults?: { configured?: string; workspace?: string | null; model?: string };
    private _chatModels: TodoChatModelSummary[] = [];
    private _defaultModelAlias = '';
    private _modelPickerCleanup: (() => void) | null = null;
    private _contentResizeCleanup: (() => void) | null = null;

    private _dtYear = 0;
    private _dtMonth = 0;
    private _dtDay = 0;
    private _deliverTargetsRevision = 0;
    private _deliverTargets = new Map<string, NonNullable<GlobalTodo['deliver']>>();
    private _dtHour = 0;
    private _dtMinute = 0;
    private _dtViewYear = 0;
    private _dtViewMonth = 0;
    private _dtPanelOpen = false;
    private _timezoneLabelLocale?: string;
    private readonly _timezoneLabels = new Map<string, string>();
    private _editTimezone = getSystemTimezone();
    private _timeSchedulePicker: TimeSchedulePicker | null = null;
    private _initialTimePeriod: 'once' | 'daily' = 'once';
    private _dtOriginal: { local: string; timezone: string; triggerAt: string } | null = null;

    private revision = 0;
    private confirmingDelete = false;
    private planChange?: { id: string; enabled: boolean };
    private deletingPlan?: { id: string; runIds: Set<string> };
    private planMarkup: { picker: string; options: DropdownOption[]; rows: string } = {
        picker: '',
        options: [],
        rows: ''
    };
    private planSortOptionsKey = '';
    private historyTransition?: 'enter' | 'back';
    private action = {};
    private globalTodos: GlobalTodo[] = [];
    private selectedTodoId: string | null = null;
    private recentFirst = false;
    private collapsed: Record<string, boolean> = {};
    // undefined 为普通编辑，null 为创建首页，子页返回到之前的入口或筛选位置。
    private creationBack?: (() => void) | null;
    // 当前子界面来自哪个入口：回退行里显示的就是这个入口的名字。
    private creationSource?: 'quick' | 'templates' | 'manual';
    private isEditing = false;
    private _editorObserver?: ResizeObserver;
    private _slideClearTimer?: ReturnType<typeof setTimeout>;
    private _editorAnimTimer?: ReturnType<typeof setTimeout>;
    private _editorCloseCleanup?: () => void;
    private folded = false;
    private expanded = false;
    private runs: (Run & { followUp?: boolean; followUpRunning?: boolean })[] = [];
    private unavailable = new Set<string>();
    private builtIn = false;
    private historyError = false;
    private reading?: { id: string; ids: string[]; scroll?: number; readState?: 'pending' | 'seen' };
    private positions = new Map<string, number>();
    private list = new ExecutionList();
    private executing = new Set<string>();
    private layoutObserver?: ResizeObserver;
    private listbarObserver?: ResizeObserver;
    private pageObserver?: IntersectionObserver;
    private updates?: typeof window.applicationAPI;
    private target?: { id?: string; taskId?: string };
    private readonly onCenter = (event: MessageEvent) => {
        if (event.source !== window.parent || event.data?.type !== 'TODO_CENTER') return;
        if (event.data.id || event.data.taskId) this.target = event.data;
        if (this.updates) void this.loadData();
    };
    private readonly onVisibilityChange = () => {
        if (!document.hidden && this.reading?.readState === 'pending') this.render();
    };
    private readonly onBackKey = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.isComposing || this.confirmingDelete) return;
        if (
            this.reading &&
            !this.isEditing &&
            (event.ctrlKey || event.metaKey) &&
            !event.altKey &&
            !event.shiftKey &&
            event.key.toLowerCase() === 'f'
        ) {
            const view = this.querySelector<HTMLElement & { openChatFind(): void }>('task-view');
            if (view) {
                event.preventDefault();
                view.openChatFind();
            }
            return;
        }
        if (event.key !== 'Escape') return;
        if (this.isEditing) this.closeEditor(true);
        else if (this.reading) this.leaveRun();
        else if (this.list.selected) {
            this.list.selected = undefined;
            this.render(false, 'batch-start');
        }
    };
    async connectedCallback() {
        window.addEventListener('message', this.onCenter);
        document.addEventListener('visibilitychange', this.onVisibilityChange);
        window.addEventListener('keydown', this.onBackKey);
        this._injectCSS();
        // 先加载语言设置再渲染，避免首帧出现错误语言
        let setting;
        try {
            setting = await (window as any).settingAPI?.loadSettingObject?.();
        } catch {
            setting = undefined;
        }
        this._applyLocaleSetting(setting);
        // 等待设置加载期间元素可能已被移除，避免对脱离 DOM 的元素继续渲染
        if (!this.isConnected) return;
        void this.updateCardDefaults(setting);
        this._subscribeSettingChanges();
        this.render();
        // 所有宿主都需要首屏数据。语言初始化期间收到的导航由这次加载处理。
        this.updates = window.applicationAPI;
        void this.loadData();

        this.updates?.subscribe?.('scheduledRunsUpdated', () => void this.loadData(true));
        this.updates?.subscribe?.('globalTodosUpdated', (todos) => {
            this.setTodos(todos as GlobalTodo[]);
            this.render();
        });
        this._subscribeChannelContactChanges();
    }

    disconnectedCallback() {
        window.removeEventListener('message', this.onCenter);
        document.removeEventListener('visibilitychange', this.onVisibilityChange);
        window.removeEventListener('keydown', this.onBackKey);
        this.updates?.unsubscribe?.('scheduledRunsUpdated');
        this.updates?.unsubscribe?.('globalTodosUpdated');
        this.updates = undefined;
        this.planChange = undefined;
        this.deletingPlan = undefined;
        this.layoutObserver?.disconnect();
        this.listbarObserver?.disconnect();
        this.listbarObserver = undefined;
        this.pageObserver?.disconnect();
        this.revision++;
        this.disposeEditor();
        if (this._settingUnsubscribe) {
            this._settingUnsubscribe();
            this._settingUnsubscribe = null;
        }
        this._unsubscribeChannelContactChanges();
    }

    private _applyLocaleSetting(setting?: { locale?: string; resolved_locale?: string }) {
        this._locale = resolveRendererLocale(setting);
        this._t = createTranslatorForTodoMgr(setting);
        this.appText = createRendererTranslator(setting);
        this._cachedEvents = [];
        this._eventsReady = undefined;
    }

    private async updateCardDefaults(setting?: { default_workspace?: string; default_model?: string }) {
        const configured = setting?.default_workspace;
        const model = setting?.default_model;
        const previous = this.cardDefaults;
        if (previous && previous.configured === configured && previous.model === model) return;
        // 配置目录失效时，实际工作空间可能是临时目录。
        const workspace = previous?.configured === configured ? previous?.workspace : undefined;
        const next = { configured, model, workspace };
        this.cardDefaults = next;
        next.workspace ??= await window.workspaceAPI?.getEffectiveWorkspace?.().catch(() => null);
        if (this.cardDefaults === next && this.isConnected && this.selectedTodoId) this.render();
    }

    // 切换语言只刷新中心，保留编辑中未保存的表单和正在阅读的对话。
    private _subscribeSettingChanges() {
        if (this._settingUnsubscribe) return;
        const unsubscribe = (window as any).settingAPI?.onSettingChanged?.((setting: any) => {
            if (!this.isConnected) return;
            void this.updateCardDefaults(setting);
            if (resolveRendererLocale(setting) === this._locale) return;
            this._applyLocaleSetting(setting);
            this.render(true);
        });
        if (typeof unsubscribe === 'function') {
            // 语言包安装/卸载（即使未换语言）也重放一次 locale 应用，让新增量立即渲染；
            // 退订与 setting 订阅共用 _settingUnsubscribe，元素销毁时一并清理
            const unsubscribeLocalePacks = onLocalePacksChanged(() => {
                if (!this.isConnected) return;
                void window.settingAPI
                    ?.loadSettingObject?.()
                    .then((setting) => {
                        if (!this.isConnected) return;
                        this._applyLocaleSetting(setting);
                        this.render(true);
                    })
                    .catch(() => {});
            });
            this._settingUnsubscribe = () => {
                unsubscribe();
                unsubscribeLocalePacks?.();
            };
        }
    }

    getAgentInstruct(): string {
        return this._t('agent.instruct');
    }

    private _subscribeChannelContactChanges() {
        const registryApi = (window as any).applicationRegistryAPI;
        if (!registryApi?.subscribeEvent) return;

        const refresh = () => this._loadDeliverTargets();
        for (const eventName of ['channel:contactsUpdated', 'channel:connected', 'channel:disconnected']) {
            registryApi
                .subscribeEvent('channelmgr', eventName, refresh)
                .then((unsubscribe: unknown) => {
                    if (typeof unsubscribe !== 'function') return;
                    if (this.isConnected) {
                        this._channelEventUnsubscribers.push(unsubscribe as () => void);
                    } else {
                        (unsubscribe as () => void)();
                    }
                })
                .catch(() => {
                    // 跨应用事件订阅失败时，保留打开编辑表单时的一次性加载结果。
                });
        }
    }

    private _unsubscribeChannelContactChanges() {
        for (const unsubscribe of this._channelEventUnsubscribers) {
            try {
                unsubscribe();
            } catch {
                // ignore
            }
        }
        this._channelEventUnsubscribers = [];
    }

    /* ═══════════════════════════
     *  EVENTS (available events for event triggers)
     * ═══════════════════════════ */

    private async _fetchAllEvents() {
        const t = this._t;
        const events = await window.applicationAPI.callMainWorld('getAllEventsForUI').catch(() => []);
        if (this._t === t) this._cachedEvents = Array.isArray(events) ? events : [];
    }

    /* ═══════════════════════════
     *  RENDER SHELL
     * ═══════════════════════════ */

    private _injectCSS() {
        ensureOverlayStyles();
        if (document.getElementById('tm-custom-css')) return;
        const s = document.createElement('style');
        s.id = 'tm-custom-css';
        s.textContent = TODOMGR_CSS + CENTER_CSS;
        document.head.appendChild(s);
    }

    render(localeChanged = false, focusId = document.activeElement?.id, changedId?: string) {
        const change = this.planChange;
        // 定义先于清理结果消失时，仅在用户还停留于待删任务时保留原画面。
        const deletingId = this.deletingPlan?.id;
        if (deletingId && this.selectedTodoId === deletingId && !this.globalTodos.some((t) => t.id === deletingId))
            return;
        if (!this.querySelector('.tm-root')) {
            this.innerHTML = `<div class="tm-root relative flex size-full overflow-hidden">
                <div class="tm-center size-full @container overflow-hidden">
                    <div class="center flex h-full flex-col">
                        <div class="centercontent flex min-h-0 flex-1 @max-[691px]:flex-col">
                            <nav class="tasklist flex flex-col flex-none w-[clamp(216px,23.5cqw,296px)] @max-[911px]:w-[204px] @max-[691px]:w-auto border-r border-(--rule) bg-(--linen) @max-[691px]:border-r-0 @max-[691px]:border-b">
                                <div class="listbar flex shrink-0 items-center justify-between gap-2 border-b border-(--rule) pl-4 pr-3">
                                    <div class="flex min-w-0 items-baseline gap-1.5">
                                        <h1 class="centerbar truncate font-semibold leading-[1.4]"></h1>
                                        <span class="listbar-count shrink-0 text-(--quiet) text-[length:var(--fs-sm)]"></span>
                                    </div>
                                    <div class="listbar-actions flex flex-none items-center gap-1.5">
                                        <div class="plan-sort-slot flex flex-none"></div>
                                        <button id="tm-create-btn" data-action="create" aria-haspopup="dialog" class="shrink-0">
                                            ${icon('plus')}<span class="truncate"></span>
                                        </button>
                                    </div>
                                </div>
                                <div class="planbar shrink-0 items-center gap-2 px-2 @max-[691px]:px-(--inset)"></div>
                                <div class="scroll min-h-0 flex-1 pt-2 pb-6 px-2 scroll-p-3 @max-[691px]:hidden"></div>
                            </nav>
                            <div class="mainpane @container relative flex min-h-0 min-w-0 flex-1 flex-col">
                                <div id="page" class="flex min-h-0 min-w-0 flex-1 flex-col"></div>
                            </div>
                        </div>
                    </div>
                </div>
                <div id="tm-right" class="od-overlay absolute inset-0 grid grid-cols-1 grid-rows-1 place-items-center z-5 py-[2vh] px-[3vw]" role="dialog" aria-modal="true" aria-labelledby="tm-panel-title" hidden>
                    <div class="tm-editor [&_.ico]:size-4 [&_.ico]:inline-block w-[min(720px,100%)] shadow-[0_16px_62px_#0002] flex flex-col min-h-0 max-h-full bg-(--tm-surface) rounded-2xl border border-(--tm-border) overflow-hidden">
                        <div class="tm-editor-header shrink-0 flex items-center justify-between gap-3 px-5 py-[17px] border-b border-(--tm-border)">
                            <span id="tm-panel-lead" class="flex-none flex"></span>
                            <div class="flex-1 min-w-0">
                                <div id="tm-panel-title" class="wrap-anywhere text-[length:calc(var(--fs-base)*17/13)] font-semibold text-(--tm-text) leading-[1.35]"></div>
                                <small id="tm-panel-hint" class="empty:hidden block mt-1 fs-md font-normal text-(--tm-text-muted)"></small>
                            </div>
                            <button class="tm-detail-close size-7 flex-none grid place-items-center rounded-lg text-(--tm-text-muted) fs-lg hover:bg-(--tm-surface-hover) hover:text-(--tm-text-secondary)" id="tm-edit-cancel-top" data-action="close-editor"><i class="fas fa-xmark"></i></button>
                        </div>
                        <div class="tm-slide-viewport">
                            <div class="tm-slide-track">
                                <div id="tm-pane-home" class="tm-slide-pane tm-slide-pane-home"></div>
                                <div id="tm-pane-detail" class="tm-slide-pane tm-slide-pane-detail">
                                    <div id="tm-detail-scroll" class="tm-detail-scroll min-h-0 overflow-y-auto"></div>
                                    <div id="tm-quick" class="min-h-0 flex flex-col has-[task-view]:h-[min(480px,72vh)]" hidden></div>
                                    <div id="tm-detail-footer" class="empty:hidden flex shrink-0 items-center justify-end gap-[9px] border-t border-(--tm-border) px-5 py-[15px]"></div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>`;
            this.querySelector<HTMLElement>('.tm-center')!.onclick = (event) => {
                const button = (event.target as Element).closest('button');
                // dropdown-select 内部自行处理触发器与选项点击，不走业务 data-action 分发
                if (button && !button.closest('task-view') && !button.closest('[data-od-select]'))
                    void this.activate(button).catch(() => this.feedback('failed'));
            };
            // 关闭按钮属于固定标题栏，只在创建外壳时绑定一次
            this.querySelector<HTMLElement>('#tm-right [data-action="close-editor"]')!.onclick = () =>
                this.closeEditor();
        }
        const root = this.querySelector<HTMLElement>('.tm-center')!;
        const t = this._t;
        if (!this._eventsReady && this.globalTodos.some((todo) => todo.trigger?.type === 'event')) {
            this._eventsReady = this._fetchAllEvents();
            void this._eventsReady.then(() => this.isConnected && this._t === t && this.render());
        }
        const plans = this.plans();
        const run = this.reading && this.runs.find((r) => r.id === this.reading?.id);
        const owner = run && plans.find((plan) => plan.runs.includes(run));
        const selected = owner ?? plans.find((p) => p.id === this.selectedTodoId) ?? plans[0];
        // Removing the last retained run may remove its source as well. Never carry its selection to another plan.
        if (this.selectedTodoId !== (selected?.id ?? null)) {
            this.selectedTodoId = selected?.id ?? null;
            // 阅读中换组时保留筛选，返回时按执行记录定位，旧列表的滚动位置已不适用。
            if (owner && this.reading) this.reading.scroll = undefined;
            else this.list = new ExecutionList();
            this.folded = this.expanded = false;
        }
        const previousCount = this.reading?.ids.length;
        if (this.reading) {
            const live = new Set(this.runs.map((r) => r.id));
            this.reading.ids = this.reading.ids.filter((id) => live.has(id));
            if (!run) {
                this.reading = undefined;
                this.feedback('unavailable');
            }
        }
        const renderPage = () => {
            // 有选中计划时，即使正在阅读执行记录也只替换下方「执行历史」区域，保留上方栏头与任务配置
            if (selected) return this.renderPlan(selected, run);
            if (run)
                return `<section class="reader relative isolate flex min-h-0 flex-1 flex-col pb-4" data-current-run="${escapeHtml(run.id)}">
                    <div class="turnbar flex flex-none flex-wrap items-center justify-end min-h-10 gap-x-2 py-1 mx-(--inset) border-b border-(--rule)">${this.turnButtons(run)}</div>
                    <div class="thread-area relative flex min-h-0 flex-1 flex-col"></div></section>`;
            const content = this.historyError
                ? this.history()
                : `<div class="empty">${escapeHtml(t('center.none'))}</div>`;
            return `<div class="homebody scroll min-h-0 flex-1 px-(--margin) pt-[18px] pb-6">${content}</div>`;
        };
        const heading = root.querySelector<HTMLElement>('.centerbar')!;
        heading.textContent = t('app.name');
        heading.title = t('app.subtitle');
        root.querySelector<HTMLElement>('.listbar-count')!.textContent = String(plans.length);
        const createBtn = root.querySelector<HTMLElement>('#tm-create-btn')!;
        const createHint = t('renderer.todo.edit.newTitle');
        createBtn.querySelector('span')!.textContent = t('center.newTask');
        createBtn.setAttribute('aria-label', createHint);
        createBtn.title = createHint;
        const sortValue = this.recentFirst ? 'recent' : 'created';
        const sortHint = `${t('center.sort')} · ${t(this.recentFirst ? 'center.recent' : 'center.created')}`;
        const sortOptions = [
            { value: 'created', label: t('center.created'), leading: icon('sort') },
            { value: 'recent', label: t('center.recent'), leading: icon('sort') }
        ];
        const sortSlot = root.querySelector<HTMLElement>('.plan-sort-slot')!;
        if (!sortSlot.querySelector('#tm-plan-sort')) {
            sortSlot.classList.add('plan-sort-select');
            sortSlot.innerHTML = renderDropdownSelect({
                id: 'tm-plan-sort',
                label: sortHint,
                value: sortValue,
                options: sortOptions,
                compact: true,
                showLeading: true,
                matchTriggerWidth: false,
                minPanelWidth: 128,
                panelAlign: 'end'
            });
            bindDropdownSelects(sortSlot);
        }
        const sortTrigger = sortSlot.querySelector<HTMLButtonElement>('#tm-plan-sort')!;
        sortTrigger.title = sortHint;
        sortTrigger.setAttribute('aria-label', sortHint);
        const sortOptionsKey = sortOptions.map((option) => option.label).join('\n');
        updateDropdownSelect(
            sortTrigger,
            sortValue,
            sortOptionsKey !== this.planSortOptionsKey ? sortOptions : undefined
        );
        this.planSortOptionsKey = sortOptionsKey;
        // 栏头宽度随窗口缩放变化：实测标题是否被截断，不足时优先收起排序入口
        if (typeof ResizeObserver !== 'undefined' && !this.listbarObserver) {
            this.listbarObserver = new ResizeObserver(() => this.syncListbarFit());
            this.listbarObserver.observe(root.querySelector<HTMLElement>('.listbar')!);
        }
        this.syncListbarFit();
        const nav = root.querySelector<HTMLElement>('.tasklist')!;
        if (
            change &&
            selected?.id === change.id &&
            selected.todo &&
            (selected.todo.enabled !== false) === change.enabled
        ) {
            this.collapsed[change.enabled ? 'enabled' : 'disabled'] = false;
            changedId = change.id;
            this.planChange = undefined;
        }
        const markup = this.renderPlans(plans, selected);
        // 切换任务下拉不参与分组滚动，任务广播也不应重建正在使用的切换控件。
        const planbar = nav.querySelector<HTMLElement>('.planbar')!;
        const pickerChanged = markup.picker !== this.planMarkup.picker;
        planbar.toggleAttribute('data-empty', !selected);
        if (pickerChanged) {
            planbar.innerHTML = markup.picker;
            bindDropdownSelects(planbar);
        }
        // 选项按内容比较（每次渲染都是新数组）；没有变化就不动正在使用的下拉
        if (pickerChanged || JSON.stringify(markup.options) !== JSON.stringify(this.planMarkup.options)) {
            const trigger = nav.querySelector<HTMLButtonElement>('#chosen-task');
            if (trigger) updateDropdownSelect(trigger, selected?.id ?? '', markup.options);
        }
        // 同一操作的定义和执行广播可能接连到达，保留正在移动的行及其焦点。
        if (markup.rows !== this.planMarkup.rows) {
            updatePlanList(nav.querySelector<HTMLElement>('.scroll')!, markup.rows, changedId);
        }
        this.planMarkup = markup;
        nav.onmouseover = (event) => {
            const item = (event.target as Element).closest<HTMLElement>('.taskentry');
            if (!item) return;
            const clipped = Array.from(item.querySelectorAll('.truncate')).some(
                (el) => el.scrollWidth > el.clientWidth
            );
            item.title = clipped ? item.dataset.title! : '';
        };
        nav.onchange = (event) => {
            const target = event.target as HTMLElement;
            if (target.id === 'chosen-task') return this.select(target.getAttribute('value') ?? '');
            if (target.id === 'tm-plan-sort') {
                this.recentFirst = target.getAttribute('value') === 'recent';
                this.render(false, target.id);
            }
        };
        const navFocus = focusId && document.getElementById(focusId);
        if (navFocus && nav.contains(navFocus)) navFocus.focus({ preventScroll: true });
        // 新结果只更新导航，保留当前对话的订阅、选区与输入焦点。
        const content = root.querySelector<HTMLElement>('#page')!;
        if (run && content.querySelector<HTMLElement>('.reader')?.dataset.currentRun === run.id) {
            this.historyTransition = undefined;
            // 保留 .reader/task-view 实例，但上方栏头与配置区随当前状态同步，否则折叠/开关/全文在阅读态失效
            if (selected) this.syncPlanOverview(content, selected, run);
            if (localeChanged || previousCount !== this.reading?.ids.length) {
                content.querySelector('.turnbar')!.innerHTML = this.turnButtons(run);
            }
            if (!content.querySelector('task-view')) this.mountConversation(run);
            else if (this.reading?.readState === 'pending') this.markDisplayed(run);
            this.bindHistory();
            // 栏头/配置区被替换导致焦点落回 body 时恢复原焦点控件，与列表分支行为一致
            if (focusId && (!document.activeElement || document.activeElement === document.body)) {
                const control = document.getElementById(focusId);
                if (control && content.contains(control)) control.focus({ preventScroll: true });
            }
            return;
        }
        const listScrollTop = content.querySelector<HTMLElement>('.history-scroll')?.scrollTop ?? 0;
        content.innerHTML = renderPage();
        if (run) this.mountConversation(run);
        this.bindHistory();
        const historyScroller = content.querySelector<HTMLElement>('.history-scroll');
        if (historyScroller) historyScroller.scrollTop = listScrollTop;
        if (this.historyTransition) {
            const transition = this.historyTransition;
            this.historyTransition = undefined;
            this.playHistoryTransition(transition);
        }
        if (!run && focusId) {
            const control = document.getElementById(focusId);
            if (control && content.contains(control)) control.focus({ preventScroll: true });
        }
    }

    /**
     * 栏头宽度不足时优先收起排序入口（listbar-compact），标题只在排序让位后仍放不下时才截断。
     * 是否截断按当前 locale 实测（scrollWidth/clientWidth），先撤掉收起状态再量，避免残留上一次的判定。
     */
    private syncListbarFit() {
        const nav = this.querySelector<HTMLElement>('.tasklist');
        const heading = nav?.querySelector<HTMLElement>('.centerbar');
        const bar = nav?.querySelector<HTMLElement>('.listbar');
        if (!nav || !heading || !bar) return;
        bar.classList.remove('listbar-compact');
        if (heading.scrollWidth > heading.clientWidth + 1) bar.classList.add('listbar-compact');
    }

    private setTodos(todos: (GlobalTodo | Pick<GlobalTodo, 'id' | 'title'>)[]) {
        this.globalTodos = todos.filter((todo): todo is GlobalTodo => 'trigger' in todo && isScheduledTodo(todo));
    }

    private async loadData(onlyRuns = false) {
        const revision = ++this.revision;
        const plans = this.globalTodos;
        try {
            const snapshot = await window.applicationAPI.callMainWorld(
                onlyRuns && this.globalTodos.length ? 'getScheduledOutcomes' : 'getScheduledDefinitions'
            );
            if (revision !== this.revision) return;
            if (snapshot.todos && this.globalTodos === plans) this.setTodos(snapshot.todos);
            this.historyError = !!snapshot.historyError;
            // 暂时读不到索引不代表当前期次已删除，保留挂载的对话及输入。
            if (!this.historyError) {
                this.runs = snapshot.runs ?? [];
                this.unavailable = new Set(snapshot.unavailable);
                this.builtIn = !!snapshot.memory;
            }
        } catch {
            if (revision !== this.revision) return;
            this.historyError = true;
        }
        const target = this.target;
        if (target) {
            this.target = undefined;
            if (target.taskId && this.querySelector('#tm-quick task-view')?.getAttribute('task_id') === target.taskId) {
                if (this.querySelector<HTMLElement>('#tm-quick')!.hidden && this.isEditing) this.closeEditor();
                return this.openCreation();
            }
            if (this.isEditing) this.closeEditor();
            if (target.taskId) {
                const matches = this.historyError ? [] : this.runs.filter((r) => r.taskId === target.taskId);
                const run = matches.find((r) => r.followUp) ?? (matches.length === 1 ? matches[0] : undefined);
                const owner = run && this.plans().find((plan) => plan.runs.includes(run));
                this.select(owner?.id ?? null);
                if (run) {
                    this.querySelector<HTMLElement>('.taskentry[aria-current]')?.scrollIntoView?.({ block: 'nearest' });
                    return this.openRun(run.id, true);
                }
                return this.feedback('unavailable');
            }
            if (target.id) {
                this.select(target.id);
                if (this.selectedTodoId !== target.id) this.feedback('removed');
                return;
            }
        }
        this.render();
    }

    private select(id: string | null, removedId?: string) {
        this.action = {};
        this.planChange = undefined;
        this.savePosition();
        this.reading = undefined;
        this.list = new ExecutionList();
        this.selectedTodoId = id;
        this.folded = this.expanded = false;
        const historyScroll = this.querySelector<HTMLElement>('.history-scroll');
        if (historyScroll) historyScroll.scrollTop = 0;
        if (this.updates) this.render(false, undefined, removedId);
    }

    private async activate(button: HTMLButtonElement) {
        const { id, action, group } = button.dataset;
        if (group) {
            this.collapsed[group] = !this.collapsed[group];
            return this.render(false, button.id);
        }
        if (id) return this.select(id);
        const todo = this.globalTodos.find((t) => t.id === this.selectedTodoId);
        switch (action) {
            default:
                return this.handleHistory(action ?? '', button, todo);
            case 'back':
                return this.leaveRun();
            case 'prev':
            case 'next': {
                const state = this.reading;
                if (state) this.openRun(state.ids[state.ids.indexOf(state.id) + (action === 'prev' ? -1 : 1)]);
                return;
            }
            case 'create':
                return this.showChoices();
            case 'edit':
                if (todo) return this._enterEditMode(todo);
                break;
            case 'delete':
                if (todo) return this._confirmDelete(todo);
                break;
            case 'toggle':
                if (todo && !this.planChange && todo.id !== this.deletingPlan?.id) {
                    const change = (this.planChange = { id: todo.id, enabled: todo.enabled === false });
                    try {
                        await window.applicationAPI.call('updateGlobalTodo', todo.id, { enabled: change.enabled });
                        if (this.planChange === change) await this.loadData();
                    } finally {
                        if (this.planChange === change) this.planChange = undefined;
                    }
                }
                break;
            case 'fold':
                this.folded = !this.folded;
                this.render();
                this.querySelector<HTMLElement>('.configtoggle')?.focus({ preventScroll: true });
                break;
            case 'more':
                this.expanded = !this.expanded;
                this.render();
                break;
        }
    }

    private showChoices(focus = 'quick') {
        this.setEditing(true);
        this.creationBack = null;
        this.updateEditorHeader(this._t('renderer.todo.edit.newTitle'), this._t('center.choose'));
        this.renderChoices();
        // 从子界面回退时滑回选择界面；弹窗首次打开时滑轨已在选择界面，不会有多余动画
        this.setEditorPane(false);
        for (const button of this.querySelectorAll<HTMLButtonElement>('[data-create]')) {
            button.onclick = () => {
                if (button.dataset.create === 'quick') return this.openCreation();
                if (button.dataset.create === 'templates') return this.showTemplates();
                this.creationBack = () => this.showChoices('manual');
                this.creationSource = 'manual';
                void this._enterEditMode(null, 'cron').catch(() => this.feedback('failed'));
            };
            if (button.dataset.create === focus) button.focus();
        }
    }

    /** 选择界面：滑轨左侧面板，只有三张创建方式卡片，标题栏固定在弹窗外层。 */
    private renderChoices() {
        const t = (key: string) => escapeHtml(this._t(key));
        const choices = [
            ['quick', 'sparkle', 'renderer.todo.quickAdd', 'renderer.todo.quickAddPromptText'],
            ['templates', 'prompt-lines', 'center.templates', 'renderer.todo.templatesTitle'],
            ['manual', 'pen', 'center.manual', 'center.manualHint']
        ];
        const cards = choices.map(
            ([id, glyph, title, hint]) => `
            <button data-create="${id}" class="flex flex-col min-w-0 text-left rounded-xl border border-(--rule) hover:border-(--accent-border) hover:bg-(--linen) max-[661px]:grid max-[661px]:grid-cols-[auto_1fr_auto] max-[661px]:items-center max-[661px]:p-3 max-[661px]:gap-x-3">
                <span class="grid place-items-center size-9 rounded-xl bg-(--accent-tint) text-(--accent) mx-4 mt-4 mb-3 max-[661px]:m-0 max-[661px]:row-span-2">${icon(glyph)}</span>
                <strong class="font-semibold fs-lg mx-4 text-(--ink) max-[661px]:m-0">${t(title)}</strong>
                <span class="flex-1 mx-4 mt-1 mb-4 text-(--quiet) max-[661px]:m-0 max-[661px]:col-start-2">${t(hint)}</span>
                <span class="flex items-center justify-between w-full border-t border-(--hairline) px-4 py-3 text-(--accent) font-medium max-[661px]:col-start-3 max-[661px]:row-start-1 max-[661px]:row-span-2 max-[661px]:border-0 max-[661px]:p-0">
                    <span class="max-[661px]:hidden">${t('center.start.' + id)}</span>${icon('right')}
                </span>
            </button>`
        );
        this.querySelector('#tm-pane-home')!.innerHTML = `
            <div class="tm-choices grid grid-cols-3 gap-3 p-5 max-[661px]:grid-cols-1 max-[661px]:p-3">${cards.join('')}</div>`;
        this._observeEditorPanes();
    }

    private showTemplates(category = 'all', scroll = 0, focus?: string) {
        this.action = {};
        const t = (key: string) => escapeHtml(this._t(key));
        const filters = ['all', ...TEMPLATE_CATEGORIES].map(
            (key) =>
                `<button data-category="${key}" class="px-3 py-1 rounded-lg text-(--quiet) hover:bg-(--hover) aria-pressed:bg-(--accent-tint) aria-pressed:text-(--accent)">${t('center.category.' + key)}</button>`
        );
        const rows = TODO_TEMPLATES.map(
            ({ id, category }) => `
            <button data-tpl-id="${id}" data-kind="${category}" class="flex items-center w-full gap-4 text-left border-b border-(--hairline) last:border-b-0 px-3 py-3.5 hover:bg-(--linen)">
                <span class="flex-1"><strong class="block font-semibold text-(--ink)">${t('template.' + id + '.title')}</strong>
                <small class="block mt-1 fs-md text-(--quiet)">${t('template.' + id + '.description')}</small></span>
                <span class="shrink-0 rounded-lg px-3 py-1.5 text-(--accent) bg-(--accent-tint)">${t('center.apply')}</span>
            </button>`
        );
        this.creationBack = () => this.showChoices('templates');
        this.creationSource = 'templates';
        this.renderEditor(
            `
            <div class="flex flex-wrap gap-1 px-4 py-3 border-b border-(--rule)">${filters.join('')}</div>
            <div class="tm-templates overflow-y-auto min-h-0 px-3">${rows.join('')}</div>`,
            ''
        );
        const list = this.querySelector<HTMLElement>('.tm-templates')!;
        const buttons = this.querySelectorAll<HTMLButtonElement>('[data-category]');
        function filter(key: string, top = 0) {
            category = key;
            for (const item of buttons) item.setAttribute('aria-pressed', String(item.dataset.category === key));
            for (const row of list.querySelectorAll<HTMLElement>('button'))
                row.hidden = key !== 'all' && row.dataset.kind !== key;
            list.scrollTop = top;
        }
        filter(category, scroll);
        for (const button of buttons) button.onclick = () => filter(button.dataset.category!);
        list.onclick = (event) => {
            const id = (event.target as Element).closest('button')?.dataset.tplId;
            const tpl = TODO_TEMPLATES.find((item) => item.id === id);
            if (!tpl) return;
            const top = list.scrollTop;
            this.creationBack = () => this.showTemplates(category, top, id);
            void this._enterEditModeFromTemplate(tpl).catch(() => this.feedback('failed'));
        };
        this.querySelector<HTMLElement>(focus ? `[data-tpl-id="${focus}"]` : '[data-category=all]')?.focus({
            preventScroll: true
        });
    }

    private openCreation() {
        this.action = {};
        this.setEditing(true);
        this.creationBack = () => this.showChoices('quick');
        this.creationSource = 'quick';
        const title = this._t('renderer.todo.quickAdd');
        this.renderEditor('', '');
        const draft = this.appText('renderer.automation.createDraft');
        openCreation(this.querySelector<HTMLElement>('#tm-quick')!, title, draft, () => this.feedback('failed'));
    }

    private closeEditor(back = false) {
        const previous = this.creationBack;
        this.creationBack = undefined;
        this.action = {};
        this.disposeEditor();
        const quick = this.querySelector<HTMLElement>('#tm-quick')!;
        if (back && previous) {
            // 返回选择页时详情面板立即 visibility:hidden，可同步清掉 quick 避免切到手动表单时残留叠放
            if (!quick.hidden) discardCreation(quick);
            return previous();
        }
        // 面板内容等淡出动画结束再清，否则弹窗会先闪一下空壳
        this.setEditing(false, () => {
            if (!quick.hidden) discardCreation(quick);
            this.querySelector('#tm-detail-scroll')!.replaceChildren();
            this.querySelector('#tm-detail-footer')!.replaceChildren();
            this.querySelector('#tm-pane-home')!.replaceChildren();
            // 关闭后滑轨回到选择界面：下次打开直接落在选择界面，不会看到回退动画
            this.setEditorPane(false, false);
        });
        this.querySelector<HTMLElement>(previous === undefined ? '[data-action=edit]' : '#tm-create-btn')?.focus({
            preventScroll: true
        });
    }

    /**
     * 打开/关闭创建弹窗。关闭时先播淡出动画，动画结束后再隐藏并把内容清空（done）。
     * 淡出未结束就重开或再次关闭时，先把上一次挂起的清理执行掉，避免残留旧草稿被 openCreation 复用。
     */
    private setEditing(editing: boolean, done?: () => void) {
        this.isEditing = editing;
        const overlay = this.querySelector<HTMLElement>('#tm-right')!;
        const editor = overlay.querySelector<HTMLElement>('.tm-editor')!;
        clearTimeout(this._editorAnimTimer);
        const pendingCleanup = this._editorCloseCleanup;
        this._editorCloseCleanup = undefined;
        pendingCleanup?.();
        this.querySelector('.tm-center')?.toggleAttribute('inert', editing);
        if (editing) {
            editor.removeAttribute('inert');
            if (!overlay.hidden) {
                overlay.classList.add('is-visible');
                return;
            }
            overlay.hidden = false;
            // 先提交一帧「尚未就绪」的布局，同一帧里加 is-visible 不会播放过渡
            void overlay.offsetWidth;
            overlay.classList.add('is-visible');
            return;
        }
        editor.setAttribute('inert', '');
        overlay.classList.remove('is-visible');
        const cleanup = done ?? (() => {});
        const finish = () => {
            if (this._editorCloseCleanup !== cleanup || this.isEditing) return;
            this._editorCloseCleanup = undefined;
            overlay.hidden = true;
            cleanup();
        };
        if (overlay.hidden || this._reducedMotion()) {
            overlay.hidden = true;
            cleanup();
            return;
        }
        this._editorCloseCleanup = cleanup;
        this._editorAnimTimer = setTimeout(finish, EDITOR_FADE_MS);
    }

    private _reducedMotion(): boolean {
        return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    }

    private plans(): ExecutionSource[] {
        // 手动执行只写执行记录，定时触发时间则可在清空记录后保留。
        const latest = new Map<string, number>();
        if (this.recentFirst) {
            for (const { automationId, triggeredAt } of this.runs)
                latest.set(automationId, Math.max(latest.get(automationId) ?? 0, triggeredAt));
        }
        const last = (p: GlobalTodo) => Math.max(latest.get(p.id) ?? 0, Date.parse(p.last_triggered_at ?? '') || 0);
        const groups = this.globalTodos.toSorted(
            (a, b) =>
                Number(a.enabled === false) - Number(b.enabled === false) ||
                (this.recentFirst && last(b) - last(a)) ||
                Date.parse(b.created_at) - Date.parse(a.created_at)
        );
        if (this.builtIn)
            groups.push({
                id: 'memory-review',
                title: this._t('center.memory'),
                content: this._t('center.memoryBody'),
                created_at: '',
                updated_at: '',
                priority: 'medium'
            });
        const sources = new Map<string, ExecutionSource>(
            groups.map((todo) => [todo.id, { id: todo.id, title: todo.title, todo, runs: [] }])
        );
        // 无现存计划的执行只在展示时汇总，标读和删除仍使用记录原有的 automationId。
        const archived: Run[] = [];
        for (const run of this.runs) {
            // 切换任务后仍等清理结果，只暂缓展示本次勾选删除的记录。
            if (this.deletingPlan?.runIds.has(run.id) && !sources.has(run.automationId)) continue;
            (sources.get(run.automationId)?.runs ?? archived).push(run);
        }
        if (archived.length) {
            sources.set(LEGACY_AUTOMATION_ID, {
                id: LEGACY_AUTOMATION_ID,
                title: this._t('center.legacy'),
                runs: archived
            });
        }
        return [...sources.values()];
    }

    private schedule(todo: GlobalTodo) {
        if (todo.id === 'memory-review') return this._t('center.memoryTrigger');
        return getTriggerSummary(todo, this._t, this._cachedEvents);
    }

    private feedback(key: string, params?: Record<string, string | number>) {
        const warning = params?.skipped || ['cleanupFailed', 'archiveFailed', 'protected', 'unavailable'].includes(key);
        const type = key === 'failed' ? 'error' : warning ? 'warning' : 'info';
        const source = escapeHtml(this.appText('renderer.sidebar.automations'));
        void window.notificationAPI?.sendNotification(type, source, escapeHtml(this._t('center.' + key, params)), '');
    }

    private renderPlans(plans: ExecutionSource[], selected?: ExecutionSource) {
        const t = this._t;
        const groups: Record<string, ExecutionSource[]> = { enabled: [], disabled: [], builtin: [], archive: [] };
        const titles = new Map<string, number>();
        for (const p of plans) {
            if (!p.todo) groups.archive.push(p);
            else if (p.id === 'memory-review') groups.builtin.push(p);
            else (p.todo.enabled === false ? groups.disabled : groups.enabled).push(p);
            titles.set(p.title, (titles.get(p.title) ?? 0) + 1);
        }
        const entry = (p: ExecutionSource) => {
            const current = p.id === selected?.id;
            const title = escapeHtml(p.title);
            const id = escapeHtml(p.id);
            const rawInfo = p.todo ? this.schedule(p.todo) : t('center.noAutoTrigger');
            const info = escapeHtml(rawInfo);
            const count = p.runs.filter((r) => r.unread).length;
            const unreadCount = count ? this.appText('renderer.sidebar.groupUnreadCount', { count }) : '';
            const unread = unreadCount ? escapeHtml(unreadCount) : '';
            const optionInfo = p.todo && titles.get(p.title)! > 1 ? ' · ' + rawInfo : '';
            // 下拉项按纯文本渲染（组件内部统一转义）：未读计数与重名补充说明直接拼在标题后
            const option: DropdownOption = {
                value: p.id,
                label: `${p.title}${unreadCount ? ' ' + unreadCount : ''}${optionInfo}`
            };
            const trigger = p.todo?.trigger;
            const kind = trigger?.type;
            const cronHtml = renderAdvancedCron(trigger);
            const button = `<button class="taskentry col-span-full flex w-full items-start text-left justify-start py-2 px-2 gap-1.5 rounded-lg" id="tm-plan-${id}" data-id="${id}" data-title="${title} · ${info}" ${current ? 'aria-current="true"' : ''}>
                <span class="shrink-0 grid place-items-center h-[19px] text-(--quiet) [&_.ico]:text-[length:var(--glyph)]">${icon(!p.todo ? 'clockline' : kind === 'cron' ? 'repeat' : kind === 'event' ? 'trigger' : kind === 'scheduled' ? 'clockline' : 'padlock')}</span>
                <span class="min-w-0 flex-1"><span class="flex items-baseline gap-1.5"><strong class="truncate font-normal fs-base leading-[1.4]">${title}</strong>${count ? `<small class="unread-num sb-group-badge max-w-[75%]!">${unread}</small>` : ''}</span>
                <small class="entry-info block truncate text-(--quiet) font-normal fs-xs mt-1 tabular-nums leading-[1.4]">${info}${cronHtml ? ` - ${cronHtml}` : ''}</small></span></button>`;
            return { option, button };
        };
        const options: DropdownOption[] = [];
        const sections: string[] = [];
        for (const [key, members] of Object.entries(groups)) {
            if (!members.length) continue;
            const groupTitle = t('center.' + key);
            const title = escapeHtml(groupTitle);
            const items = members.map(entry);
            options.push(...items.map((item) => ({ ...item.option, group: groupTitle })));
            const open = !this.collapsed[key];
            sections.push(`<section class="[&+section]:mt-4" data-plan-group="${key}">
                <h3 class="mb-1 text-(--quiet)">
                    <button id="group-${key}" data-group="${key}" aria-expanded="${open}" class="w-full min-h-7 px-2 justify-start border-0 whitespace-nowrap fs-sm font-normal">
                        ${title}<span class="tabular-nums">${items.length}</span>
                    </button>
                </h3>
                ${open ? items.map((item) => item.button).join('') : ''}
            </section>`);
        }
        // 切换任务下拉同样用 od-dropdown：原生 select 的展开菜单由系统绘制，跨平台观感差异大
        const picker = `<div class="taskselector flex min-w-0 flex-1 items-center gap-3 text-(--quiet)" ${selected ? '' : 'hidden'}>
                <label class="@max-[541px]:sr-only" for="chosen-task">${escapeHtml(t('center.switch'))}</label>
                ${renderDropdownSelect({
                    id: 'chosen-task',
                    label: t('center.switch'),
                    value: selected?.id ?? '',
                    options,
                    compact: true,
                    matchTriggerWidth: false,
                    style: 'flex:1 1 0%; min-width:0; max-width:285px; width:auto'
                })}
            </div>`;
        return { picker, options, rows: `<div class="grid grid-cols-1">${sections.join('')}</div>` };
    }

    /** 阅读态只按最新模板替换上方栏头与配置区（内容没变时不动 DOM），不重建下方 .reader/task-view。 */
    private syncPlanOverview(content: HTMLElement, source: ExecutionSource, activeRun: Run) {
        const holder = document.createElement('div');
        holder.innerHTML = this.renderPlan(source, activeRun);
        const nextHeader = holder.querySelector('.detailhead');
        const currentHeader = content.querySelector('.detailhead');
        if (nextHeader && currentHeader && nextHeader.outerHTML !== currentHeader.outerHTML) {
            currentHeader.replaceWith(nextHeader);
        }
        const nextBody = holder.querySelector('.detailbody');
        const currentBody = content.querySelector('.detailbody');
        if (nextBody && currentBody && nextBody.outerHTML !== currentBody.outerHTML) {
            currentBody.replaceWith(nextBody);
        }
    }

    private renderPlan(source: ExecutionSource, activeRun?: Run) {
        const { todo } = source;
        const t = this._t;
        const label = (key: string) => escapeHtml(t('center.' + key));
        const title = escapeHtml(source.title);
        // 下方「执行历史」区域承载执行列表或单条执行详情；上方栏头与任务配置始终保留，天然避开窗口拖拽区。
        const lower = activeRun
            ? `<section class="reader relative isolate flex min-h-0 flex-1 flex-col pb-4" data-current-run="${escapeHtml(activeRun.id)}">
                <div class="turnbar flex flex-none flex-wrap items-center justify-end min-h-10 gap-x-2 py-1 mx-(--inset) border-b border-(--rule)">${this.turnButtons(activeRun)}</div>
                <div class="thread-area relative flex min-h-0 flex-1 flex-col"></div></section>`
            : `<div class="history-scroll scroll min-h-0 flex-1 px-(--inset) pb-4">${this.history(source)}</div>`;
        const panel = (actions: string, config = '') => `<section class="detailpane flex min-h-0 flex-1 flex-col">
            <header class="detailhead flex-none gap-3.5 @max-[651px]:gap-[9px] z-2 flex items-center justify-between bg-(--paper) px-(--inset) border-b border-(--rule)">
                <h2 class="min-w-0 truncate" id="detailtitle" title="${title}">${title}</h2>${actions}
            </header>
            ${config ? `<div class="detailbody flex flex-none flex-col px-(--inset) pt-2">${config}</div>` : ''}
            <div class="history-region flex min-h-0 flex-1 flex-col">${lower}</div></section>`;
        if (!todo)
            return panel(
                '',
                `<aside class="flex items-center gap-3.5 bg-(--linen) border border-(--rule) rounded-xl px-4 py-3.5 mb-2">
                    <span class="grid place-items-center flex-none size-10 rounded-xl bg-(--accent-tint) text-(--accent) text-[21px] @max-[446px]:hidden">${icon('folder')}</span>
                    <div><strong class="font-semibold text-(--text)">${label('legacyTitle')}</strong>
                    <p class="mt-0.5 text-(--quiet)">${label('legacyBody')}</p></div>
                </aside>`
            );
        const enabled = todo.enabled !== false;
        const locked = todo.id === 'memory-review';
        const schedule = this.schedule(todo);
        const defaultSpace = (!todo.workspace || todo.workspace.type === 'default') && this.cardDefaults?.workspace;
        const defaultModel = !todo.model && this.cardDefaults?.model;
        const space = defaultSpace || getWorkspaceDisplayName(todo.workspace, t);
        const model = defaultModel || this._getModelLabel(todo.model || '');
        const tag = this.appText('config.model.option.default');
        const suffix = this._locale?.startsWith('zh') ? `（${tag}）` : `\u00a0(${tag})`;
        const paused = t('center.disabledHint');
        const deleteTask = escapeHtml(this.appText('renderer.sidebar.deleteTask'));
        const layout =
            'grid grid-cols-3 gap-x-6 gap-y-3 px-4 @max-[711px]:gap-x-4 @max-[711px]:gap-y-3 @max-[711px]:px-3.5 @max-[421px]:px-3';
        const keyline = 'keyline flex items-center gap-1.5 text-(--quiet) fs-md leading-normal flex-none';
        const field = (key: string, glyph: string, name: string, value: string, note = '') => {
            const text = escapeHtml(value);
            const style =
                key === 'event' || key === 'time' ? 'text-balance fs-base font-semibold tabular-nums' : 'truncate';
            const inherited = (key === 'space' && defaultSpace) || (key === 'model' && defaultModel);
            const cronHtml = key === 'time' ? renderAdvancedCron(todo.trigger) : '';
            const valueHtml = `<span class="value ${style}" title="${text}">${text}${cronHtml ? ` - ${cronHtml}` : ''}</span>`;
            return `<div class="field flex min-w-0 gap-[9px] @max-[711px]:gap-1.5" data-field="${key}">
                <span class="${keyline}">${icon(glyph)}${escapeHtml(t(name))}</span>
                ${inherited ? `<span class="flex flex-1 min-w-0 items-center">${valueHtml}<small class="shrink-0 max-w-[75%]! truncate fs-sm text-(--quiet)" title="${escapeHtml(tag)}">${escapeHtml(suffix)}</small></span>` : valueHtml}
                ${
                    note
                        ? `<small class="grid max-w-full fs-sm tabular-nums text-(--quiet)">
                    <span id="tm-detail-next-run">${escapeHtml(enabled ? note : paused)}</span>
                    <span class="invisible" aria-hidden="true">${escapeHtml(enabled ? paused : note)}</span>
                </small>`
                        : ''
                }</div>`;
        };
        const actions = locked
            ? `<small>${label('readOnly')}</small>`
            : `<div class="task-actions flex flex-none items-center gap-2.5 @max-[651px]:gap-[5px] @max-[356px]:gap-0.5">
            <button id="tm-task-switch" class="task-switch group text-(--quiet) gap-[7px] @max-[356px]:gap-1 @max-[311px]:gap-0 @max-[311px]:text-[0px]" role="switch" aria-checked="${enabled}" data-action="toggle"><span class="toggle relative h-4 w-7 flex-none rounded-full"><i class="absolute top-0.5 left-0.5 size-3 rounded-full bg-white group-aria-checked:translate-x-3 shadow-[0_1px_3px_#0002] transition-transform"></i></span>${label(enabled ? 'enabled' : 'disabled')}</button>
            <button class="detail-action drop-task @max-[441px]:w-[30px]" data-action="delete" title="${deleteTask}">${icon('trash')}<span class="@max-[441px]:hidden">${deleteTask}</span></button></div>`;
        return panel(
            actions,
            `<section class="configarea mb-2">
            <div class="sectionbar flex items-center justify-between gap-2 min-h-[28px] mb-1.5"><h2><button data-action="fold" class="configtoggle p-0 gap-[7px] [&_.ico]:text-(--quiet)" aria-expanded="${!this.folded}">${label('config')}${icon(this.folded ? 'right' : 'down')}</button></h2>
            ${this.folded ? `<span class="muted @max-[421px]:hidden flex-1 truncate ml-1.5 fs-md text-(--muted)">${escapeHtml(schedule + ' · ' + space + (defaultSpace ? suffix : ''))}</span>` : ''}
            ${locked ? '' : `<button data-action="edit" class="detail-action">${icon('pen')}${escapeHtml(t('renderer.todo.edit.editTitle'))}</button>`}</div>
            ${
                this.folded
                    ? ''
                    : `<div class="config rounded-xl"><div class="instructions ${layout} @max-[520px]:gap-3 py-2.5 [&_.keyline]:font-medium @max-[520px]:flex @max-[520px]:flex-col">
                <div class="prompt min-w-0 @min-[651px]:col-span-2"><div class="${keyline}">${icon('prompt-lines')}${escapeHtml(t('renderer.todo.edit.labelContent'))}
                <button class="link ml-auto border-0 py-0" data-action="more" hidden>${label(this.expanded ? 'less' : 'full')}</button></div>
                <p class="whitespace-pre-wrap leading-[1.8] mt-1 @max-[651px]:mt-1 ${this.expanded ? 'full' : 'line-clamp-2 @min-[520px]:leading-normal @max-[520px]:line-clamp-1'}">${escapeHtml(todo.content)}</p></div>
                ${field(todo.trigger?.type === 'event' ? 'event' : 'time', 'plan-clock', 'center.schedule', schedule, this._nextRunHint(todo))}</div>
                <div class="attrs ${layout} py-2 bg-(--paper) border-t border-(--rule) rounded-b-[11px]">${field('space', 'folder', 'renderer.todo.edit.labelWorkspace', space)}${field('model', 'cube', 'renderer.todo.edit.labelModel', model)}${field('delivery', 'paper-plane', 'renderer.todo.edit.labelDeliver', todo.deliver?.recipientId || t('center.local'))}</div></div>`
            }
            </section>`
        );
    }

    private history(source?: ExecutionSource) {
        if (!source || this.historyError)
            return `<div class="empty">${escapeHtml(this._t('run.historyUnavailable'))}<button data-action="retry">${escapeHtml(this._t('renderer.todo.edit.retry'))}</button></div>`;
        return this.list.render(source, this._t, this.appText, this.executing.has(source.id));
    }

    private bindHistory() {
        this.layoutObserver?.disconnect();
        this.pageObserver?.disconnect();
        const page = this.querySelector<HTMLElement>('#page')!;
        page.onchange = null;
        const list = this.list;
        const all = page.querySelector<HTMLInputElement>('#batch-select');
        const bar = page.querySelector<HTMLElement>('.history-head');
        const scrollBox = page.querySelector<HTMLElement>('.history-scroll');
        const prompt = page.querySelector<HTMLElement>('.prompt p');
        const more = page.querySelector<HTMLButtonElement>('[data-action=more]');
        const updatePreview = () => {
            if (prompt && more) more.hidden = !this.expanded && prompt.scrollHeight <= prompt.clientHeight + 1;
        };
        updatePreview();
        if (bar) page.style.setProperty('--tools-height', bar.offsetHeight + 'px');
        if (typeof ResizeObserver !== 'undefined' && (bar || prompt)) {
            this.layoutObserver = new ResizeObserver(() => {
                updatePreview();
                // 工具栏常驻吸顶于列表滚动容器顶部，只需同步 scroll-margin-top 偏移
                if (bar) page.style.setProperty('--tools-height', bar.offsetHeight + 'px');
            });
            for (const el of [page, bar, prompt]) if (el) this.layoutObserver.observe(el);
        }
        // 上方配置的预览测量与尺寸监听在阅读态同样需要；以下仅为历史列表专属绑定
        if (this.reading) return;
        // 时间列宽按当前 locale 实测（含 3px 余量），与侧边栏时间列同一口径；
        // 量不出来时保留上一次写入的宽度，交给 CSS 的 91px 兜底
        const stampWidth = measureRunStampWidth(page, this._t);
        if (stampWidth > 0) page.style.setProperty('--tm-run-stamp-width', `${stampWidth}px`);
        // 筛选下拉是 od-dropdown（自绘面板），每次重渲染后都要重新绑定展开交互
        bindDropdownSelects(page);
        if (all) all.indeterminate = !!list.selected?.size && list.selected.size < list.matches.length;
        const end = page.querySelector('.history-end');
        if (end && typeof IntersectionObserver !== 'undefined') {
            this.pageObserver = new IntersectionObserver(
                (entries) => {
                    if (end.isConnected && entries.some((e) => e.isIntersecting)) {
                        list.limit += 60;
                        this.render();
                    }
                },
                { root: scrollBox ?? page, rootMargin: '200px' }
            );
            this.pageObserver.observe(end);
        }
        page.onchange = (event) => {
            const input = event.target as HTMLInputElement;
            const { check, filter } = input.dataset;
            if (input === all) list.selected = new Set(input.checked ? list.matches.map((r) => r.id) : []);
            else if (check) list.toggle(check);
            else if (filter) {
                // 筛选下拉是 od-dropdown（button 触发器），选中值写在 value 属性上：
                // jsdom 的 button.value 不反射该属性，取属性对两边都成立
                const value = input instanceof HTMLSelectElement ? input.value : (input.getAttribute('value') ?? '');
                list.filter[filter] = input.type === 'checkbox' ? (input.checked ? 'yes' : '') : value;
                if (filter === 'period') {
                    delete list.filter.from;
                    delete list.filter.until;
                }
                list.limit = 60;
                list.anchor = undefined;
            } else return;
            this.render(false, input.id);
        };
        page.querySelectorAll<HTMLElement>('.recordbtn').forEach((button) => {
            let timer: number;
            const hide = () => {
                window.clearTimeout(timer);
                page.querySelector('.fullsummary')?.remove();
            };
            const preview = () => {
                hide();
                const text = button.querySelector<HTMLElement>('.recsummary')!;
                if (
                    !text ||
                    !button.isConnected ||
                    (text.scrollWidth <= text.clientWidth && text.scrollHeight <= text.clientHeight)
                )
                    return;
                const box = text.getBoundingClientRect();
                const tip = document.createElement('div');
                tip.className =
                    'fullsummary fixed z-6 pointer-events-none rounded-[10px] bg-(--paper) text-(--text) whitespace-pre-wrap leading-[1.75]';
                tip.textContent = text.textContent;
                page.append(tip);
                tip.style.left = Math.max(8, Math.min(box.left, innerWidth - tip.offsetWidth - 10)) + 'px';
                tip.style.top =
                    (box.bottom + tip.offsetHeight + 10 < innerHeight
                        ? box.bottom + 6
                        : Math.max(8, box.top - tip.offsetHeight - 6)) + 'px';
            };
            button.onmouseenter = () => (timer = window.setTimeout(preview, 420));
            button.onfocus = () => {
                if (button.matches(':focus-visible')) preview();
            };
            button.onmouseleave = button.onblur = hide;
        });
    }

    private async handleHistory(action: string, button: HTMLButtonElement, todo?: GlobalTodo) {
        const list = this.list;
        const id = button.dataset.run;
        const call = (method: string, ...args: unknown[]) => window.applicationAPI.callMainWorld(method, ...args);
        switch (action) {
            case 'filters':
                // 筛选与批量互斥：批量态点筛选直接切到筛选（关批量、开筛选）；
                // 普通态再次点击取消筛选
                if (list.selected) {
                    list.selected = undefined;
                    list.showFilters = true;
                } else {
                    list.showFilters = !list.showFilters;
                }
                break;
            case 'reset':
                list.filter = {};
                list.anchor = undefined;
                break;
            case 'batch':
                // 批量与筛选互斥：批量态再次点击「批量操作」取消批量；进入批量时退出筛选
                if (list.selected) {
                    list.selected = undefined;
                } else {
                    list.selected = new Set();
                    list.showFilters = false;
                }
                break;
            case 'done':
                list.selected = undefined;
                break;
            case 'open':
                if (!id) return;
                if (!list.selected) return this.openRun(id);
                list.toggle(id);
                break;
            case 'read': {
                const targets = list.selectedRuns
                    .filter((r) => r.unread)
                    .map(({ id, automationId }) => ({ id, automationId }));
                const changed = await call('setScheduledRead', targets, true);
                if (list !== this.list) return;
                list.selected = undefined;
                this.feedback('readCount', { count: changed.length });
                return this.loadData(true);
            }
            case 'remove':
                return this.removeRuns(id ? list.matches.filter((r) => r.id === id) : list.selectedRuns, !!id);
            case 'retry':
                return this.loadData();
            case 'start':
                if (!todo || this.executing.has(todo.id)) return;
                this.executing.add(todo.id);
                button.disabled = true;
                try {
                    list.latest = await call('triggerGlobalTodoNowFromUI', todo.id);
                } finally {
                    this.executing.delete(todo.id);
                    await this.loadData(true);
                }
                if (list === this.list) this.revealLatest();
                return;
            case 'reveal':
                list.filter = {};
                this.render();
                return this.revealLatest();
            case 'stop': {
                const run = this.runs.find((r) => r.id === id);
                if (run?.taskId && isRunBusy(run)) await window.taskManagerAPI.stopTask(run.taskId);
                return;
            }
            default:
                return;
        }
        // 焦点落在切换后仍存在的元素上：进入批量 → 全选框；退出批量 → 批量操作按钮（批量条已消失）
        this.render(
            false,
            action === 'batch'
                ? list.selected
                    ? 'batch-select'
                    : 'batch-start'
                : action === 'done'
                  ? 'batch-start'
                  : button.id
        );
    }

    private revealLatest() {
        const latest = this.runs.find((r) => r.triggerId === this.list.latest);
        if (latest) document.getElementById('run-' + latest.id)?.scrollIntoView?.({ block: 'nearest' });
    }

    private clearDeletedRuns({ deleted = [], taskIds = [] }: { deleted?: string[]; taskIds?: string[] }) {
        for (const id of deleted) {
            retireRunDraft(id);
            this.positions.delete(id);
        }
        taskIds.forEach(clearTaskInput);
    }

    private async removeRuns(chosen: Run[], single: boolean) {
        if (this.confirmingDelete) return;
        this.confirmingDelete = true;
        const list = this.list;
        const t = this._t;
        try {
            const targets = chosen.filter((r) => !isRunBusy(r)).map(({ id, automationId }) => ({ id, automationId }));
            const plan = await window.applicationAPI.callMainWorld('prepareScheduledRunDeletion', targets);
            if (list !== this.list) return;
            const count = plan.targets.length;
            if (!count) return this.feedback('protected');
            const message = single
                ? t('center.confirmOne')
                : t('center.confirmMany', { count, skipped: chosen.length - count });
            const confirmed = await showConfirmModal({
                variant: 'danger',
                title: t(single ? 'center.removeOne' : 'center.remove'),
                message: escapeHtml(message),
                confirmText: t('center.remove'),
                cancelText: t('renderer.todo.common.cancel'),
                mountTarget: document.body
            });
            if (!confirmed || list !== this.list) return;
            const result = await window.applicationAPI.callMainWorld('deleteScheduledRuns', plan.targets);
            this.clearDeletedRuns(result);
            const deleted = result.deleted.length;
            list.selected = undefined;
            this.feedback('removeCount', { count: deleted, skipped: chosen.length - deleted });
            await this.loadData(true);
        } finally {
            this.confirmingDelete = false;
        }
    }

    private savePosition() {
        const history = this.querySelector('#taskview-chat-history');
        if (this.reading && history && history.childElementCount)
            this.positions.set(this.reading.id, history.scrollTop);
    }

    private openRun(id: string, fromNotification = false) {
        if (!this.runs.some((r) => r.id === id)) return;
        this.savePosition();
        const previousRunId = this.reading?.id;
        const { ids, scroll } = this.reading ?? {
            ids: this.list.matches.map((r) => r.id),
            scroll: fromNotification ? undefined : (this.querySelector<HTMLElement>('.history-scroll')?.scrollTop ?? 0)
        };
        this.reading = { id, ids, scroll };
        if (previousRunId !== id) this.historyTransition = 'enter';
        this.render();
        this.querySelector<HTMLElement>('#return-to-results')?.focus({ preventScroll: true });
    }

    private leaveRun() {
        if (!this.reading) return;
        this.savePosition();
        const { id, scroll } = this.reading;
        this.reading = undefined;
        this.list.anchor = id;
        this.historyTransition = 'back';
        this.render();
        const page = this.querySelector<HTMLElement>('#page')!;
        const scroller = this.querySelector<HTMLElement>('.history-scroll') ?? page;
        const row = page.querySelector<HTMLElement>('.record.anchored .recordbtn');
        if (scroll === undefined) row?.scrollIntoView?.({ block: 'nearest' });
        else scroller.scrollTop = scroll;
        if (!row && this.list.filter.unread) this.feedback('alreadyRead');
        (row ?? page.querySelector<HTMLElement>('[data-action=filters]'))?.focus({ preventScroll: true });
    }

    private playHistoryTransition(kind: 'enter' | 'back') {
        const el =
            kind === 'enter'
                ? this.querySelector<HTMLElement>('.reader')
                : this.querySelector<HTMLElement>('.history-region .history');
        if (!el) return;
        const cls = kind === 'enter' ? 'tm-enter-reader' : 'tm-back-history';
        el.classList.add(cls);
        el.addEventListener('animationend', () => el.classList.remove(cls), { once: true });
    }

    private turnButtons(run: Run) {
        const ids = this.reading!.ids;
        const index = ids.indexOf(run.id);
        const step = (action: string, key: string, glyph: string, disabled: boolean) => {
            const label = escapeHtml(this._t('center.' + key));
            return `<button class="min-h-[30px] gap-1 py-0 px-[10px] fs-md text-(--muted) @max-[651px]:px-1" data-action="${action}" ${disabled ? 'disabled' : ''}>${icon(glyph)}${label}</button>`;
        };
        const date = new Date(run.triggeredAt);
        const triggered = this._t('center.triggeredAt', { time: formatDate(date, this._t) });
        const header = `<button id="return-to-results" class="return pl-1 pr-1.5 -ml-[5px] mr-auto" data-action="back">${icon('back')}${escapeHtml(this._t('center.runHistory'))}</button>
            <time class="fs-md text-(--quiet) tabular-nums" datetime="${date.toISOString()}" title="${escapeHtml(date.toLocaleString())}" aria-live="polite">${escapeHtml(triggered)}</time>`;
        if (ids.length < 2) return header;
        return `${header}<div class="turn-options -mr-1 flex flex-wrap items-center justify-end gap-px @max-[446px]:w-full">
            ${step('prev', 'previous', 'up', index === 0)}
            ${step('next', 'nextRun', 'down', index === ids.length - 1)}</div>`;
    }

    // 首屏和执行完成可能先后到达。每次打开只标读一次，避免刷新覆盖用户的撤销。
    private markDisplayed(run: Run) {
        if (!this.isConnected || this.reading?.id !== run.id || this.reading.readState === 'seen') return;
        const pending = isRunBusy(run) || document.hidden || window.frameElement?.checkVisibility() === false;
        this.reading.readState = pending ? 'pending' : 'seen';
        if (pending || !run.unread) return;
        run.unread = false;
        void window.applicationAPI
            .callMainWorld('setScheduledRead', [{ id: run.id, automationId: run.automationId }], true)
            .catch(() => {
                run.unread = true;
                this.feedback('failed');
            });
    }

    private mountConversation(run: Run) {
        const host = this.querySelector<HTMLElement>('.thread-area')!;
        const unavailable = () => {
            host.innerHTML = `<div class="empty"><h2>${escapeHtml(run.summary || (isRunBusy(run) ? this.appText('renderer.sidebar.running') : this._t('center.unavailable')))}</h2>
                ${run.summary ? escapeHtml(this._t('center.unavailable')) : ''}</div>`;
        };
        if (!run.taskId || this.unavailable.has(run.id)) {
            unavailable();
            if (!isRunBusy(run)) this.markDisplayed(run);
            return;
        }
        // 同一对话的旧键一起处理，避免发出草稿后切到另一期又恢复更早的内容。
        for (const other of this.runs) if (other.taskId === run.taskId) retireRunDraft(other.id, run.taskId);
        const view = document.createElement('task-view') as HTMLElement & {
            setAutoScrollingToBottom(value: boolean): void;
        };
        Object.assign(view, conversationOptions(run));
        view.setAttribute('task_id', run.taskId);
        view.setAttribute('embedded', '');
        view.className = 'automation-conversation block w-full h-full';
        view.addEventListener(
            'task-view-content-ready',
            (event) => {
                if (!view.isConnected || this.reading?.id !== run.id) return;
                if (!(event as CustomEvent).detail?.loaded) {
                    unavailable();
                    return;
                }
                const current = this.runs.find((r) => r.id === run.id);
                if (current) this.markDisplayed(current);
                const history = view.querySelector<HTMLElement>('#taskview-chat-history')!;
                view.setAutoScrollingToBottom(false);
                requestAnimationFrame(() => {
                    if (!view.isConnected) return;
                    const first = history.querySelector<HTMLElement>(
                        '[data-completed-process-toggle], [data-process-toggle], .od-assistant-msg-container .markdown-body'
                    );
                    const offset = first
                        ? first.getBoundingClientRect().top -
                          history.getBoundingClientRect().top +
                          history.scrollTop -
                          9
                        : 0;
                    history.scrollTop = this.positions.get(run.id) ?? Math.max(0, offset);
                });
            },
            { once: true }
        );
        host.replaceChildren(view);
    }

    private renderEditor(body: string, submit: string, title?: string) {
        const cancel = escapeHtml(this._t('renderer.todo.common.cancel'));
        const choosing = this.creationBack != null;
        // 创建流程里标题栏跟着入口走（手动创建自动化任务），左上角是返回按钮；
        // 直接编辑已有任务时仍是编辑页自己的标题（title）与应用图标。
        const source = choosing ? this._creationSourceText() : undefined;
        this.updateEditorHeader(source?.title ?? title ?? '', source?.hint ?? '', choosing);
        this.querySelector('#tm-detail-scroll')!.innerHTML = body;
        this.querySelector('#tm-detail-footer')!.innerHTML =
            submit &&
            `<button class="${BUTTON}" id="tm-edit-cancel" data-action="close-editor">${cancel}</button>${submit}`;
        this.bindEditorClose();
        // 从选择界面进入子界面才滑动；直接编辑已有任务时弹窗才刚打开，不做横向动画
        this.setEditorPane(true, choosing);
        this._observeEditorPanes();
    }

    /** 子界面标题栏文案：入口名 + 「自动化任务」，副标题沿用该入口卡片的说明。 */
    private _creationSourceText(): { title: string; hint: string } {
        const source = this.creationSource ?? 'manual';
        const hints = {
            quick: 'renderer.todo.quickAddPromptText',
            templates: 'renderer.todo.templatesTitle',
            manual: 'center.manualHint'
        };
        return { title: this._t(`center.createTitle.${source}`), hint: this._t(hints[source]) };
    }

    /**
     * 标题栏：左侧在选择界面与编辑页显示应用图标，在创建子界面换成返回按钮；
     * 标题与副标题跟随当前界面。
     */
    private updateEditorHeader(title: string, hint: string, back = false): void {
        const close = this.querySelector<HTMLElement>('#tm-right [data-action="close-editor"]')!;
        const cancel = this._t('renderer.todo.common.cancel');
        close.title = cancel;
        close.setAttribute('aria-label', cancel);
        const label = escapeHtml(this._t('center.back'));
        this.querySelector('#tm-panel-lead')!.innerHTML = back
            ? `<button id="tm-back" class="grid place-items-center size-9 rounded-xl text-(--tm-text-secondary) hover:bg-(--tm-surface-hover)" aria-label="${label}" title="${label}">${icon('back')}</button>`
            : `<span class="tm-editor-badge grid place-items-center size-9 rounded-xl" aria-hidden="true">${icon('automation')}</span>`;
        this.querySelector('#tm-back')?.addEventListener('click', () => this.closeEditor(true));
        this.querySelector('#tm-panel-title')!.textContent = title;
        this.querySelector('#tm-panel-hint')!.textContent = hint;
    }

    /** 选择界面与子界面的关闭按钮各自渲染，统一关闭整个弹窗。 */
    private bindEditorClose(): void {
        for (const button of this.querySelectorAll<HTMLElement>('[data-action="close-editor"]'))
            button.onclick = () => this.closeEditor();
    }

    /**
     * 在滑轨两块面板间切换：选择界面在左、子界面在右，整条滑轨平移一屏。
     * animate=false 用于弹窗首次打开或关闭时直接定位，不播滑动动画。
     */
    private setEditorPane(detail: boolean, animate = true): void {
        const track = this.querySelector<HTMLElement>('.tm-slide-track');
        if (!track) return;
        if (track.classList.contains('is-detail') === detail) {
            this.syncEditorHeight();
            return;
        }
        if (animate) {
            track.classList.toggle('is-detail', detail);
        } else {
            track.style.transition = 'none';
            track.classList.toggle('is-detail', detail);
            // 强制一次布局，让取消过渡只作用于本次定位，之后仍可正常滑动
            void track.offsetWidth;
            track.style.transition = '';
        }
        this.syncEditorHeight();
        // 滑回选择界面后清掉子界面残留内容，避免隐藏面板里留着上一屏的表单
        if (!detail && animate) {
            clearTimeout(this._slideClearTimer);
            this._slideClearTimer = setTimeout(() => {
                if (!track.classList.contains('is-detail')) {
                    this.querySelector('#tm-detail-scroll')?.replaceChildren();
                    this.querySelector('#tm-detail-footer')?.replaceChildren();
                    this.syncEditorHeight();
                }
            }, SLIDE_DURATION_MS);
        }
    }

    /**
     * 把 viewport 高度锁定到当前面板的高度：选择界面与子界面高度不同，
     * 若不显式设置像素高度，切换时弹窗高度会瞬间跳变。
     * 只能改面板的 max-height 来量自然高度：先把 viewport 写成 auto 再写回像素值时，
     * auto 与 px 之间不可插值，浏览器会跳过 height 过渡，弹窗高度就又瞬跳了。
     * 这里全程保持 viewport 的 height 是像素值，量完立刻写回同一任务内，不会绘制中间态。
     */
    private syncEditorHeight(): void {
        const viewport = this.querySelector<HTMLElement>('.tm-slide-viewport');
        const track = this.querySelector<HTMLElement>('.tm-slide-track');
        if (!viewport || !track) return;
        const detail = track.classList.contains('is-detail');
        const pane = this.querySelector<HTMLElement>(detail ? '.tm-slide-pane-detail' : '.tm-slide-pane-home');
        if (!pane) return;
        const clamped = pane.style.maxHeight;
        pane.style.maxHeight = 'none';
        const height = pane.offsetHeight;
        pane.style.maxHeight = clamped;
        viewport.style.height = height > 0 ? `${height}px` : '';
    }

    /** 面板高度会随内容变化（快捷创建里挂载 task-view、文本域拖高等），跟随同步 viewport。 */
    private _observeEditorPanes(): void {
        this._editorObserver?.disconnect();
        const ResizeObserverImpl = (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
        if (!ResizeObserverImpl) return;
        const observer = new ResizeObserverImpl(() => this.syncEditorHeight());
        for (const pane of this.querySelectorAll<HTMLElement>('.tm-slide-pane')) observer.observe(pane);
        this._editorObserver = observer;
    }

    private async _enterEditModeFromTemplate(tpl: TodoTemplate) {
        // 构造一个预填充的伪 todo 用于初始化表单，但 _saveEdit 传入 null 表示创建
        const prefilledTodo: GlobalTodo = {
            id: '__tpl__',
            title: this._t(`template.${tpl.id}.title`),
            content: this._t(`template.${tpl.id}.content`),
            priority: 'medium',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        };

        if (tpl.triggerType === 'cron' && tpl.cronExpression) {
            prefilledTodo.trigger = { type: 'cron', cronExpression: tpl.cronExpression, timezone: getSystemTimezone() };
        } else if (tpl.triggerType === 'cron' && tpl.defaultCronMode) {
            const localH = tpl.defaultLocalHour ?? 9;
            const localM = tpl.defaultLocalMinute ?? 0;
            const dows = tpl.defaultDows ?? [];
            const dom = '1';
            const cronExpr = buildCronFromUI(tpl.defaultCronMode, localH, localM, dows, dom, '*');
            prefilledTodo.trigger = {
                type: 'cron',
                cronExpression: cronExpr,
                // 固定时间模板可映射为结构化规则：预填 recurrence 让新建落在可视化周期 tab，
                // 保存后任务直接以新形态存储，而不是裸表达式。
                recurrence: parseLegacyCronRecurrence(cronExpr),
                timezone: getSystemTimezone()
            };
        } else if (tpl.triggerType === 'event') {
            prefilledTodo.trigger = {
                type: 'event',
                bundleName: tpl.defaultBundleName || '',
                eventName: tpl.defaultEventName || ''
            };
        } else if (tpl.triggerType === 'scheduled') {
            const now = new Date();
            now.setHours(now.getHours() + 1, 0, 0, 0);
            prefilledTodo.trigger = { type: 'scheduled', triggerAt: now.toISOString(), timezone: getSystemTimezone() };
        }

        // 使用预填充的 todo 来填充表单字段，但标记为新增模式
        await this._enterEditMode(prefilledTodo, tpl.triggerType);
    }

    private disposeEditor() {
        this._contentResizeCleanup?.();
        this._timeSchedulePicker?.destroy();
        this._modelPickerCleanup?.();
        this._editorObserver?.disconnect();
        this._editorObserver = undefined;
        clearTimeout(this._slideClearTimer);
    }

    /** 与计划使用相同时区。未指定时区的旧 cron 仍按 UTC 调度、按本地时间显示。 */
    private _nextRunHint(todo: GlobalTodo): string {
        const trigger = todo.trigger;
        if (!trigger) return '';
        if (trigger.type === 'event') return this._t('center.wait');
        const timezone = trigger.timezone ?? 'UTC';
        try {
            let next: Date | null | undefined;
            if (trigger.type === 'scheduled') {
                if (todo.last_triggered_at) return this._t('renderer.todo.frequency.nextRunNone');
                next = new Date(trigger.triggerAt);
                if (next.getTime() <= Date.now()) return this._t('center.waitingToRun');
            } else if (trigger.recurrence) {
                next = getNextTodoRecurrenceRuns(trigger.recurrence, timezone, 1)[0];
            } else if (trigger.cronExpression) {
                next = this._getNextCronRun(trigger.cronExpression, timezone);
            }
            if (next && Number.isFinite(next.getTime()))
                return this._t('center.next', { time: formatTriggerTime(next, trigger.timezone, this._t) });
        } catch {
            // 旧计划可能含有无法解析的 Cron 或时区。
        }
        return this._t('center.nextUnavailable');
    }

    private _getNextCronRun(expression: string, timezone: string): Date | null {
        const job = new Cron(expression, { timezone });
        const next = job.nextRun();
        job.stop();
        return next;
    }

    private async _enterEditMode(todo: GlobalTodo | null, addType?: TriggerType) {
        const action = (this.action = {});
        this.disposeEditor();
        const isTemplatePreFill = todo?.id === '__tpl__';
        this.setEditing(true);

        const [recentWorkspaces, defaultWorkspace] = await Promise.all([
            this._loadRecentWorkspaces(),
            window.workspaceAPI?.getEffectiveWorkspace?.().catch(() => null),
            (this._eventsReady ??= this._fetchAllEvents()),
            this._loadChatModels()
        ]);
        if (action !== this.action) return;
        const t = this._t;
        const isNew = !todo || isTemplatePreFill;
        const { title = '', content = '' } = todo ?? {};
        const isEnabled = todo?.enabled !== false;
        const requestedType = todo?.trigger?.type || addType || 'scheduled';
        const triggerType = requestedType === 'event' ? 'event' : 'scheduled';
        const schedule = todo?.trigger?.type === 'event' ? undefined : todo?.trigger;
        const isLegacyUtc = schedule?.type === 'cron' && schedule.timezone === undefined;
        const isRawCron = schedule?.type === 'cron' && schedule.recurrence === undefined;
        this._initialTimePeriod = requestedType === 'cron' ? 'daily' : 'once';
        // 原始 Cron 按保存的时区编辑，未存时区时沿用 UTC，不转换表达式。
        // 结构化规则仅换算展示，无法等价表达的日期跨月或间隔规则继续使用 UTC 编辑。
        this._editTimezone = schedule?.timezone || (isRawCron ? 'UTC' : getSystemTimezone());
        if (isLegacyUtc && !getLegacyRecurrenceInTimezone(schedule, this._editTimezone)) this._editTimezone = 'UTC';
        const workspaceOptions = this._getWorkspaceOptions(todo?.workspace, recentWorkspaces, defaultWorkspace);

        this.renderEditor(
            `
        <div class="tm-detail-body p-5 max-[501px]:p-[15px] tm-fields grid grid-cols-2 gap-x-3 gap-y-[15px]">
            ${isNew ? '' : `<p class="tm-note fs-md text-(--tm-text-muted) p-2.5 bg-(--tm-surface-muted) rounded-lg">${escapeHtml(t('center.onlyFuture'))}</p>`}
            <div class="tm-edit-field">
                <label class="tm-edit-label">${escapeHtml(t('renderer.todo.edit.labelTitle'))}</label>
                <input class="tm-edit-input" id="tm-edit-title" value="${escapeHtml(title)}" placeholder="${escapeHtml(t('renderer.todo.edit.placeholderTitle'))}" />
            </div>
            <div class="tm-edit-field">
                <label class="tm-edit-label">${escapeHtml(t('renderer.todo.edit.labelContent'))}</label>
                <textarea class="tm-edit-textarea" id="tm-edit-content" rows="1" placeholder="${escapeHtml(t('renderer.todo.edit.placeholderContent'))}">${escapeHtml(content)}</textarea>
            </div>
            <div id="tm-edit-error" class="tm-edit-error" role="alert" hidden></div>
            <div id="tm-trigger-fields"></div>
            <details class="tm-schedule-options [&_summary]:cursor-pointer open:[&_summary]:mb-3 fs-md text-(--tm-text-secondary)" ${triggerType === 'event' || isLegacyUtc ? 'open' : ''}>
                <summary>${escapeHtml(t('renderer.todo.edit.labelTriggerType'))} · ${escapeHtml(t('renderer.todo.timezone.label'))}</summary>
                <div class="tm-fields grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-3 gap-y-2">
            <div class="tm-edit-field">
                <label class="tm-edit-label">${escapeHtml(t('renderer.todo.edit.labelTriggerType'))}</label>
                ${renderDropdownSelect({
                    id: 'tm-edit-trigger-type',
                    label: t('renderer.todo.edit.labelTriggerType'),
                    value: triggerType,
                    options: [
                        { value: 'scheduled', label: t('renderer.todo.edit.triggerType.scheduled') },
                        { value: 'event', label: t('renderer.todo.edit.triggerType.event') }
                    ]
                })}
            </div>
            <div class="tm-edit-field" id="tm-edit-timezone-field"${triggerType === 'event' ? ' hidden' : ''}>
                <label class="tm-edit-label" id="tm-edit-timezone-label" for="tm-edit-timezone">${escapeHtml(t('renderer.todo.timezone.label'))}</label>
                ${renderDropdownSelect({
                    id: 'tm-edit-timezone',
                    labelId: 'tm-edit-timezone-label',
                    value: this._editTimezone,
                    options: this._getTimezoneOptions()
                })}
            </div>
            <div class="tm-model-effort-note">${escapeHtml(t(isLegacyUtc && !isRawCron ? 'renderer.todo.timezone.legacyHint' : 'renderer.todo.timezone.hint'))}</div>
                </div>
            </details>
            <div class="tm-edit-field flex items-center gap-2">
                <label class="tm-edit-label mb-0!" for="tm-edit-enabled">${escapeHtml(t('renderer.todo.edit.labelStatus'))}</label>
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                    <input type="checkbox" id="tm-edit-enabled" ${isEnabled ? 'checked' : ''} style="width:16px;height:16px;accent-color:var(--tm-accent);" />
                    <span style="font-size: var(--fs-base);color:var(--tm-text,#1d1d1f);">${isEnabled ? escapeHtml(t('status.enabled')) : escapeHtml(t('status.disabled'))}</span>
                </label>
            </div>
            <div class="tm-edit-field">
                <label class="tm-edit-label">${escapeHtml(t('renderer.todo.edit.labelWorkspace'))}</label>
                ${renderDropdownSelect({
                    id: 'tm-edit-workspace',
                    label: t('renderer.todo.edit.labelWorkspace'),
                    value: getTodoWorkspaceSelectValue(todo?.workspace),
                    placeholder: t('renderer.todo.workspace.default'),
                    options: workspaceOptions
                })}
                <div id="tm-edit-workspace-hint" class="tm-model-effort-note"></div>
            </div>
            ${this._renderModelPicker(todo)}
            <div class="tm-edit-field">
                <label class="tm-edit-label">${escapeHtml(t('renderer.todo.edit.labelDeliver'))}</label>
                ${renderDropdownSelect({
                    id: 'tm-edit-deliver-target',
                    label: t('renderer.todo.edit.labelDeliver'),
                    value: '',
                    options: [{ value: '', label: t('renderer.todo.edit.deliverDefault') }]
                })}
                <div style="font-size: var(--fs-sm);color:var(--text-tertiary,#888);margin-top:4px;">${escapeHtml(t('renderer.todo.edit.deliverHint'))}</div>
            </div>
        </div>`,
            `<button class="${PRIMARY}" id="tm-edit-save">${escapeHtml(t(isNew ? 'renderer.todo.common.create' : 'renderer.todo.common.save'))}</button>`,
            // 创建流程的标题由入口派生（_creationSourceText），只有编辑已有任务才用编辑页标题
            isNew ? undefined : t('renderer.todo.edit.editTitle')
        );

        bindDropdownSelects(this);
        this._renderTriggerFields(triggerType, todo);
        this._loadDeliverTargets(todo);
        this._bindWorkspaceSelect(workspaceOptions, defaultWorkspace);
        this._bindModelPicker();
        this._bindEnabledCheckbox();
        this.querySelector<HTMLInputElement>('#tm-edit-title')?.focus({ preventScroll: true });

        this.querySelector('#tm-edit-save')?.addEventListener('click', () =>
            this._saveEdit(isTemplatePreFill ? null : todo)
        );

        this.querySelector('#tm-edit-trigger-type')?.addEventListener('change', (e) => {
            const sel = (e.target as HTMLButtonElement).getAttribute('value')!;
            const timezoneField = this.querySelector<HTMLElement>('#tm-edit-timezone-field');
            if (timezoneField) timezoneField.hidden = sel === 'event';
            // 传入原 todo：往返切换类型时保留已保存的触发器配置，避免被默认值静默替换。
            this._renderTriggerFields(sel, todo);
        });
        this.querySelector('#tm-edit-timezone')?.addEventListener('change', (event) => {
            this._editTimezone = (event.currentTarget as HTMLButtonElement).getAttribute('value')!;
            this._showEditError('');
            this._timeSchedulePicker?.clearValidationError();
            if (
                todo?.trigger?.type === 'cron' &&
                todo.trigger.recurrence !== undefined &&
                todo.trigger.timezone === undefined &&
                this._timeSchedulePicker?.isUnchanged()
            ) {
                this._renderTriggerFields('cron', todo);
                return;
            }
            if (this.querySelector('#tm-cron-preview')) this._updateCronPreview();
            if (this.querySelector('#tm-dt-display-text')) this._updateDtDisplay();
        });
        this._bindContentAutoResize();
    }

    private _bindContentAutoResize(): void {
        this._contentResizeCleanup?.();
        const textarea = this.querySelector<HTMLTextAreaElement>('#tm-edit-content');
        const frame = this.querySelector<HTMLElement>('#tm-detail-scroll');
        const field = textarea?.closest<HTMLElement>('.tm-edit-field');
        if (!textarea || !frame || !field) return;

        let active = true;
        const resize = () => {
            if (!active) return;
            const budget = frame.clientHeight;
            const maxHeight =
                budget > 0
                    ? Math.max(
                          CONTENT_MIN_HEIGHT,
                          Math.min(CONTENT_MAX_HEIGHT, Math.floor(budget * CONTENT_HEIGHT_RATIO))
                      )
                    : CONTENT_MAX_HEIGHT;
            const borders = Math.max(0, (textarea.offsetHeight || 0) - (textarea.clientHeight || 0));
            const oldMinHeight = field.style.minHeight;
            // Keep the form's scroll position stable while measuring a temporarily collapsed textarea.
            field.style.minHeight = `${field.offsetHeight || 0}px`;
            try {
                textarea.style.maxHeight = `${maxHeight}px`;
                textarea.style.height = 'auto';
                const contentHeight = (textarea.scrollHeight || 0) + borders;
                textarea.style.height = `${Math.max(CONTENT_MIN_HEIGHT, Math.min(contentHeight, maxHeight))}px`;
            } finally {
                field.style.minHeight = oldMinHeight;
            }
        };

        textarea.addEventListener('input', resize);
        // The scroll viewport has a fixed flex height; observing it also catches width changes and reflow.
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
        observer?.observe(frame);
        if (!observer) window.addEventListener('resize', resize);
        this._contentResizeCleanup = () => {
            active = false;
            observer?.disconnect();
            textarea.removeEventListener('input', resize);
            window.removeEventListener('resize', resize);
            this._contentResizeCleanup = null;
        };
        resize();
    }

    private _getTimezoneOptions() {
        const systemTimezone = getSystemTimezone();
        const values = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
        if (this._timezoneLabelLocale !== this._locale) {
            this._timezoneLabels.clear();
            this._timezoneLabelLocale = this._locale;
        }
        const zones = new Set(['UTC', systemTimezone, this._editTimezone, ...values]);
        return Array.from(zones, (timezone) => {
            let label = this._timezoneLabels.get(timezone);
            if (label === undefined) {
                label = timezone;
                if (timezone === 'Asia/Shanghai') {
                    label = this._t('renderer.todo.timezone.beijing', { timezone });
                } else if (timezone !== 'UTC') {
                    try {
                        const name = new Intl.DateTimeFormat(this._locale, {
                            timeZone: timezone,
                            timeZoneName: 'longGeneric'
                        })
                            .formatToParts()
                            .find((part) => part.type === 'timeZoneName')?.value;
                        if (name && name !== timezone) label = `${name} (${timezone})`;
                    } catch {
                        // Keep a saved zone selectable when this runtime lacks its localized name.
                    }
                }
                this._timezoneLabels.set(timezone, label);
            }
            if (timezone === systemTimezone) label = this._t('renderer.todo.timezone.system', { timezone: label });
            return { value: timezone, label };
        });
    }

    private _showEditError(message: string): void {
        const error = this.querySelector<HTMLElement>('#tm-edit-error');
        if (!error) return;
        error.textContent = message;
        error.hidden = !message;
    }

    private _renderTriggerFields(type: string, existingTodo: GlobalTodo | null) {
        const container = this.querySelector('#tm-trigger-fields') as HTMLElement;
        if (!container) return;

        switch (type) {
            case 'scheduled':
            case 'cron': {
                this._renderCronBuilder(container, existingTodo);
                break;
            }
            case 'event': {
                this._timeSchedulePicker?.destroy();
                this._timeSchedulePicker = null;
                this._renderEventSelector(container, existingTodo);
                break;
            }
            default:
                container.innerHTML = '';
        }
    }

    private async _loadRecentWorkspaces(): Promise<string[]> {
        try {
            const api = (window as any).workspaceAPI;
            if (!api?.getRecentWorkspaces) return [];
            const recent = await api.getRecentWorkspaces();
            if (!Array.isArray(recent)) return [];
            return recent.filter((p) => typeof p === 'string' && p.trim().length > 0);
        } catch {
            return [];
        }
    }

    private async _loadChatModels(): Promise<void> {
        try {
            const catalog: TodoChatModelCatalog = await window.applicationAPI.callMainWorld('getChatModelsForUI');
            this._chatModels = catalog.models ?? [];
            this._defaultModelAlias = catalog.default_model ?? '';
        } catch {
            this._chatModels = [];
            this._defaultModelAlias = '';
        }
    }

    private _getModelByAlias(alias: string): TodoChatModelSummary | undefined {
        return this._chatModels.find((model) => model.alias === alias);
    }

    private _getSupportedEffortValues(modelAlias: string): string[] {
        const allValues = REASONING_EFFORT_UI_OPTIONS.map((option) => option.value);
        const supported = this._getModelByAlias(modelAlias)?.reasoningEfforts;
        if (!Array.isArray(supported) || supported.length === 0) return allValues;
        return allValues.filter((value) => supported.some((effort) => effort === value));
    }

    private _getReasoningEffortLabel(value: string): string {
        return this._t(REASONING_EFFORT_LABEL_KEYS[value] ?? 'reasoning.effort.default');
    }

    private _getModelLabel(alias: string): string {
        return alias || this._t('renderer.todo.model.globalDefault');
    }

    private _getModelDetail(alias: string): string {
        const model = this._getModelByAlias(alias);
        if (!model) return this._t('renderer.todo.model.unavailable');
        return [model.provider_name, model.model_name].filter(Boolean).join(' / ');
    }

    private _renderModelPicker(todo: GlobalTodo | null): string {
        const model = todo?.model || '';
        const effort = todo?.reasoningEffort || '';
        return `<div class="tm-edit-field">
            <label class="tm-edit-label" id="tm-edit-model-label">${escapeHtml(this._t('renderer.todo.edit.labelModel'))}</label>
            <div class="tm-model-picker" id="tm-edit-model-picker" data-selected-model="${escapeHtml(model)}" data-selected-effort="${escapeHtml(effort)}">
                ${renderDropdownButton({
                    className: 'tm-model-trigger',
                    attributes:
                        'id="tm-edit-model-trigger" aria-haspopup="dialog" aria-labelledby="tm-edit-model-label tm-edit-model-summary" aria-expanded="false" aria-controls="tm-edit-model-panel"',
                    value: `<span class="tm-model-trigger-summary" id="tm-edit-model-summary">${this._renderModelSummary(model, effort)}</span>`
                })}
            </div>
            <div id="tm-edit-model-hint" class="tm-model-effort-note">${escapeHtml(this._modelHint(model))}</div>
        </div>`;
    }

    private _modelHint(model: string): string {
        const alias = model || this._defaultModelAlias;
        if (!alias) return this._t('renderer.todo.model.noDefault');
        if (!this._getModelByAlias(alias)) return this._t('renderer.todo.model.unavailable');
        return this._t(model ? 'renderer.todo.edit.fixed' : 'renderer.todo.model.hint');
    }

    private _renderModelSummary(model: string, effort: string): string {
        const label = escapeHtml(this._getModelLabel(model || this._defaultModelAlias));
        const hasVision = this._getModelByAlias(model || this._defaultModelAlias)?.vision === true;
        const effortIcon = effort
            ? `<span class="agent-effort-icon" title="${escapeHtml(this._getReasoningEffortLabel(effort))}" aria-hidden="true">${getEffortIconSVG(effort)}</span>`
            : '';
        return `${getModelIconTile(hasVision)}${effortIcon}
            <span class="tm-model-trigger-name" title="${label}">${label}</span>`;
    }

    private _bindModelPicker(): void {
        this._modelPickerCleanup?.();
        const mount = this.querySelector<HTMLElement>('#tm-edit-model-picker');
        const trigger = this.querySelector<HTMLButtonElement>('#tm-edit-model-trigger');
        const summary = this.querySelector<HTMLElement>('#tm-edit-model-summary');
        if (!mount || !trigger || !summary) return;
        const picker = bindModelPicker({
            id: 'tm-edit-model',
            mount,
            trigger,
            t: (key) => this._t(key),
            // 勾选实际模型，保存时仍用空别名表示跟随全局默认值。
            getValue: () => ({
                model: mount.dataset.selectedModel || this._defaultModelAlias,
                effort: mount.dataset.selectedEffort || ''
            }),
            getModels: () => {
                const models = [...this._chatModels];
                const alias = mount.dataset.selectedModel;
                if (alias && !this._getModelByAlias(alias)) {
                    models.push({ alias, provider_name: '', model_name: '', vision: false, reasoningEfforts: [] });
                }
                return models.map((model) => ({
                    value: model.alias,
                    label: model.alias,
                    modelName: model.model_name,
                    providerName: model.provider_name,
                    description: this._getModelDetail(model.alias),
                    vision: model.vision,
                    efforts: this._getSupportedEffortValues(model.alias)
                }));
            },
            onChange: ({ model, effort }) => {
                mount.dataset.selectedModel = model;
                mount.dataset.selectedEffort = effort;
                summary.innerHTML = this._renderModelSummary(model, effort);
                this.querySelector('#tm-edit-model-hint')!.textContent = this._modelHint(model);
            }
        });
        this._modelPickerCleanup = () => {
            picker.destroy();
            this._modelPickerCleanup = null;
        };
    }

    private _workspacePathChoice(path: string) {
        return { value: `${WORKSPACE_SELECT_PATH_PREFIX}${path}`, label: path };
    }

    private _getWorkspaceOptions(
        workspace: TodoWorkspaceConfig | undefined,
        recentWorkspaces: string[],
        current?: string | null
    ) {
        const paths = new Set(recentWorkspaces);
        if (current) paths.add(current);
        if (workspace?.type === 'path') paths.add(workspace.path);
        return [
            { value: WORKSPACE_SELECT_ISOLATED, label: this._t('renderer.todo.workspace.isolated') },
            ...Array.from(paths, (path) => ({
                ...this._workspacePathChoice(path),
                group: this._t('renderer.todo.workspace.recent')
            })),
            { value: WORKSPACE_SELECT_OTHER, label: this._t('renderer.todo.workspace.other') }
        ];
    }

    private _bindEnabledCheckbox(): void {
        const checkbox = this.querySelector('#tm-edit-enabled') as HTMLInputElement;
        if (!checkbox) return;
        checkbox.addEventListener('change', () => {
            const label = checkbox.closest('label')?.querySelector('span');
            if (label) label.textContent = checkbox.checked ? this._t('status.enabled') : this._t('status.disabled');
            this._timeSchedulePicker?.refreshNextRun();
        });
    }

    private _bindWorkspaceSelect(
        options: ReturnType<TodoMgrEntryWidget['_getWorkspaceOptions']>,
        current?: string | null
    ) {
        const select = this.querySelector<HTMLButtonElement>('#tm-edit-workspace')!;
        const hint = this.querySelector<HTMLElement>('#tm-edit-workspace-hint')!;
        const defaultValue = current ? this._workspacePathChoice(current).value : '';
        const setWorkspace = (value: string) => {
            // 跟随默认时勾选实际路径，保存时仍留空。
            select.dataset.selectedWorkspace = value;
            if (!value) updateDropdownSelect(select, defaultValue);
            select.title = select.querySelector('.od-dropdown-value')!.textContent;
            if (value === WORKSPACE_SELECT_ISOLATED) {
                hint.textContent = this._t('renderer.todo.workspace.hintIsolated');
            } else {
                hint.textContent = this._t(value ? 'renderer.todo.edit.fixed' : 'renderer.todo.workspace.hintDefault');
            }
        };
        setWorkspace(select.getAttribute('value')!);

        // 再次选中已勾选的默认路径也应固定它，此时下拉框不会触发 change。
        this.querySelector('#tm-edit-workspace-options')!.addEventListener('click', async (event) => {
            if (!(event.target as Element).closest('[role="option"][aria-selected="true"]')) return;
            const value = select.getAttribute('value')!;
            if (value !== WORKSPACE_SELECT_OTHER) return setWorkspace(value);

            const t = this.appText;
            const title =
                (this.querySelector('#tm-edit-title') as HTMLInputElement)?.value?.trim() ||
                t('renderer.workspacePicker.taskNameFallback');
            const selected = await showWorkspacePicker({
                title: t('renderer.workspacePicker.titleWithName', { name: title }),
                t
            });
            if (!select.isConnected) return;
            if (selected) {
                const option = this._workspacePathChoice(selected);
                if (!options.some((item) => item.value === option.value)) {
                    options.splice(options.length - 1, 0, option);
                }
                updateDropdownSelect(select, option.value, options);
                setWorkspace(option.value);
            } else {
                updateDropdownSelect(select, select.dataset.selectedWorkspace || defaultValue);
            }
            select.focus();
        });
    }

    private async _loadDeliverTargets(todo?: GlobalTodo | null) {
        const select = this.querySelector('#tm-edit-deliver-target') as HTMLButtonElement;
        if (!select) return;

        if (todo !== undefined) this._deliverTargets.clear();
        const remember = (target: NonNullable<GlobalTodo['deliver']>) => {
            const value = `${target.channel}:${target.accountId}:${target.recipientId}`;
            this._deliverTargets.set(value, target);
            return value;
        };
        const options = [{ value: '', label: this._t('renderer.todo.edit.deliverDefault'), disabled: false }];
        // The saved destination remains valid even if the channel catalog has not loaded.
        if (todo?.deliver) {
            const value = remember(todo.deliver);
            updateDropdownSelect(select, value, [...options, { value, label: value }]);
        }
        const revision = ++this._deliverTargetsRevision;

        try {
            const channels: {
                channelId: string;
                accountId: string;
                label: string;
                online: boolean;
                recipients: { recipientId: string; displayName: string; chatType: string }[];
            }[] = await window.applicationAPI.callMainWorld('getConnectedChannelsForUI');

            if (!select.isConnected || revision !== this._deliverTargetsRevision) return;
            for (const ch of channels) {
                if (!ch.recipients.length) {
                    options.push({
                        value: '',
                        label: `${ch.label}${this._t('renderer.todo.deliver.noContacts')}`,
                        disabled: true
                    });
                }
                for (const recipient of ch.recipients) {
                    const typeHint = recipient.chatType === 'group' ? this._t('renderer.todo.deliver.groupHint') : '';
                    options.push({
                        value: remember({
                            type: 'channel',
                            channel: ch.channelId,
                            accountId: ch.accountId,
                            recipientId: recipient.recipientId,
                            chatType: recipient.chatType === 'group' ? 'group' : 'direct'
                        }),
                        label: `${ch.label} - ${recipient.displayName}${typeHint ? ` [${typeHint}]` : ''}`,
                        disabled: false
                    });
                }
            }
            // 请求期间用户可能已经切换或取消了投递。
            const selectedValue = select.getAttribute('value') || '';
            if (selectedValue && !options.some((option) => option.value === selectedValue))
                options.push({ value: selectedValue, label: selectedValue, disabled: false });
            updateDropdownSelect(select, selectedValue, options);
        } catch {
            // 保留已加载的接收目标，下次刷新时重试。
        }
    }

    /* ═══════════════════════════
     *  CUSTOM DATETIME PICKER
     * ═══════════════════════════ */

    private _renderDateTimePicker(container: HTMLElement, existingTodo: GlobalTodo | null) {
        const originalTriggerAt =
            existingTodo?.trigger?.type === 'scheduled' ? existingTodo.trigger.triggerAt : undefined;
        let local: string;
        try {
            local = formatDatetimeLocal(originalTriggerAt || new Date().toISOString(), this._editTimezone);
        } catch {
            local = formatDatetimeLocal(new Date().toISOString(), getSystemTimezone());
        }
        const [date, time] = local.split('T');
        [this._dtYear, this._dtMonth, this._dtDay] = date.split('-').map(Number);
        [this._dtHour, this._dtMinute] = time.split(':').map(Number);
        if (!originalTriggerAt) this._dtMinute = 0;
        this._dtOriginal = originalTriggerAt
            ? { local, timezone: this._editTimezone, triggerAt: originalTriggerAt }
            : null;
        this._dtViewYear = this._dtYear;
        this._dtViewMonth = this._dtMonth;
        this._dtPanelOpen = false;

        container.innerHTML = `<div class="tm-edit-field">
            <label class="tm-edit-label" for="tm-dt-display">${escapeHtml(this._t('renderer.todo.datetime.triggerTime'))}</label>
            <div class="tm-dt-wrapper" id="tm-dt-wrapper">
                <button type="button" class="tm-dt-display w-full text-left" id="tm-dt-display" aria-controls="tm-dt-panel" aria-expanded="false">
                    <span class="tm-dt-display-text" id="tm-dt-display-text"></span>
                    <i class="fa-solid fa-calendar-days tm-dt-display-icon"></i>
                </button>
                <div class="tm-dt-panel" id="tm-dt-panel">
                    <div class="tm-dt-cal-header">
                        <span class="tm-dt-cal-title" id="tm-dt-cal-title"></span>
                        <div class="tm-dt-cal-nav">
                            <button class="tm-dt-cal-nav-btn" id="tm-dt-prev-month" type="button"><i class="fa-solid fa-chevron-left" style="font-size: var(--fs-xs);"></i></button>
                            <button class="tm-dt-cal-nav-btn" id="tm-dt-next-month" type="button"><i class="fa-solid fa-chevron-right" style="font-size: var(--fs-xs);"></i></button>
                        </div>
                    </div>
                    <div class="tm-dt-cal-weekdays">
                        ${[1, 2, 3, 4, 5, 6, 7]
                            .map(
                                (i) =>
                                    `<span class="tm-dt-cal-wd">${escapeHtml(this._t(`renderer.todo.datetime.weekday.${i}`))}</span>`
                            )
                            .join('')}
                    </div>
                    <div class="tm-dt-cal-days" id="tm-dt-cal-days"></div>
                    <div class="tm-dt-time-row">
                        <span class="tm-dt-time-label">${escapeHtml(this._t('renderer.todo.datetime.time'))}</span>
                        ${renderDropdownSelect({
                            id: 'tm-dt-hour',
                            label: this._t('renderer.todo.frequency.hours'),
                            value: String(this._dtHour),
                            options: Array.from({ length: 24 }, (_, value) => ({
                                value: String(value),
                                label: String(value).padStart(2, '0')
                            })),
                            compact: true
                        })}
                        <span class="tm-dt-time-colon">:</span>
                        ${renderDropdownSelect({
                            id: 'tm-dt-minute',
                            label: this._t('renderer.todo.frequency.minutes'),
                            value: String(this._dtMinute),
                            options: Array.from({ length: 60 }, (_, value) => ({
                                value: String(value),
                                label: String(value).padStart(2, '0')
                            })),
                            compact: true
                        })}
                    </div>
                    <div class="tm-dt-footer">
                        <button class="tm-dt-today-btn" id="tm-dt-today" type="button">${escapeHtml(this._t('renderer.todo.datetime.today'))}</button>
                        <button class="tm-dt-confirm-btn" id="tm-dt-confirm" type="button">${escapeHtml(this._t('renderer.todo.datetime.confirm'))}</button>
                    </div>
                </div>
            </div>
        </div>`;

        bindDropdownSelects(container);
        this._renderCalendar();
        this._updateDtDisplay();
        this._bindDtEvents();
    }

    private _renderCalendar() {
        const grid = this.querySelector('#tm-dt-cal-days') as HTMLElement;
        const title = this.querySelector('#tm-dt-cal-title') as HTMLElement;
        if (!grid || !title) return;

        title.textContent = this._t('date.format.monthYear', {
            year: this._dtViewYear,
            monthName: this._t(`date.month.${this._dtViewMonth}`)
        });

        const firstDay = new Date(this._dtViewYear, this._dtViewMonth - 1, 1);
        const lastDay = new Date(this._dtViewYear, this._dtViewMonth, 0);
        const daysInMonth = lastDay.getDate();
        let startWeekday = firstDay.getDay();
        if (startWeekday === 0) startWeekday = 7;

        const [todayY, todayM, todayD] = formatDatetimeLocal(new Date().toISOString(), this._editTimezone)
            .split('T')[0]
            .split('-')
            .map(Number);

        let html = '';
        const prevLast = new Date(this._dtViewYear, this._dtViewMonth - 1, 0).getDate();
        for (let i = startWeekday - 1; i > 0; i--) {
            html += `<button class="tm-dt-cal-day other-month" data-day="${prevLast - i + 1}" data-offset="-1" type="button">${prevLast - i + 1}</button>`;
        }
        for (let d = 1; d <= daysInMonth; d++) {
            const classes: string[] = [];
            if (todayY === this._dtViewYear && todayM === this._dtViewMonth && todayD === d) classes.push('today');
            if (this._dtYear === this._dtViewYear && this._dtMonth === this._dtViewMonth && this._dtDay === d)
                classes.push('selected');
            html += `<button class="tm-dt-cal-day${classes.length ? ' ' + classes.join(' ') : ''}" data-day="${d}" data-offset="0" type="button">${d}</button>`;
        }
        const totalCells = startWeekday - 1 + daysInMonth;
        const remainder = totalCells % 7;
        if (remainder > 0) {
            for (let d = 1; d <= 7 - remainder; d++) {
                html += `<button class="tm-dt-cal-day other-month" data-day="${d}" data-offset="1" type="button">${d}</button>`;
            }
        }

        grid.innerHTML = html;
    }

    private _updateDtDisplay() {
        const text = this.querySelector('#tm-dt-display-text') as HTMLElement;
        if (!text) return;
        if (this._dtYear && this._dtMonth && this._dtDay) {
            const pad = (n: number) => String(n).padStart(2, '0');
            text.textContent = this._t('date.format.fullTime', {
                year: this._dtYear,
                month: this._dtMonth,
                monthName: this._t(`date.month.${this._dtMonth}`),
                day: this._dtDay,
                time: `${pad(this._dtHour)}:${pad(this._dtMinute)}`
            });
            text.textContent += ` (${this._editTimezone})`;
            text.classList.remove('tm-dt-placeholder');
        } else {
            text.textContent = this._t('renderer.todo.datetime.placeholder');
            text.classList.add('tm-dt-placeholder');
        }
        this.querySelector<HTMLButtonElement>('#tm-dt-display')!.title = text.textContent;
        this._timeSchedulePicker?.refreshNextRun();
    }

    private _getOnceTriggerAt(): string | undefined {
        if (!this._dtYear || !this._dtMonth || !this._dtDay) return;
        const pad = (value: number) => String(value).padStart(2, '0');
        const local = `${String(this._dtYear).padStart(4, '0')}-${pad(this._dtMonth)}-${pad(this._dtDay)}T${pad(this._dtHour)}:${pad(this._dtMinute)}`;
        const original = this._dtOriginal;
        // Keep seconds and the original DST overlap occurrence when the date/time was not edited.
        return original?.local === local && original.timezone === this._editTimezone
            ? original.triggerAt
            : datetimeLocalToISOString(local, this._editTimezone);
    }

    private _bindDtEvents() {
        const prevBtn = this.querySelector('#tm-dt-prev-month') as HTMLElement;
        const nextBtn = this.querySelector('#tm-dt-next-month') as HTMLElement;
        const grid = this.querySelector('#tm-dt-cal-days') as HTMLElement;
        const hourSel = this.querySelector('#tm-dt-hour') as HTMLButtonElement;
        const minSel = this.querySelector('#tm-dt-minute') as HTMLButtonElement;
        const todayBtn = this.querySelector('#tm-dt-today') as HTMLElement;
        const confirmBtn = this.querySelector('#tm-dt-confirm') as HTMLElement;
        const display = this.querySelector('#tm-dt-display') as HTMLElement;
        const panel = this.querySelector('#tm-dt-panel') as HTMLElement;

        prevBtn?.addEventListener('click', () => {
            this._dtViewMonth--;
            if (this._dtViewMonth < 1) {
                this._dtViewMonth = 12;
                this._dtViewYear--;
            }
            this._renderCalendar();
        });
        nextBtn?.addEventListener('click', () => {
            this._dtViewMonth++;
            if (this._dtViewMonth > 12) {
                this._dtViewMonth = 1;
                this._dtViewYear++;
            }
            this._renderCalendar();
        });

        grid?.addEventListener('click', (e) => {
            const btn = (e.target as HTMLElement).closest('.tm-dt-cal-day') as HTMLElement;
            if (!btn) return;
            const day = parseInt(btn.dataset.day!, 10);
            const offset = parseInt(btn.dataset.offset!, 10);
            if (offset === -1) {
                this._dtViewMonth--;
                if (this._dtViewMonth < 1) {
                    this._dtViewMonth = 12;
                    this._dtViewYear--;
                }
            } else if (offset === 1) {
                this._dtViewMonth++;
                if (this._dtViewMonth > 12) {
                    this._dtViewMonth = 1;
                    this._dtViewYear++;
                }
            }
            this._dtYear = this._dtViewYear;
            this._dtMonth = this._dtViewMonth;
            this._dtDay = day;
            this._renderCalendar();
            this._updateDtDisplay();
        });

        hourSel?.addEventListener('change', () => {
            this._dtHour = parseInt(hourSel.getAttribute('value')!, 10);
            this._updateDtDisplay();
        });
        minSel?.addEventListener('change', () => {
            this._dtMinute = parseInt(minSel.getAttribute('value')!, 10);
            this._updateDtDisplay();
        });

        todayBtn?.addEventListener('click', () => {
            [this._dtYear, this._dtMonth, this._dtDay] = formatDatetimeLocal(
                new Date().toISOString(),
                this._editTimezone
            )
                .split('T')[0]
                .split('-')
                .map(Number);
            this._dtViewYear = this._dtYear;
            this._dtViewMonth = this._dtMonth;
            this._renderCalendar();
            this._updateDtDisplay();
        });

        confirmBtn?.addEventListener('click', () => {
            if (panel) {
                panel.classList.remove('open');
                display.setAttribute('aria-expanded', 'false');
                display.focus();
                this._dtPanelOpen = false;
            }
        });

        display?.addEventListener('click', () => {
            if (panel) {
                this._dtPanelOpen = !this._dtPanelOpen;
                panel.classList.toggle('open', this._dtPanelOpen);
                display.setAttribute('aria-expanded', String(this._dtPanelOpen));
                if (this._dtPanelOpen) {
                    this._dtViewYear = this._dtYear || new Date().getFullYear();
                    this._dtViewMonth = this._dtMonth || new Date().getMonth() + 1;
                    this._renderCalendar();
                    panel.scrollIntoView?.({ block: 'nearest' });
                }
            }
        });
    }

    /* ═══════════════════════════
     *  CRON BUILDER UI
     * ═══════════════════════════ */

    private _renderCronBuilder(container: HTMLElement, existingTodo: GlobalTodo | null) {
        this._timeSchedulePicker?.destroy();
        this._timeSchedulePicker = null;
        this._timeSchedulePicker = new TimeSchedulePicker(
            container,
            this._t,
            () => this._editTimezone,
            (slot) => this._renderDateTimePicker(slot, existingTodo),
            existingTodo?.trigger,
            this._initialTimePeriod,
            {
                onceTriggerAt: () => this._getOnceTriggerAt(),
                enabled: () => this.querySelector<HTMLInputElement>('#tm-edit-enabled')?.checked !== false
            }
        );
    }

    private _updateCronPreview() {
        this._timeSchedulePicker?.refreshPreview();
    }

    /* ═══════════════════════════
     *  EVENT SELECTOR UI
     * ═══════════════════════════ */

    private _renderEventSelector(container: HTMLElement, existingTodo: GlobalTodo | null) {
        const curBundle = existingTodo?.trigger?.type === 'event' ? existingTodo.trigger.bundleName || '' : '';
        const curEvent = existingTodo?.trigger?.type === 'event' ? existingTodo.trigger.eventName || '' : '';

        // Group by bundleName
        const appMap = new Map(this._cachedEvents.map((event) => [event.bundleName, event.appName]));
        const bundleOptions = Array.from(appMap, ([value, name]) => ({ value, label: `${name}（${value}）` }));

        const t = this._t;
        container.innerHTML = `
        <div class="tm-edit-field">
            <label class="tm-edit-label">${escapeHtml(t('renderer.todo.event.bundleLabel'))}</label>
            ${renderDropdownSelect({
                id: 'tm-edit-event-bundle',
                label: t('renderer.todo.event.bundleLabel'),
                value: curBundle || '',
                options: [{ value: '', label: t('renderer.todo.event.selectBundle') }, ...bundleOptions]
            })}
        </div>
        <div class="tm-edit-field">
            <label class="tm-edit-label">${escapeHtml(t('renderer.todo.event.nameLabel'))}</label>
            ${renderDropdownSelect({
                id: 'tm-edit-event-name',
                label: t('renderer.todo.event.nameLabel'),
                value: '',
                options: [{ value: '', label: t('renderer.todo.event.selectBundleFirst') }]
            })}
        </div>`;

        bindDropdownSelects(container);

        // If there's a current bundle selected, populate events
        if (curBundle) this._updateEventNameOptions(curBundle, curEvent);

        this.querySelector('#tm-edit-event-bundle')?.addEventListener('change', (e) => {
            const bn = (e.target as HTMLButtonElement).getAttribute('value')!;
            this._updateEventNameOptions(bn, '');
        });
    }

    private _updateEventNameOptions(bundleName: string, selectedEvent: string) {
        const eventSelect = this.querySelector('#tm-edit-event-name') as HTMLButtonElement;
        if (!eventSelect) return;

        const bundleEvents = this._cachedEvents.filter((e) => e.bundleName === bundleName);

        const placeholder = bundleEvents.length ? 'renderer.todo.event.selectEvent' : 'renderer.todo.event.noEvents';
        updateDropdownSelect(eventSelect, selectedEvent, [
            { value: '', label: this._t(placeholder) },
            ...bundleEvents.map((event) => ({
                value: event.eventName,
                label: localizedEventLabel(event, this._t) || event.eventDescription || event.eventName
            }))
        ]);
    }

    /* ═══════════════════════════
     *  SAVE EDIT
     * ═══════════════════════════ */

    private async _saveEdit(existingTodo: GlobalTodo | null) {
        const title = (this.querySelector('#tm-edit-title') as HTMLInputElement)?.value?.trim();
        const content = (this.querySelector('#tm-edit-content') as HTMLTextAreaElement)?.value?.trim();
        const isEnabled = (this.querySelector('#tm-edit-enabled') as HTMLInputElement)?.checked !== false;
        const triggerType = (this.querySelector('#tm-edit-trigger-type') as HTMLButtonElement)?.getAttribute('value');

        if (!title || !content) {
            this._flashInputError('#tm-edit-title', !title);
            this._flashInputError('#tm-edit-content', !content);
            return;
        }

        let trigger: any = null;
        this._showEditError('');
        if (triggerType !== 'event' && !isValidTimezone(this._editTimezone)) {
            this._showEditError(this._t('error.timezoneInvalid', { timezone: this._editTimezone }));
            return;
        }
        switch (triggerType) {
            case 'scheduled':
            case 'cron': {
                if (this._timeSchedulePicker && !this._timeSchedulePicker.isOnce()) {
                    try {
                        trigger = this._timeSchedulePicker.getTrigger();
                    } catch (error) {
                        if (!this._timeSchedulePicker.hasValidationError())
                            this._showEditError(
                                error instanceof Error ? error.message : this._t('error.recurrenceInvalid')
                            );
                        return;
                    }
                    break;
                }
                if (this._dtYear && this._dtMonth && this._dtDay) {
                    try {
                        const triggerAt = this._getOnceTriggerAt();
                        trigger = { type: 'scheduled', triggerAt, timezone: this._editTimezone };
                    } catch {
                        this._showEditError(
                            this._t('renderer.todo.timezone.nonexistent', { timezone: this._editTimezone })
                        );
                        return;
                    }
                }
                break;
            }
            case 'event': {
                const bundleName = (this.querySelector('#tm-edit-event-bundle') as HTMLButtonElement)?.getAttribute(
                    'value'
                );
                const eventName = (this.querySelector('#tm-edit-event-name') as HTMLButtonElement)?.getAttribute(
                    'value'
                );
                if (!bundleName || !eventName) {
                    // 类型已切到事件但未选完整事件时阻止保存：静默保留旧触发器会让
                    // 用户看到的类型与实际持久化结果不一致。
                    this._showEditError(this._t('renderer.todo.event.selectRequired'));
                    return;
                }
                trigger = { type: 'event', bundleName, eventName };
                break;
            }
        }

        if (!trigger) {
            this._showEditError(this._t('center.chooseTime'));
            return;
        }
        // 从选项取回完整投递目标，避免仅凭 ID 重建时丢失群聊类型。
        const deliverTargetValue =
            (this.querySelector('#tm-edit-deliver-target') as HTMLButtonElement)?.getAttribute('value') || '';
        const deliver = this._deliverTargets.get(deliverTargetValue);
        const workspaceValue = this.querySelector<HTMLElement>('#tm-edit-workspace')?.dataset.selectedWorkspace || '';
        const workspace = parseTodoWorkspaceSelectValue(workspaceValue) || null;
        const modelPicker = this.querySelector('#tm-edit-model-picker') as HTMLElement | null;
        const selectedModel = modelPicker?.dataset.selectedModel || '';
        const selectedReasoningEffort = (modelPicker?.dataset.selectedEffort || '') as ReasoningEffort;

        const action = this.action;
        try {
            const saveBtn = this.querySelector('#tm-edit-save') as HTMLButtonElement;
            if (saveBtn) {
                saveBtn.disabled = true;
                saveBtn.textContent = this._t('renderer.todo.edit.saving');
            }

            let savedId: string | undefined;
            if (existingTodo) {
                // IPC 会丢弃 undefined，清除目标和工作空间时显式发送 null。
                await window.applicationAPI.call('updateGlobalTodo', existingTodo.id, {
                    title,
                    content,
                    enabled: isEnabled,
                    trigger,
                    deliver: deliver ?? null,
                    workspace,
                    removeModel: !selectedModel,
                    ...(selectedModel && { model: selectedModel }),
                    // 空字符串表示使用选定模型的默认推理档位。
                    reasoningEffort: selectedReasoningEffort
                });
            } else {
                const saved = await window.applicationAPI.call(
                    'addGlobalTodo',
                    title,
                    content,
                    'medium',
                    undefined,
                    trigger,
                    deliver,
                    workspace,
                    selectedModel || undefined,
                    selectedReasoningEffort,
                    isEnabled
                );
                savedId = saved?.id;
                if (savedId && !this.globalTodos.some((todo) => todo.id === savedId)) this.globalTodos.push(saved);
            }
            if (action !== this.action) return;
            this.select(existingTodo?.id ?? savedId ?? null);
            this.closeEditor();
            this.feedback('saved');
        } catch (err: any) {
            if (action !== this.action) return;
            const saveBtn = this.querySelector('#tm-edit-save') as HTMLButtonElement;
            if (saveBtn) {
                saveBtn.disabled = false;
                saveBtn.innerHTML = `<i class="fas fa-check" style="font-size: var(--fs-md);"></i> ${escapeHtml(this._t('renderer.todo.edit.retry'))}`;
            }
            this.feedback('failed');
            console.error('Save failed:', err);
        }
    }

    private _flashInputError(selector: string, shouldFlash: boolean) {
        if (!shouldFlash) return;
        const el = this.querySelector(selector) as HTMLElement;
        if (!el) return;
        el.style.borderColor = '#FF3B30';
        el.style.boxShadow = '0 0 0 3px rgba(255,59,48,0.15)';
        setTimeout(() => {
            el.style.borderColor = '';
            el.style.boxShadow = '';
        }, 1500);
    }
    private async _confirmDelete(todo: GlobalTodo) {
        if (this.confirmingDelete) return;
        this.confirmingDelete = true;
        const action = (this.action = {});
        try {
            const call = (method: string, ...args: unknown[]) => window.applicationAPI.callMainWorld(method, ...args);
            const plan = !this.historyError
                ? await call('prepareScheduledRunDeletion', todo.id).catch(() => null)
                : null;
            if (action !== this.action) return;
            const impact = !plan
                ? this._t('center.keepHistory')
                : plan.targets.length || plan.favorites || plan.blocked || plan.running
                  ? this._t('center.impact', { count: plan.targets.length })
                  : '';
            const options: ConfirmModalOptions = {
                variant: 'danger',
                icon: 'fa-trash-can',
                title: this.appText('renderer.sidebar.deleteTask'),
                message:
                    this._t('renderer.todo.delete.message', { title: escapeHtml(todo.title) }) +
                    (impact ? '<br>' + escapeHtml(impact) : ''),
                confirmText: this.appText('renderer.sidebar.deleteTask'),
                cancelText: this._t('renderer.todo.common.cancel'),
                mountTarget: document.body
            };
            const { checked, confirmed } = plan?.targets.length
                ? await showConfirmModalWithCheckbox({
                      ...options,
                      checkbox: { checked: true, label: escapeHtml(this._t('center.alsoDelete')) }
                  })
                : { confirmed: await showConfirmModal(options), checked: false };
            if (!confirmed || action !== this.action) return;
            const targets: RunTarget[] | null = !plan ? null : checked ? plan.targets : [];
            this.deletingPlan = { id: todo.id, runIds: new Set(targets?.map((run) => run.id)) };
            const result = await call('deleteScheduledAutomation', todo.id, targets);
            this.deletingPlan = undefined;
            this.clearDeletedRuns(result);
            this.globalTodos = this.globalTodos.filter((item) => item.id !== todo.id);
            const removed = new Set([...(result.deleted ?? []), ...(result.missing ?? [])]);
            this.runs = this.runs.filter((run) => !removed.has(run.id));
            if (action === this.action) {
                this.select(null, todo.id);
                if (!document.activeElement || document.activeElement === document.body) {
                    const next =
                        this.querySelector<HTMLElement>('#tm-task-switch') ??
                        this.querySelector<HTMLElement>('#tm-create-btn');
                    next?.focus({ preventScroll: true });
                }
            } else this.render();
            const count = this.runs.filter((run) => run.automationId === todo.id).length;
            if (result.cleanupFailed) this.feedback(targets?.length ? 'cleanupFailed' : 'archiveFailed');
            else if (count && !this.historyError) {
                const group = `${this._t('center.archive')} › ${this._t('center.legacy')}`;
                this.feedback('removedWithHistory', { count, group });
            } else this.feedback('removed');
        } catch {
            this.feedback('failed');
        } finally {
            if (this.deletingPlan) {
                this.deletingPlan = undefined;
                this.render();
            }
            this.confirmingDelete = false;
        }
    }
}

customElements.define('todomgr-entry-widget', TodoMgrEntryWidget);
