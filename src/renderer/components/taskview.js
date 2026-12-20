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

import { ensureOverlayStyles } from './overlay.js';
import { ElasticToolbarWidget } from './toolbar.ts';
import { morphDomChildren } from '../utils/dom-morph.js';
import { updateStreamingText } from '../utils/streaming-text.js';
import { AssistantProgressBuffer } from '../utils/assistant-progress-buffer.js';
import { BackgroundUpdateGate } from '../utils/background-update-gate.js';
import { nestedScrollerConsumesWheel } from '../utils/history-scroll.js';
import { ChatNavigation, buildConversationStops, mergeRenderedConversationStops } from './chatNavigation.js';
import { ChatFind } from './chatFind.js';
import './taskartifacts.ts';
import { BrowserPip } from './browserPip.ts';
import { showImageLightbox } from './imageLightbox.js';
import { showWorkspacePicker } from './workspacePicker.ts';
import { showConfirmModal } from './confirmModal.ts';
import './skills/skill-detail-card.ts';
import {
    enhanceCodeBlocks,
    enhanceToolPreviewCards,
    renderMermaidBlocks,
    untrackPreviewerContainers
} from './previewer.ts';
import { escapeHtml } from '../../common/utils/escape.js';
import { getSafeWebUrl } from '../../common/web-link.js';
import { normalizeDriveRootPath, normalizeVirtualDrivePath } from '../../common/utils/path.js';
import { displayTaskName, createRendererTranslator, onLocalePacksChanged, resolveRendererLocale } from '../locale.ts';
import {
    createTranslatorForSkillMgr,
    getBuiltinSkillDescription
} from '../../main/applications/skillmgr/locale/renderer.js';
import { renderReasoningMarkdown, renderSafeMarkdown } from '../utils/markdown.ts';
import { DeferredTaskUpdateQueue } from '../utils/deferred-task-updates.ts';
import { TaskMessageQueue } from '../utils/task-message-queue.js';
import { taskInitialSubmissions } from '../utils/task-initial-submissions.js';
import { submitTaskInput } from '../utils/submit-task-input.js';
import { shouldReleaseTaskView, TASK_VIEW_BACKGROUND_RELEASE_MS } from '../utils/task-view-release.ts';
import { buildTaskExportHtml } from '../utils/task-export.ts';
import { createWebLinkContextMenuItems } from '../utils/web-link-context-menu.ts';
import { formatHomePath, getSystemHomePath } from '../utils/format.js';
import {
    GoalController,
    canShowWaitingAssistantPlaceholder,
    getGoalEditReminderGoalId,
    hasGoalEditReminderAfterLatestAssistant,
    isGoalEditReminderMessage,
    isWaitingForAssistantReply,
    mergeGoalSummary
} from './taskview-goal/controller.js';

/** 右侧面板展开/收起动画时长（与 _expandRightSidebar / _collapseRightSidebar 的 transition 保持一致） */
const RIGHT_SIDEBAR_TRANSITION_MS = 280;
/** 收起后显示画中画的兜底延时：过渡事件不触发时，等动画时长 + 一点缓冲，确保布局已落定 */
const BROWSER_PIP_SHOW_FALLBACK_MS = RIGHT_SIDEBAR_TRANSITION_MS + 60;

/**
 * 归一化消息 HTML 携带的文件路径（预览 / 编辑器 / 右键菜单 / 系统默认应用等消息侧动作共用）：
 * 历史消息可能仍存有 "/C:/foo"（POSIX 斜杠 + 盘符），或模型从 bash 环境抄来的 Git Bash /
 * MSYS2 风格 "/c/Projects/foo"、WSL 风格 "/mnt/c/..."、Dynobox automount 视图 "/C/..."。
 * 这些视图路径在 Windows 上都不是合法宿主路径，直接做存在性校验会按"当前盘根目录下的 c
 * 目录"解析而误报「文件不存在」。
 */
function normalizeMessageFilePath(filePath) {
    return normalizeVirtualDrivePath(normalizeDriveRootPath(filePath), window.systemInfo?.isWindows === true);
}

const SIDEBAR_TOGGLE_SVG =
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M6.5 3v10"/></svg>';
const EXPORT_OPEN_SVG =
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M7.79 3H4.36A1.35 1.35 0 0 0 3 4.36v7.29A1.35 1.35 0 0 0 4.36 13h7.29A1.35 1.35 0 0 0 13 11.65V8"/><path d="M8 8 13 3"/><path d="M9.8 3H13v3.2"/></svg>';
const EXPORT_WEBPAGE_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>';
const EXPORT_JSON_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M10 11c-.6 0-1 .4-1 1v1c0 .6-.4 1-1 1 .6 0 1 .4 1 1v1c0 .6.4 1 1 1"/><path d="M14 11c.6 0 1 .4 1 1v1c0 .6.4 1 1 1-.6 0-1 .4-1 1v1c0 .6-.4 1-1 1"/></svg>';

const RUNNING_TOOL_ICON_SVG =
    '<svg class="lucide lucide-wrench od-running-status-tool-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94L14.7 6.3z"/></svg>';
const RUNNING_THINKING_ICON_SVG =
    '<svg class="lucide lucide-lightbulb od-running-status-thinking-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18h6"/><path d="M10 22h4"/><path d="M15.09 14c.18-.68.66-1.17 1.16-1.75A6 6 0 1 0 7.75 12.25c.48.56.97 1.07 1.16 1.75"/></svg>';
const CHEVRON_RIGHT_ICON_SVG =
    '<svg class="lucide lucide-chevron-right" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>';

const COPY_ICON_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';
const CHECK_ICON_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
const REGENERATE_ICON_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M3 21v-5h5"/></svg>';
const FORK_ICON_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9"/><path d="M12 12v3"/></svg>';
const EDIT_ICON_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>';
const RESEND_ICON_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>';
// 取消编辑：叉号与其它面板的关闭/取消图标一致
const CANCEL_EDIT_ICON_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 6-12 12"/><path d="M6 6l12 12"/></svg>';
// "从这里继续对话"：圆框把动作收成一个"动作按钮"（与周围纯线条图标区分开），
// 圆内箭头表示"从这里接着往前走"，不会和"重新生成"的回环箭头、"再次发送"的纸飞机混淆。
// 圆环取 r=10（与重新生成的 r=9 弧线视觉外径相当），闭合圆看起来比开口弧小，需要略放大才等重。
const CONTINUE_FROM_HERE_ICON_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 12h8"/><path d="m12 8 4 4-4 4"/></svg>';
const CTX_FONT_ICON_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/></svg>';
const CTX_SELECT_ALL_ICON_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/></svg>';
const FILE_TAG_PREVIEW_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
const FILE_TAG_OPEN_DEFAULT_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>';
const FILE_TAG_REVEAL_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>';
import {
    findActiveGoalEvalProgress,
    getGoalEvaluationRecordsForMessage,
    getTaskGoalEvaluationRecords,
    getUnanchoredGoalEvaluationRecords,
    relocateGoalEvaluationsToMessage,
    renderGoalEvaluationProgress,
    renderGoalEvaluationRecordsHtml
} from './taskview-goal/evaluation.js';
import {
    getGoalSupplementDisplayText,
    getGoalSupplementIds,
    shouldRenderGoalUserMessage
} from '../../common/goal/user-message-display.ts';
import {
    MIN_CHAT_AREA_WIDTH,
    RIGHT_PANEL_RESIZER_WIDTH,
    WORKSPACE_FOCUS_LAYOUT_CHANGE_EVENT,
    WorkspaceFocusLayoutController
} from './workspaceFocusLayout.js';
import { PANEL_FULLSCREEN_CHANGE_EVENT } from './panelFullscreen.js';
import { listenForAgentInputRequests } from '../input/agentInputRequest.js';
import { isSidebarCollapsed } from '../sidebarLayout.js';
import {
    buildAssistantOutputItems,
    getDefaultExpanded,
    getVisibleAssistantOutputItems,
    moveCompletionItemsBeforeTrailingErrors,
    normalizeGuiOutputMode,
    normalizeGuiReasonDisplayMode
} from './taskview-output.js';
import {
    TURN_FILES_DISCLOSURE_KEY,
    collectTurnReferencedFiles,
    hasTurnReferencedFiles,
    renderTurnReferencedFilesCard
} from './taskview-turn-files.js';

const DANGEROUS_TAGS = new Set(['STYLE', 'SCRIPT', 'LINK', 'META', 'IFRAME', 'OBJECT', 'EMBED', 'APPLET', 'BASE']);
const BROWSER_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_RIGHT_SIDEBAR_WIDTH = 380;
export const TASKVIEW_HISTORY_BATCH_MESSAGE_LIMIT = 20;
export const TASKVIEW_HISTORY_BATCH_HTML_CHAR_LIMIT = 200000;
const TASKVIEW_HISTORY_TOP_LOAD_THRESHOLD_PX = 96;
const TASKVIEW_HISTORY_VIEWPORT_FILL_GUARD = 8;
// 「滚动到底部」/「下一条」无下一条时走平滑滚动，动画期间必须挂起瞬间跟随：
// tryScrollToEnd 在流式 token 与 ResizeObserver 回调里被高频调用，一旦直接写
// scrollTop 就会打断原生平滑滚动，用户看到的仍是瞬移。此处兜底时长用于动画结束
// 事件缺失（浏览器不派发 scrollend 或目标本就不可滚）时恢复跟随，并为动画期间
// 新增的内容做一次补位。
const TASKVIEW_SMOOTH_SCROLL_FALLBACK_MS = 800;
// 锁定底部时滚动跟随使用 rAF 合并（每帧最多执行一次）：scrollHeight 读取会强制
// 同步布局，高频流式输出下把同一帧内多次 DOM 更新合并为一次读取与滚动，避免在
// 巨大会话 DOM 上反复全量重排。相比时间节流（旧 150ms），每次快照后下一帧即跟随
// 到最新底部，消除"内容已增高但滚动未跟上"导致的滚动条 thumb 抖动。
const PROCESS_INNER_SCROLL_BOTTOM_THRESHOLD_PX = 24;
// 文件卡片默认最多展示的胶囊行数，超过后折叠并显示右上角的展开/收起按钮
const TURN_FILES_COLLAPSED_LINES = 2;
// 消息 hover 菜单在动作触发后的抑制：覆盖"提交 IPC → reload 重建历史 DOM"这段空窗，
// 期间即使鼠标仍停在原位置也不会重新展开，避免用户重复点击同一个按钮。
// 主路径是动作的 reload 完成后调用 _releaseMsgMenuSuppression 立刻解除；这里的超时
// 只是兜底（reload 卡住或动作没走 reload）时避免菜单永久不可用。
const MSG_MENU_SUPPRESS_FALLBACK_MS = 5000;
/** 点击后需要立刻收起 hover 菜单的动作：它们都会重跑回合，重复点击等于重复提交 */
const MSG_MENU_SUPPRESSING_ACTIONS = new Set(['regenerate', 'continue', 'resubmit', 'resend']);
/** 会覆盖/丢弃后续消息的动作：点击后先就地展开二次确认卡片 */
const MSG_CONFIRM_ACTIONS = new Set(['regenerate', 'resubmit']);
/** 确认卡片退场动画的兜底移除时长（略大于 CSS 动画时长） */
const MSG_CONFIRM_CARD_LEAVE_MS = 170;
// 流式思考预览只保留尾部切片：全文每帧重写的布局/文本成本会随思考长度线性膨胀，
// 是长任务下渲染进程 CPU 飙高的主因之一。
const TASKVIEW_REASONING_PREVIEW_TAIL_CHARS = 2000;
let taskViewT = createRendererTranslator();
let skillDescriptionT = createTranslatorForSkillMgr();
let taskViewLocale;
let taskViewSetting;
let guiOutputMode = 'minimal';
let guiReasonDisplayMode = 'inline';

function updateTaskViewTranslator(setting) {
    taskViewSetting = setting;
    const locale = resolveRendererLocale(setting);
    const localeChanged = taskViewLocale !== undefined && taskViewLocale !== locale;
    taskViewLocale = locale;
    taskViewT = createRendererTranslator(setting);
    skillDescriptionT = createTranslatorForSkillMgr(setting);
    document.querySelectorAll('task-view').forEach((view) => {
        const toolbar = view._toolbar;
        if (localeChanged && view.isConnected && view.task_id) {
            void view
                ._refreshLocalizedToolCards(locale)
                .catch((error) => console.warn('Failed to refresh localized tool cards:', error));
        }
        if (!toolbar) return;
        if (view._taskName) toolbar.setToolbarTitle(displayTaskName(view._taskName, taskViewT));
        for (const { id, label } of view._getTaskToolbarButtons()) toolbar.setButtonLabel(id, label);
    });
    const nextOutputMode = normalizeGuiOutputMode(setting?.gui_config?.output_mode);
    const nextReasonDisplayMode = normalizeGuiReasonDisplayMode(setting?.gui_config?.gui_reason_display);
    const outputModeChanged = nextOutputMode !== guiOutputMode;
    const reasonDisplayModeChanged = nextReasonDisplayMode !== guiReasonDisplayMode;
    guiOutputMode = nextOutputMode;
    guiReasonDisplayMode = nextReasonDisplayMode;
    if (outputModeChanged || reasonDisplayModeChanged) {
        document.querySelectorAll('task-view').forEach((view) => view._handleGuiDisplaySettingsChanged?.());
    }
}

void window.settingAPI
    ?.loadSettingObject?.()
    .then(updateTaskViewTranslator)
    .catch(() => {});
window.settingAPI?.onSettingChanged?.(updateTaskViewTranslator);
onLocalePacksChanged(() => updateTaskViewTranslator(taskViewSetting));

function removeDangerousNodes(root) {
    root.querySelectorAll(Array.from(DANGEROUS_TAGS).join(',')).forEach((el) => el.remove());
}

function installDOMSanitizer(container) {
    removeDangerousNodes(container);
    const observer = new MutationObserver((mutations) => {
        for (const m of mutations) {
            for (const node of m.addedNodes) {
                if (node.nodeType === Node.ELEMENT_NODE) {
                    if (DANGEROUS_TAGS.has(node.tagName)) {
                        node.remove();
                    } else {
                        removeDangerousNodes(node);
                    }
                }
            }
        }
    });
    observer.observe(container, { childList: true, subtree: true });
    return observer;
}

function createRenderedTextPartFromPlainText(text) {
    return {
        type: 'text',
        rendered: `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`
    };
}

export function shouldRenderUserHistoryMessage(message) {
    return shouldRenderGoalUserMessage(message);
}

function getRenderableUserParts(message, fallbackParts) {
    const supplementText = getGoalSupplementDisplayText(message);
    if (supplementText !== undefined) {
        return [createRenderedTextPartFromPlainText(supplementText)];
    }
    return Array.isArray(fallbackParts) ? fallbackParts : [];
}

function getProgressPartIndex(progress) {
    return Number.isInteger(progress?.last_part_index) && progress.last_part_index >= 0 ? progress.last_part_index : 0;
}

function markRenderedUserParts(renderedUserParts, messageId, partCount) {
    if (typeof messageId !== 'string' || messageId.length === 0) return;
    const renderedSet = new Set();
    for (let index = 0; index < partCount; index += 1) {
        renderedSet.add(index);
    }
    renderedUserParts.set(messageId, renderedSet);
}

function getRenderedUserPartSet(renderedUserParts, messageId) {
    let renderedSet = renderedUserParts.get(messageId);
    if (!renderedSet) {
        renderedSet = new Set();
        renderedUserParts.set(messageId, renderedSet);
    }
    return renderedSet;
}

function formatReasoningElapsedTime(seconds, tokens = null) {
    let timeStr;
    if (seconds < 60) {
        timeStr = taskViewT('reasoning.elapsed.seconds', { seconds });
    } else {
        const minutes = Math.floor(seconds / 60);
        const remainingSeconds = seconds % 60;
        timeStr = taskViewT('reasoning.elapsed.minutes', { minutes, seconds: remainingSeconds });
    }
    if (tokens != null) {
        // 入参已是加权估算 token（与 usage 胶囊同口径），直接展示
        const normalized = Math.max(1, Math.round(tokens));
        timeStr += taskViewT('reasoning.elapsed.chars', { chars: normalized });
    }
    return timeStr;
}

/** 将毫秒耗时格式化为耗时展示文案：<60s 显示秒，<1h 显示分+秒，≥1h 显示小时+分。 */
function formatTurnDuration(durationMs) {
    if (!Number.isFinite(durationMs) || durationMs < 0) return '';
    const totalSeconds = Math.floor(durationMs / 1000);
    if (totalSeconds < 60) {
        return taskViewT('renderer.taskview.output.duration.seconds', { seconds: totalSeconds });
    }
    if (totalSeconds < 3600) {
        return taskViewT('renderer.taskview.output.duration.minutes', {
            minutes: Math.floor(totalSeconds / 60),
            seconds: totalSeconds % 60
        });
    }
    const totalMinutes = Math.floor(totalSeconds / 60);
    return taskViewT('renderer.taskview.output.duration.hours', {
        hours: Math.floor(totalMinutes / 60),
        minutes: totalMinutes % 60
    });
}

/** 提取一条 assistant 消息的 turn 耗时（毫秒）：合并链渲染时优先用 mergedTurnDurationMs
 * （链首 startAt → 链尾 finishAt）；单条消息读 execution.startAt/finishAt；老任务缺少任一字段则无法计算。 */
function extractAssistantTurnDurationMs(message) {
    if (!message) return null;
    const execution = message.metadata?.execution;
    const merged = execution?.mergedTurnDurationMs;
    if (typeof merged === 'number' && merged >= 0) return merged;
    const startAt = typeof execution?.startAt === 'number' ? execution.startAt : null;
    const finishAt = typeof execution?.finishAt === 'number' ? execution.finishAt : null;
    if (startAt != null && finishAt != null && finishAt >= startAt) {
        return finishAt - startAt;
    }
    return null;
}

/** 提取 assistant 消息 turn 的结束时间（毫秒时间戳）：优先 finishAt，回退 startAt；老任务在反序列化时已迁移。 */
function getAssistantTurnEndTimestamp(message) {
    const execution = message?.metadata?.execution;
    if (typeof execution?.finishAt === 'number') return execution.finishAt;
    if (typeof execution?.startAt === 'number') return execution.startAt;
    return null;
}

/**
 * 流式思考预览的尾部切片：预览区始终滚动钉底展示最新内容，
 * 只写尾部可将每帧 DOM 写入与文本排版成本从 O(累计长度) 降到 O(切片长度)。
 * 切片按行边界对齐，避免首行显示半截内容。
 */
function sliceReasoningPreviewTail(text) {
    const value = text || '';
    if (value.length <= TASKVIEW_REASONING_PREVIEW_TAIL_CHARS) return value;
    const tail = value.slice(-TASKVIEW_REASONING_PREVIEW_TAIL_CHARS);
    const newlineIndex = tail.indexOf('\n');
    return newlineIndex >= 0 ? tail.slice(newlineIndex + 1) : tail;
}

/**
 * 终端工具卡片的开合态归一化。主进程渲染的卡片固定带 open（工具渲染层不应感知
 * GUI 输出模式），这里在渲染前按当前模式改写：极简模式收起、详细模式展开。
 *
 * 只重写 class 含 terminal-tool 的 <details> 开标签，[^>]* 不会跨过标签进入 body。
 */
const TERMINAL_CARD_DETAILS_TAG_RE = /<details\b([^>]*\bclass="[^"]*\bterminal-tool(?=[\s"])[^"]*"[^>]*)>/g;

/** 任意 <details> 开标签：判断是否还有非终端卡片需要归位开合态。 */
const DETAILS_OPEN_TAG_RE = /<details\b[^>]*>/g;

class TaskView extends HTMLElement {
    // 全局侧边栏状态：跨任务共享
    static rightSidebarExpanded = false;
    static rightSidebarWidth = 380;

    get isEmbedded() {
        return this.hasAttribute('embedded');
    }

    get _currentGoal() {
        return this._goalController.currentGoal;
    }

    set _currentGoal(value) {
        this._goalController.currentGoal = value;
    }

    get _goalRefreshTimer() {
        return this._goalController.refreshTimer;
    }

    set _goalRefreshTimer(value) {
        this._goalController.refreshTimer = value;
    }

    get _goalLiveRefreshTimer() {
        return this._goalController.liveRefreshTimer;
    }

    set _goalLiveRefreshTimer(value) {
        this._goalController.liveRefreshTimer = value;
    }

    get _goalRefreshPending() {
        return this._goalController.refreshPending;
    }

    set _goalRefreshPending(value) {
        this._goalController.refreshPending = value;
    }

    get _pendingGoalSupplementMessages() {
        return this._goalController.pendingSupplementMessages;
    }

    set _pendingGoalSupplementMessages(value) {
        this._goalController.pendingSupplementMessages = value;
    }

    get _consumedGoalSupplementPendingItems() {
        return this._goalController.consumedSupplementPendingItems;
    }

    set _consumedGoalSupplementPendingItems(value) {
        this._goalController.consumedSupplementPendingItems = value;
    }

    get _pendingGoalEditMessage() {
        return this._goalController.pendingEditMessage;
    }

    set _pendingGoalEditMessage(value) {
        this._goalController.pendingEditMessage = value;
    }
    constructor() {
        super();

        // 每个任务独立的侧边栏状态
        this._rightSidebarExpanded = false;
        this._rightSidebarWidth = DEFAULT_RIGHT_SIDEBAR_WIDTH;
        this._workspaceFocusLayout = new WorkspaceFocusLayoutController({
            getPanel: () => this.querySelector(`#task-${this.task_id}-artifacts`),
            getDefaultPanelWidth: () => `${this._rightSidebarWidth || DEFAULT_RIGHT_SIDEBAR_WIDTH}px`,
            getMaxPanelWidth: () => this._getMaxRightSidebarWidth(),
            shouldSuppressAnimation: () => this._shouldSuppressIncrementalRender(),
            collapseNavigation: () => {
                document.dispatchEvent(
                    new CustomEvent('sidebar-collapse-request', {
                        detail: { collapsed: true, persist: false },
                        bubbles: true
                    })
                );
            },
            isNavigationCollapsed: () => isSidebarCollapsed(),
            expandNavigation: () => {
                document.dispatchEvent(
                    new CustomEvent('sidebar-collapse-request', {
                        detail: { collapsed: false, persist: false },
                        bubbles: true
                    })
                );
            },
            onTransitionStart: (panelWidth) => {
                this._freezeLayoutForSidebarTransition(this._resolveRightSidebarWidthPx(panelWidth));
            },
            onTransitionEnd: () => this._releaseLayoutFrozenForSidebarTransition()
        });
        this.addEventListener(WORKSPACE_FOCUS_LAYOUT_CHANGE_EVENT, this._workspaceFocusLayout.handleChange);
        this.addEventListener('office-return-to-sidebar', () => {
            if (this._rightSidebarExpanded) return;
            const panel = this._getRightSidebarEl();
            if (!panel) return;
            this._expandRightSidebar(panel, this.querySelector(`#task-${this.task_id}-resizer`));
            this._updateSidebarToggleIcon(true);
        });
        this.addEventListener(PANEL_FULLSCREEN_CHANGE_EVENT, (event) => {
            this._workspaceFocusLayout.setPanelFullscreen(event.detail);
        });

        this.task_id = null;
        this._goalController = new GoalController(this, { getTranslator: () => taskViewT });
        this.widget_id = crypto.randomUUID();
        /** @type {HTMLDivElement | null} */
        this.history_container = null;
        /** @type {string | null} */
        this.subscription_id = null;
        /** @type {number} 用于丢弃组件卸载后才完成的异步初始化。 */
        this._connectionEpoch = 0;
        this.auto_scrolling_to_bottom = true;
        this.task_status = 'waiting';
        /** @type {Array} 当前任务级待办 */
        this._taskTodos = [];
        /** @type {Array} 全局待办 */
        this._globalTodos = [];
        /** @type {Function | null} 取消全局待办订阅 */
        this._globalTodosUnsubscribe = null;
        /** @type {Function | null} 取消任务级待办订阅 */
        this._taskTodosUnsubscribe = null;
        /** @type {Function | null} 取消 workspace-changed 监听 */
        this._workspaceChangedHandler = null;
        /** @type {import('./toolbar.ts').ElasticToolbarWidget | null} */
        this._toolbar = null;
        /** @type {Function | null} */
        this._taskListUpdateHandler = null;
        /** @type {string | null} 任务指定的工作空间路径 */
        this._taskWorkspace = null;
        /** @type {string} 任务名称（用于工作空间选择器标题） */
        this._taskName = '';
        /** @type {number} 当前模型上下文窗口大小（tokens） */
        this._modelContextSize = 0;
        /** @type {string | null} 当前已加载上下文大小的模型别名 */
        this._contextSizeModel = null;
        this._contextSizeRequestId = 0;
        /** @type {{p: number, t: number} | null} 任务内最近一次真实 usage（输入/总计），流式估算的基线 */
        this._contextUsageBaseline = null;
        /** @type {Map<string, HTMLElement>} 缓存活跃的 message container 元素 */
        this._messageContainerCache = new Map();
        this._assistantProgressBuffer = new AssistantProgressBuffer((progress) => {
            if (this._shouldSuppressIncrementalRender()) return;
            // 兜底丢弃隐藏边界上的 50ms pending 快照（push 在隐藏前、定时器到期在
            // 隐藏后）。丢弃必须登记补齐标记：窗口冻结期间被丢弃的一切渲染工作
            // 都由恢复可见时的一次 reload 全量恢复
            if (this._isWindowRenderFrozen()) {
                this._backgroundUpdateGate.markPendingReload();
                return;
            }
            const historyContainer = this.getHistoryContainer();
            if (!historyContainer) return;
            this._renderAssistantProgress(progress, historyContainer);
            this.tryScrollToEnd();
        });
        // 窗口隐藏（最小化/完全遮挡）但本视图仍活跃时冻结渲染工作：后台期间
        // backgroundThrottling 只节流 timer/rAF，IPC 到达后的 DOM 工作照常执行，
        // 持续积攒渲染债务；窗口置前时合成器恢复被积压债务阻塞，表现为回前台
        // 数秒不响应。冻结期间跳过的更新由恢复可见时的一次 reload 全量补齐。
        this._backgroundUpdateGate = new BackgroundUpdateGate(
            () => !this._isWindowRenderFrozen(),
            () => void this.refreshTaskMemoryIfNeeded(undefined, true)
        );
        /** @type {number | null} 滚动跟随的 rAF id（同一帧内多次更新合并为一次跟随） */
        this._scrollRafId = null;
        /** @type {number} 视图进入后台不可见的时间戳；0 表示可见。用于后台超时释放。 */
        this._viewHiddenAt = 0;
        /** @type {number | null} 节流过程区内部滚动的 rAF id */
        this._processScrollFollowRafId = null;
        /** @type {Map<string, {root: HTMLElement, targetKey: string}>} */
        this._pendingProcessScrollFollowTargets = new Map();
        /** @type {BrowserPip | null} 浏览器画中画浮窗 */
        this._browserPip = null;
        /** @type {number | null} 侧边栏收起后延迟显示画中画的定时器 */
        this._browserPipShowTimer = null;
        /** @type {number | null} 浏览器空闲销毁倒计时 */
        this._browserIdleTimer = null;
        /** @type {Array<{id: string, message: string, attachedFilePaths: string[], attachedImages: string[]}>} 消息队列 */
        this.messageQueue = [];
        /** @type {Map<string, number>} */
        this._returnedInputOrder = new Map();
        this._queuedSubmissionIds = new WeakMap();
        this._queueEditInFlight = false;
        this.pendingUserInputs = [];
        this._steeringTurnId = null;
        /** @type {boolean} 正在执行 sendQueueMessageImmediately 流程 */
        this._immediateQueueSending = false;
        this._queueAutoSendPaused = false;
        this._manualStopPending = false;
        this._inputQueueRevision = 0;
        /** @type {Map<string, Set<number>>} 跟踪已渲染的用户消息 part（message_id → part_index 集合），防止重复渲染 */
        this._renderedUserParts = new Map();
        /**
         * @type {Map<string, {value: string, rawText: string}>} 用户消息编辑草稿（按 message_id 索引）。
         * 编辑态因失焦退出时内容不丢弃而是暂存于此，消息下方挂出「这里有你的编辑草稿」胶囊供恢复。
         * 只存在于本视图实例内：任务视图被销毁（切换任务释放、关闭应用）时草稿随之丢弃。
         */
        this._userMessageEditDrafts = new Map();
        this._activeUserMessageEdit = null;
        this._userMessageEditInFlight = false;
        /** @type {Map<string, Array<object>>} 增量消息的完整 part 快照。 */
        this._assistantPartsByMessage = new Map();
        /** @type {Map<string, {isRunning: boolean}>} assistant 输出重绘所需的渲染状态。 */
        this._assistantRenderStateByMessage = new Map();
        /** @type {Map<string, object>} assistant 输出的按 item 渲染计划（增量渲染定位尾部用）。 */
        this._assistantOutputPlanByMessage = new Map();
        /** @type {Map<string, Map<string, boolean>>} 模式切换期间不可见 disclosure 的展开状态。 */
        this._assistantDisclosureStateByMessage = new Map();
        /** @type {Map<string, boolean>} 极简运行态是否展开了当前消息的执行过程。 */
        this._assistantRunningDetails = new Map();
        /** @type {boolean} 是否正在执行 reload()，用于暂停订阅回调的 DOM 操作 */
        this._reloading = false;
        /** @type {number} reload 版本号，用于丢弃过期 reload 的后续操作 */
        this._reloadVersion = 0;
        /** reload 重建 DOM 期间到达、待重放的任务更新（流式快照按 key 去重，防积压）。 */
        this._deferredTaskUpdates = new DeferredTaskUpdateQueue();
        this._replayingTaskUpdates = false;
        /** @type {((progress: object) => void) | null} 当前订阅的统一更新处理器。 */
        this._taskUpdateHandler = null;
        /** @type {Array<object>} 当前任务的完整持久化消息列表，DOM 只渲染其中的尾部窗口。 */
        this._historyMessages = [];
        /** @type {number|null} 最近一次 assistant turn 的本地完成时间，用于隐藏历史消息场景下的时间戳兜底。 */
        this._lastAssistantCompletedAt = null;
        /** @type {Array<object>} 当前任务持久化的 goal evaluation 记录，用 message anchor 插入历史上下文。 */
        this._historyGoalEvaluationRecords = [];
        /** @type {number} 当前已经渲染的最早持久化消息下标。 */
        this._historyRenderStartIndex = 0;
        /** @type {boolean} 防止顶部滚动连续触发重复补载。 */
        this._loadingOlderHistory = false;
        /**
         * 输出速度统计 - 消息级累计状态（跨 part 保留，工具 part 不清零）：
         * messageTokens 为消息内所有生成 part 的 CJK 加权估算 token 数（浮点累计），
         * 用于无 usage 时估算「已输出 / 总计」；messageUsage 记录本消息最近一次真实 usage，
         * 用于估算基线；usageOffset 为 usage 首达时的 token 序列校准偏移
         * （估算→真实切换保持连续，速度不跳变）；
         * samples 为滑动窗口测速样本（{t, seq}，seq 为消息级累计 token 序列值）。
         * @type {{messageId: string, messageTokens: number, messageUsage: {p: number, c: number, t: number} | null, messageTokensAtUsage: number, usageOffset: number | null, samples: Array<{t: number, seq: number}>} | null}
         */
        this._speedMessageState = null;
        /**
         * 输出速度统计 - part 级锚点（reasoning/text）：仅用于维护 messageTokens 的跨 part
         * 累计基线；scanCounted/scanTokens 为当前 part 文本的增量扫描缓存（流式快照为
         * 全量累积，每帧只扫新增尾巴）；速度测速与锚点时间解耦（消息级滑动窗口），
         * part 切换 / 工具插入不再造成速度断供。
         * @type {{key: string, partTokens: number, baseMessageTokens: number, scanCounted: number, scanTokens: number} | null}
         */
        this._speedPartState = null;
    }

    static isCompactBoundaryMessage(message) {
        return Boolean(message) && message.role === 'compact_separator';
    }

    static isRenderableHistoryMessage(message) {
        if (!message) return false;
        if (message.role === 'user') {
            return shouldRenderUserHistoryMessage(message);
        }
        if (message.role === 'assistant') {
            return Array.isArray(message.content) && message.content.length > 0;
        }
        return TaskView.isCompactBoundaryMessage(message);
    }

    static getMessageRenderedHtmlCharLength(message) {
        if (!message) return 0;
        if (message.role === 'user') {
            return getRenderableUserParts(message, message.content).reduce(
                (total, part) => total + String(part?.rendered || '').length,
                0
            );
        }
        if (message.role === 'assistant') {
            const parts = Array.isArray(message.content) ? message.content : [];
            return parts.reduce((total, part) => total + String(part?.rendered || '').length, 0);
        }
        return 0;
    }

    static findHistoryBatchStart(messages, endIndex) {
        const boundedEnd = Math.max(0, Math.min(endIndex, messages.length));
        let renderedCount = 0;
        let renderedHtmlChars = 0;
        let startIndex = boundedEnd;

        for (let i = boundedEnd - 1; i >= 0; i--) {
            const message = messages[i];
            const renderable = TaskView.isRenderableHistoryMessage(message);
            const messageHtmlChars = renderable ? TaskView.getMessageRenderedHtmlCharLength(message) : 0;
            const hasLoadedAtLeastOneMessage = renderedCount > 0;
            const exceedsMessageLimit = renderedCount >= TASKVIEW_HISTORY_BATCH_MESSAGE_LIMIT;
            const exceedsHtmlLimit = renderedHtmlChars + messageHtmlChars > TASKVIEW_HISTORY_BATCH_HTML_CHAR_LIMIT;

            if (renderable && hasLoadedAtLeastOneMessage && (exceedsMessageLimit || exceedsHtmlLimit)) {
                break;
            }

            startIndex = i;

            if (renderable) {
                renderedCount += 1;
                renderedHtmlChars += messageHtmlChars;
            }
        }

        return startIndex;
    }

    _programmaticScrolling = false;

    /**
     * @type {{ container: HTMLElement, timer: ReturnType<typeof setTimeout> } | null}
     * 平滑滚动到「滚动到底部」的在途动画状态：非 null 表示跟随被挂起。
     */
    _smoothScroll = null;

    /** @type {number} 最近一次用户主动滚动输入的时间戳，用于区分缩放等引起的被动 scroll。 */
    _lastUserScrollTs = 0;

    _lastUserScrollDirection = 0;

    /** @type {((e: KeyboardEvent) => void) | null} document 级键盘滚动意图监听，组件销毁时移除。 */
    _historyScrollKeydownHandler = null;

    /** @type {ResizeObserver | null} 聊天区尺寸变化监听：布局变化（侧边栏展开/收起等）后保持底部锁定。 */
    _historyResizeObserver = null;

    /** @type {{ element: HTMLElement, width: string } | null} 冻结中的对话历史节点与原始行内宽度；未冻结时为 null。 */
    _frozenChatHistory = null;

    /** @type {HTMLElement | null} 冻结中的右侧面板宿主；未冻结时为 null。 */
    _frozenArtifactsEl = null;

    /** @type {((e: TransitionEvent) => void) | null} 尚未结束的面板宽度过渡收尾回调。 */
    _sidebarTransitionHandler = null;

    /** @type {ReturnType<typeof setTimeout> | null} 兜底收尾定时器：过渡事件不触发时按动画时长强制收尾。 */
    _sidebarTransitionFallback = null;

    /** @type {number | null} 冻结释放的兜底定时器（过渡事件不触发时使用）。 */
    _sidebarFreezeReleaseTimer = null;

    setAutoScrollingToBottom(auto_scrolling_to_bottom) {
        if (auto_scrolling_to_bottom && this._chatFind?.visible) return;
        this.auto_scrolling_to_bottom = auto_scrolling_to_bottom;
        const scrollControls = this.querySelector('#taskview-scroll-controls');
        if (auto_scrolling_to_bottom) {
            scrollControls?.classList.add('hidden');
        } else {
            scrollControls?.classList.remove('hidden');
        }
    }

    /** 记录一次用户主动滚动输入（滚轮/触摸/滚动键），缩放等被动滚动不应调用。 */
    _markUserScrollIntent(direction = 0) {
        this._conversationJumpInProgress = false;
        this._lastUserScrollTs = Date.now();
        this._lastUserScrollDirection = direction;
        // 用户开始自己滚动 → 放弃在途的平滑滚动动画，避免动画继续拽向底部
        this._abortSmoothScrollOnUserIntent();
    }

    /** 判断最近是否刚发生过用户主动滚动，避免把缩放引起的被动 scroll 当作手动离开底部。 */
    _hasRecentUserScrollIntent() {
        return Date.now() - this._lastUserScrollTs < 300;
    }

    /**
     * 判断键盘事件目标是否位于预览区域（右侧边栏、画中画浮窗）。
     * 这些区域拥有独立的滚动容器，其中的键盘滚动（PageDown/方向键等）
     * 作用于预览内容而非聊天历史，不应被标记为聊天区滚动意图——
     * 否则放大预览时滚动预览内容会把聊天区的底部锁定误解除。
     */
    _isKeydownInPreviewArea(target) {
        if (!target || typeof target.closest !== 'function') return false;
        // 右侧边栏（task-artifacts 宿主，含其 shadow DOM 内的键盘事件）
        const artifacts = this.querySelector(`#task-${this.task_id}-artifacts`);
        if (artifacts && artifacts.contains(target)) return true;
        // 浏览器画中画浮窗
        if (target.closest('.browser-pip')) return true;
        return false;
    }

    getHistoryContainer() {
        if (this.history_container === null) {
            this.history_container = this.querySelector('#taskview-chat-history');
        }
        return this.history_container;
    }

    renderUserPart(part) {
        if (part.type === 'image_url') {
            return `<div class="flex flex-col items-end"><div class="od-user-image-group"><div class="od-user-image-container">${part.rendered}</div></div></div>`;
        }
        if (part.type === 'file') {
            return `<div class="self-end max-w-[340px]">${part.rendered}</div>`;
        }
        return `<div class="flex flex-col items-end min-w-0"><div class="od-user-msg"><div class="${TaskView.USER_PART_CLASS_MAP[part.type] || ''}">${part.rendered}</div></div></div>`;
    }

    renderUserMessage(user_message) {
        const rawAttr = user_message.rawText ? ` data-raw-text="${escapeHtml(user_message.rawText)}"` : '';
        const metaRowHtml = TaskView.buildMsgMetaRow('user', user_message.timestamp, user_message.message_id);

        const parts = getRenderableUserParts(user_message, user_message.content);
        let inner = '';
        for (const part of parts) {
            inner += this.renderUserPart(part);
        }
        inner += metaRowHtml;

        return `<div id="user-msg-${escapeHtml(user_message.message_id)}" class="od-user-msg-container" data-message-id="${escapeHtml(user_message.message_id)}"${rawAttr}>${inner}</div>`;
    }

    createPendingGoalSupplementMessage(content, supplementId) {
        return this._goalController.createPendingGoalSupplementMessage(content, supplementId);
    }

    renderPendingContextEchoMessage(message, options = {}) {
        const text = String(options.text ?? message?.message ?? message?.objective ?? '').trim();
        if (!text) return '';
        const id = escapeHtml(String(message?.id || crypto.randomUUID()));
        const type = escapeHtml(String(options.type || message?.type || 'context'));
        const rawAttr = ` data-raw-text="${escapeHtml(text)}"`;
        // 回显只是还没进入 chat_context 的占位条目，id 是渲染进程临时生成的，
        // 不能当成消息 id 传给消息菜单，否则"重新执行"会报 user message ... not found
        const metaRowHtml = TaskView.buildMsgMetaRow('user', message?.timestamp);
        return `
            <div id="pending-context-${id}" class="od-user-msg-container od-pending-context-entry" data-pending-context-id="${id}" data-pending-context-type="${type}"${rawAttr}>
                ${this.renderUserPart(createRenderedTextPartFromPlainText(text))}
                ${metaRowHtml}
            </div>
        `;
    }

    renderPendingGoalSupplementMessage(message) {
        return this._goalController.renderPendingGoalSupplementMessage(message);
    }

    appendPendingGoalSupplementMessage(message) {
        return this._goalController.appendPendingGoalSupplementMessage(message);
    }

    renderConsumedGoalSupplementMessage(message) {
        return this._goalController.renderConsumedGoalSupplementMessage(message);
    }

    createPendingGoalEditMessage(type, objective, goalId, taskId = this.task_id, goalRevision, options = {}) {
        return this._goalController.createPendingGoalEditMessage(
            type,
            objective,
            goalId,
            taskId,
            goalRevision,
            options
        );
    }

    renderPendingGoalEditMessage(message) {
        return this._goalController.renderPendingGoalEditMessage(message);
    }

    appendPendingGoalEditMessage(message) {
        return this._goalController.appendPendingGoalEditMessage(message);
    }

    showPendingGoalSupplement(content, supplementId) {
        return this._goalController.showPendingGoalSupplement(content, supplementId);
    }

    showPendingGoalEdit(type, objective, goalId, taskId = this.task_id, goalRevision = 0, options = {}) {
        return this._goalController.showPendingGoalEdit(type, objective, goalId, taskId, goalRevision, options);
    }

    _syncPendingGoalEditToArtifacts() {
        return this._goalController.syncPendingGoalEditToArtifacts();
    }

    showPendingSlashGoalCommand() {
        return this._goalController.showPendingSlashGoalCommand();
    }

    removePendingGoalSupplementForIds(supplementIds) {
        return this._goalController.removePendingGoalSupplementForIds(supplementIds);
    }

    _transitionGoalSupplementToConsumed(message) {
        return this._goalController.transitionGoalSupplementToConsumed(message);
    }

    clearPendingGoalSupplements() {
        return this._goalController.clearPendingGoalSupplements();
    }

    /** 当 LLM 开始输出时，移除所有处于过渡状态的 supplement 回显。 */
    resolvePendingGoalSupplements() {
        return this._goalController.resolvePendingGoalSupplements();
    }

    removePendingGoalEditByGoalId(goalId) {
        return this._goalController.removePendingGoalEditByGoalId(goalId);
    }

    resolvePendingGoalEditFromSummary(goal) {
        return this._goalController.resolvePendingGoalEditFromSummary(goal);
    }

    static formatRelativeTime(timestamp) {
        const now = Date.now();
        const diff = now - timestamp;
        const minutes = Math.floor(diff / 60000);
        const hours = Math.floor(diff / 3600000);

        if (minutes < 1) return taskViewT('renderer.taskview.time.justNow');
        if (minutes < 60) return taskViewT('renderer.taskview.time.minutesAgo', { minutes });
        if (hours < 24) return taskViewT('renderer.taskview.time.hoursAgo', { hours });

        const d = new Date(timestamp);
        const pad = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    _assistantMetaRow(timestamp, messageId) {
        return TaskView.buildMsgMetaRow('assistant', timestamp, messageId, this.allowFork !== false);
    }

    static buildMsgMetaRow(role, timestamp, messageId, allowFork = true) {
        if (!timestamp) return '';
        const timeHtml = `<span class="od-msg-timestamp">${TaskView.formatRelativeTime(timestamp)}</span>`;
        // 没有真实消息 id 的占位回显（如待消费的 goal 补充消息）不提供消息操作：
        // 它还没有进入 chat_context，重新发送/编辑/重新执行都找不到对应消息。
        if (!messageId) return `<div class="od-msg-meta-row">${timeHtml}</div>`;
        const escapedId = escapeHtml(messageId);
        const copyLabel = taskViewT('renderer.taskview.action.copy');
        const continueLabel = taskViewT('renderer.taskview.action.continueFromHere');
        const copyBtn = `<button class="od-msg-action-btn" type="button" data-action="copy" data-message-id="${escapedId}">${COPY_ICON_SVG}<span class="od-msg-action-label">${copyLabel}</span></button>`;
        let menuHtml;
        if (role === 'assistant') {
            const regenLabel = taskViewT('renderer.taskview.action.regenerate');
            const forkLabel = taskViewT('renderer.taskview.action.fork');
            // "从这里继续对话"对助手消息是"删掉这条回复之后的内容，再接着往下写"，不是重新执行这条消息
            const continueHint = escapeHtml(taskViewT('renderer.taskview.menu.continueAssistantHint'));
            const regenBtn = `<button class="od-msg-action-btn" type="button" data-action="regenerate" data-message-id="${escapedId}">${REGENERATE_ICON_SVG}<span class="od-msg-action-label">${regenLabel}</span></button>`;
            const continueBtn = `<button class="od-msg-action-btn" type="button" data-action="continue" data-message-id="${escapedId}" title="${continueHint}">${CONTINUE_FROM_HERE_ICON_SVG}<span class="od-msg-action-label">${continueLabel}</span></button>`;
            const forkBtn = `<button class="od-msg-action-btn" type="button" data-action="fork" data-message-id="${escapedId}">${FORK_ICON_SVG}<span class="od-msg-action-label">${forkLabel}</span></button>`;
            menuHtml = `${copyBtn}${regenBtn}${continueBtn}${allowFork ? forkBtn : ''}`;
        } else {
            const editLabel = taskViewT('renderer.taskview.action.edit');
            const resendLabel = taskViewT('renderer.taskview.action.resend');
            const resubmitHint = escapeHtml(taskViewT('renderer.taskview.menu.continueHint'));
            const resendHint = escapeHtml(taskViewT('renderer.taskview.menu.resendHint'));
            const editBtn = `<button class="od-msg-action-btn" type="button" data-action="edit" data-message-id="${escapedId}">${EDIT_ICON_SVG}<span class="od-msg-action-label">${editLabel}</span></button>`;
            const resubmitBtn = `<button class="od-msg-action-btn" type="button" data-action="resubmit" data-message-id="${escapedId}" title="${resubmitHint}">${CONTINUE_FROM_HERE_ICON_SVG}<span class="od-msg-action-label">${continueLabel}</span></button>`;
            const resendBtn = `<button class="od-msg-action-btn" type="button" data-action="resend" data-message-id="${escapedId}" title="${resendHint}">${RESEND_ICON_SVG}<span class="od-msg-action-label">${resendLabel}</span></button>`;
            menuHtml = `${copyBtn}${editBtn}${resubmitBtn}${resendBtn}`;
        }
        return `<div class="od-msg-meta-row">${timeHtml}<div class="od-msg-hover-menu">${menuHtml}</div></div>`;
    }

    static _msgConfirmCardSeq = 0;

    /**
     * 会丢失后续消息的动作（重新生成 / 用户消息的从这里继续对话）的就地二次确认卡片。
     * 卡片插在 meta row 上方而不是放进 hover 菜单，避免鼠标一移出按钮菜单收起把确认框带走；
     * 也不占用按钮下方悬浮标签的留白。
     */
    static buildMsgConfirmCard(action, messageId) {
        const textId = `od-msg-confirm-text-${++TaskView._msgConfirmCardSeq}`;
        const message = escapeHtml(taskViewT('renderer.taskview.confirm.overwriteMessages'));
        const continueText = escapeHtml(taskViewT('renderer.taskview.confirm.continue'));
        const cancelText = escapeHtml(taskViewT('renderer.taskview.confirm.cancel'));
        return `<div class="od-msg-confirm-card" role="alertdialog" aria-modal="true" aria-labelledby="${textId}" data-confirm-action="${escapeHtml(action)}" data-confirm-message-id="${escapeHtml(messageId)}"><span class="od-msg-confirm-text" id="${textId}">${message}</span><span class="od-msg-confirm-actions"><button class="od-msg-confirm-btn od-msg-confirm-btn--cancel" type="button" data-confirm-choice="cancel">${cancelText}</button><button class="od-msg-confirm-btn od-msg-confirm-btn--continue" type="button" data-confirm-choice="continue">${continueText}</button></span></div>`;
    }

    static USER_PART_CLASS_MAP = {
        text: 'bg-transparent markdown-body'
    };

    static REASONING_UPDATE_FALLBACK_MS = 250;

    static SPINNER_SVG = `<i class="fa-solid fa-circle-notch fa-spin"></i>`;

    /**
     * CJK 字符 token 权重（0.7 = 7/10），与后端 token-estimation.ts 折中口径一致
     * （DeepSeek ≈0.6 token/字，GPT cl100k ≈1.0 token/字）。
     */
    static CJK_TOKEN_WEIGHT = 0.7;
    /** 非 CJK 字符 token 权重：约 4 字符 1 token（2 的幂，整数计数乘法精确）。 */
    static OTHER_TOKEN_WEIGHT = 0.25;

    /** CJK 相关 Unicode 区段：符号标点、假名、统一表意文字及扩展 A、谚文、兼容表意、全角形式。 */
    static CJK_CODE_POINT_RANGES = [
        [0x3000, 0x303f],
        [0x3040, 0x30ff],
        [0x3400, 0x4dbf],
        [0x4e00, 0x9fff],
        [0xac00, 0xd7af],
        [0xf900, 0xfaff],
        [0xff00, 0xffef]
    ];

    static isCjkCharCode(code) {
        const ranges = TaskView.CJK_CODE_POINT_RANGES;
        for (let i = 0; i < ranges.length; i++) {
            if (code < ranges[i][0]) return false;
            if (code <= ranges[i][1]) return true;
        }
        return false;
    }

    /** CJK 加权文本 token 估算（全量口径，与后端 estimateTextTokens 一致；流式路径请走增量扫描）。 */
    static estimateTextTokensWeighted(text) {
        if (!text) return 0;
        let cjkCount = 0;
        let otherCount = 0;
        for (let i = 0; i < text.length; i++) {
            if (TaskView.isCjkCharCode(text.charCodeAt(i))) cjkCount++;
            else otherCount++;
        }
        return Math.ceil(cjkCount * TaskView.CJK_TOKEN_WEIGHT + otherCount * TaskView.OTHER_TOKEN_WEIGHT);
    }

    /** 输出速度滑动窗口时长（ms）：速度代表该窗口内的最新 decode 速率 */
    static SPEED_WINDOW_MS = 3000;
    /** 相邻样本间隔超过该值视为 decode 断流（工具执行 / 长停顿），速度窗口从断点重算。
     *  取值需大于慢速输出的合法 progress 间隔（思考输出可达秒级/帧），否则窗口被反复
     *  误重置，速度永远停留在冷却期无法产出。 */
    static SPEED_WINDOW_MAX_GAP_MS = 3000;
    /** 窗口时间跨度不足该值时不产出速度（流式首帧冷却，避免单帧抖动） */
    static SPEED_MIN_SPAN_MS = 500;
    /** 滑动窗口样本数上限（防止长流式会话样本无限增长） */
    static SPEED_WINDOW_MAX_SAMPLES = 120;

    static normalizeUsageToken(value) {
        return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
    }

    static getUsageDisplayTokens(usage) {
        return {
            promptTokens: TaskView.normalizeUsageToken(usage?.prompt_tokens),
            completionTokens: TaskView.normalizeUsageToken(usage?.completion_tokens),
            totalTokens: TaskView.normalizeUsageToken(usage?.total_tokens)
        };
    }

    static hasDisplayableUsage(usage) {
        if (!usage) return false;
        const { completionTokens, totalTokens } = TaskView.getUsageDisplayTokens(usage);
        return completionTokens > 0 || totalTokens > 0;
    }

    static createWaitingAssistantPlaceholderHtml() {
        const label = escapeHtml(taskViewT('renderer.taskview.thinking'));
        return `
        <div class="waiting-usage-placeholder od-assistant-msg-container flex items-start">
            <div class="px-2 bg-transparent w-full">
                <div class="od-thinking-placeholder od-inline-toolcall-container" role="status" aria-live="polite">
                    <div class="flex items-center gap-1.5 min-w-0">
                        <i class="fa-solid fa-circle-notch fa-spin shrink-0 text-slate-400 text-xs"></i>
                        <span class="shrink-0 text-slate-500 text-xs">${label}</span>
                    </div>
                </div>
            </div>
        </div>
        `;
    }

    /**
     * Create attribution analysis status indicator HTML.
     * Shown in the chat stream when AgentGate is performing malicious skill attribution analysis,
     * similar to the "deep thinking" indicator for reasoning.
     */
    static createAttributionStatusHtml() {
        const label = escapeHtml(taskViewT('agentgate.attribution.status'));
        return `
        <div class="od-attribution-placeholder od-assistant-msg-container flex items-start" data-attribution-status="active">
            <div class="px-2 bg-transparent w-full">
                <div class="od-inline-toolcall-container" role="status" aria-live="polite">
                    <div class="flex items-center gap-1.5 min-w-0">
                        <i class="fa-solid fa-shield-halved shrink-0 text-amber-500 text-xs"></i>
                        <i class="fa-solid fa-circle-notch fa-spin shrink-0 text-amber-400 text-xs"></i>
                        <span class="shrink-0 text-slate-500 text-xs">${label}</span>
                    </div>
                </div>
            </div>
        </div>
        `;
    }

    static hasAssistantOutputAfterLatestUser(historyContainer) {
        const children = Array.from(historyContainer.children);
        let latestUserIndex = -1;
        children.forEach((child, index) => {
            if (child.classList.contains('od-user-msg-container')) {
                latestUserIndex = index;
            }
        });

        for (let i = latestUserIndex + 1; i < children.length; i++) {
            const child = children[i];
            if (
                !child.classList.contains('od-assistant-msg-container') ||
                child.classList.contains('waiting-usage-placeholder')
            ) {
                continue;
            }
            const contentEl =
                child.querySelector('div[id^="message-content-"]') ||
                Array.from(child.querySelectorAll('div[id^="message-"]')).find(
                    (el) => !el.id.startsWith('message-container-')
                );
            if (contentEl && (contentEl.children.length > 0 || contentEl.textContent.trim().length > 0)) {
                return true;
            }
        }
        return false;
    }

    static hasGoalEditReminderAfterLatestAssistant(messages) {
        return hasGoalEditReminderAfterLatestAssistant(messages);
    }

    static isWaitingForAssistantReply(taskStatus, goal, messages) {
        return isWaitingForAssistantReply(taskStatus, goal, messages);
    }

    static canShowWaitingAssistantPlaceholder(taskStatus, goal) {
        return canShowWaitingAssistantPlaceholder(taskStatus, goal);
    }

    static formatContextRatioText(totalTokens, contextSize) {
        if (contextSize <= 0 || totalTokens <= 0) return '';
        const ratio = totalTokens / contextSize;
        const pctNum = ratio * 100;
        if (pctNum > 100) {
            // 占比超过 100% 意味着回复的 token 数大于当前配置的上下文窗口。常见原因：
            // 切换到更小上下文窗口的模型，或在设置中手动把上下文长度设得很小。此时仍展示
            // 真实比值并标注已超限，而非把数值截断成 100%，便于用户察觉窗口配置偏小。
            const pct = pctNum.toFixed(1);
            return taskViewT('renderer.taskview.usage.contextRatioExceeded', { pct });
        }
        return taskViewT('renderer.taskview.usage.contextRatio', { pct: pctNum.toFixed(1) });
    }

    static formatUsageHtml(usage, contextSize, isStreaming = false, speed = null, speedEstimated = false) {
        if (!TaskView.hasDisplayableUsage(usage)) return '';
        const { promptTokens, completionTokens, totalTokens } = TaskView.getUsageDisplayTokens(usage);
        const titleParts = taskViewT('renderer.taskview.usage.title', {
            input: promptTokens,
            output: completionTokens,
            total: totalTokens
        });
        const speedSuffix = TaskView.formatSpeedSuffix(speed, speedEstimated);
        const displayText = TaskView.formatUsageDisplayText(completionTokens, totalTokens, contextSize, speedSuffix);
        const spinnerDisplay = isStreaming ? '' : 'display:none;';
        return `<span class="message-usage text-xs text-gray-400 mt-3 flex items-center gap-1" title="${titleParts}" data-prompt-tokens="${promptTokens}" data-completion-tokens="${completionTokens}" data-total-tokens="${totalTokens}" data-streaming="${isStreaming}" data-speed-value="${speed ?? ''}" data-speed-estimated="${speedEstimated ? 'true' : 'false'}"><span class="usage-spinner" style="${spinnerDisplay}">${TaskView.SPINNER_SVG}</span><span class="usage-text">${displayText}</span></span>`;
    }

    /** 组装 usage 胶囊的展示文本（已输出词数 + 速度内联 + 总计 + 上下文占比）。 */
    static formatUsageDisplayText(completionTokens, totalTokens, contextSize, speedText = '') {
        const ratioText = TaskView.formatContextRatioText(totalTokens, contextSize);
        return taskViewT('renderer.taskview.usage.display', {
            output: completionTokens,
            total: totalTokens,
            ratio: ratioText,
            speed: speedText
        });
    }

    /**
     * 速度后缀文案：estimated 为 true 时加 ≈ 前缀（速度来自 CJK 加权估算序列，
     * 非 usage 检查点推进的精确值），与真实 usage 驱动的速度区分口径。
     */
    static formatSpeedSuffix(speed, estimated = false) {
        if (speed == null || speed === '') return '';
        return taskViewT(
            estimated === true ? 'renderer.taskview.usage.speedEstimated' : 'renderer.taskview.usage.speed',
            { speed }
        );
    }

    /**
     * 实例级最近测速缓存（task_id → 最近一次窗口测速）。仅存内存，实例关闭即消失：
     * 任务切换 / reload 重建 DOM 后，历史渲染与流式恢复路径据此回读最近 decode 数据，
     * 让速度信息在实例存续期内持续可见。
     * @type {Map<string, {speed: number, estimated: boolean, messageId: string}>}
     */
    static RECENT_SPEED_BY_TASK = new Map();

    static rememberRecentSpeed(taskId, entry) {
        if (!taskId || !entry || typeof entry.speed !== 'number') return;
        TaskView.RECENT_SPEED_BY_TASK.set(taskId, entry);
    }

    static getRecentSpeed(taskId) {
        if (!taskId) return null;
        return TaskView.RECENT_SPEED_BY_TASK.get(taskId) ?? null;
    }

    /**
     * Update the live preview and hidden full content of a streaming reasoning block.
     * Also updates the elapsed time display in real-time.
     */
    static updateReasoningPreview(el, text) {
        if (!el) return;
        // 已完成（finalize 过）的块不再接受流式更新：插队中断后旧回合的
        // 残余 progress 可能晚到，若在此重新启动计时器，已 finalize 的
        // 思考块会继续计时，出现"两个思考块同时活跃同时计时"。
        if (el.classList.contains('reasoning-completed')) return;
        // _reasoningTextLength 存加权估算 token（与 usage 胶囊同口径），供耗时行展示
        el._reasoningTextLength = TaskView.estimateTextTokensWeighted(text || '');
        el._reasoningFullText = text || '';
        el._reasoningFullStale = true;

        // Time display refresh (created once per element)
        if (!el._refreshReasoningTime) {
            el._refreshReasoningTime = () => {
                if (el.classList.contains('reasoning-completed')) return;
                const startTime = parseInt(el.dataset.reasoningStart || '0', 10);
                if (startTime > 0) {
                    const elapsed = Math.max(0, Math.floor((Date.now() - startTime) / 1000));
                    const timeEl = el.querySelector('.reasoning-time');
                    if (timeEl) {
                        const nextText = `（${formatReasoningElapsedTime(elapsed, el._reasoningTextLength || 0)}）`;
                        // 只在文案变化时写入，避免每秒 setInterval 与每帧内容更新
                        // 反复设置相同文本，触发无谓的 DOM 写入与布局。
                        if (timeEl.textContent !== nextText) {
                            timeEl.textContent = nextText;
                        }
                    }
                }
            };
        }

        // Start per-second timer on first call
        if (!el._reasoningTimeInterval) {
            el._refreshReasoningTime();
            el._reasoningTimeInterval = setInterval(el._refreshReasoningTime, 1000);
        }

        // Refresh time display on every content update (real-time char count)
        el._refreshReasoningTime();

        const tailText = sliceReasoningPreviewTail(text);

        // Bubble mode: update bubble content
        const bubbleContent = el.querySelector('.reasoning-bubble-content');
        if (bubbleContent) {
            // 流式快照会同时经由 scheduleReasoningPreviewUpdate（RAF 合并）与本函数
            // （_syncReasoningTimers 的兜底同步）到达，内容多数重复；textContent 相同
            // 时跳过写入与 scrollTop 读取，避免每快照一次无谓的 DOM 写 + 强制布局。
            if (bubbleContent.textContent !== tailText) {
                bubbleContent.textContent = tailText;
                const bubble = el.querySelector('.reasoning-bubble');
                if (bubble) {
                    bubble.scrollTop = bubble.scrollHeight;
                }
            }
            return;
        }

        // Inline mode: update preview content and keep it pinned to the newest
        // reasoning text so the user can watch the thinking progress live instead
        // of staring at a frozen head of the preview (clipped by max-height).
        const previewContent = el.querySelector('.reasoning-preview-content');
        if (previewContent) {
            if (previewContent.textContent !== tailText) {
                previewContent.textContent = tailText;
                const previewArea = el.querySelector('.reasoning-preview-area');
                if (previewArea) {
                    previewArea.scrollTop = previewArea.scrollHeight;
                }
            }
        }

        // 展开的全文区（详细模式 / 用户手动展开）是当前可见的思考窗口，必须随快照
        // 推进；折叠态全文区在布局树之外（display:none），维持零写入、finalize 回填。
        // 追加采用前缀增量：快照按累计文本推送且快照间为前缀关系，新文本与已渲染
        // 文本一致或为其后缀延伸时只 appendData 增量，每帧成本 O(delta) 而非 O(全文)。
        const fullContent = el.querySelector('.reasoning-content');
        if (fullContent && el.classList.contains('reasoning-expanded')) {
            const renderedText = fullContent.textContent || '';
            const nextText = text || '';
            let changed = false;
            if (nextText.length > renderedText.length && nextText.startsWith(renderedText)) {
                // 快照是已渲染文本的延伸：只写增量（每帧成本 O(delta) 而非 O(全文)）
                const delta = nextText.slice(renderedText.length);
                const textNode = fullContent.firstChild;
                if (textNode && typeof textNode.appendData === 'function') {
                    textNode.appendData(delta);
                } else {
                    fullContent.textContent = nextText;
                }
                changed = true;
            } else if (renderedText !== nextText) {
                // 快照回退/改写（如插队重发）：整段重写对齐；快照重复时两者相等，跳过写入
                fullContent.textContent = nextText;
                changed = true;
            }
            if (changed) {
                // 与简洁模式预览相同的钉底语义：仅当用户没有向上滚离底部时跟随，
                // 阈值与 _captureProcessScrollFollowState 的底部判定保持一致
                const fullArea = el.querySelector('.reasoning-full-area');
                if (
                    fullArea &&
                    fullArea.scrollHeight - fullArea.scrollTop - fullArea.clientHeight <=
                        PROCESS_INNER_SCROLL_BOTTOM_THRESHOLD_PX
                ) {
                    fullArea.scrollTop = fullArea.scrollHeight;
                }
            }
        }

        // 折叠态全文节点不在流式期间写入，见 finalizeReasoningBlock 的回填。
    }

    /**
     * Schedule a deferred update of a streaming reasoning block.
     *
     * Reasoning models stream tokens far faster than the renderer can meaningfully
     * repaint. Updating the DOM synchronously on every token floods the main thread
     * (full-text textContent writes + layout reads), which is what makes the UI feel
     * stuck while the model is "thinking". Coalescing to one update per animation
     * frame caps the per-frame cost regardless of token rate; the final text is
     * flushed when the block is finalized.
     *
     * RAF alone is not enough: Chromium suspends `requestAnimationFrame` while the
     * page is hidden / the window is backgrounded (Electron backgroundThrottling),
     * which would freeze the preview even though the elapsed-time counter (driven by
     * setInterval) keeps ticking. A fallback timer therefore guarantees the preview
     * keeps advancing at a bounded rate regardless of visibility.
     */
    static scheduleReasoningPreviewUpdate(el, text) {
        if (!el) return;
        el._pendingReasoningText = text;
        // 已有一个排队的更新（RAF 或兜底定时器）则合并，避免每个 token 一次 DOM 写入。
        if (el._reasoningPreviewRaf !== undefined || el._reasoningFallbackTimer !== undefined) return;

        const apply = () => {
            if (el._reasoningPreviewRaf !== undefined) {
                cancelAnimationFrame(el._reasoningPreviewRaf);
                el._reasoningPreviewRaf = undefined;
            }
            if (el._reasoningFallbackTimer !== undefined) {
                clearTimeout(el._reasoningFallbackTimer);
                el._reasoningFallbackTimer = undefined;
            }
            const pending = el._pendingReasoningText;
            if (pending === undefined) return;
            el._pendingReasoningText = undefined;
            TaskView.updateReasoningPreview(el, pending);
        };

        // RAF：前台高频合并，每动画帧最多一次。
        el._reasoningPreviewRaf = requestAnimationFrame(apply);
        // 兜底：RAF 被挂起（后台/不可见）时仍保证内容推进；与 RAF 竞争，先到先执行。
        el._reasoningFallbackTimer = setTimeout(apply, TaskView.REASONING_UPDATE_FALLBACK_MS);
    }

    /**
     * Immediately apply any deferred reasoning text and cancel the pending frame.
     * Called when a reasoning block is finalized so its collapsed/full content is
     * complete even if the last token arrived without a subsequent animation frame.
     */
    static flushReasoningPreview(el) {
        if (!el) return;
        if (el._reasoningPreviewRaf !== undefined) {
            cancelAnimationFrame(el._reasoningPreviewRaf);
            el._reasoningPreviewRaf = undefined;
        }
        if (el._reasoningFallbackTimer !== undefined) {
            clearTimeout(el._reasoningFallbackTimer);
            el._reasoningFallbackTimer = undefined;
        }
        const pending = el._pendingReasoningText;
        if (pending !== undefined) {
            el._pendingReasoningText = undefined;
            TaskView.updateReasoningPreview(el, pending);
        }
    }

    /**
     * Transition a reasoning block from active (streaming) to completed state.
     * Calculates elapsed time, hides preview, shows toggle button.
     */
    static finalizeReasoningBlock(el) {
        if (!el || el.classList.contains('reasoning-completed')) return;

        // Flush any deferred streaming text so the finalized block is complete.
        TaskView.flushReasoningPreview(el);

        // 折叠期间全文区跳写，这里一次性回填，保证完成后展开可见完整内容
        // （历史长时这是把全文逐帧写入布局树改为仅一次写入的关键）。
        if (el._reasoningFullStale && el._reasoningFullText !== undefined) {
            const fullContent = el.querySelector('.reasoning-content');
            if (fullContent) {
                fullContent.textContent = el._reasoningFullText;
            }
            const bubbleContent = el.querySelector('.reasoning-bubble-content');
            if (bubbleContent) {
                bubbleContent.textContent = el._reasoningFullText;
            }
            el._reasoningFullStale = false;
        }
        const reasoningContent = el.querySelector('.reasoning-content, .reasoning-bubble-content');
        const reasoningHtml = renderReasoningMarkdown(reasoningContent?.textContent || '');
        if (reasoningHtml !== undefined) reasoningContent.innerHTML = reasoningHtml;

        // Clear the per-second time interval
        if (el._reasoningTimeInterval) {
            clearInterval(el._reasoningTimeInterval);
            el._reasoningTimeInterval = null;
        }

        el.classList.remove('reasoning-active');
        el.classList.add('reasoning-completed');

        // Bubble mode: auto-hide the bubble after a short delay
        const bubble = el.querySelector('.reasoning-bubble');
        if (bubble && el.isConnected) {
            setTimeout(() => {
                if (
                    el.classList.contains('reasoning-completed') &&
                    !el.classList.contains('reasoning-bubble-pinned') &&
                    !el.matches(':hover')
                ) {
                    bubble.classList.add('reasoning-bubble-hidden');
                    el.classList.remove('reasoning-content-visible');
                }
            }, 1000);
        }

        // Hide preview area (inline mode)
        const previewArea = el.querySelector('.reasoning-preview-area');
        if (previewArea) previewArea.style.display = 'none';

        // Calculate and display final elapsed time
        const startTime = parseInt(el.dataset.reasoningStart || '0', 10);
        if (startTime > 0) {
            const elapsed = Math.max(0, Math.floor((Date.now() - startTime) / 1000));
            const timeEl = el.querySelector('.reasoning-time');
            if (timeEl) {
                timeEl.textContent = `（${formatReasoningElapsedTime(elapsed, el._reasoningTextLength || 0)}）`;
            }
        }

        // Reset toggle text (collapsed state = empty)
        const toggle = el.querySelector('.reasoning-toggle');
        if (toggle) toggle.textContent = '';

        // Stop icon breathing animation
        const icon = el.querySelector('.reasoning-header i.fa-lightbulb');
        if (icon) icon.classList.remove('reasoning-icon-breathing');
    }

    // DOM morph 逻辑已提取到 ../utils/dom-morph.js，此处保留静态方法以兼容现有调用
    static morphDomChildren = morphDomChildren;

    /**
     * 在文本 part 元素末尾追加流式闪烁光标。
     * 光标注入到最后一个块级文本元素（p / li / h1-h6 / blockquote 等）内部，
     * 使得光标紧跟在文字末尾而非另起一行。
     */
    static _appendStreamCursor(el) {
        if (!el) return;
        const lastChild = el.lastElementChild;
        const cursorHtml = '<span class="stream-cursor" aria-hidden="true"></span>';
        if (lastChild && /^(P|LI|H[1-6]|BLOCKQUOTE|TD|TH|DD|DT)$/.test(lastChild.tagName)) {
            lastChild.insertAdjacentHTML('beforeend', cursorHtml);
        } else {
            el.insertAdjacentHTML('beforeend', cursorHtml);
        }
    }

    static createReasoningPartHtml(
        rendered,
        isStreaming = false,
        partIndex = -1,
        elapsedSeconds = null,
        expandedOverride,
        disclosureKey = '',
        startedAt = null
    ) {
        const text = rendered || '';
        const escaped = escapeHtml(text);
        const completedHtml = isStreaming ? escaped : (renderReasoningMarkdown(text) ?? escaped);
        const title = escapeHtml(taskViewT('reasoning.card.title'));
        const stateClass = isStreaming ? 'reasoning-active' : 'reasoning-completed';
        const iconBreathClass = isStreaming ? ' reasoning-icon-breathing' : '';
        const streamingAttribute = isStreaming ? ` data-streaming-part-index="${partIndex}"` : '';
        // 优先使用后端 part.startedAt：全量重建/reload 时起点不随渲染时刻归零
        const reasoningStart =
            typeof startedAt === 'number' && Number.isFinite(startedAt) && startedAt > 0 ? startedAt : null;
        const timingAttribute = isStreaming ? ` data-reasoning-start="${reasoningStart ?? Date.now()}"` : '';
        const disclosureAttribute = disclosureKey
            ? ` data-reasoning-disclosure-key="${escapeHtml(disclosureKey)}"`
            : '';
        const timeText = isStreaming
            ? reasoningStart != null
                ? `（${formatReasoningElapsedTime(Math.max(0, Math.floor((Date.now() - reasoningStart) / 1000)), TaskView.estimateTextTokensWeighted(text || ''))}）`
                : ''
            : elapsedSeconds != null
              ? `（${formatReasoningElapsedTime(elapsedSeconds, TaskView.estimateTextTokensWeighted(text || ''))}）`
              : '';
        const expanded = typeof expandedOverride === 'boolean' ? expandedOverride : getDefaultExpanded(guiOutputMode);

        if (guiReasonDisplayMode === 'bubble') {
            const bubbleOpen = isStreaming || expanded;
            const wrapperExpandedClass =
                expanded && !isStreaming ? ' reasoning-bubble-pinned reasoning-content-visible' : '';
            const bubbleHiddenClass = bubbleOpen ? '' : ' reasoning-bubble-hidden';
            return `
                <div class="reasoning-block-od od-inline-toolcall-container ${stateClass}${wrapperExpandedClass}"${timingAttribute}${disclosureAttribute}>
                    <div class="reasoning-header flex items-center gap-1.5 min-w-0 cursor-pointer select-none py-0.5">
                        <i class="fa-regular fa-lightbulb${iconBreathClass} shrink-0 text-slate-400 text-xs"></i>
                        <span class="shrink-0 text-slate-500 text-xs">${title}</span>
                        <span class="reasoning-time text-xs text-slate-400 shrink-0">${timeText}</span>
                    </div>
                    <div class="reasoning-bubble compact-scroll${bubbleHiddenClass}">
                        <div class="reasoning-bubble-content text-[11px] leading-relaxed whitespace-pre-wrap"${streamingAttribute}>${isStreaming ? escapeHtml(sliceReasoningPreviewTail(text)) : completedHtml}</div>
                    </div>
                </div>`;
        }

        const previewHtml =
            isStreaming && !expanded
                ? `<div class="reasoning-preview-area"><div class="reasoning-preview-content px-3 pb-1.5 text-slate-500 text-[11px] leading-relaxed whitespace-pre-wrap"${streamingAttribute}>${escapeHtml(sliceReasoningPreviewTail(rendered))}</div></div>`
                : '';
        const fullStreamingAttribute = isStreaming ? ` data-streaming-part-index="${partIndex}"` : '';
        const wrapperExpandedClass = expanded ? ' reasoning-expanded reasoning-content-visible' : '';
        // 详细模式展开的全文区是用户唯一可见的思考窗口，流式时必须直接携带
        // 初始快照文本；折叠态仍保持空白，等 finalize 一次性回填（长历史性能优化）。
        const fullText = isStreaming ? (expanded ? escaped : '') : completedHtml;
        return `
            <div class="reasoning-block-od od-inline-toolcall-container ${stateClass}${wrapperExpandedClass}"${timingAttribute}${disclosureAttribute}>
                <div class="reasoning-header flex items-center gap-1.5 min-w-0 cursor-pointer select-none py-0.5">
                    <i class="fa-regular fa-lightbulb${iconBreathClass} shrink-0 text-slate-400 text-xs"></i>
                    <span class="shrink-0 text-slate-500 text-xs">${title}</span>
                    <span class="reasoning-time text-xs text-slate-400 shrink-0">${timeText}</span>
                </div>
                ${previewHtml}
                <div class="reasoning-full-area" data-reasoning-scroll-key="${partIndex}"><div class="reasoning-content px-3 pb-2 text-slate-500 text-[11px] leading-relaxed whitespace-pre-wrap"${fullStreamingAttribute}>${fullText}</div></div>
            </div>`;
    }

    static _plainTextFromHtml(value) {
        const container = document.createElement('div');
        container.innerHTML = String(value || '');
        return (container.textContent || '').replace(/\s+/g, ' ').trim();
    }

    static _toolDisplayName(tool) {
        // 后端 toRenderJSON 实时推送当前语言下的显示名；旧数据无该字段时回退协议名
        const name = typeof tool?.display_name === 'string' ? tool.display_name.trim() : '';
        return name || tool?.tool_name || '';
    }

    static _compactProcessPhrase(value, maxLength = 18) {
        const plainText = TaskView._plainTextFromHtml(value);
        const phrase = plainText.split(/[，,。！？!?；;]/, 1)[0].trim();
        const characters = Array.from(phrase);
        if (characters.length <= maxLength) return phrase;
        return `${characters
            .slice(0, maxLength - 1)
            .join('')
            .trim()}…`;
    }

    static _truncateProcessSummary(value, maxLength = 40) {
        const characters = Array.from(value);
        if (characters.length <= maxLength) return value;
        return `${characters
            .slice(0, maxLength - 1)
            .join('')
            .trim()}…`;
    }

    static _processSummary(item) {
        const entries = item.entries || [];
        const tools = entries.filter((entry) => entry.type === 'tool').flatMap((entry) => entry.tools || []);
        const displayNames = Array.from(new Set(tools.map((tool) => TaskView._toolDisplayName(tool)).filter(Boolean)));
        const toolNames = Array.from(new Set(displayNames.map((name) => TaskView._compactProcessPhrase(name, 12))));
        let toolSummary = '';
        const summarizeTools = (names) => {
            const listedNames = names
                .slice(0, 2)
                .join(taskViewT('renderer.taskview.output.processSummary.listSeparator'));
            return taskViewT('renderer.taskview.output.processSummary.usedTools', {
                tools: listedNames,
                count: tools.length
            });
        };
        if (toolNames.length > 0) {
            toolSummary = summarizeTools(toolNames);
        }
        const reasoningSummary = item.hasReasoning ? taskViewT('renderer.taskview.output.deepReasoning') : '';
        const combine = () =>
            reasoningSummary && toolSummary
                ? taskViewT('renderer.taskview.output.processSummary.combined', {
                      reasoning: reasoningSummary,
                      tools: toolSummary
                  })
                : reasoningSummary || toolSummary || taskViewT('renderer.taskview.output.processSummary');
        let summary = combine();
        if (Array.from(summary).length > 40 && toolNames.length > 1) {
            toolSummary = summarizeTools(toolNames.slice(0, 1));
            summary = combine();
        }
        return TaskView._truncateProcessSummary(summary);
    }

    /**
     * 统计当前连续工具调用块中已完成的工具调用（status 非 pending/running），
     * 供运行中的思考/调用状态块展示"已调用 N 个工具"。
     * 块边界：倒序扫描，遇到可见正文（text/error）即停止——更早的工具属于上一块，不计入；
     * reasoning 属于当前块，不作为边界。
     * @returns {{ count: number, names: string[] }} count 为调用次数，names 为去重压缩后的显示名
     */
    static _collectDoneToolStats(parts) {
        let count = 0;
        const names = new Set();
        for (let index = (parts || []).length - 1; index >= 0; index -= 1) {
            const part = parts[index];
            if (!part) continue;
            if (part.type === 'tool_call') {
                for (const tc of part.toolcalls || []) {
                    if (tc.status === 'pending' || tc.status === 'running') continue;
                    count += 1;
                    const name = TaskView._toolDisplayName(tc);
                    if (name) names.add(TaskView._compactProcessPhrase(name, 12));
                }
                continue;
            }
            if (part.type === 'reasoning') continue;
            if (String(part.rendered ?? part.text ?? '').trim()) break;
        }
        return { count, names: Array.from(names).slice(0, 2) };
    }

    /**
     * 判断 <details> 是否展开。
     *
     * 浏览器里 `open` 是布尔属性且与 property 双向反射，直接用 property 最准；
     * 但非浏览器 DOM 实现（单测用的 linkedom 等）可能不实现该 property，此时退回
     * 属性读取；测试里直接给 property 赋值的场景也由第一分支覆盖。
     */
    static _isDetailsOpen(card) {
        if (typeof card?.open === 'boolean') return card.open;
        return card?.hasAttribute?.('open') === true;
    }

    /** 当前文本选区是否落在给定子树内（避免增量重建打断用户拖选）。 */
    static _isSelectionInside(root) {
        try {
            const selection = document.getSelection?.();
            if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;
            for (let index = 0; index < selection.rangeCount; index += 1) {
                const range = selection.getRangeAt(index);
                if (root.contains(range.startContainer) || root.contains(range.endContainer)) return true;
            }
        } catch {
            // 无选区 API 或跨 realm 的实现按"没有选区"处理
        }
        return false;
    }

    _captureProcessDisclosureState(root) {
        const state = new Map();
        root?.querySelectorAll?.('[data-disclosure-key]').forEach((toggle) => {
            state.set(toggle.dataset.disclosureKey, toggle.getAttribute('aria-expanded') === 'true');
        });
        root?.querySelectorAll?.('[data-reasoning-disclosure-key]').forEach((block) => {
            state.set(
                block.dataset.reasoningDisclosureKey,
                block.classList.contains('reasoning-expanded') || block.classList.contains('reasoning-bubble-pinned')
            );
        });
        root?.querySelectorAll?.('details.terminal-tool[data-terminal-card-key]').forEach((card) => {
            state.set(card.dataset.terminalCardKey, TaskView._isDetailsOpen(card));
        });
        // 工具卡片内的其它 <details>（子任务卡、自定义可折叠卡等）：工具渲染层固定输出
        // open，不记录用户手动收起的话，下一次全量渲染会把卡片弹回展开。
        root?.querySelectorAll?.('details[data-tool-details-key]').forEach((card) => {
            state.set(card.dataset.toolDetailsKey, TaskView._isDetailsOpen(card));
        });
        return state;
    }

    /**
     * 取当前消息的合并开合态：已持久化的状态 + 当前 DOM 上用户的最新操作。
     *
     * 运行中极简模式会把当前过程块整块替换成状态行，卡片临时离开 DOM；只从 DOM
     * 捕获会让这些节点的开合态丢失，下次重新挂载时回到默认值。
     */
    _collectDisclosureState(messageId, root) {
        const state = this._assistantDisclosureStateByMessage.get(messageId) || new Map();
        for (const [key, expanded] of this._captureProcessDisclosureState(root)) {
            state.set(key, expanded);
        }
        this._assistantDisclosureStateByMessage.set(messageId, state);
        return state;
    }

    /**
     * 丢掉消息内已不存在的开合态 key。
     *
     * 流式期间卡片可能整块离场（极简运行态的过程块被状态行取代），这些 key 必须
     * 保留；消息定型后 DOM 已经稳定，此时清掉残留 key，避免 index 型 key 在卡片
     * 结构变化后把旧开合态套到新卡片上，也让长会话的 map 不无限增长。
     */
    _pruneDisclosureState(messageId, root) {
        const state = this._assistantDisclosureStateByMessage.get(messageId);
        if (!state || !root) return;
        const liveKeys = new Set(this._captureProcessDisclosureState(root).keys());
        for (const key of [...state.keys()]) {
            if (!liveKeys.has(key)) state.delete(key);
        }
    }

    _syncReasoningTimers(root) {
        if (!root?.isConnected) return;
        root?.querySelectorAll?.('.reasoning-block-od.reasoning-active').forEach((block) => {
            const content = block.querySelector('[data-streaming-part-index]');
            TaskView.updateReasoningPreview(block, content?.textContent || '');
        });
        this._syncRunningStatusTimeTicker();
    }

    /**
     * 状态行"已思考 xx 秒"的秒级刷新：复用思考块的同步时机挂载一个共享 interval，
     * 逐条静默重写时间段文本（时间每秒变化，不重播淡入）。root 断开时自动清理。
     */
    _syncRunningStatusTimeTicker() {
        if (!this.isConnected) {
            this._stopRunningStatusTimeTicker();
            return;
        }
        const refresh = () => {
            if (!this.isConnected) {
                this._stopRunningStatusTimeTicker();
                return;
            }
            this.querySelectorAll('.od-running-status[data-reasoning-status-start]').forEach((statusEl) => {
                const messageId = statusEl.dataset.messageId;
                const startTime = parseInt(statusEl.dataset.reasoningStatusStart || '0', 10);
                if (!messageId || !startTime) return;
                const timeEl = statusEl.querySelector('.od-running-status-time span');
                if (!timeEl) return;
                const elapsed = Math.max(0, Math.floor((Date.now() - startTime) / 1000));
                const nextText = taskViewT('renderer.taskview.output.status.thinkingTime', {
                    time: formatReasoningElapsedTime(elapsed)
                });
                if (timeEl.textContent !== nextText) {
                    timeEl.textContent = nextText;
                }
            });
        };
        // 仅在存在思考状态行时保持 interval，思考结束/状态切换后自动停止
        if (!this.querySelector('.od-running-status[data-reasoning-status-start]')) {
            this._stopRunningStatusTimeTicker();
            return;
        }
        if (!this._runningStatusTimeInterval) {
            this._runningStatusTimeInterval = setInterval(refresh, 1000);
        }
        refresh();
    }

    _stopRunningStatusTimeTicker() {
        if (this._runningStatusTimeInterval) {
            clearInterval(this._runningStatusTimeInterval);
            this._runningStatusTimeInterval = null;
        }
    }

    /**
     * 把主进程渲染的终端工具卡片 HTML 改写为当前 GUI 输出模式期望的开合态。
     *
     * 工具渲染层固定输出 open 的 <details>，不应感知 GUI 模式；展开态由渲染层在
     * 这里统一归一：极简模式收起（避免展开块内层层滚动条），详细模式展开。
     * disclosureState 里记录了用户的手动开合，优先于模式默认值，保证流式重渲染
     * 不会把用户刚展开的卡片又折回去。
     *
     * 卡片按渲染位置（消息 → part → 卡序）标识并写入 data-terminal-card-key：
     * 直接取工具 HTML 里的 id 会拿到 HTML 转义后的文本，与 DOM dataset 解码后的
     * 值对不上；位置 key 两端同源，且同一 part 的卡片只增不改、顺序稳定。
     */
    static _applyTerminalCardDisclosure(html, disclosureState, messageId, partIndex) {
        const source = String(html || '');
        if (!source.includes('terminal-tool')) return source;
        let cardIndex = 0;
        return source.replace(TERMINAL_CARD_DETAILS_TAG_RE, (_match, attrs) => {
            const key = `${messageId}-terminal-card-${partIndex}-${cardIndex}`;
            cardIndex += 1;
            const stored = disclosureState?.get(key);
            const expanded = stored === undefined ? getDefaultExpanded(guiOutputMode) : stored === true;
            // open 是布尔属性：只剥离独立成词的它，属性值里的 "open" 因两侧是引号
            // 而不会被 (?=\s|$) 命中。
            const cleaned = attrs.replace(/(^|\s)open(?=\s|$)/, '$1').replace(/\s+$/, '');
            const keyAttribute = ` data-terminal-card-key="${escapeHtml(key)}"`;
            return expanded ? `<details${cleaned}${keyAttribute} open>` : `<details${cleaned}${keyAttribute}>`;
        });
    }

    /** 按布尔值改写 <details> 的 open 属性（部分 DOM 实现不反射 open property）。 */
    static _setDetailsOpen(card, expanded) {
        if (expanded) {
            card.setAttribute('open', '');
        } else {
            card.removeAttribute('open');
        }
    }

    /** 是否为终端工具卡片（开合态由字符串阶段的 _applyTerminalCardDisclosure 负责）。 */
    static _isTerminalCardDetails(card) {
        return card.hasAttribute('data-terminal-card-key') || card.classList.contains('terminal-tool');
    }

    /** 收集一张工具卡片内所有 <details>（根节点自身 + 后代，文档顺序）。 */
    static _collectCardDetails(root) {
        if (!root) return [];
        const own = root.tagName === 'DETAILS' ? [root] : [];
        return [...own, ...root.querySelectorAll('details')];
    }

    /**
     * 工具卡片内可折叠卡片的稳定 key。
     *
     * 只由「toolcall id + 卡内非终端序号」决定，不含 partIndex：同一 toolcall 只属于
     * 一个 part，增删其它 part 不会让已有卡片换 key。全量渲染与流式整卡替换共用
     * 这一个口径，开合态才对得上。
     */
    static _toolDetailsKey(messageId, toolcallId, index) {
        return `${messageId}-tool-details-${toolcallId}-${index}`;
    }

    /**
     * 给一张工具卡片内的可折叠卡片归位：非终端卡补稳定 key，全部卡片按 resolveOpen
     * 写回开合态。终端卡的 key 在字符串阶段已写好，这里不覆盖。
     *
     * @param {Element[]} cards 文档顺序的 <details>（含终端卡）
     * @param {object} options
     * @param {string} options.messageId
     * @param {string} options.toolcallId
     * @param {(card: Element, key: string, position: number) => (boolean|undefined)} options.resolveOpen
     *   返回 true/false 覆盖开合态；返回 undefined 表示沿用卡片自带的开合态
     */
    static _syncToolCardDetails(cards, options) {
        const { messageId, toolcallId, resolveOpen } = options;
        let index = 0;
        cards.forEach((card, position) => {
            const terminal = TaskView._isTerminalCardDetails(card);
            const key = terminal
                ? card.getAttribute('data-terminal-card-key') || ''
                : TaskView._toolDetailsKey(messageId, toolcallId, index);
            if (!terminal) {
                index += 1;
                card.setAttribute('data-tool-details-key', key);
            }
            const expanded = resolveOpen?.(card, key, position);
            if (typeof expanded === 'boolean') TaskView._setDetailsOpen(card, expanded);
        });
    }

    /**
     * 整卡替换前把 live 卡片的开合态搬到 fresh 卡片上，并补齐稳定 key。
     *
     * 工具渲染层固定输出 open，直接替换会把用户手动收起的卡片弹回展开。终端卡按
     * data-terminal-card-key 精确匹配（key 由 part + 卡序决定，卡内结构变化也不漂移）；
     * 其余卡片按「toolcall 内非终端序号」算 key（与全量渲染同一口径），匹配不到时
     * 退回文档顺序，保证至少不会整体弹回展开。
     */
    static _alignCardDetailsState(liveCard, freshCard, options = {}) {
        const { messageId = '', toolcallId = '' } = options;
        const liveCards = TaskView._collectCardDetails(liveCard);
        const liveByKey = new Map();
        for (const card of liveCards) {
            const key = card.getAttribute('data-terminal-card-key') || card.getAttribute('data-tool-details-key');
            if (key) liveByKey.set(key, card);
        }
        TaskView._syncToolCardDetails(TaskView._collectCardDetails(freshCard), {
            messageId,
            toolcallId,
            resolveOpen: (card, key, position) => {
                const matched = (key && liveByKey.get(key)) || liveCards[position];
                return matched ? TaskView._isDetailsOpen(matched) : undefined;
            }
        });
    }

    /** 是否还有非终端 <details> 需要归位（终端卡已在字符串阶段处理完）。 */
    static _hasNonTerminalDetails(source) {
        const tags = source.match(DETAILS_OPEN_TAG_RE);
        if (!tags) return false;
        // 判定口径与 _isTerminalCardDetails 保持一致：属性缺失但 class 命中时同样是终端卡，
        // 否则会白跑一次 DOM 解析
        return tags.some((tag) => !tag.includes('data-terminal-card-key') && !/\bterminal-tool\b/.test(tag));
    }

    /**
     * 工具卡片内非终端 <details>（子任务卡、自定义可折叠卡等）的开合态归位。
     *
     * 与终端卡片同一类问题：主进程渲染层固定输出 open，前端每次全量重渲染
     * （新增 part、切模式、终态替换）都会把用户手动收起的卡片重新展开。这里解析
     * 一次 HTML，按 toolcall 根定位卡片、打上稳定 key 并写回开合态，使 morph /
     * innerHTML 替换后的节点保持用户选择。
     *
     * 调用方是整个「过程块」而不是单个 entry：块内所有卡片共用一次解析，并且只在
     * 确实存在非终端 <details> 时才解析，避免给常见工具卡片增加无谓开销。
     */
    static _applyToolCardDetailsDisclosure(html, disclosureState, messageId) {
        const source = String(html || '');
        if (!source.includes('data-toolcall-id') || !TaskView._hasNonTerminalDetails(source)) return source;

        // 用 div 而不是 <template>：容器需要可回读的序列化结果（template.content
        // 的修改不一定反映到 innerHTML），这里只做字符串级改写，不挂载到文档。
        const container = document.createElement('div');
        container.innerHTML = source;
        container.querySelectorAll('[data-toolcall-id]').forEach((root) => {
            const toolcallId = root.getAttribute('data-toolcall-id');
            if (!toolcallId) return;
            TaskView._syncToolCardDetails(TaskView._collectCardDetails(root), {
                messageId,
                toolcallId,
                resolveOpen: (card, key) => {
                    const stored = disclosureState?.get(key);
                    return stored === undefined ? undefined : stored === true;
                }
            });
        });
        return container.innerHTML;
    }

    /**
     * 渲染单个过程 entry，并包一层增量定位容器。
     *
     * 容器固定 `display: contents`，不生成盒子，布局与直接平铺 entry 完全一致；
     * `data-od-entry-key` 让过程块能按 entry 粒度做增量更新（见 _patchKeyedChildren）。
     *
     * @param {boolean} hasCompactBoundary 由块级传入：boundary 是消息级状态，
     *   逐 entry 重复查历史消息会退化成 O(entries × 历史长度)
     */
    _renderProcessEntry(entry, messageId, disclosureState, options = {}, hasCompactBoundary = false) {
        const html = this._renderProcessEntryContent(entry, messageId, disclosureState, options);
        const partAttribute = hasCompactBoundary ? ` data-output-part-index="${entry.partIndex}"` : '';
        return `<div class="od-process-entry" data-od-entry-key="${escapeHtml(entry.key)}"${partAttribute}>${html}</div>`;
    }

    /**
     * 渲染一个过程块的全部 entry。
     *
     * 返回拼接后的 HTML 与逐 entry 的渲染结果：后者供增量渲染按 entry 定位，
     * 卡片开合态归位在块级统一做一次（见 _applyToolCardDetailsDisclosure）。
     */
    _renderProcessEntries(item, messageId, disclosureState, options = {}) {
        // 由块外（本帧渲染入口）一次性传入，块内所有 entry 共用同一个判定
        const hasCompactBoundary = options.compactBoundary === true;
        const rendered = item.entries.map((entry) => ({
            key: entry.key,
            html: this._renderProcessEntry(entry, messageId, disclosureState, options, hasCompactBoundary)
        }));
        const rawHtml = rendered.map((entry) => entry.html).join('');
        const html = TaskView._applyToolCardDetailsDisclosure(rawHtml, disclosureState, messageId);
        if (html === rawHtml) return { html, entries: rendered };
        // 单 entry 块（一个工具卡最常见）：整块 HTML 就是该 entry 容器的序列化结果，
        // 不必再解析一次再切分
        if (rendered.length === 1) return { html, entries: [{ key: rendered[0].key, html }] };
        // 归位会重新序列化整块 HTML，逐 entry 的边界随属性改写漂移；重新解析一次
        // 按容器切分，保证 entries 与最终 HTML 严格同源。
        const template = document.createElement('template');
        template.innerHTML = html;
        // 只认顶层容器：卡片内容里若出现同名 class 的结构，不能让它冒充 entry
        const containers = [...template.content.children].filter((element) =>
            element.classList.contains('od-process-entry')
        );
        // 顶层必须「只有 entry 容器」：数量对不上说明有文本/其它节点混在里面，
        // 此时 entries 拼接与最终 HTML 不再等价，退回整块比较（entries 置空）。
        // 用 childNodes 计数代替逐段拼接比较，避免每帧为校验再拼一遍整块 HTML。
        if (containers.length !== rendered.length || template.content.childNodes.length !== containers.length) {
            return { html, entries: null };
        }
        return {
            html,
            entries: containers.map((container, index) => ({
                key: rendered[index]?.key ?? container.getAttribute('data-od-entry-key') ?? `entry-${index}`,
                html: container.outerHTML
            }))
        };
    }

    _renderProcessEntryContent(entry, messageId, disclosureState, options = {}) {
        if (entry.type === 'reasoning') {
            // 已完成消息（isRunning === false）中即使 part 残留 streaming 标记，也必须按
            // 已完成渲染：否则历史折叠内容里的推理块会保持 reasoning-active 并重新启动
            // 每秒计时器（data-reasoning-start 被设置为当前时间），出现"早已完成的内容
            // 还在持续计时"。运行中消息（isRunning === true）才允许流式布局。
            // getFullTask / assistant_replace 的 DTO 不带 streaming 字段：运行中消息末尾
            // 带后端未固化起点 startedAt 的 reasoning part 同样按流式卡渲染以延续计时；
            // 非末尾未固化 part（如 ACP 直接追加 tool part）不按流式处理。
            const startedAt = entry.part?.startedAt;
            const hasLiveStart =
                entry.partIndex === options.lastPartIndex &&
                typeof startedAt === 'number' &&
                Number.isFinite(startedAt) &&
                startedAt > 0;
            const streaming = options.isRunning === false ? false : entry.part?.streaming === true || hasLiveStart;
            // reasoning 正文优先 content 字段（后端真实字段），text/rendered 为旧数据与
            // 历史兼容（rendered 对 reasoning 恒等于 content 的纯文本）
            const content = streaming
                ? (entry.part?.content ?? entry.part?.text ?? entry.part?.rendered)
                : entry.part?.rendered;
            const disclosureKey = `${messageId}-reasoning-${entry.partIndex}`;
            return TaskView.createReasoningPartHtml(
                content,
                streaming,
                entry.partIndex,
                entry.part?.elapsedSeconds,
                options.forceReasoningCollapsed === true
                    ? false
                    : options.forceExpanded === true
                      ? true
                      : disclosureState?.get(disclosureKey),
                disclosureKey,
                entry.part?.startedAt
            );
        }
        // 终端卡的开合态是纯字符串改写；非终端卡需要 DOM 解析，统一放到过程块级
        // 做一次（见 _renderProcessEntries）。
        return TaskView._applyTerminalCardDisclosure(entry.part?.rendered, disclosureState, messageId, entry.partIndex);
    }

    /**
     * 组装过程块的渲染结果。
     *
     * 过程块按「外壳 + entries + 外壳」三段保存：外壳未变就可以只针对 entries
     * 做 keyed diff，不必整块重建（见 _patchKeyedChildren）。
     */
    static _composeProcessItem(headHtml, rendered, tailHtml) {
        return {
            html: `${headHtml}${rendered.html}${tailHtml}`,
            headHtml,
            entries: rendered.entries,
            tailHtml
        };
    }

    _renderProcessItem(item, messageId, disclosureState, options = {}) {
        const processKey = `${messageId}-${item.key}`;
        const stored = disclosureState?.get(processKey);
        const expanded =
            options.forceExpanded === true || (stored === undefined ? getDefaultExpanded(guiOutputMode) : stored);
        // item 锚点直接写进模板，省掉渲染后对整块 HTML 再做一次字符串复制（见 _stampOutputItemKey）
        const itemKeyAttribute = options.stampItemKey ? ` data-od-item-key="${escapeHtml(item.key)}"` : '';
        // 详细模式下卡片全部铺开展示，摘要行与之重复，不再渲染可折叠头；
        // 简洁模式保留摘要行以承载"一块过程的折叠/展开"入口。
        if (guiOutputMode === 'verbose') {
            const headHtml = `
            <section${itemKeyAttribute} class="od-process-segment is-expanded" data-output-key="${escapeHtml(item.key)}">
                <div class="od-process-detail is-open">`;
            const tailHtml = `
                </div>
            </section>`;
            return TaskView._composeProcessItem(
                headHtml,
                this._renderProcessEntries(item, messageId, disclosureState, options),
                tailHtml
            );
        }
        const detailId = `od-${this.widget_id}-${processKey}-detail`;
        const summary = TaskView._processSummary(item);
        const headHtml = `
            <section${itemKeyAttribute} class="od-process-segment${expanded ? ' is-expanded' : ''}" data-output-key="${escapeHtml(item.key)}">
                <button type="button" class="od-process-summary" data-process-toggle
                    data-disclosure-key="${escapeHtml(processKey)}" aria-expanded="${expanded}" aria-controls="${escapeHtml(detailId)}">
                    <svg class="lucide lucide-lightbulb od-process-main-icon" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M9 18h6"></path>
                        <path d="M10 22h4"></path>
                        <path d="M15.09 14c.18-.68.66-1.17 1.16-1.75A6 6 0 1 0 7.75 12.25c.48.56.97 1.07 1.16 1.75"></path>
                    </svg>
                    <span class="od-process-summary-text" title="${escapeHtml(summary)}">${escapeHtml(summary)}</span>
                    <span class="od-process-action">
                        <span class="od-process-chevron">${CHEVRON_RIGHT_ICON_SVG}</span>
                    </span>
                </button>
                <div id="${escapeHtml(detailId)}" class="od-process-detail${expanded ? ' is-open' : ''}">`;
        const tailHtml = `
                </div>
            </section>`;
        return TaskView._composeProcessItem(
            headHtml,
            this._renderProcessEntries(item, messageId, disclosureState, options),
            tailHtml
        );
    }

    _renderRunningProcessDetails(item, messageId, disclosureState, options = {}) {
        const detailId = `od-${messageId}-running-details`;
        const itemKeyAttribute = options.stampItemKey ? ` data-od-item-key="${escapeHtml(item.key)}"` : '';
        const headHtml = `
            <div${itemKeyAttribute} id="${escapeHtml(detailId)}" class="od-process-detail od-running-process-detail is-open"
                data-output-key="${escapeHtml(item.key)}">`;
        const tailHtml = `
            </div>`;
        return TaskView._composeProcessItem(
            headHtml,
            this._renderProcessEntries(item, messageId, disclosureState, {
                isRunning: true,
                compactBoundary: options.compactBoundary === true,
                lastPartIndex: options.lastPartIndex
            }),
            tailHtml
        );
    }

    _renderRunningStatus(item, messageId, options = {}) {
        if (!this._lastRunningStatusTextByMessage) {
            this._lastRunningStatusTextByMessage = new Map();
        }
        let icon = '';
        let iconStyle = '';
        let iconStateClass = ' is-thinking';
        let iconMarkup = RUNNING_THINKING_ICON_SVG;
        let label = taskViewT('renderer.taskview.output.status.thinkingPrefix');
        // target 是状态里可能频繁变化的部分（当前目标名），只有它和工具计数变化时才重播淡入
        let target = '';
        // 思考态起点优先取后端 part.startedAt（该段思考真实开始时间），跨状态行全量重建、
        // 切换 taskview reload 或视图实例重建均不变；Map 仅兜底未携带 startedAt 的数据，
        // 切换到工具执行/等待态时清除。
        if (!this._reasoningStatusStartByMessage) {
            this._reasoningStatusStartByMessage = new Map();
        }
        let reasoningTime = '';
        let reasoningStart = 0;
        if (item.kind === 'tool') {
            const name = TaskView._toolDisplayName(item.tool);
            if (name) {
                iconStateClass = ' is-tool';
                iconMarkup = RUNNING_TOOL_ICON_SVG;
                // "正在"保持普通文本，仅目标名用 code 高亮，与思考态文案结构一致
                label = taskViewT('renderer.taskview.output.status.toolPrefix');
                target = `<code>${escapeHtml(name)}</code>`;
                this._reasoningStatusStartByMessage.delete(messageId);
            }
        } else if (item.kind === 'working') {
            icon = 'fa-spinner fa-spin';
            iconStyle = 'fa-solid';
            iconStateClass = '';
            label = taskViewT('renderer.taskview.output.status.working');
            this._reasoningStatusStartByMessage.delete(messageId);
        } else {
            // 思考态与工具态同构：label 为动词前缀，"深度思考"作为 target 段高亮，中间以空格分隔
            const now = Date.now();
            const partStartedAt =
                typeof item.startedAt === 'number' && Number.isFinite(item.startedAt) && item.startedAt > 0
                    ? item.startedAt
                    : null;
            const startTime = partStartedAt ?? this._reasoningStatusStartByMessage.get(messageId) ?? now;
            this._reasoningStatusStartByMessage.set(messageId, startTime);
            target = `<code>${escapeHtml(taskViewT('renderer.taskview.output.status.thinkingKeyword'))}</code>`;
            reasoningStart = startTime;
            reasoningTime = taskViewT('renderer.taskview.output.status.thinkingTime', {
                time: formatReasoningElapsedTime(Math.max(0, Math.floor((now - startTime) / 1000)))
            });
        }
        // 运行中的思考/调用块追加已完成的工具调用统计，随流式快照持续更新
        const doneStats = options.doneStats || { count: 0, names: [] };
        let done = '';
        if (doneStats.count > 0) {
            if (item.kind === 'tool') {
                done = taskViewT('renderer.taskview.output.status.doneCount', { count: doneStats.count });
            } else if (item.kind === 'reasoning' || item.kind === undefined) {
                const listed = doneStats.names
                    .slice(0, 2)
                    .join(taskViewT('renderer.taskview.output.processSummary.listSeparator'));
                done = listed
                    ? taskViewT('renderer.taskview.output.status.doneCountWithTools', {
                          tools: listed,
                          count: doneStats.count
                      })
                    : taskViewT('renderer.taskview.output.status.doneCount', { count: doneStats.count });
            }
        }
        // 文本未变化的分段不重播动画，避免每帧闪烁与不必要的合成开销。
        // 首次渲染时固定 label（如"正在思考"）视为未变化直接静态呈现；
        // 目标名/工具计数属于新出现的内容，正常淡入。
        const lastText = this._lastRunningStatusTextByMessage.get(messageId);
        this._lastRunningStatusTextByMessage.set(messageId, { label, target, done, reasoningTime });
        const lastParts = typeof lastText === 'object' && lastText !== null ? lastText : undefined;
        const fadeClass = (value, lastValue, isLabel = false) => {
            if (isLabel && lastParts === undefined) return ' od-running-status-fade--static';
            return value === lastValue ? ' od-running-status-fade--static' : '';
        };
        const labelAnimClass = fadeClass(label, lastParts?.label, true);
        const targetAnimClass = fadeClass(target, lastParts?.target);
        const doneAnimClass = fadeClass(done, lastParts?.done);
        // 时间每秒都在变：首现随段淡入，之后静默更新，不重播淡入（避免每秒闪烁）
        const timeAnimClass =
            lastParts === undefined
                ? ''
                : reasoningTime === lastParts?.reasoningTime
                  ? ' od-running-status-fade--static'
                  : ' od-running-status-fade--static';
        // 状态行仅在极简模式渲染（详细模式由卡片自述状态），点击可展开运行详情
        const expandable = options.isRunning === true;
        const expanded = expandable && this._assistantRunningDetails.get(messageId) === true;
        const tag = expandable ? 'button' : 'div';
        const renderedIcon = iconMarkup || `<i class="${iconStyle} ${icon}" aria-hidden="true"></i>`;
        const separator = taskViewT('renderer.taskview.output.status.separator');
        // 纯文本分段走 escapeHtml；label/target 可能包含内联 code 高亮，需保留原始 HTML
        const segment = (animClass, extraClass, content) =>
            content === ''
                ? ''
                : `<span class="od-running-status-fade${animClass} ${extraClass}"><span>${escapeHtml(content)}</span></span>`;
        const segmentHtml = (animClass, extraClass, content) =>
            content === ''
                ? ''
                : `<span class="od-running-status-fade${animClass} ${extraClass}"><span>${content}</span></span>`;
        return `
            <${tag}${expandable ? ' type="button" data-running-output-toggle' : ''} class="od-running-status" role="status" aria-live="polite"
                data-message-id="${escapeHtml(messageId)}"${reasoningStart ? ` data-reasoning-status-start="${reasoningStart}"` : ''}
                ${expandable ? `aria-expanded="${expanded}" aria-controls="od-${escapeHtml(messageId)}-running-details"` : ''}>
                <span class="od-running-status-icon${iconStateClass}">${renderedIcon}</span>
                <span class="od-running-status-viewport">
                    <span class="od-running-status-text">
                        ${segmentHtml(labelAnimClass, 'od-running-status-label', label)}${target ? `<span class="od-running-status-separator">${escapeHtml(' ')}</span>` : ''}${segmentHtml(targetAnimClass, 'od-running-status-target', target)}${reasoningTime ? `<span class="od-running-status-separator">${escapeHtml(' ')}</span>` : ''}${segment(timeAnimClass, 'od-running-status-time', reasoningTime)}${done ? `<span class="od-running-status-separator">${escapeHtml(separator)}</span>` : ''}${segment(doneAnimClass, 'od-running-status-done', done)}
                    </span>
                </span>
            </${tag}>`;
    }

    /**
     * 给单个输出 item 的首元素打上增量渲染锚点。
     *
     * 增量渲染按 item 粒度比较 HTML：只有 key 与 HTML 都相同的 item 才视为未变化，
     * 锚点用于定位“从哪一个节点开始重建”。
     *
     * 过程块不经过这里：它的锚点由 _renderProcessItem / _renderRunningProcessDetails
     * 直接写进外壳模板，省掉对整块 HTML 的事后字符串复制（过程块通常占消息的大头）。
     */
    static _stampOutputItemKey(html, key) {
        const match = /^(\s*)<([a-zA-Z][\w-]*)/.exec(html);
        if (!match) return { key, html };
        const head = `${match[1]}<${match[2]} data-od-item-key="${escapeHtml(key)}"`;
        return { key, html: head + html.slice(match[0].length) };
    }

    /**
     * 构建 assistant 输出：完整 HTML + 按可见 item 的渲染计划。
     *
     * plan.items 逐项保存 { key, html, elements }，html 是精确可比的字符串，
     * 供运行中增量渲染找出公共前缀（见 _tryPatchAssistantOutputTail）。
     */
    _buildAssistantOutputRender(parts, options = {}) {
        let normalizedParts = Array.isArray(parts) ? parts : [];
        const messageId = String(options.messageId || 'assistant');
        if (!options.isRunning && this.formatAssistantParts) {
            normalizedParts = this.formatAssistantParts(normalizedParts, this._historyMessages, messageId);
        }
        // 只有挂载到任务视图的实时消息需要 item 锚点；历史/导出渲染保持原样输出
        const stampItemKeys = options.stampItemKeys === true;
        const showRunningDetails =
            options.showRunningDetails === true || this._assistantRunningDetails.get(messageId) === true;
        const doneStats = TaskView._collectDoneToolStats(normalizedParts);
        const items = buildAssistantOutputItems(normalizedParts, {
            isRunning: Boolean(options.isRunning)
        });
        const visibleItems = getVisibleAssistantOutputItems(items, {
            mode: guiOutputMode,
            isRunning: Boolean(options.isRunning),
            showRunningDetails,
            parts: normalizedParts
        });
        const finalItem = visibleItems.find((item) => item.type === 'final');
        // turn 以错误结尾时（模型服务错误等终止特征），结尾的 error item 不折叠进
        // 「查看过程」：错误是本轮结局，必须始终显示在最终结果正文之后。
        // 取 finalItem 之后的所有 error item（如多个错误 part 叠加）；final 固定是
        // 最后一个 body item，因此这里实际只会遇到连续的结尾 error。
        const finalItemIndex = visibleItems.indexOf(finalItem);
        const trailingErrorItems = [];
        if (finalItemIndex >= 0) {
            for (let index = finalItemIndex + 1; index < visibleItems.length; index += 1) {
                if (visibleItems[index].type !== 'error') continue;
                trailingErrorItems.push(visibleItems[index]);
            }
        }
        // 结束工具（attemptCompletion）的卡片本身就是终态结论：由 item 层排到最后单独
        // 渲染，不参与「查看过程」折叠，也不再套过程摘要外壳。顺序固定为
        // 「正文 → 结束卡片 → 结尾 error」：fail 型卡片是 harness 在错误 part 之后追
        // 加的，卡片排在错误之后会看起来像错误的注解。
        const completionItems = visibleItems.filter((item) => item.type === 'completion');
        const processItems = visibleItems.filter(
            (item) => item !== finalItem && !trailingErrorItems.includes(item) && item.type !== 'completion'
        );
        const hasProcessItem = processItems.some((item) => item.type === 'process');
        // 上下文压缩边界是消息级状态：整帧只查一次，随渲染选项下发，
        // 避免每个过程块（以及块内每个 entry）重复扫历史消息
        const hasCompactBoundary = Boolean(this._getAssistantCompactBoundary(messageId));
        const renderItem = (item, showFinalLabel = true, runningProcessDetails = false) => {
            if (item.type === 'completion') {
                // 单个 entry 直接输出（不套 od-process-segment 折叠外壳）：
                // 结束工具的结果正文就是这一轮要展示给用户的结论。
                const rendered = this._renderProcessEntries(
                    { entries: [item.entry] },
                    messageId,
                    options.disclosureState,
                    {
                        isRunning: false,
                        compactBoundary: hasCompactBoundary
                    }
                );
                return { html: rendered.html };
            }
            if (item.type === 'process') {
                const processOptions = {
                    isRunning: Boolean(options.isRunning),
                    compactBoundary: hasCompactBoundary,
                    stampItemKey: stampItemKeys,
                    lastPartIndex: normalizedParts.length - 1
                };
                if (runningProcessDetails) {
                    return this._renderRunningProcessDetails(item, messageId, options.disclosureState, processOptions);
                }
                return this._renderProcessItem(item, messageId, options.disclosureState, processOptions);
            }
            if (item.type === 'status') {
                return {
                    html: this._renderRunningStatus(item, messageId, {
                        isRunning: Boolean(options.isRunning),
                        doneStats
                    })
                };
            }
            if (item.type === 'final') {
                const label =
                    showFinalLabel && guiOutputMode !== 'verbose'
                        ? `<div class="od-final-result-label">${taskViewT('renderer.taskview.output.finalResult')}</div>`
                        : '';
                const content = item.part.rendered
                    ? item.part.rendered
                    : `<div class="od-streaming-text">${renderSafeMarkdown(String(item.part.text || ''))}</div>`;
                const dividerClass =
                    guiOutputMode === 'verbose' && hasProcessItem ? ' od-final-result-with-divider' : '';
                return {
                    html: `${label}<div class="od-final-result markdown-body${dividerClass}" data-output-part-index="${item.partIndex}">${content}</div>`
                };
            }
            const className = item.type === 'error' ? 'od-stage-body od-stage-error' : 'od-stage-body';
            const content = item.part.streaming
                ? `<div class="od-streaming-text" data-streaming-part-index="${item.partIndex}">${
                      item.part.rendered || renderSafeMarkdown(String(item.part.text || ''))
                  }</div>`
                : item.part.rendered || '';
            return {
                html: `<div class="${className} markdown-body" data-output-part-index="${item.partIndex}">${content}</div>`
            };
        };

        // 终态极简布局把整个过程包进「查看过程」，结构与运行中完全不同，不参与增量
        const completedProcessLayout =
            guiOutputMode === 'minimal' && !options.isRunning && Boolean(finalItem) && processItems.length > 0;
        const renderedItems = [];
        let html;
        if (completedProcessLayout) {
            const disclosureKey = `${messageId}-completed-process`;
            const expanded = options.disclosureState?.get(disclosureKey) === true;
            const detailId = `od-${this.widget_id}-${disclosureKey}-detail`;
            const durationText = formatTurnDuration(options.turnDurationMs);
            const toggleLabel = durationText
                ? taskViewT('renderer.taskview.output.completedProcessWithDuration', { duration: durationText })
                : taskViewT('renderer.taskview.output.completedProcess');
            html = `
                <section class="od-completed-process${expanded ? ' is-expanded' : ''}">
                    <button type="button" class="od-completed-process-summary" data-completed-process-toggle
                        data-disclosure-key="${escapeHtml(disclosureKey)}" aria-expanded="${expanded}"
                        aria-controls="${escapeHtml(detailId)}">
                        <span>${escapeHtml(toggleLabel)}</span>
                        <span class="od-completed-process-chevron">${CHEVRON_RIGHT_ICON_SVG}</span>
                    </button>
                    <div id="${escapeHtml(detailId)}" class="od-completed-process-detail${expanded ? ' is-open' : ''}">
                        ${processItems.map((item) => renderItem(item).html).join('')}
                    </div>
                </section>
                ${renderItem(finalItem, false).html}
                ${completionItems.map((item) => renderItem(item).html).join('')}
                ${trailingErrorItems.map((item) => renderItem(item).html).join('')}`;
        } else {
            // 终态下结束卡片同样排在结尾 error 之前，保证两条渲染分支顺序一致
            const orderedItems = options.isRunning
                ? visibleItems
                : moveCompletionItemsBeforeTrailingErrors(visibleItems);
            html = orderedItems
                .map((item, index) => {
                    const runningProcessDetails =
                        options.isRunning &&
                        item.type === 'process' &&
                        (item.requiresUserAttention === true ||
                            (showRunningDetails && orderedItems[index - 1]?.type === 'status'));
                    const rendered = renderItem(item, true, runningProcessDetails);
                    // 过程块的锚点已经写在外壳里，不必再对整块 HTML 做一次字符串复制
                    const stamped = rendered.entries
                        ? { key: item.key, html: rendered.html }
                        : stampItemKeys
                          ? TaskView._stampOutputItemKey(rendered.html, item.key)
                          : { key: item.key, html: rendered.html };
                    // 过程块额外保存「外壳 + entries」：外壳未变时可以只按 entry 做增量
                    renderedItems.push(
                        rendered.entries
                            ? {
                                  key: stamped.key,
                                  headHtml: rendered.headHtml,
                                  entries: rendered.entries,
                                  tailHtml: rendered.tailHtml
                              }
                            : stamped
                    );
                    return stamped.html;
                })
                .join('');
        }
        // 逻辑 turn 尾部的「本轮涉及的文件」卡片：只在终态渲染。运行中文件清单还在变化，
        // 而运行中的增量计划（_recordAssistantOutputPlan）按 items 一一对应锚点，
        // 计划外的新增节点不会被增量路径更新；定型快照（finalized / reload）才落卡片。
        const turnFilesHtml = options.isRunning
            ? ''
            : this._renderTurnFilesCard(messageId, normalizedParts, options.disclosureState, options.historyIndex);
        const output = `<div class="od-assistant-output-flow" data-output-mode="${guiOutputMode}" data-reason-display="${guiReasonDisplayMode}">${html}${turnFilesHtml}</div>`;
        const plan = {
            items: renderedItems,
            incremental: stampItemKeys && !completedProcessLayout && !hasCompactBoundary,
            mode: guiOutputMode,
            reasonDisplay: guiReasonDisplayMode,
            showRunningDetails
        };
        if (!hasCompactBoundary) return { html: output, ...plan };
        const container = document.createElement('div');
        container.innerHTML = output;
        this._placeAssistantCompactBoundary(messageId, container);
        return { html: container.innerHTML, ...plan, incremental: false };
    }

    /**
     * 收集 messageId 所在逻辑 turn 的全部 parts：同一逻辑 turn 内可有多条 assistant
     * 消息（中间只夹渲染时被跳过的 internal user 等），文件清单必须跨整条 turn 汇总。
     */
    _collectLogicalTurnParts(index) {
        const messages = this._historyMessages;
        if (!Array.isArray(messages) || index < 0 || index >= messages.length) return null;
        let start = index;
        for (let i = index - 1; i >= 0; i -= 1) {
            const message = messages[i];
            if (!message) break;
            if (!TaskView.isRenderableHistoryMessage(message)) continue;
            if (message.role !== 'assistant') break;
            start = i;
        }
        // 调用方已确认 index 是逻辑 turn 的最后一条可见 assistant 消息。
        const parts = [];
        for (let i = start; i <= index; i += 1) {
            const message = messages[i];
            if (message?.role === 'assistant' && Array.isArray(message.content)) parts.push(...message.content);
        }
        return parts.length > 0 ? parts : null;
    }

    /**
     * 渲染逻辑 turn 末尾的「本轮涉及的文件」卡片。
     * 数据来源：工具调用成功修改过的文件（modified_files）+ 正文中文件胶囊提及的文件。
     * 只有逻辑 turn 的最后一条 assistant 消息才渲染卡片；合并链、逐条渲染、
     * 实时定型快照与模式切换重渲染都走这里，落点始终一致。
     */
    _renderTurnFilesCard(messageId, fallbackParts, disclosureState, historyIndex) {
        const index = historyIndex ?? this._getHistoryMessageIndexById(messageId);
        let parts = fallbackParts;
        if (index >= 0) {
            if (this._isLogicallyConsecutiveAssistant(index)) return '';
            const turnParts = this._collectLogicalTurnParts(index);
            if (turnParts) parts = turnParts;
        }
        const files = collectTurnReferencedFiles(parts, {
            workspace: this._taskWorkspace || '',
            homePath: window.systemInfo?.homePath,
            isWindows: window.systemInfo?.isWindows === true
        });
        if (!hasTurnReferencedFiles(files)) return '';
        return renderTurnReferencedFilesCard(
            files,
            {
                title: taskViewT('renderer.taskview.turnFiles.title'),
                edited: taskViewT('renderer.taskview.turnFiles.edited'),
                mentioned: taskViewT('renderer.taskview.turnFiles.mentioned'),
                expand: taskViewT('renderer.taskview.turnFiles.expand'),
                collapse: taskViewT('renderer.taskview.turnFiles.collapse'),
                expandText: taskViewT('renderer.taskview.turnFiles.expandText'),
                collapseText: taskViewT('renderer.taskview.turnFiles.collapseText'),
                moreFiles: taskViewT('renderer.taskview.turnFiles.moreFiles', {
                    count: files.edited.length + files.mentioned.length
                })
            },
            { expanded: disclosureState?.get(TURN_FILES_DISCLOSURE_KEY) === true }
        );
    }

    /**
     * 同步文件卡片的折叠态：胶囊排版超过两行时才标记 is-collapsible（显示切换
     * 按钮并默认折叠），两行以内完整展示、不出现切换按钮。
     */
    _syncTurnFilesCards(root) {
        const cards = [...(root?.querySelectorAll?.('.od-turn-files') || [])];
        if (cards.length > 0) TaskView.syncTurnFilesCards(cards);
    }

    /**
     * 按实际排版行数判断文件卡片是否折叠。
     *
     * 用各胶囊的 top 坐标去重计行，而不是比总高度：胶囊按容器宽度换行，且「已编辑 /
     * 提及」两个分组各占一行时总高本来就会超过两行胶囊，按高度判断会误判。
     * 超出两行的胶囊打上 data-turn-files-row-hidden 由 CSS 隐藏（连同整组都被隐藏的
     * 分组标签一起藏掉），避免用 max-height 裁剪把分组标题/胶囊从中间切断。
     *
     * 宽度没变时直接跳过：聊天区的尺寸观察器会在流式输出期间高频回调，而文件卡片
     * 只有换行行数变化才需要重新判断，跳过可以避免每次回调都清标记重排一遍。
     * 卡片不可见（视图在后台 display:none）时宽度为 0，不缓存、等重新显示后由
     * markViewShown 再同步。
     */
    static syncTurnFilesCards(cards) {
        // 读：先拿容器宽度，宽度没变的卡片不用重新测量
        const pending = [];
        for (const card of cards) {
            const body = card?.querySelector?.('.od-turn-files-body');
            if (!body) continue;
            const width = body.clientWidth || 0;
            if (width === 0) continue;
            // 增量 morph 会把 data-turn-files-row-hidden 属性同步成新 HTML 里的样子
            // （即没有该属性），此时宽度没变也必须重测一次，否则折叠态会失效
            const rowsIntact =
                !card.classList.contains('is-collapsible') ||
                card.querySelector('.od-turn-files-chip[data-turn-files-row-hidden]') !== null;
            if (card._turnFilesLayoutWidth === width && rowsIntact) continue;
            pending.push({ card, body, width });
        }
        if (pending.length === 0) return;

        // 写：清掉上一次的隐藏标记，让所有胶囊参与本次排版测量
        const states = [];
        for (const { card, body, width } of pending) {
            const chips = [...card.querySelectorAll('.od-turn-files-chip')];
            if (chips.length === 0) continue;
            const groups = [...card.querySelectorAll('.od-turn-files-group')];
            const more = card.querySelector('[data-turn-files-more]');
            for (const chip of chips) chip.removeAttribute('data-turn-files-row-hidden');
            for (const group of groups) group.removeAttribute('data-turn-files-row-hidden');
            // 标记脱离文档流但保留可测宽度，不干扰胶囊换行。
            if (more) {
                body.appendChild(more);
                more.classList.add('is-measuring');
            }
            states.push({ card, width, chips, groups, more });
        }
        if (states.length === 0) return;

        // 读：一次布局下量出所有胶囊所在的行
        for (const state of states) {
            const rows = new Map();
            for (const chip of state.chips) {
                const rect = chip.getBoundingClientRect();
                const top = Math.round(rect.top);
                if (!rows.has(top)) rows.set(top, []);
                rows.get(top).push({ chip, rect });
            }
            const lines = [...rows.values()];
            state.overflowing = lines.length > TURN_FILES_COLLAPSED_LINES;
            if (!state.overflowing) continue;
            state.hidden = lines.slice(TURN_FILES_COLLAPSED_LINES).flat();
            if (!state.more) continue;

            // 只在最后一行腾位置。整行都放不下时，保留第一行，数量标记在 body 独占第二行。
            const lastRow = lines[TURN_FILES_COLLAPSED_LINES - 1];
            const container = lastRow[0].chip.parentElement;
            const bounds = container.getBoundingClientRect();
            const markerWidth = state.more.getBoundingClientRect().width;
            const style = window.getComputedStyle?.(container);
            const required = markerWidth + (parseFloat(style?.columnGap) || 0);
            for (let i = lastRow.length - 1; i >= 0; i--) {
                const { chip, rect } = lastRow[i];
                const available = style?.direction === 'rtl' ? rect.left - bounds.left : bounds.right - rect.right;
                if (!bounds.width || !markerWidth || available >= required) {
                    state.anchor = chip;
                    break;
                }
                state.hidden.push(lastRow[i]);
            }
        }

        // 所有布局读取结束后再统一写入，避免在逐个试放标记时触发同步布局。
        for (const { card, width, groups, overflowing, hidden, more, anchor } of states) {
            more?.classList.remove('is-measuring');
            card.classList.toggle('is-collapsible', overflowing);
            if (!overflowing) {
                if (card.classList.contains('is-expanded')) TaskView.setTurnFilesCardExpanded(card, false);
            } else {
                for (const { chip } of hidden) chip.setAttribute('data-turn-files-row-hidden', '');
                if (anchor) anchor.insertAdjacentElement('afterend', more);
                for (const group of groups) {
                    if (!group.querySelector('.od-turn-files-chip:not([data-turn-files-row-hidden])')) {
                        group.setAttribute('data-turn-files-row-hidden', '');
                    }
                }
            }
            card._turnFilesLayoutWidth = width;
        }
    }

    /** 设置卡片展开/收起态，并同步切换按钮的 aria-expanded、文案与可见文字 */
    static setTurnFilesCardExpanded(card, expanded) {
        card.classList.toggle('is-expanded', expanded);
        const toggle = card.querySelector('[data-turn-files-toggle]');
        if (!toggle) return;
        toggle.setAttribute('aria-expanded', String(expanded));
        const label = taskViewT(
            expanded ? 'renderer.taskview.turnFiles.collapse' : 'renderer.taskview.turnFiles.expand'
        );
        toggle.setAttribute('aria-label', label);
        toggle.setAttribute('title', label);
        // 按钮上的可见文字与 aria-label 是两套文案：后者更长，供读屏/悬浮提示使用
        const text = toggle.querySelector('.od-turn-files-toggle-text');
        if (text) {
            text.textContent = taskViewT(
                expanded ? 'renderer.taskview.turnFiles.collapseText' : 'renderer.taskview.turnFiles.expandText'
            );
        }
    }

    /** 点击卡片或右上角切换按钮：展开/收起，并把状态记入消息披露状态表 */
    _handleTurnFilesClick(e) {
        const card = e.target.closest?.('.od-turn-files');
        if (!card) return;
        // 文件胶囊点击是打开预览，不触发卡片折叠切换
        if (e.target.closest('[data-open-preview]')) return;
        if (!card.classList.contains('is-collapsible')) return;
        // 拖选文本时不切换，避免选中卡片里的文件名时被折叠
        if (TaskView._isSelectionInside(card)) return;
        e.preventDefault();
        TaskView.setTurnFilesCardExpanded(card, !card.classList.contains('is-expanded'));
        const messageContent = card.closest('[id^="message-content-"]');
        const messageId = messageContent?.id?.slice('message-content-'.length);
        if (messageId) this._collectDisclosureState(messageId, messageContent);
    }

    _renderAssistantOutputHtml(parts, options = {}) {
        return this._buildAssistantOutputRender(parts, options).html;
    }

    /**
     * 记录一条消息的输出渲染计划：item 列表 + 各 item 首元素锚点。
     * 下一次快照到达时用它与新计划逐 item 比较，只重建尾部。
     */
    _recordAssistantOutputPlan(messageId, built, message_content) {
        if (!messageId || !built?.incremental) {
            this._assistantOutputPlanByMessage.delete(messageId);
            return;
        }
        const flow = message_content?.firstElementChild;
        if (!flow || !flow.classList.contains('od-assistant-output-flow')) {
            this._assistantOutputPlanByMessage.delete(messageId);
            return;
        }
        // 按 data-od-item-key 严格按序取锚点，而不是数元素位置或向后搜索下一个 key：
        // 计划必须与 DOM 一一对应，任何一项对不上（锚点缺失、顺序错乱、外部插入了
        // 节点）都直接放弃这份计划，宁可下一次全量渲染，也不能拿着错位的锚点去删 DOM。
        const nodes = [...flow.children];
        const anchors = [];
        let cursor = 0;
        for (const item of built.items) {
            const node = nodes[cursor];
            if (!node || node.getAttribute('data-od-item-key') !== item.key) {
                this._assistantOutputPlanByMessage.delete(messageId);
                return;
            }
            anchors.push(node);
            cursor += 1;
        }
        // 计划只保留增量比较需要的字段：built.html 是整条消息的输出，各 item 的 HTML
        // 加起来与它等长，两份都留下会让活跃消息额外常驻一份完整副本。尾部重建用的是
        // 新 built 的 items，旧 items 只参与比较。只保留最近两条消息的计划，先删后写
        // 让 Map 的插入顺序充当 LRU。
        this._assistantOutputPlanByMessage.delete(messageId);
        this._assistantOutputPlanByMessage.set(messageId, {
            items: built.items,
            mode: built.mode,
            reasonDisplay: built.reasonDisplay,
            showRunningDetails: built.showRunningDetails,
            anchors
        });
        while (this._assistantOutputPlanByMessage.size > TaskView.OUTPUT_PLAN_CACHE_LIMIT) {
            const oldest = this._assistantOutputPlanByMessage.keys().next().value;
            if (oldest === undefined) break;
            this._assistantOutputPlanByMessage.delete(oldest);
        }
    }

    /**
     * 运行中按 item 的增量渲染。
     *
     * 与上一帧逐 item 比较，保留首尾公共段落的现有节点，只重建中间变化的那一段。
     * 未变化的旧节点因此完全不被访问：既不生成它们的 DOM 副本，也不做整条消息的
     * innerHTML 解析与 morph 遍历（原先每次 part 切换都要付这笔固定开销）。
     *
     * 公共后缀和公共前缀一样重要：极简模式展开执行详情后状态行会排在过程块前面，
     * 状态行里的「已思考 N 秒」每帧都在变；只比较前缀的话首项一变就整条退化回全量
     * morph，后面已经定型的正文全部白重建一遍。
     *
     * 内容变化但 key 不变的 process 块会先尝试 entry 级增量（见 _tryPatchProcessEntries），
     * 流式 part 切换时通常只有最后一个 entry 需要重建。
     */
    _tryPatchAssistantOutputTail(message_content, built, messageId) {
        if (!built?.incremental) return false;
        const previous = this._assistantOutputPlanByMessage.get(messageId);
        if (!previous || previous.anchors.length !== previous.items.length) return false;
        if (
            previous.mode !== built.mode ||
            previous.reasonDisplay !== built.reasonDisplay ||
            previous.showRunningDetails !== built.showRunningDetails
        ) {
            return false;
        }
        const flow = message_content.firstElementChild;
        if (!flow || !flow.classList.contains('od-assistant-output-flow')) return false;
        // 焦点/文本选区落在消息内时不做整节点替换：替换会让正在交互的按钮失焦、
        // 让拖选中断。这种情况退回全量 morph（保留节点身份）。
        const activeElement = document.activeElement;
        if (activeElement && activeElement !== message_content && message_content.contains(activeElement)) {
            return false;
        }
        if (TaskView._isSelectionInside(flow)) return false;

        const applied = this._patchKeyedChildren(flow, previous.items, built.items, previous.anchors, {
            patchInPlace: (node, previousItem, nextItem) => {
                // 锚点必须还挂在 flow 内：脱钩节点上的就地更新没有任何意义，
                // 而且会让后面的锚点校验拿着改过的节点去判断
                if (!node || node.parentElement !== flow) return false;
                return this._tryPatchProcessEntries(node, previousItem, nextItem);
            }
        });
        if (!applied) return false;
        this._recordAssistantOutputPlan(messageId, built, message_content);
        return true;
    }

    /**
     * 过程块外壳未变时，按 entry 粒度增量更新其内容。
     *
     * 典型场景是流式 part 切换（思考结束 → 工具开始）：过程块里只有最后一个 entry
     * 新增或定型，前面的 entry 已经不会再变。整块重建会把它们一并解析、重建，
     * 再跑一遍代码块/mermaid 增强。
     */
    _tryPatchProcessEntries(itemNode, previousItem, nextItem) {
        if (!Array.isArray(previousItem.entries) || !Array.isArray(nextItem.entries)) return false;
        // 外壳（section 属性、折叠摘要、detail 容器 class）变化会动结构，交给整块重建
        if (previousItem.headHtml !== nextItem.headHtml || previousItem.tailHtml !== nextItem.tailHtml) return false;
        // 只认直接子容器：工具输出里若渲染出同 class 的深层结构，不能让 querySelector
        // 选中它，否则后续的 entry 增删会落到错误的容器上
        const detail = itemNode.classList.contains('od-process-detail')
            ? itemNode
            : [...itemNode.children].find((element) => element.classList.contains('od-process-detail'));
        if (!detail) return false;
        const entryNodes = [...detail.children].filter((element) => element.classList.contains('od-process-entry'));
        if (entryNodes.length !== previousItem.entries.length) return false;
        return this._patchKeyedChildren(detail, previousItem.entries, nextItem.entries, entryNodes, {
            keyAttribute: 'data-od-entry-key'
        });
    }

    /**
     * keyed 子节点增量同步：保留首尾公共段落，只重建中间变化的那一段。
     *
     * 消息级（flow 的 item）与过程块级（detail 的 entry）共用这套逻辑，区别只在
     * key 属性名与「内容变化时能否就地更新」的钩子。
     *
     * @param {Element} container 容器
     * @param {{key: string}[]} previousItems 上一帧子项
     * @param {{key: string}[]} nextItems 本帧子项
     * @param {Element[]} previousNodes 与 previousItems 一一对应的现有节点
     * @param {object} [options]
     * @param {string} [options.keyAttribute] 节点上的 key 属性名
     * @param {(node: Element, previousItem: object, nextItem: object) => boolean} [options.patchInPlace]
     *   key 相同但内容变化时就地更新的钩子；返回 true 表示已同步
     * @returns {boolean} 是否完成同步（false 表示调用方需回退全量渲染）
     */
    _patchKeyedChildren(container, previousItems, nextItems, previousNodes, options = {}) {
        const keyAttribute = options.keyAttribute || 'data-od-item-key';
        // 计划与节点必须一一对应，否则下面的下标访问会拿到错位/缺失的节点
        if (!Array.isArray(previousNodes) || previousNodes.length !== previousItems.length) return false;
        const limit = Math.min(previousItems.length, nextItems.length);
        let prefix = 0;
        while (prefix < limit && TaskView._isSameOutputItem(previousItems[prefix], nextItems[prefix])) {
            prefix += 1;
        }
        // key 相同、内容不同：先尝试就地更新（过程块按 entry 增量），成功即视为已同步
        while (
            prefix < limit &&
            previousItems[prefix].key === nextItems[prefix].key &&
            options.patchInPlace?.(previousNodes[prefix], previousItems[prefix], nextItems[prefix]) === true
        ) {
            prefix += 1;
        }
        if (prefix === previousItems.length && prefix === nextItems.length) return true;

        // 前缀末尾锚点必须仍挂在容器内：期间 DOM 可能被别的路径整段重建
        // （history 重建、外部插入等），此时计划已与 DOM 错位，纯追加会把新内容
        // 接在残留节点后面，宁可退回全量渲染。这一项校验同时覆盖「只追加不删除」。
        if (prefix > 0) {
            const prefixAnchor = previousNodes[prefix - 1];
            if (!prefixAnchor || prefixAnchor.parentElement !== container) return false;
            if (prefixAnchor.getAttribute(keyAttribute) !== previousItems[prefix - 1].key) return false;
        }

        // 从尾部找公共段落：变化项落在中间或首位时，后面的定型项保持原节点
        let suffix = 0;
        const suffixLimit = limit - prefix;
        while (
            suffix < suffixLimit &&
            TaskView._isSameOutputItem(
                previousItems[previousItems.length - 1 - suffix],
                nextItems[nextItems.length - 1 - suffix]
            )
        ) {
            suffix += 1;
        }
        // 首尾都没有可复用段落说明整段都变了，交给调用方兜底：这种情况下增量没有
        // 收益，而全量 morph 能保留节点身份（滚动位置、动画、已展开的卡片状态）
        if (prefix === 0 && suffix === 0) return false;

        const previousSuffixStart = previousItems.length - suffix;
        const firstKeptAnchor = suffix > 0 ? previousNodes[previousSuffixStart] : null;
        // 锚点必须仍挂在容器内且对得上：计划与 DOM 一旦错位就退回全量渲染，
        // 不能带着错位锚点去删节点
        for (let index = prefix; index < previousSuffixStart; index += 1) {
            const anchor = previousNodes[index];
            if (!anchor || anchor.parentElement !== container) return false;
            if (anchor.getAttribute(keyAttribute) !== previousItems[index].key) return false;
        }
        if (firstKeptAnchor) {
            if (firstKeptAnchor.parentElement !== container) return false;
            if (firstKeptAnchor.getAttribute(keyAttribute) !== previousItems[previousSuffixStart].key) return false;
        }

        // 删除变化区间。item 模板以换行缩进开头，其前导空白文本节点属于该 item，
        // 一并删除，否则每重建一次就多攒一个纯空白节点，后续全量 morph 的按位置
        // 对齐会被打乱。
        const removedNodes = [];
        for (let index = prefix; index < previousSuffixStart; index += 1) {
            const anchor = previousNodes[index];
            const leading = anchor.previousSibling;
            if (TaskView._isBlankTextNode(leading)) {
                removedNodes.push(leading);
                leading.remove();
            }
            removedNodes.push(anchor);
            anchor.remove();
        }
        TaskView._releaseOutputNodes(removedNodes);

        const tailHtml = nextItems
            .slice(prefix, nextItems.length - suffix)
            .map((item) => TaskView._outputItemHtml(item))
            .join('');
        if (tailHtml) {
            const template = document.createElement('template');
            template.innerHTML = tailHtml;
            const inserted = [...template.content.childNodes];
            // 插入点取公共后缀首项的前导空白之前；没有公共后缀时取容器尾部缩进之前，
            // 保证尾部空白始终落在最后一个子项之后（否则重建一次就会在末尾多出一段
            // 缩进，反复增量后与全量渲染的结构产生漂移）
            let reference = firstKeptAnchor;
            if (reference) {
                if (TaskView._isBlankTextNode(reference.previousSibling)) {
                    reference = reference.previousSibling;
                }
            } else if (TaskView._isBlankTextNode(container.lastChild)) {
                reference = container.lastChild;
            }
            for (const node of inserted) container.insertBefore(node, reference);
            this._enhanceAssistantOutputTail(inserted);
        }
        return true;
    }

    /**
     * 两个输出项（item / entry）的渲染结果是否完全一致。
     *
     * 过程块按「外壳 + entries」存储，逐 entry 递归比较；其余项直接比 HTML。
     */
    static _isSameOutputItem(a, b) {
        if (!a || !b || a.key !== b.key) return false;
        const aHasEntries = Array.isArray(a.entries);
        const bHasEntries = Array.isArray(b.entries);
        if (aHasEntries !== bHasEntries) return false;
        if (!aHasEntries) return a.html === b.html;
        if (a.headHtml !== b.headHtml || a.tailHtml !== b.tailHtml) return false;
        if (a.entries.length !== b.entries.length) return false;
        for (let index = 0; index < a.entries.length; index += 1) {
            if (!TaskView._isSameOutputItem(a.entries[index], b.entries[index])) return false;
        }
        return true;
    }

    /** 输出项的完整 HTML：过程块由「外壳 + entries」重新拼出，其余项直接返回。 */
    static _outputItemHtml(item) {
        if (!item) return '';
        if (!Array.isArray(item.entries)) return item.html || '';
        return `${item.headHtml}${item.entries.map((entry) => entry.html).join('')}${item.tailHtml}`;
    }

    /** 是否为纯空白文本节点（item 模板的前导缩进）。 */
    static _isBlankTextNode(node) {
        return Boolean(node) && node.nodeType === 3 && String(node.textContent || '').trim() === '';
    }

    /**
     * 被丢弃输出节点的收尾。
     *
     * 脱钩的子树里可能还有 streaming 思考块：它们持有每秒计时器与待刷新的 RAF，不显式
     * 收尾会让 setInterval 在游离节点上空转；预览器容器注册表也持有强引用，必须解除。
     * 全量 morph 路径有同样的收尾，这里保持一致。
     */
    static _releaseOutputNodes(nodes) {
        for (const node of nodes) {
            if (node.nodeType !== 1) continue;
            untrackPreviewerContainers(node);
            if (node.matches?.('.reasoning-block-od.reasoning-active')) {
                TaskView.finalizeReasoningBlock(node);
            }
            node.querySelectorAll?.('.reasoning-block-od.reasoning-active').forEach((el) =>
                TaskView.finalizeReasoningBlock(el)
            );
        }
    }

    /** 只对增量渲染新插入的节点跑增强（代码块/预览卡/mermaid），避免全消息遍历。 */
    _enhanceAssistantOutputTail(nodes) {
        for (const node of nodes) {
            if (node.nodeType !== 1) continue;
            enhanceCodeBlocks(node);
            enhanceToolPreviewCards(node);
            renderMermaidBlocks(node, { defer: true });
            // 增强器会把传入的容器登记到预览器注册表（主题切换时重渲染用）。这里传的是
            // 重建后的 item 节点，留着就是死引用；消息容器本身已被登记、能覆盖整棵子树，
            // 所以立即解除 item 级登记，避免每次重建都往注册表里塞一个失效子树。
            untrackPreviewerContainers(node);
            node.querySelectorAll?.('.terminal-tool-scroll').forEach((el) => {
                el.scrollTop = el.scrollHeight;
            });
        }
    }

    _rememberAssistantOutput(messageId, parts, options = {}) {
        this._assistantPartsByMessage.set(messageId, [...parts]);
        this._assistantRenderStateByMessage.set(messageId, {
            isRunning: options.isRunning === true,
            ...(options.turnDurationMs != null ? { turnDurationMs: options.turnDurationMs } : {})
        });
    }

    renderAssistantMessage(assistant_message, isLast = false, options = {}) {
        this._rememberAssistantOutput(assistant_message.message_id, assistant_message.content, {
            isRunning: options.isRunning,
            turnDurationMs: extractAssistantTurnDurationMs(assistant_message)
        });
        const content = this._renderAssistantOutputHtml(assistant_message.content, {
            isRunning: Boolean(options.isRunning),
            messageId: assistant_message.message_id,
            historyIndex: options.historyIndex,
            turnDurationMs: extractAssistantTurnDurationMs(assistant_message)
        });
        const usageHtml = isLast ? TaskView.formatUsageHtml(assistant_message.usage, this._modelContextSize) : '';
        // 容器附加属性（合并链 / 逻辑连续标记）由调用方显式传入，不在渲染结果上做
        // 事后字符串替换：模板若在容器 div 之前出现同样的 class 文本会静默替换错位置
        const containerAttributes =
            typeof options.containerAttributes === 'string' && options.containerAttributes !== ''
                ? ` ${options.containerAttributes}`
                : '';
        // 运行中的消息不渲染时间行：此时 execution 只有 startAt，行会钉在回合开始
        // 时刻（用户看到的是"开始被回复的时间"）；完成后的终态 replace 与流式
        // 里程碑帧负责补行和刷新
        const metaRowHtml =
            options.isRunning === true
                ? ''
                : this._assistantMetaRow(getAssistantTurnEndTimestamp(assistant_message), assistant_message.message_id);
        if (isLast && usageHtml) {
            // reload / 任务切回的历史重建：把实例级缓存的最近测速回填到胶囊上，
            // 速度信息在实例存续期内跨任务切换可见（不持久化，实例关闭即消失）。
            // 只在缓存归属本消息时回填，避免旧消息的张冠李戴
            const temp = document.createElement('template');
            temp.innerHTML = usageHtml.trim();
            const capsule = temp.content.querySelector('.message-usage');
            const cached = TaskView.getRecentSpeed(this.task_id);
            if (capsule && cached && cached.messageId === String(assistant_message.message_id ?? '')) {
                capsule.dataset.speedValue = String(cached.speed);
                capsule.dataset.speedEstimated = cached.estimated === true ? 'true' : 'false';
                const textEl = capsule.querySelector('.usage-text');
                if (textEl) {
                    const completionTokens = parseInt(capsule.dataset.completionTokens || '0', 10);
                    const totalTokens = parseInt(capsule.dataset.totalTokens || '0', 10);
                    textEl.textContent = TaskView.formatUsageDisplayText(
                        completionTokens,
                        totalTokens,
                        this._modelContextSize,
                        TaskView.formatSpeedSuffix(cached.speed, cached.estimated === true)
                    );
                }
                return `
        <div class="od-assistant-msg-container flex items-start"${containerAttributes}>
            <div id='message-container-${assistant_message.message_id}' class="px-2 bg-transparent w-full">
                <div id='message-content-${assistant_message.message_id}'>
                    ${content}
                </div>
                ${metaRowHtml}
                ${temp.content.firstElementChild.outerHTML}
            </div>
        </div>
        `;
            }
        }
        const html = `
        <div class="od-assistant-msg-container flex items-start"${containerAttributes}>
            <div id='message-container-${assistant_message.message_id}' class="px-2 bg-transparent w-full">
                <div id='message-content-${assistant_message.message_id}'>
                    ${content}
                </div>
                ${metaRowHtml}
                ${usageHtml}
            </div>
        </div>
        `;
        return html;
    }

    createEmptyAssistantContainer(message_id) {
        return `
        <div class="od-assistant-msg-container flex items-start">
            <div id='message-container-${message_id}' class="px-2 bg-transparent w-full">
                <div id='message-content-${message_id}'>
                </div>
            </div>
        </div>
        `;
    }

    _removeUsageOutside(messageContainer) {
        this.getHistoryContainer()
            .querySelectorAll('.message-usage')
            .forEach((el) => {
                if (!messageContainer.contains(el)) {
                    el.remove();
                }
            });
    }

    _getHistoryMessageIndexById(messageId) {
        if (typeof messageId !== 'string' || messageId.length === 0) return -1;
        return this._historyMessages.findIndex((message) => message?.message_id === messageId);
    }

    _hasOlderHistory() {
        return this._historyRenderStartIndex > 0;
    }

    _isHistoryMessageBeforeRenderedWindow(messageId) {
        const index = this._getHistoryMessageIndexById(messageId);
        return index >= 0 && index < this._historyRenderStartIndex;
    }

    /**
     * 判断 index 处的 assistant 消息在用户视角是否与下一条可见 assistant 消息
     * 逻辑连续：两者之间只允许夹着渲染时被跳过的消息，如 hook 拒绝自动恢复
     * 写入的 internal user message、尚未产出内容的空 assistant 消息。
     */
    _isLogicallyConsecutiveAssistant(index) {
        for (let i = index + 1; i < this._historyMessages.length; i++) {
            const message = this._historyMessages[i];
            if (!message) return false;
            if (message.role === 'assistant' && Array.isArray(message.content) && message.content.length > 0) {
                return true;
            }
            if (TaskView.isRenderableHistoryMessage(message)) return false;
        }
        return false;
    }

    /**
     * 从 start（链首 assistant）开始收集一条可合并的 assistant 链，返回 null 表示不可合并。
     * 链 = 从 start 起连续的 assistant 消息（中间允许夹 internal user 等渲染时被跳过的
     * 消息，遇可见 user 消息或 compact 边界即止）。合并条件：链尾有内容、链尾不是正在
     * 流式输出的消息（运行中的消息保持逐条渲染兜底，任务结束 reload 后再合并）、
     * 整条链落在当前渲染窗口内（链延伸进已渲染窗口时合并会产生重复容器）、
     * 链首内容不承载 compact 边界（合并会破坏边界在 part 序列中的定位）。
     */
    _collectMergeableAssistantChain(start, end, runningAssistantIdx) {
        const head = this._historyMessages[start];
        if (!head || head.role !== 'assistant' || !Array.isArray(head.content) || head.content.length === 0) {
            return null;
        }
        if (this._getAssistantCompactBoundary(head.message_id)) return null;
        const chain = [head];
        let tailIndex = start;
        for (let i = start + 1; i < this._historyMessages.length; i++) {
            const message = this._historyMessages[i];
            if (!message || TaskView.isCompactBoundaryMessage(message)) break;
            if (message.role !== 'user' && message.role !== 'assistant') break;
            if (message.role === 'user' && shouldRenderUserHistoryMessage(message)) break;
            if (message.role !== 'assistant') continue;
            chain.push(message);
            tailIndex = i;
        }
        const tail = chain[chain.length - 1];
        if (!Array.isArray(tail.content) || tail.content.length === 0) return null;
        if (tailIndex === runningAssistantIdx) return null;
        if (tailIndex >= end) return null;
        if (this._getAssistantCompactBoundary(tail.message_id)) return null;
        return { chain, tailIndex };
    }

    /**
     * 合并链的虚拟消息：parts 拼接成单数组（位置索引天然唯一，折叠条/披露状态键
     * 不冲突），usage 取链尾，耗时取链首 startAt → 链尾 finishAt（含恢复间隔），
     * 写入 mergedTurnDurationMs 供 extractAssistantTurnDurationMs 优先读取。
     */
    _buildMergedAssistantMessage(chain) {
        const head = chain[0];
        const tail = chain[chain.length - 1];
        const parts = [];
        for (const message of chain) {
            if (Array.isArray(message.content)) {
                parts.push(...message.content);
            }
        }
        const execution = { ...(tail.metadata?.execution || {}) };
        const headStart = head?.metadata?.execution?.startAt;
        const tailFinish = tail?.metadata?.execution?.finishAt;
        if (typeof headStart === 'number' && typeof tailFinish === 'number' && tailFinish >= headStart) {
            execution.mergedTurnDurationMs = tailFinish - headStart;
        }
        return {
            role: 'assistant',
            message_id: tail.message_id,
            content: parts,
            ...(tail.usage !== undefined ? { usage: tail.usage } : {}),
            metadata: { ...(tail.metadata || {}), execution }
        };
    }

    /**
     * 实时流式路径的 continuation 标记：新 assistant 气泡即将插入时，若历史
     * 序列中它紧邻的前一条可见消息也是 assistant（中间只有 internal user 等
     * 不可渲染消息），给前一条已渲染的 assistant 气泡打上标记，与 reload 后
     * 的全量渲染观感保持一致。当前消息此时通常尚未并入 _historyMessages，
     * 因此从序列末尾向前探测。
     */
    _markPreviousAssistantAsContinuation() {
        for (let i = this._historyMessages.length - 1; i >= 0; i--) {
            const message = this._historyMessages[i];
            if (!message) return;
            if (message.role === 'assistant') {
                if (!Array.isArray(message.content) || message.content.length === 0) continue;
                const container =
                    this._messageContainerCache.get(message.message_id) ||
                    this.querySelector(`#message-container-${message.message_id}`);
                const wrapper = container?.closest('.od-assistant-msg-container');
                if (wrapper) wrapper.setAttribute('data-continuation', 'true');
                return;
            }
            if (TaskView.isRenderableHistoryMessage(message)) return;
        }
    }

    /**
     * 定位已合并 assistant 链的链尾容器。合并后容器挂在链尾消息 id 上，链首/中段
     * 消息的 id 在 DOM 中不存在，按消息 id 找 DOM 的路径（replace、导航定位）需要
     * 重定向到链尾容器。链边界探测规则与 _collectMergeableAssistantChain 一致：
     * 遇可见 user 消息 / compact 边界即止，空 assistant 与不可渲染 user 消息跳过。
     * 返回 null 表示该消息不属于已渲染的合并链。
     */
    _findMergedChainTailContainer(messageId) {
        const index = this._getHistoryMessageIndexById(messageId);
        if (index < 0 || this._historyMessages[index]?.role !== 'assistant') return null;
        let tailMessageId = null;
        for (let i = index + 1; i < this._historyMessages.length; i++) {
            const message = this._historyMessages[i];
            if (!message || TaskView.isCompactBoundaryMessage(message)) break;
            if (message.role === 'user') {
                if (shouldRenderUserHistoryMessage(message)) break;
                continue;
            }
            if (message.role !== 'assistant') break;
            if (!Array.isArray(message.content) || message.content.length === 0) continue;
            tailMessageId = message.message_id;
        }
        if (!tailMessageId) return null;
        const escapedId =
            typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
                ? CSS.escape(tailMessageId)
                : String(tailMessageId).replace(/[^a-zA-Z0-9_-]/g, '\\$&');
        const container = this.querySelector(`#message-container-${escapedId}`);
        return container?.closest('[data-merged-chain="true"]') ? container : null;
    }

    _renderHistoryRangeToHtml(startIndex, endIndex, options = {}) {
        const htmlParts = [];
        const start = Math.max(0, startIndex);
        const end = Math.min(endIndex, this._historyMessages.length);
        const usageAssistantIdx = options.usageAssistantIdx ?? -1;

        for (let i = start; i < end; i++) {
            const message = this._historyMessages[i];
            if (message.role === 'user') {
                if (!shouldRenderUserHistoryMessage(message)) continue;
                const parts = getRenderableUserParts(message, message.content);
                if (options.markRenderedUserParts) {
                    markRenderedUserParts(this._renderedUserParts, message.message_id, parts.length);
                }
                htmlParts.push(this.renderUserMessage(message));
            } else if (message.role === 'assistant') {
                if (!Array.isArray(message.content) || message.content.length === 0) continue;
                // 逻辑连续的 assistant 链（hook 拒绝自动恢复等场景，中间只夹 internal
                // user 等不可渲染消息）合并为一条消息渲染：链首过程进入「查看过程」
                // 折叠条，末段正文是唯一最终结果；运行中链尾等不可合并场景退回
                // data-continuation 标记兜底
                const mergeChain = this._collectMergeableAssistantChain(i, end, options.runningAssistantIdx);
                if (mergeChain && mergeChain.tailIndex > i) {
                    const merged = this._buildMergedAssistantMessage(mergeChain.chain);
                    htmlParts.push(
                        this.renderAssistantMessage(merged, mergeChain.tailIndex === usageAssistantIdx, {
                            isRunning: false,
                            historyIndex: mergeChain.tailIndex,
                            containerAttributes: 'data-merged-chain="true"'
                        })
                    );
                    // 链内消息的 goal 评估卡片仍按各自消息锚定渲染，不能因合并被跳过
                    for (const chainMessage of mergeChain.chain) {
                        const chainGoalHtml = renderGoalEvaluationRecordsHtml(
                            getGoalEvaluationRecordsForMessage(this._historyGoalEvaluationRecords, chainMessage),
                            this.task_id,
                            taskViewT
                        );
                        if (chainGoalHtml) {
                            htmlParts.push(chainGoalHtml);
                        }
                    }
                    i = mergeChain.tailIndex;
                    continue;
                }
                htmlParts.push(
                    this.renderAssistantMessage(message, i === usageAssistantIdx, {
                        isRunning: i === options.runningAssistantIdx,
                        historyIndex: i,
                        containerAttributes: this._isLogicallyConsecutiveAssistant(i) ? 'data-continuation="true"' : ''
                    })
                );
            } else if (TaskView.isCompactBoundaryMessage(message)) {
                const target = this._historyMessages.find(
                    (item) => item.role === 'assistant' && item.message_id === message.kept_anchor_message_id
                );
                if (
                    !target ||
                    this._getAssistantCompactBoundary(target.message_id) !== message ||
                    !Array.isArray(target.content) ||
                    message.kept_anchor_start_part_index > target.content.length
                ) {
                    htmlParts.push(TaskView.renderCompactBoundary(message));
                }
            }
            const goalEvaluationHtml = renderGoalEvaluationRecordsHtml(
                getGoalEvaluationRecordsForMessage(this._historyGoalEvaluationRecords, message),
                this.task_id,
                taskViewT
            );
            if (goalEvaluationHtml) {
                htmlParts.push(goalEvaluationHtml);
            }
        }

        return htmlParts.join('');
    }

    _renderInitialHistoryWindow(messages, options = {}) {
        this._activeUserMessageEdit?.close(true);
        // 整体重建历史 DOM 会移除确认卡片节点，先按相同语义收尾并摘掉 document 监听
        this._removeLeavingMsgConfirmCard();
        this._dismissMsgConfirmCard(true);
        this._chatFind?.refresh();
        this._navigationHistorySource = null;
        this._historyMessages = Array.isArray(messages) ? messages : [];
        if (this._userMessageEditDrafts.size > 0) {
            const retainedIds = new Set(
                this._historyMessages
                    .filter((message) => message.role === 'user' && shouldRenderUserHistoryMessage(message))
                    .map((message) => message.message_id)
            );
            for (const messageId of this._userMessageEditDrafts.keys()) {
                if (!retainedIds.has(messageId)) this._userMessageEditDrafts.delete(messageId);
            }
        }
        this._historyGoalEvaluationRecords = getTaskGoalEvaluationRecords(options.goal, options.goalFinalSnapshots);
        this._historyRenderStartIndex = TaskView.findHistoryBatchStart(
            this._historyMessages,
            this._historyMessages.length
        );

        const historyContainer = this.getHistoryContainer();
        let runningAssistantIdx = -1;
        if (this.task_status === 'running') {
            for (let index = this._historyMessages.length - 1; index >= 0; index -= 1) {
                if (this._historyMessages[index]?.role === 'assistant') {
                    runningAssistantIdx = index;
                    break;
                }
            }
        }
        const htmlParts = [
            this._renderHistoryRangeToHtml(this._historyRenderStartIndex, this._historyMessages.length, {
                markRenderedUserParts: true,
                usageAssistantIdx: options.usageAssistantIdx,
                runningAssistantIdx
            })
        ];
        const unanchoredGoalEvaluationHtml = renderGoalEvaluationRecordsHtml(
            getUnanchoredGoalEvaluationRecords(this._historyGoalEvaluationRecords, this._historyMessages),
            this.task_id,
            taskViewT
        );
        if (unanchoredGoalEvaluationHtml) {
            htmlParts.push(unanchoredGoalEvaluationHtml);
        }

        for (const message of this._historyMessages) {
            this.removePendingGoalSupplementForIds(getGoalSupplementIds(message));
            if (isGoalEditReminderMessage(message)) {
                const goalId = getGoalEditReminderGoalId(message);
                if (goalId) {
                    this.removePendingGoalEditByGoalId(goalId);
                }
            }
        }

        for (const message of this._pendingGoalSupplementMessages) {
            htmlParts.push(this.renderPendingGoalSupplementMessage(message));
        }
        // 全量重渲染时恢复已被消费但等待 LLM 响应的过渡态卡片
        for (const message of this._consumedGoalSupplementPendingItems) {
            htmlParts.push(this.renderConsumedGoalSupplementMessage(message));
        }
        const shouldRestorePendingGoalEdit =
            this._pendingGoalEditMessage?.taskId === this.task_id &&
            TaskView.canShowWaitingAssistantPlaceholder(this.task_status, options.goal || this._currentGoal);
        if (shouldRestorePendingGoalEdit) {
            htmlParts.push(this.renderPendingGoalEditMessage(this._pendingGoalEditMessage));
        }

        historyContainer.innerHTML = htmlParts.join('');
        // 草稿表挂在视图实例上，整体重建 DOM 后要把胶囊补回对应消息下方
        this._restoreUserMessageDraftPills();
        if (shouldRestorePendingGoalEdit) {
            this._showWaitingAssistantPlaceholder({ force: true });
        }
        enhanceCodeBlocks(historyContainer);
        enhanceToolPreviewCards(historyContainer);
        renderMermaidBlocks(historyContainer);
        this._syncReasoningTimers(historyContainer);
        this._syncTurnFilesCards(historyContainer);
        this._syncPendingGoalEditToArtifacts();
    }

    _loadOlderHistoryBatch(options = {}) {
        if (this._loadingOlderHistory || !this._hasOlderHistory()) return false;

        const previousStartIndex = this._historyRenderStartIndex;
        const nextStartIndex = TaskView.findHistoryBatchStart(this._historyMessages, previousStartIndex);
        if (nextStartIndex >= previousStartIndex) return false;

        const historyContainer = this.getHistoryContainer();
        const preserveScrollPosition = options.preserveScrollPosition !== false;
        const previousScrollHeight = preserveScrollPosition ? historyContainer.scrollHeight : 0;
        const previousScrollTop = preserveScrollPosition ? historyContainer.scrollTop : 0;

        this._loadingOlderHistory = true;
        try {
            const html = this._renderHistoryRangeToHtml(nextStartIndex, previousStartIndex, {
                markRenderedUserParts: true
            });
            this._historyRenderStartIndex = nextStartIndex;

            if (html) {
                const template = document.createElement('template');
                template.innerHTML = html;
                const insertedElements = Array.from(template.content.children);
                historyContainer.insertBefore(template.content, historyContainer.firstChild);

                for (const element of insertedElements) {
                    enhanceCodeBlocks(element);
                    enhanceToolPreviewCards(element);
                    renderMermaidBlocks(element);
                    this._syncTurnFilesCards(element);
                }
                // 补载的历史消息若持有草稿，胶囊要一并挂回
                this._restoreUserMessageDraftPills();
            }

            if (preserveScrollPosition) {
                const scrollDelta = historyContainer.scrollHeight - previousScrollHeight;
                historyContainer.scrollTop = previousScrollTop + scrollDelta;
            }

            return true;
        } finally {
            this._loadingOlderHistory = false;
        }
    }

    _loadOlderHistoryFromScroll() {
        const historyContainer = this.getHistoryContainer();
        let loaded = false;
        let guard = 0;
        while (
            this._hasOlderHistory() &&
            historyContainer.scrollTop <= TASKVIEW_HISTORY_TOP_LOAD_THRESHOLD_PX &&
            guard < TASKVIEW_HISTORY_VIEWPORT_FILL_GUARD
        ) {
            if (!this._loadOlderHistoryBatch()) break;
            loaded = true;
            guard += 1;
        }
        return loaded;
    }

    _fillHistoryViewportIfNeeded() {
        const historyContainer = this.getHistoryContainer();
        if (historyContainer.clientHeight <= 0) return;

        let guard = 0;
        while (
            this._hasOlderHistory() &&
            historyContainer.scrollHeight <= historyContainer.clientHeight &&
            guard < TASKVIEW_HISTORY_VIEWPORT_FILL_GUARD
        ) {
            if (!this._loadOlderHistoryBatch({ preserveScrollPosition: false })) break;
            guard += 1;
        }
    }

    _applyHiddenUserProgressToHistory(progress) {
        this._chatFind?.refresh();
        this._navigationHistorySource = null;
        this._chatNavigation?.refresh();
        const index = this._getHistoryMessageIndexById(progress.message_id);
        if (index < 0) return;
        const message = this._historyMessages[index];
        if (!message || message.role !== 'user') return;
        const parts = getRenderableUserParts(progress, progress.last_part ? [progress.last_part] : []);
        const partIndex = getProgressPartIndex(progress);
        if (!Array.isArray(message.content)) {
            message.content = [];
        }
        if (parts.length > 0) {
            message.content[partIndex] = parts[0];
        }
        if (progress.rawText) {
            message.rawText = progress.rawText;
        }
        if (progress.timestamp) {
            message.timestamp = progress.timestamp;
        }
    }

    _applyHiddenUserReplaceToHistory(progress) {
        this._chatFind?.refresh();
        this._navigationHistorySource = null;
        this._chatNavigation?.refresh();
        const index = this._getHistoryMessageIndexById(progress.message_id);
        if (index < 0) return;
        const message = this._historyMessages[index];
        if (!message || message.role !== 'user') return;
        message.content = getRenderableUserParts(progress, progress.parts);
        if (progress.rawText) {
            message.rawText = progress.rawText;
        }
        if (progress.timestamp) {
            message.timestamp = progress.timestamp;
        }
    }

    _applyHiddenAssistantProgressToHistory(progress) {
        this._chatFind?.refresh();
        this._navigationHistorySource = null;
        this._chatNavigation?.refresh();
        const index = this._getHistoryMessageIndexById(progress.message_id);
        if (index < 0) return;
        const message = this._historyMessages[index];
        if (!message || message.role !== 'assistant' || !progress.last_part) return;
        if (!Array.isArray(message.content)) {
            message.content = [];
        }
        const partIndex = getProgressPartIndex(progress);
        message.content[partIndex] =
            progress.streaming === true ? { ...progress.last_part, streaming: true } : progress.last_part;
        if (TaskView.hasDisplayableUsage(progress.usage)) {
            message.usage = progress.usage;
        }
    }

    _applyHiddenAssistantReplaceToHistory(progress) {
        this._chatFind?.refresh();
        this._navigationHistorySource = null;
        this._chatNavigation?.refresh();
        // 增量 replace 的隐藏历史路径：被省略的前缀以 _historyMessages 中该消息的
        // 现有 content 为真源回填（隐藏消息不经过 _assistantPartsByMessage 缓存）；
        // 历史中无该消息或前缀长度不足时按纯尾部覆盖（后续全量快照兜底纠正）。
        let parts = Array.isArray(progress.parts) ? progress.parts : [];
        if (typeof progress.unmodifiedTail === 'number' && progress.unmodifiedTail > 0) {
            const index = this._getHistoryMessageIndexById(progress.message_id);
            const cachedParts = index >= 0 ? this._historyMessages[index]?.content : null;
            if (Array.isArray(cachedParts) && cachedParts.length >= progress.unmodifiedTail) {
                parts = [...cachedParts.slice(0, progress.unmodifiedTail), ...parts];
            }
        }
        const messageIndex = this._getHistoryMessageIndexById(progress.message_id);
        if (messageIndex < 0) return;
        const message = this._historyMessages[messageIndex];
        if (!message || message.role !== 'assistant') return;
        message.content = parts;
        if (progress.metadata) {
            message.metadata = progress.metadata;
        }
        if (TaskView.hasDisplayableUsage(progress.usage)) {
            message.usage = progress.usage;
        }
    }

    /**
     * 可见消息的历史同步：把流式/replace 得到的 assistant 消息并入 _historyMessages。
     * 复制按钮与 HTML 导出都以 _historyMessages 为数据源，缺少同步会导致
     * 任务结束后立即复制不到内容、导出 HTML 缺少刚完成的整轮对话。
     */
    _syncAssistantMessageToHistory(messageId, parts, extra = {}) {
        this._chatFind?.refresh();
        if (!messageId || !Array.isArray(parts) || parts.length === 0) return;
        const index = this._getHistoryMessageIndexById(messageId);
        if (index >= 0) {
            const message = this._historyMessages[index];
            if (!message || message.role !== 'assistant') return;
            message.content = [...parts];
            if (extra.metadata) {
                message.metadata = extra.metadata;
            }
            if (extra.usage) {
                message.usage = extra.usage;
            }
            return;
        }
        this._navigationHistorySource = null;
        this._historyMessages.push({
            role: 'assistant',
            message_id: messageId,
            content: [...parts],
            ...(extra.metadata ? { metadata: extra.metadata } : {}),
            ...(extra.usage ? { usage: extra.usage } : {})
        });
        this._chatNavigation?.refresh();
    }

    /** 可见用户消息的历史同步：首帧 push 新消息，同消息的后续 part 帧按 partIndex 合并。 */
    _syncUserMessageToHistory(progress, parts, partIndex) {
        this._chatFind?.refresh();
        if (!progress.message_id) return;
        let index = this._getHistoryMessageIndexById(progress.message_id);
        if (index < 0) {
            this._navigationHistorySource = null;
            this._historyMessages.push({
                role: 'user',
                message_id: progress.message_id,
                content: []
            });
            this._chatNavigation?.refresh();
            index = this._historyMessages.length - 1;
        }
        const message = this._historyMessages[index];
        if (!message || message.role !== 'user') return;
        if (progress.metadata) message.metadata = progress.metadata;
        if (!Array.isArray(message.content)) {
            message.content = [];
        }
        if (parts.length > 0) {
            message.content[partIndex] = parts[0];
        }
        if (progress.rawText) {
            message.rawText = progress.rawText;
        }
        if (progress.timestamp) {
            message.timestamp = progress.timestamp;
        }
    }

    /** 可见用户消息 replace（slash skill 替换文本）的历史同步，与 _applyHiddenUserReplaceToHistory 对齐。 */
    _syncUserReplaceToHistory(progress) {
        this._chatFind?.refresh();
        if (!progress.message_id) return;
        let index = this._getHistoryMessageIndexById(progress.message_id);
        if (index < 0) {
            this._navigationHistorySource = null;
            this._historyMessages.push({
                role: 'user',
                message_id: progress.message_id,
                content: []
            });
            this._chatNavigation?.refresh();
            index = this._historyMessages.length - 1;
        }
        const message = this._historyMessages[index];
        if (!message || message.role !== 'user') return;
        if (progress.metadata) message.metadata = progress.metadata;
        message.content = getRenderableUserParts(progress, progress.parts);
        if (progress.rawText) {
            message.rawText = progress.rawText;
        }
        if (progress.timestamp) {
            message.timestamp = progress.timestamp;
        }
    }

    _removeWaitingAssistantPlaceholder() {
        const waitingPlaceholder = this.getHistoryContainer()?.querySelector('.waiting-usage-placeholder');
        if (waitingPlaceholder) waitingPlaceholder.remove();
    }

    _showWaitingAssistantPlaceholder(options = {}) {
        const historyContainer = this.getHistoryContainer();
        const existingPlaceholder = historyContainer.querySelector('.waiting-usage-placeholder');
        if (!options.force && TaskView.hasAssistantOutputAfterLatestUser(historyContainer)) {
            existingPlaceholder?.remove();
            return;
        }
        if (existingPlaceholder) {
            historyContainer.appendChild(existingPlaceholder);
            // 追加对话窗口内旧回合胶囊可能仍挂在上一条消息上，复用占位符时一并清理
            this._removeUsageOutside(existingPlaceholder);
            return;
        }

        historyContainer.insertAdjacentHTML('beforeend', TaskView.createWaitingAssistantPlaceholderHtml());
        // submitMessage / 队列消息自动发送会在旧回合胶囊仍挂在上一条消息上时先显示
        // 占位胶囊，用户消息 progress 到达前的窗口内会出现两个胶囊；按「仅保留
        // 最新一条胶囊」的既有规则立即清理占位符之外的旧胶囊
        this._removeUsageOutside(historyContainer.querySelector('.waiting-usage-placeholder'));
        // 首 token 之前的等待期（含模型思考期）同步展示上下文占用胶囊：
        // 此阶段尚无输出词数与速度可测，先让「总计/上下文占比」持续可见；
        // 模型开始输出后占位被移除，由首条 assistant progress 的正常胶囊接管
        const waitingBody = historyContainer.querySelector('.waiting-usage-placeholder > .px-2');
        if (!waitingBody) return;
        const baseline = this._contextUsageBaseline;
        if (baseline && baseline.t > 0) {
            waitingBody.insertAdjacentHTML(
                'beforeend',
                TaskView.formatUsageHtml(
                    { prompt_tokens: baseline.p, completion_tokens: 0, total_tokens: baseline.t },
                    this._modelContextSize,
                    true
                )
            );
        } else {
            // 任务首轮（无 usage 基线）：没有总计/占比可显示，但保留词数胶囊让统计持续在位
            const outputOnlyText = escapeHtml(taskViewT('renderer.taskview.usage.outputOnly', { output: 0 }));
            waitingBody.insertAdjacentHTML(
                'beforeend',
                `<span class="message-usage text-xs text-gray-400 mt-3 flex items-center gap-1" data-prompt-tokens="0" data-completion-tokens="0" data-total-tokens="0" data-streaming="true"><span class="usage-spinner">${TaskView.SPINNER_SVG}</span><span class="usage-text">${outputOnlyText}</span></span>`
            );
        }
    }

    static formatRetryStatusHtml(progress) {
        const remainingMs = Math.max(0, (progress.next_retry_at || Date.now()) - Date.now());
        const seconds = Math.ceil(remainingMs / 1000);
        const retryTime = new Date(progress.next_retry_at || Date.now()).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        });
        const statusText =
            progress.status === 'retrying'
                ? taskViewT('renderer.taskview.retry.retrying', { attempt: progress.attempt })
                : taskViewT('renderer.taskview.retry.scheduled', { attempt: progress.attempt, retryTime, seconds });
        const errorText = progress.error_message ? escapeHtml(progress.error_message) : '';
        const retryNowButton =
            progress.status === 'scheduled'
                ? `<button class="od-retry-now-btn ml-auto self-center inline-flex items-center gap-1 flex-shrink-0 rounded-md px-3 py-1.5 text-xs font-medium
                    bg-amber-200 text-amber-800
                    hover:bg-amber-300 active:bg-amber-400
                    transition-colors duration-150"
                    data-action="retry-now"
                    title="${taskViewT('renderer.taskview.retry.skipWait')}">
                    <i class="fa-solid fa-arrow-rotate-right text-[11px]"></i>${taskViewT('renderer.taskview.retry.now')}
                  </button>`
                : '';

        return `
        <div class="od-task-retry-status my-2 mx-2 rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-amber-700 text-xs" data-retry-status="true">
            <div class="flex items-center gap-2 font-medium">
                <i class="fa-solid fa-circle-notch fa-spin"></i>
                <span>${taskViewT('renderer.taskview.retry.title')}</span>
                ${retryNowButton}
            </div>
            <div class="mt-1">${escapeHtml(statusText)}</div>
            ${errorText ? `<div class="mt-1 text-amber-700/80 break-words">${taskViewT('renderer.taskview.retry.lastError', { error: errorText })}</div>` : ''}
        </div>
        `;
    }

    handleRetryProgress(progress) {
        const existing = this.querySelector('.od-task-retry-status');
        if (progress.status === 'cleared') {
            existing?.remove();
            return;
        }

        const html = TaskView.formatRetryStatusHtml(progress);
        if (existing) {
            existing.outerHTML = html;
        } else {
            this.getHistoryContainer().insertAdjacentHTML('beforeend', html);
        }

        // 绑定"立即重试"按钮事件
        if (progress.status === 'scheduled') {
            const btn = this.querySelector('.od-retry-now-btn');
            if (btn && !btn._boundRetryNow) {
                btn._boundRetryNow = true;
                btn.addEventListener('click', async () => {
                    btn.disabled = true;
                    btn.textContent = taskViewT('renderer.taskview.retry.inProgress');
                    try {
                        await window.taskManagerAPI.skipRetryDelay(this.task_id);
                    } catch (err) {
                        console.error('skipRetryDelay failed:', err);
                        btn.disabled = false;
                        btn.textContent = taskViewT('renderer.taskview.retry.now');
                    }
                });
            }
        }
    }

    handleAssistantReplace(progress) {
        // 增量 replace：parts 只携带尾部 N 个新 parts，省略的前缀从本地缓存回填
        // （unmodifiedTail 指明被省略的前缀长度）。缓存缺失时按纯尾部渲染——
        // 宁可短暂显示不完整也不能捏造不存在的旧内容，后续全量快照会自然纠正。
        if (typeof progress.unmodifiedTail === 'number' && progress.unmodifiedTail > 0) {
            const cachedParts = this._assistantPartsByMessage.get(progress.message_id) || [];
            if (cachedParts.length >= progress.unmodifiedTail) {
                progress = {
                    ...progress,
                    parts: [...cachedParts.slice(0, progress.unmodifiedTail), ...progress.parts]
                };
            }
        }
        const previousRenderState = this._assistantRenderStateByMessage.get(progress.message_id);
        // 定型快照（finalized）发出时任务可能仍为 running，本条消息仍需
        // 按非流式处理，不得因 task_status 为 running 而提前返回
        const messageFinalized = progress.finalized === true;
        if (previousRenderState?.isRunning === false && progress.task_status === 'running' && !messageFinalized) {
            return;
        }
        const history_container = this.getHistoryContainer();
        let message_container =
            this._messageContainerCache.get(progress.message_id) ||
            this.querySelector(`#message-container-${progress.message_id}`);

        if (!message_container && this._isHistoryMessageBeforeRenderedWindow(progress.message_id)) {
            this._applyHiddenAssistantReplaceToHistory(progress);
            return;
        }

        // 合并链成员（链首/中段）的 id 在 DOM 中没有容器：重定向到链尾合并容器，
        // 否则下面的重建逻辑会为它新建一个重复气泡。命中后由下面的 merged-chain
        // 守卫接管：只同步历史、不重建 DOM
        if (!message_container) {
            message_container = this._findMergedChainTailContainer(progress.message_id);
        }

        // 终态 replace 作用于已合并链的链尾消息时，不把合并容器重建成单条消息——
        // 容器承载整条链的内容，按单条消息逻辑重建/删除都会破坏链首渲染。
        // reload 后 _historyMessages 已是终态，合并内容与替换快照一致，这里只同步历史
        if (message_container?.closest('[data-merged-chain="true"]')) {
            if (progress.parts.length > 0) {
                this._syncAssistantMessageToHistory(progress.message_id, progress.parts, {
                    usage: TaskView.hasDisplayableUsage(progress.usage) ? progress.usage : undefined,
                    metadata: progress.metadata
                });
            }
            return;
        }

        // 停止后迟到的重试快照：主进程 turn 仍在运行（chunk task_status=running），
        // 本地任务已终态（stopped/failed）、消息还处于流式渲染态，三者组合说明这是
        // 乱序到达的滞后快照（如 LLM 重试路径携带 error part 的 replace）。不重建
        // DOM——终态后渲染应冻结，重建会把 error part 写进气泡且无终态快照再纠正
        // （定型快照总是先于 stopped 反馈到达，乱序时这里兜底）；内容仍同步到
        // _historyMessages，导出/复制拿到最新数据，下次 reload 视觉归一。
        // 终态判断必须用真正终态（stopped/failed）：组件状态在订阅回调里晚于事件
        // 分发更新，waiting（askUser 暂停）等过渡态收到 chunk running 的恢复回合
        // replace 必须正常渲染；任务终态 + chunk 也非 running 的 replace（订阅
        // 反馈补发的最后一条 assistant 全量快照）与定型快照也不受此守卫影响
        const isStaleRetryReplace =
            messageFinalized !== true &&
            progress.task_status === 'running' &&
            (this.task_status === 'stopped' || this.task_status === 'failed') &&
            previousRenderState?.isRunning === true;
        if (isStaleRetryReplace) {
            if (progress.parts.length > 0) {
                this._syncAssistantMessageToHistory(progress.message_id, progress.parts, {
                    usage: TaskView.hasDisplayableUsage(progress.usage) ? progress.usage : undefined,
                    metadata: progress.metadata
                });
            }
            return;
        }

        if (progress.parts.length === 0) {
            if (message_container) {
                const wrapper = message_container.closest('.od-assistant-msg-container');
                if (wrapper) {
                    wrapper.remove();
                } else {
                    message_container.remove();
                }
                this._messageContainerCache.delete(progress.message_id);
                this._assistantPartsByMessage.delete(progress.message_id);
                this._assistantRenderStateByMessage.delete(progress.message_id);
                this._assistantDisclosureStateByMessage.delete(progress.message_id);
                this._assistantOutputPlanByMessage.delete(progress.message_id);
            }
            if (TaskView.canShowWaitingAssistantPlaceholder(progress.task_status, this._currentGoal)) {
                this._showWaitingAssistantPlaceholder();
            }
            return;
        }

        if (!message_container) {
            this._removeWaitingAssistantPlaceholder();
            history_container.insertAdjacentHTML('beforeend', this.createEmptyAssistantContainer(progress.message_id));
            message_container = this.querySelector(`#message-container-${progress.message_id}`);
            if (!message_container) return;
            this._messageContainerCache.set(progress.message_id, message_container);
            // hook 拒绝自动恢复等场景：新气泡与上一条 assistant 逻辑连续，补打标记
            this._markPreviousAssistantAsContinuation();
        }

        const message_content = message_container.querySelector(`#message-content-${progress.message_id}`);
        if (!message_content) return;
        const processScrollFollowState = this._captureProcessScrollFollowState(message_content);

        // 定型快照（finalized）即使 task_status=running 也按非流式处理
        const isRunning = progress.task_status === 'running' && progress.finalized !== true;
        const parts = progress.parts;
        const turnDurationMs = extractAssistantTurnDurationMs(progress);
        this._rememberAssistantOutput(progress.message_id, parts, {
            isRunning,
            turnDurationMs
        });
        this._syncAssistantMessageToHistory(progress.message_id, parts, {
            usage: TaskView.hasDisplayableUsage(progress.usage) ? progress.usage : undefined,
            metadata: progress.metadata
        });
        if (!isRunning) {
            const execution = progress.metadata?.execution;
            const finishedAt =
                (typeof execution?.finishAt === 'number' && execution.finishAt) ||
                (typeof execution?.startAt === 'number' && execution.startAt);
            if (finishedAt) {
                this._lastAssistantCompletedAt = finishedAt;
            }
        }
        const disclosureState = this._collectDisclosureState(progress.message_id, message_content);
        message_content
            .querySelectorAll('.reasoning-block-od.reasoning-active')
            .forEach((el) => TaskView.finalizeReasoningBlock(el));
        const built = this._buildAssistantOutputRender(parts, {
            isRunning,
            messageId: progress.message_id,
            disclosureState,
            stampItemKeys: true,
            turnDurationMs: extractAssistantTurnDurationMs(progress)
        });
        message_content.innerHTML = built.html;
        // 运行中记录渲染计划，后续快照可以只重建尾部 item；已定型消息不再增量，
        // 同时清掉旧计划（计划里带着整条消息的 item HTML，不留给历史消息常驻）。
        if (isRunning) {
            this._recordAssistantOutputPlan(progress.message_id, built, message_content);
        } else {
            this._assistantOutputPlanByMessage.delete(progress.message_id);
        }
        this._placeAssistantCompactBoundary(progress.message_id, message_content);
        enhanceCodeBlocks(message_content);
        enhanceToolPreviewCards(message_content);
        renderMermaidBlocks(message_content, { defer: isRunning });
        // 定型后 DOM 结构不再变化，清掉已不存在的开合态 key
        if (!isRunning) this._pruneDisclosureState(progress.message_id, message_content);
        this._syncReasoningTimers(message_content);
        this._syncTurnFilesCards(message_content);
        this._restoreProcessScrollFollowState(message_content, processScrollFollowState);

        const usageEl = message_container.querySelector('.message-usage');
        if (TaskView.hasDisplayableUsage(progress.usage)) {
            this._rememberContextUsage(progress.usage);
            this._removeUsageOutside(message_container);
            // 终态 replace 重建胶囊时保留流式期间测得的 decode 速度，
            // 避免「回合一结束速度就消失」——速度定格在最后一次窗口测速值；
            // DOM 胶囊缺失（如 reload 后重建）时回读实例级最近测速缓存；
            // 词数用测速状态融合值而非 progress.usage 直读：请求开始时的
            // prompt 检查点 usage（completion=0）会把思考期间涨起来的词数清零
            const cachedSpeed = TaskView.getRecentSpeed(this.task_id);
            const cachedBelongsToMessage = cachedSpeed?.messageId === String(progress.message_id ?? '');
            const finalSpeed = usageEl?.dataset.speedValue
                ? Number(usageEl.dataset.speedValue)
                : cachedBelongsToMessage
                  ? cachedSpeed.speed
                  : null;
            const finalSpeedEstimated = usageEl?.dataset.speedValue
                ? usageEl.dataset.speedEstimated === 'true'
                : cachedBelongsToMessage
                  ? cachedSpeed.estimated === true
                  : false;
            // 完成态 usage（completion>0）真实权威，直接采用；请求开始的 prompt 检查点
            // （completion=0）只提供 prompt/total，词数用测速状态融合值，避免把思考
            // 期间涨起来的词数清零
            const usageTokensForReplace = TaskView.getUsageDisplayTokens(progress.usage);
            let displayTokens;
            if (usageTokensForReplace.completionTokens > 0) {
                displayTokens = progress.usage;
            } else {
                // 测速状态必须属于本消息（_trackOutputSpeed 每条消息重建 state），
                // 否则会把另一条消息的累计词数错误地叠到这条上
                const stateBelongsToMessage = this._speedMessageState?.messageId === String(progress.message_id ?? '');
                const stateTokens = stateBelongsToMessage ? this._computeDisplayTokensFromState() : null;
                displayTokens = {
                    prompt_tokens: usageTokensForReplace.promptTokens,
                    completion_tokens: stateTokens ? stateTokens.completion : 0,
                    total_tokens: stateTokens
                        ? Math.max(usageTokensForReplace.totalTokens, stateTokens.total)
                        : usageTokensForReplace.totalTokens
                };
            }
            const usageHtml = TaskView.formatUsageHtml(
                displayTokens,
                this._modelContextSize,
                false,
                finalSpeed,
                finalSpeedEstimated
            );
            if (usageEl) {
                usageEl.outerHTML = usageHtml;
            } else {
                message_container.insertAdjacentHTML('beforeend', usageHtml);
            }
        } else if (usageEl) {
            usageEl.dataset.streaming = 'false';
            const spinnerEl = usageEl.querySelector('.usage-spinner');
            if (spinnerEl) {
                spinnerEl.style.display = 'none';
            }
        }

        // 任务非运行状态时（已完成），为消息追加时间戳与 hover 菜单
        if (!isRunning) {
            const execution = progress.metadata?.execution;
            const existingTimestampEl = message_container.querySelector('.od-msg-meta-row .od-msg-timestamp');
            if (existingTimestampEl) {
                // waiting 暂停（askUser / 权限确认等）期间先建的行停留在回合开始
                // 时刻（startAt），回合真正结束的精确 finishAt 到达后刷新一次
                if (typeof execution?.finishAt === 'number') {
                    existingTimestampEl.textContent = TaskView.formatRelativeTime(execution.finishAt);
                }
            } else {
                const ts =
                    (typeof execution?.finishAt === 'number' && execution.finishAt) ||
                    (typeof execution?.startAt === 'number' && execution.startAt) ||
                    this._lastAssistantCompletedAt ||
                    Date.now();
                const metaRowHtml = this._assistantMetaRow(ts, progress.message_id);
                if (metaRowHtml) {
                    const usageEl2 = message_container.querySelector('.message-usage');
                    if (usageEl2) {
                        usageEl2.insertAdjacentHTML('beforebegin', metaRowHtml);
                    } else {
                        message_container.insertAdjacentHTML('beforeend', metaRowHtml);
                    }
                }
            }
        }
    }

    /**
     * tool_call part 按卡片增量快路径的判定：part 为 tool_call、前后同为 tool_call、
     * toolcall id 一一对应，且每个 toolcall 的状态相对上一帧未发生变化。
     * 状态未变即视为同一批卡片的续帧：既包括运行中终端命令的 live 输出 tick，
     * 也包括参数仍在流式输出（全部 pending）或执行中卡片详情随快照增长的帧。
     * 静态纯函数，便于单测覆盖。
     */
    static canPatchToolCallCards(progress, previousPart, isRunning) {
        if (
            progress?.last_part?.type !== 'tool_call' ||
            previousPart?.type !== 'tool_call' ||
            isRunning !== true ||
            !Array.isArray(progress.last_part.toolcalls) ||
            progress.last_part.toolcalls.length === 0 ||
            !Array.isArray(previousPart.toolcalls) ||
            previousPart.toolcalls.length !== progress.last_part.toolcalls.length
        ) {
            return false;
        }
        return progress.last_part.toolcalls.every((tc, i) => {
            const prev = previousPart.toolcalls[i];
            if (!prev || prev.id !== tc.id) return false;
            // 状态迁移（pending → running、running → success/error）必须走全量渲染：
            // 增量快路径只追加输出文本，不重建卡片，会让状态徽标、终态输出、耗时
            // 永远停在上一帧（用户看到命令已经跑完却仍显示「运行中」）。
            // 状态未变则允许被增量跳过，这样「并行工具里一个先结束后，另一个长时间
            // 输出」不会每 tick 整条消息全量重渲。
            return prev.status === tc.status;
        });
    }

    /**
     * 增量追加时允许累积的文本节点上限。
     *
     * 每 200ms 一个 tick 都 append 一个文本节点，长时间运行的命令（dev server、
     * 持续日志）会堆出上万个节点；`pre-wrap` 下的排版成本随节点数增长，最终拖慢
     * 渲染进程。达到上限后合并为单个文本节点，内容等价。
     */
    static LIVE_OUTPUT_MAX_TEXT_NODES = 64;

    /** 增量渲染计划缓存上限（每条计划保存该消息的 item HTML 副本）。 */
    static OUTPUT_PLAN_CACHE_LIMIT = 2;

    /**
     * 运行中/参数流式阶段 tool_call part 的按卡片增量快路径。按 toolcall 逐个处理：
     *
     * 1. 运行中终端卡片携带 outputDelta（200ms live tick）：向 .terminal-tool-output
     *    追加纯文本，跳过任何 HTML 解析与节点替换（超长输出下每 200ms 一次的双重
     *    HTML 解析曾是渲染进程的重要 CPU 来源）。
     * 2. 运行中终端卡片无增量：按 toolcall id 配对，仅替换输出区域
     *    （.terminal-tool-scroll），保持 summary 与卡片其余节点。
     * 3. pending/running 的非终端卡片（writeFile 等，args 流式期间卡片详情每帧
     *    变化）：按 toolcall id 整卡替换。写文件只影响当前这一个工具调用，同消息
     *    其余卡片（含用户正在滚动的终端卡片）保持原节点，滚动位置不丢。
     *
     * 任一需要刷新的卡片无法定位（DOM 缺失、rendered 缺失、id 缺失），或 pending
     * 终端卡片需要开合态归一时返回 false，由上层全量渲染兜底。
     */
    static patchToolCallCards(message_content, toolcalls, partRenderedHtml, options = {}) {
        if (!Array.isArray(toolcalls) || toolcalls.length === 0) return false;
        const messageId = typeof options.messageId === 'string' ? options.messageId : '';

        let template = null;
        if (typeof partRenderedHtml === 'string' && partRenderedHtml !== '') {
            template = document.createElement('template');
            template.innerHTML = partRenderedHtml;
        }

        // 先整体校验、后统一应用：任何一项定位失败都不能让 DOM 停在半更新的状态
        const textAppends = [];
        const scrollReplacements = [];
        const cardReplacements = [];
        for (const tc of toolcalls) {
            if (typeof tc?.id !== 'string' || tc.id === '') return false;
            const escapedId = tc.id.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
            const liveCard = message_content.querySelector(`[data-toolcall-id="${escapedId}"]`);
            const freshCard = template?.content.querySelector(`[data-toolcall-id="${escapedId}"]`) ?? null;

            if (tc.status === 'running' && typeof tc.outputDelta === 'string' && tc.outputDelta !== '') {
                // 已结束 / 本次没有增量 / 非终端卡片的 toolcall 不参与增量：
                // 它们不是本次要更新的目标，不应因此把整条消息退回全量重建。
                const pre = liveCard?.querySelector('.terminal-tool-output');
                if (!liveCard || !pre) return false;
                textAppends.push({ pre, delta: tc.outputDelta, reset: tc.outputReset === true });
                continue;
            }
            // 状态未变的终态卡片无需刷新；pending/running 卡片可能随 args 流式变化
            if (tc.status !== 'pending' && tc.status !== 'running') continue;
            if (!liveCard || !freshCard) return false;
            const freshScroll = freshCard.querySelector('.terminal-tool-scroll');
            if (freshScroll) {
                // 终端卡片：pending 态的开合归一与摘要更新依赖全量渲染管线，不在此替换；
                // running 态仅替换输出区域，保持 summary 与卡片其余节点
                if (tc.status !== 'running') return false;
                const liveScroll = liveCard.querySelector('.terminal-tool-scroll');
                if (!liveScroll) return false;
                scrollReplacements.push({ freshScroll, liveScroll });
                continue;
            }
            if (liveCard.querySelector('.terminal-tool-scroll')) return false;
            // 非终端卡片：先把 live 的开合态搬到 fresh 并补齐稳定 key，再比较内容。
            // 归位必须先于比较——fresh 卡来自主进程原始渲染（固定 open、无 key 属性），
            // 不归一化的话 outerHTML 永远不等，会退化成每帧整卡替换。
            TaskView._alignCardDetailsState(liveCard, freshCard, { messageId, toolcallId: tc.id });
            // 内容未变化时保留原节点，避免无谓重建
            if (liveCard.outerHTML !== freshCard.outerHTML) {
                cardReplacements.push({ liveCard, freshCard });
            }
        }

        for (const { pre, delta, reset } of textAppends) {
            if (reset) {
                pre.textContent = delta;
            } else if (pre.childNodes.length >= TaskView.LIVE_OUTPUT_MAX_TEXT_NODES) {
                // 合并已有节点，避免长期运行累积出上万个文本节点
                pre.textContent = pre.textContent + delta;
            } else {
                pre.appendChild(document.createTextNode(delta));
            }
            const scroll = pre.closest('.terminal-tool-scroll');
            if (scroll) {
                scroll.scrollTop = scroll.scrollHeight;
            }
        }
        for (const { freshScroll, liveScroll } of scrollReplacements) {
            liveScroll.innerHTML = freshScroll.innerHTML;
            liveScroll.scrollTop = liveScroll.scrollHeight;
        }
        for (const { liveCard, freshCard } of cardReplacements) {
            liveCard.replaceWith(freshCard);
            // 与全量渲染保持一致：新卡片补跑代码块/预览增强（两者均幂等）
            enhanceCodeBlocks(freshCard);
            enhanceToolPreviewCards(freshCard);
        }
        return true;
    }

    _renderAssistantProgress(progress, history_container) {
        if (!progress.last_part) return false;

        const previousRenderState = this._assistantRenderStateByMessage.get(progress.message_id);
        if (previousRenderState?.isRunning === false && progress.task_status === 'running') {
            return false;
        }

        let message_container =
            this._messageContainerCache.get(progress.message_id) ||
            this.querySelector(`#message-container-${progress.message_id}`);
        const isNewMessage = !message_container;

        if (isNewMessage && this._isHistoryMessageBeforeRenderedWindow(progress.message_id)) {
            this._applyHiddenAssistantProgressToHistory(progress);
            return false;
        }

        if (isNewMessage) {
            this._removeWaitingAssistantPlaceholder();
            history_container.insertAdjacentHTML('beforeend', this.createEmptyAssistantContainer(progress.message_id));
            message_container = this.querySelector(`#message-container-${progress.message_id}`);
            if (!message_container) return false;
            this._messageContainerCache.set(progress.message_id, message_container);
            // hook 拒绝自动恢复等场景：新气泡与上一条 assistant 逻辑连续，补打标记
            this._markPreviousAssistantAsContinuation();
        }

        const message_content = message_container.querySelector(`#message-content-${progress.message_id}`);
        if (!message_content) return false;
        const processScrollFollowState = this._captureProcessScrollFollowState(message_content);

        // A display-only boundary must never shift the model part indices.
        message_content.querySelectorAll(':scope > .od-compact-boundary').forEach((element) => element.remove());

        const partIndex = getProgressPartIndex(progress);
        const parts = [...(this._assistantPartsByMessage.get(progress.message_id) || [])];
        const previousPart = parts[partIndex];
        const isRunning = progress.task_status === 'running';
        const isIncrementalTextPart =
            (progress.last_part?.type === 'text' || progress.last_part?.type === 'reasoning') &&
            progress.task_status === 'running';
        // streaming 标志是主进程对「该 part 仍在生成」的判定，必须原样保留：
        // 运行中同一 part 的增量快照才带 streaming=true；part 结束/切换后主进程
        // 发送的非流式快照（可能携带固化耗时）若被这里强行改写回 streaming=true，
        // 思考块会保持 reasoning-active 继续每秒计时，出现"早已结束还在已思考 N 秒"。
        // 同理，partIndex 未提供时不能假定 0 一定在流式（getFullTask 快照等场景）。
        const treatAsStreaming = isIncrementalTextPart && progress.streaming === true;
        // 增量补丁仅适用于「新旧快照都处于流式中的同一 part」；主进程在 part 结束时
        // 发送的非流式最终快照（streaming 标志消失，可能携带固化耗时）必须走全量
        // 渲染，思考块才能从 reasoning-active 切换为 completed 并定格计时。
        const canPatchStreamingPart =
            treatAsStreaming && previousPart?.streaming === true && previousPart.type === progress.last_part.type;
        // 运行中/参数流式阶段的 tool_call 快照：同一批 toolcall 且状态均未变化时，
        // 只需按 toolcall 粒度更新对应卡片（终端卡追加输出、非终端卡整卡替换），
        // 避免对整条消息做全量 morph + 增强——全量渲染会重置同消息内所有终端卡片
        // 的滚动条，且在写大文件时每个流式快照都会触发一次。
        const canPatchStreamingToolCall = TaskView.canPatchToolCallCards(progress, previousPart, isRunning);
        parts[partIndex] = treatAsStreaming ? { ...progress.last_part, streaming: true } : progress.last_part;
        this._rememberAssistantOutput(progress.message_id, parts, {
            isRunning
        });
        this._syncAssistantMessageToHistory(progress.message_id, parts, {
            usage: TaskView.hasDisplayableUsage(progress.usage) ? progress.usage : undefined
        });
        let patchedStreamingPart = false;
        // 流式光标在每次快照后追加到流式容器/末块内。在下一次快照的增量渲染前先移除，
        // 保证 updateStreamingText 的"已渲染块序列与 childNodes 一一对应"不被光标节点
        // 打破（否则每快照退化为全量重建，超长单回合下会引发全文档样式重算与布局）。
        message_content.querySelectorAll('.stream-cursor').forEach((el) => el.remove());
        if (canPatchStreamingToolCall) {
            patchedStreamingPart = TaskView.patchToolCallCards(
                message_content,
                progress.last_part.toolcalls,
                progress.last_part.rendered,
                { messageId: progress.message_id }
            );
        }
        if (canPatchStreamingPart) {
            const targets = message_content.querySelectorAll(`[data-streaming-part-index="${partIndex}"]`);
            if (targets.length > 0) {
                targets.forEach((target) => {
                    const text = String(parts[partIndex].text ?? parts[partIndex].rendered ?? '');
                    if (progress.last_part.type === 'reasoning') {
                        const block = target.closest('.reasoning-block-od');
                        if (block) {
                            // reasoning 正文优先 content 字段（后端真实字段），text 为旧数据兼容
                            const reasoningText = String(parts[partIndex].content ?? text);
                            TaskView.scheduleReasoningPreviewUpdate(block, reasoningText);
                        }
                        const scrollingContainer = target.closest('.reasoning-bubble, .reasoning-preview-area');
                        if (scrollingContainer) scrollingContainer.scrollTop = scrollingContainer.scrollHeight;
                    } else {
                        const html =
                            parts[partIndex].rendered || renderSafeMarkdown(String(parts[partIndex].text || ''));
                        updateStreamingText(target, html);
                    }
                });
                patchedStreamingPart = true;
            } else if (progress.last_part.type === 'reasoning') {
                // Collapsed minimal mode does not mount reasoning details while streaming.
                patchedStreamingPart = true;
            }
        }
        let patchedOutputTail = false;
        if (!patchedStreamingPart) {
            const disclosureState = this._collectDisclosureState(progress.message_id, message_content);
            const isTerminal = progress.task_status !== 'running';
            const built = this._buildAssistantOutputRender(parts, {
                isRunning: !isTerminal,
                messageId: progress.message_id,
                disclosureState,
                stampItemKeys: true,
                turnDurationMs: extractAssistantTurnDurationMs(progress)
            });
            if (isTerminal) {
                // Terminal updates may change the output hierarchy (for example, a normal
                // completion collapses the process timeline). Preview enhancers may also have
                // inserted nodes that are absent from built.html, so index-based morphing is
                // unsafe here.
                this._assistantOutputPlanByMessage.delete(progress.message_id);
                message_content
                    .querySelectorAll('.reasoning-block-od.reasoning-active')
                    .forEach((el) => TaskView.finalizeReasoningBlock(el));
                message_content.innerHTML = built.html;
            } else if (
                !(patchedOutputTail = this._tryPatchAssistantOutputTail(message_content, built, progress.message_id))
            ) {
                if (message_content.innerHTML !== built.html) {
                    // 增量 morph 可能替换掉带活跃计时器的思考块节点（完成态 class 与活跃态
                    // 不同导致 morphNode 整体替换）。被替换节点从文档脱钩后，每秒计时器
                    // setInterval 若不显式清理，会在游离节点上空转并在头部显示持续增长的
                    // 已思考耗时。与 disconnectedCallback 的 finalize 语义保持一致：先收尾
                    // 计时再 morph。
                    message_content
                        .querySelectorAll('.reasoning-block-od.reasoning-active')
                        .forEach((el) => TaskView.finalizeReasoningBlock(el));
                    TaskView.morphDomChildren(message_content, built.html);
                }
                this._recordAssistantOutputPlan(progress.message_id, built, message_content);
            }
        }
        if (!patchedStreamingPart && !patchedOutputTail) {
            // 与既有行为保持一致：终态更新同样执行增强器（代码块复制按钮、mermaid 等）。
            // 尾部增量路径只增强新插入的节点（见 _enhanceAssistantOutputTail）。
            if (isRunning) {
                message_content.querySelectorAll('[data-streaming-part-index]').forEach((target) => {
                    const targetPart = parts[Number(target.dataset.streamingPartIndex)];
                    if (targetPart?.type !== 'text') return;
                    const html = targetPart.rendered || renderSafeMarkdown(String(targetPart.text || ''));
                    updateStreamingText(target, html);
                });
            }
            message_content.querySelectorAll('.terminal-tool-scroll').forEach((el) => {
                el.scrollTop = el.scrollHeight;
            });
            enhanceCodeBlocks(message_content);
            enhanceToolPreviewCards(message_content);
            renderMermaidBlocks(message_content, { defer: isRunning });
        }
        if (isRunning && progress.last_part.type === 'text') {
            TaskView._appendStreamCursor(message_content.querySelector(`[data-streaming-part-index="${partIndex}"]`));
        }
        this._syncReasoningTimers(message_content);
        this._syncTurnFilesCards(message_content);
        this._restoreProcessScrollFollowState(message_content, processScrollFollowState);

        this._placeAssistantCompactBoundary(progress.message_id, message_content);
        // 定型后 DOM 结构不再变化，清掉已不存在的开合态 key
        if (!isRunning) this._pruneDisclosureState(progress.message_id, message_content);
        const isStreaming = progress.task_status === 'running';
        // 实时输出速度 + 消息级 token 估算（无 usage 时按 chars/4 临时估算「已输出/总计」）
        const speedInfo = this._trackOutputSpeed(progress);
        const usageEl = message_container.querySelector('.message-usage');
        const usage = TaskView.hasDisplayableUsage(progress.usage) ? progress.usage : null;
        if (usage) {
            this._rememberContextUsage(usage);
        }
        if (usageEl) {
            const prevPrompt = parseInt(usageEl.dataset.promptTokens || '0', 10);
            const prevCompletion = parseInt(usageEl.dataset.completionTokens || '0', 10);
            const prevTotal = parseInt(usageEl.dataset.totalTokens || '0', 10);
            // 统一采用 _trackOutputSpeed 的估算值：它已融合 usage 检查点与输出增量
            // （provider 流中每帧带遗留 usage 时，词数仍随真实输出增长）；
            // 工具等非生成 part（speedInfo=null）保持上一状态
            const promptTokens = speedInfo ? (speedInfo.estPrompt ?? prevPrompt) : prevPrompt;
            const completionTokens = speedInfo ? (speedInfo.estCompletion ?? prevCompletion) : prevCompletion;
            const totalTokens = speedInfo ? (speedInfo.estTotal ?? prevTotal) : prevTotal;
            if (usage) {
                this._removeUsageOutside(message_container);
            }
            // 速度展示：工具帧/冷却期等无新测速时保留最近速度（含估算口径标记），
            // 实例存续期内不隐藏——旧值仍代表该任务的最近 decode 速率
            if (speedInfo != null && speedInfo.speed != null) {
                usageEl.dataset.speedValue = String(speedInfo.speed);
                usageEl.dataset.speedEstimated = speedInfo.speedEstimated === true ? 'true' : 'false';
            }
            // title 只展示真实 usage，避免估算期间出现误导性 tooltip
            if (usage) {
                usageEl.title = taskViewT('renderer.taskview.usage.title', {
                    input: promptTokens,
                    output: completionTokens,
                    total: totalTokens
                });
            }
            usageEl.dataset.promptTokens = String(promptTokens);
            usageEl.dataset.completionTokens = String(completionTokens);
            usageEl.dataset.totalTokens = String(totalTokens);
            usageEl.dataset.streaming = String(isStreaming);
            const spinnerEl = usageEl.querySelector('.usage-spinner');
            if (spinnerEl) {
                spinnerEl.style.display = isStreaming ? '' : 'none';
            }
            const textEl = usageEl.querySelector('.usage-text');
            if (textEl) {
                const speedValue = usageEl.dataset.speedValue || '';
                const speedEstimated = usageEl.dataset.speedEstimated === 'true';
                const speedSuffix = TaskView.formatSpeedSuffix(speedValue, speedEstimated);
                if (completionTokens > 0 || totalTokens > 0) {
                    textEl.textContent = TaskView.formatUsageDisplayText(
                        completionTokens,
                        totalTokens,
                        this._modelContextSize,
                        speedSuffix
                    );
                } else if (speedSuffix) {
                    textEl.textContent = speedSuffix;
                }
            }
        } else if (
            usage ||
            (isStreaming &&
                speedInfo &&
                (speedInfo.estCompletion > 0 || speedInfo.estTotal > 0 || speedInfo.estPrompt > 0))
        ) {
            this._removeUsageOutside(message_container);
            // 创建胶囊时同样采用估算融合值，保证与增量更新路径口径一致。
            // 流式首帧（part 尚无文本、词数为 0 且无 usage 基线 → estPrompt=0）也会走到
            // usage 分支之外——est 全为 0 时不建胶囊会留下「占位已移除、胶囊未创建」的
            // 统计真空窗口，故再补一个零词兜底分支
            const displayUsage = {
                prompt_tokens: speedInfo ? speedInfo.estPrompt : 0,
                completion_tokens: speedInfo ? speedInfo.estCompletion : 0,
                total_tokens: speedInfo ? speedInfo.estTotal : 0
            };
            const freshSpeed = speedInfo && speedInfo.speed != null ? speedInfo.speed : null;
            message_container.insertAdjacentHTML(
                'beforeend',
                TaskView.formatUsageHtml(
                    displayUsage,
                    this._modelContextSize,
                    isStreaming,
                    freshSpeed,
                    speedInfo?.speedEstimated === true
                )
            );
        } else if (isStreaming && (speedInfo || this._contextUsageBaseline)) {
            // 零词/工具首帧兜底：模型跳过文本直接调用工具时 speedInfo 为 null，
            // 此处用 baseline（若有）建「已输出 0 词， 总计 N 词」胶囊占住统计位，
            // 无 baseline（任务首轮）则只显示词数；后续生成帧无缝接管
            this._removeUsageOutside(message_container);
            const baseline = this._contextUsageBaseline;
            if (baseline && baseline.t > 0) {
                message_container.insertAdjacentHTML(
                    'beforeend',
                    TaskView.formatUsageHtml(
                        { prompt_tokens: baseline.p, completion_tokens: 0, total_tokens: baseline.t },
                        this._modelContextSize,
                        true
                    )
                );
            } else {
                const outputOnlyText = escapeHtml(taskViewT('renderer.taskview.usage.outputOnly', { output: 0 }));
                message_container.insertAdjacentHTML(
                    'beforeend',
                    `<span class="message-usage text-xs text-gray-400 mt-3 flex items-center gap-1" data-prompt-tokens="0" data-completion-tokens="0" data-total-tokens="0" data-streaming="true"><span class="usage-spinner">${TaskView.SPINNER_SVG}</span><span class="usage-text">${outputOnlyText}</span></span>`
                );
            }
        }

        // 里程碑时间戳：只在节点处刷新——part 完成（主进程对刚完成的 part 发
        // 无 streaming 标志的非流式帧）、工具调用进入执行/终态（状态迁移帧）、
        // 回合结束；文本/思考流式帧（streaming=true）与工具 live tick / 参数
        // 流式帧（canPatchStreamingToolCall 命中）不刷新。已有 meta 行（waiting
        // 暂停 / 历史重绘期建立）时只更新时间文本，避免 hover 菜单整行重建
        if (!isStreaming && !canPatchStreamingToolCall) {
            const existingTimestampEl = message_container.querySelector('.od-msg-meta-row .od-msg-timestamp');
            const milestoneAt = Date.now();
            if (existingTimestampEl) {
                existingTimestampEl.textContent = TaskView.formatRelativeTime(milestoneAt);
            } else {
                const metaRowHtml = this._assistantMetaRow(milestoneAt, progress.message_id);
                if (metaRowHtml) {
                    const usageEl2 = message_container.querySelector('.message-usage');
                    if (usageEl2) {
                        usageEl2.insertAdjacentHTML('beforebegin', metaRowHtml);
                    } else {
                        message_container.insertAdjacentHTML('beforeend', metaRowHtml);
                    }
                }
            }
        }

        return true;
    }

    _getProcessScrollFollowTargets(root) {
        const targets = new Map();
        // 过程块展开后按内容自然高度铺开、不再是滚动容器，故不再是滚动跟随目标；
        // 其内部的思考全文区仍有自身限高，继续参与跟随。
        root.querySelectorAll('.reasoning-block-od.reasoning-expanded .reasoning-full-area').forEach((element) => {
            const key = element.dataset.reasoningScrollKey;
            if (key !== undefined) targets.set(`reasoning:${key}`, element);
        });
        return targets;
    }

    _captureProcessScrollFollowState(root) {
        if (!this.auto_scrolling_to_bottom) return null;
        const state = new Map();
        for (const [key, element] of this._getProcessScrollFollowTargets(root)) {
            const distanceToBottom = element.scrollHeight - element.scrollTop - element.clientHeight;
            state.set(key, distanceToBottom <= PROCESS_INNER_SCROLL_BOTTOM_THRESHOLD_PX);
        }
        return state;
    }

    _restoreProcessScrollFollowState(root, state) {
        if (!state || !this.auto_scrolling_to_bottom) return;
        const rootKey = root.id || this.widget_id;
        for (const [targetKey] of this._getProcessScrollFollowTargets(root)) {
            if (state.get(targetKey) === false) continue;
            this._pendingProcessScrollFollowTargets.set(`${rootKey}:${targetKey}`, { root, targetKey });
        }
        if (this._pendingProcessScrollFollowTargets.size === 0 || this._processScrollFollowRafId !== null) return;

        this._processScrollFollowRafId = -1;
        const rafId = requestAnimationFrame(() => {
            this._processScrollFollowRafId = null;
            const pending = [...this._pendingProcessScrollFollowTargets.values()];
            this._pendingProcessScrollFollowTargets.clear();
            if (!this.auto_scrolling_to_bottom) return;
            for (const { root: pendingRoot, targetKey } of pending) {
                const element = this._getProcessScrollFollowTargets(pendingRoot).get(targetKey);
                if (element) element.scrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
            }
        });
        if (this._processScrollFollowRafId !== null) this._processScrollFollowRafId = rafId;
    }

    /** 记录视图进入后台不可见状态（切换任务 / 后台创建时由宿主调用）。 */
    markViewHidden() {
        this._chatFind?.hide();
        this._endSidebarResize?.();
        if (TaskView._userMsgContextMenuOwner === this) TaskView._dismissUserMsgContextMenu();
        this._getRightSidebarEl()?.setWorkspaceSidebarVisible?.(false);
        if (!this._viewHiddenAt) this._viewHiddenAt = Date.now();
    }

    /** 视图重新可见时清除后台计时。 */
    markViewShown() {
        this._viewHiddenAt = 0;
        // 视图在后台（display:none）期间渲染时布局尺寸为 0，文件卡片的溢出测量
        // 会误判为不折叠；重新显示后补一次测量
        this._syncTurnFilesCards(this.getHistoryContainer());
    }

    /**
     * 仅保留仍有未持久化消息的视图。主进程退回的输入可在下次加载时恢复，
     * 草稿与附件由 task-draft-storage 持久化。
     */
    _hasQueuedMessages() {
        if (this._immediateQueueSending || this._queueEditInFlight) return true;
        let lastReturnedIndex = -1;
        for (const item of this.messageQueue) {
            const returnedIndex = item.returnedInputId && this._returnedInputOrder.get(item.returnedInputId);
            if (typeof returnedIndex !== 'number' || returnedIndex <= lastReturnedIndex) return true;
            lastReturnedIndex = returnedIndex;
        }
        return false;
    }

    /**
     * 宿主 LRU 通过此接口判断视图是否还有仅存在于控件内存中的待发送内容。
     */
    hasQueuedMessages() {
        return this._hasQueuedMessages();
    }

    /**
     * 后台释放判定：不可见超过 timeoutMs、任务非运行态、且消息队列为空时
     * 返回 true，宿主据此销毁控件并从缓存移除，下次打开重新加载。
     */
    shouldReleaseInBackground(now = Date.now(), timeoutMs = TASK_VIEW_BACKGROUND_RELEASE_MS) {
        return shouldReleaseTaskView(
            {
                isHidden: this.style.display === 'none' || this.hasAttribute('data-background'),
                hiddenAt: this._viewHiddenAt || 0,
                isRunning: this.task_status === 'running',
                hasQueuedMessages: this._hasQueuedMessages()
            },
            now,
            timeoutMs
        );
    }

    /** 取消尚未执行的滚动跟随 rAF（断连与强制滚动时调用，防止游离回调）。 */
    _cancelPendingScrollFollow() {
        if (this._scrollRafId !== null && this._scrollRafId >= 0) {
            cancelAnimationFrame(this._scrollRafId);
        }
        this._scrollRafId = null;
    }

    tryScrollToEnd() {
        if (!this.auto_scrolling_to_bottom) {
            return;
        }
        // 平滑滚动动画进行中：直接写 scrollTop 会打断原生动画（表现为瞬移），
        // 此时让动画自己走完，动画结束回调里会再补一次跟随以覆盖期间新增的内容。
        if (this._smoothScroll) {
            return;
        }
        // 同一帧（或 rAF 尚未消费）内已排队的跟随请求直接合并，避免重复读取
        // scrollHeight（该读取会强制同步布局，是高频流式输出下主要的布局成本）。
        if (this._scrollRafId !== null) {
            return;
        }
        this._scrollRafId = requestAnimationFrame(() => {
            this._scrollRafId = null;
            if (!this.auto_scrolling_to_bottom) {
                return;
            }
            const domElement = this.getHistoryContainer();
            if (!domElement) {
                return;
            }
            const targetScrollTop = domElement.scrollHeight - domElement.clientHeight;
            // 仅在需要向下滚动时才设置 scrollTop，避免因布局抖动导致向上回跳
            if (targetScrollTop > domElement.scrollTop) {
                this._programmaticScrolling = true;
                domElement.scrollTop = targetScrollTop;
                // 使用 rAF 而非 setTimeout，将保护窗口从 150ms 缩短到 ~16ms
                // 避免 AI 快速输出时用户滚动被长时间屏蔽
                if (this._programmaticScrollTimer) cancelAnimationFrame(this._programmaticScrollTimer);
                this._programmaticScrollTimer = requestAnimationFrame(() => {
                    this._programmaticScrolling = false;
                    this._programmaticScrollTimer = null;
                });
            }
        });
    }

    /**
     * 强制进入"滚动到底部"状态并立即滚动到底部。
     * 用于用户发送新消息、队列消息自动/立即发出等主动产生新消息流的场景：
     * 即使此前用户手动滚动离开过底部（auto_scrolling_to_bottom=false），
     * 消息发出时也应重新锁定并回到底部，避免错过最新内容。
     */
    forceScrollToEnd() {
        this._chatFind?.hide();
        // 立即跟随与平滑滚动动画互斥：动画在途时直接写 scrollTop 会打断它，
        // 这里先结束挂起，确保瞬间跟随即时生效。
        this._endSmoothScrollFollowSuspension();
        this.setAutoScrollingToBottom(true);
        // 组件可能尚未渲染历史容器（如仅存在于 model 层的最小 task-view），此时仅锁定状态
        if (this.getHistoryContainer()) {
            // 用户主动产生新消息流时取消在途跟随并立即重新排队，下一帧回到底部
            this._cancelPendingScrollFollow();
            this.tryScrollToEnd();
        }
    }

    /**
     * 带动画地滚动到底部并重新锁定跟随。
     * 与 forceScrollToEnd 的区别只在于滚动方式：后者供消息流产生时立即跟随（瞬间到位），
     * 这里供用户主动点「滚动到底部」/「下一条消息」已无下一条可跳的场景（需要可见的滚动过程）。
     */
    smoothScrollToEnd() {
        this._chatFind?.hide();
        this.setAutoScrollingToBottom(true);
        const container = this.getHistoryContainer();
        if (!container) return;
        const target = container.scrollHeight - container.clientHeight;
        // 已经在底部（或容器不支持 scrollTo）时不产生动画，直接复用瞬间跟随的逻辑
        if (target <= container.scrollTop + 0.5 || typeof container.scrollTo !== 'function') {
            this.tryScrollToEnd();
            return;
        }
        this._beginSmoothScrollFollowSuspension(container);
        container.scrollTo({
            top: target,
            behavior: 'smooth'
        });
    }

    /**
     * 进入平滑滚动的跟随挂起状态，动画结束时恢复。
     * 挂起期间 tryScrollToEnd 直接返回：它在流式 token 与 ResizeObserver 回调里被高频调用，
     * 一旦写入 scrollTop 就会打断原生平滑滚动，用户看到的仍是瞬移。
     * 恢复时先 cancel 在途 rAF —— 动画期间排队的跟随回调会在恢复后立刻执行，若那一帧内容
     * 又增高就会把刚滚到位的视图再瞬移一次。
     */
    _beginSmoothScrollFollowSuspension(container) {
        this._endSmoothScrollFollowSuspension();
        const state = { container, timer: null };
        this._smoothScroll = state;
        container.addEventListener('scrollend', this._resumeSmoothScrollFollow, { once: true });
        state.timer = setTimeout(this._resumeSmoothScrollFollow, TASKVIEW_SMOOTH_SCROLL_FALLBACK_MS);
    }

    /** 平滑滚动动画结束（scrollend 或兜底定时器）：恢复跟随并补位动画期间新增的内容。 */
    _resumeSmoothScrollFollow = () => {
        if (!this._smoothScroll) return;
        this._endSmoothScrollFollowSuspension();
        this.tryScrollToEnd();
    };

    /** 结束跟随挂起状态（清理定时器/监听并取消在途跟随）；未挂起时为空操作。 */
    _endSmoothScrollFollowSuspension() {
        const state = this._smoothScroll;
        if (!state) return;
        this._smoothScroll = null;
        clearTimeout(state.timer);
        state.container.removeEventListener('scrollend', this._resumeSmoothScrollFollow);
        this._cancelPendingScrollFollow();
    }

    /**
     * 用户主动滚动时放弃在途的平滑滚动动画，避免动画继续把视图拽向底部、与用户操作拉扯。
     * 原生平滑滚动无法直接取消，用一次 instant 归位到当前偏移打断它。
     */
    _abortSmoothScrollOnUserIntent() {
        const state = this._smoothScroll;
        if (!state) return;
        this._endSmoothScrollFollowSuspension();
        state.container.scrollTo({ top: state.container.scrollTop, behavior: 'instant' });
    }

    _findGoalMessageTarget(messageId) {
        const escapedId =
            typeof messageId === 'string' &&
            messageId.length > 0 &&
            typeof CSS !== 'undefined' &&
            typeof CSS.escape === 'function'
                ? CSS.escape(messageId)
                : typeof messageId === 'string'
                  ? messageId.replace(/[^a-zA-Z0-9_-]/g, '\\$&')
                  : '';
        if (escapedId) {
            const selectors = [
                `#user-msg-${escapedId}`,
                `#message-container-${escapedId}`,
                `#message-content-${escapedId}`,
                `#message-${escapedId}`
            ];
            for (const selector of selectors) {
                const target = this.querySelector(selector);
                if (target) return target;
            }
        }
        // 合并链的链首/中段 id：容器已合并进链尾消息，回退定位到合并容器
        return this._findMergedChainTailContainer(messageId);
    }

    _getConversationStops() {
        const attachmentLabel = taskViewT('renderer.taskview.navigation.attachment');
        if (this._navigationHistorySource !== this._historyMessages) {
            this._navigationHistorySource = this._historyMessages;
            this._navigationHistoryStops = buildConversationStops(
                this._historyMessages,
                shouldRenderUserHistoryMessage,
                attachmentLabel,
                getGoalSupplementDisplayText
            );
        }
        return mergeRenderedConversationStops(
            this._navigationHistoryStops,
            this.getHistoryContainer(),
            attachmentLabel
        );
    }

    _navigateConversation(messageId) {
        const history = this.getHistoryContainer();
        if (!history || typeof messageId !== 'string' || messageId.length === 0) return;
        if (!this._findGoalMessageTarget(messageId) && this._getHistoryMessageIndexById(messageId) < 0) return;
        this.setAutoScrollingToBottom(false);
        this._ensureHistoryLoadedThroughMessage(messageId);
        const target = this._findGoalMessageTarget(messageId);
        if (!target) return;
        const requestedTop =
            history.scrollTop + target.getBoundingClientRect().top - history.getBoundingClientRect().top - 20;
        const top = Math.max(0, Math.min(requestedTop, history.scrollHeight - history.clientHeight));
        // Browsers do not emit scrollend when the clamped destination is already reached.
        this._conversationJumpInProgress = Math.abs(history.scrollTop - top) > 0.5;
        if (!this._conversationJumpInProgress) return;
        history.scrollTo({
            top,
            behavior: 'instant'
        });
    }

    _scrollToGoalMessage(messageId, options = {}) {
        const target = this._findGoalMessageTarget(messageId);
        if (!target) return false;

        this.setAutoScrollingToBottom(false);
        if (typeof target.scrollIntoView === 'function') {
            const behavior = options.behavior || 'smooth';
            if (behavior === 'smooth') this._chatNavigation?.deferRailCentering();
            target.scrollIntoView({
                behavior,
                block: options.block || 'center'
            });
        }

        const highlightTarget =
            target.querySelector('.od-user-msg') ||
            target.querySelector(`[id^="message-content-"]`) ||
            target.querySelector(`[id^="message-"]`) ||
            target;
        const originalOutline = highlightTarget.style.outline;
        const originalBoxShadow = highlightTarget.style.boxShadow;
        highlightTarget.style.outline = '2px solid rgba(124, 77, 255, 0.85)';
        highlightTarget.style.boxShadow = '0 0 0 5px rgba(124, 77, 255, 0.16)';
        // 重复跳转同一消息时，上一次的定时器还没到点就把高亮态当成了「原始样式」，
        // 恢复后描边永久残留。这里先记下首次快照并取消上一次的定时器。
        const previous = highlightTarget._goalHighlightState;
        if (previous) {
            clearTimeout(previous.timer);
        } else {
            highlightTarget._goalHighlightState = {
                outline: originalOutline,
                boxShadow: originalBoxShadow,
                timer: null
            };
        }
        const state = highlightTarget._goalHighlightState;
        state.timer = setTimeout(() => {
            highlightTarget.style.outline = state.outline;
            highlightTarget.style.boxShadow = state.boxShadow;
            highlightTarget._goalHighlightState = null;
        }, 1400);
        return true;
    }

    _scrollToUserMessage(direction) {
        const container = this.getHistoryContainer();
        if (!container) return;

        const containerRect = container.getBoundingClientRect();
        const userMessages = Array.from(container.querySelectorAll('.od-user-msg-container'));

        const isVisible = (el) => {
            const r = el.getBoundingClientRect();
            return r.bottom > containerRect.top && r.top < containerRect.bottom;
        };

        let target = null;

        // 在已渲染的用户消息中找到跳转目标
        if (direction === 'prev') {
            const topmostVisibleIdx = userMessages.findIndex(isVisible);
            if (topmostVisibleIdx > 0) {
                // 可见区域内有用户消息 → 取最顶部那条的上一条
                target = userMessages[topmostVisibleIdx - 1];
            } else if (topmostVisibleIdx === -1) {
                // 可见区域内无用户消息 → 往上找最近的一条已渲染消息
                for (let i = userMessages.length - 1; i >= 0; i--) {
                    if (userMessages[i].getBoundingClientRect().bottom <= containerRect.top) {
                        target = userMessages[i];
                        break;
                    }
                }
            }
            // topmostVisibleIdx === 0：第一条可见即第一条已渲染，无上一条 → target 保持 null
        } else {
            let bottommostVisibleIdx = -1;
            for (let i = userMessages.length - 1; i >= 0; i--) {
                if (isVisible(userMessages[i])) {
                    bottommostVisibleIdx = i;
                    break;
                }
            }
            if (bottommostVisibleIdx >= 0 && bottommostVisibleIdx < userMessages.length - 1) {
                target = userMessages[bottommostVisibleIdx + 1];
            } else if (bottommostVisibleIdx === -1) {
                for (let i = 0; i < userMessages.length; i++) {
                    if (userMessages[i].getBoundingClientRect().top >= containerRect.bottom) {
                        target = userMessages[i];
                        break;
                    }
                }
            }
        }

        // 无已渲染的上一条（target 为 null 或已是第一条已渲染用户消息）
        // 且还有更早的历史未加载 → 加载一批后同步递归重试
        if (
            direction === 'prev' &&
            (!target || target === userMessages[0]) &&
            this._hasOlderHistory() &&
            this._loadOlderHistoryBatch()
        ) {
            this._scrollToUserMessage(direction);
            return;
        }

        if (!target) {
            // 已经处于最后一条用户消息（或全部已渲染消息都在视口上方）：再往下没有用户消息可跳，
            // 此时「下一条」等价于「滚动到底部」，跟随最新回复，而不是点了没反应。
            if (direction === 'next') {
                this.smoothScrollToEnd();
            }
            return;
        }

        const targetRect = target.getBoundingClientRect();
        const scrollDelta = targetRect.top - containerRect.top - 20;
        // 新的消息级跳转接管滚动：结束可能在途的「滚到底部」动画，避免两条平滑滚动
        // 互相抢目标，也避免挂起态一直等到对方动画的 scrollend 才解除。
        this._endSmoothScrollFollowSuspension();
        this.setAutoScrollingToBottom(false);
        container.scrollTo({
            top: container.scrollTop + scrollDelta,
            behavior: 'smooth'
        });
    }

    _ensureHistoryLoadedThroughMessage(messageId) {
        const messageIndex = this._getHistoryMessageIndexById(messageId);
        if (messageIndex < 0) return false;

        let guard = 0;
        while (
            messageIndex < this._historyRenderStartIndex &&
            this._hasOlderHistory() &&
            guard < this._historyMessages.length
        ) {
            const previousStartIndex = this._historyRenderStartIndex;
            if (!this._loadOlderHistoryBatch({ preserveScrollPosition: false })) break;
            if (this._historyRenderStartIndex === previousStartIndex) break;
            guard += 1;
        }

        return messageIndex >= this._historyRenderStartIndex;
    }

    async scrollToMessage(messageId, options = {}) {
        if (typeof messageId !== 'string' || messageId.length === 0) return false;
        if (this._scrollToGoalMessage(messageId, options)) return true;
        if (!this._ensureHistoryLoadedThroughMessage(messageId)) return false;
        return this._scrollToGoalMessage(messageId, options);
    }

    openChatFind() {
        this._chatFind?.show();
    }

    _handleGoalMessageAnchor = (event) => {
        this._goalController.handleMessageAnchor(event);
    };

    _syncInputLoading() {
        const loading = this._reloading || taskInitialSubmissions.has(this.task_id);
        this.querySelector(`#task-${this.task_id}-input`)?.setTaskLoading?.(loading);
    }

    async _submitInputMessage(details) {
        const previousStatus = this.task_status;
        const connectionEpoch = this._connectionEpoch;
        this.task_status = 'running';
        this.emitTaskStatusChanged(this.task_status);
        this._syncArtifactsTaskStatus();
        this._cancelBrowserIdleTimer();
        this.updateStopButtonVisibility();
        this._showWaitingAssistantPlaceholder({ force: true });
        this.forceScrollToEnd();

        try {
            if (this.submissionContext) details = { ...details, ...this.submissionContext };
            await submitTaskInput(this.task_id, details);
            return true;
        } catch (error) {
            console.error('Failed to submit message:', error);
            void window.notificationAPI?.sendNotification(
                'error',
                taskViewT('renderer.homepage.sendFailed.title'),
                taskViewT('renderer.homepage.sendFailed.message'),
                error?.message || String(error)
            );
            if (connectionEpoch !== this._connectionEpoch) return false;
            try {
                await this.reload();
            } catch (reloadError) {
                console.error('Failed to reload task after submission failure:', reloadError);
                if (connectionEpoch !== this._connectionEpoch) return false;
                this.task_status = previousStatus;
                this.emitTaskStatusChanged(this.task_status);
                this._syncArtifactsTaskStatus();
                this.updateStopButtonVisibility();
                if (this.task_status !== 'running') this._removeWaitingAssistantPlaceholder();
            }
            if (connectionEpoch === this._connectionEpoch) this._startBrowserIdleTimer();
            return false;
        }
    }

    async refreshTaskMemoryIfNeeded(signal, reloadSnapshot = false) {
        if (this._reloading || !this.isConnected || signal?.aborted) return;
        const connectionEpoch = this._connectionEpoch;
        const subscriptionId = this.subscription_id;
        const api = window.taskManagerAPI;
        let subscriptionActive = !!subscriptionId;
        try {
            if (subscriptionId && api?.renewTaskViewMemory) {
                subscriptionActive = await api.renewTaskViewMemory(this.task_id, subscriptionId);
            }
        } catch (error) {
            console.error('Failed to renew task view memory:', error);
        }
        if (
            signal?.aborted ||
            !this.isConnected ||
            connectionEpoch !== this._connectionEpoch ||
            subscriptionId !== this.subscription_id ||
            this._reloading
        ) {
            return;
        }
        if (subscriptionActive && !reloadSnapshot) return;

        try {
            if (!subscriptionActive && this._taskUpdateHandler) {
                // 留住订阅到首屏之间的更新，和首次连接时走同一条补齐路径。
                this._reloading = true;
                this._syncInputLoading();
                this.subscription_id = null;
                if (subscriptionId) {
                    void api.unsubscribeTaskUpdate(this.task_id, subscriptionId).catch((error) => {
                        console.warn('Failed to unsubscribe task view:', error);
                    });
                }
                await this.subscribeToTaskUpdates(connectionEpoch);
            }
            if (this.isConnected && connectionEpoch === this._connectionEpoch) await this.reload();
        } catch (error) {
            console.error('Failed to restore task view memory:', error);
        }
    }

    async subscribeToTaskUpdates(connectionEpoch) {
        const taskId = this.task_id;
        if (this.queueStore && !this._queueHandoff) {
            await TaskMessageQueue.attach(this, connectionEpoch);
            if (!this.isConnected || connectionEpoch !== this._connectionEpoch || this.subscription_id) return;
        }
        try {
            const subscriptionId = await window.taskManagerAPI.subscribeTaskUpdate(
                taskId,
                this._queueHandoff?.onProgress ?? this._taskUpdateHandler,
                true
            );
            if (!this.isConnected || connectionEpoch !== this._connectionEpoch) {
                await window.taskManagerAPI.unsubscribeTaskUpdate(taskId, subscriptionId);
                return;
            }
            this.subscription_id = subscriptionId;
        } catch (error) {
            if (this.isConnected && connectionEpoch === this._connectionEpoch) {
                console.error('Failed to subscribe to task updates:', error);
            }
        }
    }

    async reload() {
        const inputQueueRevision = this._inputQueueRevision;
        const compactRevision = this._compactProgressRevision || 0;
        this._assistantProgressBuffer.clear();
        // 丢弃上一任务/上一轮的测速状态与估算基线，避免 reload 后旧消息的
        // 累计词数/速度样本串到新流式消息上；baseline 随后由 reload 从历史
        // usage 重新恢复（单调门只约束同一任务内的连续流式帧）
        this._speedMessageState = null;
        this._speedPartState = null;
        this._contextUsageBaseline = null;
        this._reloading = true;
        const version = ++this._reloadVersion;
        // 加载期间锁定输入框（与 finally 中的解锁成对）：
        // 1) 确保 taskId 赋值（草稿恢复）必然发生在用户输入之前，消除恢复竞态；
        // 2) 加载中的 task_status 等状态尚未就绪，此时也不应允许编辑/发送。
        this._syncInputLoading();
        let loadedSnapshot = false;
        try {
            const task_state = await window.taskManagerAPI.getFullTask(this.task_id, this.subscription_id);
            // 如果在 await 期间有更新的 reload() 被触发，丢弃本次操作
            if (version !== this._reloadVersion) return;
            if (inputQueueRevision === this._inputQueueRevision) this._applyInputQueueState(task_state);
            const previousStatus = this.task_status;
            this.task_status = task_state.task_status || 'waiting';
            if (this.task_status === 'running') {
                this._cancelBrowserIdleTimer();
            }
            if (previousStatus !== this.task_status || this.isEmbedded) {
                this.emitTaskStatusChanged(this.task_status);
            }
            this._syncArtifactsTaskStatus();
            this._currentGoal = mergeGoalSummary(this._currentGoal, task_state.goal || null);
            this._syncGoalLiveRefresh();
            const artifacts = this.querySelector(`#task-${this.task_id}-artifacts`);
            if (artifacts && typeof artifacts.setGoalState === 'function') {
                this._syncArtifactsGoalState(this._currentGoal);
                if (this._currentGoal && !this._rightSidebarExpanded) {
                    const resizer = this.querySelector(`#task-${this.task_id}-resizer`);
                    this._expandRightSidebar(artifacts, resizer);
                }
            }
            this.updateStopButtonVisibility();
            this._messageContainerCache.clear();
            this._renderedUserParts.clear();
            this._assistantPartsByMessage.clear();
            this._assistantRenderStateByMessage.clear();
            this._assistantDisclosureStateByMessage.clear();
            this._assistantOutputPlanByMessage.clear();

            if (this._toolbar && task_state.task_name) {
                this._taskName = task_state.task_name;
                this._toolbar.setToolbarTitle(displayTaskName(task_state.task_name, taskViewT));
            }
            if (this._toolbar && typeof task_state.workspace === 'string' && task_state.workspace.length > 0) {
                this._taskWorkspace = task_state.workspace;
                this._toolbar.setToolbarSubtitle(
                    formatHomePath(task_state.workspace, getSystemHomePath()),
                    () => {
                        void this._pickWorkspace();
                    },
                    taskViewT('workspace.taskLabel'),
                    task_state.workspace
                );
                // 任务工作空间加载完成后同步刷新右边栏，避免首次打开时显示全局工作空间
                if (artifacts && typeof artifacts.refreshWorkspace === 'function') {
                    artifacts.refreshWorkspace(this._taskWorkspace);
                }
            }

            const input_widget = this.querySelector(`#task-${this.task_id}-input`);
            if (input_widget) {
                input_widget.taskId = this.task_id;
                this._syncInputTaskWorkspace();
                if (task_state.model) {
                    input_widget.setModel(task_state.model);
                }
                if (task_state.reasoningEffort !== undefined) {
                    input_widget.setReasoningEffort(task_state.reasoningEffort);
                } else {
                    // 任务没有显式设置推理模式时，重置为模型默认值，防止跨任务泄漏
                    const modelAlias = task_state.model || input_widget.selectedModel;
                    const model = input_widget.availableModels.find((m) => m.alias === modelAlias);
                    input_widget.setReasoningEffort(model?.reasoning_effort);
                }
                input_widget.selectedExecutionNodeId = task_state.executionNodeId || '';
                input_widget.selectedExecutionNodeLabel = task_state.executionNodeLabel || '';
                input_widget._updateNodeButton?.();
                if (task_state.activeModeId) {
                    input_widget.selectedModeId = task_state.activeModeId;
                    input_widget._updateModeButton?.();
                }
            }

            // 非阻塞获取上下文大小，避免延迟首次渲染
            this._refreshModelContextSize(task_state.model).then(() => this._updateLastUsageRatio());

            const messages = task_state.chat_context.messages;
            const usageAssistantIdx = (() => {
                for (let i = messages.length - 1; i >= 0; i--) {
                    const message = messages[i];
                    if (
                        message.role === 'assistant' &&
                        Array.isArray(message.content) &&
                        message.content.length > 0 &&
                        TaskView.hasDisplayableUsage(message.usage)
                    ) {
                        return i;
                    }
                }
                return -1;
            })();
            // 重载后先恢复流式估算的 usage 基线，再渲染消息列表
            if (usageAssistantIdx >= 0) {
                this._rememberContextUsage(messages[usageAssistantIdx].usage);
            }
            const isWaitingForAssistant = TaskView.isWaitingForAssistantReply(
                this.task_status,
                this._currentGoal,
                messages
            );
            const isWaitingForGoalEditAssistant =
                this.task_status === 'running' &&
                this._currentGoal?.status === 'active' &&
                TaskView.hasGoalEditReminderAfterLatestAssistant(messages);
            this._renderInitialHistoryWindow(messages, {
                goal: task_state.goal,
                goalFinalSnapshots: task_state.goal_final_snapshots,
                usageAssistantIdx
            });
            if (isWaitingForGoalEditAssistant) {
                this._showWaitingAssistantPlaceholder({ force: true });
            } else if (isWaitingForAssistant) {
                this._showWaitingAssistantPlaceholder();
            }

            this.handleCompactProgress(
                compactRevision === (this._compactProgressRevision || 0)
                    ? task_state.compact_progress
                    : this._latestCompactProgress
            );
            this._fillHistoryViewportIfNeeded();
            this._updateMessageQueuePanel();
            this.tryScrollToEnd();

            // 刷新任务计划面板数据（不影响侧边栏展开状态）
            this._refreshTaskTodos();
            this._refreshGlobalTodos();

            // 刷新变更面板
            const sidebar = this._getRightSidebarEl();
            if (sidebar && typeof sidebar.refreshChanges === 'function') {
                sidebar.refreshChanges();
            }

            this._snapshotTaskUpdateSequence = task_state.task_update_sequence;
            loadedSnapshot = true;
        } catch (error) {
            if (this.hostHandlesLoadError) return;
            if (error.code === 'TASK_CORRUPTED') {
                await showConfirmModal({
                    icon: 'fa-circle-exclamation',
                    iconBg: '#FEF2F2',
                    iconColor: '#DC2626',
                    title: taskViewT('task.corrupted.title'),
                    message: taskViewT('renderer.task.corrupted.message'),
                    confirmText: taskViewT('task.corrupted.acknowledge'),
                    cancelText: null
                });
                if (window.globalControlAPI) {
                    window.globalControlAPI.removeTaskViewCache(this.task_id);
                    window.globalControlAPI.openTask(null);
                }
                return;
            }
            throw error;
        } finally {
            // 只有最新的 reload 才能重置标志，避免过期 reload 提前解除守卫
            if (version === this._reloadVersion) {
                this._reloading = false;
                this._syncInputLoading();
                const replayedUpdates = this._flushDeferredTaskUpdates();
                if ((loadedSnapshot || replayedUpdates) && this.task_status !== 'running' && this.messageQueue.length) {
                    this._autoSendQueueMessages();
                }
            }
            // 首屏内容就绪信号：供外层（openTask）的加载占位淡出使用。
            // 放在 finally 以覆盖任务损坏、加载异常等提前返回路径；元素已
            // 被移除时 disconnectedCallback 会递增版本号，同样要派发，否则
            // 占位会一直挂到 openTask 侧的超时兜底才消失。
            if (version === this._reloadVersion || !this.isConnected) {
                this.dispatchEvent(new CustomEvent('task-view-content-ready', { detail: { loaded: loadedSnapshot } }));
            }
        }
    }

    _renderUserProgress(progress, history_container) {
        // 新用户消息 = 新回合开始信号：旧回合可能因插队/直接提交被新 turn 取代，
        // 后端不会发送 stopped 订阅反馈（_turnRunning=true 时中断不发送、旧 turn
        // 收尾时 _turnGeneration 已递增而跳过 feedback），这里兜底结束所有活跃
        // reasoning 块的计时，避免新旧思考块同时活跃同时计时。幂等，重复调用无副作用。
        this._cleanupStreamingState();
        // 上一回合的 usage 胶囊挂在旧 assistant 消息上，新回合开始后不应继续残留
        // （尤其模型跳过文本直接进工具调用时，旧胶囊会一直挂到新回合结束）
        history_container.querySelectorAll('.message-usage').forEach((el) => el.remove());
        const isGoalEditReminder = isGoalEditReminderMessage(progress);
        this._consumeGoalEditReminder(progress);
        const parts = getRenderableUserParts(progress, progress.last_part ? [progress.last_part] : []);
        if (!shouldRenderUserHistoryMessage(progress) || parts.length === 0) {
            if (
                isGoalEditReminder &&
                TaskView.canShowWaitingAssistantPlaceholder(progress.task_status, this._currentGoal)
            ) {
                this._showWaitingAssistantPlaceholder({ force: true });
            }
            return false;
        }
        this.removePendingGoalSupplementForIds(getGoalSupplementIds(progress));

        const renderedSet = getRenderedUserPartSet(this._renderedUserParts, progress.message_id);
        const partIndex = getProgressPartIndex(progress);
        if (renderedSet.has(partIndex)) return false;
        renderedSet.add(partIndex);
        this._syncUserMessageToHistory(progress, parts, partIndex);

        let container = this.querySelector(`#user-msg-${progress.message_id}`);
        if (!container) {
            history_container.insertAdjacentHTML(
                'beforeend',
                `<div id="user-msg-${escapeHtml(progress.message_id)}" class="od-user-msg-container" data-message-id="${escapeHtml(progress.message_id)}" data-raw-text="${escapeHtml(progress.rawText || '')}"></div>`
            );
            container = this.querySelector(`#user-msg-${progress.message_id}`);
        }
        if (!container) return false;

        const part = parts[0];
        container.insertAdjacentHTML('beforeend', this.renderUserPart(part));
        if (progress.isLastPart) {
            const metaRowHtml = TaskView.buildMsgMetaRow('user', progress.timestamp, progress.message_id);
            if (metaRowHtml) container.insertAdjacentHTML('beforeend', metaRowHtml);
        }
        relocateGoalEvaluationsToMessage(history_container, progress.message_id);
        if (TaskView.canShowWaitingAssistantPlaceholder(progress.task_status, this._currentGoal)) {
            // force：新用户消息刚上屏时 assistant 回复必然未开始，但上一回合的输出
            // 在 DOM 中仍位于这条新消息之前（本轮 assistant progress 尚未到达），
            // 非 force 分支的 hasAssistantOutputAfterLatestUser 会因旧输出误判
            // "已在回复中"而跳过占位，造成发送后无占位/胶囊的真空
            this._showWaitingAssistantPlaceholder({ force: true });
        }
        return true;
    }

    _consumeGoalEditReminder(progress) {
        return this._goalController.consumeGoalEditReminder(progress);
    }

    /** 渲染目标评估进度和结果。 */
    _renderGoalEvalProgress(progress) {
        return renderGoalEvaluationProgress(this, progress, taskViewT);
    }

    _findActiveGoalEvalProgress(progress) {
        return findActiveGoalEvalProgress(this.getHistoryContainer(), progress);
    }

    _syncArtifactsGoalEvalProgress(progress, options = {}) {
        return this._goalController.syncArtifactsGoalEvalProgress(progress, options);
    }

    _handleGoalEvalProgress(progress, options = {}) {
        return this._goalController.handleGoalEvalProgress(progress, options);
    }

    async _refreshModelContextSize(modelAlias) {
        // 切回已缓存模型也会使在途的旧查询失效。
        const requestId = ++this._contextSizeRequestId;
        if (modelAlias && modelAlias === this._contextSizeModel) return;
        try {
            const size = await window.taskManagerAPI.getModelContextSize(modelAlias || null);
            if (requestId !== this._contextSizeRequestId) return;
            this._modelContextSize = size || 0;
            this._contextSizeModel = modelAlias || null;
        } catch {
            if (requestId !== this._contextSizeRequestId) return;
            this._modelContextSize = 0;
            this._contextSizeModel = null;
        }
    }

    /** 记录任务内最近一次真实 usage（输入/总计），作为后续流式估算「总计/上下文占比」的输入侧基线。
     *  只接受单调增长的有效值：部分 provider 流中每帧携带上一请求的遗留 usage，
     *  若允许回退覆盖，新回合的估算基线会被旧值拖小，总计/占比出现锯齿。 */
    _rememberContextUsage(usage) {
        const tokens = TaskView.getUsageDisplayTokens(usage);
        if (tokens.totalTokens <= 0) return;
        const current = this._contextUsageBaseline;
        if (current && tokens.totalTokens < current.t) return;
        this._contextUsageBaseline = { p: tokens.promptTokens, t: tokens.totalTokens };
    }

    _updateLastUsageRatio() {
        const lastUsage = this.getHistoryContainer().querySelector('.message-usage');
        if (!lastUsage) return;
        const completionTokens = parseInt(lastUsage.dataset.completionTokens || '0', 10);
        const totalTokens = parseInt(lastUsage.dataset.totalTokens || '0', 10);
        const textEl = lastUsage.querySelector('.usage-text');
        if (textEl) {
            const speedValue = lastUsage.dataset.speedValue || '';
            textEl.textContent = TaskView.formatUsageDisplayText(
                completionTokens,
                totalTokens,
                this._modelContextSize,
                speedValue ? taskViewT('renderer.taskview.usage.speed', { speed: speedValue }) : ''
            );
        }
    }

    /**
     * 实时统计当前流式输出的 token 速度与消息级估算 token 数。
     * 返回 null（非生成 part，如工具调用）或：
     * - speed: 最近滑动窗口的 decode 速度（token/s），窗口数据不足时为 null（胶囊保持上次速度）；
     * - estPrompt/estCompletion/estTotal: 无真实 usage 时的临时估算值
     *   （输入侧以任务内最近一次真实 usage 为基线，输出侧按 CJK 加权估算），
     *   usage 到达后调用方直接显示真实 usage，无需估算。
     *
     * 规则：
     * - 速度基于消息级 token 序列的滑动窗口（SPEED_WINDOW_MS），与 part 锚点时间解耦：
     *   part 切换、工具插入、锚点重建都不会造成速度断供；样本间隔超过
     *   SPEED_WINDOW_MAX_GAP_MS 视为 decode 断流，窗口从断点重算，速度始终反映最新输出；
     * - token 序列取 max(CJK 加权估算, 真实 usage + 校准偏移)：usage 首达时校准偏移使
     *   序列平滑切换不跳变；usage 停更时估算继续推进序列，速度不中断；
     * - 「已输出/总计」估算按消息内累计的加权 token 计算（跨 part、跨工具间隙保留），
     *   真实 usage 到达后校正为 usage 值，并作为后续估算的基线。
     */
    _trackOutputSpeed(progress) {
        const partType = progress?.last_part?.type;
        if (partType !== 'reasoning' && partType !== 'text') {
            // 工具等非生成 part：chars 基线锚点清零（词数/总计保持原状），消息级累计保留。
            // 速度返回实例级缓存的最近测速值（用户要求工具执行期持续可见最近 decode 数据）
            this._speedPartState = null;
            const cached = TaskView.getRecentSpeed(this.task_id);
            // est 置 null：工具帧无输出估算，渲染侧保持上一词数/总计状态
            return {
                speed: cached?.speed ?? null,
                speedEstimated: cached != null,
                estPrompt: null,
                estCompletion: null,
                estTotal: null
            };
        }
        const messageId = String(progress.message_id ?? '');
        // 流式 DTO 中思考文本在 text 字段（serializeStreamingAssistantPart 删除 rendered 后
        // 以 text 承载 content 拷贝，ReasoningMessagePart.toRenderJSON 不含 content 字段）；
        // content ?? text 与渲染层其余读取点口径一致
        const partText =
            partType === 'reasoning'
                ? String(progress.last_part.content ?? progress.last_part.text ?? '')
                : String(progress.last_part.text ?? '');
        const usageTokens = TaskView.getUsageDisplayTokens(progress.usage);
        const hasUsage = usageTokens.completionTokens > 0 || usageTokens.totalTokens > 0;

        // 消息级累计状态：新消息时重建
        let msg = this._speedMessageState;
        if (!msg || msg.messageId !== messageId) {
            msg = this._speedMessageState = {
                messageId,
                messageTokens: 0,
                messageUsage: null,
                messageTokensAtUsage: 0,
                usageOffset: null,
                samples: []
            };
        }

        // part 级锚点：key 变化（新消息 / 新 part / 工具后首个生成 part）时切换 token 基线。
        // 同类型且文本量不小于上一锚点（流式快照为全量累积）视为同一 part 的重复锚定
        // （如 progress 缺失 last_part_index 回退 0），继承基线与扫描缓存避免重复计入
        const key = `${messageId}:${getProgressPartIndex(progress)}:${partType}`;
        let part = this._speedPartState;
        if (!part || part.key !== key) {
            const isSamePartReanchored =
                part !== null && part.key.endsWith(`:${partType}`) && partText.length >= part.scanCounted;
            part = this._speedPartState = isSamePartReanchored
                ? {
                      key,
                      partTokens: part.partTokens,
                      baseMessageTokens: part.baseMessageTokens,
                      scanCounted: part.scanCounted,
                      scanTokens: part.scanTokens
                  }
                : { key, partTokens: 0, baseMessageTokens: msg.messageTokens, scanCounted: 0, scanTokens: 0 };
        }

        // 增量扫描：流式快照只追加不收缩，每帧仅统计新增尾巴的加权 token；
        // 文本变短（异常快照）时退回全量重扫
        if (partText.length < part.scanCounted) {
            part.scanCounted = 0;
            part.scanTokens = 0;
        }
        for (let i = part.scanCounted; i < partText.length; i++) {
            part.scanTokens += TaskView.isCjkCharCode(partText.charCodeAt(i))
                ? TaskView.CJK_TOKEN_WEIGHT
                : TaskView.OTHER_TOKEN_WEIGHT;
        }
        part.scanCounted = partText.length;
        part.partTokens = part.scanTokens;
        msg.messageTokens = part.baseMessageTokens + part.partTokens;

        if (hasUsage) {
            // usage 是检查点语义：仅在数值变化（新请求完成 / provider 流式推进）时
            // 重校偏移并推进估算基线。部分 provider（volcengine 系等）流中每帧携带
            // 上一请求的遗留 usage 且数值不变——若每帧都重置基线，delta 恒为 0，
            // 词数会冻结在 usage 遗留值上（真实输出全靠估算增量体现）。
            if (msg.messageUsage === null || usageTokens.completionTokens !== msg.messageUsage.c) {
                msg.usageOffset = msg.messageTokens - usageTokens.completionTokens;
                msg.messageTokensAtUsage = msg.messageTokens;
            }
            msg.messageUsage = {
                p: usageTokens.promptTokens,
                c: usageTokens.completionTokens,
                t: usageTokens.totalTokens
            };
        }

        // token 累计序列：有 usage 时优先真实值（+ 校准偏移），否则按加权估算；
        // 取 max 保证 usage 停更时序列仍随输出推进。
        // 注：usageOffset 校准使 c + offset === messageTokens 恒成立，序列实际始终
        // 由 CJK 加权估算驱动（token 级真实值 provider 不逐帧提供），因此测速口径为估算，
        // 渲染侧统一加 ≈ 标记
        const seq = msg.messageUsage
            ? Math.max(msg.messageTokens, msg.messageUsage.c + msg.usageOffset)
            : msg.messageTokens;

        // 滑动窗口测速：从最新样本向前回溯，窗口超出时长或样本间隔超阈值（断流）即止。
        // seq 为 0 的样本（part 已创建但还没有任何输出的空占位快照）不入队，
        // 避免把首 token 时延（等待首个非空输出的时间）摊进 decode 速度
        const now = Date.now();
        const samples = msg.samples;
        if (seq > 0) {
            samples.push({ t: now, seq });
            if (samples.length > TaskView.SPEED_WINDOW_MAX_SAMPLES) {
                samples.splice(0, samples.length - TaskView.SPEED_WINDOW_MAX_SAMPLES);
            }
        }
        let speed = null;
        if (samples.length > 0) {
            let start = samples.length - 1;
            while (
                start > 0 &&
                now - samples[start - 1].t <= TaskView.SPEED_WINDOW_MS &&
                samples[start].t - samples[start - 1].t <= TaskView.SPEED_WINDOW_MAX_GAP_MS
            ) {
                start--;
            }
            const spanMs = now - samples[start].t;
            if (spanMs >= TaskView.SPEED_MIN_SPAN_MS) {
                const value = Math.round((seq - samples[start].seq) / (spanMs / 1000));
                if (Number.isFinite(value) && value > 0) {
                    speed = value;
                }
            }
        }

        // 消息级估算：usage 检查点流（检查点值 + 之后增量）为主，
        // 无 usage 时退化为纯估算（上一请求基线 + 本消息输出）
        const baseline = this._contextUsageBaseline;
        let estPrompt = 0;
        let estCompletion;
        let estTotal;
        if (msg.messageUsage) {
            const delta = Math.max(0, Math.round(msg.messageTokens - msg.messageTokensAtUsage));
            estPrompt = msg.messageUsage.p;
            estCompletion = msg.messageUsage.c + delta;
            estTotal = msg.messageUsage.t + delta;
        } else {
            // 尚无真实 usage：以上一条消息的真实 usage（最近一次请求的输入+输出）为基线，
            // 叠加本消息的输出估算，保证「总计/上下文占比」在流式期间不跌回 0.0%。
            // 基线缺失（任务首轮请求）时上下文本身还很小，退化为仅输出估算。
            estPrompt = baseline ? baseline.p : 0;
            estCompletion = Math.round(msg.messageTokens);
            estTotal = (baseline ? baseline.t : 0) + estCompletion;
        }
        // 写入实例级缓存：任务切换 / reload 重建后最近测速仍可回读（实例存续期内不持久化）
        TaskView.rememberRecentSpeed(this.task_id, { speed, estimated: true, messageId });
        return { speed, speedEstimated: speed != null, estPrompt, estCompletion, estTotal };
    }

    /**
     * 从消息级测速状态计算胶囊展示 token（与 _trackOutputSpeed 的估算口径一致：
     * usage 检查点值 + 之后增量）。用于 replace 等不经流式测速的重建路径，
     * 避免请求开始的 prompt 检查点 usage（completion=0）把已涨起来的词数清零。
     * 返回 null 表示无测速状态可依据。
     */
    _computeDisplayTokensFromState() {
        const msg = this._speedMessageState;
        if (!msg) return null;
        const baseline = this._contextUsageBaseline;
        const roundedTokens = Math.round(msg.messageTokens);
        if (msg.messageUsage) {
            const delta = Math.max(0, Math.round(msg.messageTokens - msg.messageTokensAtUsage));
            return {
                prompt: msg.messageUsage.p,
                completion: msg.messageUsage.c + delta,
                total: msg.messageUsage.t + delta
            };
        }
        return {
            prompt: baseline ? baseline.p : 0,
            completion: roundedTokens,
            total: (baseline ? baseline.t : 0) + roundedTokens
        };
    }

    static renderCompactBoundary(message = {}) {
        return `
        <div class="od-compact-boundary flex items-center gap-1.5 my-4 mx-2 text-xs text-gray-400 select-none">
            <i class="fa-solid fa-compress" aria-hidden="true"></i>
            <span>${escapeHtml(taskViewT(message.trigger === 'auto' ? 'compact.boundary.autoDone' : 'compact.boundary.done'))}</span>
        </div>`;
    }

    _getAssistantCompactBoundary(messageId) {
        return (this._historyMessages || []).find(
            (message) =>
                TaskView.isCompactBoundaryMessage(message) &&
                message.kept_anchor_message_id === messageId &&
                Number.isInteger(message.kept_anchor_start_part_index) &&
                message.kept_anchor_start_part_index >= 0
        );
    }

    _placeAssistantCompactBoundary(messageId, content) {
        const boundary = this._getAssistantCompactBoundary(messageId);
        if (!boundary || !content) return false;
        content.querySelectorAll('.od-compact-boundary').forEach((element) => element.remove());
        const index = boundary.kept_anchor_start_part_index;
        const html = TaskView.renderCompactBoundary(boundary);
        const target = Array.from(content.querySelectorAll('[data-output-part-index]')).find(
            (element) => Number(element.dataset.outputPartIndex) >= index
        );
        if (target) target.insertAdjacentHTML('beforebegin', html);
        else (content.querySelector('.od-assistant-output-flow') || content).insertAdjacentHTML('beforeend', html);
        return true;
    }

    handleCompactProgress(progress) {
        const existing = this.querySelector('.od-compact-progress');
        if (progress?.phase === 'start') {
            this._removeWaitingAssistantPlaceholder();
            if (!existing) {
                this.getHistoryContainer().insertAdjacentHTML(
                    'beforeend',
                    `
                    <div class="od-compact-progress flex items-center gap-2 my-4 mx-2 text-xs text-gray-400" role="status" aria-live="polite">
                        <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
                        <span>${escapeHtml(taskViewT('compact.boundary.loading'))}</span>
                    </div>`
                );
                this.tryScrollToEnd();
            }
            return;
        }
        existing?.remove();
        if (!progress?.compacted || !progress.boundary) return;

        // Keep lazy history in sync without reloading over an active response stream.
        const oldMessages = this._historyMessages || [];
        const oldStart = this._historyRenderStartIndex || 0;
        let start = oldStart - oldMessages.slice(0, oldStart).filter(TaskView.isCompactBoundaryMessage).length;
        const messages = oldMessages.filter((message) => !TaskView.isCompactBoundaryMessage(message));
        const anchorIndex = messages.findIndex((message) => message.message_id === progress.before_message_id);
        const insertIndex = anchorIndex < 0 ? messages.length : anchorIndex;
        messages.splice(insertIndex, 0, progress.boundary);
        this._historyMessages = messages;
        if (insertIndex < start) start++;
        this._historyRenderStartIndex = start;
        this.querySelectorAll('.od-compact-boundary').forEach((element) => element.remove());
        if (insertIndex < start) return;
        const anchorElement = progress.before_message_id
            ? Array.from(this.getHistoryContainer().querySelectorAll('[id]')).find(
                  (element) =>
                      element.id === `user-msg-${progress.before_message_id}` ||
                      element.id === `message-container-${progress.before_message_id}`
              )
            : null;
        const anchor = anchorElement?.closest('.od-assistant-msg-container') || anchorElement;
        if (
            this._placeAssistantCompactBoundary(
                progress.boundary.kept_anchor_message_id,
                anchorElement?.querySelector('[id^="message-content-"]')
            )
        )
            return;
        const html = TaskView.renderCompactBoundary(progress.boundary);
        if (anchor) anchor.insertAdjacentHTML('beforebegin', html);
        else this.getHistoryContainer().insertAdjacentHTML('beforeend', html);
    }

    _hasActiveGoal() {
        return this._goalController.hasActiveGoal();
    }

    _isTaskInputRunning() {
        const inputWidget = this.querySelector(`#task-${this.task_id}-input`);
        return this.task_status === 'running' || inputWidget?.isRunning === true;
    }

    _syncArtifactsGoalState(goal, options = {}) {
        return this._goalController.syncArtifactsGoalState(goal, options);
    }

    _syncArtifactsTaskStatus() {
        const artifacts = this._getRightSidebarEl();
        if (artifacts && typeof artifacts.setTaskRunning === 'function') {
            artifacts.setTaskRunning(this.task_status === 'running');
        }
    }

    _syncArtifactsTaskTodos(todos, options = {}) {
        const artifacts = this._getRightSidebarEl();
        if (!artifacts || typeof artifacts.setTaskTodos !== 'function') return false;
        const hadGoalSuggestion = typeof artifacts.hasGoalSuggestion === 'function' && artifacts.hasGoalSuggestion();
        artifacts.setTaskTodos(todos, { source: options.source });
        const hasGoalSuggestion = typeof artifacts.hasGoalSuggestion === 'function' && artifacts.hasGoalSuggestion();
        const revealedGoalSuggestion = !hadGoalSuggestion && hasGoalSuggestion;
        if (options.autoExpandForGoalSuggestion && revealedGoalSuggestion) {
            this._ensureRightSidebarOpen();
        }
        return revealedGoalSuggestion;
    }

    async _refreshGoalSummary() {
        return this._goalController.refreshGoalSummary();
    }

    async _isActiveGoalRunningNow() {
        return this._goalController.isActiveGoalRunningNow();
    }

    async _handleActiveGoalInput(detail, options = {}) {
        return this._goalController.handleActiveGoalInput(detail, options);
    }

    async _handleRunningGoalInput(detail, options = {}) {
        return this._goalController.handleRunningGoalInput(detail, options);
    }

    async _submitGoalSupplement(detail) {
        return this._goalController.submitGoalSupplement(detail);
    }

    /**
     * 节流刷新 goal 面板（0.5s 一次）。
     * 在 subscribeTaskUpdate 回调中调用，让 token 进度条实时推进。
     * 不依赖 progress.usage：很多 provider 流式过程中不返回 usage。
     */
    _scheduleGoalRefresh() {
        return this._goalController.scheduleGoalRefresh();
    }

    _syncGoalLiveRefresh() {
        return this._goalController.syncGoalLiveRefresh();
    }

    async _doGoalRefresh() {
        return this._goalController.doGoalRefresh();
    }

    async _pauseActiveGoal() {
        return this._goalController.pauseActiveGoal();
    }

    async _stopActiveGoal() {
        return this._goalController.stopActiveGoal();
    }

    updateStopButtonVisibility() {
        const inputWidget = this.querySelector(`#task-${this.task_id}-input`);
        if (inputWidget) {
            if (typeof inputWidget.setRunningInputMode === 'function') {
                inputWidget.setRunningInputMode('queue');
            }
            if (this.task_status === 'running') {
                inputWidget.setDisabled(true);
                inputWidget.setStopMode(true, async () => {
                    const wasPaused = this._queueAutoSendPaused;
                    const finish = this._queueHandoff?.begin();
                    this._manualStopPending = true;
                    this._queueAutoSendPaused = true;
                    try {
                        if (this._hasActiveGoal()) {
                            const stopped = await this._stopActiveGoal();
                            if (!stopped) {
                                this._queueAutoSendPaused = wasPaused;
                                return;
                            }
                        } else {
                            await window.taskManagerAPI.stopTask(this.task_id);
                        }
                        this.task_status = 'stopped';
                        this.emitTaskStatusChanged(this.task_status);
                        // 手动停止后立即结束所有活跃 reasoning 块的计时并清理流式状态，
                        // 避免因后端 _turnRunning=true 时延迟发送的 sendSubscriptionFeedback
                        // 被 _handleTaskStatusUpdate 跳过（前端 status 已为 'stopped'）
                        // 而导致计时器永久运行。
                        this._cleanupStreamingState();
                        this.updateStopButtonVisibility();
                        // 手动停止后启动浏览器空闲回收定时器，
                        // 避免因状态已提前设为 stopped 导致订阅回调跳过定时器启动
                        this._startBrowserIdleTimer();
                        // Manual stop leaves queued input available for an explicit send.
                    } catch (error) {
                        console.error('Failed to stop task:', error);
                    } finally {
                        this._manualStopPending = false;
                        finish?.();
                    }
                });
            } else {
                inputWidget.setDisabled(false);
                inputWidget.setStopMode(false);
            }
            // 同步 slash command 上下文
            inputWidget.setSlashCommandContext({
                globalControlAPI: window.globalControlAPI,
                taskManagerAPI: window.taskManagerAPI,
                currentTaskId: this.task_id,
                clearMessageQueue: () => this._clearMessageQueue()
            });
        }
        this._updateMessageQueuePanel();
    }

    /**
     * 添加消息到队列
     * @param {Object} detail 消息详情
     */
    addToMessageQueue(detail) {
        // 模型、推理档位与执行节点都是任务级设置（切换时已分别通过 setTaskModel / setTaskExecutionNode
        // 落到任务上），排队消息不再固化入队时的快照：否则 turn 中途改了任务设置，
        // 队列消息发出时会把任务改回旧值。
        const queueItem = {
            id: crypto.randomUUID(),
            message: detail.message || '',
            attachedFilePaths: detail.attachedFilePaths || [],
            attachedImages: detail.attachedImages || []
        };
        this.messageQueue.push(queueItem);
        this._updateMessageQueuePanel();
    }

    /**
     * 从队列中删除消息
     * @param {string} id 消息 ID
     * @returns {Promise<'pending' | 'queue' | false>} 删除来源；后端撤回失败或条目已不存在时返回 false
     */
    async removeFromMessageQueue(id) {
        if (this.pendingUserInputs.some((entry) => entry.id === id)) {
            try {
                await window.taskManagerAPI.removePendingUserInput(this.task_id, id);
            } catch (error) {
                console.error('Failed to remove pending input:', error);
                return false;
            }
            this.pendingUserInputs = this.pendingUserInputs.filter((entry) => entry.id !== id);
            this._updateMessageQueuePanel();
            return 'pending';
        }
        const item = this.messageQueue.find((entry) => entry.id === id);
        if (!item) return false;
        if (item.returnedInputId) {
            try {
                await window.taskManagerAPI.removeReturnedInput(this.task_id, item.returnedInputId);
            } catch (error) {
                console.error('Failed to remove returned input:', error);
                return false;
            }
        }
        this.messageQueue = this.messageQueue.filter((entry) => entry.id !== id);
        this._updateMessageQueuePanel();
        return 'queue';
    }

    /**
     * 清空待发送消息：本地排队消息与主进程持有的引导输入属于同一块面板，必须一起撤回，
     * 否则「清空队列」后面板顶部的引导消息仍会在下一次模型调用时被注入。
     */
    _clearMessageQueue() {
        for (const entry of [...this.pendingUserInputs, ...this.messageQueue]) {
            void this.removeFromMessageQueue(entry.id);
        }
    }

    /** 将队列消息移动到指定位置，后续自动发送沿用此顺序。 */
    reorderMessageQueue(id, targetIndex) {
        const index = this.messageQueue.findIndex((item) => item.id === id);
        if (
            index < 0 ||
            !Number.isInteger(targetIndex) ||
            targetIndex < 0 ||
            targetIndex >= this.messageQueue.length ||
            index === targetIndex
        )
            return;
        const [item] = this.messageQueue.splice(index, 1);
        this.messageQueue.splice(targetIndex, 0, item);
        this._updateMessageQueuePanel();
    }

    /**
     * 把一条待发送消息置顶：排队消息移到本地队首，引导消息移到主进程 pending 队首。
     * @param {string} id 消息 ID（排队消息 id 或 pending 镜像 id）
     */
    pinTopQueueMessage(id) {
        const pendingIndex = this.pendingUserInputs.findIndex((entry) => entry.id === id);
        if (pendingIndex > 0) {
            const [input] = this.pendingUserInputs.splice(pendingIndex, 1);
            this.pendingUserInputs.unshift(input);
            // 主进程 pending 顺序决定实际注入顺序：先本地乐观更新，再同步后端
            window.taskManagerAPI
                .movePendingUserInputToFront(this.task_id, id)
                .catch((error) => console.error('Failed to move pending input to front:', error));
            this._updateMessageQueuePanel();
            return;
        }
        this.reorderMessageQueue(id, 0);
    }

    /**
     * 结束所有活跃 reasoning 块的计时并清理流式残留状态
     * （等待占位、usage spinner、流式光标、最后一条 assistant 消息的元信息行）。
     * 用于任务手动停止、插队中断、流式结束等任何"当前回合终止"的场景：
     * 后端在 _turnRunning=true 时被中断（如 interruptForNewMessage）不会发送
     * stopped 订阅反馈，前端状态可能一直停留在 running，导致 4065 的流式
     * 结束分支被 _handleTaskStatusUpdate 短路跳过、活跃 reasoning 块永不 finalize。
     */
    _cleanupStreamingState(timestamp = Date.now()) {
        this._assistantProgressBuffer.flush();
        const historyContainer = this.getHistoryContainer();
        if (!historyContainer) return;
        // 完成所有活跃 reasoning 块的计时（清除每秒计时器、定格耗时）
        historyContainer
            .querySelectorAll('.reasoning-block-od.reasoning-active')
            .forEach((el) => TaskView.finalizeReasoningBlock(el));
        // 移除等待占位和 spinner
        const waitingPlaceholder = historyContainer.querySelector('.waiting-usage-placeholder');
        if (waitingPlaceholder) waitingPlaceholder.remove();
        historyContainer.querySelectorAll('.usage-spinner').forEach((el) => {
            el.style.display = 'none';
        });
        // 移除流式光标
        historyContainer.querySelectorAll('.stream-cursor').forEach((el) => el.remove());
        // 为最后一条 assistant 消息追加时间戳与 hover 菜单
        const assistantContainers = historyContainer.querySelectorAll('.od-assistant-msg-container');
        const lastAssistantWrapper = assistantContainers[assistantContainers.length - 1];
        if (lastAssistantWrapper) {
            const msgContainer = lastAssistantWrapper.querySelector('[id^="message-container-"]');
            if (msgContainer && !msgContainer.querySelector('.od-msg-meta-row')) {
                const msgId = msgContainer.id.replace('message-container-', '');
                const metaRowHtml = this._assistantMetaRow(timestamp, msgId);
                if (metaRowHtml) {
                    const usageEl = msgContainer.querySelector('.message-usage');
                    if (usageEl) {
                        usageEl.insertAdjacentHTML('beforebegin', metaRowHtml);
                    } else {
                        msgContainer.insertAdjacentHTML('beforeend', metaRowHtml);
                    }
                }
            }
        }
    }

    /**
     * 立即发送队列中的消息（中断当前任务，正在执行的子任务转为后台继续运行）
     * @param {string} id 消息 ID
     */
    async sendQueueMessageImmediately(id) {
        return this._sendQueueMessageImmediately(id).finally(this._queueHandoff?.begin());
    }

    async _sendQueueMessageImmediately(id) {
        if (this._immediateQueueSending || this._queueEditInFlight) return;
        const pendingInput = this.pendingUserInputs.find((entry) => entry.id === id);
        if (pendingInput) {
            // 待引导消息的"插队发送"：先撤回主进程 pending，再作为普通消息立即发送
            this._immediateQueueSending = true;
            try {
                await window.taskManagerAPI.removePendingUserInput(this.task_id, id);
            } catch (error) {
                console.error('Failed to withdraw pending input:', error);
                return;
            } finally {
                this._immediateQueueSending = false;
            }
            this.pendingUserInputs = this.pendingUserInputs.filter((entry) => entry.id !== id);
            this.messageQueue.unshift({
                id,
                message: pendingInput.text,
                attachedFilePaths: Array.isArray(pendingInput.attachedFilePaths)
                    ? [...pendingInput.attachedFilePaths]
                    : [],
                attachedImages: Array.isArray(pendingInput.imageDataUris) ? [...pendingInput.imageDataUris] : []
            });
            this._updateMessageQueuePanel();
            return this.sendQueueMessageImmediately(id);
        }
        const item = this.messageQueue.find((q) => q.id === id);
        if (!item) return;

        this._immediateQueueSending = true;
        let goalInputResult;
        try {
            goalInputResult = await this._handleRunningGoalInput(item, { alertUnsupported: true });
        } catch (error) {
            this._immediateQueueSending = false;
            console.error('Failed to route queue message:', error);
            return;
        }
        if (goalInputResult === 'submitted') {
            await this.removeFromMessageQueue(id);
            this._immediateQueueSending = false;
            return;
        }
        if (goalInputResult === 'unsupported' || goalInputResult === 'failed') {
            this._immediateQueueSending = false;
            return;
        }

        // 立即锁定并滚动到底部，及时展示即将发出的新消息
        this.forceScrollToEnd();

        // 中断当前任务（不停止正在运行的子任务，子任务转为后台执行）
        if (this.task_status === 'running') {
            try {
                await window.taskManagerAPI.interruptForNewMessage(this.task_id);
            } catch (error) {
                console.error('Failed to interrupt task for queue message:', error);
                this._immediateQueueSending = false;
                return;
            }
            // 插队中断后立即结束旧回合的思考计时：后端在 _turnRunning=true 时
            // 不会发送 stopped 订阅反馈，旧 turn 收尾时又因 _turnGeneration 已被
            // 新 turn 取代而跳过 sendSubscriptionFeedback，前端 task_status 始终
            // 为 running，流式结束分支不会触发，活跃 reasoning 块会一直计时。
            // 手动停止（2338）已做同样处理，这里补上插队场景。
            this._cleanupStreamingState();
        }

        try {
            const submissionId = this.queueStore ? item.id : this._queuedSubmissionIds.get(item);
            await window.taskManagerAPI.submitMessage(this.task_id, {
                message: item.message,
                attachedFilePaths: item.attachedFilePaths,
                attachedImages: item.attachedImages,
                ...(item.submissionContext ?? this.submissionContext),
                ...(submissionId ? { submissionId } : {}),
                ...(item.returnedInputId ? { returnedInputId: item.returnedInputId } : {})
            });
            this.messageQueue = this.messageQueue.filter((entry) => entry.id !== id);
            this._updateMessageQueuePanel();
        } catch (error) {
            // The backend may have accepted before a transport failure; retrying a returned ID is idempotent.
            if (!this.messageQueue.some((entry) => entry.id === id)) this.messageQueue.unshift(item);
            this._queueAutoSendPaused = true;
            if (this.queueStore) item.sendFailed = true;
            this._updateMessageQueuePanel();
            console.error('Failed to submit queue message immediately:', error);
            // 即使失败了也要重置标志位，防止永久阻塞自动发送
        } finally {
            this._immediateQueueSending = false;
        }

        // 若提交的任务在 await 期间已经完成，订阅回调可能因
        // _immediateQueueSending 为 true 而跳过了自动发送。
        // 延迟到下一轮事件循环检查，此时 task_status 已由订阅回调更新。
        setTimeout(() => {
            if (this.task_status !== 'running' && this.messageQueue.length > 0) {
                this._autoSendQueueMessages();
            }
        }, 100);
    }

    /**
     * 编辑队列中的消息（填充到输入框）
     * @param {Object} item 队列消息项
     */
    async editQueueMessage(item) {
        if (this._immediateQueueSending || this._queueEditInFlight) return;
        const inputSelector = `#task-${this.task_id}-input`;
        const inputWidget = this.querySelector(inputSelector);
        if (!inputWidget) return;

        const epoch = this._connectionEpoch;
        const draftText = inputWidget.getCurrentText();
        const draftFiles = [...(inputWidget.attachedFilePaths ?? [])];
        const draftImages = [...(inputWidget.attachedImages ?? [])];
        // 面板条目有两个来源：本地排队消息在 messageQueue；引导消息由主进程 pending 队列持有，
        // 面板里只是带 pendingInputId 的镜像项。两者都要能编辑，否则引导消息的编辑按钮点了无效。
        // 撤回后要把消息放回原位，故记下前驱 id 作锚点：await 期间队列可能增删，下标会失效。
        const index = this.messageQueue.findIndex((entry) => entry.id === item.id);
        const previousId = index > 0 ? this.messageQueue[index - 1].id : null;
        const finish = this._queueHandoff?.begin();
        this._queueEditInFlight = true;
        try {
            // Only move a persisted candidate to the composer after removing backend ownership.
            // removeFromMessageQueue 按条目来源分别撤回引导输入的 pending 归属或 returned 输入。
            const source = await this.removeFromMessageQueue(item.id);
            if (!source) return;

            const currentFiles = inputWidget.attachedFilePaths ?? [];
            const currentImages = inputWidget.attachedImages ?? [];
            if (
                epoch !== this._connectionEpoch ||
                inputWidget !== this.querySelector(inputSelector) ||
                inputWidget.getCurrentText() !== draftText ||
                currentFiles.length !== draftFiles.length ||
                currentFiles.some((file, i) => file !== draftFiles[i]) ||
                currentImages.length !== draftImages.length ||
                currentImages.some((image, i) => image !== draftImages[i])
            ) {
                // Backend ownership is gone. Keep the message in the local queue without replacing the new draft.
                if (source === 'pending') {
                    // 引导消息原本先于本地队列发送，撤回后放回队首以保留优先级。
                    this.messageQueue.unshift({
                        id: item.id,
                        message: item.message,
                        attachedFilePaths: [...(item.attachedFilePaths ?? [])],
                        attachedImages: [...(item.attachedImages ?? [])]
                    });
                } else {
                    // 按锚点重新定位：前驱若已不在队列（如被另一条编辑撤回），退回队首。
                    const anchor =
                        previousId === null ? -1 : this.messageQueue.findIndex((entry) => entry.id === previousId);
                    this.messageQueue.splice(anchor + 1, 0, { ...item, returnedInputId: undefined });
                }
                this._updateMessageQueuePanel();
                return;
            }

            // 填充到输入框
            inputWidget.setText(item.message);
            if (item.attachedFilePaths && item.attachedFilePaths.length > 0) {
                inputWidget.attachedFilePaths = [...item.attachedFilePaths];
                inputWidget.render();
            }
            if (item.attachedImages && item.attachedImages.length > 0) {
                // 注意：attachedImages 是 dataUrl 格式，需要转换为 {dataUrl, name} 格式
                item.attachedImages.forEach((dataUrl, idx) => {
                    inputWidget.addImage(dataUrl, taskViewT('renderer.taskview.imageLabel', { index: idx + 1 }));
                });
            }
            inputWidget.flushDraft?.();
            inputWidget.focus();
        } finally {
            this._queueEditInFlight = false;
            finish?.();
            // 编辑期间回合可能正好结束：状态迁移路径会因 _queueEditInFlight 跳过自动发送，
            // 这里补一次，否则队列里的消息要等下一次状态迁移才会发出。
            if (this.task_status !== 'running') void this._autoSendQueueMessages();
        }
    }

    /**
     * 任务结束时自动发送队列中的下一条消息。
     * 由订阅回调或 reload() 兜底在任务已经非 running 时调用。
     */
    async _autoSendQueueMessages() {
        if (this.queueStore && (!this.isConnected || this._reloading)) return;
        if (this.messageQueue.length === 0 || this._queueAutoSendPaused || this._manualStopPending) return;
        if (this._replayingTaskUpdates || taskInitialSubmissions.has(this.task_id)) return;
        if (this.messageQueue[0].returnedInputId) return;
        if (this.task_status === 'running') return;
        // 等待正在提交或编辑的消息交接完毕。
        if (this._immediateQueueSending || this._queueEditInFlight) return;

        const finish = this._queueHandoff?.begin();
        const item = this.messageQueue.shift();
        this._immediateQueueSending = true;
        this._updateMessageQueuePanel();

        // 立即同步状态为 running，防止用户在 submitMessage 异步完成前
        // 通过正常 submit 路径再次发送消息，造成竞态
        this.task_status = 'running';
        this.emitTaskStatusChanged(this.task_status);
        this._syncArtifactsTaskStatus();
        this._cancelBrowserIdleTimer();
        this.updateStopButtonVisibility();

        // 与手动发送路径一致：立即显示等待占位（含上下文胶囊），
        // 消除 submitMessage 往返与首个 progress 之间的统计真空。
        // 隐藏视图（historyContainer 为 null）下 DOM 操作无意义，跳过
        if (this.getHistoryContainer()) {
            this._showWaitingAssistantPlaceholder({ force: true });
        }

        // 自动发出队列消息前锁定并滚动到底部，及时展示新消息
        this.forceScrollToEnd();

        try {
            const previous = this._queuedSubmissionIds.get(item);
            const submissionId = previous ?? (this.queueStore ? item.id : crypto.randomUUID());
            this._queuedSubmissionIds.set(item, submissionId);
            await submitTaskInput(this.task_id, {
                message: item.message,
                attachedFilePaths: item.attachedFilePaths,
                attachedImages: item.attachedImages,
                ...(item.submissionContext ?? this.submissionContext),
                submissionId
            });
        } catch (error) {
            console.error('Failed to auto-submit queued message:', error);
            this.messageQueue.unshift(item);
            this._queueAutoSendPaused = true;
            if (this.queueStore) item.sendFailed = true;
            this.task_status = 'stopped';
            this.emitTaskStatusChanged(this.task_status);
            this._syncArtifactsTaskStatus();
            this.updateStopButtonVisibility();
            this._removeWaitingAssistantPlaceholder();
            this._startBrowserIdleTimer();
            return;
        } finally {
            this._immediateQueueSending = false;
            finish?.();
            this._updateMessageQueuePanel();
        }
        void this._autoSendQueueMessages();
    }

    /**
     * 处理任务状态迁移。隐藏的 task-view 也必须执行这里的逻辑，
     * 否则后台任务结束时无法自动消费消息队列。
     * @param {string | undefined} nextStatus
     * @returns {boolean} 状态是否发生变化
     */
    _handleTaskStatusUpdate(nextStatus) {
        if (!nextStatus || nextStatus === this.task_status) return false;

        const wasRunning = this.task_status === 'running';
        this.task_status = nextStatus;
        if (nextStatus !== 'running') this._steeringTurnId = null;
        this._updateMessageQueuePanel();
        this.emitTaskStatusChanged(this.task_status);
        this._syncArtifactsTaskStatus();
        this.updateStopButtonVisibility();

        if (this.task_status === 'running') {
            this._cancelBrowserIdleTimer();
            return true;
        }

        if (wasRunning && !this._immediateQueueSending && !this._reloading) {
            this._autoSendQueueMessages();
        }

        if (this.task_status !== 'running') {
            if (this._pendingGoalEditMessage?.taskId === this.task_id) {
                this.removePendingGoalEditByGoalId(this._pendingGoalEditMessage.goalId);
            }
            this._startBrowserIdleTimer();
        }

        return true;
    }

    emitTaskStatusChanged(status) {
        // 流式期间禁用队列面板的 backdrop-filter：聊天区每帧重绘会让背景模糊持续
        // 重新光栅化，是 GPU 占用的重要来源（对应 CSS 见 task-view[streaming] 规则）。
        this.toggleAttribute('streaming', status === 'running');
        this.dispatchEvent(
            new CustomEvent('task-status-changed', {
                detail: {
                    taskId: this.task_id,
                    status
                },
                bubbles: true
            })
        );
    }

    _shouldSuppressIncrementalRender() {
        return this._reloading || this.style.display === 'none' || this.hasAttribute('data-background');
    }

    /** 窗口是否处于渲染冻结状态（最小化 / 被完全遮挡，任一信号源报告 hidden 即冻结）。 */
    _isWindowRenderFrozen() {
        return window.__isWindowVisible === false || document.visibilityState === 'hidden';
    }

    _deferTaskUpdateDuringReload(progress) {
        this._deferredTaskUpdates.push(progress);
    }

    _flushDeferredTaskUpdates() {
        if (
            this._reloading ||
            typeof this._taskUpdateHandler !== 'function' ||
            this._deferredTaskUpdates.length === 0
        ) {
            return false;
        }

        const updates = this._deferredTaskUpdates.drain();
        // 期间的 stopped 更新可能紧跟着另一个回合的 running 更新。
        this._replayingTaskUpdates = true;
        try {
            updates.forEach((progress) => this._taskUpdateHandler(progress));
        } finally {
            this._replayingTaskUpdates = false;
        }
        return true;
    }

    _applyInputQueueState(state) {
        if (typeof state.stop_requested_by_user === 'boolean') {
            this._queueAutoSendPaused =
                (this.queueStore && this.messageQueue.some((item) => item.sendFailed)) ||
                this._manualStopPending ||
                state.stop_requested_by_user ||
                (state.task_status !== 'running' && (state.returned_user_inputs?.length || 0) > 0);
        }
        if ('steering_turn_id' in state) this._steeringTurnId = state.steering_turn_id || null;
        if (Array.isArray(state.returned_user_inputs)) {
            const returned = new Map(state.returned_user_inputs.map((input) => [input.id, input]));
            this._returnedInputOrder = new Map(Array.from(returned.keys(), (id, index) => [id, index]));
            this.messageQueue = this.messageQueue.filter(
                (item) => !item.returnedInputId || returned.has(item.returnedInputId)
            );
            for (const input of returned.values()) {
                const existing = this.messageQueue.find((item) => item.returnedInputId === input.id);
                const fields = {
                    message: input.text,
                    attachedImages: Array.isArray(input.imageDataUris) ? input.imageDataUris : [],
                    attachedFilePaths: Array.isArray(input.attachedFilePaths) ? input.attachedFilePaths : [],
                    returnedInputId: input.id
                };
                if (existing) Object.assign(existing, fields);
                else this.messageQueue.push({ id: input.id, ...fields });
            }
        }
        if (Array.isArray(state.pending_user_inputs)) this.pendingUserInputs = state.pending_user_inputs;
        this._updateMessageQueuePanel();
    }

    async _submitSteeringInput(detail) {
        const inputId = crypto.randomUUID();
        const expectedTurnId = this._steeringTurnId;
        const retainInput = () => this.addToMessageQueue(detail);
        const finish = this._queueHandoff?.begin();
        try {
            const goalResult = await this._handleRunningGoalInput(detail, { alertUnsupported: true });
            if (goalResult === 'submitted') return { status: 'ok' };
            if (goalResult === 'failed' || goalResult === 'unsupported') {
                retainInput();
                return { status: 'error', code: goalResult };
            }
            if (!expectedTurnId) {
                retainInput();
                if (this.task_status !== 'running') this._autoSendQueueMessages();
                return { status: 'error', code: 'unknown_turn' };
            }
            const result = await window.taskManagerAPI.steerMessage(this.task_id, {
                message: detail.message,
                inputId,
                expectedTurnId,
                attachedImages: detail.attachedImages || [],
                attachedFilePaths: detail.attachedFilePaths || []
            });
            if (result.status !== 'ok') {
                if (result.code === 'not_running' || result.code === 'settling' || result.code === 'turn_mismatch') {
                    retainInput();
                    // A mismatch or settling response means the backend still owns a
                    // running turn, even if this view has not received its status yet.
                    if (result.code === 'not_running' && this.task_status !== 'running') this._autoSendQueueMessages();
                    return result;
                }
                throw new Error(taskViewT(result.messageKey, result.messageArgs));
            }
            // The backend publishes the queue snapshot; never append to the active history here.
            return result;
        } catch (error) {
            retainInput();
            window.notificationAPI?.sendNotification?.(
                'error',
                taskViewT('chat.steer.failed'),
                taskViewT('chat.steer.savedToQueue'),
                error?.message || String(error)
            );
            return { status: 'error', code: 'delivery_error' };
        } finally {
            finish?.();
        }
    }

    /**
     * 更新消息队列面板显示
     */
    _updateMessageQueuePanel() {
        // 引导与排队消息统一显示在同一面板：pending 为主进程已接受的引导输入，
        // 会在下一次模型调用注入（先于本地队列发送），故排在面板最前展示，
        // 操作经 pendingInputId 路由到主进程
        this.querySelector('#pending-user-inputs')?.remove();
        const panel = this.querySelector('#message-queue-panel');
        if (!panel) return;

        const queueItems = this.messageQueue.map((item, index) => ({ ...item, groupIndex: index }));
        const pendingItems = this.pendingUserInputs.map((input, index) => ({
            id: input.id,
            message: input.text,
            attachedFilePaths: Array.isArray(input.attachedFilePaths) ? input.attachedFilePaths : [],
            attachedImages: Array.isArray(input.imageDataUris) ? input.imageDataUris : [],
            pendingInputId: input.id,
            groupIndex: index
        }));
        panel.setQueue([...pendingItems, ...queueItems], {
            activeGoalRunning: this.task_status === 'running' && this._hasActiveGoal(),
            running: this.task_status === 'running'
        });
    }

    /**
     * 右侧面板在保证聊天区不小于 MIN_CHAT_AREA_WIDTH 的前提下可占用的最大像素宽度。
     * 容器尚未完成布局（宽度为 0）时返回 null，表示无法计算、不做限制。
     */
    _getMaxRightSidebarWidth() {
        const container = this.querySelector(`#task-${this.task_id}-content-row`);
        const containerWidth = container ? container.clientWidth : 0;
        if (!containerWidth) return null;
        return Math.max(0, containerWidth - MIN_CHAT_AREA_WIDTH - RIGHT_PANEL_RESIZER_WIDTH);
    }

    _toggleRightSidebar() {
        const rightSidebar = this.querySelector(`#task-${this.task_id}-artifacts`);
        const resizer = this.querySelector(`#task-${this.task_id}-resizer`);
        if (!rightSidebar) return;

        const isExpanded = !this._isRightSidebarHidden(rightSidebar);
        if (isExpanded) {
            this._collapseRightSidebar(rightSidebar, resizer);
        } else {
            this._expandRightSidebar(rightSidebar, resizer);
        }
        this._updateSidebarToggleIcon(!isExpanded);
    }

    /**
     * 把右侧面板的宽度写法（px / 百分比）解析成像素值，百分比以 content-row 宽度为基准。
     * 用于在动画开始前冻结面板内容的排版宽度。
     */
    _resolveRightSidebarWidthPx(width) {
        const text = String(width ?? '').trim();
        if (!text) return 0;
        const value = Number.parseFloat(text);
        if (!Number.isFinite(value)) return 0;
        if (!text.endsWith('%')) return value;
        const container = this.querySelector(`#task-${this.task_id}-content-row`);
        const reference = container ? container.clientWidth : 0;
        return reference > 0 ? (reference * value) / 100 : 0;
    }

    /**
     * 右侧面板 width 过渡期间冻结对话历史与面板内容的宽度。
     *
     * 展开/收起是一段 280ms 的 width 过渡：聊天区与右侧面板的可用宽度逐帧变化，
     * 两侧内容（长对话历史、文件树、webview）都要跟着重新布局。对话越长节点越多，
     * 单帧 layout 越贵，动画会退化成一两次巨大的卡顿。
     *
     * 冻结后过渡只改变容器裁切区域，内容宽度保持不变，动画结束后统一恢复并重排一次。
     * `panelContentWidth` 取动画结束时的面板宽度：展开时面板从 0 长出来，只有按终态宽度
     * 排版，内容才不会在极窄宽度下反复折行（视觉上也更像抽屉滑出而不是文字乱跳）。
     *
     * @param {number} panelContentWidth 面板内容的目标排版宽度（px），<= 0 表示只冻结对话历史
     * @param {HTMLElement} [panelEl] 面板宿主；调用方已持有引用时传入，省掉一次查询
     */
    _freezeLayoutForSidebarTransition(panelContentWidth, panelEl) {
        const history = this.getHistoryContainer();
        // 过渡期间视图重建时节点会被换掉，按引用判断是否需要对新节点重新冻结
        if (history && history !== this._frozenChatHistory?.element) {
            // 精确浮点宽度：取整后与 100% 的亚像素差异会在赋值瞬间触发一次全量重排
            const width = history.getBoundingClientRect().width;
            if (width > 0) {
                this._frozenChatHistory = { element: history, width: history.style.width };
                history.style.width = `${width}px`;
            }
        }
        if (panelContentWidth > 0) {
            const panel = panelEl ?? this.querySelector(`#task-${this.task_id}-artifacts`);
            if (panel) {
                // 面板内容宽度跟随最新目标：展开动画中途切到聚焦布局（316px → 70%）时，
                // 沿用上一次的像素宽度会让内容只占面板左侧一小块。
                const nextWidth = `${panelContentWidth}px`;
                if (panel.style.getPropertyValue('--od-artifacts-frozen-width') !== nextWidth) {
                    panel.style.setProperty('--od-artifacts-frozen-width', nextWidth);
                }
                panel.setAttribute('data-frozen-width', '');
                this._frozenArtifactsEl = panel;
            }
        } else if (this._frozenArtifactsEl) {
            // 解析不出目标宽度（容器还没完成布局）时别再沿用上一次的像素宽度，
            // 否则聚焦后的面板右侧会留出一大片空白；宁可不冻结，交给逐帧重排
            this._frozenArtifactsEl.removeAttribute('data-frozen-width');
            this._frozenArtifactsEl.style.removeProperty('--od-artifacts-frozen-width');
            this._frozenArtifactsEl = null;
        }
        if (this._sidebarFreezeReleaseTimer !== null) {
            clearTimeout(this._sidebarFreezeReleaseTimer);
        }
        // 过渡事件不触发时（元素不可见、宽度未实际变化）按动画时长兜底释放。
        // 兜底时长要覆盖展开/收起（280ms）与聚焦布局（320ms）两种过渡。
        this._sidebarFreezeReleaseTimer = setTimeout(() => {
            this._sidebarFreezeReleaseTimer = null;
            this._releaseLayoutFrozenForSidebarTransition();
        }, RIGHT_SIDEBAR_TRANSITION_MS + 100);
    }

    /**
     * 结束右侧面板过渡：恢复对话历史与面板内容的宽度，让它们各自重排一次。
     * 恢复只作用于冻结时记下的节点，避免过渡期间视图重建后把旧宽度写进新容器。
     */
    _releaseLayoutFrozenForSidebarTransition() {
        if (this._sidebarFreezeReleaseTimer !== null) {
            clearTimeout(this._sidebarFreezeReleaseTimer);
            this._sidebarFreezeReleaseTimer = null;
        }
        const frozen = this._frozenChatHistory;
        if (frozen) {
            this._frozenChatHistory = null;
            frozen.element.style.width = frozen.width ?? '';
        }
        const panel = this._frozenArtifactsEl;
        if (panel) {
            this._frozenArtifactsEl = null;
            panel.removeAttribute('data-frozen-width');
            panel.style.removeProperty('--od-artifacts-frozen-width');
        }
    }

    /**
     * 移除尚未结束的宽度过渡收尾回调。
     *
     * 展开/收起都会监听 `transitionend` 做收尾（移出屏幕外、清理 transition、恢复内容宽度），
     * 而连点反向切换时元素上的过渡会继续跑完并派发同一个事件——不摘掉旧监听，
     * 收起被打断后仍会把刚展开的面板移出屏幕外，收起的裁切样式也会被展开的收尾清掉。
     */
    _clearSidebarTransitionHandler(rightSidebar) {
        if (this._sidebarTransitionHandler) {
            rightSidebar.removeEventListener('transitionend', this._sidebarTransitionHandler);
            this._sidebarTransitionHandler = null;
        }
    }

    /**
     * 登记一次面板宽度过渡的收尾：`transitionend` 优先，动画时长到点兜底。
     *
     * 元素不可见或宽度未实际变化时不会派发过渡事件，只靠 `transitionend` 会漏掉收尾
     * （面板不回到 offscreen、编辑器/浏览器放大预览不退出）。两个入口都走 `finish`，
     * 由 `finish` 自身保证只执行一次。
     *
     * @param {HTMLElement} rightSidebar 过渡所在的元素
     * @param {(event: TransitionEvent) => boolean} shouldFinish 事件过滤器（只认 width 属性）
     * @param {(fromFallback: boolean) => void} finish 清理函数；`fromFallback` 为 true 表示
     *        过渡事件没来、由动画时长兜底，调用方据此避免重复执行"过渡事件已覆盖"的副作用
     */
    _watchSidebarTransition(rightSidebar, shouldFinish, finish) {
        this._clearSidebarTransitionHandler(rightSidebar);
        this._cancelSidebarTransitionFallback();
        let settled = false;
        const settle = (fromFallback) => {
            if (settled) return;
            settled = true;
            this._cancelSidebarTransitionFallback();
            this._clearSidebarTransitionHandler(rightSidebar);
            finish(fromFallback);
        };
        const onEnd = (e) => {
            if (!shouldFinish(e)) return;
            settle(false);
        };
        this._sidebarTransitionHandler = onEnd;
        rightSidebar.addEventListener('transitionend', onEnd);
        this._sidebarTransitionFallback = setTimeout(() => settle(true), RIGHT_SIDEBAR_TRANSITION_MS + 100);
    }

    /** 取消尚未到点的过渡兜底收尾（连点反向切换时由新的一次收尾接管）。 */
    _cancelSidebarTransitionFallback() {
        if (this._sidebarTransitionFallback !== null) {
            clearTimeout(this._sidebarTransitionFallback);
            this._sidebarTransitionFallback = null;
        }
    }

    _expandRightSidebar(rightSidebar, resizer) {
        // 已展开时重复调用不应重播动画：展开是一次 width 0 → targetWidth 的过渡，
        // 而 agentinput 的「创建目标」按钮每次点击、goal 运行期每秒的状态同步都会
        // 再走一遍这里，面板就会反复重播展开动画。
        const currentWidth = String(rightSidebar.style.width ?? '').trim();
        if (this._rightSidebarExpanded && !this._isRightSidebarHidden(rightSidebar) && currentWidth) {
            // 只做宽度越界收敛（窄窗口下别把聊天区压到最小宽度以下），
            // 用户拖拽出来的宽度原样保留。这里不碰 overflow/transition：
            // 动画仍在跑时要交给它自己的收尾，提前清 transition 会把这次展开打断；
            // 收尾被 syncRightSidebarState 摘掉的情况由该函数自己落终态时清理。
            const maxWidth = this._getMaxRightSidebarWidth();
            const currentWidthPx = this._resolveRightSidebarWidthPx(currentWidth);
            if (maxWidth !== null && currentWidthPx > maxWidth) {
                rightSidebar.style.width = `${Math.floor(maxWidth)}px`;
            }
            if (resizer) {
                resizer.style.display = '';
                resizer.style.opacity = '1';
            }
            return;
        }
        this._clearSidebarTransitionHandler(rightSidebar);
        this._cancelSidebarTransitionFallback();
        // 展开过程中取消收起时排队的画中画显示，避免浮窗在展开态弹出
        this._cancelBrowserPipShowTimer();
        const targetWidth = this._workspaceFocusLayout.getTargetPanelWidth();
        // 后台/隐藏任务跳过 width 0→targetWidth 的过渡动画，直接落到终态。
        // 动画会触发布局回流并通过共享合成影响其他可见任务窗口（界面向左平移）。
        const suppressAnimation = this._shouldSuppressIncrementalRender();
        if (!suppressAnimation) {
            // 冻结必须在恢复 offscreen 之前：面板从 offscreen 回来时仍带着 offscreen 期间的
            // 1280px 宽度，等它回到布局后再读对话历史宽度，读到的会是被它挤扁的中间态
            // （窄窗口下甚至为 0，冻结直接失效）。
            this._freezeLayoutForSidebarTransition(this._resolveRightSidebarWidthPx(targetWidth), rightSidebar);
        }
        this._restoreRightSidebarFromOffscreen(rightSidebar);
        rightSidebar.style.display = '';
        if (suppressAnimation) {
            // 直接落终态，不需要冻结；同时清掉上一次过渡可能残留的冻结
            this._releaseLayoutFrozenForSidebarTransition();
            rightSidebar.style.width = targetWidth;
            rightSidebar.style.opacity = '1';
            rightSidebar.style.overflow = '';
            if (resizer) {
                resizer.style.display = '';
                resizer.style.opacity = '1';
            }
            this._rightSidebarExpanded = true;
            this._autoSwitchTabIfEmpty(rightSidebar);
            if (this._browserPip) {
                this._browserPip.hide();
            }
            return;
        }
        rightSidebar.style.width = '0px';
        rightSidebar.style.opacity = '0';
        rightSidebar.style.overflow = 'hidden';
        if (resizer) {
            resizer.style.display = '';
            resizer.style.opacity = '0';
        }

        // 强制浏览器回流，确保初始状态（width:0）被记录
        void rightSidebar.offsetWidth;

        rightSidebar.style.transition =
            'width 280ms cubic-bezier(0.4, 0, 0.2, 1), opacity 280ms cubic-bezier(0.4, 0, 0.2, 1)';
        if (resizer) {
            resizer.style.transition = 'opacity 280ms ease';
        }
        rightSidebar.style.width = targetWidth;
        rightSidebar.style.opacity = '1';
        if (resizer) resizer.style.opacity = '1';

        this._watchSidebarTransition(
            rightSidebar,
            (e) => e.propertyName === 'width',
            () => {
                rightSidebar.style.overflow = '';
                rightSidebar.style.transition = '';
                if (resizer) resizer.style.transition = '';
                this._releaseLayoutFrozenForSidebarTransition();
            }
        );

        this._rightSidebarExpanded = true;
        this._autoSwitchTabIfEmpty(rightSidebar);

        // 侧边栏展开时隐藏画中画浮窗
        if (this._browserPip) {
            this._browserPip.hide();
        }
    }

    /**
     * 收起动画结束后再退出放大预览布局。
     *
     * 关闭编辑器 / 退出浏览器聚焦布局会让面板内容在动画第一帧就整块换掉（目录树消失、
     * 编辑器变成文件列表），而面板此时还有展开时的宽度，视觉上就是"收起刚开头闪一下"。
     * 放到过渡结束后再做，动画期间内容保持原样、只被容器裁切。
     */
    _settleCollapsedSidebarContent(rightSidebar) {
        if (typeof rightSidebar.suspendPreviewLayout === 'function') {
            rightSidebar.suspendPreviewLayout();
        } else if (typeof rightSidebar.closeEditor === 'function') {
            rightSidebar.closeEditor();
        }
    }

    _collapseRightSidebar(rightSidebar, resizer) {
        rightSidebar.exitPanelFullscreen?.();
        this._clearSidebarTransitionHandler(rightSidebar);
        this._cancelSidebarTransitionFallback();
        // 聚焦布局使用临时百分比宽度，不能写回用户的固定侧边栏宽度。
        if (!this._workspaceFocusLayout.active) {
            const inlineWidth = rightSidebar.style.width.trim();
            const inlinePixelWidth = inlineWidth.endsWith('px') ? Number.parseFloat(inlineWidth) : 0;
            // 展开时写入的宽度可能已被聊天区最小宽度约束收窄，此时它不代表用户选择，
            // 不能写回 _rightSidebarWidth（否则窗口变宽后面板会停留在窄值上）。
            const maxWidth = this._getMaxRightSidebarWidth();
            if (maxWidth === null || inlinePixelWidth < maxWidth) {
                this._rightSidebarWidth = inlinePixelWidth || rightSidebar.offsetWidth || DEFAULT_RIGHT_SIDEBAR_WIDTH;
            }
        }
        rightSidebar.style.overflow = 'hidden';
        // 冻结两侧内容宽度：过渡只改变裁切区域，长对话历史不再逐帧重排
        this._freezeLayoutForSidebarTransition(rightSidebar.getBoundingClientRect().width, rightSidebar);
        rightSidebar.style.transition =
            'width 280ms cubic-bezier(0.4, 0, 0.2, 1), opacity 280ms cubic-bezier(0.4, 0, 0.2, 1)';
        if (resizer) {
            resizer.style.transition = 'opacity 200ms ease';
            resizer.style.opacity = '0';
        }

        requestAnimationFrame(() => {
            rightSidebar.style.width = '0px';
            rightSidebar.style.opacity = '0';
        });

        this._watchSidebarTransition(
            rightSidebar,
            (e) => e.propertyName === 'width',
            (fromFallback) => {
                // 不使用 display:none — 使用 offscreen 定位，保持 webview 活跃
                // （display:none 会导致 Chromium 暂停 webview 渲染，使 CDP 操作卡住、截图无法更新）
                this._hideRightSidebarOffscreen(rightSidebar);
                rightSidebar.style.overflow = '';
                rightSidebar.style.transition = '';
                rightSidebar.style.opacity = '';
                if (resizer) {
                    resizer.style.display = 'none';
                    resizer.style.transition = '';
                    resizer.style.opacity = '';
                }
                // 收起动画结束、聊天区宽度已稳定，此时再恢复内容宽度、退出预览布局并显示浮窗
                this._releaseLayoutFrozenForSidebarTransition();
                this._settleCollapsedSidebarContent(rightSidebar);
                if (!fromFallback) {
                    // 兜底收尾晚于 _scheduleBrowserPipShow 的定时器，浮窗那时已弹出；
                    // 这里重复 show 会把浮窗重置回初始位置
                    this._cancelBrowserPipShowTimer();
                    this._showBrowserPipIfNeeded();
                }
            }
        );

        this._rightSidebarExpanded = false;

        // 侧边栏收起时重置画中画关闭状态（新的折叠周期，允许重新弹出）
        if (this._browserPip) {
            this._browserPip.resetClosed();
        }
        // 等收起动画结束、聊天区宽度稳定后再显示浮窗：
        // 动画期间按中间态算出的位置和大小都是错的
        this._scheduleBrowserPipShow();
    }

    /**
     * 收起动画结束后重新显示画中画浮窗。
     * 过渡事件不可靠（元素不可见、宽度未发生变化时不会触发），因此按动画时长兜底。
     */
    _scheduleBrowserPipShow() {
        this._cancelBrowserPipShowTimer();
        this._browserPipShowTimer = setTimeout(() => {
            this._browserPipShowTimer = null;
            // 动画期间又被展开：保持展开态，不弹浮窗
            if (this._rightSidebarExpanded) return;
            this._showBrowserPipIfNeeded();
        }, BROWSER_PIP_SHOW_FALLBACK_MS);
    }

    _cancelBrowserPipShowTimer() {
        if (this._browserPipShowTimer !== null) {
            clearTimeout(this._browserPipShowTimer);
            this._browserPipShowTimer = null;
        }
    }

    _autoSwitchTabIfEmpty(_sidebar) {
        // Tab visibility is now managed dynamically inside TaskArtifacts
    }

    /**
     * 初始化浏览器画中画浮窗。在 init() 渲染完成后调用。
     */
    _initBrowserPip() {
        // 浮窗挂在内容行上：默认位置要落到输入框上方，挂在聊天滚动区会被其 overflow:hidden 裁掉底部
        const contentRow = this.querySelector(`#task-${this.task_id}-content-row`);
        const host = contentRow || this.querySelector('#taskview-chat-history')?.parentElement;
        if (!host) return;

        this._browserPip = new BrowserPip(host, {
            onRestore: () => {
                if (this._browserPip) this._browserPip.hide();
                const sidebar = this._getRightSidebarEl();
                if (sidebar && typeof sidebar.forceBrowserActive === 'function') {
                    sidebar.forceBrowserActive();
                }
                this._forceExpandRightSidebar();
                this._updateSidebarToggleIcon(true);
            },
            getAnchorRect: () => {
                const input = this.querySelector(`#task-${this.task_id}-input`);
                const box = input?.querySelector('#agent-input-container') || input;
                if (!box) return null;
                const rect = box.getBoundingClientRect();
                return { top: rect.top, right: rect.right, width: rect.width };
            },
            capturePage: async () => {
                const sidebar = this._getRightSidebarEl();
                if (!sidebar || typeof sidebar.browserCapturePage !== 'function') return null;
                return sidebar.browserCapturePage();
            },
            getTabCount: () => {
                const sidebar = this._getRightSidebarEl();
                if (!sidebar || typeof sidebar.browserGetTabCount !== 'function') return 0;
                return sidebar.browserGetTabCount();
            },
            getActiveTabTitle: () => {
                const sidebar = this._getRightSidebarEl();
                if (!sidebar || typeof sidebar.browserGetActiveTabTitle !== 'function') return '';
                return sidebar.browserGetActiveTabTitle();
            },
            getActiveTabUrl: () => {
                const sidebar = this._getRightSidebarEl();
                if (!sidebar || typeof sidebar.browserGetActiveTabUrl !== 'function') return '';
                return sidebar.browserGetActiveTabUrl();
            },
            // 浮窗可见时固定 webview 视口为 16:9（避免窄高容器把截图拉长），隐藏时恢复自适应
            onVisibilityChanged: (visible) => {
                const sidebar = this._getRightSidebarEl();
                if (sidebar && typeof sidebar.browserSetViewportFixed === 'function') {
                    sidebar.browserSetViewportFixed(visible);
                }
            }
        });
    }

    /**
     * 若侧边栏已收起、浏览器确有可展示的内容（非空白标签页）且浮窗未被手动关闭，则显示画中画浮窗。
     * 只剩 about:blank 标签页时（等同于没有标签页）不弹浮窗；已显示的浮窗也随之收起，
     * 避免浮窗只显示一个空白占位。
     */
    _showBrowserPipIfNeeded() {
        const sidebar = this._getRightSidebarEl();
        const hasContent = !!sidebar && typeof sidebar.hasBrowserContent === 'function' && sidebar.hasBrowserContent();
        if (!hasContent) {
            if (this._browserPip) {
                this._browserPip.hide();
            }
            return;
        }

        if (!this._browserPip) {
            this._initBrowserPip();
        }
        if (this._browserPip && !this._browserPip.isClosed()) {
            this._browserPip.show();
        }
    }

    /**
     * 启动浏览器空闲销毁倒计时。任务结束后调用，
     * 5 分钟内无新请求则销毁浏览器实例释放内存。
     */
    _startBrowserIdleTimer() {
        this._cancelBrowserIdleTimer();
        const sidebar = this._getRightSidebarEl();
        if (!sidebar || typeof sidebar.isBrowserVisible !== 'function' || !sidebar.isBrowserVisible()) return;
        this._browserIdleTimer = setTimeout(() => {
            this._browserIdleTimer = null;
            // 计时器可能来自上一轮任务。回调执行时必须重新确认当前状态，
            // 避免 reload 先观察到 running、后续同状态通知被短路时误销毁浏览器。
            if (this.task_status === 'running') return;
            const el = this._getRightSidebarEl();
            if (el && typeof el.isBrowserPresentedToUser === 'function' && el.isBrowserPresentedToUser()) {
                this._startBrowserIdleTimer();
                return;
            }
            if (el && typeof el.recycleBrowser === 'function') {
                el.recycleBrowser();
            } else if (el && typeof el.destroyBrowser === 'function') {
                el.destroyBrowser();
            }
            if (this._browserPip) {
                this._browserPip.destroy();
                this._browserPip = null;
            }
        }, BROWSER_IDLE_TIMEOUT_MS);
    }

    _cancelBrowserIdleTimer() {
        if (this._browserIdleTimer !== null) {
            clearTimeout(this._browserIdleTimer);
            this._browserIdleTimer = null;
        }
    }

    /**
     * 确保右侧边栏处于展开状态。若原本未展开则展开它。
     * 当侧边栏已收起且浏览器正在被使用（画中画模式），
     * 不强制展开侧边栏，而是尝试显示画中画。
     * 注意：即使画中画被用户关闭，也不阻塞调用（浏览器工具仍可在后台工作）。
     */
    _ensureRightSidebarOpen() {
        if (!this._rightSidebarExpanded) {
            const sidebar = this._getRightSidebarEl();
            // 只有空白标签页时等同于浏览器还没用起来：应展开侧边栏展示即将到来的内容，
            // 而不是留在折叠状态里靠画中画显示一个空白页。
            const browserInUse =
                sidebar && typeof sidebar.hasBrowserContent === 'function' && sidebar.hasBrowserContent();
            if (browserInUse) {
                // 浏览器已激活且侧边栏收起，尝试显示画中画（用户已关闭则不弹出）
                // 不展开侧边栏，让浏览器工具在后台继续运行
                this._showBrowserPipIfNeeded();
                // 延迟刷新截图，等待浏览器操作渲染完成
                if (this._browserPip && this._browserPip.isVisible()) {
                    setTimeout(() => this._browserPip?.triggerCapture(), 600);
                }
                return;
            }
        }

        const rightSidebar = this.querySelector(`#task-${this.task_id}-artifacts`);
        const resizer = this.querySelector(`#task-${this.task_id}-resizer`);
        if (!rightSidebar) return;
        if (!this._isRightSidebarHidden(rightSidebar)) return;

        this._expandRightSidebar(rightSidebar, resizer);
        this._updateSidebarToggleIcon(true);
    }

    /**
     * 强制展开右侧边栏（不受画中画状态影响）。
     * 仅用于用户主动点击恢复按钮等场景。
     */
    _forceExpandRightSidebar() {
        const rightSidebar = this.querySelector(`#task-${this.task_id}-artifacts`);
        const resizer = this.querySelector(`#task-${this.task_id}-resizer`);
        if (!rightSidebar) return;
        if (!this._isRightSidebarHidden(rightSidebar)) return;

        this._expandRightSidebar(rightSidebar, resizer);
        this._updateSidebarToggleIcon(true);
    }

    /**
     * 处理聊天区域中 [data-open-editor] 元素的点击事件。
     * 已分屏的 Office 文档在原分屏区域切换，其他文件在工作空间编辑器打开。
     */
    _handleEditorOpenClick(e) {
        const target = e.target.closest('[data-open-editor]');
        if (!target) return;
        e.preventDefault();
        e.stopPropagation();
        const filePath = normalizeMessageFilePath(target.dataset.openEditor || '');
        if (!filePath) return;
        const lineAttr = target.dataset.editorLine;
        const line = lineAttr ? parseInt(lineAttr, 10) : undefined;
        const validLine = line === undefined || Number.isFinite(line) ? line : undefined;

        const sidebar = this._getFileTargetSidebar(filePath);
        if (!sidebar) return;
        // md/markdown 文件默认以渲染预览模式打开，可通过预览头部按钮切换回编辑器
        const fileExt = filePath.split('.').pop()?.toLowerCase();
        if ((fileExt === 'md' || fileExt === 'markdown') && typeof sidebar.openFilePreview === 'function') {
            sidebar.openFilePreview(filePath);
            return;
        }
        if (typeof sidebar.openFileInEditor === 'function') {
            sidebar.openFileInEditor(filePath, validLine);
        }
    }

    /**
     * 处理聊天区域中 [data-open-file] 元素的点击事件。
     * 使用系统默认应用打开文件。
     */
    _handleOpenFileClick(e) {
        // 排除文件卡片菜单按钮的点击
        if (e.target.closest('.od-file-card-menu')) return;
        const target = e.target.closest('[data-open-file]');
        if (!target) return;
        e.preventDefault();
        e.stopPropagation();
        const filePath = target.dataset.openFile;
        if (!filePath) return;
        window.fsAPI?.openPath?.(normalizeMessageFilePath(filePath));
    }

    async _handleSkillPillClick(e) {
        const target = e.target.closest('[data-skill-bundle][data-skill-name]');
        if (!target) return;
        e.preventDefault();
        e.stopPropagation();
        const { skillBundle, skillName } = target.dataset;
        if (!skillBundle || !skillName || !window.applicationRegistryAPI?.callMainWorld) return;

        let detail;
        try {
            detail = await window.applicationRegistryAPI.callMainWorld(
                'skillmgr',
                'getSkillDetailForReference',
                skillBundle,
                skillName
            );
        } catch (error) {
            console.warn('Failed to load skill detail:', error);
            return;
        }
        if (!detail) return;

        this.querySelector('#taskview-skill-detail')?.remove();
        const card = document.createElement('skill-detail-card');
        card.id = 'taskview-skill-detail';
        card.dataset.theme = document.documentElement.dataset.theme || 'light';
        const description =
            skillBundle === 'skillmgr' && detail.directory && detail.name !== 'find-skills'
                ? detail.description
                : getBuiltinSkillDescription(
                      skillBundle,
                      detail.name || skillName,
                      detail.description,
                      skillDescriptionT
                  );
        card.model = {
            id: detail.id,
            name: detail.name || skillName,
            closeLabel: taskViewT('renderer.taskview.skillTag.close'),
            description,
            descriptionLabel: taskViewT('renderer.taskview.skillTag.description'),
            bodyHtml: detail.body ? renderSafeMarkdown(detail.body) : undefined,
            bodyLabel: taskViewT('renderer.taskview.skillTag.content'),
            metadata: [
                { label: taskViewT('renderer.taskview.skillTag.bundle'), value: skillBundle },
                ...(detail.directory
                    ? [{ label: taskViewT('renderer.taskview.skillTag.directory'), value: detail.directory }]
                    : [])
            ],
            metadataLabel: taskViewT('renderer.taskview.skillTag.metadata'),
            actions: [{ id: 'close', label: taskViewT('renderer.taskview.skillTag.close') }]
        };
        card.addEventListener('skill-detail-action', () => card.remove());
        this.appendChild(card);
    }

    /**
     * 处理聊天区域中 [data-open-preview] 元素的点击事件。
     * 已分屏的 Office 文档在原分屏区域切换，其他文件在工作空间预览。
     */
    _handlePreviewOpenClick(e) {
        const target = e.target.closest('[data-open-preview]');
        if (!target) return;
        // 排除 FileMessagePart 卡片的三点菜单按钮，避免与 _handleFileCardMenuClick 冲突
        if (e.target.closest('.od-file-card-menu')) return;
        e.preventDefault();
        e.stopPropagation();
        const filePath = target.dataset.openPreview;
        if (!filePath) return;

        const lineAttr = target.dataset.previewLine;
        const line = lineAttr ? parseInt(lineAttr, 10) : undefined;
        const validLine = line !== undefined && Number.isFinite(line) && line > 0 ? line : undefined;

        this.openFileInSidebar(filePath, validLine);
    }

    /**
     * 处理 file-pill、FileMessagePart 卡片以及工具卡片中的网页文件路径的右键菜单事件。
     * 三者共用同一份菜单内容（预览 / 复制路径 / 默认打开 / 在文件夹显示），保证一致性。
     */
    _handleFilePillContextMenu(e) {
        const target = e.target.closest(
            '.od-file-pill[data-open-preview], .od-file-card[data-open-preview], [data-file-context-path]'
        );
        if (!target) return;
        e.preventDefault();
        e.stopPropagation();
        // 工具卡片（如写入网页文件的单行工具）用 data-file-context-path 承载路径
        const filePath = target.dataset.openPreview || target.dataset.fileContextPath;
        if (!filePath) return;
        this._openFileContextMenu(filePath, e.clientX, e.clientY);
    }

    /**
     * 处理 FileMessagePart 卡片右上角三点按钮的点击，复用与 file-pill 一致的右键菜单。
     */
    _handleFileCardMenuClick(e) {
        const btn = e.target.closest('.od-file-card-menu');
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        const card = btn.closest('.od-file-card[data-open-preview]');
        if (!card) return;
        const filePath = card.dataset.openPreview;
        if (!filePath) return;
        const rect = btn.getBoundingClientRect();
        // 菜单贴近按钮下方弹出
        this._openFileContextMenu(filePath, rect.left, rect.bottom);
    }

    /**
     * 弹出文件操作右键菜单（file-pill 与 FileMessagePart 卡片共用）。
     * @param {string} filePath 文件绝对路径
     * @param {number} x 菜单左上角 x 坐标
     * @param {number} y 菜单左上角 y 坐标
     */
    _openFileContextMenu(filePath, x, y) {
        this._dismissFilePillContextMenu();
        // 历史消息的 rendered HTML 可能仍存有 "/C:/..." 形式的路径，菜单全部动作统一使用规范化路径
        filePath = normalizeMessageFilePath(filePath);

        const dark =
            this.dataset.theme === 'dark' ||
            document.documentElement.dataset.theme === 'dark' ||
            document.body.dataset.theme === 'dark';
        const menu = document.createElement('div');
        menu.id = 'od-file-pill-ctx';
        menu.className = 'ctx-menu' + (dark ? ' ctx-menu-dark' : '');
        menu.style.minWidth = '180px';
        menu.style.left = `${x}px`;
        menu.style.top = `${y}px`;

        const items = [
            { action: 'preview', icon: FILE_TAG_PREVIEW_SVG, label: taskViewT('renderer.taskview.fileTag.preview') },
            { action: 'copy-path', icon: COPY_ICON_SVG, label: taskViewT('renderer.taskview.fileTag.copyPath') },
            {
                action: 'open-default',
                icon: FILE_TAG_OPEN_DEFAULT_SVG,
                label: taskViewT('renderer.taskview.fileTag.openDefault')
            },
            { action: 'reveal', icon: FILE_TAG_REVEAL_SVG, label: taskViewT('renderer.taskview.fileTag.reveal') }
        ];

        menu.innerHTML = items
            .map(
                (item) =>
                    `<button class="ctx-item" data-action="${item.action}">` +
                    `<span class="ctx-icon-sm">${item.icon}</span>` +
                    `<span class="ctx-label">${item.label}</span></button>`
            )
            .join('');

        document.body.appendChild(menu);

        requestAnimationFrame(() => {
            const margin = 8;
            const rect = menu.getBoundingClientRect();
            if (rect.right > window.innerWidth - margin) {
                menu.style.left = `${window.innerWidth - rect.width - margin}px`;
            }
            if (rect.bottom > window.innerHeight - margin) {
                menu.style.top = `${window.innerHeight - rect.height - margin}px`;
            }
        });

        menu.querySelector('[data-action="preview"]').addEventListener('click', () => {
            this._dismissFilePillContextMenu();
            const sidebar = this._getFileTargetSidebar(filePath);
            if (sidebar && typeof sidebar.openFilePreview === 'function') {
                sidebar.openFilePreview(filePath);
            }
        });

        menu.querySelector('[data-action="copy-path"]').addEventListener('click', () => {
            this._dismissFilePillContextMenu();
            navigator.clipboard.writeText(filePath).catch(() => {});
        });

        menu.querySelector('[data-action="open-default"]').addEventListener('click', () => {
            this._dismissFilePillContextMenu();
            window.fsAPI?.openPath?.(filePath);
        });

        menu.querySelector('[data-action="reveal"]').addEventListener('click', () => {
            this._dismissFilePillContextMenu();
            window.fsAPI?.showItemInFolder?.(filePath);
        });

        this._filePillCtxDismissHandler = (ev) => {
            if (!menu.contains(ev.target)) {
                this._dismissFilePillContextMenu();
            }
        };
        document.addEventListener('mousedown', this._filePillCtxDismissHandler);
    }

    _dismissFilePillContextMenu() {
        document.getElementById('od-file-pill-ctx')?.remove();
        if (this._filePillCtxDismissHandler) {
            document.removeEventListener('mousedown', this._filePillCtxDismissHandler);
            this._filePillCtxDismissHandler = null;
        }
    }

    /**
     * 处理消息中 HTTP(S) 链接的右键菜单事件。
     */
    _handleLinkContextMenu(e) {
        const anchor = e.target.closest('a[href]');
        if (!anchor) return;
        const url = getSafeWebUrl(anchor.getAttribute('href'));
        if (!url) return;
        e.preventDefault();
        e.stopPropagation();
        this._openLinkContextMenu(url, e.clientX, e.clientY);
    }

    _openLinkContextMenu(url, x, y) {
        this._dismissLinkContextMenu();

        const items = createWebLinkContextMenuItems(
            url,
            {
                copyLink: taskViewT('renderer.taskview.linkTag.copyLink'),
                openExternal: taskViewT('renderer.taskview.linkTag.openExternal'),
                openInBrowser: taskViewT('renderer.taskview.linkTag.openInBrowser')
            },
            {
                copyLink: (linkUrl) => navigator.clipboard.writeText(linkUrl).catch(() => {}),
                openExternal: (linkUrl) => window.open(linkUrl, '_blank'),
                openInBrowser: (linkUrl) => this.openUrlInSidebar(linkUrl)
            }
        );
        if (items.length === 0) return;

        const dark =
            this.dataset.theme === 'dark' ||
            document.documentElement.dataset.theme === 'dark' ||
            document.body.dataset.theme === 'dark';
        const menu = document.createElement('div');
        menu.id = 'od-link-ctx';
        menu.className = 'ctx-menu' + (dark ? ' ctx-menu-dark' : '');
        menu.style.minWidth = '180px';
        menu.style.left = `${x}px`;
        menu.style.top = `${y}px`;

        const icons = {
            'copy-link': COPY_ICON_SVG,
            'open-external': FILE_TAG_OPEN_DEFAULT_SVG,
            'open-browser': FILE_TAG_PREVIEW_SVG
        };
        menu.innerHTML = items
            .map(
                (item) =>
                    `<button class="ctx-item" data-action="${item.action}">` +
                    `<span class="ctx-icon-sm">${icons[item.action]}</span>` +
                    `<span class="ctx-label">${escapeHtml(item.label)}</span></button>`
            )
            .join('');

        document.body.appendChild(menu);

        requestAnimationFrame(() => {
            const margin = 8;
            const rect = menu.getBoundingClientRect();
            if (rect.right > window.innerWidth - margin) {
                menu.style.left = `${window.innerWidth - rect.width - margin}px`;
            }
            if (rect.bottom > window.innerHeight - margin) {
                menu.style.top = `${window.innerHeight - rect.height - margin}px`;
            }
        });

        for (const item of items) {
            menu.querySelector(`[data-action="${item.action}"]`)?.addEventListener('click', () => {
                this._dismissLinkContextMenu();
                item.run();
            });
        }

        this._linkCtxDismissHandler = (event) => {
            if (!menu.contains(event.target)) this._dismissLinkContextMenu();
        };
        document.addEventListener('mousedown', this._linkCtxDismissHandler);
    }

    _dismissLinkContextMenu() {
        document.getElementById('od-link-ctx')?.remove();
        if (this._linkCtxDismissHandler) {
            document.removeEventListener('mousedown', this._linkCtxDismissHandler);
            this._linkCtxDismissHandler = null;
        }
    }

    _rerenderAssistantOutputsForModeChange() {
        const historyContainer = this.getHistoryContainer();
        const previousScrollTop = historyContainer?.scrollTop ?? 0;
        const wasAtBottom = historyContainer
            ? historyContainer.scrollHeight - historyContainer.scrollTop - historyContainer.clientHeight <= 24
            : false;

        const messageContents = Array.from(this.querySelectorAll('[id^="message-content-"]'));
        for (const messageContent of messageContents) {
            const messageId = messageContent.id.slice('message-content-'.length);
            const parts = this._assistantPartsByMessage.get(messageId);
            const renderState = this._assistantRenderStateByMessage.get(messageId);
            if (!Array.isArray(parts) || !renderState) continue;

            const disclosureState = this._collectDisclosureState(messageId, messageContent);
            const outputHtml = this._renderAssistantOutputHtml(parts, {
                isRunning: renderState.isRunning,
                messageId,
                disclosureState,
                stampItemKeys: true,
                turnDurationMs: renderState.turnDurationMs
            });
            if (messageContent.innerHTML !== outputHtml) {
                // morph 可能替换或移除活跃思考块：先收尾旧计时器，避免游离节点每秒空转
                messageContent
                    .querySelectorAll('.reasoning-block-od.reasoning-active')
                    .forEach((el) => TaskView.finalizeReasoningBlock(el));
                TaskView.morphDomChildren(messageContent, outputHtml);
            }
            // 模式切换整体重排了 item 结构，旧的增量计划不再可用
            this._assistantOutputPlanByMessage.delete(messageId);
            enhanceCodeBlocks(messageContent);
            enhanceToolPreviewCards(messageContent);
            renderMermaidBlocks(messageContent);
            this._syncReasoningTimers(messageContent);
            this._syncTurnFilesCards(messageContent);
        }

        if (historyContainer) {
            historyContainer.scrollTop = wasAtBottom ? historyContainer.scrollHeight : previousScrollTop;
        }
    }

    async _refreshLocalizedToolCards(locale) {
        const taskId = this.task_id;
        const parts = new Set(this._historyMessages.flatMap((message) => message.content ?? []));
        for (const visible of this._assistantPartsByMessage.values()) {
            for (const part of visible) parts.add(part);
        }
        const previousHtml = new Map();
        for (const part of parts) {
            if (part.type === 'tool_call' && part.toolcalls?.length) previousHtml.set(part, part.rendered);
        }
        const snapshot = await window.taskManagerAPI.getFullTask(taskId);
        if (!this.isConnected || this.task_id !== taskId || taskViewLocale !== locale) return;

        // A running call has no frozen HTML of its own. The batch contains its rendered card.
        const batches = new Map();
        for (const message of snapshot.chat_context?.messages ?? []) {
            for (const part of message.content ?? []) {
                if (part.type === 'tool_call' && part.toolcalls?.[0]?.id) {
                    batches.set(part.toolcalls[0].id, part);
                }
            }
        }
        for (const [part, before] of previousHtml) {
            const batch = batches.get(part.toolcalls[0]?.id);
            if (!batch || batch.toolcalls.length !== part.toolcalls.length) continue;
            if (
                !part.toolcalls.every(
                    (call, i) => call.id === batch.toolcalls[i].id && call.status === batch.toolcalls[i].status
                )
            )
                continue;
            for (const [i, call] of part.toolcalls.entries()) {
                call.display_name = batch.toolcalls[i].display_name;
            }
            // Keep newer streaming output that arrived while the snapshot was being rendered.
            if (part.rendered !== before) continue;
            part.toolcalls.forEach((call, i) => {
                if (typeof batch.toolcalls[i].rendered === 'string') call.rendered = batch.toolcalls[i].rendered;
            });
            if (typeof batch.rendered === 'string') part.rendered = batch.rendered;
            else if (batch.toolcalls.every((call) => typeof call.rendered === 'string')) {
                part.rendered = batch.toolcalls.map((call) => call.rendered).join('');
            }
        }
        this._rerenderAssistantOutputsForModeChange();
    }

    _handleGuiDisplaySettingsChanged() {
        if (!this.isConnected || !this.task_id) return;
        this._rerenderAssistantOutputsForModeChange();
    }

    _handleProcessToggleClick(e) {
        if (e.target.closest('[data-open-preview]')) return;
        const completedToggle = e.target.closest('[data-completed-process-toggle]');
        if (completedToggle) {
            e.preventDefault();
            e.stopPropagation();
            const process = completedToggle.closest('.od-completed-process');
            if (!process) return;
            const expanded = completedToggle.getAttribute('aria-expanded') !== 'true';
            completedToggle.setAttribute('aria-expanded', String(expanded));
            process.classList.toggle('is-expanded', expanded);
            const detail = Array.from(process.children).find((child) =>
                child.classList.contains('od-completed-process-detail')
            );
            detail?.classList.toggle('is-open', expanded);
            return;
        }
        const runningToggle = e.target.closest('[data-running-output-toggle]');
        if (runningToggle) {
            e.preventDefault();
            e.stopPropagation();
            const messageId = runningToggle.dataset.messageId;
            const messageContent = messageId ? this.querySelector(`#message-content-${messageId}`) : null;
            if (!messageId || !messageContent) return;
            const expanded = runningToggle.getAttribute('aria-expanded') !== 'true';
            this._assistantRunningDetails.set(messageId, expanded);
            const parts = this._assistantPartsByMessage.get(messageId) || [];
            const disclosureState = this._collectDisclosureState(messageId, messageContent);
            const outputHtml = this._renderAssistantOutputHtml(parts, {
                isRunning: true,
                messageId,
                disclosureState,
                showRunningDetails: expanded,
                stampItemKeys: true
            });
            if (messageContent.innerHTML !== outputHtml) {
                // morph 可能替换或移除活跃思考块：先收尾旧计时器，避免游离节点每秒空转
                messageContent
                    .querySelectorAll('.reasoning-block-od.reasoning-active')
                    .forEach((el) => TaskView.finalizeReasoningBlock(el));
                TaskView.morphDomChildren(messageContent, outputHtml);
            }
            // 展开执行详情会换成 od-running-process-detail 结构，旧增量计划失效
            this._assistantOutputPlanByMessage.delete(messageId);
            enhanceCodeBlocks(messageContent);
            enhanceToolPreviewCards(messageContent);
            renderMermaidBlocks(messageContent, { defer: true });
            this._syncReasoningTimers(messageContent);
            return;
        }
        const processToggle = e.target.closest('[data-process-toggle]');
        if (processToggle) {
            e.preventDefault();
            e.stopPropagation();
            const process = processToggle.closest('.od-process-segment');
            if (!process) return;
            const expanded = processToggle.getAttribute('aria-expanded') !== 'true';
            processToggle.setAttribute('aria-expanded', String(expanded));
            process.classList.toggle('is-expanded', expanded);
            const detail = Array.from(process.children).find((child) => child.classList.contains('od-process-detail'));
            detail?.classList.toggle('is-open', expanded);
            return;
        }
    }

    /**
     * 处理已完成 reasoning 块的 header 点击事件，展开/收起完整思考内容。
     */
    _handleReasoningToggleClick(e) {
        const header = e.target.closest('.reasoning-block-od.reasoning-completed .reasoning-header');
        if (!header) return;
        e.preventDefault();
        e.stopPropagation();
        const wrapper = header.closest('.reasoning-block-od');
        if (!wrapper) return;

        // Bubble mode: toggle pin state
        const bubble = wrapper.querySelector('.reasoning-bubble');
        if (bubble) {
            const isPinned = wrapper.classList.toggle('reasoning-bubble-pinned');
            if (isPinned) {
                bubble.classList.remove('reasoning-bubble-hidden');
                wrapper.classList.add('reasoning-content-visible');
            } else {
                bubble.classList.add('reasoning-bubble-hidden');
                wrapper.classList.remove('reasoning-content-visible');
            }
            return;
        }

        // Inline mode: toggle expanded class
        const isExpanded = wrapper.classList.toggle('reasoning-expanded');
        wrapper.classList.toggle('reasoning-content-visible', isExpanded);
    }

    /** Bubble mode: show bubble on header hover (unless pinned) */
    _handleReasoningHoverEnter(e) {
        const header = e.target.closest('.reasoning-block-od.reasoning-completed .reasoning-header');
        if (!header) return;
        const wrapper = header.closest('.reasoning-block-od');
        if (!wrapper || wrapper.classList.contains('reasoning-bubble-pinned')) return;
        const bubble = wrapper.querySelector('.reasoning-bubble');
        if (bubble) {
            bubble.classList.remove('reasoning-bubble-hidden');
            wrapper.classList.add('reasoning-content-visible');
        }
    }

    /** Bubble mode: hide bubble on leave (unless pinned). Only reacts when leaving header or bubble, not internal element transitions. */
    _handleReasoningHoverLeave(e) {
        const isFromHeader = e.target.closest('.reasoning-block-od.reasoning-completed .reasoning-header');
        const isFromBubble = e.target.closest('.reasoning-bubble');
        if (!isFromHeader && !isFromBubble) return;
        const wrapper = e.target.closest('.reasoning-block-od.reasoning-completed');
        if (!wrapper || wrapper.classList.contains('reasoning-bubble-pinned')) return;
        const bubble = wrapper.querySelector('.reasoning-bubble');
        if (bubble && !wrapper.matches(':hover')) {
            bubble.classList.add('reasoning-bubble-hidden');
            wrapper.classList.remove('reasoning-content-visible');
        }
    }

    _getRightSidebarEl() {
        return this.querySelector(`#task-${this.task_id}-artifacts`);
    }

    _getFileTargetSidebar(filePath) {
        const sidebar = this._getRightSidebarEl();
        if (!sidebar && this.fileTarget) return this.fileTarget;
        if (!sidebar?.shouldOpenInOfficeSplit?.(filePath)) this._forceExpandRightSidebar();
        return sidebar;
    }

    /**
     * 公开方法：在当前任务的右侧工作空间中打开文件。
     */
    async openFileInSidebar(filePath, line, onSwitchBlocked) {
        // 渲染阶段不校验文件存在性（允许路径样式文本的误报 pill），
        // 点击时在此处统一校验：不存在则弹模态提示，不再进入预览流程。
        // 历史消息的 rendered HTML 可能仍存有 "/C:/..." 或 "/c/..."（Git Bash）形式的路径，入口统一规范化。
        filePath = normalizeMessageFilePath(filePath);
        try {
            const exists = await window.fsAPI?.fileExists?.(filePath);
            if (exists === false) {
                this._showFileMissingModal(filePath);
                return;
            }
        } catch {
            // 存在性校验失败时不阻塞打开，由后续打开流程自行处理
        }
        const sidebar = this._getFileTargetSidebar(filePath);
        if (sidebar && typeof sidebar.openFilePreview === 'function') {
            sidebar.openFilePreview(filePath, line, onSwitchBlocked);
        }
    }

    /**
     * 文件不存在时的模态提示弹窗（简单展示类：遮罩点击可关闭）。
     */
    _showFileMissingModal(filePath) {
        document.getElementById('od-file-missing-modal')?.remove();
        const dark =
            this.dataset.theme === 'dark' ||
            document.documentElement.dataset.theme === 'dark' ||
            document.body.dataset.theme === 'dark';

        const overlay = document.createElement('div');
        ensureOverlayStyles();
        overlay.id = 'od-file-missing-modal';
        overlay.className = 'od-overlay fixed inset-0 z-[9999] flex items-center justify-center';
        overlay.innerHTML = `
            <div class="${dark ? 'bg-[#26262a] text-gray-100 ring-white/10' : 'bg-white text-gray-800 ring-black/10'} max-w-[460px] w-[88%] rounded-2xl p-5 shadow-2xl ring-1 flex flex-col gap-3">
                <div class="flex items-center gap-2">
                    <span class="text-red-500 flex-shrink-0">
                        <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>
                    </span>
                    <span class="font-semibold text-sm">${escapeHtml(taskViewT('renderer.taskview.file.missing.title'))}</span>
                </div>
                <div class="text-xs leading-relaxed ${dark ? 'text-gray-400' : 'text-gray-500'}">${escapeHtml(taskViewT('renderer.taskview.file.missing.hint'))}</div>
                <div class="text-xs font-mono break-all rounded-lg px-3 py-2 ${dark ? 'bg-white/5 text-gray-300' : 'bg-gray-50 text-gray-600'}">${escapeHtml(filePath)}</div>
                <div class="flex justify-end">
                    <button type="button" class="od-file-missing-close text-xs font-medium rounded-lg px-3.5 py-1.5 ${dark ? 'bg-white/10 hover:bg-white/15 text-gray-200' : 'bg-gray-100 hover:bg-gray-200 text-gray-700'} transition-colors">
                        ${escapeHtml(taskViewT('renderer.taskview.file.missing.close'))}
                    </button>
                </div>
            </div>`;

        const close = () => overlay.remove();
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) close();
        });
        overlay.querySelector('.od-file-missing-close')?.addEventListener('click', close);
        document.body.appendChild(overlay);
    }

    /**
     * 公开方法：在侧边栏内置浏览器中打开外部链接。
     * 从 renderer 全局链接拦截器调用，自动展开侧边栏并切换到浏览器 tab。
     */
    openUrlInSidebar(url) {
        this._forceExpandRightSidebar();
        const sidebar = this._getRightSidebarEl();
        if (sidebar && typeof sidebar.browserAddTab === 'function') {
            if (typeof sidebar.forceBrowserActive === 'function') {
                sidebar.forceBrowserActive();
            }
            sidebar.browserAddTab(url);
        }
    }

    _getDeepActiveElement() {
        let activeElement = document.activeElement;
        while (activeElement?.shadowRoot?.activeElement) {
            activeElement = activeElement.shadowRoot.activeElement;
        }
        return activeElement;
    }

    _isRightSidebarEditableFocused() {
        const sidebar = this._getRightSidebarEl();
        if (!sidebar) return false;

        const activeElement = this._getDeepActiveElement();
        if (!(activeElement instanceof HTMLElement)) return false;

        const activeInSidebar =
            activeElement === sidebar ||
            sidebar.contains(activeElement) ||
            Boolean(sidebar.shadowRoot?.contains(activeElement));
        if (!activeInSidebar) return false;

        return activeElement.matches('textarea, input, select, [contenteditable="true"]');
    }

    /**
     * 将侧边栏移到屏幕外（保持渲染活跃），代替 display:none。
     * 保留原始宽度，让 webview 继续在合理尺寸下渲染。
     */
    _hideRightSidebarOffscreen(el) {
        el.style.display = '';
        el.style.position = 'absolute';
        // 保持元素在视口内（left: 0 而非 -9999px），防止 Chromium 因元素完全移出视口
        // 而暂停 webview guest compositor 的 BeginFrame 调度，导致截图命令永久挂起。
        // 使用 opacity: 0 + pointer-events: none + z-index: -1 确保不可见、不可交互。
        el.style.left = '0';
        el.style.top = '0';
        // 使用桌面标准宽度，使 webview 以正常桌面布局渲染（而非移动端窄布局），
        // 画中画截图可以显示完整宽度的页面内容
        el.style.width = '1280px';
        el.style.height = '800px';
        el.style.opacity = '0';
        el.style.pointerEvents = 'none';
        el.style.zIndex = '-1';
        el.dataset.offscreen = '1';
        el.setWorkspaceSidebarVisible?.(false);
        // 确保浏览器 tab 内容面板不被 display:none 隐藏，
        // 否则即使宿主元素在视口内，内部 webview 也会因 display:none 被暂停渲染
        if (typeof el.keepBrowserPanelRenderable === 'function') {
            el.keepBrowserPanelRenderable();
        }
    }

    /**
     * 将侧边栏从屏幕外恢复到正常位置。
     */
    _restoreRightSidebarFromOffscreen(el) {
        el.style.position = '';
        el.style.left = '';
        el.style.top = '';
        el.style.height = '';
        el.style.pointerEvents = '';
        el.style.zIndex = '';
        el.style.opacity = '';
        delete el.dataset.offscreen;
        el.setWorkspaceSidebarVisible?.(true);
        // 恢复浏览器面板的正常布局（清理 keepBrowserPanelRenderable 的临时样式）
        if (typeof el.restoreBrowserPanelLayout === 'function') {
            el.restoreBrowserPanelLayout();
        }
    }

    /**
     * 判断侧边栏是否处于隐藏状态（offscreen 或 display:none）。
     */
    _isRightSidebarHidden(el) {
        return el.style.display === 'none' || el.dataset.offscreen === '1';
    }

    /**
     * 刷新任务级待办。
     * @param {{autoExpand?: boolean}} opts autoExpand=true 时，若从无待办变为有待办则自动展开侧边栏
     */
    async _refreshTaskTodos(opts = {}) {
        if (!window.taskManagerAPI || !window.taskManagerAPI.getTaskTodos) return;
        try {
            const prevHasTodos = this._taskTodos.length > 0;
            const todos = await window.taskManagerAPI.getTaskTodos(this.task_id);
            this._taskTodos = Array.isArray(todos) ? todos : [];
            const revealedGoalSuggestion = this._syncArtifactsTaskTodos(this._taskTodos, {
                autoExpandForGoalSuggestion: opts.autoExpand
            });
            if (opts.autoExpand && !revealedGoalSuggestion && !prevHasTodos && this._taskTodos.length > 0) {
                this._ensureRightSidebarOpen();
            }
        } catch (err) {
            console.warn('refresh task todos failed', err);
        }
    }

    async _refreshGlobalTodos() {
        if (!window.applicationRegistryAPI || !window.applicationRegistryAPI.call) return;
        try {
            const todos = await window.applicationRegistryAPI.call('todomgr', 'listGlobalTodos', 'all');
            this._globalTodos = Array.isArray(todos) ? todos : [];
            const sidebar = this._getRightSidebarEl();
            if (sidebar && typeof sidebar.setGlobalTodos === 'function') {
                sidebar.setGlobalTodos(this._globalTodos);
            }
        } catch (err) {
            // 非致命错误，全局待办模块可能暂时不可用
            console.warn('refresh global todos failed', err);
        }
    }

    async _subscribeGlobalTodos() {
        if (this._globalTodosUnsubscribe) return;
        if (!window.applicationRegistryAPI || !window.applicationRegistryAPI.subscribeEvent) return;
        try {
            const unsubscribe = await window.applicationRegistryAPI.subscribeEvent(
                'todomgr',
                'globalTodosUpdated',
                (todos) => {
                    this._globalTodos = Array.isArray(todos) ? todos : [];
                    const sidebar = this._getRightSidebarEl();
                    if (sidebar && typeof sidebar.setGlobalTodos === 'function') {
                        sidebar.setGlobalTodos(this._globalTodos);
                    }
                }
            );
            if (typeof unsubscribe === 'function') {
                this._globalTodosUnsubscribe = unsubscribe;
            }
        } catch (err) {
            console.warn('subscribe global todos failed', err);
        }
    }

    /**
     * 订阅任务级待办更新事件。TodoWrite 工具每次写入后会派发 `taskTodosUpdated`，
     * 事件负载为 { taskId, todos }。只有 taskId 匹配当前任务才刷新面板。
     */
    async _subscribeTaskTodos() {
        if (this._taskTodosUnsubscribe) return;
        if (!window.applicationRegistryAPI || !window.applicationRegistryAPI.subscribeEvent) return;
        try {
            const unsubscribe = await window.applicationRegistryAPI.subscribeEvent(
                'todomgr',
                'taskTodosUpdated',
                (payload) => {
                    if (!payload || payload.taskId !== this.task_id) return;
                    const prevHasTodos = this._taskTodos.length > 0;
                    this._taskTodos = Array.isArray(payload.todos) ? payload.todos : [];
                    const revealedGoalSuggestion = this._syncArtifactsTaskTodos(this._taskTodos, {
                        autoExpandForGoalSuggestion: true,
                        source: 'live-update'
                    });
                    // 仅在从"无任务计划"变为"有任务计划"时自动展开右侧栏，
                    // 避免每次 TodoWrite 都强制展开，干扰用户手动折叠的偏好
                    if (!revealedGoalSuggestion && !prevHasTodos && this._taskTodos.length > 0) {
                        this._ensureRightSidebarOpen();
                    }
                }
            );
            if (typeof unsubscribe === 'function') {
                this._taskTodosUnsubscribe = unsubscribe;
            }
        } catch (err) {
            console.warn('subscribe task todos failed', err);
        }
    }

    /** 订阅浏览器应用事件，agent 工具调用时转发到对应任务的浏览器实例 */
    async _subscribeBrowserEvents() {
        if (!window.applicationRegistryAPI || !window.applicationRegistryAPI.subscribeEvent) return;
        // 重连场景先退订上一次订阅：直接重置数组会把上一批句柄丢掉，句柄从此没人持有
        this._unsubscribeBrowserEvents();
        this._browserEventUnsubscribes = [];

        const browserEvents = [
            { name: 'navigate', handler: (taskId, url) => this._handleBrowserEvent('browserNavigate', taskId, url) },
            { name: 'goBack', handler: (taskId) => this._handleBrowserEvent('browserGoBack', taskId) },
            { name: 'goForward', handler: (taskId) => this._handleBrowserEvent('browserGoForward', taskId) },
            { name: 'refresh', handler: (taskId) => this._handleBrowserEvent('browserRefresh', taskId) },
            {
                name: 'executeScript',
                handler: (taskId, script) => this._handleBrowserEvent('browserExecuteScript', taskId, script)
            }
        ];

        for (const evt of browserEvents) {
            try {
                const unsubscribe = await window.applicationRegistryAPI.subscribeEvent('browser', evt.name, (...args) =>
                    evt.handler(...args)
                );
                if (typeof unsubscribe === 'function') {
                    // 等待期间视图可能已断开（此时 disconnectedCallback 已经跑过，数组都被置空）：
                    // 句柄自己退掉，不要挂到一个已经清理完的视图上
                    if (!this.isConnected) {
                        unsubscribe();
                        continue;
                    }
                    this._browserEventUnsubscribes?.push(unsubscribe);
                }
            } catch (err) {
                console.warn(`subscribe browser event ${evt.name} failed`, err);
            }
        }
    }

    /** 只退订本视图自己的浏览器事件订阅 */
    _unsubscribeBrowserEvents() {
        if (!this._browserEventUnsubscribes) return;
        for (const unsubscribe of this._browserEventUnsubscribes) {
            try {
                unsubscribe();
            } catch {
                /* ignore */
            }
        }
        this._browserEventUnsubscribes = null;
    }

    /**
     * Subscribe to AgentGate attribution analysis status events.
     * When attribution starts, show a status indicator in the chat stream.
     * When attribution ends, remove the indicator.
     */
    _subscribeAttributionStatus() {
        if (!window.agentGateFloatingAPI) return;

        this._handleAttributionStart = (data) => {
            // Only handle events for the current task
            if (data?.taskId !== this.task_id) return;
            const historyContainer = this.getHistoryContainer();
            if (!historyContainer) return;

            // Don't add if already present
            if (historyContainer.querySelector('[data-attribution-status="active"]')) return;

            const placeholder = TaskView.createAttributionStatusHtml();
            const tempDiv = document.createElement('div');
            tempDiv.innerHTML = placeholder;
            const el = tempDiv.firstElementChild;
            if (el) {
                historyContainer.appendChild(el);
                historyContainer.scrollTop = historyContainer.scrollHeight;
            }

            // 兜底：主进程若因异常/事件丢失没发 attributionEnd，最多显示 90 秒后
            // 自动移除。主进程侧已有 try/finally + 60s LLM 超时，这里是最后一道
            // 保险（2026-11 鸿蒙实测：主进程漏发 end，界面「正在分析」挂了 5 分钟+）。
            this._clearAttributionFallbackTimer();
            this._attributionFallbackTimer = setTimeout(() => {
                this._attributionFallbackTimer = null;
                const container = this.getHistoryContainer();
                const statusEl = container?.querySelector('[data-attribution-status="active"]');
                if (statusEl) statusEl.remove();
            }, 90000);
        };

        this._handleAttributionEnd = (data) => {
            // Only handle events for the current task
            if (data?.taskId !== this.task_id) return;
            this._clearAttributionFallbackTimer();
            const historyContainer = this.getHistoryContainer();
            if (!historyContainer) return;

            const el = historyContainer.querySelector('[data-attribution-status="active"]');
            if (el) {
                el.remove();
            }
        };

        // 退订只移除本视图自己注册的 handler：同 renderer 中其他缓存的 task-view
        // 也订阅同一通道，不能用 removeAllListeners 波及其他任务（issue #116）。
        // 重连场景先退订上一次订阅，避免同通道堆叠 handler。
        this._unsubscribeAttributionStatus();
        this._attributionUnsubscribes = [
            window.agentGateFloatingAPI.onAttributionStart(this._handleAttributionStart),
            window.agentGateFloatingAPI.onAttributionEnd(this._handleAttributionEnd)
        ].filter((unsubscribe) => typeof unsubscribe === 'function');
    }

    /** 清理归因状态兜底定时器（end 事件 / 退订 / 重新订阅时调用） */
    _clearAttributionFallbackTimer() {
        if (this._attributionFallbackTimer) {
            clearTimeout(this._attributionFallbackTimer);
            this._attributionFallbackTimer = null;
        }
    }

    /** 只退订本视图自己的归因订阅，不影响同 renderer 中其他 task-view 的订阅 */
    _unsubscribeAttributionStatus() {
        this._clearAttributionFallbackTimer();
        if (!this._attributionUnsubscribes) return;
        for (const unsubscribe of this._attributionUnsubscribes) {
            try {
                unsubscribe();
            } catch {
                /* ignore */
            }
        }
        this._attributionUnsubscribes = null;
    }

    /** 处理浏览器事件，只处理当前任务的事件 */
    _handleBrowserEvent(method, taskId, ...args) {
        if (taskId !== this.task_id) return;
        const sidebar = this._getRightSidebarEl();
        if (!sidebar || typeof sidebar[method] !== 'function') return;
        const initialBrowserUse =
            typeof sidebar.consumeInitialBrowserAutoReveal === 'function'
                ? sidebar.consumeInitialBrowserAutoReveal()
                : false;
        const shouldAutoReveal = initialBrowserUse && !this._shouldSuppressIncrementalRender();
        sidebar._suppressBrowserAutoSwitch = !shouldAutoReveal;
        if (shouldAutoReveal) {
            this._ensureRightSidebarOpen();
            if (typeof sidebar.forceBrowserActive === 'function') {
                sidebar.forceBrowserActive();
            } else if (typeof sidebar.ensureBrowserReady === 'function') {
                sidebar.ensureBrowserReady(true);
            }
        } else {
            if (initialBrowserUse && typeof sidebar.markPendingBrowserAutoReveal === 'function') {
                // 后台/隐藏期间的首次 Browser Use：记录大屏预览状态，待用户切回任务时生效
                sidebar.markPendingBrowserAutoReveal();
            }
            if (typeof sidebar.ensureBrowserReady === 'function') {
                sidebar.ensureBrowserReady(false);
            }
            if (typeof sidebar.keepBrowserPanelRenderable === 'function') {
                sidebar.keepBrowserPanelRenderable();
            }
        }
        sidebar[method](...args);

        // 若侧边栏已展开则保持不变；若已收起，尝试显示画中画浮窗
        if (!this._rightSidebarExpanded && !this._shouldSuppressIncrementalRender()) {
            this._showBrowserPipIfNeeded();
            // 浏览器事件发生时立即刷新截图，而不是等待定时器
            if (this._browserPip && this._browserPip.isVisible()) {
                // 延迟 500ms 等待浏览器操作完成后再截图
                setTimeout(() => this._browserPip?.triggerCapture(), 500);
            }
        }
    }

    /** 同步当前任务侧边栏状态到 DOM（切换任务时调用） */
    syncRightSidebarState() {
        const rightSidebar = this.querySelector(`#task-${this.task_id}-artifacts`);
        const resizer = this.querySelector(`#task-${this.task_id}-resizer`);
        if (!rightSidebar) return;

        // 后台首次 Browser Use 记录的大屏预览状态：按任务维度延迟到切回任务时生效，
        // 不受上次离开时的折叠状态影响（_expandRightSidebar 内部会隐藏画中画）。
        const pendingBrowserReveal =
            typeof rightSidebar.applyPendingBrowserAutoReveal === 'function' &&
            rightSidebar.applyPendingBrowserAutoReveal();
        if (pendingBrowserReveal) {
            this._forceExpandRightSidebar();
            if (typeof rightSidebar.forceBrowserActive === 'function') {
                rightSidebar.forceBrowserActive();
            }
        } else if (this._rightSidebarExpanded) {
            // 直接落终态、没有过渡，残留的收尾与宽度冻结必须在这里释放
            this._clearSidebarTransitionHandler(rightSidebar);
            this._cancelSidebarTransitionFallback();
            this._releaseLayoutFrozenForSidebarTransition();
            this._restoreRightSidebarFromOffscreen(rightSidebar);
            rightSidebar.style.display = '';
            rightSidebar.style.width = this._workspaceFocusLayout.getTargetPanelWidth();
            rightSidebar.style.opacity = '';
            // 收尾被上面摘掉了，它本应负责清掉的过渡期样式必须在这里补齐：
            // 否则展开动画期间切回任务就会残留 overflow:hidden 与 280ms transition，
            // 之后任何改宽度（含用户拖 resizer）都会带上黏滞动画。
            rightSidebar.style.overflow = '';
            rightSidebar.style.transition = '';
            if (resizer) resizer.style.transition = '';
            if (resizer) resizer.style.display = '';
            this._autoSwitchTabIfEmpty(rightSidebar);
            // 侧边栏展开时隐藏画中画
            if (this._browserPip) this._browserPip.hide();
        } else {
            this._clearSidebarTransitionHandler(rightSidebar);
            this._cancelSidebarTransitionFallback();
            this._releaseLayoutFrozenForSidebarTransition();
            this._hideRightSidebarOffscreen(rightSidebar);
            if (resizer) resizer.style.display = 'none';
            // 侧边栏收起时，根据浏览器状态决定是否显示画中画
            this._showBrowserPipIfNeeded();
        }
        this._updateSidebarToggleIcon(this._rightSidebarExpanded);

        if (typeof rightSidebar.refreshWorkspace === 'function') {
            rightSidebar.refreshWorkspace(this._taskWorkspace);
        }
        if (typeof rightSidebar.restoreSelectedBrowser === 'function') {
            rightSidebar.restoreSelectedBrowser();
        }
    }

    _updateSidebarToggleIcon(isExpanded) {
        const btn = this.querySelector(`[id^="taskview-sidebar-toggle-btn"]`);
        if (!btn) return;
        btn.classList.toggle('toolbar-spread-btn-on', isExpanded);
    }

    _getTaskToolbarButtons() {
        return [
            {
                id: 'taskview-export-btn',
                iconSvg: EXPORT_OPEN_SVG,
                label: taskViewT('renderer.taskview.toolbar.export'),
                expandLabel: true,
                action: (event) => {
                    this._openExportMenu(event?.currentTarget);
                }
            },
            {
                id: 'taskview-sidebar-toggle-btn',
                iconSvg: SIDEBAR_TOGGLE_SVG,
                label: taskViewT('renderer.taskview.toolbar.panel'),
                expandLabel: true,
                action: () => {
                    this._toggleRightSidebar();
                }
            }
        ];
    }

    async _initToolbarWorkspace() {
        if (!this._toolbar || !window.workspaceAPI) return;
        try {
            const wsClickHandler = async () => {
                const selected = await showWorkspacePicker({
                    title: this._buildWorkspacePickerTitle(),
                    t: taskViewT
                });
                if (selected) {
                    await window.taskManagerAPI.updateTaskWorkspace(this.task_id, selected);
                    this._taskWorkspace = selected;
                    this._toolbar.setToolbarSubtitle(
                        formatHomePath(selected, getSystemHomePath()),
                        wsClickHandler,
                        taskViewT('workspace.taskLabel'),
                        selected
                    );
                    this._syncInputTaskWorkspace();
                    document.dispatchEvent(new CustomEvent('workspace-changed', { detail: { workspace: selected } }));
                }
            };
            // 从任务状态获取 workspace
            const workspacePath = this._taskWorkspace || (await window.workspaceAPI.getEffectiveWorkspace());
            this._toolbar.setToolbarSubtitle(
                formatHomePath(workspacePath, getSystemHomePath()),
                wsClickHandler,
                taskViewT('workspace.taskLabel'),
                workspacePath
            );
        } catch (error) {
            console.error('Failed to init toolbar workspace:', error);
        }
    }

    _buildWorkspacePickerTitle() {
        const taskName = this._taskName || '';
        const maxLen = 24;
        const displayName = taskName.length > maxLen ? taskName.substring(0, maxLen) + '...' : taskName;
        const key = taskName ? 'workspace.taskPickerTitleWithName' : 'workspace.taskPickerTitle';
        return taskViewT(key, { name: displayName });
    }

    async _pickWorkspace() {
        if (!this._toolbar || !window.taskManagerAPI) {
            console.warn('_pickWorkspace: toolbar or taskManagerAPI not available');
            return;
        }
        const selected = await showWorkspacePicker({
            title: this._buildWorkspacePickerTitle(),
            t: taskViewT
        });
        if (selected) {
            await window.taskManagerAPI.updateTaskWorkspace(this.task_id, selected);
            this._taskWorkspace = selected;
            this._toolbar.setToolbarSubtitle(
                formatHomePath(selected, getSystemHomePath()),
                () => {
                    void this._pickWorkspace();
                },
                taskViewT('workspace.taskLabel'),
                selected
            );
            this._syncInputTaskWorkspace();
            document.dispatchEvent(new CustomEvent('workspace-changed', { detail: { workspace: selected } }));
        }
    }

    /** 将任务工作空间同步给任务内输入框，使 @ 文件补全跟随任务工作空间 */
    _syncInputTaskWorkspace() {
        const input_widget = this.querySelector(`#task-${this.task_id}-input`);
        if (input_widget && typeof input_widget.setTaskWorkspace === 'function') {
            input_widget.setTaskWorkspace(this._taskWorkspace);
        }
    }

    /**
     * 用与 GUI 完全相同的渲染管线输出全量历史消息 HTML 分片，供导出使用。
     * DOM 中只渲染尾部窗口（虚拟化），这里必须显式覆盖全量消息；
     * 未锚定到具体消息的 goal evaluation 卡片与初始渲染保持一致地追加在末尾。
     * 返回分片数组而非单个巨串，避免超大任务的一次性字符串拼接开销。
     */
    _renderFullHistoryForExport() {
        const messages = this._historyMessages;
        let lastAssistantIdx = -1;
        for (let i = 0; i < messages.length; i++) {
            if (messages[i]?.role === 'assistant') lastAssistantIdx = i;
        }
        const runningAssistantIdx = this.task_status === 'running' ? lastAssistantIdx : -1;
        const htmlParts = [
            this._renderHistoryRangeToHtml(0, messages.length, {
                usageAssistantIdx: lastAssistantIdx,
                runningAssistantIdx
            })
        ];
        const unanchoredGoalEvaluationHtml = renderGoalEvaluationRecordsHtml(
            getUnanchoredGoalEvaluationRecords(this._historyGoalEvaluationRecords, messages),
            this.task_id,
            taskViewT
        );
        if (unanchoredGoalEvaluationHtml) {
            htmlParts.push(unanchoredGoalEvaluationHtml);
        }
        return htmlParts;
    }

    /**
     * 收集导出 header 所需的任务元数据（模型/起止时间/累计 token 消耗）。
     * getTaskInfo 失败时返回 null，header 相应降级为仅标题 + 导出时间。
     */
    async _buildExportHeaderInfo() {
        const formatDateTime = (value) => {
            if (!value) return null;
            const d = new Date(value);
            if (Number.isNaN(d.getTime())) return null;
            const pad = (n) => String(n).padStart(2, '0');
            return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
        };
        const exportedAt = taskViewT('renderer.taskview.export.meta.exportedAt', {
            time: formatDateTime(Date.now())
        });
        const labels = {
            model: taskViewT('renderer.taskview.export.meta.model'),
            startedAt: '',
            exportedAt,
            totalTokens: taskViewT('renderer.taskStatusWidget.totalTokens'),
            inputTokens: taskViewT('renderer.taskStatusWidget.inputTokens'),
            outputTokens: taskViewT('renderer.taskStatusWidget.outputTokens'),
            cacheHitRate: taskViewT('renderer.taskview.export.meta.cacheHitRate'),
            toggleToLight: taskViewT('renderer.sidebar.themeToggleToLight'),
            toggleToDark: taskViewT('renderer.sidebar.themeToggleToDark')
        };
        const header = {
            title: this._taskName || this.task_id || 'OpenDesk',
            exportedAt,
            labels
        };
        try {
            const info = await window.taskManagerAPI.getTaskInfo(this.task_id);
            if (info.model) header.model = info.model;
            const startedAt = formatDateTime(info.started_at || info.created_at);
            if (startedAt) {
                header.startedAt = startedAt;
                labels.startedAt = taskViewT('renderer.taskStatusWidget.startedAt', { time: startedAt });
            }
            const usage = info.usage_summary;
            if (usage && typeof usage.total_tokens === 'number') {
                header.usage = {
                    total: usage.total_tokens,
                    input: usage.input_tokens,
                    output: usage.output_tokens
                };
                // cache 命中/未命中拆分，口径对齐 local-telemetry：未命中 = 非缓存输入 + 缓存写入
                if (typeof usage.cache_read_input_tokens === 'number' && typeof usage.input_tokens === 'number') {
                    header.usage.cacheRead = usage.cache_read_input_tokens;
                    header.usage.cacheMiss =
                        usage.input_tokens +
                        (typeof usage.cache_creation_input_tokens === 'number' ? usage.cache_creation_input_tokens : 0);
                }
            }
        } catch (error) {
            console.warn('Failed to load task info for export header:', error);
        }
        try {
            const version = await window.settingAPI.getVersion();
            if (version) {
                header.generatedBy = taskViewT('renderer.taskview.export.meta.generatedBy', { version });
            }
        } catch (error) {
            console.warn('Failed to load app version for export header:', error);
        }
        return header;
    }

    /**
     * 弹出导出下拉菜单（锚定在工具栏导出按钮下方）。
     * 再次点击导出按钮时关闭菜单（mousedown 处理器忽略按钮自身区域的点击）。
     */
    _openExportMenu(anchorEl) {
        if (!anchorEl) return;
        if (document.getElementById('od-taskview-export-menu') || this._exportMenuDismissHandler) {
            this._dismissExportMenu();
            return;
        }

        const dark =
            this.dataset.theme === 'dark' ||
            document.documentElement.dataset.theme === 'dark' ||
            document.body.dataset.theme === 'dark';
        const menu = document.createElement('div');
        menu.id = 'od-taskview-export-menu';
        menu.className = 'ctx-menu' + (dark ? ' ctx-menu-dark' : '');
        menu.style.minWidth = '150px';

        const items = [
            { action: 'export-html', icon: EXPORT_WEBPAGE_SVG, label: taskViewT('renderer.taskview.export.menu.html') },
            { action: 'export-json', icon: EXPORT_JSON_SVG, label: taskViewT('renderer.taskview.export.menu.json') }
        ];
        menu.innerHTML = items
            .map(
                (item) =>
                    `<button class="ctx-item" data-action="${item.action}">` +
                    `<span class="ctx-icon-sm">${item.icon}</span>` +
                    `<span class="ctx-label">${item.label}</span></button>`
            )
            .join('');

        const rect = anchorEl.getBoundingClientRect();
        // 菜单与按钮右缘对齐，锚定在按钮下方；待真实尺寸渲染后在 rAF 中修正越界
        menu.style.left = `${Math.max(8, rect.right - 150)}px`;
        menu.style.top = `${rect.bottom + 6}px`;
        document.body.appendChild(menu);

        requestAnimationFrame(() => {
            const margin = 8;
            const menuRect = menu.getBoundingClientRect();
            const left = Math.max(
                margin,
                Math.min(rect.right - menuRect.width, window.innerWidth - menuRect.width - margin)
            );
            let top = rect.bottom + 6;
            if (top + menuRect.height > window.innerHeight - margin) {
                top = Math.max(margin, rect.top - menuRect.height - 6);
            }
            menu.style.left = `${left}px`;
            menu.style.top = `${top}px`;
        });

        menu.querySelector('[data-action="export-html"]').addEventListener('click', () => {
            this._dismissExportMenu();
            void this.exportTask();
        });
        menu.querySelector('[data-action="export-json"]').addEventListener('click', () => {
            this._dismissExportMenu();
            void this.exportTaskJson();
        });

        this._updateExportButtonActive(true);

        this._exportMenuDismissHandler = (ev) => {
            if (!menu.contains(ev.target) && !anchorEl.contains(ev.target)) {
                this._dismissExportMenu();
            }
        };
        document.addEventListener('mousedown', this._exportMenuDismissHandler);
    }

    _dismissExportMenu() {
        document.getElementById('od-taskview-export-menu')?.remove();
        if (this._exportMenuDismissHandler) {
            document.removeEventListener('mousedown', this._exportMenuDismissHandler);
            this._exportMenuDismissHandler = null;
        }
        this._updateExportButtonActive(false);
    }

    /** 导出菜单打开期间保持按钮高亮（图标与文字同时点亮，鼠标移到菜单上也不熄灭） */
    _updateExportButtonActive(isOpen) {
        const btn = this.querySelector(`[id^="taskview-export-btn"]`);
        if (!btn) return;
        btn.classList.toggle('toolbar-spread-btn-on', isOpen);
    }

    async exportTaskJson() {
        try {
            // .task.json 的默认导出名与任务存储文件名一致，便于后续 /import task 导回
            const saveResult = await window.fsAPI.saveFile({
                title: taskViewT('renderer.taskview.export.jsonTitle'),
                defaultPath: `${this.task_id}.json`,
                filters: [
                    { name: 'JSON Files', extensions: ['json'] },
                    { name: 'All Files', extensions: ['*'] }
                ]
            });
            if (saveResult.canceled || !saveResult.filePath) {
                return; // 用户取消了操作
            }
            await window.taskManagerAPI.exportTaskJson(this.task_id, saveResult.filePath);
        } catch (error) {
            console.error('Failed to export task json:', error);
            alert(taskViewT('renderer.taskview.export.failed', { message: error.message }));
        }
    }

    async exportTask() {
        try {
            const timestamp = new Date().toISOString().slice(0, 10);
            const defaultFileName = `task-${this.task_id}-${timestamp}.html`;

            // 1. 显示保存文件对话框（Electron 会自动处理文件覆盖确认）
            const saveResult = await window.fsAPI.saveFile({
                title: taskViewT('renderer.taskview.export.title'),
                defaultPath: defaultFileName,
                filters: [
                    { name: 'HTML Files', extensions: ['html'] },
                    { name: 'All Files', extensions: ['*'] }
                ]
            });

            if (saveResult.canceled || !saveResult.filePath) {
                return; // 用户取消了操作
            }

            const filePath = saveResult.filePath;
            const chatHistory = this.getHistoryContainer();
            if (!chatHistory) {
                return;
            }

            // 2. 复用 task view 的渲染管线与实时样式构建导出文档，保证显示效果与 GUI 对齐
            const header = await this._buildExportHeaderInfo();
            const { html, fontUrls } = buildTaskExportHtml({
                taskName: header.title,
                contentHtml: this._renderFullHistoryForExport(),
                chatHistory,
                doc: document,
                reasoningCollapseLabel: taskViewT('reasoning.hide.content'),
                header
            });

            // 3. 交由主进程内联字体并写盘
            await window.taskManagerAPI.saveExportHtml(filePath, html, fontUrls);
        } catch (error) {
            console.error('Failed to export task:', error);
            alert(taskViewT('renderer.taskview.export.failed', { message: error.message }));
        }
    }

    /**
     * 动作已触发：立刻动画收起消息 hover 菜单，避免用户在新回合真正开始前重复点击。
     * 状态挂在 task-view 根节点上而不是单条消息上——动作会触发 reload 重建整个历史 DOM，
     * 挂在消息上的 class 会随旧 DOM 一起消失，抑制窗口内菜单又会被鼠标重新撑开。
     */
    _suppressMsgHoverMenus() {
        this.classList.add('od-msg-menu-suppressed');
        clearTimeout(this._msgMenuSuppressTimer);
        this._msgMenuSuppressTimer = setTimeout(() => {
            this._msgMenuSuppressTimer = undefined;
            this._releaseMsgMenuSuppression();
        }, MSG_MENU_SUPPRESS_FALLBACK_MS);
    }

    /** 动作已落地（reload 结束）：立刻恢复菜单可展开，不必等兜底超时。 */
    _releaseMsgMenuSuppression() {
        clearTimeout(this._msgMenuSuppressTimer);
        this._msgMenuSuppressTimer = undefined;
        this.classList.remove('od-msg-menu-suppressed');
    }

    _handleMsgActionClick(e) {
        const confirmBtn = e.target.closest('.od-msg-confirm-btn[data-confirm-choice]');
        if (confirmBtn) {
            e.stopPropagation();
            const card = confirmBtn.closest('.od-msg-confirm-card');
            if (!card || card !== this._msgConfirmCard) return;
            if (confirmBtn.dataset.confirmChoice === 'continue') {
                this._executeConfirmedMsgAction(card.dataset.confirmAction, card.dataset.confirmMessageId);
            } else {
                this._dismissMsgConfirmCard();
            }
            return;
        }
        const btn = e.target.closest('.od-msg-action-btn[data-action]');
        if (!btn) return;
        const action = btn.dataset.action;
        const messageId = btn.dataset.messageId;
        if (!action || !messageId) return;
        e.stopPropagation();
        // 找不到 meta row 锚点时退回直接执行，不能把点击静默吞掉
        if (this._shouldConfirmMsgAction(action, messageId) && this._openMsgConfirmCard(btn, action, messageId)) {
            return;
        }
        this._dismissMsgConfirmCard();
        this._dispatchMsgAction(action, messageId, btn);
    }

    /** 会截断后续消息的动作需要二次确认；助手消息的"继续对话"只有非链尾才会截断内容。 */
    _shouldConfirmMsgAction(action, messageId) {
        if (MSG_CONFIRM_ACTIONS.has(action)) return true;
        return action === 'continue' && !this._isHistoryMessageAtTail(messageId);
    }

    /** 与主进程 rewindAfterMessage 一致：数组最后一项才是链尾，未知消息不阻断原动作。 */
    _isHistoryMessageAtTail(messageId) {
        const index = this._getHistoryMessageIndexById(messageId);
        return index < 0 || index === this._historyMessages.length - 1;
    }

    _dispatchMsgAction(action, messageId, btn = null) {
        // 会重跑回合的动作：点击即收起菜单，别等模型开始输出（reload 后）才消失
        if (MSG_MENU_SUPPRESSING_ACTIONS.has(action)) {
            this._suppressMsgHoverMenus();
        }
        if (action === 'copy') {
            this._handleCopyMessage(messageId)
                .then(() => {
                    if (btn) this._showCopyFeedback(btn);
                })
                .catch(() => {});
        } else if (action === 'regenerate') {
            this._handleRegenerateMessage(messageId);
        } else if (action === 'continue') {
            this._handleContinueFromMessage(messageId);
        } else if (action === 'fork' && this.allowFork !== false) {
            this._handleForkMessage(messageId);
        } else if (action === 'edit') {
            this._handleEditUserMessage(messageId);
        } else if (action === 'resubmit') {
            this._handleResubmitUserMessage(messageId);
        } else if (action === 'resend') {
            this._handleResendUserMessage(messageId);
        }
    }

    /** 在按钮上方的 meta row 旁就地展开二次确认卡片，并接管外部点击与 Esc 取消。 */
    _openMsgConfirmCard(btn, action, messageId) {
        const metaRow = btn.closest('.od-msg-meta-row');
        if (!metaRow) return false;
        this._removeLeavingMsgConfirmCard();
        this._dismissMsgConfirmCard(true);
        const template = document.createElement('template');
        template.innerHTML = TaskView.buildMsgConfirmCard(action, messageId);
        const card = template.content.firstElementChild;
        if (!card || !card.classList.contains('od-msg-confirm-card')) return false;
        metaRow.appendChild(card);
        this._msgConfirmCard = card;
        this._msgConfirmTriggerBtn = btn;
        this._msgConfirmMenu = btn.closest('.od-msg-hover-menu');
        this._msgConfirmMenu?.classList.add('od-msg-hover-menu--confirm-open');
        this._msgConfirmOutsideHandler = (event) => {
            if (card.contains(event.target)) return;
            this._dismissMsgConfirmCard();
        };
        this._msgConfirmKeydownHandler = (event) => {
            if (!this._msgConfirmCard || event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            this._dismissMsgConfirmCard();
        };
        document.addEventListener('mousedown', this._msgConfirmOutsideHandler, true);
        document.addEventListener('keydown', this._msgConfirmKeydownHandler, true);
        // 焦点移入卡片（默认落在"取消"），关闭时再还回触发按钮
        card.querySelector('.od-msg-confirm-btn--cancel')?.focus?.();
        return true;
    }

    _dismissMsgConfirmCard(immediate = false) {
        if (this._msgConfirmOutsideHandler) {
            document.removeEventListener('mousedown', this._msgConfirmOutsideHandler, true);
            this._msgConfirmOutsideHandler = null;
        }
        if (this._msgConfirmKeydownHandler) {
            document.removeEventListener('keydown', this._msgConfirmKeydownHandler, true);
            this._msgConfirmKeydownHandler = null;
        }
        const menu = this._msgConfirmMenu;
        this._msgConfirmMenu = null;
        menu?.classList.remove('od-msg-hover-menu--confirm-open');
        const triggerBtn = this._msgConfirmTriggerBtn;
        this._msgConfirmTriggerBtn = null;
        const card = this._msgConfirmCard;
        this._msgConfirmCard = null;
        if (!card) return;
        if (card.contains(document.activeElement)) {
            triggerBtn?.focus?.();
        }
        if (immediate) {
            card.remove();
            return;
        }
        card.classList.add('od-msg-confirm-card--leaving');
        const finish = () => {
            clearTimeout(timer);
            card.removeEventListener('animationend', onAnimationEnd);
            card.remove();
            if (this._msgConfirmLeaving?.card === card) this._msgConfirmLeaving = null;
        };
        const onAnimationEnd = (event) => {
            if (event.target !== card) return;
            finish();
        };
        const timer = setTimeout(finish, MSG_CONFIRM_CARD_LEAVE_MS);
        this._msgConfirmLeaving = { card, finish };
        card.addEventListener('animationend', onAnimationEnd);
    }

    _removeLeavingMsgConfirmCard() {
        const leaving = this._msgConfirmLeaving;
        if (!leaving) return;
        this._msgConfirmLeaving = null;
        leaving.finish();
    }

    /** 用户确认后才真正执行会丢失后续消息的动作。 */
    _executeConfirmedMsgAction(action, messageId) {
        this._dismissMsgConfirmCard();
        this._dispatchMsgAction(action, messageId);
    }

    _handleCopyMessage(messageId) {
        const userContainer = this.querySelector(`#user-msg-${CSS.escape(messageId)}`);
        if (userContainer) {
            const rawText = userContainer.dataset.rawText;
            const text =
                rawText ||
                Array.from(userContainer.querySelectorAll('.od-user-msg'))
                    .map((el) => el.textContent || '')
                    .join('\n');
            return navigator.clipboard.writeText(text);
        }
        // 流式期间的消息可能尚未并入历史，退回 _assistantPartsByMessage 缓存（同样的 part 结构）
        const msgIdx = this._getHistoryMessageIndexById(messageId);
        let contentParts =
            msgIdx >= 0 ? this._historyMessages[msgIdx]?.content : this._assistantPartsByMessage.get(messageId);
        if (Array.isArray(contentParts)) {
            if (this.formatAssistantParts)
                contentParts = this.formatAssistantParts(contentParts, this._historyMessages, messageId);
            const textParts = contentParts.filter((p) => p && p.type === 'text' && p.text);
            const lastTextPart = textParts[textParts.length - 1];
            if (lastTextPart) {
                return navigator.clipboard.writeText(lastTextPart.text);
            }
        }
        const messageContent = this.querySelector(`#message-content-${CSS.escape(messageId)}`);
        if (messageContent) {
            // fallback: 从 DOM 取 textContent（.markdown-body 可能嵌套在输出流包裹层内，需深度查找）
            const textParts = Array.from(messageContent.querySelectorAll('.markdown-body'));
            const lastTextPart = textParts[textParts.length - 1];
            if (lastTextPart) {
                return navigator.clipboard.writeText(lastTextPart.textContent || '');
            }
        }
        return Promise.resolve();
    }

    _showCopyFeedback(btn) {
        // 快照必须在第一次点击时取，而不是每次调用都取：连点时第二次读到的 innerHTML
        // 已经是「✓ + 文案」的中间态，旧定时器会把这份中间态当成原始内容写回去，
        // 按钮就永久停在已复制状态。快照存在按钮自身上，并把旧定时器先取消掉。
        const previous = btn._copyFeedbackState;
        if (previous) {
            clearTimeout(previous.showTimer);
            clearTimeout(previous.restoreTimer);
        }
        const originalHTML = previous ? previous.originalHTML : btn.innerHTML;
        const labelHTML = previous ? previous.labelHTML : (btn.querySelector('.od-msg-action-label')?.outerHTML ?? '');
        const FADE = 140;
        const state = { originalHTML, labelHTML, showTimer: null, restoreTimer: null };
        btn._copyFeedbackState = state;

        btn.style.opacity = '0';
        state.showTimer = setTimeout(() => {
            btn.innerHTML = CHECK_ICON_SVG + labelHTML;
            btn.classList.add('od-msg-action-btn--copied');
            btn.style.opacity = '';
        }, FADE);

        state.restoreTimer = setTimeout(() => {
            btn.style.opacity = '0';
            state.restoreTimer = setTimeout(() => {
                btn.innerHTML = originalHTML;
                btn.classList.remove('od-msg-action-btn--copied');
                btn.style.opacity = '';
                btn._copyFeedbackState = null;
            }, FADE);
        }, FADE + 1200);
    }

    async _handleRegenerateMessage(messageId) {
        const assistantIdx = this._historyMessages.findIndex((m) => m.message_id === messageId);
        if (assistantIdx < 0) {
            this._releaseMsgMenuSuppression();
            return;
        }
        const userMessageId = this._findPreviousVisibleUserMessageId(assistantIdx);
        if (!userMessageId) {
            this._releaseMsgMenuSuppression();
            return;
        }
        try {
            await window.taskManagerAPI.rewindToUserMessage(this.task_id, userMessageId, { resubmit: true });
            await this.reload();
        } catch (err) {
            console.error('Failed to regenerate:', err);
        } finally {
            this._releaseMsgMenuSuppression();
        }
    }

    /**
     * 从 fromIndex 向前找最近一条用户可见的用户消息 id。
     * 跳过 internal 消息（如"从这里继续对话"注入的隐藏提示）：它们对用户不可见，
     * 重跑它们既没有可点选的入口，也会让用户看不懂这次重跑是从哪条消息开始的。
     */
    _findPreviousVisibleUserMessageId(fromIndex) {
        for (let i = fromIndex - 1; i >= 0; i--) {
            const message = this._historyMessages[i];
            if (!message || message.role !== 'user') continue;
            if (shouldRenderUserHistoryMessage(message)) return message.message_id;
        }
        return null;
    }

    /**
     * 从这里继续对话：以一条用户不可见的内部用户消息接续这条消息之后的对话。
     * 非链尾消息由主进程先截断其后内容（与用户消息的"从这里继续对话"语义一致：
     * 删掉后续内容再重新执行），新回复接在这条 assistant 消息之后。
     */
    async _handleContinueFromMessage(messageId) {
        if (!this.task_id || !messageId) {
            this._releaseMsgMenuSuppression();
            return;
        }
        try {
            await window.taskManagerAPI.continueFromMessage(this.task_id, messageId);
            await this.reload();
            this.forceScrollToEnd();
        } catch (err) {
            console.error('Failed to continue conversation:', err);
            window.notificationAPI?.sendNotification?.(
                'error',
                taskViewT('renderer.taskview.menu.operationTitle'),
                taskViewT('renderer.taskview.menu.operationFailed'),
                err?.message || String(err)
            );
        } finally {
            this._releaseMsgMenuSuppression();
        }
    }

    async _handleForkMessage(messageId) {
        try {
            const forkedTaskId = await window.taskManagerAPI.forkTask(this.task_id, messageId);
            window.globalControlAPI.openTask(forkedTaskId);
        } catch (err) {
            console.error('Failed to fork:', err);
        }
    }

    /**
     * 消息下方「这里有你的编辑草稿」胶囊。编辑态因失焦退出后内容不再丢弃，
     * 而是由这个胶囊承载，点击即恢复编辑（见 _handleDraftPillClick）。
     */
    static renderUserMessageDraftPill(messageId) {
        return `<button class="od-user-msg-draft-pill" type="button" data-draft-pill-for="${escapeHtml(messageId)}" title="${escapeHtml(taskViewT('renderer.taskview.edit.draftPillHint'))}">${EDIT_ICON_SVG}<span class="od-user-msg-draft-pill-label">${escapeHtml(taskViewT('renderer.taskview.edit.draftPill'))}</span></button>`;
    }

    /** 让消息下方的草稿胶囊与草稿表保持一致：无草稿时移除，有草稿时插在 meta row（含操作菜单）上方。 */
    _syncUserMessageDraftPill(messageId) {
        const container = this.querySelector(`#user-msg-${CSS.escape(messageId)}`);
        if (!container) return;
        const existing = container.querySelector('.od-user-msg-draft-pill');
        const draft = this._userMessageEditDrafts.get(messageId);
        if (draft) {
            const textBubble = container.querySelector('.od-user-msg .markdown-body');
            if (!textBubble || draft.rawText !== TaskView.getUserMessageEditText(container, textBubble)) {
                this._userMessageEditDrafts.delete(messageId);
            }
        }
        if (!this._userMessageEditDrafts.has(messageId)) {
            existing?.remove();
            return;
        }
        // 已挂着就不重建：补载历史/多次同步时避免无谓的 DOM 抖动
        if (existing) return;
        const anchor = container.querySelector('.od-msg-meta-row');
        const html = TaskView.renderUserMessageDraftPill(messageId);
        if (anchor) anchor.insertAdjacentHTML('beforebegin', html);
        else container.insertAdjacentHTML('beforeend', html);
    }

    /** 历史 DOM 整体重建后补挂草稿胶囊（草稿表挂在视图实例上，重建不影响其内容）。 */
    _restoreUserMessageDraftPills() {
        if (this._userMessageEditDrafts.size === 0) return;
        for (const messageId of this._userMessageEditDrafts.keys()) {
            this._syncUserMessageDraftPill(messageId);
        }
    }

    static getUserMessageEditText(container, textBubble) {
        return (container.dataset.rawText || textBubble.textContent || '').replace(/\r\n?/g, '\n').replace(/\n+$/, '');
    }

    _handleDraftPillClick(e) {
        const pill = e.target.closest('.od-user-msg-draft-pill');
        if (!pill) return;
        const messageId = pill.dataset.draftPillFor;
        if (!this._userMessageEditDrafts.has(messageId)) return;
        e.preventDefault();
        e.stopPropagation();
        this._handleEditUserMessage(messageId);
    }

    _handleEditUserMessage(messageId) {
        const container = this.querySelector(`#user-msg-${CSS.escape(messageId)}`);
        if (!container) return;

        const textBubble = container.querySelector('.od-user-msg .markdown-body');
        if (!textBubble) return;

        const bubble = textBubble.parentElement;
        // 已在编辑态时忽略重复进入：否则下面捕获的 originalHtml / originalMenuHtml 都是编辑态
        // 快照，退出编辑后正文会被还原成一个没有监听器的 textarea，菜单也永久停在编辑态
        if (bubble.classList.contains('od-user-msg-editing')) return;
        if (this._userMessageEditInFlight || this._activeUserMessageEdit?.isSubmitting()) return;
        this._activeUserMessageEdit?.close(true);
        const rawText = TaskView.getUserMessageEditText(container, textBubble);
        // 存在未提交草稿时以草稿为初始内容：点击胶囊或"编辑"按钮都走这条路径，
        // 取出即消费，胶囊随编辑态一起消失
        const draft = this._userMessageEditDrafts.get(messageId);
        this._userMessageEditDrafts.delete(messageId);
        this._syncUserMessageDraftPill(messageId);
        const initialText = draft?.rawText === rawText ? draft.value : rawText;
        const originalHtml = textBubble.innerHTML;

        bubble.classList.add('od-user-msg-editing');

        // 编辑态下底部菜单只保留常驻高亮的"发送并重新执行"，避免出现"复制/编辑"等对当前编辑无意义的动作。
        // "取消编辑"与它成对出现，初始状态由下方 syncMenuState 按内容同步。
        // "取消编辑"与它成对出现：只要正文被改动过就给出口，用户不必点外部去丢掉改动
        // （那条路径会把内容暂存成草稿并挂出胶囊，反而更绕）。
        const hoverMenu = container.querySelector('.od-msg-hover-menu');
        const originalMenuHtml = hoverMenu ? hoverMenu.innerHTML : '';
        let sendAgainBtn = null;
        let cancelEditBtn = null;
        if (hoverMenu) {
            hoverMenu.classList.add('od-msg-hover-menu--pinned');
            hoverMenu.innerHTML = `<button class="od-msg-action-btn od-msg-action-btn--cancel-edit" type="button" hidden title="${escapeHtml(taskViewT('renderer.taskview.edit.cancelEditHint'))}">${CANCEL_EDIT_ICON_SVG}<span class="od-msg-action-label">${escapeHtml(taskViewT('renderer.taskview.edit.cancelEdit'))}</span></button><button class="od-msg-action-btn od-msg-action-btn--send-again" type="button" disabled title="${escapeHtml(taskViewT('renderer.taskview.menu.sendAgainHint'))}">${RESEND_ICON_SVG}<span class="od-msg-action-label">${escapeHtml(taskViewT('renderer.taskview.action.resubmit'))}</span></button>`;
            sendAgainBtn = hoverMenu.querySelector('.od-msg-action-btn--send-again');
            cancelEditBtn = hoverMenu.querySelector('.od-msg-action-btn--cancel-edit');
        }

        const textarea = document.createElement('textarea');
        textarea.className = 'od-user-msg-editor';
        textarea.value = initialText;
        textarea.rows = 1;
        textBubble.innerHTML = '';
        textBubble.appendChild(textarea);

        let editing = true;
        let submitting = false;
        let savedDraft;

        /**
         * 正文与原文一致（含只差首尾空白）或已被清空时不算改动：提交没有意义，
         * "发送并重新执行"禁用、"取消编辑"也不出现——此时退出编辑只需点外部或按 Esc，
         * 本来也不会留草稿。
         */
        const isModified = () => {
            const value = textarea.value.trim();
            return !!value && value !== rawText.trim();
        };

        const syncMenuState = () => {
            if (sendAgainBtn) sendAgainBtn.disabled = !isModified();
            // 有改动才需要显式的"丢弃"出口；恢复成原文后又收回，避免留下一个无意义的按钮
            if (cancelEditBtn) cancelEditBtn.hidden = !isModified();
        };
        syncMenuState();
        textarea.addEventListener('input', syncMenuState);

        const close = (saveDraft = false) => {
            if (!editing) return;
            editing = false;
            this._activeUserMessageEdit = null;
            document.removeEventListener('mousedown', outsideInteractionHandler);
            document.removeEventListener('focusin', outsideInteractionHandler);
            bubble.classList.remove('od-user-msg-editing');
            if (hoverMenu) {
                hoverMenu.classList.remove('od-msg-hover-menu--pinned');
                hoverMenu.innerHTML = originalMenuHtml;
            }
            // 与原文一致（含只差首尾空白）或已被清空时不暂存。
            if (saveDraft && isModified()) {
                savedDraft = { value: textarea.value, rawText };
                this._userMessageEditDrafts.set(messageId, savedDraft);
            }
            textBubble.innerHTML = originalHtml;
            this._syncUserMessageDraftPill(messageId);
        };

        /** 回车与"重新发送"按钮共用的提交路径。 */
        const submitEdit = async () => {
            if (!editing || submitting) return;
            if (!isModified()) {
                close();
                return;
            }
            const newText = textarea.value.trim();
            submitting = true;
            textarea.blur();
            const confirmed = await showConfirmModal({
                variant: 'warn',
                title: taskViewT('renderer.taskview.edit.title'),
                message: taskViewT('renderer.taskview.edit.message'),
                confirmText: taskViewT('renderer.taskview.edit.confirm'),
                cancelText: taskViewT('renderer.taskview.edit.cancel'),
                // 编辑消息场景：回车默认触发"继续对话"
                enterToConfirm: true
            });
            if (!editing) return;
            if (!confirmed) {
                submitting = false;
                textarea.focus();
                return;
            }
            textarea.readOnly = true;
            const connectionEpoch = this._connectionEpoch;
            this._userMessageEditInFlight = true;
            try {
                await window.taskManagerAPI.rewindToUserMessage(this.task_id, messageId, {
                    resubmit: true,
                    overrideMessageText: newText
                });
                close();
                if (savedDraft && this._userMessageEditDrafts.get(messageId) === savedDraft) {
                    this._userMessageEditDrafts.delete(messageId);
                    this._syncUserMessageDraftPill(messageId);
                }
                if (connectionEpoch === this._connectionEpoch) await this.reload();
            } catch (err) {
                close(true);
                console.error('Failed to edit and resubmit:', err);
                window.notificationAPI?.sendNotification?.(
                    'error',
                    taskViewT('renderer.taskview.menu.operationTitle'),
                    taskViewT('renderer.taskview.menu.operationFailed'),
                    err?.message || String(err)
                );
            } finally {
                this._userMessageEditInFlight = false;
            }
        };

        const outsideInteractionHandler = (e) => {
            if (!editing || submitting) return;
            if (textBubble.contains(e.target)) return;
            // 点"重新发送"/"取消编辑"按钮不算点到外部，否则编辑态先被撤销、按钮点击落空
            if (sendAgainBtn && sendAgainBtn.contains(e.target)) return;
            if (cancelEditBtn && cancelEditBtn.contains(e.target)) return;
            close(true);
        };

        /** 提交编排：showConfirmModal 抛错时不能让 submitting 卡死，否则按钮与回车都失效。 */
        const runSubmit = () => {
            submitEdit().catch((err) => {
                console.error('Failed to submit edited message:', err);
                submitting = false;
                if (editing) textarea.focus();
            });
        };

        sendAgainBtn?.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            // 真实浏览器不会给 disabled 按钮派发 click，这里兜住合成事件/键盘激活
            if (sendAgainBtn.disabled) return;
            runSubmit();
        });

        // "取消编辑"：显式丢弃当前改动并退出编辑态，不暂存草稿、不再挂出胶囊。
        // 与点外部的区别就在这里——外部失焦是"先存着，晚点接着改"，这个是"不要了"。
        cancelEditBtn?.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!editing || submitting) return;
            close();
        });

        textarea.addEventListener('keydown', (e) => {
            if (!editing || submitting) return;
            // 输入法（IME）组合期间不拦截按键，避免选词回车被误判为提交
            if (e.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                runSubmit();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                close();
            }
        });

        this._activeUserMessageEdit = { messageId, close, isSubmitting: () => submitting };
        document.addEventListener('mousedown', outsideInteractionHandler);
        document.addEventListener('focusin', outsideInteractionHandler);
        textarea.focus();
        textarea.setSelectionRange(initialText.length, initialText.length);
    }

    async _handleResubmitUserMessage(messageId) {
        if (!this.task_id) return;
        try {
            await window.taskManagerAPI.rewindToUserMessage(this.task_id, messageId, {
                resubmit: true
            });
            await this.reload();
        } catch (err) {
            console.error('Failed to resubmit user message:', err);
            window.notificationAPI?.sendNotification?.(
                'error',
                taskViewT('renderer.taskview.menu.operationTitle'),
                taskViewT('renderer.taskview.menu.operationFailed'),
                err?.message || String(err)
            );
        }
        this._releaseMsgMenuSuppression();
    }

    async _handleResendUserMessage(messageId) {
        if (!this.task_id) return;
        try {
            const task = await window.taskManagerAPI.getFullTask(this.task_id);
            const message = task?.chat_context?.messages?.find(
                (item) => item.role === 'user' && item.message_id === messageId
            );
            if (!message) {
                throw new Error(taskViewT('renderer.taskview.menu.messageUnavailable'));
            }
            const content = message.content || [];
            await window.taskManagerAPI.submitMessage(this.task_id, {
                ...this.submissionContext,
                message:
                    message.rawText ||
                    content
                        .filter((part) => part.type === 'text')
                        .map((part) => part.text)
                        .join('\n'),
                attachedImages: content.filter((part) => part.type === 'image_url').map((part) => part.image_url.url),
                attachedFilePaths: content.filter((part) => part.type === 'file').map((part) => part.path)
            });
            await this.reload();
            this.forceScrollToEnd();
        } catch (err) {
            console.error('Failed to resend user message:', err);
            window.notificationAPI?.sendNotification?.(
                'error',
                taskViewT('renderer.taskview.menu.operationTitle'),
                taskViewT('renderer.taskview.menu.operationFailed'),
                err?.message || String(err)
            );
        }
        this._releaseMsgMenuSuppression();
    }

    connectedCallback() {
        const connectionEpoch = ++this._connectionEpoch;
        const task_id = this.getAttribute('task_id');
        // setAttribute 会把 undefined 序列化成字符串 "undefined"，仅判 null 挡不住，
        // 这类视图初始化必然报 "task undefined not found"
        if (task_id === null || !task_id || task_id === 'undefined') {
            throw new Error('task_id is required');
        }
        this.task_id = task_id;

        // task-view 子树的 DOM 全部由组件自身管理（innerHTML/morph），不使用 Alpine 指令。
        // 标记 x-ignore 后 Alpine 的全局 MutationObserver 会跳过本子树的初始化与
        // 指令扫描，否则流式期间每次快照插入的新块都会被全树 walk 一遍。
        this.setAttribute('x-ignore', '');

        this.render();

        // Initialize toolbar with spread layout
        const toolbarContainer = this.querySelector('#taskview-toolbar');
        if (toolbarContainer) {
            const toolbar = new ElasticToolbarWidget(
                this._getTaskToolbarButtons(),
                taskViewT('renderer.taskview.toolbar.title'),
                'spread'
            );
            toolbarContainer.appendChild(toolbar);
            this._toolbar = toolbar;
        }

        this._initToolbarWorkspace();
        this.setUpEventListeners();

        this._disconnectAgentInputRequests?.();
        this._disconnectAgentInputRequests = listenForAgentInputRequests(this, () =>
            this.querySelector(`#task-${this.task_id}-input`)
        );

        // 添加编辑器打开按钮的点击事件监听（事件代理）
        this._handleEditorOpenClick = this._handleEditorOpenClick.bind(this);
        this.addEventListener('click', this._handleEditorOpenClick);

        // 添加系统默认应用打开按钮的点击事件监听（事件代理）
        this._handleOpenFileClick = this._handleOpenFileClick.bind(this);
        this.addEventListener('click', this._handleOpenFileClick);

        this._handleSkillPillClick = this._handleSkillPillClick.bind(this);
        this.addEventListener('click', this._handleSkillPillClick);

        // 添加预览打开按钮的点击事件监听（事件代理）
        this._handlePreviewOpenClick = this._handlePreviewOpenClick.bind(this);
        this.addEventListener('click', this._handlePreviewOpenClick);

        // 文件卡片展开/收起（点击卡片或右上角切换按钮）
        this._handleTurnFilesClick = this._handleTurnFilesClick.bind(this);
        this.addEventListener('click', this._handleTurnFilesClick);

        // 添加 FileMessagePart 卡片三点菜单按钮的点击事件监听（事件代理）
        this._handleFileCardMenuClick = this._handleFileCardMenuClick.bind(this);
        this.addEventListener('click', this._handleFileCardMenuClick);

        // 添加文件标签右键菜单的事件监听（事件代理）
        this._handleFilePillContextMenu = this._handleFilePillContextMenu.bind(this);
        this.addEventListener('contextmenu', this._handleFilePillContextMenu);

        // 添加消息中 Web 链接右键菜单的事件监听（事件代理）
        this._handleLinkContextMenu = this._handleLinkContextMenu.bind(this);
        this.addEventListener('contextmenu', this._handleLinkContextMenu);

        this._handleProcessToggleClick = this._handleProcessToggleClick.bind(this);
        this.addEventListener('click', this._handleProcessToggleClick);

        // 添加 reasoning 块展开/收起的事件代理
        this._handleReasoningToggleClick = this._handleReasoningToggleClick.bind(this);
        this.addEventListener('click', this._handleReasoningToggleClick);

        // 消息 hover 菜单按钮事件代理
        this._handleMsgActionClick = this._handleMsgActionClick.bind(this);
        this.addEventListener('click', this._handleMsgActionClick);

        // 用户消息编辑草稿胶囊：点击恢复编辑
        this._handleDraftPillClick = this._handleDraftPillClick.bind(this);
        this.addEventListener('click', this._handleDraftPillClick);

        // Bubble mode hover handlers
        this._handleReasoningHoverEnter = this._handleReasoningHoverEnter.bind(this);
        this._handleReasoningHoverLeave = this._handleReasoningHoverLeave.bind(this);
        this.addEventListener('mouseover', this._handleReasoningHoverEnter);
        this.addEventListener('mouseout', this._handleReasoningHoverLeave);

        this._goalController.connect();

        // 初始化 session memory 刷新
        const sidebarEl = this._getRightSidebarEl();
        if (sidebarEl && typeof sidebarEl.setTaskId === 'function') {
            sidebarEl.setTaskId(this.task_id);
        }
        this._syncArtifactsTaskStatus();

        // 订阅全局待办更新（跨任务共享）
        this._subscribeGlobalTodos();
        // 订阅任务级待办更新（仅处理当前任务的事件）
        this._subscribeTaskTodos();

        // 订阅浏览器事件（agent 工具 → main → renderer → 操作浏览器）
        this._subscribeBrowserEvents();

        // 订阅 AgentGate 归因分析状态事件
        this._subscribeAttributionStatus();

        this._workspaceChangedHandler = async () => {
            const sidebar = this._getRightSidebarEl();
            if (sidebar && typeof sidebar.refreshWorkspace === 'function') {
                sidebar.refreshWorkspace(this._taskWorkspace);
            }
            if (this._toolbar && window.workspaceAPI && !this._taskWorkspace) {
                try {
                    const p = await window.workspaceAPI.getEffectiveWorkspace();
                    // 没有任务级工作空间时副标题回落到全局工作空间；沿用原来的两参数语义，
                    // 即复用现有点击 handler、label 置空（分组标签由 _initToolbarWorkspace 设置过一次后不再重复）
                    this._toolbar.setToolbarSubtitle(
                        formatHomePath(p || '', getSystemHomePath()),
                        this._toolbar._subtitleClickHandler,
                        undefined,
                        p || ''
                    );
                } catch {
                    /* ignore */
                }
            }
        };
        document.addEventListener('workspace-changed', this._workspaceChangedHandler);

        this._taskListUpdateHandler = (event) => {
            if (!this._toolbar) return;
            const taskList = event.detail;
            if (!Array.isArray(taskList)) return;
            const myTask = taskList.find((t) => t.task_id === this.task_id);
            const input = this.querySelector('agent-input');
            const configuration = myTask?.modelConfiguration;
            if (input && configuration) {
                const previousModel = input.selectedModel;
                input.setModel(configuration.model);
                const model = input.availableModels?.find((candidate) => candidate.alias === input.selectedModel);
                input.setReasoningEffort(configuration.reasoningEffort ?? model?.reasoning_effort);
                if (input.selectedModel !== previousModel) {
                    void this._refreshModelContextSize(input.selectedModel).then(() => this._updateLastUsageRatio());
                }
            }
            if (myTask && myTask.task_name) {
                this._taskName = myTask.task_name;
                this._toolbar.setToolbarTitle(displayTaskName(myTask.task_name, taskViewT));
            }
            if (myTask && Object.prototype.hasOwnProperty.call(myTask, 'goal')) {
                this._currentGoal = mergeGoalSummary(this._currentGoal, myTask.goal || null);
                this._syncGoalLiveRefresh();
                this._syncArtifactsGoalState(this._currentGoal, { autoExpandForGoalSuggestion: true });
                this.updateStopButtonVisibility();
            }
            if (
                myTask &&
                typeof myTask.workspace === 'string' &&
                myTask.workspace.length > 0 &&
                myTask.workspace !== this._taskWorkspace
            ) {
                this._taskWorkspace = myTask.workspace;
                this._toolbar.setToolbarSubtitle(
                    formatHomePath(myTask.workspace, getSystemHomePath()),
                    () => {
                        void this._pickWorkspace();
                    },
                    taskViewT('workspace.taskLabel'),
                    myTask.workspace
                );
                // task-list 事件携带最新工作空间时，同步刷新右边栏
                const taskSidebar = this.querySelector(`#task-${this.task_id}-artifacts`);
                if (taskSidebar && typeof taskSidebar.refreshWorkspace === 'function') {
                    taskSidebar.refreshWorkspace(this._taskWorkspace);
                }
            }
        };
        document.addEventListener('task-list-updated', this._taskListUpdateHandler);

        // 窗口恢复可见时消费后台冻结期间登记的补齐标记。两个信号源互补：
        // openDesk:visibilityChanged（主进程 IPC）覆盖最小化/隐藏/恢复；
        // document visibilitychange（Chromium 遮挡检测）覆盖主进程不感知的
        // 窗口完全遮挡与重新露出。gate 标记一次性消费，重复事件自然去重。
        // 拒绝判定复用 _isWindowRenderFrozen，与 shouldSkipRender 的可见性
        // 判定互补由构造保证，规避事件到达顺序差异导致的提前补齐或漏补齐。
        this._windowVisibilityHandler = () => {
            if (this._isWindowRenderFrozen()) return;
            const catchingUp = this._backgroundUpdateGate.onWindowBecameVisible();
            if (!catchingUp && this._viewHiddenAt === 0) void this.refreshTaskMemoryIfNeeded();
        };
        window.addEventListener('openDesk:visibilityChanged', this._windowVisibilityHandler);
        window.addEventListener('focus', this._windowVisibilityHandler);
        document.addEventListener('visibilitychange', this._windowVisibilityHandler);

        this._reloading = true;
        this._syncInputLoading();
        const initialSubmission = taskInitialSubmissions.get(task_id);
        if (initialSubmission) {
            const onSettled = () => {
                if (!this.isConnected || connectionEpoch !== this._connectionEpoch) return;
                this._syncInputLoading();
                if (!this._reloading) this._autoSendQueueMessages();
            };
            void initialSubmission.then(onSettled, onSettled);
        }
        void Promise.resolve()
            .then(async () => {
                if (!this.isConnected || connectionEpoch !== this._connectionEpoch) {
                    return;
                }
                const handleTaskUpdate = (progress) => {
                    if (!this.isConnected || connectionEpoch !== this._connectionEpoch) {
                        return;
                    }
                    if (Number.isSafeInteger(progress.task_update_sequence)) {
                        if (this._reloading) {
                            this._deferTaskUpdateDuringReload(progress);
                            return;
                        }
                        if (progress.task_update_sequence <= this._snapshotTaskUpdateSequence) {
                            // 快照未包含正在进行的重试和评估事件。这两类事件仍可更新各自的 UI，
                            // 但它们携带的旧任务状态不能覆盖快照。
                            if (
                                progress.type === 'goal_eval' ||
                                (progress.type === 'retry' && this.task_status === 'running')
                            ) {
                                progress = { ...progress, task_status: this.task_status };
                            } else {
                                return;
                            }
                        }
                    }
                    if (progress.type === 'input_queue') {
                        this._inputQueueRevision++;
                        this._applyInputQueueState({ ...progress, pending_user_inputs: progress.inputs });
                        if (this._reloading) this._deferTaskUpdateDuringReload(progress);
                        return;
                    }
                    if (progress.type === 'compact') {
                        this._latestCompactProgress = progress;
                        this._compactProgressRevision = (this._compactProgressRevision || 0) + 1;
                    }
                    if (progress.type === 'user') {
                        this._consumeGoalEditReminder(progress);
                    } else if (progress.type === 'user_replace') {
                        // 后台或历史窗口外的消息也可能持有针对旧正文的草稿。
                        const activeEdit = this._activeUserMessageEdit;
                        if (activeEdit?.messageId === progress.message_id) activeEdit.close();
                        if (this._userMessageEditDrafts.delete(progress.message_id)) {
                            this._syncUserMessageDraftPill(progress.message_id);
                        }
                    }
                    // 后台任务或正在 reload 时跳过 DOM 操作，避免无效渲染。
                    // 用户切回时 openTask() 会调用 reload() 补齐所有跳过的更新。
                    // 检查 display:none（hideAllNonAppChildren 隐藏）和 data-background
                    // （ensureTaskViewExists 创建的不可见视图，用 opacity:0 隐藏）。
                    if (this._reloading) {
                        this._deferTaskUpdateDuringReload(progress);
                        this._handleTaskStatusUpdate(progress.task_status);
                        if (progress.type === 'goal_eval') {
                            this._handleGoalEvalProgress(progress, { renderToConversation: false });
                        }
                        return;
                    }
                    // 视图不可见（display:none / data-background）或窗口隐藏（最小化 /
                    // 完全遮挡）时走同一丢帧路径：仅同步轻量状态。补齐机制互不登记——
                    // 视图不可见由 openTask() 的 reload 补齐；窗口隐藏由
                    // _backgroundUpdateGate 在恢复可见时触发一次 reload 补齐
                    // （短路求值保证视图不可见时不触发 gate 登记）。
                    if (
                        this.style.display === 'none' ||
                        this.hasAttribute('data-background') ||
                        this._backgroundUpdateGate.shouldSkipRender()
                    ) {
                        this._assistantProgressBuffer.clear();
                        this._handleTaskStatusUpdate(progress.task_status);
                        if (progress.type === 'goal_eval') {
                            this._handleGoalEvalProgress(progress, { renderToConversation: false });
                        }
                        return;
                    }

                    // Control/replacement events must observe all preceding text.
                    if (progress.type !== 'assistant') this._assistantProgressBuffer.flush();
                    const history_container = this.getHistoryContainer();

                    if (progress.type === 'user_replace') {
                        // slash skill 替换文本后重新渲染整条用户消息
                        if (shouldRenderUserHistoryMessage(progress)) {
                            const container = this.querySelector(`#user-msg-${progress.message_id}`);
                            if (container) {
                                container.innerHTML = '';
                                if (progress.rawText) {
                                    container.dataset.rawText = progress.rawText;
                                }
                                const parts = getRenderableUserParts(progress, progress.parts);
                                for (const part of parts) {
                                    container.insertAdjacentHTML('beforeend', this.renderUserPart(part));
                                }
                                markRenderedUserParts(this._renderedUserParts, progress.message_id, parts.length);
                                const metaRowHtml = TaskView.buildMsgMetaRow(
                                    'user',
                                    progress.timestamp,
                                    progress.message_id
                                );
                                if (metaRowHtml) container.insertAdjacentHTML('beforeend', metaRowHtml);
                            } else if (this._isHistoryMessageBeforeRenderedWindow(progress.message_id)) {
                                this._applyHiddenUserReplaceToHistory(progress);
                            }
                            this._syncUserReplaceToHistory(progress);
                        }
                    } else if (progress.type === 'assistant_replace') {
                        this.handleAssistantReplace(progress);
                    } else if (progress.type === 'retry') {
                        this.handleRetryProgress(progress);
                    } else if (progress.type === 'compact') {
                        this.handleCompactProgress(progress);
                    } else if (progress.type === 'user') {
                        // last_part 可能不存在（如流式更新异常），跳过内容渲染但仍处理状态迁移
                        if (this._isHistoryMessageBeforeRenderedWindow(progress.message_id)) {
                            this._applyHiddenUserProgressToHistory(progress);
                        } else {
                            this._renderUserProgress(progress, history_container);
                        }
                    } else if (progress.type === 'goal_eval') {
                        this._handleGoalEvalProgress(progress);
                    } else {
                        this._assistantProgressBuffer.push(progress);
                        // 有 assistant token 输出 → 移除过渡中的 goal supplement 卡片
                        this.resolvePendingGoalSupplements();
                        // 任务运行中且有 goal 时，节流刷新 goal 面板（token 进度条实时推进）。
                        // 不依赖 progress.usage：很多 provider 流式过程中不返回 usage，只在结束时才返回。
                        if (this._currentGoal) {
                            this._scheduleGoalRefresh();
                        }
                    }

                    if (this._handleTaskStatusUpdate(progress.task_status) && this.task_status !== 'running') {
                        // 流式结束：结束活跃 reasoning 块计时并清理等待占位/spinner/流式光标，
                        // 为最后一条 assistant 消息追加时间戳与 hover 菜单
                        this._cleanupStreamingState(
                            getAssistantTurnEndTimestamp(progress) || this._lastAssistantCompletedAt || Date.now()
                        );
                        // 任务结束时也清理过渡中的 supplement 卡片
                        this.resolvePendingGoalSupplements();
                        const inputWidget = this.querySelector(`#task-${this.task_id}-input`);
                        if (inputWidget && !this._isRightSidebarEditableFocused()) {
                            const textarea = inputWidget.querySelector('#agent-input-textarea');
                            if (textarea && document.activeElement !== textarea) textarea.focus();
                        }
                    }

                    // 任务级待办的实时更新已通过 todomgr.taskTodosUpdated 事件单独订阅，
                    // 这里无需再从工具调用进度里反推 TodoWrite 的执行状态。

                    // 文件树由目录监听更新，文件操作工具完成后只同步变更面板。
                    if (progress.last_part && progress.last_part.type === 'tool_call') {
                        const FILE_TOOLS = new Set(['writeFile', 'editFile', 'searchReplace', 'applyPatch']);
                        const toolcalls = progress.last_part.toolcalls || [];
                        const hasFileOp = toolcalls.some((tc) => {
                            const name = tc.tool_name || '';
                            const shortName = name.includes('-') ? name.slice(name.lastIndexOf('-') + 1) : name;
                            return FILE_TOOLS.has(shortName) && (tc.status === 'success' || tc.status === 'error');
                        });
                        if (hasFileOp) {
                            const sidebar = this._getRightSidebarEl();
                            if (sidebar && typeof sidebar.refreshChanges === 'function') {
                                sidebar.refreshChanges();
                            }
                        }
                    }

                    this.tryScrollToEnd();
                };
                this._taskUpdateHandler = handleTaskUpdate;
                // 先建立实时订阅，首屏快照请求期间的更新由 reload() 收尾时重放。
                // 订阅失败时仍尝试展示历史，例如 getFullTask 会处理损坏任务的提示。
                await this.subscribeToTaskUpdates(connectionEpoch);
                if (!this.isConnected || connectionEpoch !== this._connectionEpoch) {
                    return;
                }
                await this.reload();
                if (!this.isConnected || connectionEpoch !== this._connectionEpoch) {
                    return;
                }
                // 首页"创建目标"按钮引导创建的任务：自动展开右侧栏目标编辑框
                const pendingGoalTaskId = sessionStorage.getItem('opendesk:pendingGoalCreation');
                if (pendingGoalTaskId && pendingGoalTaskId === this.task_id) {
                    sessionStorage.removeItem('opendesk:pendingGoalCreation');
                    const artifacts = this.querySelector(`#task-${this.task_id}-artifacts`);
                    const resizer = this.querySelector(`#task-${this.task_id}-resizer`);
                    if (artifacts && typeof artifacts.showGoalCreationForm === 'function') {
                        artifacts.showGoalCreationForm();
                        this._expandRightSidebar(artifacts, resizer);
                    }
                }
            })
            .catch((error) => {
                if (this.isConnected && connectionEpoch === this._connectionEpoch) {
                    console.error('Failed to initialize task view:', error);
                }
            });
    }

    disconnectedCallback() {
        this._endSidebarResize?.();
        if (TaskView._userMsgContextMenuOwner === this) TaskView._dismissUserMsgContextMenu();
        if (this._poolSegRaf != null) cancelAnimationFrame(this._poolSegRaf);
        this._poolSegRaf = null;
        this._assistantProgressBuffer.clear();
        this._chatFind?.destroy();
        this._chatFind = null;
        this._chatNavigation?.destroy();
        this._chatNavigation = null;
        // 编辑草稿只随视图驻留：视图销毁（切换任务释放/关闭应用）时按预期丢弃
        this._activeUserMessageEdit?.close();
        for (const messageId of this._userMessageEditDrafts.keys()) {
            this._userMessageEditDrafts.delete(messageId);
            this._syncUserMessageDraftPill(messageId);
        }
        // previewer 的容器注册表对历史/消息容器是强引用，销毁前显式解除，
        // 避免已销毁视图的整棵 DOM 驻留到下一次主题变更才被清理
        untrackPreviewerContainers(this);
        this._connectionEpoch += 1;
        this._reloadVersion += 1;
        this._reloading = false;
        this._queueHandoff?.detach(this);
        this._queueHandoff = null;
        this._snapshotTaskUpdateSequence = undefined;
        this._deferredTaskUpdates.clear();
        this._taskUpdateHandler = null;
        clearTimeout(this._msgMenuSuppressTimer);
        this._msgMenuSuppressTimer = undefined;
        this._removeLeavingMsgConfirmCard();
        this._dismissMsgConfirmCard(true);
        if (this._processScrollFollowRafId !== null && this._processScrollFollowRafId >= 0) {
            cancelAnimationFrame(this._processScrollFollowRafId);
        }
        this._processScrollFollowRafId = null;
        // 平滑滚动挂起态持有定时器与 scrollend 监听，销毁时必须释放，否则回调会在
        // 已断开的视图上跑
        this._endSmoothScrollFollowSuspension();
        this._cancelPendingScrollFollow();
        this._pendingProcessScrollFollowTargets.clear();
        const artifacts = this.querySelector(`#task-${this.task_id}-artifacts`);
        if (artifacts && typeof artifacts.setTaskTodos === 'function') {
            artifacts.setTaskTodos([]);
        }
        this.removeEventListener('click', this._handleEditorOpenClick);
        this.removeEventListener('click', this._handleOpenFileClick);
        this.removeEventListener('click', this._handleSkillPillClick);
        this.removeEventListener('click', this._handlePreviewOpenClick);
        this.removeEventListener('click', this._handleTurnFilesClick);
        this.removeEventListener('click', this._handleFileCardMenuClick);
        this.removeEventListener('contextmenu', this._handleFilePillContextMenu);
        this._dismissFilePillContextMenu();
        this.removeEventListener('contextmenu', this._handleLinkContextMenu);
        this._dismissLinkContextMenu();
        this._dismissExportMenu();
        this.removeEventListener('click', this._handleProcessToggleClick);
        this.removeEventListener('click', this._handleReasoningToggleClick);
        this.removeEventListener('click', this._handleDraftPillClick);
        this._disconnectAgentInputRequests?.();
        this._disconnectAgentInputRequests = null;
        this.removeEventListener('mouseover', this._handleReasoningHoverEnter);
        this.removeEventListener('mouseout', this._handleReasoningHoverLeave);
        this.getHistoryContainer()
            ?.querySelectorAll('.reasoning-block-od.reasoning-active')
            .forEach((el) => TaskView.finalizeReasoningBlock(el));
        // 状态行秒级刷新与消息内思考块计时器一并停止
        this._stopRunningStatusTimeTicker();
        this._reasoningStatusStartByMessage?.clear();
        this._goalController.disconnect();
        this._getRightSidebarEl()?.exitPanelFullscreen?.();
        this._workspaceFocusLayout.dispose();
        this._cancelBrowserIdleTimer();
        this._cancelBrowserPipShowTimer();
        this._cancelSidebarTransitionFallback();
        this._releaseLayoutFrozenForSidebarTransition();
        if (this._browserPip) {
            this._browserPip.destroy();
            this._browserPip = null;
        }
        if (this.subscription_id !== null) {
            void Promise.resolve(window.taskManagerAPI.unsubscribeTaskUpdate(this.task_id, this.subscription_id)).catch(
                (error) => console.warn('Failed to unsubscribe task view:', error)
            );
        }
        this.subscription_id = null;
        if (this._globalTodosUnsubscribe) {
            try {
                this._globalTodosUnsubscribe();
            } catch (err) {
                console.warn('failed to unsubscribe global todos', err);
            }
            this._globalTodosUnsubscribe = null;
        }
        if (this._taskTodosUnsubscribe) {
            try {
                this._taskTodosUnsubscribe();
            } catch (err) {
                console.warn('failed to unsubscribe task todos', err);
            }
            this._taskTodosUnsubscribe = null;
        }
        // 只退订本视图自己的浏览器事件 / 归因订阅，不影响其他 task-view
        this._unsubscribeBrowserEvents();
        this._unsubscribeAttributionStatus();
        if (this._workspaceChangedHandler) {
            document.removeEventListener('workspace-changed', this._workspaceChangedHandler);
            this._workspaceChangedHandler = null;
        }
        if (this._taskListUpdateHandler) {
            document.removeEventListener('task-list-updated', this._taskListUpdateHandler);
            this._taskListUpdateHandler = null;
        }
        if (this._windowVisibilityHandler) {
            window.removeEventListener('openDesk:visibilityChanged', this._windowVisibilityHandler);
            window.removeEventListener('focus', this._windowVisibilityHandler);
            document.removeEventListener('visibilitychange', this._windowVisibilityHandler);
            this._windowVisibilityHandler = null;
        }
        if (this._historyScrollKeydownHandler) {
            document.removeEventListener('keydown', this._historyScrollKeydownHandler);
            this._historyScrollKeydownHandler = null;
        }
        if (this._historyResizeObserver) {
            this._historyResizeObserver.disconnect();
            this._historyResizeObserver = null;
        }
        if (this._poolSegObserver) {
            this._poolSegObserver.disconnect();
            this._poolSegObserver = null;
        }
        if (this._domSanitizer) {
            this._domSanitizer.disconnect();
            this._domSanitizer = null;
        }
    }

    _renderEmbedded() {
        const padding = this.fullWidthDock ? 'px-[30px]' : 'px-3';
        const attrs = Object.entries(this.inputAttributes ?? {})
            .map(([key, value]) => ` ${key}="${escapeHtml(value)}"`)
            .join('');
        this.innerHTML = `
        <div class="bg-gray-30 h-full flex flex-col" data-agent-input-height-reference data-chat-find-scope tabindex="-1">
            <div class="relative flex-1 overflow-hidden min-h-0">
                <div id="taskview-chat-history" class="w-full h-full overflow-y-auto px-3 pt-3"></div>
                <!-- 滚动控制按钮组 -->
                <div id="taskview-scroll-controls" class="absolute bottom-3 right-5 flex items-center rounded-full shadow hidden">
                    <button
                        id="taskview-prev-user-msg-button"
                        class="flex items-center justify-center px-2.5 h-full text-white transition-all focus:outline-none active:scale-95 od-scroll-ctrl-btn"
                        title="${taskViewT('renderer.taskview.prevUserMessage')}"
                    >
                        <i class="fas fa-chevron-up text-xs"></i>
                        <span class="ml-1 text-[11px]">${taskViewT('renderer.taskview.prevUserMessage')}</span>
                    </button>
                    <div class="w-px h-3.5 bg-white/25"></div>
                    <button
                        id="taskview-next-user-msg-button"
                        class="flex items-center justify-center px-2.5 h-full text-white transition-all focus:outline-none active:scale-95 od-scroll-ctrl-btn"
                        title="${taskViewT('renderer.taskview.nextUserMessage')}"
                    >
                        <i class="fas fa-chevron-down text-xs"></i>
                        <span class="ml-1 text-[11px]">${taskViewT('renderer.taskview.nextUserMessage')}</span>
                    </button>
                    <div class="w-px h-3.5 bg-white/25"></div>
                    <button
                        id="taskview-scroll-to-bottom-button"
                        class="flex items-center justify-center px-2.5 h-full text-white transition-all focus:outline-none active:scale-95 od-scroll-ctrl-btn"
                        title="${taskViewT('renderer.taskview.scrollToBottom')}"
                    >
                        <i class="fas fa-arrow-down text-xs"></i>
                        <span class="ml-1 text-[11px]">${taskViewT('renderer.taskview.scrollToBottom')}</span>
                    </button>
                </div>
            </div>

            <permission-prompt id="task-${this.task_id}-permission" data-task-id="${this.task_id}" class="block ${padding}"></permission-prompt>
            <ask-user-prompt id="task-${this.task_id}-ask-user" data-task-id="${this.task_id}" class="block ${padding}"></ask-user-prompt>
            <exit-plan-mode-prompt id="task-${this.task_id}-exit-plan" data-task-id="${this.task_id}" class="block ${padding}"></exit-plan-mode-prompt>

            <div class="${padding} pb-3 pt-1 shrink-0">
                <message-queue-panel id="message-queue-panel"></message-queue-panel>
                <agent-input id="task-${this.task_id}-input" hide-search${attrs} />
            </div>
        </div>
        `;

        const hc = this.getHistoryContainer();
        if (hc) {
            this._domSanitizer = installDOMSanitizer(hc);
        }
    }

    render() {
        this._conversationJumpInProgress = false;
        // render 会重建整棵子树，缓存的对话历史容器随旧节点一起失效；
        // 不重置的话重挂载后会继续引用已经脱离文档的节点（宽度恒为 0）
        this.history_container = null;
        // 平滑滚动的 scrollend 监听挂在即将被丢弃的旧容器上，重建后永远等不到，
        // 会让跟随一直挂起到兜底定时器；这里随子树重建一并结束。
        this._endSmoothScrollFollowSuspension();
        this._chatFind?.destroy();
        this._chatFind = null;
        this._chatNavigation?.destroy();
        this._chatNavigation = null;
        if (this.isEmbedded) {
            this._renderEmbedded();
            return;
        }

        // 初始宽度同样受聊天区最小宽度约束，避免窄窗口下首次渲染就把聊天区压到 350px 以下
        const initialSidebarWidth = this._workspaceFocusLayout.constrainPanelWidth(`${this._rightSidebarWidth}px`);

        this.innerHTML = `
        <div class="taskview-layout bg-gray-30 h-full flex flex-col">
            <header id="taskview-toolbar" class="w-full"></header>
            <div id="task-${this.task_id}-content-row" class="taskview-content-row flex-1 flex flex-row min-h-0 overflow-hidden relative">
                <div class="flex-1 flex flex-col min-w-0" data-agent-input-height-reference data-chat-find-scope tabindex="-1">
                    <div class="relative flex-1 overflow-hidden">
                        <!-- 对话历史区域 - 可滚动 -->
                        <div id="taskview-chat-history" class="w-full h-full overflow-y-auto px-3 pt-4">
                        </div>
                        <!-- 滚动控制按钮组 -->
                        <div id="taskview-scroll-controls" class="absolute bottom-3 right-8 flex items-center rounded-full shadow hidden">
                            <button
                                id="taskview-prev-user-msg-button"
                                class="flex items-center justify-center px-2.5 h-full text-white transition-all focus:outline-none active:scale-95 od-scroll-ctrl-btn"
                                title="${taskViewT('renderer.taskview.prevUserMessage')}"
                            >
                                <i class="fas fa-chevron-up text-xs"></i>
                                <span class="ml-1 text-[11px]">${taskViewT('renderer.taskview.prevUserMessage')}</span>
                            </button>
                            <div class="w-px h-3.5 bg-white/25"></div>
                            <button
                                id="taskview-next-user-msg-button"
                                class="flex items-center justify-center px-2.5 h-full text-white transition-all focus:outline-none active:scale-95 od-scroll-ctrl-btn"
                                title="${taskViewT('renderer.taskview.nextUserMessage')}"
                            >
                                <i class="fas fa-chevron-down text-xs"></i>
                                <span class="ml-1 text-[11px]">${taskViewT('renderer.taskview.nextUserMessage')}</span>
                            </button>
                            <div class="w-px h-3.5 bg-white/25"></div>
                            <button
                                id="taskview-scroll-to-bottom-button"
                                class="flex items-center justify-center px-2.5 h-full text-white transition-all focus:outline-none active:scale-95 od-scroll-ctrl-btn"
                                title="${taskViewT('renderer.taskview.scrollToBottom')}"
                            >
                                <i class="fas fa-arrow-down text-xs"></i>
                                <span class="ml-1 text-[11px]">${taskViewT('renderer.taskview.scrollToBottom')}</span>
                            </button>
                        </div>
                    </div>

                    <!-- 权限确认浮窗 -->
                    <permission-prompt id="task-${this.task_id}-permission" data-task-id="${this.task_id}" class="block px-[30px]"></permission-prompt>

                    <!-- 用户提问面板 -->
                    <ask-user-prompt id="task-${this.task_id}-ask-user" data-task-id="${this.task_id}" class="block px-[30px]"></ask-user-prompt>

                    <!-- 计划审批面板 -->
                    <exit-plan-mode-prompt id="task-${this.task_id}-exit-plan" data-task-id="${this.task_id}" class="block px-[30px]"></exit-plan-mode-prompt>

                    <!-- 输入区域 -->
                    <div class="px-[30px] pb-3 pt-1">
                        <!-- 消息队列面板 -->
                        <message-queue-panel id="message-queue-panel"></message-queue-panel>
                        <agent-input id="task-${this.task_id}-input" hide-search />
                    </div>
                </div>

                <!-- 右侧边栏拖拽条（data-od-no-longpress：拖拽分割线不参与触摸长按手势） -->
                <div id="task-${this.task_id}-resizer"
                    class="resizer-group taskview-resizer relative shrink-0"
                    data-od-no-longpress="1"
                    style="width: 4px; cursor: col-resize; touch-action: none; display: ${this._rightSidebarExpanded ? '' : 'none'};"
                >
                    <div class="absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 pointer-events-none">
                        <div class="resizer-handle-indicator resizer-blue" style="width: 2px; height: 3rem; border-radius: 9999px; background: #e5e7eb;"></div>
                    </div>
                </div>

                <!-- 右侧边栏（任务产物 / 任务计划 / 变更） -->
                <task-artifacts id="task-${this.task_id}-artifacts" task-id="${this.task_id}" style="display: ${this._rightSidebarExpanded ? '' : 'none'}; width: ${initialSidebarWidth};"></task-artifacts>
            </div>
        </div>
        `;

        this._initRightSidebarResize();

        const hc = this.getHistoryContainer();
        if (hc) {
            this._domSanitizer = installDOMSanitizer(hc);
        }
    }

    _initRightSidebarResize() {
        this._endSidebarResize?.();
        const resizer = this.querySelector(`#task-${this.task_id}-resizer`);
        const rightSidebar = this.querySelector(`#task-${this.task_id}-artifacts`);
        if (!resizer || !rightSidebar) return;

        let isResizing = false;
        let cachedContainerRect = null;
        let resizeRafId = null;
        // 发起拖动的指针：多指同按（触摸屏掌压、第二根手指）时只跟随它
        let pointerId = null;
        const onPointerMove = (e) => {
            if (!isResizing || e.pointerId !== pointerId) return;
            e.preventDefault();
            if (resizeRafId !== null) return;
            resizeRafId = requestAnimationFrame(() => {
                resizeRafId = null;
                if (!isResizing || !cachedContainerRect) return;
                const newWidth = cachedContainerRect.right - e.clientX;
                // 面板上限取两个约束的较小值：容器宽度的 85%，以及为聊天区保留 MIN_CHAT_AREA_WIDTH 后的余量
                const maxWidth = Math.min(
                    cachedContainerRect.width * 0.85,
                    cachedContainerRect.width - MIN_CHAT_AREA_WIDTH - RIGHT_PANEL_RESIZER_WIDTH
                );
                // 容器过窄时上限可能低于默认下限，此时以聊天区约束为准
                const minWidth = Math.min(200, maxWidth);
                if (newWidth < minWidth || newWidth > maxWidth) return;
                rightSidebar.style.width = newWidth + 'px';
                this._rightSidebarWidth = newWidth;
            });
        };

        const endResize = () => {
            isResizing = false;
            pointerId = null;
            cachedContainerRect = null;
            this._endSidebarResize = null;
            if (resizeRafId !== null) {
                cancelAnimationFrame(resizeRafId);
                resizeRafId = null;
            }
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
            rightSidebar.style.pointerEvents = '';
            window.removeEventListener('pointermove', onPointerMove);
            window.removeEventListener('pointerup', onPointerUp);
            window.removeEventListener('pointercancel', onPointerUp);
        };
        const onPointerUp = (e) => {
            if (isResizing && e.pointerId === pointerId) endResize();
        };

        // 统一使用指针事件：触摸屏拖动不会派发 mousemove，只监听鼠标事件时
        // 分割线在触摸/触控笔场景下完全无法拖动
        resizer.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 || isResizing) return;
            e.preventDefault();
            e.stopPropagation();
            const container = this.querySelector(`#task-${this.task_id}-content-row`);
            if (!container) return;
            cachedContainerRect = container.getBoundingClientRect();
            isResizing = true;
            pointerId = e.pointerId;
            this._endSidebarResize = endResize;
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
            rightSidebar.style.pointerEvents = 'none';
            // 挂在 window 上：拖动过程中指针可能移出分割线甚至窗口边界
            window.addEventListener('pointermove', onPointerMove);
            window.addEventListener('pointerup', onPointerUp);
            window.addEventListener('pointercancel', onPointerUp);
        });

        resizer.addEventListener('dblclick', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this._toggleRightSidebar();
        });
    }

    setUpEventListeners() {
        // 为输入框添加事件监听器
        const input_widget = this.querySelector(`#task-${this.task_id}-input`);
        input_widget.taskId = this.task_id;
        this._syncInputTaskWorkspace();
        input_widget.addEventListener('model-changed', async (event) => {
            const modelAlias = event.detail?.model;
            if (modelAlias) {
                try {
                    await window.taskManagerAPI.setTaskModel(this.task_id, modelAlias, event.detail.reasoningEffort);
                } catch (err) {
                    console.error('setTaskModel failed:', err);
                }
                this._contextSizeModel = null;
                await this._refreshModelContextSize(modelAlias);
                this._updateLastUsageRatio();
            }
        });
        const handleSubmission = async (details) => {
            if (taskInitialSubmissions.has(this.task_id)) return false;
            const message = details.message;

            if (window.quickpassAPI && message.trim().startsWith('[[Opendesk')) {
                try {
                    const isQP = await window.quickpassAPI.isQuickPass(message);
                    if (isQP) {
                        const { hasApplications } = await window.quickpassAPI.importQuickPass(message);
                        const scope = hasApplications
                            ? taskViewT('renderer.taskview.quickpass.scope.all')
                            : taskViewT('renderer.taskview.quickpass.scope.base');
                        await window.notificationAPI.sendNotification(
                            'info',
                            taskViewT('renderer.taskview.quickpass.settingsTitle'),
                            taskViewT('renderer.taskview.quickpass.success'),
                            taskViewT('renderer.taskview.quickpass.successDetail', { scope })
                        );
                        window.globalControlAPI.openHomePage();
                        return true;
                    }
                } catch (err) {
                    await window.notificationAPI.sendNotification(
                        'error',
                        taskViewT('renderer.taskview.quickpass.failedTitle'),
                        taskViewT('renderer.taskview.quickpass.failedDetail'),
                        err.message || String(err)
                    );
                    return false;
                }
            }

            if (await this._isActiveGoalRunningNow()) {
                this.addToMessageQueue(details);
                return true;
            }

            return this._submitInputMessage(details);
        };
        input_widget.addEventListener('submit', (event) => {
            const submission = handleSubmission(event.detail);
            event.respondWith?.(submission);
        });

        input_widget.addEventListener('steer', (event) => {
            void this._submitSteeringInput(event.detail);
        });

        // 监听消息队列事件
        input_widget.addEventListener('queue', (event) => {
            this.addToMessageQueue(event.detail);
        });

        // 设置消息队列面板的回调
        const queuePanel = this.querySelector('#message-queue-panel');
        if (queuePanel) {
            queuePanel.setCallbacks(
                (id) => this.sendQueueMessageImmediately(id),
                (item) => this.editQueueMessage(item),
                (id) => this.removeFromMessageQueue(id),
                (id, targetIndex) => this.reorderMessageQueue(id, targetIndex),
                (id) => this.pinTopQueueMessage(id)
            );
        }

        const chatHistory = this.querySelector('#taskview-chat-history');
        this._chatFind?.destroy();
        // 搜索复用当前会话的完整内存记录；命中旧消息时，先补载 DOM，再由搜索控制器定位。
        this._chatFind = new ChatFind(chatHistory, {
            // 使用回调读取最新列表，而非只搜索已经渲染出来的消息。
            getMessages: () => this._historyMessages,
            ensureMessage: (messageId) => this._ensureHistoryLoadedThroughMessage(messageId),
            // 暂停底部自动跟随，避免搜索定位被持续生成的新内容打断。
            pauseFollow: () => {
                this.setAutoScrollingToBottom(false);
                this._cancelPendingScrollFollow();
            },
            translate: (key, params) => taskViewT(key, params)
        });
        this._chatNavigation?.destroy();
        this._chatNavigation = new ChatNavigation(chatHistory, {
            navigate: (messageId) => this._navigateConversation(messageId),
            translate: (key, params) => taskViewT(key, params),
            refresh: () => this._getConversationStops()
        });
        this._chatNavigation.setStops(this._getConversationStops());
        chatHistory.addEventListener('scrollend', () => {
            this._conversationJumpInProgress = false;
        });
        chatHistory.addEventListener('scroll', () => {
            if (this._programmaticScrolling) return;
            // Keep streamed output detached until the navigation scroll has completed.
            if (this._conversationJumpInProgress) return;
            // 平滑滚动动画自身产生的 scroll 不是用户意图，跳过锚点加载与 detach 判定：
            // 动画刚锁定了底部跟随，若被这里的 else 分支当成「手动离开底部」而解掉，
            // 控制条会在动画过程中闪现，锁定也白设了。
            if (this._smoothScroll) return;
            if (chatHistory.scrollTop <= TASKVIEW_HISTORY_TOP_LOAD_THRESHOLD_PX) {
                this._loadOlderHistoryFromScroll();
            }
            const scrollBottom = chatHistory.scrollTop + chatHistory.clientHeight;
            const distanceToBottom = Math.abs(chatHistory.scrollHeight - scrollBottom);
            // 使用更宽松的阈值避免因内容增长导致的误 detach
            if (distanceToBottom < 80) {
                // A small upward gesture must not immediately reattach at the bottom.
                if (this._lastUserScrollDirection < 0 && this._hasRecentUserScrollIntent()) return;
                if (!this.auto_scrolling_to_bottom) {
                    this.setAutoScrollingToBottom(true);
                }
            } else if (this._hasRecentUserScrollIntent()) {
                // 仅在用户主动滚动（滚轮/触控板/触摸）时解除锁定，避免缩放等引起的
                // 被动 scroll（页面 zoom 会调整 scrollTop）被误判为手动离开底部
                if (this.auto_scrolling_to_bottom) {
                    this.setAutoScrollingToBottom(false);
                }
            }
        });

        // wheel 事件用于检测用户手动滚轮/触摸板操作，直接解锁
        // wheel 事件不受 _programmaticScrolling 影响，可解决 AI 快速输出时
        // 用户滚动被长时间屏蔽的问题
        chatHistory.addEventListener(
            'wheel',
            (e) => {
                // 忽略浏览器缩放/捏合手势（Ctrl/⌘ + 滚轮、触控板捏合），
                // 缩放不应改变“锁定底部自动更新”的状态
                if (e.ctrlKey || e.metaKey) return;
                if (e.deltaY !== 0 && nestedScrollerConsumesWheel(chatHistory, e)) return;
                if (e.deltaY !== 0) {
                    this._markUserScrollIntent(Math.sign(e.deltaY));
                }
                // 向上滚动（deltaY < 0）→ 解锁；向下滚动到底部 → 重新锁定
                if (e.deltaY < 0) {
                    // Unlock before native scrolling; a queued render must not win the race.
                    if (chatHistory.scrollTop > 0 && this.auto_scrolling_to_bottom) {
                        this.setAutoScrollingToBottom(false);
                    }
                } else if (e.deltaY > 0) {
                    // 向下滚动，如果已经接近底部则重新锁定
                    const scrollBottom = chatHistory.scrollTop + chatHistory.clientHeight;
                    const distanceToBottom = Math.abs(chatHistory.scrollHeight - scrollBottom);
                    if (distanceToBottom < 80 && !this.auto_scrolling_to_bottom) {
                        this.setAutoScrollingToBottom(true);
                    }
                }
            },
            { passive: true }
        );
        // 触摸滚动视为用户主动滚动；仅在真实移动（touchmove）时标记，
        // 避免纯点击（touchstart 无位移）留下滚动意图痕迹
        chatHistory.addEventListener('touchmove', () => this._markUserScrollIntent(), { passive: true });
        // 聊天区尺寸变化（放大预览时侧边栏展开/收起、预览卡片加载、窗口缩放等引起
        // 的布局变化）会使视图偏离底部；锁定底部时重新滚到底部，避免“锁定但不在底部”
        // 的失效。重复调用 setUpEventListeners 时先释放旧观察器，避免累积
        if (this._historyResizeObserver) {
            this._historyResizeObserver.disconnect();
            this._historyResizeObserver = null;
        }
        if (typeof window.ResizeObserver === 'function') {
            let lastHistoryWidth;
            this._historyResizeObserver = new window.ResizeObserver(([entry] = []) => {
                // 宽度变化会改变文件卡片的换行行数，重新判断是否需要折叠
                const width = entry?.contentRect?.width;
                if (width && width !== lastHistoryWidth) this._syncTurnFilesCards(chatHistory);
                lastHistoryWidth = width;
                if (this.auto_scrolling_to_bottom) {
                    this.tryScrollToEnd();
                }
            });
            this._historyResizeObserver.observe(chatHistory);
        }
        // 命中右侧滚动条区域的拖拽（鼠标）视为滚动意图，覆盖滚动条拖动场景
        chatHistory.addEventListener('pointerdown', (e) => {
            // 触控笔（pen）在内容区按下基本为绘制/拖动，且可能不派发 touchmove，直接视为滚动意图
            if (e.pointerType === 'pen') {
                this._markUserScrollIntent();
                return;
            }
            const rect = chatHistory.getBoundingClientRect();
            if (e.clientX - rect.left >= chatHistory.clientWidth) {
                this._markUserScrollIntent();
            }
        });
        // 键盘滚动（PageUp/PageDown/方向键/Home/End/空格）同样视为用户主动滚动；
        // 挂到 document 以覆盖聊天区无焦点时的滚动，输入区域（textarea/input/可编辑）内除外
        // 防御性清理：setUpEventListeners 可能被重复调用（如实例重挂载），避免 document 监听累积
        if (this._historyScrollKeydownHandler) {
            document.removeEventListener('keydown', this._historyScrollKeydownHandler);
        }
        this._historyScrollKeydownHandler = (e) => {
            if (e.ctrlKey || e.metaKey) return; // Ctrl/⌘+方向键为跳词，⌘+± 为缩放
            const target = e.target;
            if (target?.closest?.('.od-chat-nav')) return;
            if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable)) {
                return;
            }
            // 焦点位于预览区域（右侧边栏/画中画）时，键盘滚动作用于预览自身，
            // 不应标记为聊天区滚动意图（否则放大预览时滚动预览内容会误解除底部锁定）
            if (this._isKeydownInPreviewArea(target)) {
                return;
            }
            const key = e.key;
            if (
                key === 'PageUp' ||
                key === 'PageDown' ||
                key === 'Home' ||
                key === 'End' ||
                key === ' ' ||
                key.startsWith('Arrow')
            ) {
                this._markUserScrollIntent();
            }
        };
        document.addEventListener('keydown', this._historyScrollKeydownHandler);

        this._poolSegRaf = null;
        const initPoolSegIndicators = () => {
            chatHistory.querySelectorAll('.pool-seg').forEach((seg) => {
                const indicator = seg.querySelector('.pool-seg-indicator');
                const active = seg.querySelector('.pool-seg-btn.active');
                // 历史子项启用 content-visibility:auto 后，视口外卡片是"跳过"态，
                // 读取 offset 会得到 0；此时不能把 0 写进指示器（否则滚回可见时
                // 指示器丢失），等卡片真实渲染后由点击/下次变更重新定位。
                if (indicator && active && active.offsetWidth > 0) {
                    indicator.style.left = active.offsetLeft + 'px';
                    indicator.style.width = active.offsetWidth + 'px';
                }
            });
        };
        this._poolSegObserver = new MutationObserver(() => {
            // 流式输出期间跳过布局计算，避免频繁 forced reflow 导致抖动
            if (this.task_status === 'running') return;
            if (this._poolSegRaf) return;
            this._poolSegRaf = requestAnimationFrame(() => {
                this._poolSegRaf = null;
                initPoolSegIndicators();
            });
        });
        this._poolSegObserver.observe(chatHistory, { childList: true, subtree: true });

        chatHistory.addEventListener('click', (e) => {
            const tabBtn = e.target.closest('.pool-seg-btn[data-pool-filter]');
            if (!tabBtn) return;
            const card = tabBtn.closest('.subtask-pool-card');
            if (!card) return;
            const filter = tabBtn.dataset.poolFilter;

            card.querySelectorAll('.pool-seg-btn').forEach((btn) => btn.classList.remove('active'));
            tabBtn.classList.add('active');

            const seg = tabBtn.closest('.pool-seg');
            const indicator = seg ? seg.querySelector('.pool-seg-indicator') : null;
            if (indicator) {
                indicator.style.left = tabBtn.offsetLeft + 'px';
                indicator.style.width = tabBtn.offsetWidth + 'px';
            }

            card.querySelectorAll('[data-pool-task-idx]').forEach((row) => {
                const status = row.dataset.poolTaskStatus;
                if (filter === 'all') {
                    row.style.display = '';
                } else if (filter === 'running') {
                    row.style.display = status === 'running' || status === 'retrying' ? '' : 'none';
                } else if (filter === 'success') {
                    row.style.display = status === 'success' ? '' : 'none';
                } else if (filter === 'fail') {
                    row.style.display = status === 'fail' ? '' : 'none';
                }
            });
        });

        chatHistory.addEventListener('click', (e) => {
            const img = e.target.closest('.od-user-image-thumb');
            if (!img) return;
            e.stopPropagation();
            showImageLightbox(img.src);
        });

        // 右键菜单：用户消息气泡 → 完整消息菜单；编辑态 → 只留编辑框的编辑菜单；
        // 其他区域（assistant 消息 / 终端工具等）有选中文本 → 复制选中内容菜单
        chatHistory.addEventListener('contextmenu', (e) => this._handleChatHistoryContextMenu(e));

        const scrollButton = this.querySelector('#taskview-scroll-to-bottom-button');
        scrollButton.addEventListener('click', () => {
            this.smoothScrollToEnd();
        });

        const prevUserMsgButton = this.querySelector('#taskview-prev-user-msg-button');
        prevUserMsgButton.addEventListener('click', () => {
            this._scrollToUserMessage('prev');
        });

        const nextUserMsgButton = this.querySelector('#taskview-next-user-msg-button');
        nextUserMsgButton.addEventListener('click', () => {
            this._scrollToUserMessage('next');
        });
    }

    /**
     * 聊天区右键分发。编辑态下必须放行：编辑框的剪切/复制/粘贴/全选菜单由注入脚本自绘，
     * 叠加一层消息菜单会盖住它，且消息级动作对当前编辑没有意义。
     */
    _handleChatHistoryContextMenu(e) {
        // Web 链接命中时优先放行给 task-view 元素层的链接专用菜单（复制链接地址等），
        // 避免被下方消息/选中菜单的 stopPropagation 拦截
        if (e.target.closest('a[href]')) return;
        const bubble = e.target.closest('.od-user-msg');
        if (bubble) {
            if (bubble.classList.contains('od-user-msg-editing')) return;
            const container = bubble.closest('.od-user-msg-container');
            if (!container?.dataset?.messageId) return;
            e.preventDefault();
            e.stopPropagation();
            TaskView._showUserMsgContextMenu(e.clientX, e.clientY, bubble, container);
            return;
        }
        const selectedText = window.getSelection()?.toString().trim() || '';
        if (!selectedText) return;
        e.preventDefault();
        e.stopPropagation();
        TaskView._showSelectionContextMenu(e.clientX, e.clientY, selectedText);
    }

    static _userMsgContextMenuOwner = null;

    static _dismissUserMsgContextMenu() {
        TaskView._userMsgContextMenuOwner = null;
        document.getElementById('od-user-msg-ctx')?.remove();
        document.removeEventListener('mousedown', TaskView._userMsgCtxDismissHandler);
    }

    static _userMsgCtxDismissHandler = (e) => {
        if (!e.target.closest('#od-user-msg-ctx')) {
            TaskView._dismissUserMsgContextMenu();
        }
    };

    static _dismissSelectionContextMenu() {
        document.getElementById('od-selection-ctx')?.remove();
        document.removeEventListener('mousedown', TaskView._selectionCtxDismissHandler);
    }

    static _selectionCtxDismissHandler = (e) => {
        if (!e.target.closest('#od-selection-ctx')) {
            TaskView._dismissSelectionContextMenu();
        }
    };

    static _showSelectionContextMenu(x, y, selectedText) {
        TaskView._dismissSelectionContextMenu();
        TaskView._dismissUserMsgContextMenu();

        const dark = document.documentElement.dataset.theme === 'dark' || document.body.dataset.theme === 'dark';
        const menu = document.createElement('div');
        menu.id = 'od-selection-ctx';
        menu.className = 'ctx-menu' + (dark ? ' ctx-menu-dark' : '');
        menu.style.minWidth = '160px';
        menu.style.left = `${x}px`;
        menu.style.top = `${y}px`;

        menu.innerHTML = `<button class="ctx-item" data-action="copy"><span class="ctx-icon-sm">${COPY_ICON_SVG}</span><span class="ctx-label">${taskViewT('renderer.taskview.menu.copy')}</span></button>`;

        document.body.appendChild(menu);

        requestAnimationFrame(() => {
            const margin = 14;
            const rect = menu.getBoundingClientRect();
            const left = Math.min(Math.max(margin, x), Math.max(margin, window.innerWidth - rect.width - margin));
            const top = Math.min(Math.max(margin, y), Math.max(margin, window.innerHeight - rect.height - margin));
            menu.style.left = `${left}px`;
            menu.style.top = `${top}px`;
        });

        menu.querySelector('[data-action="copy"]')?.addEventListener('click', () => {
            navigator.clipboard.writeText(selectedText).catch(() => {});
            TaskView._dismissSelectionContextMenu();
        });

        document.addEventListener('mousedown', TaskView._selectionCtxDismissHandler);
    }

    static _showUserMsgContextMenu(x, y, bubble, messageContainer) {
        TaskView._dismissUserMsgContextMenu();
        TaskView._dismissSelectionContextMenu();

        const taskView = bubble.closest('task-view');
        TaskView._userMsgContextMenuOwner = taskView;
        const messageId = messageContainer?.dataset?.messageId || '';
        const canRewind = !!taskView?.task_id && !!messageId && !!window.taskManagerAPI?.rewindToUserMessage;
        const canResend =
            !!taskView?.task_id &&
            !!messageId &&
            !!window.taskManagerAPI?.getFullTask &&
            !!window.taskManagerAPI?.submitMessage;
        const dark =
            taskView?.dataset?.theme === 'dark' ||
            document.documentElement.dataset.theme === 'dark' ||
            document.body.dataset.theme === 'dark';
        const menu = document.createElement('div');
        menu.id = 'od-user-msg-ctx';
        menu.className = 'ctx-menu' + (dark ? ' ctx-menu-dark' : '');
        menu.style.minWidth = '196px';
        menu.style.maxWidth = '280px';
        menu.style.left = `${x}px`;
        menu.style.top = `${y}px`;

        const items = [
            { id: 'copy', icon: COPY_ICON_SVG, label: taskViewT('renderer.taskview.menu.copy') },
            { id: 'copy-plain', icon: CTX_FONT_ICON_SVG, label: taskViewT('renderer.taskview.menu.copyPlain') },
            { id: 'select-all', icon: CTX_SELECT_ALL_ICON_SVG, label: taskViewT('renderer.taskview.menu.selectAll') },
            {
                id: 'edit',
                icon: EDIT_ICON_SVG,
                label: taskViewT('renderer.taskview.menu.edit'),
                hint: taskViewT('renderer.taskview.menu.editHint'),
                separatorBefore: true,
                disabled: !canRewind
            },
            {
                id: 'continue-from',
                icon: CONTINUE_FROM_HERE_ICON_SVG,
                label: taskViewT('renderer.taskview.action.continueFromHere'),
                hint: taskViewT('renderer.taskview.menu.continueHint'),
                disabled: !canRewind
            },
            {
                id: 'resend',
                icon: RESEND_ICON_SVG,
                label: taskViewT('renderer.taskview.action.resend'),
                hint: taskViewT('renderer.taskview.menu.resendHint'),
                disabled: !canResend
            }
        ];

        const buttonsHtml = items
            .map((item) => {
                const sep = item.separatorBefore ? '<div class="ctx-divider"></div>' : '';
                const cls = 'ctx-item' + (item.disabled ? ' disabled' : '');
                const disabled = item.disabled ? ' disabled aria-disabled="true"' : '';
                const hint = item.hint ? ` data-hint="${escapeHtml(item.hint)}"` : '';
                return `${sep}<button class="${cls}" data-action="${item.id}"${hint}${disabled}><span class="ctx-icon-sm">${item.icon}</span><span class="ctx-label">${escapeHtml(item.label)}</span></button>`;
            })
            .join('');
        menu.innerHTML = `${buttonsHtml}<div class="ctx-hint" data-role="hint"></div>`;

        document.body.appendChild(menu);

        requestAnimationFrame(() => {
            const margin = 14;
            const rect = menu.getBoundingClientRect();
            const left = Math.min(Math.max(margin, x), Math.max(margin, window.innerWidth - rect.width - margin));
            const top = Math.min(Math.max(margin, y), Math.max(margin, window.innerHeight - rect.height - margin));
            menu.style.left = `${left}px`;
            menu.style.top = `${top}px`;
        });

        const hintEl = menu.querySelector('[data-role="hint"]');
        menu.querySelectorAll('[data-action]').forEach((btn) => {
            btn.addEventListener('mouseenter', () => {
                if (btn.disabled || !btn.dataset.hint || !hintEl) return;
                hintEl.textContent = btn.dataset.hint;
                hintEl.classList.add('visible');
            });
            btn.addEventListener('mouseleave', () => {
                if (btn.disabled || !btn.dataset.hint || !hintEl) return;
                hintEl.textContent = '';
                hintEl.classList.remove('visible');
            });
        });

        menu.querySelector('[data-action="copy"]')?.addEventListener('click', () => {
            const sel = window.getSelection();
            if (sel && sel.toString().trim().length > 0) {
                document.execCommand('copy');
            } else {
                navigator.clipboard.writeText(bubble.textContent || '').catch(() => {});
            }
            TaskView._dismissUserMsgContextMenu();
        });

        menu.querySelector('[data-action="copy-plain"]')?.addEventListener('click', () => {
            navigator.clipboard.writeText(bubble.textContent || '').catch(() => {});
            TaskView._dismissUserMsgContextMenu();
        });

        menu.querySelector('[data-action="select-all"]')?.addEventListener('click', () => {
            const range = document.createRange();
            range.selectNodeContents(bubble);
            const s = window.getSelection();
            s.removeAllRanges();
            s.addRange(range);
            TaskView._dismissUserMsgContextMenu();
        });

        menu.querySelector('[data-action="edit"]')?.addEventListener('click', () => {
            TaskView._dismissUserMsgContextMenu();
            if (!taskView || !messageId) return;
            taskView._handleEditUserMessage(messageId);
        });

        menu.querySelector('[data-action="continue-from"]')?.addEventListener('click', () => {
            TaskView._dismissUserMsgContextMenu();
            taskView?._handleResubmitUserMessage(messageId);
        });

        menu.querySelector('[data-action="resend"]')?.addEventListener('click', () => {
            TaskView._dismissUserMsgContextMenu();
            taskView?._handleResendUserMessage(messageId);
        });

        document.addEventListener('mousedown', TaskView._userMsgCtxDismissHandler);
    }
}

customElements.define('task-view', TaskView);
