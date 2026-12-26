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

import { ENTER_KEY_ICON_SVG, SHIFT_KEY_ICON_SVG, CTRL_KEY_ICON_SVG } from '../../common/utils/keys.ts';
import { showImageLightbox } from './imageLightbox.js';
import { subscribePluginSlashCommands } from '../pluginCommandsSubscription.js';
import { escapeHtml } from '../../common/utils/escape.js';
import { hasPowerPointClipboardText } from '../../common/clipboard.js';
import { getChatImageMimeType } from '../../common/chat-image-attachment.js';
import { NativeBridgeProxy } from '../../platforms/bridges/renderer.ts';
import { createRendererTranslator, resolveRendererLocale } from '../locale.ts';
import {
    createTranslatorForSkillMgr,
    getBuiltinSkillDescription
} from '../../main/applications/skillmgr/locale/renderer.js';
import {
    getSlashCommands,
    filterSlashCommands,
    executeSlashCommand,
    refreshPluginSlashCommands
} from './slash-command.ts';
import { bindModelPicker } from './model-picker.js';
import {
    bindDropdownSelects,
    closeDropdownSelect,
    renderDropdownSelect,
    updateDropdownSelect
} from './dropdown-select.js';
import { renderDropdownPanel, renderDropdownSearch } from '../utils/dropdown-list.js';
import { scrollMovesAnchor } from '../utils/popover-anchor-scroll.js';
import { fixedLayerOrigin, visibleViewportRect } from '../utils/window-frame.js';
import { notifySettingSaveFailed, notifySettingSideEffectFailures } from '../utils/setting-side-effect-notice.ts';
import { clearTaskDraft, loadTaskDraft, reportTaskDraftPresence, saveTaskDraft } from '../utils/task-draft-storage.ts';
import { getModelIconTile, getEffortIconSVG } from '../utils/model-picker-icons.js';
import { initFeatureState, isApplicationDisabledByFeature, isFeatureDisabled, onFeaturesChanged } from '../features.js';
import { normalizeImageDataUrlToPng } from './image-normalize.js';
import { awaitTaskInputReply, TASK_INPUT_TIMEOUT_MS, TaskInputTimeoutError } from '../utils/submit-task-input.js';

/** 草稿持久化的防抖间隔：输入停顿后落盘，避免每次按键同步写 localStorage */
const TASK_DRAFT_SAVE_DEBOUNCE_MS = 500;

/** 技能预览卡收起延迟：留出指针从列表项跨越间隙移动到预览卡的时间 */
const SKILL_PREVIEW_HIDE_DELAY_MS = 140;

const fallbackSupportedFileExtensions = [
    'doc',
    'docx',
    'xls',
    'xlsx',
    'csv',
    'pptx',
    'odt',
    'odp',
    'ods',
    'pdf',
    'ofd',
    'rtf',
    'txt',
    'md',
    'log',
    'json'
];
const bridgeProxy = new NativeBridgeProxy();

function getFileName(filePath) {
    return (
        String(filePath || '')
            .split(/[\\/]/)
            .pop() || ''
    );
}

function getFileExtension(filePath) {
    const fileName = getFileName(filePath);
    const dotIndex = fileName.lastIndexOf('.');
    if (dotIndex < 0 || dotIndex === fileName.length - 1) {
        return '';
    }
    return fileName.slice(dotIndex + 1).toLowerCase();
}

/** 模块级语音可用性缓存，避免每个 AgentInput 实例重复异步检查 */
let _speechAvailableCache = null;
let _speechCheckPromise = null;

async function getSpeechAvailable() {
    if (_speechAvailableCache !== null) return _speechAvailableCache;
    if (_speechCheckPromise) return _speechCheckPromise;
    _speechCheckPromise = (async () => {
        try {
            const kit = await bridgeProxy.getSpeechKit();
            _speechAvailableCache = await kit.available();
        } catch {
            _speechAvailableCache = false;
        }
        return _speechAvailableCache;
    })();
    return _speechCheckPromise;
}

function detectSystemSpeechLocale() {
    return resolveRendererLocale();
}

async function getConfiguredSpeechLocale() {
    try {
        const settingObj = await window.settingAPI?.loadSettingObject?.();
        return resolveRendererLocale(settingObj);
    } catch {
        /* fall back to system locale */
    }
    return detectSystemSpeechLocale();
}

const SKILL_PASTEL_COLORS = [
    { bg: '#EBF3FE', text: '#5B8DEF' },
    { bg: '#FEF1E6', text: '#E8935A' },
    { bg: '#E7F6EA', text: '#4CAF6E' },
    { bg: '#F2E8FD', text: '#9B6DD7' },
    { bg: '#FDE9E9', text: '#E06060' },
    { bg: '#E5F7F4', text: '#3DB49E' },
    { bg: '#FFF7E0', text: '#D4A028' },
    { bg: '#FBE5EE', text: '#D45D8A' }
];

function getSkillPastel(name) {
    let hash = 0;
    for (let i = 0; i < (name || '').length; i++) hash = ((hash << 5) - hash + name.charCodeAt(i)) | 0;
    return SKILL_PASTEL_COLORS[Math.abs(hash) % SKILL_PASTEL_COLORS.length];
}

function getSkillInitial(name) {
    if (!name) return '⚡';
    const first = name.charAt(0).toUpperCase();
    return /[A-Z0-9\u4e00-\u9fff]/.test(first) ? first : '⚡';
}

/**
 * 更新系统设置中的 default_model 和指定模型的 reasoning_effort。
 * 只修改需要变更的字段，其余保持不变。
 */
async function updateSettingForModelChange(modelAlias, reasoningEffort, options = {}) {
    try {
        if (!modelAlias || !window.settingAPI?.updateModelSettings) return;
        const { data, sideEffectFailures } = await window.settingAPI.updateModelSettings({
            kind: 'preference',
            alias: modelAlias,
            useAsDefault: options.updateDefaultModel !== false,
            ...(options.updateReasoningEffort !== false && reasoningEffort !== undefined ? { reasoningEffort } : {})
        });
        notifySettingSideEffectFailures(sideEffectFailures, createRendererTranslator(data));
    } catch (err) {
        // 保存失败会让「切模型 / 改推理档位」在重启后回退，必须让用户看到
        console.warn('Failed to persist model/effort setting:', err);
        notifySettingSaveFailed(err);
    }
}

function isChatModel(model) {
    return model?.model_type !== 'embedding';
}

function filterChatModels(models) {
    return (models || []).filter(isChatModel);
}

/**
 * 模型列表 = 用户配置模型 + 内置虚拟模型（如账号内置模型 opendesk/auto）。
 * builtin_models 随 setting.json 持久化，登录时由主进程拉取刷新。
 */
export function mergeBuiltinModels(settingObj) {
    return filterChatModels([...(settingObj.models || []), ...(settingObj.builtin_models || [])]);
}

// --- SVG icon tiles for toolbar (scheme E: soft-colored tiles) ---

const MODE_SVG = {
    standard: '<path d="M9 2 4 9h3.5l-1 5L12 7H8.5l.5-5Z"/>',
    readonly: '<rect x="3.5" y="7" width="9" height="6" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>',
    plan: '<path d="M5 2.5h6v2H5z"/><path d="M4 4.5h8a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1Z"/><path d="M5.5 8h5M5.5 10.5h3"/>',
    solo: '<path d="M4.5 5a2 2 0 0 0-2 2v2.5a2 2 0 0 0 2 2c.7 0 1.2-.3 1.4-.9l.2-.6h3.8l.2.6c.2.6.7.9 1.4.9a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-7Z"/><path d="M6 8.5h2M7 7.5v2"/><circle cx="10" cy="7.5" r=".7" fill="currentColor" stroke="none"/><circle cx="10" cy="9.5" r=".7" fill="currentColor" stroke="none"/>',
    unlimited:
        '<path d="M4.5 5C2.5 5 1.5 6.3 1.5 8s1 3 3 3c2.5 0 3.5-3 3.5-3s1-3 3.5-3c2 0 3 1.3 3 3s-1 3-3 3c-2.5 0-3.5-3-3.5-3S7 5 4.5 5Z"/>'
};

function getModeIconTile(modeId) {
    const svgPath = MODE_SVG[modeId];
    if (!svgPath) return '';
    return `<span class="agent-icon-tile mode-${modeId}"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${svgPath}</svg></span>`;
}

const SKILL_ICON_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3L12 3Z"/><path d="M5 3v4"/><path d="M19 17v4"/><path d="M3 5h4"/><path d="M17 19h4"/></svg>';

/**
 * 主页 AgentInput 草稿（文本 + 图片附件 + 文件附件），在组件销毁/重建之间持久化。
 * 首页输入框没有 taskId，无法走 task-draft-storage 落盘，模块级内存变量在页面存活期间即可完成恢复。
 * 与任务草稿保持一致：图片以 dataUrl 保存，文件路径为瞬态引用，恢复时经 attachFilePaths 重新校验。
 * restoringFilePaths 标记文件路径的异步恢复是否仍在进行：恢复未完成时组件再次被销毁（切走），
 * 断连保存需合并这批待恢复路径，避免覆盖为空导致永久丢失。
 */
let _homeDraft = { text: '', images: [], filePaths: [], restoringFilePaths: false };
let _homeSubmission;
const pendingDrafts = new Map();

function matchesSubmittedDraft(draft, request) {
    return (
        draft.text === request.text &&
        draft.filePaths.length === request.filePaths.length &&
        draft.filePaths.every((item, i) => item === request.filePaths[i]) &&
        draft.images.length === request.images.length &&
        draft.images.every((item, i) => item.dataUrl === request.images[i])
    );
}

/** 输入框最小高度（px），对应 class 的 min-h-14。 */
const INPUT_MIN_HEIGHT = 56;
/** 输入框绝对上限高度（px），对应 class 的 max-h-60，防止对话框很大时输入框无限增长。 */
const INPUT_ABSOLUTE_MAX_HEIGHT = 240;
/** 整个输入组件相对宿主可用高度的上限比例。 */
const INPUT_AREA_HEIGHT_RATIO = 0.5;

let activeSpeechInput;

async function releaseSpeechKit(input) {
    try {
        await input.kit?.release();
    } catch (error) {
        console.error('[speech] release failed:', error);
    } finally {
        activeSpeechInput = undefined;
    }
}

class SpeechAgentInput extends HTMLElement {
    get speechRecording() {
        return this._speechInput?.recording === true;
    }

    async toggleSpeechInput(textarea, button, { isBlocked, idlePlaceholder } = {}) {
        if (!textarea) return;
        if (this.speechRecording) {
            await this.finishSpeechInput(this._speechInput);
            return;
        }
        if (activeSpeechInput || isBlocked?.()) return;

        const input = {
            textarea,
            button,
            baseText: textarea.value.trim(),
            idlePlaceholder: idlePlaceholder ?? textarea.placeholder,
            idleTitle: button?.title,
            recording: false
        };
        this._speechInput = input;
        activeSpeechInput = input;
        try {
            const kit = await bridgeProxy.getSpeechKit();
            if (!(await kit.available()) || this._speechInput !== input) return;
            const locale = await getConfiguredSpeechLocale();
            if (this._speechInput !== input) return;
            input.kit = kit;
            await kit.initialize(locale);
            if (this._speechInput !== input) return;
            await kit.start();
            if (this._speechInput !== input) return;

            input.recording = true;
            const translate = this.t?.bind(this) ?? createRendererTranslator();
            if (button) {
                button.classList.add('speech-recording');
                button.title = translate('renderer.agentInput.recording.stopTitle');
            }
            const listening = translate('renderer.agentInput.recording.listening');
            textarea.placeholder = listening;
            const overlay = this.querySelector('#agent-input-placeholder');
            if (overlay) overlay.textContent = listening;
            this.updateInputState?.();
            input.timer = setInterval(() => void this.pollSpeechInput(input), 200);
        } catch (error) {
            console.error('[speech] start failed:', error);
            if (input.recording) this.releaseSpeechInput();
        } finally {
            if (!input.recording) {
                if (this._speechInput === input) this.releaseSpeechInput();
                await releaseSpeechKit(input);
            }
        }
    }

    async pollSpeechInput(input) {
        if (input.polling || input.stopping || this._speechInput !== input) return;
        input.polling = true;
        try {
            const result = await input.kit.peek();
            if (input.stopping || this._speechInput !== input || !result) return;
            if (result.content) this.fillSpeechText(input, result.content, true);
            if (result.finished) await this.finishSpeechInput(input);
        } catch {
            // A failed preview can be retried on the next poll.
        } finally {
            input.polling = false;
        }
    }

    async finishSpeechInput(input) {
        if (input.stopping) return;
        input.stopping = true;
        clearInterval(input.timer);
        try {
            const text = await input.kit.stop();
            if (this._speechInput === input) this.fillSpeechText(input, text, false);
        } catch (error) {
            console.error('[speech] stop failed:', error);
        } finally {
            try {
                if (this._speechInput === input) this.releaseSpeechInput();
            } finally {
                await releaseSpeechKit(input);
            }
        }
    }

    releaseSpeechInput() {
        const input = this._speechInput;
        if (!input) return;
        this._speechInput = undefined;
        clearInterval(input.timer);
        if (!input.recording) return;
        // An unfinished start or stop releases the kit when its native call settles.
        if (!input.stopping) void releaseSpeechKit(input);

        const { button, textarea, idlePlaceholder, idleTitle } = input;
        if (button) {
            button.classList.remove('speech-recording');
            button.title = idleTitle;
        }
        textarea.placeholder = this.getInputPlaceholder?.() ?? idlePlaceholder;
        textarea.classList.remove('speech-interim');
        const overlay = this.querySelector('#agent-input-placeholder');
        if (overlay) overlay.innerHTML = this.buildPlaceholderHTML();
        this.updateInputState?.();
    }

    fillSpeechText({ textarea, baseText }, text, interim) {
        const trimmed = (text || '').trim();
        if (trimmed) {
            textarea.value = baseText ? `${baseText} ${trimmed}` : trimmed;
        } else if (!interim) {
            textarea.value = baseText;
        }
        textarea.classList.toggle('speech-interim', interim && !!trimmed);
        this.ensureInputExpanded();
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        textarea.focus();
        const len = textarea.value.length;
        textarea.setSelectionRange(len, len);
        this.updateSendButtonState?.();
    }
}

class AgentInput extends SpeechAgentInput {
    constructor() {
        super();
        this.attachedFilePaths = [];
        /** @type {{ dataUrl: string, name: string }[]} */
        this.attachedImages = [];
        this.isDisabled = false;
        /** 是否因为没有选择模型而禁用 */
        this.isModelNotSelected = false;
        /** 任务是否正在运行（用于消息队列提示） */
        this.isRunning = false;
        this.runningInputMode = 'queue';
        this.followUpBehavior = 'queue';
        this.showStopButton = false;
        this.onStopCallback = null;
        this.slashCommandExecuting = false;
        /** @type {{ alias: string, model_name: string }[]} */
        this.availableModels = [];
        /** @type {Record<string, boolean>} alias → 是否支持视觉 */
        this.visionMap = {};
        /** @type {Record<string, string[]>} alias → 支持的推理档位（存储值列表，含 '' 默认项） */
        this.modelEffortsMap = {};
        this.selectedModel = '';
        this.selectedReasoningEffort = '';
        this._hasExplicitReasoningEffort = false;
        this.defaultModelAlias = '';
        /** @type {{ id: string, name: string, description: string, icon: string, color: string }[]} */
        this.availableModes = [];
        this.selectedModeId = '';
        this.defaultModeId = '';
        /** @type {{ id: string, name: string, description: string }[]} */
        this.availableSkills = [];
        this.skillPanelOpen = false;
        this.skillSearchQuery = '';
        /** @type {{ nodeId: string, displayName?: string, platform?: string, workspace?: string, commands: string[], shells: string[], defaultShell?: string }[]} */
        this.availableNodes = [];
        this.selectedExecutionNodeId = '';
        this.selectedExecutionNodeLabel = '';
        this.supportedFileExtensions = [...fallbackSupportedFileExtensions];
        this.knownUnsupportedFileExtensions = [];
        this._attachmentSupportPromise = null;
        this._handleDocumentClick = this._handleDocumentClick.bind(this);
        /** @type {ReturnType<typeof setTimeout> | null} 技能预览卡的延迟收起定时器 */
        this._skillPreviewHideTimer = null;
        /** @type {{ value: string, label: string, description: string, icon: string, iconClass: string }[]} */
        this.autocompleteItems = [];
        this.autocompleteSelectedIndex = 0;
        this.autocompleteOpen = false;
        /** @type {'skill' | 'file' | null} */
        this.autocompleteMode = null;
        /** 当前文件补全的工作区根目录 */
        this._workspacePath = '';
        /** 任务绑定的工作空间路径；设置后 @ 文件补全优先使用它而非全局工作空间 */
        this._taskWorkspace = null;
        /** 防抖定时器 */
        this._fileCompleteTimer = null;
        /** 触发补全时的光标像素位置（用于固定菜单位置） */
        this._autocompleteTriggerPosition = null;
        /** 是否使用 Ctrl+Enter 发送（false=Enter 发送） */
        this.ctrlEnterSend = false;
        /** 关联的任务 ID，用于per-task模式管理 */
        this._taskId = null;
        /** 草稿防抖落盘定时器 */
        this._draftSaveTimer = undefined;
        /** 任务加载期间禁止输入（宿主在 reload 开始/结束时调用），保证草稿恢复先于用户输入 */
        this._taskLoadingLocked = false;
        this.speechAvailable = false;
        this._lastSpeechButtonPointerAt = 0;
        this._handleSpeechButtonPointerDown = this.handleSpeechButtonPointerDown.bind(this);
        this.searchMode = false;
        this._t = createRendererTranslator();
        this._skillDescriptionT = createTranslatorForSkillMgr();
    }

    /** 关联任务 ID；赋值时恢复该任务持久化的草稿（控件由宿主在挂载后赋值） */
    get taskId() {
        return this._taskId;
    }

    set taskId(value) {
        const previous = this._taskId;
        this._taskId = value;
        if (value && value !== previous) {
            this._restorePersistedDraft();
        }
    }

    /** 输入停顿后防抖落盘草稿（taskId 未设置时为 no-op，如首页输入框） */
    _scheduleDraftSave() {
        if (!this._taskId) return;
        // 编辑即产生新版本，即使删掉后又输入相同文字，也不能由旧回执清空。
        if (this._unconfirmedSubmission && this.hasAttribute('resume-draft')) {
            this._unconfirmedSubmission.edited = true;
            this._unconfirmedSubmission = undefined;
        }
        if (this._draftSaveTimer !== undefined) clearTimeout(this._draftSaveTimer);
        this._draftSaveTimer = setTimeout(() => {
            this._draftSaveTimer = undefined;
            this.flushDraft();
        }, TASK_DRAFT_SAVE_DEBOUNCE_MS);
    }

    /** 立即落盘当前草稿；内容为空时清除持久化记录 */
    flushDraft() {
        if (!this._taskId) return;
        // 提交前已完整落盘。重新挂载时，不用尚未校验完的附件覆盖原稿。
        if (this._unconfirmedSubmission?.confirmation && this.hasAttribute('resume-draft')) return;
        if (this._draftSaveTimer !== undefined) {
            clearTimeout(this._draftSaveTimer);
            this._draftSaveTimer = undefined;
        }
        const textarea = this.querySelector('#agent-input-textarea');
        saveTaskDraft(this._taskId, {
            text: textarea?.value ?? '',
            images: (Array.isArray(this.attachedImages) ? this.attachedImages : []).map((img) => ({
                dataUrl: img.dataUrl,
                name: img.name
            })),
            filePaths: Array.isArray(this.attachedFilePaths) ? [...this.attachedFilePaths] : []
        });
    }

    /** 消息已发送/入队或用户主动清空时同步清除持久化草稿，避免下次打开恢复出已发送内容 */
    _clearPersistedDraft() {
        if (this._draftSaveTimer !== undefined) {
            clearTimeout(this._draftSaveTimer);
            this._draftSaveTimer = undefined;
        }
        if (this._taskId) clearTaskDraft(this._taskId);
    }

    async _submitAndClear(details) {
        if (this._submitting) return;
        const taskId = this._taskId;
        const isHome = !taskId && this.hasAttribute('hide-goal');
        const previous = isHome ? _homeSubmission : this._unconfirmedSubmission;
        const sameRequest =
            previous &&
            !previous.edited &&
            previous.taskId === taskId &&
            Object.entries(details).every(([key, value]) => {
                const earlier = previous.details[key];
                return Array.isArray(value)
                    ? Array.isArray(earlier) &&
                          value.length === earlier.length &&
                          value.every((item, i) => item === earlier[i])
                    : value === earlier;
            });
        const request = sameRequest
            ? previous
            : {
                  taskId,
                  details: { ...details },
                  submissionId: crypto.randomUUID()
              };
        if (isHome) _homeSubmission = request;
        else this._unconfirmedSubmission = request;
        const joined = !!request.confirmation;
        this._submitting = true;
        this.updateSendButtonState();
        try {
            if (!joined) {
                request.text = this.getCurrentText();
                request.images = this.attachedImages.map((image) => image.dataUrl);
                request.filePaths = [...this.attachedFilePaths];
                this.flushDraft();
                if (taskId && this.hasAttribute('resume-draft')) pendingDrafts.set(taskId, request);
                let confirmation;
                const event = new CustomEvent('submit', {
                    detail: { ...details, submissionId: request.submissionId },
                    bubbles: true
                });
                event.respondWith = (result) => {
                    confirmation = result;
                };
                this.dispatchEvent(event);
                const timeout = new TaskInputTimeoutError(this.t.bind(this));
                request.confirmation = awaitTaskInputReply(confirmation, TASK_INPUT_TIMEOUT_MS + 5000, timeout);
            }
            if (!(await request.confirmation)) return;
            if (_homeSubmission === request) _homeSubmission = undefined;
            if (this._unconfirmedSubmission === request) this._unconfirmedSubmission = undefined;
            this._clearConfirmedDraft(request);
        } catch (error) {
            console.error('Failed to confirm input submission:', error);
            if (!joined && error instanceof TaskInputTimeoutError) {
                void window.notificationAPI
                    ?.sendNotification?.('error', this.t('renderer.homepage.sendFailed.title'), error.message)
                    ?.catch((failure) => console.warn('Failed to show input timeout:', failure));
            }
        } finally {
            if (!joined && pendingDrafts.get(taskId) === request) pendingDrafts.delete(taskId);
            if (!joined) request.confirmation = undefined;
            this._submitting = false;
            this.updateSendButtonState();
        }
    }

    _clearConfirmedDraft(request) {
        const { taskId } = request;
        if (
            request.edited ||
            this._taskId !== taskId ||
            !matchesSubmittedDraft(
                {
                    text: this.getCurrentText(),
                    images: this.attachedImages,
                    filePaths: this.attachedFilePaths
                },
                request
            )
        )
            return;

        // A reopened task may have a newer draft while this detached composer awaits its reply.
        const savedDraft = taskId && !this.isConnected ? loadTaskDraft(taskId) : null;
        if (savedDraft && !matchesSubmittedDraft(savedDraft, request)) return;
        if (_homeDraft === this._detachedHomeDraft && matchesSubmittedDraft(_homeDraft, request)) {
            _homeDraft = { text: '', images: [], filePaths: [], restoringFilePaths: false };
        }
        const textarea = this.querySelector('#agent-input-textarea');
        if (textarea) textarea.value = '';
        this.clearAttachedFilePaths();
        this._clearPersistedDraft();
    }

    async _resumeSubmission(request, restoredFiles) {
        const confirmation = request.confirmation;
        this._submitting = true;
        this.updateSendButtonState();
        try {
            if (await confirmation) {
                if (restoredFiles) await restoredFiles;
                this._unconfirmedSubmission = undefined;
                this._clearConfirmedDraft(request);
            }
        } catch {
            // The original composer owns the submission failure notification.
        } finally {
            this._submitting = false;
            this.updateSendButtonState();
        }
    }

    /**
     * 控件挂载并绑定 taskId 后恢复持久化草稿（文本 + 图片附件 + 文件附件）。
     * 统一前提：输入框非空视为用户已开始新的输入，整个草稿都不恢复；
     * 输入框为空则恢复完整草稿。宿主保证在输入可编辑（解锁）之前赋值 taskId，
     * 因此正常时序下恢复时输入框必然为空，此检查仅为防御。
     */
    _restorePersistedDraft() {
        const draft = loadTaskDraft(this._taskId);
        if (!draft) return;
        reportTaskDraftPresence(this._taskId, true);
        const textarea = this.querySelector('#agent-input-textarea');
        if (!textarea || textarea.value.trim().length > 0) return;
        if (draft.text) {
            textarea.value = draft.text;
            // 触发既有监听：自动调高与发送按钮状态
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
        }
        if (Array.isArray(draft.images) && draft.images.length > 0) {
            for (const img of draft.images) {
                this.addImage(img.dataUrl, img.name);
            }
        }
        // 文件路径是瞬态引用：恢复时按当前文件系统重新校验，失效路径会被过滤
        const request = this.hasAttribute('resume-draft') ? pendingDrafts.get(this._taskId) : undefined;
        const files = draft.filePaths.length ? this.attachFilePaths(draft.filePaths, !!request) : undefined;
        if (request?.confirmation && !request.edited && matchesSubmittedDraft(draft, request)) {
            this._unconfirmedSubmission = request;
            void this._resumeSubmission(request, files);
        }
    }

    ensureInputExpanded() {
        this.querySelector('#agent-input-textarea')?.focus();
    }

    connectedCallback() {
        this._detachedHomeDraft = undefined;
        document.addEventListener('click', this._handleDocumentClick);
        this.addEventListener('pointerdown', this._handleSpeechButtonPointerDown, true);
        // 先立即渲染基础 UI，避免等待异步数据加载导致长时间白屏
        this.render();
        if (
            this.hasAttribute('hide-goal') &&
            _homeSubmission?.confirmation &&
            matchesSubmittedDraft(_homeDraft, _homeSubmission) &&
            !this._submitting
        ) {
            void this._resumeSubmission(_homeSubmission, this._restoringHomeFiles);
        }
        // 插件禁用文件系统特性时隐藏"搜索文件"按钮；状态就绪/变化后重渲染
        initFeatureState();
        this._unsubFeaturesChanged = onFeaturesChanged(() => {
            if (this.isConnected) this.render();
        });
        // 后台异步加载数据，完成后重新渲染以更新下拉列表等内容。
        // 注意：推理档位映射（loadReasoningEffortSupport）不在此并发列表里，
        // 它依赖 availableModels 已就绪，必须在 loadSettings 完成模型列表后加载，
        // 否则会在模型列表尚未填充时提前退出，导致启动后菜单显示全部档位。
        Promise.all([
            this.loadSettings(),
            this.loadModes(),
            this.loadExecutionNodes(),
            this.loadSkills(),
            refreshPluginSlashCommands(),
            this.loadAttachmentFileSupport(),
            this.checkSpeechAvailable()
        ]).then(() => {
            if (this.isConnected) this.render();
        });

        this._unsubTaskModeChanged = window.modeAPI?.onTaskModeChanged?.((taskId, modeId) => {
            if (this.taskId && this.taskId === taskId && this.selectedModeId !== modeId) {
                this.selectedModeId = modeId;
                this._updateModeButton();
            }
        });

        // 首页切换工作空间时，输入框的模式选择应跟随该工作空间的默认模式。
        this._workspaceChangedHandler = (event) => {
            void this._syncHomepageWorkspaceMode(event?.detail?.workspace);
        };
        document.addEventListener('workspace-changed', this._workspaceChangedHandler);

        // 监听设置变更（如模型列表修改），自动刷新模型下拉列表
        this._unsubSettingChanged = window.settingAPI?.onSettingChanged?.(async (newData) => {
            this._t = createRendererTranslator(newData);
            this._skillDescriptionT = createTranslatorForSkillMgr(newData);
            // 发送快捷键设置变化时实时同步 placeholder 与提交按钮提示
            this.applySendShortcutSetting(newData);
            const newModels = mergeBuiltinModels(newData);
            this.availableModels = newModels;
            this.defaultModelAlias = newModels.some((m) => m.alias === newData.default_model)
                ? newData.default_model
                : '';
            // 如果当前选中的模型已被删除，回退到默认模型
            if (this.selectedModel && !newModels.find((m) => m.alias === this.selectedModel)) {
                this.selectedModel = this.defaultModelAlias;
            }
            this.isModelNotSelected = this.availableModels.length > 0 && !this.selectedModel;
            await this.loadModes();
            await this.loadVisionSupport();
            await this.loadReasoningEffortSupport();
            this.render();
        });

        this._unsubExecutionNodesChanged = window.nodeAPI?.onExecutionNodesChanged?.(() => {
            this.loadExecutionNodes().then(() => this.render());
        });
        // 插件命令订阅要跨两跳 IPC 才拿到句柄：交由 subscribePluginSlashCommands 按「代」判定，
        // 元素在完成前断开或重连时，过期订阅会被自动退订
        subscribePluginSlashCommands(
            this,
            () => void refreshPluginSlashCommands(),
            (unsubscribe) => {
                this._unsubPluginCommandsChanged = unsubscribe;
            },
            (error) => console.warn('Failed to subscribe plugin commands:', error)
        );
    }

    async loadSettings() {
        try {
            if (!window.settingAPI?.loadSettingObject) return;
            const settingObj = await window.settingAPI.loadSettingObject();
            this._t = createRendererTranslator(settingObj);
            this._skillDescriptionT = createTranslatorForSkillMgr(settingObj);
            // 加载模型列表
            this.availableModels = mergeBuiltinModels(settingObj);
            this.defaultModelAlias = this.availableModels.some((m) => m.alias === settingObj.default_model)
                ? settingObj.default_model
                : '';
            if (!this.selectedModel) {
                this.selectedModel = this.defaultModelAlias;
            } else if (!this.availableModels.find((m) => m.alias === this.selectedModel)) {
                this.selectedModel = this.defaultModelAlias;
            }
            const currentModel = this.availableModels.find((m) => m.alias === this.selectedModel);
            if (
                currentModel &&
                currentModel.reasoning_effort !== undefined &&
                !this._hasExplicitReasoningEffort &&
                !this.selectedReasoningEffort
            ) {
                this.selectedReasoningEffort = currentModel.reasoning_effort;
            }
            this.isModelNotSelected = this.availableModels.length > 0 && !this.selectedModel;
            // 加载 Ctrl+Enter 设置
            this.ctrlEnterSend = !!settingObj.gui_config?.ctrl_enter_send;
            this.followUpBehavior = settingObj.task_config?.follow_up_behavior === 'steer' ? 'steer' : 'queue';
            // 加载视觉能力映射
            await this.loadVisionSupport();
            // 模型列表已就绪后再加载各模型支持的推理档位（修复：并发加载时
            // 模型列表未填充会导致该映射为空，推理档位菜单显示全部选项）
            await this.loadReasoningEffortSupport();
        } catch (err) {
            console.warn('Failed to load settings for agent-input:', err);
        }
    }

    async loadVisionSupport() {
        if (!this.availableModels.length || !window.settingAPI?.checkVisionSupport) return;
        try {
            this.visionMap = await window.settingAPI.checkVisionSupport(this.availableModels);
        } catch {
            this.visionMap = {};
        }
    }

    /**
     * 加载每个模型支持的推理档位（alias → 存储值列表，含 '' 默认项）。
     * 没有查询结果时仅提供默认档位。
     */
    async loadReasoningEffortSupport() {
        if (!this.availableModels.length || !window.settingAPI?.checkReasoningEfforts) return;
        try {
            this.modelEffortsMap = await window.settingAPI.checkReasoningEfforts(this.availableModels);
        } catch {
            this.modelEffortsMap = {};
        }
    }

    getSupportedEffortValues(modelAlias) {
        const values = this.modelEffortsMap?.[modelAlias];
        return Array.isArray(values) && values.length ? values : [''];
    }

    getEffectiveReasoningEffort() {
        return this.getSupportedEffortValues(this.selectedModel).includes(this.selectedReasoningEffort)
            ? this.selectedReasoningEffort
            : '';
    }

    async loadCtrlEnterSend() {
        // 保留以兼容外部调用，逻辑已合并到 loadSettings
        await this.loadSettings();
    }

    async checkSpeechAvailable() {
        this.speechAvailable = await getSpeechAvailable();
    }

    async loadAttachmentFileSupport() {
        if (this._attachmentSupportPromise) {
            return this._attachmentSupportPromise;
        }
        this._attachmentSupportPromise = (async () => {
            try {
                const support = await window.taskManagerAPI?.getAttachmentFileSupport?.();
                if (Array.isArray(support?.supportedExtensions) && support.supportedExtensions.length > 0) {
                    this.supportedFileExtensions = support.supportedExtensions
                        .map((ext) =>
                            String(ext || '')
                                .replace(/^\./, '')
                                .toLowerCase()
                        )
                        .filter(Boolean);
                }
                if (Array.isArray(support?.knownUnsupportedExtensions)) {
                    this.knownUnsupportedFileExtensions = support.knownUnsupportedExtensions
                        .map((ext) =>
                            String(ext || '')
                                .replace(/^\./, '')
                                .toLowerCase()
                        )
                        .filter(Boolean);
                }
            } catch (err) {
                console.warn('Failed to load attachment file support:', err);
            }
            if (this.supportedFileExtensions.length === 0) {
                this.supportedFileExtensions = [...fallbackSupportedFileExtensions];
            }
            return this.supportedFileExtensions;
        })();
        return this._attachmentSupportPromise;
    }

    async saveCtrlEnterSend(value) {
        this.ctrlEnterSend = value;
        try {
            if (!window.settingAPI?.saveSettingObjectDetailed || !window.settingAPI?.loadSettingObject) return;
            const settingObj = await window.settingAPI.loadSettingObject();
            if (!settingObj.gui_config) settingObj.gui_config = {};
            settingObj.gui_config.ctrl_enter_send = value;
            const { sideEffectFailures } = await window.settingAPI.saveSettingObjectDetailed(settingObj);
            notifySettingSideEffectFailures(sideEffectFailures, this._t);
        } catch (err) {
            console.warn('Failed to save ctrl_enter_send setting:', err);
            notifySettingSaveFailed(err, this._t);
        }
        this.updateSubmitTooltip();
        this.updatePlaceholder();
    }

    /**
     * 应用设置变更中的发送快捷键配置（设置面板切换时实时同步已有组件）。
     * @param {object} newData 设置对象
     */
    applySendShortcutSetting(newData) {
        this.followUpBehavior = newData?.task_config?.follow_up_behavior === 'steer' ? 'steer' : 'queue';
        this.updateInputState();
        const newCtrlEnterSend = !!newData?.gui_config?.ctrl_enter_send;
        if (this.ctrlEnterSend === newCtrlEnterSend) return;
        this.ctrlEnterSend = newCtrlEnterSend;
        this.updateSubmitTooltip();
        this.updatePlaceholder();
    }

    async loadModels() {
        // 保留以兼容外部调用，逻辑已合并到 loadSettings
        await this.loadSettings();
        if (this.isModelNotSelected) {
            this.updateInputState();
        }
    }

    async loadModes() {
        try {
            if (!window.modeAPI?.getSupportedModes) return;
            const data = await window.modeAPI.getSupportedModes();
            this.availableModes = data.modes || [];
            this.defaultModeId = data.defaultModeId || '';
            if (!this.selectedModeId) {
                if (this.taskId) {
                    this.selectedModeId = data.currentModeId || this.defaultModeId;
                } else {
                    this.selectedModeId = (await this._getWorkspaceDefaultMode()) || this.defaultModeId;
                }
            }
        } catch (err) {
            console.warn('Failed to load modes for agent-input:', err);
        }
    }

    /** 读取指定（缺省为当前）工作空间记录的默认模式；未记录时返回空字符串，由调用方回落到标准模式。 */
    async _getWorkspaceDefaultMode(workspace) {
        try {
            const data = await window.modeAPI?.getWorkspaceDefaultMode?.(workspace);
            return data?.modeId || '';
        } catch {
            return '';
        }
    }

    /** 首页切换工作空间后，把模式选择同步为该工作空间记录的默认模式（未记录则为标准模式）。 */
    async _syncHomepageWorkspaceMode(workspace) {
        if (this.taskId) return;
        const modeId = (await this._getWorkspaceDefaultMode(workspace)) || this.defaultModeId;
        if (!modeId || this.taskId || this.selectedModeId === modeId) return;
        this.selectedModeId = modeId;
        this.updateModeIndicator();
        this._updateModeButton();
    }

    async loadExecutionNodes() {
        try {
            if (!window.nodeAPI?.listExecutionNodes) return;
            const nodes = await window.nodeAPI.listExecutionNodes();
            this.availableNodes = Array.isArray(nodes) ? nodes : [];
            // 如果没有 taskId（新建任务界面），加载全局默认执行节点
            if (!this.taskId && !this.selectedExecutionNodeId && window.nodeAPI?.getDefaultExecutionNode) {
                try {
                    const defaultNode = await window.nodeAPI.getDefaultExecutionNode();
                    if (defaultNode?.nodeId && this.availableNodes.some((n) => n.nodeId === defaultNode.nodeId)) {
                        this.selectedExecutionNodeId = defaultNode.nodeId;
                        this.selectedExecutionNodeLabel = defaultNode.label || '';
                    }
                } catch {
                    // 静默失败，不影响节点列表加载
                }
            }
            if (
                this.selectedExecutionNodeId &&
                !this.availableNodes.some((node) => node.nodeId === this.selectedExecutionNodeId)
            ) {
                this.selectedExecutionNodeId = '';
                this.selectedExecutionNodeLabel = '';
                this._updateNodeButton();
                if (this.taskId && window.nodeAPI?.setTaskExecutionNode) {
                    await window.nodeAPI.setTaskExecutionNode(this.taskId, null).catch((err) => {
                        console.warn('Failed to fall back to local execution:', err);
                    });
                }
                this.dispatchEvent(
                    new CustomEvent('execution-node-changed', {
                        detail: { nodeId: null },
                        bubbles: true
                    })
                );
            }
        } catch (err) {
            console.warn('Failed to load execution nodes:', err);
            this.availableNodes = [];
        }
    }

    async setExecutionNode(nodeId, label = '') {
        const selectedId = nodeId || '';
        const node = this.availableNodes.find((item) => item.nodeId === selectedId);
        const selectedLabel = label || node?.displayName || node?.nodeId || '';
        // 任务内更新该任务的节点，新建任务界面更新全局默认节点。
        if (this.taskId && window.nodeAPI?.setTaskExecutionNode) {
            await window.nodeAPI.setTaskExecutionNode(this.taskId, selectedId || null);
        } else if (!this.taskId && window.nodeAPI?.setDefaultExecutionNode) {
            await window.nodeAPI.setDefaultExecutionNode(selectedId || null, selectedLabel);
        }
        this.selectedExecutionNodeId = selectedId;
        this.selectedExecutionNodeLabel = selectedLabel;
        this._updateNodeButton();
    }

    /**
     * 外部设置当前模式（同时通知主进程）
     */
    setMode(modeId) {
        this.selectedModeId = modeId;
        this.updateModeIndicator();
        this._updateModeButton();
        if (this.taskId && window.modeAPI?.setTaskMode) {
            window.modeAPI.setTaskMode(this.taskId, modeId).catch((err) => {
                console.warn('Failed to set task mode:', err);
            });
        } else if (window.modeAPI?.setCurrentMode) {
            window.modeAPI.setCurrentMode(modeId).catch((err) => {
                console.warn('Failed to set mode:', err);
            });
        }
    }

    /**
     * 更新模式指示器（预留扩展点，目前不改变边框颜色）
     */
    updateModeIndicator() {
        // 当前不做视觉变化，保持边框颜色固定
    }

    /**
     * 仅更新模式按钮文本，不全量重渲染。
     * 当主进程程序化切换模式（如 ExitPlanMode）时调用。
     */
    _updateModeButton() {
        const trigger = this.querySelector('#agent-input-mode-btn');
        if (trigger) updateDropdownSelect(trigger, this.selectedModeId);
    }

    _updateNodeButton() {
        const trigger = this.querySelector('#agent-input-node-btn');
        if (trigger) updateDropdownSelect(trigger, this.selectedExecutionNodeId);
    }

    _renderToolbarSelect(kind) {
        const mode = kind === 'mode';
        const options = mode
            ? this.availableModes.map(({ id, name, description }) => ({
                  value: id,
                  label: name,
                  annotation: name.toLowerCase() === id.toLowerCase() ? undefined : `(${id})`,
                  displayLabel: name,
                  description,
                  leading: getModeIconTile(id)
              }))
            : [
                  {
                      value: '',
                      label: this.t('renderer.agentInput.node.local'),
                      description: this.t('renderer.agentInput.node.localDesc'),
                      leading: '<i class="fas fa-laptop"></i>'
                  },
                  ...this.availableNodes.map((node) => ({
                      value: node.nodeId,
                      label: node.displayName || node.nodeId,
                      description: [
                          node.platform || this.t('renderer.agentInput.node.unknownPlatform'),
                          (Array.isArray(node.shells) && node.shells.join(', ')) ||
                              this.t('renderer.agentInput.node.noShell'),
                          node.workspace && `cwd: ${node.workspace}`
                      ]
                          .filter(Boolean)
                          .join(' · '),
                      leading: '<i class="fas fa-network-wired"></i>'
                  }))
              ];
        const label = this.t(mode ? 'renderer.agentInput.mode.select' : 'renderer.agentInput.node.select');
        return renderDropdownSelect({
            id: `agent-input-${kind}-btn`,
            value: mode ? this.selectedModeId : this.selectedExecutionNodeId,
            label,
            placeholder: mode ? label : this.selectedExecutionNodeLabel,
            options,
            triggerClass: 'agent-input-toolbar-control',
            style: '--od-dropdown-control-border: 0; --od-dropdown-chevron-display: none',
            showLeading: true,
            matchTriggerWidth: false,
            minPanelWidth: mode ? 312 : 260
        });
    }

    async loadSkills() {
        try {
            if (!window.applicationRegistryAPI?.callMainWorld) return;
            const skills = await window.applicationRegistryAPI.callMainWorld('skillmgr', 'getAllUserInvocableSkills');
            this.availableSkills = (skills || []).map((s) => ({
                name: s.name,
                description: s.description || '',
                bundleName: s.bundleName || ''
            }));
        } catch (err) {
            console.warn('Failed to load skills for agent-input:', err);
            this.availableSkills = [];
        }
    }

    /**
     * 外部设置当前模型（不写入系统设置，仅更新 UI 状态）
     */
    setModel(modelAlias) {
        if (
            modelAlias &&
            this.availableModels.length > 0 &&
            !this.availableModels.find((m) => m.alias === modelAlias)
        ) {
            this.selectedModel = this.defaultModelAlias || '';
        } else {
            this.selectedModel = modelAlias || this.defaultModelAlias || '';
        }
        // 同步更新按钮 DOM，避免按钮文字与下拉菜单选中态不一致
        this._updateModelButton();
        // 如果之前因为模型未选择而禁用，现在启用了输入
        if (this.isModelNotSelected && this.selectedModel) {
            this.isModelNotSelected = false;
            this.updateInputState();
        }
    }

    /**
     * 外部设置当前 reasoning effort（不写入系统设置，仅更新 UI 状态）
     */
    setReasoningEffort(effort) {
        this.selectedReasoningEffort = effort || '';
        this._hasExplicitReasoningEffort = effort !== undefined;
        this._updateModelButton();
    }

    /**
     * 外部设置任务绑定的工作空间路径。
     * 设置后 @ 文件补全总是使用该任务工作空间；未设置时回退到全局工作空间。
     * @param {string | null} workspace 任务工作空间路径，传 null 表示解除绑定
     */
    setTaskWorkspace(workspace) {
        this._taskWorkspace = typeof workspace === 'string' && workspace.length > 0 ? workspace : null;
    }

    /**
     * 设置输入框文本内容
     * @param {string} text 文本内容
     */
    setText(text) {
        const textarea = this.querySelector('#agent-input-textarea');
        if (textarea) {
            textarea.value = text || '';
            if (this._unconfirmedSubmission && this.hasAttribute('resume-draft')) this._scheduleDraftSave();
            this.autoResizeTextarea(textarea);
            this.updateSendButtonState();
        }
    }

    /** @returns {HTMLElement | null} */
    getInputHeightReference() {
        return this.closest('[data-agent-input-height-reference]');
    }

    /**
     * 获取宿主可用区域的可见高度预算（px）。该区域不受输入组件自身伸缩影响。
     * @returns {number}
     */
    getInputHeightBudget() {
        const heightReference = this.getInputHeightReference();
        return heightReference ? heightReference.clientHeight : 0;
    }

    /**
     * 计算 textarea 当前允许的最大高度（px）。
     * 从整个输入组件的比例额度中扣除工具栏、附件区和内边距等非 textarea 高度。
     * @param {HTMLTextAreaElement} textarea
     * @param {number} returnedHeight 已划入编辑区的排队提示高度
     * @returns {number}
     */
    computeInputMaxHeight(textarea, returnedHeight = 0) {
        const heightBudget = this.getInputHeightBudget();
        if (heightBudget <= 0) {
            return INPUT_ABSOLUTE_MAX_HEIGHT;
        }
        const renderedTextareaHeight = textarea.offsetHeight || INPUT_MIN_HEIGHT;
        const nonTextareaHeight = Math.max(0, this.offsetHeight - renderedTextareaHeight) + returnedHeight;
        const byRatio = Math.floor(heightBudget * INPUT_AREA_HEIGHT_RATIO - nonTextareaHeight);
        const capped = Math.min(byRatio, INPUT_ABSOLUTE_MAX_HEIGHT);
        return Math.max(INPUT_MIN_HEIGHT, capped);
    }

    /**
     * 根据内容自动调整输入框高度（最小高度由 min-h-14 保证，上限随对话框高度动态变化）。
     * @param {HTMLTextAreaElement} textarea
     */
    autoResizeTextarea(textarea) {
        if (!textarea) return;
        const hint = this.hasAttribute('compact') ? this.querySelector('#agent-input-queue-hint') : null;
        const returnedHeight = hint ? -parseFloat(hint.style.marginBottom) || 0 : 0;
        const maxHeight = this.computeInputMaxHeight(textarea, returnedHeight);
        const container = this.querySelector('#agent-input-container');
        // 读取 scrollHeight 会触发强制同步布局，此时 textarea 因 height='auto' 瞬时塌缩，
        // flex 布局会让上方消息历史区瞬时变高、最大滚动位置回退，浏览器随即把已钉在
        // 底部的 scrollTop 钳制回退（历史区被裁掉底部内容）。冻结容器高度让瞬时布局
        // 不改变历史区几何，避免该回滚；测量完成后立即恢复。
        const frozenMinHeight = container?.style.minHeight || '';
        if (container) {
            container.style.minHeight = container.offsetHeight + 'px';
        }
        // 先归零再按内容高度赋值，避免删除内容时高度残留
        textarea.style.height = 'auto';
        const height = Math.min(textarea.scrollHeight, maxHeight);
        // 同时收回隐藏提示的占位并扩展编辑区，提示换行时按实际高度计算。
        const hintHeight = hint?.style.visibility === 'hidden' ? hint.offsetHeight : 0;
        if (hintHeight !== returnedHeight) {
            hint.style.marginBottom = hintHeight ? `-${hintHeight}px` : '';
            textarea.style.maxHeight = hintHeight ? `${INPUT_ABSOLUTE_MAX_HEIGHT + hintHeight}px` : '';
        }
        textarea.style.height = height + hintHeight + 'px';
        if (container) {
            container.style.minHeight = frozenMinHeight;
        }
    }

    _scheduleAutoResizeTextarea() {
        if (!this.getInputHeightReference()) return;
        requestAnimationFrame(() => {
            const textarea = this.querySelector('#agent-input-textarea');
            if (!textarea) return;
            this.autoResizeTextarea(textarea);
        });
    }

    /**
     * 获取输入框焦点
     */
    focus() {
        const textarea = this.querySelector('#agent-input-textarea');
        if (textarea) {
            textarea.focus();
        }
    }

    disconnectedCallback() {
        // 先退订事件订阅：后面的草稿冲刷（getCurrentText/flushDraft）可能抛错，
        // 不能让异常把订阅句柄留在通道上（多实例共享 mode:taskModeChanged 等通道）
        document.removeEventListener('click', this._handleDocumentClick);
        if (this._workspaceChangedHandler) {
            document.removeEventListener('workspace-changed', this._workspaceChangedHandler);
            this._workspaceChangedHandler = null;
        }
        this._modelPicker?.destroy();
        this._modelPicker = null;
        this.toggleSkillPanel(true);
        this._unsubSettingChanged?.();
        this._unsubTaskModeChanged?.();
        this._unsubExecutionNodesChanged?.();
        this._unsubPluginCommandsChanged?.();
        this._unsubFeaturesChanged?.();
        if (!this.taskId) {
            _homeDraft = {
                text: this.getCurrentText(),
                images: (Array.isArray(this.attachedImages) ? this.attachedImages : []).map((img) => ({
                    dataUrl: img.dataUrl,
                    name: img.name
                })),
                // 文件路径恢复是异步的（attachFilePaths 先校验扩展名支持）。若恢复尚未完成（restoringFilePaths），
                // 当前 attachedFilePaths 可能还没包含待恢复路径，需合并草稿中的原值，防止覆盖为空丢失。
                filePaths: Array.isArray(this.attachedFilePaths)
                    ? [
                          ...new Set([
                              ...this.attachedFilePaths,
                              ...(_homeDraft.restoringFilePaths ? _homeDraft.filePaths : [])
                          ])
                      ]
                    : []
            };
            this._detachedHomeDraft = _homeDraft;
        } else {
            // 任务视图被释放/销毁前冲刷草稿，保证重新打开任务时可恢复
            this.flushDraft();
        }
        this._hideSkillPreviewCard();
        this._hideAutocompletePreviewCard();
        this.removeEventListener('pointerdown', this._handleSpeechButtonPointerDown, true);
        this.releaseSpeechInput();
        const toolbar = this.querySelector('.agent-input-toolbar-left');
        if (toolbar && this._toolbarWheelHandler) {
            toolbar.removeEventListener('wheel', this._toolbarWheelHandler);
            this._toolbarWheelHandler = null;
        }
        if (this._inputHeightResizeObserver) {
            this._inputHeightResizeObserver.disconnect();
            this._inputHeightResizeObserver = null;
        }
    }

    async attachFilePath(filePath) {
        return this.attachFilePaths([filePath]);
    }

    async attachFilePaths(filePaths, restoring = false) {
        const uniquePaths = [...new Set((filePaths || []).filter(Boolean))];
        if (uniquePaths.length === 0) {
            return true;
        }
        const taskId = this.taskId;
        const connected = this.isConnected;
        const unsupported = await this.getUnsupportedFilePaths(uniquePaths);
        if (taskId !== this.taskId || (connected && !this.isConnected)) return false;
        const supportedPaths = uniquePaths.filter((p) => !unsupported.includes(p));
        let changed = false;
        for (const filePath of supportedPaths) {
            if (!this.attachedFilePaths.includes(filePath)) {
                this.attachedFilePaths.push(filePath);
                changed = true;
            }
        }
        const cursorPos = this.querySelector('#agent-input-textarea')?.selectionStart;
        if (changed) {
            this.render();
            if (!restoring) this._scheduleDraftSave();
        }
        if (unsupported.length > 0) {
            this.pasteFilePathsToTextarea(unsupported, cursorPos);
        }
        return supportedPaths.length > 0;
    }

    pasteFilePathsToTextarea(filePaths, cursorPos) {
        const textarea = this.querySelector('#agent-input-textarea');
        if (!textarea) return;
        if (cursorPos === undefined) {
            cursorPos = textarea.selectionStart;
        }
        const pathsText = filePaths.map((p) => ` ${p} `).join('');
        const textBefore = textarea.value.substring(0, cursorPos);
        const textAfter = textarea.value.substring(cursorPos);
        textarea.value = textBefore + pathsText + textAfter;
        const newPos = cursorPos + pathsText.length;
        textarea.setSelectionRange(newPos, newPos);
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        textarea.focus();
    }

    async getUnsupportedFilePaths(filePaths) {
        await this.loadAttachmentFileSupport();
        const supported = new Set(this.supportedFileExtensions);
        return (filePaths || []).filter((filePath) => !supported.has(getFileExtension(filePath)));
    }

    removeFilePath(filePath) {
        this.attachedFilePaths = this.attachedFilePaths.filter((p) => p !== filePath);
        this.render();
        this._scheduleDraftSave();
    }

    clearAttachedFilePaths() {
        this.attachedFilePaths = [];
        this.attachedImages = [];
        this.render();
        this._scheduleDraftSave();
    }

    addImage(dataUrl, name = '图片') {
        // 同步入列保持既有契约（草稿恢复/发送按钮状态都是同步消费）；MIME 归一化异步
        // 完成后原地替换条目内容：非 png/jpeg 的图片统一转 PNG，保证主进程的图片外置
        // （jimp 不解码 webp/avif 等）与 artifacts 原图落盘对任意来源可用
        const entry = { dataUrl, name };
        this.attachedImages.push(entry);
        this._renderImagePreviews();
        this.updateSendButtonState();
        this._scheduleDraftSave();
        void normalizeImageDataUrlToPng(dataUrl).then((normalized) => {
            if (normalized !== dataUrl && this.attachedImages.includes(entry)) {
                entry.dataUrl = normalized;
                this._renderImagePreviews();
                this._scheduleDraftSave();
            }
        });
    }

    removeImage(index) {
        this.attachedImages.splice(index, 1);
        this._renderImagePreviews();
        this.updateSendButtonState();
        this._scheduleDraftSave();
    }

    _renderImagePreviews() {
        const container = this.querySelector('#agent-input-image-previews');
        if (!container) return;

        if (this.attachedImages.length === 0) {
            container.innerHTML = '';
            container.style.display = 'none';
            this._scheduleAutoResizeTextarea();
            return;
        }

        container.style.display = 'flex';
        container.innerHTML = this.attachedImages
            .map(
                (img, idx) => `
                <div class="agent-input-image-thumb" data-img-idx="${idx}">
                    <img src="${escapeHtml(img.dataUrl)}" alt="${escapeHtml(img.name)}" class="agent-input-image-thumb-img" />
                    <button class="agent-input-image-thumb-remove" data-img-idx="${idx}" title="${escapeHtml(this._t('renderer.agentInput.removeImage'))}" aria-label="${escapeHtml(this._t('renderer.agentInput.removeImage'))}">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
            `
            )
            .join('');

        container.querySelectorAll('.agent-input-image-thumb-img').forEach((imgEl) => {
            imgEl.addEventListener('click', (e) => {
                e.stopPropagation();
                const idx = parseInt(imgEl.closest('.agent-input-image-thumb').dataset.imgIdx, 10);
                this._showImageLightbox(this.attachedImages[idx]?.dataUrl);
            });
        });
        container.querySelectorAll('.agent-input-image-thumb-remove').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.removeImage(parseInt(btn.dataset.imgIdx, 10));
            });
        });
        this._scheduleAutoResizeTextarea();
    }

    _showImageLightbox(src) {
        showImageLightbox(src);
    }

    setDisabled(disabled) {
        // goal 运行期宿主每秒重复调用：值未变时 DOM 状态不可能需要刷新，跳过
        // 整轮 updateInputState（含占位/提示/按钮的重复写入）。
        if (this.isDisabled === disabled) {
            // isRunning 可能被此前的中间赋值带偏（isRunning = disabled && showStopButton），
            // 漂移时回正并刷新一次，保证后续调用序列不依赖特定顺序。
            const expectedRunning = disabled && this.showStopButton;
            if (this.isRunning !== expectedRunning) {
                this.isRunning = expectedRunning;
                this.updateInputState();
            }
            return;
        }
        this.isDisabled = disabled;
        this.isRunning = disabled && this.showStopButton;
        this.updateInputState();
    }

    /**
     * 任务加载期间锁定输入。宿主在 reload() 开始/结束时成对调用：
     * 加载未完成时禁止编辑，使 taskId 赋值（草稿恢复）必然发生在用户输入之前，
     * 从根上消除"恢复的旧草稿混入/覆盖用户新输入"的竞态。
     */
    setTaskLoading(loading) {
        this._taskLoadingLocked = Boolean(loading);
        this.updateInputState();
    }

    setStopMode(showStop, onStopCallback = null) {
        // 显示状态未变时只更新回调闭包（stop 按钮点击时必须取最新闭包），
        // 跳过整轮 updateInputState；isRunning 被中间赋值带偏时回正。
        if (this.showStopButton === showStop) {
            this.onStopCallback = onStopCallback;
            if (this.isRunning !== showStop) {
                this.isRunning = showStop;
                this.updateInputState();
            }
            return;
        }
        this.showStopButton = showStop;
        this.onStopCallback = onStopCallback;
        this.isRunning = showStop;
        this.updateInputState();
    }

    setRunningInputMode(mode) {
        const normalized = mode === 'goal_supplement' ? 'goal_supplement' : 'queue';
        if (this.runningInputMode === normalized) return;
        this.runningInputMode = normalized;
        this.updateInputState();
    }

    /**
     * 设置 slash command 执行所需的上下文
     * @param {object} ctx
     * @param {object} ctx.globalControlAPI
     * @param {object} ctx.taskManagerAPI
     * @param {string|null} ctx.currentTaskId
     * @param {Function|null} ctx.clearMessageQueue
     */
    setSlashCommandContext(ctx) {
        this._slashCommandContext = ctx || {};
    }

    /**
     * 执行 slash command
     */
    async _executeSlashCommand(name, args = '') {
        const disabled = this.getAttribute('disable-fork');
        if (name === 'fork' && disabled) {
            void window.notificationAPI?.sendNotification?.('warning', '/fork', this.t(disabled));
            return;
        }
        if (this.slashCommandExecuting) return;
        this.slashCommandExecuting = true;
        const ctx = this._slashCommandContext || {};
        const textarea = this.querySelector('#agent-input-textarea');
        const inputValueBeforeExecution = textarea?.value;
        let outcome;
        try {
            outcome = await executeSlashCommand(
                name,
                {
                    globalControlAPI: ctx.globalControlAPI || window.globalControlAPI,
                    taskManagerAPI: ctx.taskManagerAPI || window.taskManagerAPI,
                    currentTaskId: ctx.currentTaskId ?? null,
                    stopCallback: this.onStopCallback || null,
                    clearMessageQueue: ctx.clearMessageQueue || null
                },
                args
            );
        } catch (error) {
            console.error('Failed to execute slash command:', error);
            outcome = { inputDisposition: 'preserve' };
        } finally {
            this.slashCommandExecuting = false;
        }
        if (!textarea) return;
        if (
            outcome?.inputDisposition !== 'preserve' &&
            (inputValueBeforeExecution === undefined || textarea.value === inputValueBeforeExecution)
        ) {
            textarea.value = '';
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
        }
        textarea.focus();
    }

    setSearchMode(enabled) {
        const nextSearchMode = Boolean(enabled);
        if (this.searchMode === nextSearchMode) return;
        this.searchMode = nextSearchMode;
        this.closeAutocompletePanel();
        this._clearAutocompleteState();
        this._updateSearchModeUI();
        this.updateInputState();
        this.querySelector('#agent-input-textarea')?.focus();
    }

    isSearchMode() {
        return this.searchMode;
    }

    getCurrentText() {
        return this.querySelector('#agent-input-textarea')?.value ?? '';
    }

    // Do not clear attachedFilePaths here; homepage search attach relies on search-mode exit preserving attachments.
    clearInput() {
        const textarea = this.querySelector('#agent-input-textarea');
        if (!textarea) return;
        textarea.value = '';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }

    _clearAutocompleteState() {
        if (this._fileCompleteTimer) {
            clearTimeout(this._fileCompleteTimer);
            this._fileCompleteTimer = null;
        }
        this.autocompleteItems = [];
        this.autocompleteSelectedIndex = 0;
        this.autocompleteOpen = false;
        this.autocompleteMode = null;
        this._autocompleteTriggerPosition = null;
    }

    _updateSearchModeUI() {
        const searchBtn = this.querySelector('#agent-search-toggle');
        if (!searchBtn) return;
        searchBtn.classList.toggle('is-active', this.searchMode);
        searchBtn.setAttribute('aria-pressed', this.searchMode ? 'true' : 'false');
    }

    /**
     * 发送组（发送/清空输入）与停止按钮互斥显示：
     * 任务运行中且输入内容为空时只显示停止按钮，其余情况只显示发送组。
     * 输入内容为空指文本为空白且无图片附件。
     */
    _updateSendStopVisibility() {
        const sendGroup = this.querySelector('.agent-send-group');
        const stopBtn = this.querySelector('#agent-input-stop-btn');
        const textarea = this.querySelector('#agent-input-textarea');
        const hasContent = (textarea ? textarea.value.trim().length > 0 : false) || this.attachedImages.length > 0;
        const showStopOnly = this.showStopButton && !hasContent;
        if (sendGroup) {
            sendGroup.style.display = showStopOnly ? 'none' : '';
        }
        if (stopBtn) {
            stopBtn.style.display = showStopOnly ? '' : 'none';
        }
    }

    updateInputState() {
        const textarea = this.querySelector('#agent-input-textarea');
        const queueHint = this.querySelector('#agent-input-queue-hint');

        if (textarea) {
            // 判断是否需要禁用：任务加载中，或未选对话模型（文件搜索不依赖对话模型）。
            const shouldDisable = this._taskLoadingLocked || (this.isModelNotSelected && !this.searchMode);
            const overlay = this.querySelector('#agent-input-placeholder');
            if (shouldDisable) {
                textarea.disabled = true;
                textarea.classList.add('opacity-50', 'cursor-not-allowed');
                const requiredText = this._taskLoadingLocked
                    ? this.t('renderer.agentInput.taskLoading')
                    : this.t('renderer.agentInput.modelRequired');
                textarea.placeholder = requiredText;
                if (overlay) {
                    overlay.textContent = requiredText;
                    overlay.classList.add('is-muted');
                    // 禁用文案绕过了 updatePlaceholder 的签名缓存，清除签名，
                    // 恢复后强制重建富文本占位（避免"正在加载"文案残留）。
                    delete overlay.dataset.odPlaceholderText;
                }
            } else {
                textarea.disabled = false;
                textarea.classList.remove('opacity-50', 'cursor-not-allowed');
                overlay?.classList.remove('is-muted');
                this.updatePlaceholder();
            }
        }

        // 显示或隐藏队列提示（文案静态，但仍需在语言切换后刷新）
        if (queueHint) {
            const reserveSpace = !this.isRunning && this.matches('task-view agent-input[compact]');
            const visibilityChanged = reserveSpace !== (queueHint.style.visibility === 'hidden');
            queueHint.style.display = this.isRunning || reserveSpace ? 'flex' : 'none';
            queueHint.style.visibility = reserveSpace ? 'hidden' : '';
            const text = queueHint.querySelector('.agent-input-queue-hint-text');
            const label = this.t('renderer.agentInput.queueHint');
            const labelChanged = text && text.textContent !== label;
            if (labelChanged) text.textContent = label;
            if (visibilityChanged || (reserveSpace && labelChanged)) this.autoResizeTextarea(textarea);
        }

        // 发送组与停止按钮互斥显示：任务运行中且输入为空时只显示停止按钮
        this._updateSendStopVisibility();

        const speechBtn = this.querySelector('#agent-input-speech-btn');
        if (speechBtn) {
            speechBtn.style.display = this.speechAvailable ? '' : 'none';
            speechBtn.disabled =
                this._taskLoadingLocked || (this.isModelNotSelected && !this.searchMode && !this.speechRecording);
            speechBtn.classList.toggle('opacity-50', speechBtn.disabled);
            speechBtn.classList.toggle('cursor-not-allowed', speechBtn.disabled);
        }

        const recordingHint = this.querySelector('#agent-input-recording-hint');
        if (recordingHint) {
            recordingHint.style.display = this.speechRecording ? 'flex' : 'none';
        }
        const disclaimer = this.querySelector('#agent-input-disclaimer');
        if (disclaimer) {
            disclaimer.style.display = this.speechRecording ? 'none' : '';
        }

        const container = this.querySelector('#agent-input-container');
        if (container) {
            container.classList.toggle('agent-recording', this.speechRecording);
        }

        this.updateSendButtonState();
    }

    updatePlaceholder() {
        const textarea = this.querySelector('#agent-input-textarea');
        const overlay = this.querySelector('#agent-input-placeholder');
        // isDisabled（任务运行中）不作为跳过条件：运行中任务同样需要正常输入占位，
        // 若跳过，reload 解锁（setTaskLoading(false)）后"正在加载任务"文案会残留。
        // _taskLoadingLocked 期间占位由 updateInputState 管理（加载中文案），不在此覆盖。
        if (!textarea || this._taskLoadingLocked || (this.isModelNotSelected && !this.searchMode)) return;
        const text = this.getInputPlaceholder();
        textarea.placeholder = text;
        if (overlay) {
            // goal 运行期宿主每秒经 updateStopButtonVisibility → updateInputState 多次
            // 到达这里：占位文案未变时跳过富文本（含内嵌 SVG 键位图标）的 innerHTML
            // 全量重建，只做一次字符串比较。
            if (overlay.dataset.odPlaceholderText !== text) {
                overlay.dataset.odPlaceholderText = text;
                overlay.innerHTML = this.buildPlaceholderHTML();
            }
        }
    }

    /**
     * 生成富文本 placeholder：对话输入在「{iconEnter}」「{iconShift}」占位处插入对应键图标，
     * 其余场景（搜索/禁用/录音等）回退为纯文本。
     * @returns {string}
     */
    buildPlaceholderHTML() {
        const tpl = this._placeholderTemplate();
        if (this.searchMode) return escapeHtml(tpl);
        // 先整体转义模板文本，再替换键名占位符为对应图标 HTML
        return escapeHtml(tpl)
            .replaceAll('{iconEnter}', `<span class="agent-input-ph-key">${ENTER_KEY_ICON_SVG}</span>`)
            .replaceAll('{iconShift}', `<span class="agent-input-ph-key">${SHIFT_KEY_ICON_SVG}</span>`)
            .replaceAll('{iconCtrl}', `<span class="agent-input-ph-key">${CTRL_KEY_ICON_SVG}</span>`);
    }

    t(key, params) {
        return this._t?.(key, params) ?? key;
    }

    getInputPlaceholder() {
        return this._placeholderTemplate()
            .replaceAll('{iconEnter}', '')
            .replaceAll('{iconShift}', '')
            .replaceAll('{iconCtrl}', '');
    }

    _placeholderTemplate() {
        const prefix = this.getAttribute('placeholder-key');
        if (prefix) return this.t(prefix + (!this.isRunning && this.ctrlEnterSend ? '.ctrlEnter' : '.enter'));
        if (this.searchMode) {
            return this.t('renderer.agentInput.placeholder.search');
        }
        // 运行中 Enter 即投递消息（排队/引导由设置决定），提示统一为发送文案
        if (this.isRunning) {
            return this.t('renderer.agentInput.placeholder.enter');
        }
        return this.ctrlEnterSend
            ? this.t('renderer.agentInput.placeholder.ctrlEnter')
            : this.t('renderer.agentInput.placeholder.enter');
    }

    getSubmitTitle() {
        // 运行中 Enter 即投递消息，统一提示发送即可
        if (this.isRunning) return this.t('renderer.agentInput.submit.enterTitle');
        return this.ctrlEnterSend
            ? this.t('renderer.agentInput.submit.ctrlEnterTitle')
            : this.t('renderer.agentInput.submit.enterTitle');
    }

    getSubmitLabel() {
        return this.t('renderer.agentInput.submit.sendLabel');
    }

    updateSubmitTooltip() {
        const submitBtn = this.querySelector('#agent-input-submit-btn');
        if (submitBtn) {
            submitBtn.title = this.getSubmitTitle();
        }
    }

    /**
     * 在 textarea 光标处插入换行并保持焦点
     * （用于 Enter 发送模式下 Ctrl+Enter / Ctrl+Shift+Enter 换行）。
     * @param {HTMLTextAreaElement} textarea
     */
    insertNewlineAtCursor(textarea) {
        if (!textarea) return;
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        textarea.setRangeText('\n', start, end, 'end');
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        textarea.focus();
    }

    updateSendButtonState() {
        const textarea = this.querySelector('#agent-input-textarea');
        const submitBtn = this.querySelector('#agent-input-submit-btn');
        const clearBtn = this.querySelector('#agent-input-clear-btn');
        if (!textarea || !submitBtn) return;

        const hasText = textarea.value.trim().length > 0;
        const hasImages = this.attachedImages.length > 0;
        const hasContent = hasText || hasImages;
        const active =
            hasContent &&
            !this.isModelNotSelected &&
            !this.speechRecording &&
            !this._taskLoadingLocked &&
            !this._submitting;
        submitBtn.disabled = this.hasAttribute('compact') ? !active : this.speechRecording || this._submitting === true;
        if (active) {
            submitBtn.classList.add('agent-send-active');
            submitBtn.classList.remove('agent-send-inactive');
        } else {
            submitBtn.classList.remove('agent-send-active');
            submitBtn.classList.add('agent-send-inactive');
        }

        if (clearBtn) {
            clearBtn.disabled = !hasText || this.speechRecording;
        }

        // 输入内容变化时实时刷新发送组/停止按钮的互斥显示
        this._updateSendStopVisibility();
    }

    /** 生成文件胶囊的 HTML（render 与局部刷新共用） */
    _buildFileTagsHTML() {
        return this._getAttachedFilePaths()
            .map((filePath) => {
                const fileName = getFileName(filePath);
                return `
                <div class="agent-input-file-tag">
                    <i class="fas fa-paperclip"></i>
                    <span class="agent-input-file-tag-name">${escapeHtml(fileName)}</span>
                    <button data-file_path="${escapeHtml(filePath)}" class="agent-input-remove-file-btn">
                        <i class="fas fa-times"></i>
                    </button>
                </div>`;
            })
            .join('');
    }

    /**
     * 局部刷新文件胶囊区域，不重建整个输入框。
     * 队列投递等只清空附件、不重渲染的场景必须调用，否则旧胶囊会残留在 DOM 中。
     * 显隐由 inline display 单独控制（不依赖 :empty），保证空态与有附件态只有一套判定逻辑。
     */
    _renderFileTags() {
        const container = this.querySelector('#agent-input-file-tags');
        if (!container) return;
        container.innerHTML = this._buildFileTagsHTML();
        container.style.display = this._getAttachedFilePaths().length > 0 ? '' : 'none';
        this._bindRemoveFileButtons();
        this._scheduleAutoResizeTextarea();
    }

    /** 当前附件路径列表（宿主可能直接赋非数组值，统一按空列表兜底） */
    _getAttachedFilePaths() {
        return Array.isArray(this.attachedFilePaths) ? this.attachedFilePaths : [];
    }

    /** 绑定（或重新绑定）文件胶囊上的移除按钮，仅作用于附件容器内部 */
    _bindRemoveFileButtons() {
        const container = this.querySelector('#agent-input-file-tags');
        if (!container) return;
        container.querySelectorAll('.agent-input-remove-file-btn').forEach((btn) => {
            btn.addEventListener('click', (_e) => {
                this.removeFilePath(btn.dataset.file_path);
            });
        });
    }

    render() {
        const prevTextarea = this.querySelector('#agent-input-textarea');
        const savedValue = prevTextarea ? prevTextarea.value : this.hasAttribute('hide-goal') ? _homeDraft.text : '';
        const savedSelStart = prevTextarea ? prevTextarea.selectionStart : 0;
        const savedSelEnd = prevTextarea ? prevTextarea.selectionEnd : 0;

        const fileTags = this._buildFileTagsHTML();

        const currentModelButtonHTML = this._renderModelButtonContent();
        const inputPlaceholder = this.getInputPlaceholder();
        const inputPlaceholderHTML = this.buildPlaceholderHTML();
        const submitTitle = this.getSubmitTitle();
        const submitIcon = 'fa-arrow-up';
        const submitLabel = this.getSubmitLabel();
        const searchToggleTitle = this.t('renderer.agentInput.searchToggle.title');
        const searchToggleLabel = this.t('renderer.agentInput.searchToggle.label');
        const searchButton =
            // 插件禁用 filesystem 特性或整个 filemgr 应用时语义搜索不可用，与 hide-search 属性一样隐藏入口
            this.getAttribute('hide-search') !== null ||
            isFeatureDisabled('filesystem') ||
            isApplicationDisabledByFeature('filemgr')
                ? ''
                : `
                        <button
                            id="agent-search-toggle"
                            class="agent-input-toolbar-control agent-search-toggle ${this.searchMode ? 'is-active' : ''}"
                            title="${searchToggleTitle}"
                            aria-pressed="${this.searchMode ? 'true' : 'false'}"
                        >
                            <i class="fa-solid fa-magnifying-glass"></i>
                            <span>${searchToggleLabel}</span>
                        </button>`;
        const goalButton =
            this.getAttribute('hide-goal') !== null
                ? ''
                : `
                        <button
                            id="agent-goal-btn"
                            class="agent-input-toolbar-control"
                            title="${escapeHtml(this._t('goal.renderer.create'))}"
                        >
                            <i class="fa-solid fa-bullseye"></i>
                            <span>${escapeHtml(this._t('goal.renderer.create'))}</span>
                        </button>`;

        this._modelPicker?.destroy();
        this._modelPicker = null;
        this.toggleSkillPanel(true);
        this.innerHTML = `
        <div id="agent-input-container" class="w-full p-1 rounded-[24px] bg-white/40 border border-gray-300/60 shadow-[0_8px_30px_-12px_rgba(0,0,0,0.07)]">
            <div class="bg-white rounded-[18px] shadow-sm border border-gray-100/40 overflow-hidden">
                <!-- 图片预览区域 -->
                <div id="agent-input-image-previews" class="agent-input-image-previews" style="display:${this.attachedImages.length > 0 ? 'flex' : 'none'};"></div>
                <!-- 任务运行时的队列提示 -->
                <div id="agent-input-queue-hint" class="agent-input-queue-hint" style="display: ${this.isRunning ? 'flex' : 'none'};">
                    <i class="fas fa-clock"></i>
                    <span class="agent-input-queue-hint-text">${escapeHtml(this.t('renderer.agentInput.queueHint'))}</span>
                </div>
                <!-- 主要输入区域 -->
                <div class="px-3.5 pt-2.5 pb-1">
                    <div id="agent-input-file-tags" class="agent-input-file-tags" style="${this._getAttachedFilePaths().length > 0 ? '' : 'display:none;'}">${fileTags}</div>
                    <div class="relative">
                        <textarea
                            id="agent-input-textarea"
                            placeholder="${inputPlaceholder}"
                            aria-label="${inputPlaceholder}"
                            class="w-full min-h-14 max-h-60 overflow-y-auto resize-none border-none outline-none text-gray-700 text-[13px] leading-relaxed"
                        ></textarea>
                        <div id="agent-input-placeholder" class="agent-input-placeholder" aria-hidden="true">${inputPlaceholderHTML}</div>
                    </div>
                </div>

                <!-- 工具栏 -->
                <div class="agent-input-toolbar">
                    <!-- 左侧：模型 + 模式 + 技能 + 附件（按优先级从左到右，宽度不足时从右向左隐藏） -->
                    <div class="agent-input-toolbar-left">
                        ${
                            this.availableModels.length > 0
                                ? `
                        <div class="agent-input-toolbar-item" data-toolbar-priority="1">
                            <button id="agent-input-model-btn" class="agent-input-toolbar-control">
                                ${currentModelButtonHTML}
                            </button>
                        </div>
                        `
                                : ''
                        }
                        ${
                            this.availableModes.length > 1
                                ? `
                        <div class="agent-input-toolbar-item" data-toolbar-priority="2">
                            ${this._renderToolbarSelect('mode')}
                        </div>
                        `
                                : ''
                        }
                        ${
                            this.availableNodes.length > 0
                                ? `
                        <div class="agent-input-toolbar-item" data-toolbar-priority="3">
                            ${this._renderToolbarSelect('node')}
                        </div>
                        `
                                : ''
                        }
                        <div class="agent-input-toolbar-item" data-toolbar-priority="4">
                            <button id="agent-input-skill-btn" class="agent-input-toolbar-control">
                                ${SKILL_ICON_SVG}
                                <span>${this.t('renderer.agentInput.skillLabel')}</span>
                            </button>
                            ${renderDropdownPanel({
                                id: 'agent-input-skill-panel',
                                className: 'ctx-menu ctx-menu-hidden',
                                hidden: false,
                                scrollable: false,
                                header: renderDropdownSearch({
                                    id: 'agent-input-skill-search',
                                    label: this.t('renderer.agentInput.skill.searchPlaceholder')
                                }),
                                content: '<div id="agent-input-skill-list" class="ctx-menu-list"></div>',
                                footer: `<div class="ctx-menu-footer">
                                    <button id="agent-input-skill-install-btn" class="ctx-install-btn">
                                        <i class="fas fa-plus"></i>
                                        <span>${escapeHtml(this.t('renderer.agentInput.skill.install'))}</span>
                                    </button>
                                </div>`
                            })}
                        </div>
                        ${searchButton}
                        ${goalButton}
                        <div
                            id="agent-input-attached-file-list"
                            class="agent-input-toolbar-item"
                            data-toolbar-priority="5"
                        >
                            <button id="agent-input-file-add-btn" class="agent-input-toolbar-control" title="${this.t('renderer.agentInput.fileDrop.hint')}">
                                <i class="fas fa-paperclip"></i>
                                <span>${this.t('renderer.agentInput.fileDrop.hint')}</span>
                            </button>
                        </div>
                    </div>

                    <div class="agent-input-toolbar-right">
                        <button
                            id="agent-input-speech-btn"
                            type="button"
                            class="agent-speech-btn-round"
                            title="语音输入（点击开始，再次点击结束）"
                        >
                            <i class="fas fa-microphone"></i>
                        </button>
                        <div class="agent-send-group">
                            <button id="agent-input-submit-btn" class="agent-send-btn agent-send-inactive"
                                title="${submitTitle}">
                                <i class="fas ${submitIcon}"></i>
                                <span>${submitLabel}</span>
                            </button>
                            <div class="agent-send-divider"></div>
                            <button id="agent-input-clear-btn" class="agent-clear-btn" disabled
                                title="${this.t('renderer.agentInput.clearInput')}">
                                <i class="fas fa-trash-can"></i>
                            </button>
                        </div>
                        <button id="agent-input-stop-btn" class="agent-stop-btn" style="display:none;">
                            <span class="agent-stop-icon"><i class="fas fa-stop"></i></span>
                            <span>${this.t('renderer.agentInput.stop')}</span>
                        </button>
                    </div>
                </div>
            </div>
        </div>
        <!-- 底部信息区：固定高度，录音提示和免责声明互斥显示，避免布局跳动 -->
        <div class="agent-input-footer">
            <div id="agent-input-recording-hint" class="agent-recording-hint" style="display:none;">
                <i class="fas fa-microphone-alt"></i>
                <span>${this.t('renderer.agentInput.recording.hint')}</span>
            </div>
            ${this.getAttribute('hide-disclaimer') !== null ? '' : `<p id="agent-input-disclaimer" class="agent-input-footer-text">${this.t('common.aiDisclaimer')}</p>`}
        </div>
        <!-- 内联补全面板 -->
        <div id="agent-input-autocomplete" class="ctx-menu ctx-menu-hidden">
            <div id="agent-input-autocomplete-list" class="ctx-menu-list"></div>
        </div>
        `;

        this.setUpEventListeners();

        if (savedValue) {
            const newTextarea = this.querySelector('#agent-input-textarea');
            if (newTextarea) {
                newTextarea.value = savedValue;
                newTextarea.setSelectionRange(savedSelStart, savedSelEnd);
            }
        }

        this.updateInputState();
        this.updateModeIndicator();
        this._renderImagePreviews();
        // 首页输入框场景：组件销毁重建后恢复内存草稿中的图片附件与文件附件（文本已由 savedValue 恢复）。
        // prevTextarea 为空说明是首次渲染（新建组件），re-render 时附件仍挂在实例上，无需重复添加。
        if (!prevTextarea && this.hasAttribute('hide-goal')) {
            for (const img of _homeDraft.images) {
                this.addImage(img.dataUrl, img.name);
            }
            if (_homeDraft.filePaths.length > 0) {
                // 文件路径是瞬态引用：恢复时按当前文件系统重新校验，失效路径会被过滤。
                // restore 期间组件可能再次被销毁（切走），用标记让断连保存合并未完成恢复的路径。
                _homeDraft.restoringFilePaths = true;
                const draft = _homeDraft;
                this._restoringHomeFiles = this.attachFilePaths(draft.filePaths)
                    .catch(() => {})
                    .finally(() => {
                        draft.restoringFilePaths = false;
                        this._restoringHomeFiles = undefined;
                    });
            }
        }
        this._initToolbarOverflow();
        this._initInputHeightObserver();
    }

    /**
     * 监听宿主可用区域高度变化，并按当前内容双向调整输入框高度。
     * 观察区域不受输入框自身高度影响，因此不会形成 ResizeObserver 反馈循环。
     */
    _initInputHeightObserver() {
        if (this._inputHeightResizeObserver) {
            this._inputHeightResizeObserver.disconnect();
        }
        const heightReference = this.getInputHeightReference();
        if (!heightReference) return;
        this._inputHeightResizeObserver = new ResizeObserver(() => {
            this._scheduleAutoResizeTextarea();
        });
        this._inputHeightResizeObserver.observe(heightReference);
    }

    /**
     * 工具栏宽度不足时不再隐藏按钮，而是允许左侧区域横向滚动，
     * 并支持鼠标滚轮纵向滚动转换为横向滚动。
     */
    _initToolbarOverflow() {
        const toolbar = this.querySelector('.agent-input-toolbar-left');
        if (!toolbar) return;

        // 鼠标滚轮（纵向）在溢出时转换为横向滚动，触控板水平手势由浏览器原生支持
        const onWheel = (event) => {
            if (toolbar.scrollWidth <= toolbar.clientWidth + 1) return;
            // 工具栏内的弹出面板是可纵向滚动的浮层，滚轮要留给它们自己
            if (typeof event.target?.closest === 'function' && event.target.closest('.ctx-menu, .od-dropdown-panel'))
                return;
            if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
                toolbar.scrollLeft += event.deltaY;
                event.preventDefault();
            }
        };
        toolbar.addEventListener('wheel', onWheel, { passive: false });
        this._toolbarWheelHandler = onWheel;
    }

    /**
     * 生成模型按钮的显示文字：模型名
     */
    getModelButtonLabel() {
        return this.selectedModel || this._t('renderer.model.select');
    }

    /**
     * 生成模型按钮的内部 HTML：视觉能力图标 + 推理档位图标 + 模型名。
     * 全量渲染与局部同步共用同一份逻辑，避免图标、文字与实际模型不一致。
     */
    _renderModelButtonContent() {
        const hasVision = this.visionMap[this.selectedModel] === true;
        const effort = this.getEffectiveReasoningEffort();
        const effortIcon = effort ? `<span class="agent-effort-icon">${getEffortIconSVG(effort)}</span>` : '';
        return `${getModelIconTile(hasVision)}${effortIcon}<span>${escapeHtml(this.getModelButtonLabel())}</span>`;
    }

    /**
     * 仅更新模型按钮的内容（模型名、视觉图标、推理档位图标），不全量重渲染。
     * 切换模型或推理档位时调用，保证三者始终与当前选择一致。
     */
    _updateModelButton() {
        const btn = this.querySelector('#agent-input-model-btn');
        if (!btn) return;
        btn.innerHTML = this._renderModelButtonContent();
    }

    /**
     * 通用弹出面板定位逻辑：优先向上弹出，空间不足时向下弹出并限制高度
     */
    positionPanel(btn, panel, panelWidth = 220, maxHeight = 280) {
        const rect = btn.getBoundingClientRect();
        const panelHeight = Math.min(maxHeight, panel.scrollHeight);
        // 面板挂在 #app-root 子树内，fixed 坐标原点是内容区而非视口（见 window-frame.ts）；
        // 防溢出修正同样基于可视内容区，避免收进阴影边距
        const view = visibleViewportRect();
        const origin = fixedLayerOrigin(panel);
        let left = rect.left;
        if (left + panelWidth > view.right) {
            left = view.right - panelWidth - 8;
        }
        left = Math.max(view.left + 8, left);

        const spaceAbove = rect.top;
        const spaceBelow = view.bottom - rect.bottom;

        let top;
        if (spaceAbove >= panelHeight + 8) {
            top = rect.top - panelHeight - 8;
            panel.style.maxHeight = maxHeight + 'px';
        } else if (spaceBelow >= panelHeight + 8) {
            top = rect.bottom + 8;
            panel.style.maxHeight = maxHeight + 'px';
        } else if (spaceAbove >= spaceBelow) {
            const availHeight = Math.max(120, spaceAbove - 16);
            top = rect.top - availHeight - 8;
            panel.style.maxHeight = availHeight + 'px';
        } else {
            const availHeight = Math.max(120, spaceBelow - 16);
            top = rect.bottom + 8;
            panel.style.maxHeight = availHeight + 'px';
        }
        panel.style.top = top - origin.y + 'px';
        panel.style.left = left - origin.x + 'px';
    }

    /**
     * 关闭所有弹出面板
     */
    closeAllPanels() {
        this.closeModelPanel();
        closeDropdownSelect(this.querySelector('#agent-input-mode-btn'));
        closeDropdownSelect(this.querySelector('#agent-input-node-btn'));
        this.toggleSkillPanel(true);
        this.closeAutocompletePanel();
    }

    closeModelPanel() {
        this._modelPicker?.close();
    }

    _bindModelPicker(trigger) {
        this._modelPicker = bindModelPicker({
            id: 'agent-input-model',
            mount: trigger.parentElement,
            trigger,
            effortMenuWidth: 200,
            getModels: () =>
                this.availableModels.map((model) => ({
                    value: model.alias,
                    label: model.alias,
                    modelName: model.model_name,
                    providerName: model.provider_name,
                    vision: this.visionMap[model.alias] === true,
                    efforts: this.getSupportedEffortValues(model.alias)
                })),
            getValue: () => ({ model: this.selectedModel, effort: this.getEffectiveReasoningEffort() }),
            t: (key) => this.t(key),
            // 悬停已展开档位菜单：点模型名即选中该模型（默认档位），选具体档位走右侧箭头
            selectDefaultOnClick: true,
            onOpen: () => this.closeAllPanels(),
            focusAfterEscape: () => this.focus(),
            onChange: async ({ model, effort }) => {
                this.selectedModel = model;
                // 写入设置前同步更新按钮，避免选择后按钮滞后一拍。
                this.setReasoningEffort(effort);
                if (this.isModelNotSelected) {
                    this.isModelNotSelected = false;
                    this.updateInputState();
                }
                if (!this.taskId) await updateSettingForModelChange(model, effort);
                this.dispatchEvent(
                    new CustomEvent('model-changed', {
                        detail: { model, reasoningEffort: effort },
                        bubbles: true
                    })
                );
            }
        });
    }

    toggleSkillPanel(forceClose = false) {
        this._skillPanelEvents?.abort();
        const panel = this.querySelector('#agent-input-skill-panel');
        if (!panel) return;
        if (forceClose || panel.classList.contains('ctx-menu-visible')) {
            panel.classList.remove('ctx-menu-visible');
            panel.classList.add('ctx-menu-hidden');
            this.skillPanelOpen = false;
            this._hideSkillPreviewCard();
        } else {
            this.closeModelPanel();
            closeDropdownSelect(this.querySelector('#agent-input-mode-btn'));
            closeDropdownSelect(this.querySelector('#agent-input-node-btn'));
            const events = new AbortController();
            this._skillPanelEvents = events;
            this.loadSkills().then(() => {
                if (events.signal.aborted) return;
                this.renderSkillList();
                panel.classList.remove('ctx-menu-hidden');
                panel.classList.add('ctx-menu-visible');
                this.skillPanelOpen = true;

                const btn = this.querySelector('#agent-input-skill-btn');
                if (btn) {
                    this.positionPanel(btn, panel, 312, 320);
                }

                const closeOutside = (event) => {
                    // 滚动只在可能移动锚点时关闭：聊天记录/工具输出的自动滚动不应关掉面板。
                    if (event.type === 'scroll' && !scrollMovesAnchor(event, btn)) return;
                    const path = event.composedPath();
                    if (!path.includes(panel) && !path.includes(btn) && !path.includes(this._skillPreviewCard)) {
                        this.toggleSkillPanel(true);
                    }
                };
                document.addEventListener('click', closeOutside, { signal: events.signal });
                window.addEventListener('scroll', closeOutside, { capture: true, signal: events.signal });

                const searchInput = this.querySelector('#agent-input-skill-search');
                if (searchInput) {
                    searchInput.value = '';
                    searchInput.focus();
                }
            });
        }
    }

    _skillDescriptionForDisplay(skill) {
        // SkillMgr lists installed skills beside its own manage-skills command.
        if (
            skill.bundleName === 'skillmgr' &&
            skill.name === 'manage-skills' &&
            this.availableSkills.some(
                (entry) => entry !== skill && entry.bundleName === skill.bundleName && entry.name === skill.name
            )
        ) {
            return skill.description;
        }
        return getBuiltinSkillDescription(skill.bundleName, skill.name, skill.description, this._skillDescriptionT);
    }

    renderSkillList(filter = '') {
        const listEl = this.querySelector('#agent-input-skill-list');
        if (!listEl) return;
        const lowerFilter = filter.toLowerCase();
        const filtered = lowerFilter
            ? this.availableSkills.filter(
                  (s) => s.name.toLowerCase().includes(lowerFilter) || s.description.toLowerCase().includes(lowerFilter)
              )
            : this.availableSkills;

        if (filtered.length === 0) {
            listEl.innerHTML = `<div class="ctx-empty">${filter ? this.t('renderer.agentInput.skill.empty.search') : this.t('renderer.agentInput.skill.empty.none')}</div>`;
        } else {
            listEl.innerHTML = filtered
                .map((s) => {
                    const color = getSkillPastel(s.name);
                    const initial = getSkillInitial(s.name);
                    return `
                <button class="ctx-item-rich" data-skill-name="${s.name}">
                    <span class="ctx-icon-lg" style="background:${color.bg};color:${color.text};border-color:transparent;font-weight:700;font-size:14px;">
                        ${initial}
                    </span>
                    <span class="ctx-rich-body">
                        <span class="ctx-rich-label">${s.name}</span>
                        <span class="ctx-rich-desc">${escapeHtml(this._skillDescriptionForDisplay(s))}</span>
                    </span>
                </button>
            `;
                })
                .join('');
        }
        this.bindSkillItemEvents();
    }

    bindSkillItemEvents() {
        const items = this.querySelectorAll('#agent-input-skill-list .ctx-item-rich');
        const textarea = this.querySelector('#agent-input-textarea');
        items.forEach((item) => {
            item.addEventListener('click', (e) => {
                e.stopPropagation();
                const skillName = item.dataset.skillName;
                if (!skillName || !textarea) return;
                const prefix = `/${skillName} `;
                const cursorPos = textarea.selectionStart;
                const textBefore = textarea.value.substring(0, cursorPos);
                const textAfter = textarea.value.substring(cursorPos);
                textarea.value = textBefore + prefix + textAfter;
                const newPos = cursorPos + prefix.length;
                textarea.setSelectionRange(newPos, newPos);
                textarea.focus();
                textarea.dispatchEvent(new Event('input', { bubbles: true }));
                this.toggleSkillPanel(true);
            });

            // 悬停预览：显示技能完整描述
            const skillName = item.dataset.skillName;
            const skillData = this.availableSkills.find((s) => s.name === skillName);
            if (skillData) {
                item.addEventListener('mouseenter', () => this._showSkillPreviewCard(item, skillData));
                // 延迟收起：给指针留出从列表项移动到预览卡的时间，卡片自身 hover 会取消这次收起
                item.addEventListener('mouseleave', () => this._scheduleHideSkillPreviewCard());
            }
        });
    }

    _showSkillPreviewCard(item, skillData) {
        this._hideSkillPreviewCard();
        const color = getSkillPastel(skillData.name);
        const card = this._createPreviewCard(
            item,
            {
                id: 'agent-input-skill-preview',
                label: skillData.name,
                subtitle: skillData.bundleName,
                description: this._skillDescriptionForDisplay(skillData),
                iconHtml: escapeHtml(getSkillInitial(skillData.name)),
                iconBg: color.bg,
                iconText: color.text
            },
            { interactive: true }
        );
        // 预览卡可交互：指针停在卡片上时保持展示，移出后延迟收起
        card.addEventListener('mouseenter', () => this._cancelSkillPreviewHide());
        card.addEventListener('mouseleave', () => this._scheduleHideSkillPreviewCard());
        this._skillPreviewCard = card;
    }

    _scheduleHideSkillPreviewCard() {
        this._cancelSkillPreviewHide();
        this._skillPreviewHideTimer = setTimeout(() => {
            this._skillPreviewHideTimer = null;
            this._hideSkillPreviewCard();
        }, SKILL_PREVIEW_HIDE_DELAY_MS);
    }

    _cancelSkillPreviewHide() {
        if (this._skillPreviewHideTimer) {
            clearTimeout(this._skillPreviewHideTimer);
            this._skillPreviewHideTimer = null;
        }
    }

    _createPreviewCard(
        item,
        { id, label, subtitle, description, iconHtml, iconBg, iconText },
        { interactive = false } = {}
    ) {
        const card = document.createElement('div');
        card.id = id;
        card.className = 'ctx-preview-card';
        card.setAttribute('role', 'tooltip');
        card.innerHTML = `
            <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;">
                <span style="width:32px;height:32px;border-radius:8px;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:14px;background:${iconBg};color:${iconText};flex-shrink:0;">${iconHtml}</span>
                <div>
                    <div style="font-weight:600;font-size:14px;color:var(--ctx-ink);">${escapeHtml(label)}</div>
                    ${subtitle ? `<div style="font-size:11px;color:var(--ctx-ink3);margin-top:2px;">${escapeHtml(subtitle)}</div>` : ''}
                </div>
            </div>
            <div style="font-size:13px;color:var(--ctx-ink2);line-height:1.55;white-space:pre-wrap;">${escapeHtml(description)}</div>
        `;
        Object.assign(card.style, {
            position: 'fixed',
            zIndex: '9999',
            background: 'var(--ctx-bg)',
            border: '1px solid var(--ctx-border)',
            borderRadius: '12px',
            boxShadow: 'var(--ctx-shadow)',
            padding: '14px 16px',
            maxWidth: '360px',
            minWidth: '220px',
            maxHeight: '260px',
            overflowY: 'auto',
            // 滚到边缘不再把滚轮传给聊天记录等背景容器
            overscrollBehavior: 'contain',
            pointerEvents: interactive ? 'auto' : 'none',
            transition: 'opacity 0.12s ease'
        });
        document.body.appendChild(card);

        const rect = item.getBoundingClientRect();
        const spaceRight = window.innerWidth - rect.right;
        if (spaceRight > 380) {
            card.style.left = rect.right + 8 + 'px';
            card.style.top = Math.max(4, rect.top - 20) + 'px';
        } else {
            card.style.left = Math.max(4, rect.left - 380) + 'px';
            card.style.top = Math.max(4, rect.top - 20) + 'px';
        }

        // 保持卡片在视口内
        requestAnimationFrame(() => {
            const cardRect = card.getBoundingClientRect();
            if (cardRect.bottom > window.innerHeight - 8) {
                card.style.top = Math.max(4, window.innerHeight - cardRect.height - 8) + 'px';
            }
        });

        return card;
    }

    _hideSkillPreviewCard() {
        this._cancelSkillPreviewHide();
        if (this._skillPreviewCard) {
            this._skillPreviewCard.remove();
            this._skillPreviewCard = null;
        }
    }

    /**
     * 显示补全项（命令/技能）的完整介绍卡片。
     * 从列表项 DOM 的 data-* 属性读取元数据，支持悬停与键盘上下键选择。
     */
    _showAutocompletePreviewCard(item) {
        if (!item) return;
        const fullDesc = item.dataset.fullDesc;
        if (fullDesc == null) return;
        this._hideAutocompletePreviewCard();

        const label = item.dataset.label || item.textContent?.trim() || '';
        const bundleName = item.dataset.bundle || '';
        const isCommand = item.dataset.isCommand === '1';
        const iconClass = item.dataset.icon || '';
        const iconBg = item.dataset.iconBg || '#F0F0F5';
        const iconText = item.dataset.iconText || '#636366';

        let iconHtml;
        if (isCommand && iconClass) {
            iconHtml = `<i class="fas ${escapeHtml(iconClass)}" style="font-size:14px;"></i>`;
        } else {
            iconHtml = escapeHtml((label[0] || '/').toUpperCase());
        }
        const typeLabel = isCommand
            ? this.t('renderer.agentInput.autocomplete.preview.command')
            : this.t('renderer.agentInput.autocomplete.preview.skill');

        this._autocompletePreviewCard = this._createPreviewCard(item, {
            id: 'agent-input-autocomplete-preview',
            label,
            subtitle: typeLabel + (bundleName ? ` · ${bundleName}` : ''),
            description: fullDesc,
            iconHtml,
            iconBg,
            iconText
        });
    }

    _hideAutocompletePreviewCard() {
        if (this._autocompletePreviewCard) {
            this._autocompletePreviewCard.remove();
            this._autocompletePreviewCard = null;
        }
    }

    handleInstallSkill() {
        // 关闭技能面板，跳转到技能中心让用户选择安装方式（市场或手动导入）
        this.toggleSkillPanel(true);
        window.globalControlAPI?.openApplication('skillmgr');
    }

    // ── 内联补全面板 ────────────────────────────────────────

    /**
     * 获取 textarea 中光标的像素位置（相对于视口）
     * 用于定位补全面板跟随光标位置
     */
    getCaretCoordinates(textarea) {
        const value = textarea.value;
        const cursorPos = textarea.selectionStart;

        // 获取计算后的样式
        const computedStyle = window.getComputedStyle(textarea);

        // 创建镜像元素来测量光标位置
        const mirror = document.createElement('div');
        mirror.style.cssText = `
            position: absolute;
            visibility: hidden;
            white-space: pre-wrap;
            word-wrap: break-word;
            overflow: hidden;
            font-family: ${computedStyle.fontFamily};
            font-size: ${computedStyle.fontSize};
            line-height: ${computedStyle.lineHeight};
            padding: ${computedStyle.padding};
            border: ${computedStyle.border};
            box-sizing: ${computedStyle.boxSizing};
            width: ${textarea.clientWidth}px`;

        document.body.appendChild(mirror);

        // 将光标位置之前的文本放入镜像
        const textBeforeCursor = value.substring(0, cursorPos);
        mirror.textContent = textBeforeCursor;

        // 在光标位置放置一个标记元素
        const marker = document.createElement('span');
        marker.textContent = '|';
        mirror.appendChild(marker);

        // 获取标记元素的位置（在移除之前）
        const markerRect = marker.getBoundingClientRect();
        const mirrorRect = mirror.getBoundingClientRect();
        const textareaRect = textarea.getBoundingClientRect();

        // 清理镜像元素
        document.body.removeChild(mirror);

        // 计算光标相对于 textarea 的位置
        return {
            left: textareaRect.left + (markerRect.left - mirrorRect.left),
            top: textareaRect.top + (markerRect.top - mirrorRect.top),
            textareaRect: textareaRect
        };
    }

    _parseSlashCommandInput(message) {
        const trimmed = message.trim();
        if (!trimmed.startsWith('/')) return null;
        const match = trimmed.match(/^\/([a-z0-9][a-z0-9._-]*)(?:\s+([\s\S]*))?$/i);
        if (!match) return null;
        const command = getSlashCommands().find((candidate) => candidate.name.toLowerCase() === match[1].toLowerCase());
        if (!command) return null;
        return { name: command.name, args: match[2] || '' };
    }

    /**
     * 处理输入变化，检测 / 和 @ 触发补全
     */
    handleAutocompleteInput(textarea) {
        const value = textarea.value;
        const cursorPos = textarea.selectionStart;
        const textBefore = value.substring(0, cursorPos);

        // 检测 / 技能补全：行首的 / 或者前面是空白的 /
        const slashMatch = textBefore.match(/(?:^|\s)(\/[a-z0-9][a-z0-9._-]*?)$|(?:^|\s)(\/)$/i);
        if (slashMatch) {
            const prefix = slashMatch[1] || slashMatch[2];
            const nameFilter = prefix.slice(1).toLowerCase();

            // 收集匹配的技能
            const filteredSkills = this.availableSkills.filter(
                (s) => !nameFilter || s.name.toLowerCase().includes(nameFilter)
            );
            // 收集匹配的 slash command
            const matchedCommands = filterSlashCommands(nameFilter);

            const items = [];

            // 先放技能（带 skill 柔和色图标）
            for (const s of filteredSkills) {
                const description = this._skillDescriptionForDisplay(s);
                const color = getSkillPastel(s.name);
                const initial = getSkillInitial(s.name);
                items.push({
                    value: s.name,
                    label: s.name,
                    description: escapeHtml(description.slice(0, 80)),
                    fullDescription: description,
                    bundleName: s.bundleName,
                    icon: null,
                    iconClass: 'skill-icon',
                    pastelBg: color.bg,
                    pastelText: color.text,
                    initial,
                    isCommand: false
                });
            }

            // 再放 slash commands（带 command 图标）
            for (const cmd of matchedCommands) {
                if (cmd.name === 'fork' && this.hasAttribute('disable-fork')) continue;
                items.push({
                    value: cmd.name,
                    label: cmd.name,
                    description: cmd.description,
                    fullDescription: cmd.description,
                    icon: cmd.icon,
                    iconClass: 'command-icon',
                    pastelBg: cmd.iconBg,
                    pastelText: cmd.iconColor,
                    initial: null,
                    isCommand: true,
                    acceptsArgs: cmd.acceptsArgs === true
                });
            }

            if (items.length > 0) {
                // 如果是新触发（之前没有打开），记录光标位置
                if (!this.autocompleteOpen) {
                    this._autocompleteTriggerPosition = this.getCaretCoordinates(textarea);
                }
                this.autocompleteMode = 'slash';
                this.autocompleteItems = items;
                this.autocompleteSelectedIndex = 0;
                this.showAutocompletePanel(textarea);
                return;
            }
        }

        // 检测 @ 文件补全
        const atMatch = this.extractAtQuery(textBefore);
        if (atMatch) {
            // 如果是新触发（之前没有打开），记录光标位置
            if (!this.autocompleteOpen) {
                this._autocompleteTriggerPosition = this.getCaretCoordinates(textarea);
            }
            if (this._fileCompleteTimer) clearTimeout(this._fileCompleteTimer);
            this._fileCompleteTimer = setTimeout(() => {
                this.loadFileCompletions(atMatch.query, textarea);
            }, 150);
            return;
        }

        this.closeAutocompletePanel();
    }

    /**
     * 从文本末尾向前查找 @ 前缀
     */
    extractAtQuery(text) {
        const delimiters = new Set([' ', '\t', '"', "'", '=']);
        for (let i = text.length - 1; i >= 0; i--) {
            if (text[i] === '@' && (i === 0 || delimiters.has(text[i - 1]))) {
                return { fullPrefix: text.slice(i), query: text.slice(i + 1) };
            }
        }
        return null;
    }

    /**
     * 通过 IPC 获取文件列表进行补全
     * 支持两种模式：
     * 1. 路径浏览模式：输入包含 / 时，浏览指定目录
     * 2. 关键词搜索模式：输入只是关键词时，全局搜索匹配文件
     */
    async loadFileCompletions(query, textarea) {
        try {
            // 任务级工作空间优先：打开历史任务时补全跟随任务绑定的目录，
            // 任务切换工作空间后也随之更新；未绑定时回退到全局有效工作空间
            if (this._taskWorkspace) {
                this._workspacePath = this._taskWorkspace.replace(/\\/g, '/');
            } else if (window.workspaceAPI?.getEffectiveWorkspace) {
                // 每次触发补全都重新读取当前有效工作空间，避免切换工作空间后补全范围仍停留在旧目录
                const effective = await window.workspaceAPI.getEffectiveWorkspace();
                if (effective) {
                    this._workspacePath = effective.replace(/\\/g, '/');
                }
            }
            if (!this._workspacePath) return;

            const normalizedQuery = query.replace(/\\/g, '/');
            const items = [];

            if (normalizedQuery.includes('/')) {
                // 路径浏览模式：列出目录内容并前缀匹配
                const lastSlash = normalizedQuery.lastIndexOf('/');
                const displayBase = normalizedQuery.slice(0, lastSlash + 1);
                const filter = normalizedQuery.slice(lastSlash + 1).toLowerCase();
                const expandedDir = displayBase.startsWith('/') ? displayBase : this._workspacePath + '/' + displayBase;

                let dirEntries = null;
                if (window.fsAPI?.listDirectory) {
                    try {
                        dirEntries = await window.fsAPI.listDirectory(expandedDir);
                    } catch {
                        // 目录不存在，回退到关键词搜索
                    }
                }

                if (dirEntries) {
                    for (const entry of dirEntries) {
                        if (entry.name.startsWith('.')) continue;
                        if (filter && !entry.name.toLowerCase().startsWith(filter)) continue;
                        const relativePath = displayBase + entry.name;
                        const displayPath = entry.isDirectory ? relativePath + '/' : relativePath;
                        items.push({
                            value: '@' + displayPath,
                            label: entry.name + (entry.isDirectory ? '/' : ''),
                            description: displayPath,
                            icon: entry.isDirectory ? 'fa-folder' : 'fa-file',
                            iconClass: entry.isDirectory ? 'dir-icon' : ''
                        });
                        if (items.length >= 20) break;
                    }
                } else {
                    // 目录不存在：回退到关键词搜索，用路径片段过滤
                    if (window.fsAPI?.searchFilesByKeywordInPath) {
                        const searchKeyword =
                            filter || displayBase.replace(/\/$/, '').split('/').pop() || normalizedQuery;
                        const results = await window.fsAPI.searchFilesByKeywordInPath(
                            searchKeyword,
                            this._workspacePath
                        );
                        for (const result of results) {
                            let relativePath = result.path.replace(/\\/g, '/');
                            if (relativePath.startsWith(this._workspacePath)) {
                                relativePath = relativePath.slice(this._workspacePath.length);
                                if (relativePath.startsWith('/')) relativePath = relativePath.slice(1);
                            }
                            if (!relativePath.toLowerCase().includes(normalizedQuery.toLowerCase())) continue;
                            const isDir = relativePath.endsWith('/');
                            const fileName = relativePath.split('/').pop() || relativePath;
                            items.push({
                                value: '@' + relativePath,
                                label: fileName + (isDir ? '/' : ''),
                                description: relativePath,
                                icon: isDir ? 'fa-folder' : 'fa-file',
                                iconClass: isDir ? 'dir-icon' : ''
                            });
                            if (items.length >= 20) break;
                        }
                    }
                }
            } else {
                // 关键词搜索模式：在工作空间范围内搜索文件名
                if (!window.fsAPI?.searchFilesByKeywordInPath) return;

                const keyword = normalizedQuery.toLowerCase();
                const results = await window.fsAPI.searchFilesByKeywordInPath(keyword, this._workspacePath);

                for (const result of results) {
                    // result.path 是绝对路径，转换为相对于工作区的路径
                    let relativePath = result.path.replace(/\\/g, '/');
                    if (relativePath.startsWith(this._workspacePath)) {
                        relativePath = relativePath.slice(this._workspacePath.length);
                        if (relativePath.startsWith('/')) relativePath = relativePath.slice(1);
                    }

                    const isDir = relativePath.endsWith('/');
                    const displayPath = isDir ? relativePath : relativePath;
                    const fileName = relativePath.split('/').pop() || relativePath;

                    items.push({
                        value: '@' + displayPath,
                        label: fileName + (isDir ? '/' : ''),
                        description: displayPath,
                        icon: isDir ? 'fa-folder' : 'fa-file',
                        iconClass: isDir ? 'dir-icon' : ''
                    });
                    if (items.length >= 20) break;
                }
            }

            if (items.length > 0) {
                this.autocompleteMode = 'file';
                this.autocompleteItems = items;
                this.autocompleteSelectedIndex = 0;
                this.showAutocompletePanel(textarea);
            } else {
                this.closeAutocompletePanel();
            }
        } catch {
            this.closeAutocompletePanel();
        }
    }

    /**
     * 显示补全面板并定位到 textarea
     */
    showAutocompletePanel(textarea) {
        const panel = this.querySelector('#agent-input-autocomplete');
        const listEl = this.querySelector('#agent-input-autocomplete-list');
        if (!panel || !listEl) return;

        listEl.innerHTML = this.autocompleteItems
            .map((item, idx) => {
                let iconContent;
                if (item.isCommand) {
                    // Slash command：使用 FontAwesome 图标
                    iconContent = `<span class="ctx-icon-lg ${item.iconClass || ''}" style="background:${item.pastelBg};color:${item.pastelText};"><i class="fas ${item.icon}" style="font-size:14px;"></i></span>`;
                } else if (item.initial) {
                    // Skill：首字母 / 表情图标
                    iconContent = `<span class="ctx-icon-lg ${item.iconClass || ''}" style="background:${item.pastelBg};color:${item.pastelText};font-weight:700;font-size:12px;">${item.initial}</span>`;
                } else {
                    iconContent = `<span class="ctx-icon-lg ${item.iconClass || ''}"><i class="fas ${item.icon}"></i></span>`;
                }
                const metaAttrs =
                    item.fullDescription != null
                        ? ` data-full-desc="${escapeHtml(item.fullDescription)}"` +
                          ` data-label="${escapeHtml(item.label)}"` +
                          ` data-icon="${escapeHtml(item.icon || '')}"` +
                          ` data-icon-bg="${escapeHtml(item.pastelBg || '')}"` +
                          ` data-icon-text="${escapeHtml(item.pastelText || '')}"` +
                          (item.bundleName ? ` data-bundle="${escapeHtml(item.bundleName)}"` : '') +
                          (item.isCommand ? ' data-is-command="1"' : '')
                        : '';
                return `
            <button class="ctx-item-rich${idx === this.autocompleteSelectedIndex ? ' selected' : ''}" data-idx="${idx}"${metaAttrs}>
                ${iconContent}
                <span class="ctx-rich-body">
                    <span class="ctx-rich-label">${this.autocompleteMode === 'file' ? '' : '/'}${item.label}</span>
                    ${item.description ? `<span class="ctx-rich-desc">${item.description}</span>` : ''}
                </span>
            </button>
        `;
            })
            .join('');

        panel.classList.remove('ctx-menu-hidden');
        panel.classList.add('ctx-menu-visible');
        this.autocompleteOpen = true;

        // 使用触发时记录的光标位置，如果没有则使用 textarea 位置作为后备
        const triggerPos = this._autocompleteTriggerPosition;
        const textareaRect = textarea.getBoundingClientRect();

        // 面板挂在 #app-root 子树内，fixed 坐标原点是内容区而非视口（见 window-frame.ts）
        const view = visibleViewportRect();
        const origin = fixedLayerOrigin(panel);

        // 计算基准位置（光标位置或 textarea 左边界）
        const baseLeft = triggerPos ? triggerPos.left : textareaRect.left;
        const baseTop = triggerPos ? triggerPos.top : textareaRect.top;

        const panelHeight = Math.min(260, panel.scrollHeight);
        const spaceAbove = baseTop;
        const spaceBelow = view.bottom - baseTop;

        let top;
        if (spaceAbove >= panelHeight + 8) {
            top = baseTop - panelHeight - 4;
            panel.style.maxHeight = '';
        } else if (spaceBelow >= panelHeight + 8) {
            top = baseTop + 20; // 光标高度约 20px
            panel.style.maxHeight = '';
        } else if (spaceAbove >= spaceBelow) {
            const h = Math.max(100, spaceAbove - 12);
            top = baseTop - h - 4;
            panel.style.maxHeight = h + 'px';
        } else {
            const h = Math.max(100, spaceBelow - 32);
            top = baseTop + 20;
            panel.style.maxHeight = h + 'px';
        }
        panel.style.top = top - origin.y + 'px';

        // 水平位置：使用触发时的光标位置
        let left = baseLeft;
        if (left + 300 > view.right) left = view.right - 300 - 8;
        panel.style.left = Math.max(view.left + 8, left) - origin.x + 'px';

        this.bindAutocompleteItemEvents();
    }

    closeAutocompletePanel() {
        const panel = this.querySelector('#agent-input-autocomplete');
        if (!panel) return;
        panel.classList.remove('ctx-menu-visible');
        panel.classList.add('ctx-menu-hidden');
        this.autocompleteOpen = false;
        this.autocompleteMode = null;
        this._autocompleteTriggerPosition = null;
        this._hideAutocompletePreviewCard();
    }

    bindAutocompleteItemEvents() {
        const items = this.querySelectorAll('#agent-input-autocomplete-list .ctx-item-rich');
        items.forEach((item) => {
            item.addEventListener('mousedown', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const idx = parseInt(item.dataset.idx, 10);
                this.applyAutocomplete(idx);
            });
            item.addEventListener('mouseenter', () => {
                const idx = parseInt(item.dataset.idx, 10);
                this.autocompleteSelectedIndex = idx;
                this.updateAutocompleteSelection();
            });
            item.addEventListener('mouseleave', () => {
                this._hideAutocompletePreviewCard();
            });
        });
    }

    updateAutocompleteSelection() {
        const items = this.querySelectorAll('#agent-input-autocomplete-list .ctx-item-rich');
        let selectedEl = null;
        items.forEach((el, i) => {
            if (i === this.autocompleteSelectedIndex) {
                el.classList.add('selected');
                el.scrollIntoView({ block: 'nearest' });
                selectedEl = el;
            } else {
                el.classList.remove('selected');
            }
        });
        // 键盘上下键切换时同步预览卡片
        if (selectedEl && selectedEl.dataset.fullDesc != null) {
            this._showAutocompletePreviewCard(selectedEl);
        } else {
            this._hideAutocompletePreviewCard();
        }
    }

    /**
     * 应用选中的补全项到 textarea
     */
    applyAutocomplete(index) {
        const textarea = this.querySelector('#agent-input-textarea');
        if (!textarea || index < 0 || index >= this.autocompleteItems.length) return;

        const item = this.autocompleteItems[index];
        const cursorPos = textarea.selectionStart;
        const textBefore = textarea.value.substring(0, cursorPos);
        const textAfter = textarea.value.substring(cursorPos);

        if (this.autocompleteMode === 'slash') {
            if (item.isCommand) {
                if (item.acceptsArgs) {
                    const slashMatch = textBefore.match(/(?:^|\s)(\/[a-z0-9][a-z0-9._-]*?)$|(?:^|\s)(\/)$/i);
                    if (slashMatch) {
                        const matchStr = slashMatch[1] || slashMatch[2];
                        const matchStart = cursorPos - matchStr.length;
                        const replacement = '/' + item.value + ' ';
                        textarea.value = textBefore.substring(0, matchStart) + replacement + textAfter;
                        const newPos = matchStart + replacement.length;
                        textarea.setSelectionRange(newPos, newPos);
                        textarea.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                    textarea.focus();
                    this.closeAutocompletePanel();
                    return;
                }
                // 无参数 Slash command：直接执行命令
                this.closeAutocompletePanel();
                textarea.focus();
                this._executeSlashCommand(item.value);
                return;
            }
            // Skill（slash 模式下）：替换 /prefix 为 /skillname + 空格
            const slashMatch = textBefore.match(/(?:^|\s)(\/[a-z0-9][a-z0-9._-]*?)$|(?:^|\s)(\/)$/i);
            if (slashMatch) {
                const matchStr = slashMatch[1] || slashMatch[2];
                const matchStart = cursorPos - matchStr.length;
                const replacement = '/' + item.value + ' ';
                textarea.value = textBefore.substring(0, matchStart) + replacement + textAfter;
                const newPos = matchStart + replacement.length;
                textarea.setSelectionRange(newPos, newPos);
            }
        } else if (this.autocompleteMode === 'file') {
            // 替换 @query 为 @path
            const atMatch = this.extractAtQuery(textBefore);
            if (atMatch) {
                const matchStart = cursorPos - atMatch.fullPrefix.length;
                const replacement = item.value;
                // 如果是目录，不加空格（继续补全子路径）
                const suffix = replacement.endsWith('/') ? '' : ' ';
                textarea.value = textBefore.substring(0, matchStart) + replacement + suffix + textAfter;
                const newPos = matchStart + replacement.length + suffix.length;
                textarea.setSelectionRange(newPos, newPos);
            }
        }

        textarea.focus();
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        this.closeAutocompletePanel();

        // 如果选中的是目录，延迟触发下一级补全
        if (this.autocompleteMode === 'file' && item.value.endsWith('/')) {
            setTimeout(() => {
                this.handleAutocompleteInput(textarea);
            }, 50);
        }
    }

    /**
     * 处理补全面板中的键盘导航
     * @returns {boolean} 是否消费了按键事件
     */
    handleAutocompleteKeydown(e) {
        if (!this.autocompleteOpen) return false;

        if (e.key === 'ArrowDown') {
            e.preventDefault();
            this.autocompleteSelectedIndex = (this.autocompleteSelectedIndex + 1) % this.autocompleteItems.length;
            this.updateAutocompleteSelection();
            return true;
        }
        if (e.key === 'ArrowUp') {
            e.preventDefault();
            this.autocompleteSelectedIndex =
                (this.autocompleteSelectedIndex - 1 + this.autocompleteItems.length) % this.autocompleteItems.length;
            this.updateAutocompleteSelection();
            return true;
        }
        if (e.key === 'Tab' || e.key === 'Enter') {
            // 仅在补全面板打开且不是 Ctrl+Enter 时消费
            if (e.key === 'Enter' && e.ctrlKey) return false;
            e.preventDefault();
            this.applyAutocomplete(this.autocompleteSelectedIndex);
            return true;
        }
        if (e.key === 'Escape') {
            e.preventDefault();
            this.closeAutocompletePanel();
            return true;
        }
        return false;
    }

    _handleDocumentClick(event) {
        if (!this.autocompleteOpen) return;
        const panel = this.querySelector('#agent-input-autocomplete');
        const textarea = this.querySelector('#agent-input-textarea');
        if (panel && !panel.contains(event.target) && event.target !== textarea) {
            this.closeAutocompletePanel();
        }
    }

    setUpEventListeners() {
        const container = this.querySelector('#agent-input-container');
        const textarea = this.querySelector('#agent-input-textarea');
        const submitBtn = this.querySelector('#agent-input-submit-btn');
        const stopBtn = this.querySelector('#agent-input-stop-btn');
        const fileAddBtn = this.querySelector('#agent-input-file-add-btn');

        // 模型选择面板
        const modelBtn = this.querySelector('#agent-input-model-btn');
        if (modelBtn) this._bindModelPicker(modelBtn);

        bindDropdownSelects(this);
        const mode = this.querySelector('#agent-input-mode-btn');
        const node = this.querySelector('#agent-input-node-btn');
        for (const trigger of [mode, node]) {
            trigger?.addEventListener('dropdown-open', () => {
                this.closeModelPanel();
                closeDropdownSelect(trigger === mode ? node : mode);
                this.toggleSkillPanel(true);
                this.closeAutocompletePanel();
            });
        }
        mode?.addEventListener('change', () => this.setMode(mode.value));
        node?.addEventListener('change', async () => {
            updateDropdownSelect(node, node.value, undefined, true);
            try {
                await this.setExecutionNode(node.value);
                this.dispatchEvent(
                    new CustomEvent('execution-node-changed', {
                        detail: { nodeId: this.selectedExecutionNodeId || null },
                        bubbles: true
                    })
                );
            } catch (err) {
                console.warn('Failed to set execution node:', err);
            } finally {
                updateDropdownSelect(node, this.selectedExecutionNodeId, undefined, false);
            }
        });

        // 技能选择面板
        const skillBtn = this.querySelector('#agent-input-skill-btn');
        const skillSearch = this.querySelector('#agent-input-skill-search');
        const searchBtn = this.querySelector('#agent-search-toggle');

        if (skillBtn) {
            skillBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.toggleSkillPanel();
            });
        }
        if (skillSearch) {
            skillSearch.addEventListener('input', (e) => {
                this.renderSkillList(e.target.value);
            });
            skillSearch.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    this.toggleSkillPanel(true);
                    textarea.focus();
                }
                e.stopPropagation();
            });
            skillSearch.addEventListener('click', (e) => e.stopPropagation());
        }

        const skillInstallBtn = this.querySelector('#agent-input-skill-install-btn');
        if (skillInstallBtn) {
            skillInstallBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.handleInstallSkill();
            });
        }
        if (searchBtn) {
            searchBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.setSearchMode(!this.searchMode);
                this.dispatchEvent(
                    new CustomEvent('searchModeChanged', {
                        detail: { enabled: this.searchMode },
                        bubbles: true
                    })
                );
            });
        }

        const goalBtn = this.querySelector('#agent-goal-btn');
        if (goalBtn) {
            goalBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.dispatchEvent(
                    new CustomEvent('open-goal-creation', {
                        bubbles: true,
                        composed: true
                    })
                );
            });
        }

        this.bindSkillItemEvents();

        // 提交消息的函数
        const handleSubmit = async (opposite = false) => {
            if (this.speechRecording || this._taskLoadingLocked || this._submitting) {
                return;
            }

            const text = textarea.value;
            const message = text.trim();

            // 模型未选择时禁止发送；任务运行中则允许加入队列。
            if (this.isModelNotSelected) {
                return;
            }

            if (message === '' && this.attachedImages.length === 0) {
                return;
            }

            const unsupported = await this.getUnsupportedFilePaths(this.attachedFilePaths);
            if (this._taskLoadingLocked || this._submitting || this.getCurrentText() !== text) return;
            if (unsupported.length > 0) {
                const cursorPos = textarea.selectionStart;
                this.attachedFilePaths = this.attachedFilePaths.filter((p) => !unsupported.includes(p));
                this.render();
                this.pasteFilePathsToTextarea(unsupported, cursorPos);
                return;
            }
            const slashCommand = this._parseSlashCommandInput(message);
            if (slashCommand && this.attachedImages.length === 0 && this.attachedFilePaths.length === 0) {
                this._executeSlashCommand(slashCommand.name, slashCommand.args);
                return;
            }

            // 运行中只选择消息的投递方式；引导不会停止正在进行的模型请求。
            if (this.isRunning && (message || this.attachedImages.length > 0)) {
                const mode = opposite ? (this.followUpBehavior === 'steer' ? 'queue' : 'steer') : this.followUpBehavior;
                const queueEvent = new CustomEvent(mode, {
                    detail: {
                        message: message,
                        attachedFilePaths: [...this.attachedFilePaths],
                        attachedImages: this.attachedImages.map((img) => img.dataUrl),
                        selectedModel: this.selectedModel || undefined,
                        reasoningEffort: this.getEffectiveReasoningEffort(),
                        selectedExecutionNodeId: this.selectedExecutionNodeId || null
                    },
                    bubbles: true
                });
                this.dispatchEvent(queueEvent);
                textarea.value = '';
                this.attachedFilePaths = [];
                this.attachedImages = [];
                // 队列投递不重建整块 UI（避免焦点/光标丢失），
                // 但文件胶囊与图片预览必须一并局部刷新，否则已发出的附件会残留在输入框
                this._renderFileTags();
                this._renderImagePreviews();
                this.updateSendButtonState();
                this._clearPersistedDraft();
                textarea.focus();
                return;
            }

            // 正常发送
            await this._submitAndClear({
                message,
                attachedFilePaths: [...this.attachedFilePaths],
                attachedImages: this.attachedImages.map((img) => img.dataUrl),
                selectedModel: this.selectedModel || undefined,
                reasoningEffort: this.getEffectiveReasoningEffort(),
                selectedExecutionNodeId: this.selectedExecutionNodeId || null
            });
        };

        submitBtn.addEventListener('click', () => {
            void handleSubmit();
        });

        const speechBtn = this.querySelector('#agent-input-speech-btn');
        if (speechBtn) {
            speechBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (performance.now() - this._lastSpeechButtonPointerAt < 350) {
                    return;
                }
                this.toggleSpeechInput(textarea, speechBtn, {
                    isBlocked: () => this.isModelNotSelected && !this.searchMode,
                    idlePlaceholder: this.getInputPlaceholder()
                });
            });
        }

        // 清除输入按钮
        const clearBtn = this.querySelector('#agent-input-clear-btn');
        if (clearBtn) {
            clearBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.clearInput();
                this.querySelector('#agent-input-textarea')?.focus();
            });
        }

        // 停止按钮事件
        if (stopBtn) {
            stopBtn.addEventListener('click', () => {
                if (this.onStopCallback) {
                    this.onStopCallback();
                }
            });
        }

        this._bindRemoveFileButtons();

        if (fileAddBtn) {
            fileAddBtn.addEventListener('click', async () => {
                if (!window.fsAPI?.selectChatAttachments) {
                    const paths = await window.fsAPI?.selectFile?.();
                    if (paths?.length) await this.attachFilePaths(paths);
                    return;
                }

                const taskId = this.taskId;
                try {
                    const { filePaths, images, failedImageNames } = await window.fsAPI.selectChatAttachments();
                    if (!this.isConnected || this.taskId !== taskId) return;
                    for (const { dataUrl, name } of images) this.addImage(dataUrl, name);
                    await this.attachFilePaths(filePaths);
                    if (failedImageNames.length) {
                        void window.notificationAPI?.sendNotification?.(
                            'error',
                            this.t('main.dialog.openFile'),
                            this.t('filemgr.image.error.invalid', { path: failedImageNames.join(', ') })
                        );
                    }
                } catch {
                    void window.notificationAPI?.sendNotification?.(
                        'error',
                        this.t('main.dialog.openFile'),
                        this.t('renderer.taskview.menu.operationFailed')
                    );
                }
            });
        }

        container.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.stopPropagation();
        });

        container.addEventListener('drop', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            const files = e.dataTransfer.files;
            const images = [];
            const directories = [];
            const attachableFiles = [];
            const taskId = this.taskId;
            const current = () => this.isConnected && this.taskId === taskId;
            const failed = (file) => {
                if (!current()) return;
                void window.notificationAPI?.sendNotification?.(
                    'error',
                    this.t('renderer.agentInput.fileDrop.hint'),
                    this.t('renderer.fileExplorer.preview.readFailed'),
                    escapeHtml(file.name)
                );
            };

            for (const file of files) {
                const ext = getFileExtension(file.name);
                if (file.type.startsWith('image/') || getChatImageMimeType(ext)) {
                    images.push(file);
                    continue;
                }
                try {
                    const filePath = await window.fsAPI.getFilePath(file);
                    const pathType = filePath && (await window.fsAPI.getPathType(filePath));
                    if (pathType === 'directory') directories.push(filePath);
                    else if (pathType === 'file') attachableFiles.push(filePath);
                    else failed(file);
                } catch {
                    failed(file);
                }
                if (!current()) return;
            }

            for (const image of images) {
                const reader = new FileReader();
                reader.onload = () => {
                    if (!current()) return;
                    this.addImage(reader.result, image.name || this.t('renderer.agentInput.image.dropped'));
                };
                reader.onerror = () => failed(image);
                reader.readAsDataURL(image);
            }

            for (const directory of directories) {
                // 如果是目录，直接插入到textarea当前光标位置
                const cursorPos = textarea.selectionStart;
                const textBefore = textarea.value.substring(0, cursorPos);
                const textAfter = textarea.value.substring(cursorPos);
                textarea.value = textBefore + directory + textAfter;
                // 设置光标位置到插入文本的末尾
                const newCursorPos = cursorPos + directory.length;
                textarea.setSelectionRange(newCursorPos, newCursorPos);
                // 触发input事件以通知内容变化
                textarea.dispatchEvent(new Event('input', { bubbles: true }));
            }

            await this.attachFilePaths(attachableFiles);
        });

        // 键盘事件：补全导航 + Enter/Ctrl+Enter 发送
        textarea.addEventListener('keydown', (e) => {
            // 普通对话模式下，未选择对话模型时禁止输入。
            if (this.isModelNotSelected && !this.searchMode) {
                e.preventDefault();
                return;
            }

            // 输入法组字过程中不处理
            if (e.isComposing || e.keyCode === 229) return;

            // 补全面板打开时优先处理键盘导航
            if (this.handleAutocompleteKeydown(e)) return;

            if (this.isRunning && !this.searchMode && e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.metaKey) {
                e.preventDefault();
                void handleSubmit(e.ctrlKey);
                return;
            }
            if (this.ctrlEnterSend) {
                if (e.ctrlKey && e.key === 'Enter') {
                    e.preventDefault();
                    void handleSubmit();
                }
            } else {
                if (e.key === 'Enter' && !e.ctrlKey && !e.shiftKey) {
                    e.preventDefault();
                    void handleSubmit();
                } else if (e.key === 'Enter' && e.ctrlKey) {
                    // Ctrl+Enter（含 Ctrl+Shift+Enter）换行：textarea 默认仅 Enter/Shift+Enter 换行
                    e.preventDefault();
                    this.insertNewlineAtCursor(textarea);
                }
            }
        });

        textarea.addEventListener('input', (e) => {
            this.dispatchEvent(
                new CustomEvent('contentChanged', {
                    detail: {
                        value: e.target.value
                    },
                    bubbles: true
                })
            );
            // 检测 / 和 @ 触发补全
            this.handleAutocompleteInput(textarea);
            // 根据内容自动调整高度
            this.autoResizeTextarea(textarea);
            // 更新发送按钮状态
            this.updateSendButtonState();
            // 任务草稿防抖持久化
            this._scheduleDraftSave();
        });

        textarea.addEventListener('paste', (e) => {
            const items = e.clipboardData?.items;
            if (!items) return;

            // PowerPoint 会附带图片预览；存在可用文本时保留 textarea 的原生文本粘贴。
            if (hasPowerPointClipboardText(e.clipboardData)) return;

            // 如果有图片，优先处理图片；其他文本由 textarea 原生粘贴逻辑处理
            const hasImage = Array.from(items).some((item) => item.type.startsWith('image/'));
            if (!hasImage) return;

            e.preventDefault();
            for (const item of items) {
                if (item.type.startsWith('image/')) {
                    const file = item.getAsFile();
                    if (!file) continue;
                    const reader = new FileReader();
                    reader.onload = () => {
                        this.addImage(reader.result, file.name || '粘贴的图片');
                    };
                    reader.readAsDataURL(file);
                }
            }
        });
    }

    handleSpeechButtonPointerDown(e) {
        const speechBtn = e.target?.closest?.('#agent-input-speech-btn');
        if (!speechBtn || !this.contains(speechBtn)) {
            return;
        }
        if (speechBtn.disabled && !this.speechRecording) {
            return;
        }

        e.preventDefault();
        e.stopPropagation();
        this._lastSpeechButtonPointerAt = performance.now();
        const textarea = this.querySelector('#agent-input-textarea');
        this.toggleSpeechInput(textarea, speechBtn, {
            isBlocked: () => this.isModelNotSelected && !this.searchMode,
            idlePlaceholder: this.getInputPlaceholder()
        });
    }
}

class ApplicationAgentInput extends SpeechAgentInput {
    /**
     * 这个组件用于显示嵌入在应用之中的悬浮AI输入框
     */

    constructor() {
        super();
        /**
         * 当前任务状态
         * @type {string}
         */
        this.taskStatus = 'waiting';
        /**
         * 停止任务的回调函数
         * @type {function | null}
         */
        this.onStopCallback = null;
    }

    disconnectedCallback() {
        this.releaseSpeechInput();
    }

    /**
     * 设置任务状态
     * @param {string} status 任务状态 ('running', 'waiting', 'stopped' 等)
     * @param {function | null} onStopCallback 停止任务的回调函数
     */
    setTaskStatus(status, onStopCallback = null) {
        this.taskStatus = status;
        this.onStopCallback = onStopCallback;
        this.updateDisplay();
    }

    /**
     * 更新显示状态（停止图标或渐变背景）
     */
    updateDisplay() {
        const gradientContainer = this.querySelector('#gradient-container');
        const stopButton = this.querySelector('#stop-task-button');
        const textarea = this.querySelector('#application-agent-input-textarea');

        if (!gradientContainer || !stopButton) {
            return;
        }

        if (this.taskStatus === 'running') {
            // 显示停止图标，隐藏渐变背景
            gradientContainer.classList.add('hidden');
            stopButton.classList.remove('hidden');
            // 任务运行时允许输入（不再禁用 textarea）
            // 用户可以在任务进行中输入消息，发送后进入队列
        } else {
            // 显示渐变背景，隐藏停止图标
            gradientContainer.classList.remove('hidden');
            stopButton.classList.add('hidden');
            // 启用输入框
            if (textarea) {
                textarea.disabled = false;
                textarea.classList.remove('opacity-50', 'cursor-not-allowed');
            }
        }
    }

    connectedCallback() {
        this.render();
    }

    render() {
        this.innerHTML = `
        <style>
        /* Siri 风格的多色液态旋转背景 */
        @keyframes siri-rotate {
            0% { transform: rotate(0deg) scale(1); }
            50% { transform: rotate(180deg) scale(1.2); }
            100% { transform: rotate(360deg) scale(1); }
        }
        @keyframes speech-pulse {
            0%, 100% { box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.45); }
            50% { box-shadow: 0 0 0 8px rgba(239, 68, 68, 0); }
        }
        #application-agent-speech-btn.speech-recording {
            background: rgba(239, 68, 68, 0.85) !important;
            color: #fff !important;
            animation: speech-pulse 1.2s ease-in-out infinite;
        }
        #application-agent-input-textarea.speech-interim {
            color: #1f2937;
        }
        .animate-siri {
            background: conic-gradient(from 0deg, #3b82f6, #8b5cf6, #ec4899, #3b82f6);
            filter: blur(8px);
            animation: siri-rotate 4s linear infinite;
        }
        /* 贝塞尔曲线让展开更有弹性感 */
        .transition-liquid {
            transition: all 0.6s cubic-bezier(0.34, 1.56, 0.64, 1);
        }
        /* 展开状态样式 */
        #input-container.expanded,
        .group:hover #input-container {
            width: 450px;
        }
        #input-content.expanded,
        .group:hover #input-content {
            opacity: 1;
        }
        </style>

        <div class="flex-none p-3 flex justify-center items-center">
            <!-- pointer-events-auto 确保球体区域可以响应鼠标事件（父元素 application-agent-input 为 none） -->
            <div class="group relative flex items-center justify-center pointer-events-auto">

                <!-- 外部动态光晕 (只在圆框状态下明显) -->
                <div class="absolute inset-0 bg-blue-500/30 blur-2xl rounded-full opacity-0 group-hover:opacity-0 transition-opacity duration-1500"></div>

                <!-- 对话框/圆框主体 -->

                <!-- 初始：w-14 (圆) -> 悬停或焦点：w-[450px] (长条) -->
                <div id="input-container" class="transition-liquid relative flex items-center bg-white/[0.18] backdrop-blur-md border border-white/20 shadow-2xl overflow-hidden
                            w-14 h-14 rounded-full px-2">

                    <!-- 内部液态背景 (Siri 核心) - 任务非运行状态时显示 -->
                    <!-- 即使展开了，这个圆形发光体也可以作为图标保留在左侧 -->
                    <div id="gradient-container" class="flex-shrink-0 w-10 h-10 relative overflow-hidden rounded-full flex items-center justify-center">
                        <div class="absolute inset-0 animate-siri opacity-80"></div>
                    </div>

                    <!-- 停止按钮 - 任务运行状态时显示 -->
                    <button id="stop-task-button" class="flex-shrink-0 w-10 h-10 rounded-full text-white flex items-center justify-center transition-all shadow-lg hidden"
                        style="background: rgba(239,115,115,0.78);">
                        <i class="fas fa-stop text-sm"></i>
                    </button>

                    <!-- 展开后的内容：输入框和按钮 -->
                    <!-- 使用 expanded 状态和 hover 控制透明度和显示 -->
                    <div id="input-content" class="flex flex-1 items-center opacity-0 transition-opacity duration-500 delay-100 pl-3">
                        <input
                            id="application-agent-input-textarea"
                            type="text"
                            placeholder="告诉我你想做什么..."
                            class="w-full bg-transparent border-none p-2 rounded-full focus:ring-0 text-black placeholder-black/50 text-sm"
                        />

                        <!-- 语音输入 -->
                        <div class="flex items-center gap-2 pr-1">
                            <button
                                id="application-agent-speech-btn"
                                type="button"
                                title="语音输入（点击开始，再次点击结束）"
                                class="w-8 h-8 flex items-center justify-center rounded-full bg-white/10 hover:bg-white/20 text-black/70 transition-colors"
                            >
                                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
                                </svg>
                            </button>
                        </div>
                    </div>

                </div>

            </div>
        </div>
        `;

        const textarea = this.querySelector('#application-agent-input-textarea');
        const container = this.querySelector('#input-container');
        const content = this.querySelector('#input-content');
        const group = container.closest('.group');
        const stopButton = this.querySelector('#stop-task-button');
        const speechBtn = this.querySelector('#application-agent-speech-btn');

        if (speechBtn) {
            speechBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.toggleSpeechInput(textarea, speechBtn, {
                    isBlocked: () => this.taskStatus === 'running'
                });
            });
        }

        // 停止按钮点击事件
        if (stopButton) {
            stopButton.addEventListener('click', (e) => {
                e.stopPropagation();
                if (this.onStopCallback) {
                    this.onStopCallback();
                }
            });
        }

        // 跟踪hover和focus状态
        let isHovered = false;
        let isFocused = false;

        // 更新展开状态的函数
        const updateExpandedState = () => {
            if (isFocused || isHovered) {
                container.classList.add('expanded');
                content.classList.add('expanded');
            } else {
                container.classList.remove('expanded');
                content.classList.remove('expanded');
            }
        };

        // 焦点时展开
        textarea.addEventListener('focus', () => {
            isFocused = true;
            const focusEvent = new CustomEvent('focus', {
                bubbles: true
            });
            this.dispatchEvent(focusEvent);
            updateExpandedState();
        });

        // 失去焦点时检查状态
        textarea.addEventListener('blur', () => {
            isFocused = false;
            // 延迟检查，以便能够检测到hover状态
            setTimeout(() => {
                updateExpandedState();
            }, 0);
        });

        textarea.addEventListener('keydown', (event) => {
            // 如果正在输入法组字过程中，直接返回，不执行提交逻辑
            if (event.isComposing || event.keyCode === 229 || this.speechRecording) {
                return;
            }

            if (event.key === 'Enter') {
                event.preventDefault();
                const submitEvent = new CustomEvent('submit', {
                    detail: {
                        message: textarea.value,
                        attachedFilePaths: []
                    },
                    bubbles: true
                });
                this.dispatchEvent(submitEvent);
                textarea.value = '';
            }
        });

        // 处理鼠标进入和离开时的状态
        group.addEventListener('mouseenter', () => {
            isHovered = true;
            updateExpandedState();
        });

        group.addEventListener('mouseleave', () => {
            isHovered = false;
            updateExpandedState();
        });

        // 初始化显示状态
        this.updateDisplay();
    }

    /** 保持悬浮条展开，便于查看输入内容 */
    ensureInputExpanded() {
        const container = this.querySelector('#input-container');
        const content = this.querySelector('#input-content');
        container?.classList.add('expanded');
        content?.classList.add('expanded');
    }
}

/**
 * 消息队列面板组件
 * 显示在 AgentInput 上方，仅在队列非空时显示
 * 每条消息有立即发送、编辑、删除三个操作按钮，运行时可补充到当前任务
 */
class MessageQueuePanel extends HTMLElement {
    constructor() {
        super();
        /** @type {Array<{id: string, message: string, attachedFilePaths: string[], attachedImages: string[]}>} */
        this.queue = [];
        this.queueRenderSignature = '';
        this.activeGoalRunning = false;
        this.running = false;
        this.submittingIds = [];
        /** @type {Function | null} 置顶回调 */
        this.onPinTop = null;
        /** @type {Function | null} 立即发送回调 */
        this.onSendNow = null;
        /** @type {Function | null} 编辑回调 */
        this.onEdit = null;
        /** @type {Function | null} 删除回调 */
        this.onDelete = null;
        /** @type {Function | null} 排序回调 (id, targetIndex) */
        this.onReorder = null;
        this._drag = null;
        this._dragFrame = null;
        this._onQueuePointerMove = (event) => this._moveDrag(event);
        this._onQueuePointerUp = (event) => this._finishDrag(event);
        this._onQueuePointerCancel = (event) => {
            if (this._drag?.pointerId === event.pointerId) this._resetDrag(true);
        };
        this._t = createRendererTranslator();
        this._unsubSettingChanged = null;
    }

    connectedCallback() {
        this.render();
        this._unsubSettingChanged = window.settingAPI?.onSettingChanged?.((newData) => {
            this._t = createRendererTranslator(newData);
            this.queueRenderSignature = '';
            this.render();
        });
    }

    disconnectedCallback() {
        // 先退订，避免 _resetDrag 抛错时把 setting 订阅留在共享通道上
        this._unsubSettingChanged?.();
        this._unsubSettingChanged = null;
        this._resetDrag();
    }

    t(key, params) {
        return this._t?.(key, params) ?? key;
    }

    /**
     * 设置队列内容
     * @param {Array} queue 消息队列
     */
    setQueue(queue, options = {}) {
        const nextQueue = queue || [];
        const nextActiveGoalRunning = Boolean(options.activeGoalRunning);
        this.running = Boolean(options.running);
        this.submittingIds = options.submittingIds || [];
        const nextSignature = JSON.stringify({
            activeGoalRunning: nextActiveGoalRunning,
            running: this.running,
            submittingIds: this.submittingIds,
            queue: nextQueue.map((item) => ({
                id: item.id,
                message: item.message,
                attachedFileCount: item.attachedFilePaths?.length ?? 0,
                attachedImageCount: item.attachedImages?.length ?? 0,
                pendingInputId: item.pendingInputId,
                groupIndex: item.groupIndex
            }))
        });
        if (nextSignature === this.queueRenderSignature) {
            this.queue = nextQueue;
            this.activeGoalRunning = nextActiveGoalRunning;
            return;
        }
        this.queue = nextQueue;
        this.activeGoalRunning = nextActiveGoalRunning;
        this.queueRenderSignature = nextSignature;
        this.render();
    }

    /**
     * 设置操作回调
     * @param {Function} onSendNow 立即发送回调 (id)
     * @param {Function} onEdit 编辑回调 (item)
     * @param {Function} onDelete 删除回调 (id)
     * @param {Function} onReorder 排序回调 (id, targetIndex)
     * @param {Function} onPinTop 置顶回调 (id)
     */
    setCallbacks(onSendNow, onEdit, onDelete, onReorder, onPinTop) {
        this.onSendNow = onSendNow;
        this.onEdit = onEdit;
        this.onDelete = onDelete;
        this.onReorder = onReorder;
        this.onPinTop = onPinTop;
    }

    render() {
        this._resetDrag();
        if (this.queue.length === 0) {
            this.style.display = 'none';
            this.innerHTML = '';
            return;
        }

        this.style.display = 'block';
        const sendNowTitle = this.activeGoalRunning
            ? this.t('renderer.messageQueue.sendNow.goalTitle')
            : this.t(
                  this.running ? 'renderer.messageQueue.sendNow.interruptTitle' : 'renderer.messageQueue.sendNow.title'
              );
        const sendNowLabel = this.t(
            this.activeGoalRunning
                ? 'renderer.messageQueue.steer'
                : this.running
                  ? 'renderer.messageQueue.interruptAndSend'
                  : 'renderer.messageQueue.sendNow'
        );
        this.innerHTML = `
        <div class="message-queue-container">
            <div class="message-queue-header">
                <i class="fas fa-layer-group text-xs"></i>
                <span class="message-queue-title">${escapeHtml(
                    this.t('renderer.messageQueue.title', {
                        count: this.queue.length
                    })
                )}</span>
            </div>
            <div class="message-queue-list">
                ${this.queue
                    .map(
                        (item, idx) => `
                    <div class="message-queue-item" data-queue-id="${item.id}" data-queue-index="${idx}" data-group-index="${item.groupIndex}"${item.pendingInputId ? ' data-pending-input="true"' : ''}>
                        <div class="message-queue-item-content">
                            ${
                                item.pendingInputId
                                    ? ''
                                    : `<button type="button" class="message-queue-drag-handle" ${this.submittingIds.includes(item.id) ? 'disabled' : ''} title="${escapeHtml(this.t('renderer.messageQueue.reorder'))}" aria-label="${escapeHtml(this.t('renderer.messageQueue.reorder'))}">
                                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><circle cx="9" cy="5" r="1.5"/><circle cx="15" cy="5" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="19" r="1.5"/><circle cx="15" cy="19" r="1.5"/></svg>
                            </button>`
                            }
                            ${
                                item.groupIndex > 0
                                    ? `<button type="button" class="message-queue-action-btn" data-action="pin-top" title="${escapeHtml(this.t('renderer.messageQueue.pinTop'))}" aria-label="${escapeHtml(this.t('renderer.messageQueue.pinTop'))}">
                                <i class="fas fa-angles-up" aria-hidden="true"></i>
                                <span class="action-label">${escapeHtml(this.t('renderer.messageQueue.pinTop'))}</span>
                            </button>`
                                    : ''
                            }
                            <span class="message-queue-item-text">${this._truncateText(item.message, 60)}</span>${this._renderAttachmentPill(item)}
                        </div>
                        <div class="message-queue-item-actions">
                            ${
                                idx === 0
                                    ? `<span class="message-queue-title"${item.pendingInputId ? '' : ` title="${escapeHtml(this.t('renderer.messageQueue.afterConversation.title'))}"`}>${escapeHtml(this.t(item.pendingInputId ? 'renderer.messageQueue.imminent' : 'renderer.messageQueue.afterConversation'))}</span>`
                                    : ''
                            }
                            <button class="message-queue-action-btn" data-action="send" title="${escapeHtml(sendNowTitle)}" aria-label="${escapeHtml(sendNowTitle)}">
                                <i class="fas ${this.activeGoalRunning ? 'fa-comment-dots' : 'fa-paper-plane'}" aria-hidden="true"></i>
                                <span class="action-label">${escapeHtml(sendNowLabel)}</span>
                            </button>
                            <button class="message-queue-action-btn" data-action="edit">
                                <i class="fas fa-pen"></i>
                                <span class="action-label">${escapeHtml(this.t('renderer.messageQueue.edit'))}</span>
                            </button>
                            <button class="message-queue-action-btn" data-action="delete">
                                <i class="fas fa-trash"></i>
                                <span class="action-label">${escapeHtml(this.t('renderer.messageQueue.delete'))}</span>
                            </button>
                        </div>
                    </div>
                `
                    )
                    .join('')}
            </div>
        </div>
        `;

        this._bindEvents();
    }

    _truncateText(text, maxLength) {
        if (!text) return escapeHtml(this.t('renderer.messageQueue.empty'));
        const escaped = escapeHtml(text);
        if (escaped.length <= maxLength) return escaped;
        return escaped.substring(0, maxLength) + '...';
    }

    /**
     * 生成消息附件数量胶囊：图片与文件合并计数（2 张图 + 1 个文件 → 显示 3 个）。
     * 纯图片沿用图片图标与文案，含文件附件时改用回形针图标与文件/混合文案。
     * @param {{attachedImages?: string[], attachedFilePaths?: string[]}} item
     */
    _renderAttachmentPill(item) {
        const imageCount = item.attachedImages?.length || 0;
        const fileCount = item.attachedFilePaths?.length || 0;
        const total = imageCount + fileCount;
        if (total === 0) return '';

        const onlyImages = fileCount === 0;
        const onlyFiles = imageCount === 0;
        const title = onlyImages
            ? this.t('renderer.messageQueue.imageCount', { count: total })
            : onlyFiles
              ? this.t('renderer.messageQueue.fileCount', { count: total })
              : this.t('renderer.messageQueue.attachmentSummary', {
                    count: total,
                    images: imageCount,
                    files: fileCount
                });
        // 单行输出：pill 是 inline-flex 容器，多行缩进会引入纯空白文本节点，
        // 与相邻的 message-queue-item-text 之间产生额外的匿名 flex item
        const icon = onlyImages ? 'fa-image' : 'fa-paperclip';
        return `<span class="message-queue-attachment-pill" title="${escapeHtml(title)}"><i class="fas ${icon}" aria-hidden="true"></i>${total}</span>`;
    }

    _bindEvents() {
        const items = this.querySelectorAll('.message-queue-item');
        items.forEach((item) => {
            const id = item.dataset.queueId;
            const idx = parseInt(item.dataset.queueIndex, 10);
            const queueItem = this.queue[idx];
            if (this.submittingIds.length > 0) {
                item.querySelectorAll('button').forEach((button) => {
                    button.disabled = true;
                });
                return;
            }

            const handle = item.querySelector('.message-queue-drag-handle');
            handle?.addEventListener('pointerdown', (event) => {
                if (event.button !== 0 || event.isPrimary === false || this._drag) return;
                event.preventDefault();
                this._drag = {
                    id,
                    pointerId: event.pointerId,
                    startY: event.clientY,
                    startTop: item.getBoundingClientRect().top,
                    groupIndex: queueItem.groupIndex,
                    targetGroupIndex: queueItem.groupIndex,
                    item,
                    handle,
                    list: item.parentElement,
                    originalItems: [...this.querySelectorAll('.message-queue-item')],
                    offset: 0,
                    nudges: new Map(),
                    dragging: false
                };
                handle.setPointerCapture?.(event.pointerId);
                window.addEventListener('pointermove', this._onQueuePointerMove);
                window.addEventListener('pointerup', this._onQueuePointerUp);
                window.addEventListener('pointercancel', this._onQueuePointerCancel);
            });
            handle?.addEventListener('keydown', (event) => {
                const delta = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
                if (!delta) return;
                // 重排只在排队条目内部进行：索引与边界都按 queue 组计算，避免合并列表中 pending 镜像条目导致错位
                const groupCount = this.queue.filter((entry) => !entry.pendingInputId).length;
                const targetIndex = queueItem.groupIndex + delta;
                if (targetIndex < 0 || targetIndex >= groupCount) return;
                event.preventDefault();
                this.onReorder?.(id, targetIndex);
                this.querySelectorAll('.message-queue-drag-handle')[targetIndex]?.focus();
            });

            item.querySelector('[data-action="pin-top"]')?.addEventListener('click', (e) => {
                e.stopPropagation();
                if (this.onPinTop) this.onPinTop(id);
            });

            item.querySelector('[data-action="send"]')?.addEventListener('click', (e) => {
                e.stopPropagation();
                if (this.onSendNow) this.onSendNow(id);
            });

            item.querySelector('[data-action="edit"]')?.addEventListener('click', (e) => {
                e.stopPropagation();
                if (this.onEdit) this.onEdit(queueItem);
            });

            item.querySelector('[data-action="delete"]')?.addEventListener('click', (e) => {
                e.stopPropagation();
                if (this.onDelete) this.onDelete(id);
            });
        });
    }

    _moveDrag(event) {
        const drag = this._drag;
        if (!drag || event.pointerId !== drag.pointerId) return;
        if (!drag.dragging && Math.abs(event.clientY - drag.startY) < 4) return;
        drag.dragging = true;
        drag.clientY = event.clientY;
        event.preventDefault();
        drag.item.classList.add('message-queue-item-dragging');

        this._updateDropTarget(event.clientY);
        this._scheduleDragScroll();
    }

    _updateDropTarget(clientY) {
        const drag = this._drag;
        if (!drag) return;
        // 拖拽只在排队条目之间重排：pending 镜像条目不参与索引计算，避免组间错位
        const queueItems = [...this.querySelectorAll('.message-queue-item')].filter(
            (item) => !item.dataset.pendingInput
        );
        const otherQueueItems = queueItems.filter((item) => item !== drag.item);
        drag.targetGroupIndex = otherQueueItems.findIndex((item) => {
            const bounds = item.getBoundingClientRect();
            return clientY < bounds.top + bounds.height / 2 - (drag.nudges.get(item) || 0);
        });
        if (drag.targetGroupIndex === -1) drag.targetGroupIndex = otherQueueItems.length;

        const list = drag.list;
        const currentGroupIndex = queueItems.indexOf(drag.item);
        const targetItem = otherQueueItems[drag.targetGroupIndex] || null;
        drag.queueItems = queueItems;
        if (currentGroupIndex !== drag.targetGroupIndex) {
            const previousPositions = new Map(otherQueueItems.map((item) => [item, item.getBoundingClientRect()]));
            if (targetItem) {
                list.insertBefore(drag.item, targetItem);
            } else {
                list.appendChild(drag.item);
            }
            this._animateReorderedItems(previousPositions);
        }
        this._updateDragFeedback(clientY);
    }

    _updateDragFeedback(clientY) {
        const drag = this._drag;
        const itemBounds = drag.item.getBoundingClientRect();
        const baseTop = itemBounds.top - drag.offset;
        const desiredOffset = clientY - drag.startY + drag.startTop - baseTop;
        const listBounds = drag.list.getBoundingClientRect();
        if (listBounds.bottom > listBounds.top && itemBounds.height > 0) {
            const minOffset = listBounds.top - baseTop;
            const maxOffset = listBounds.bottom - itemBounds.height - baseTop;
            drag.offset = Math.min(Math.max(desiredOffset, minOffset), maxOffset);
        } else {
            drag.offset = desiredOffset;
        }
        drag.item.style.setProperty('--queue-offset', `${drag.offset}px`);

        const neighbor = drag.queueItems?.[drag.targetGroupIndex + Math.sign(drag.offset)];
        for (const item of drag.nudges.keys()) {
            if (item === neighbor) continue;
            item.style.removeProperty('--queue-offset');
            item.style.removeProperty('--queue-scale');
            drag.nudges.delete(item);
        }
        if (neighbor && neighbor !== drag.item) {
            const nudge = Math.sign(drag.offset) * Math.min(8, Math.abs(drag.offset) * 0.2);
            neighbor.style.setProperty('--queue-offset', `${nudge}px`);
            neighbor.style.setProperty('--queue-scale', `${1 - Math.min(0.045, Math.abs(drag.offset) * 0.0015)}`);
            drag.nudges.set(neighbor, nudge);
        }
    }

    _animateReorderedItems(previousPositions) {
        const drag = this._drag;
        if (!drag) return;
        [...drag.list.querySelectorAll('.message-queue-item')].forEach((item) => {
            if (item === drag.item) return;
            const previous = previousPositions.get(item);
            if (!previous) return;
            const current = item.getBoundingClientRect();
            const offset = previous.top - current.top;
            if (!offset) return;
            item.style.transition = 'none';
            item.style.transform = `translateY(${offset}px)`;
            item.getBoundingClientRect();
            const animate = () => {
                item.style.transition = '';
                item.style.transform = '';
            };
            if (window.requestAnimationFrame) {
                window.requestAnimationFrame(animate);
            } else {
                animate();
            }
        });
    }

    _scheduleDragScroll() {
        const list = this.querySelector('.message-queue-list');
        if (!list?.getBoundingClientRect || this._dragFrame !== null || !window.requestAnimationFrame) return;
        const rect = list.getBoundingClientRect();
        if (this._drag.clientY >= rect.top + 24 && this._drag.clientY <= rect.bottom - 24) return;
        this._dragFrame = window.requestAnimationFrame(() => {
            this._dragFrame = null;
            if (!this._drag) return;
            const bounds = list.getBoundingClientRect();
            const direction =
                this._drag.clientY < bounds.top + 24 ? -1 : this._drag.clientY > bounds.bottom - 24 ? 1 : 0;
            if (!direction) return;
            const items = [...list.querySelectorAll('.message-queue-item')];
            const currentIndex = items.indexOf(this._drag.item);
            if ((direction < 0 && currentIndex === 0) || (direction > 0 && currentIndex === items.length - 1)) {
                return;
            }
            const previous = list.scrollTop;
            const maxScroll =
                Number.isFinite(list.scrollHeight) && Number.isFinite(list.clientHeight)
                    ? Math.max(0, list.scrollHeight - list.clientHeight)
                    : Number.POSITIVE_INFINITY;
            list.scrollTop = Math.min(maxScroll, Math.max(0, list.scrollTop + direction * 8));
            if (list.scrollTop === previous) return;
            this._updateDropTarget(this._drag.clientY);
            this._scheduleDragScroll();
        });
    }

    _finishDrag(event) {
        const drag = this._drag;
        if (!drag || event.pointerId !== drag.pointerId) return;
        const shouldCommit = drag.dragging && drag.targetGroupIndex !== drag.groupIndex && this.onReorder;
        this._resetDrag(!shouldCommit);
        if (shouldCommit) this.onReorder(drag.id, drag.targetGroupIndex);
    }

    _resetDrag(restoreOrder = false) {
        if (this._dragFrame !== null) window.cancelAnimationFrame?.(this._dragFrame);
        this._dragFrame = null;
        window.removeEventListener('pointermove', this._onQueuePointerMove);
        window.removeEventListener('pointerup', this._onQueuePointerUp);
        window.removeEventListener('pointercancel', this._onQueuePointerCancel);
        this.querySelectorAll('.message-queue-item').forEach((item) => {
            item.classList.remove('message-queue-item-dragging');
            item.style.transition = '';
            item.style.transform = '';
            item.style.removeProperty('--queue-offset');
            item.style.removeProperty('--queue-scale');
        });
        const drag = this._drag;
        if (restoreOrder && drag?.list && drag.originalItems) {
            drag.originalItems.forEach((item) => drag.list.appendChild(item));
        }
        if (drag?.handle.hasPointerCapture?.(drag.pointerId)) drag.handle.releasePointerCapture(drag.pointerId);
        this._drag = null;
    }
}

customElements.define('message-queue-panel', MessageQueuePanel);
customElements.define('agent-input', AgentInput);
customElements.define('application-agent-input', ApplicationAgentInput);
