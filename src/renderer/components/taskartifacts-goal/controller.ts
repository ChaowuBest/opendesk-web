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

import { escapeHtml } from '../../../common/utils/escape.js';
import { formatLocalDateTime, getGoalEvaluationDisplayTimestamp } from '../../../common/goal/format.js';
import { showInfoModal, escapeModalText } from '../confirmModal.js';
import {
    getGoalEvaluationDisplayKind,
    getLatestGoalEvaluationDisplay,
    normalizeGoalEvaluationDisplay
} from '../../../common/goal/evaluation-display.js';
import {
    getGoalSectionActionIds,
    getTaskTodoSnapshotKey,
    hasUnfinishedGoalStatus,
    isAttachedRunningGoalCreateResult,
    isTerminalGoalStatus,
    shouldAutoCollapseTerminalGoalDetails,
    shouldShowGoalSuggestion,
    type GoalActionId,
    type GoalRenderStatus,
    type GoalTodoSnapshotItem
} from './state.js';

export interface GoalRenderSummaryLike {
    id: string;
    status: GoalRenderStatus;
    revision: number;
    objective: string;
    pendingContinuation: boolean;
    updatedAt: string;
    completedAt?: string;
    successCriteria?: string[];
    attempts?: number;
    lastEvaluation?: {
        evaluationId?: string;
        goalId?: string;
        goalRevision?: number;
        status: string;
        reason: string;
        evidence?: string[];
        evaluatedAt: string;
    };
    evaluations?: GoalEvaluationLike[];
    recentEvents?: GoalObjectiveEventLike[];
    objectiveEvents?: GoalObjectiveEventLike[];
}

export interface GoalEvaluationLike {
    evaluationId?: string;
    goalId?: string;
    goalRevision?: number;
    phase: 'start' | 'end';
    status?: string;
    message?: string;
    evidence?: string[];
    startedAt?: string;
    evaluatedAt?: string;
    updatedAt?: string;
}

export type GoalEvalProgressLike = GoalEvaluationLike;

interface GoalObjectiveEventLike {
    type: string;
    revision: number;
    timestamp: string;
    source: string;
    objective?: string;
    previousObjective?: string;
    displayMessageId?: string;
}

interface GoalDisclosureState {
    evaluationOpen: boolean;
    timelineOpen: boolean;
    autoCollapsedAfterTodoUpdate: boolean;
}

type GoalDisplayEvent = {
    type?: string;
    revision?: number;
    displayMessageId?: string;
};

type GoalTranslate = (key: string, params?: Record<string, string | number>) => string;

export interface TaskArtifactsGoalHost {
    element: HTMLElement;
    getShadowRoot(): ShadowRoot | null;
    getTaskId(): string;
    isTaskRunning(): boolean;
    switchToTaskPlan(): void;
    syncTaskPlanVisibility(): void;
    renderTaskPlanPanel(options?: { autoCollapseCurrentGoalDetails?: boolean }): void;
    translate: GoalTranslate;
}

function getLatestGoalDisplayMessageEvent(
    goal: GoalRenderSummaryLike | null | undefined,
    type: 'create' | 'edit'
): GoalDisplayEvent | undefined {
    const events =
        goal?.objectiveEvents && goal.objectiveEvents.length > 0 ? goal.objectiveEvents : (goal?.recentEvents ?? []);
    const expectedType = type === 'create' ? 'created' : 'edited';
    for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (!event || event.type !== expectedType) {
            continue;
        }
        const messageId = event.displayMessageId;
        if (typeof messageId === 'string' && messageId.length > 0 && typeof event.revision === 'number') {
            return { type: event.type, revision: event.revision, displayMessageId: messageId };
        }
    }
    return undefined;
}

function dispatchPendingGoalEvent(
    taskId: string,
    type: 'create' | 'edit',
    objective: string,
    goalId: string | undefined,
    goalRevision: number | undefined,
    source: 'goal_editor' = 'goal_editor'
): void {
    if (typeof document === 'undefined' || typeof goalId !== 'string' || goalId.length === 0) return;
    document.dispatchEvent(
        new CustomEvent('goal-pending', {
            detail: {
                taskId,
                type,
                objective,
                goalId,
                goalRevision,
                source
            }
        })
    );
}

export class TaskArtifactsGoalController {
    private _goalState: GoalRenderSummaryLike | null = null;
    /** 上次 setGoalState 的内容签名：goal active 期间 1Hz 轮询反复以相同内容调用，签名未变时跳过全部状态迁移与面板重建。 */
    private _lastGoalSignature: string | null | undefined = undefined;
    private _goalEvalProgress: GoalEvalProgressLike | null = null;
    /** 上次 setGoalEvalProgress 的内容签名：评估进度会随流式回调高频重复下发，签名未变时跳过重建。 */
    private _lastGoalEvalSignature: string | null | undefined = undefined;
    private _goalEditing = false;
    private _goalEditPending = false;
    private _goalDisclosureByGoalId = new Map<string, GoalDisclosureState>();
    private _taskTodoSnapshotKey: string | null = null;
    private _taskTodoCount = 0;
    /** 是否正在显示 goal 创建表单 */
    private _goalCreating = false;
    private _goalCreationObjectiveDraft = '';
    private _goalSuggestionDismissed = false;

    constructor(private readonly _host: TaskArtifactsGoalHost) {}

    connect(): void {
        const shadowRoot = this._host.getShadowRoot();
        shadowRoot?.addEventListener('click', this._onGoalSectionClick as EventListener);
        shadowRoot?.addEventListener('keydown', this._onGoalTimelineKeydown as EventListener);
        shadowRoot?.addEventListener('input', this._onGoalInput as EventListener);
    }

    disconnect(): void {
        const shadowRoot = this._host.getShadowRoot();
        shadowRoot?.removeEventListener('click', this._onGoalSectionClick as EventListener);
        shadowRoot?.removeEventListener('keydown', this._onGoalTimelineKeydown as EventListener);
        shadowRoot?.removeEventListener('input', this._onGoalInput as EventListener);
    }

    updateTaskTodos(
        todos: GoalTodoSnapshotItem[] | null | undefined,
        source: 'refresh' | 'live-update' = 'refresh'
    ): { autoCollapseCurrentGoalDetails: boolean } {
        const hadTodos = this._taskTodoCount > 0;
        const nextTodos = Array.isArray(todos) ? todos : [];
        const nextTodoSnapshotKey = getTaskTodoSnapshotKey(nextTodos);
        const currentGoalId = this._goalState?.id ?? null;
        const autoCollapseCurrentGoalDetails = shouldAutoCollapseTerminalGoalDetails({
            goalId: currentGoalId,
            goalStatus: this._goalState?.status,
            previousTodoSnapshotKey: this._taskTodoSnapshotKey,
            nextTodoSnapshotKey,
            collapseAlreadyApplied: currentGoalId
                ? (this._goalDisclosureByGoalId.get(currentGoalId)?.autoCollapsedAfterTodoUpdate ?? false)
                : false,
            source
        });
        this._taskTodoCount = nextTodos.length;
        this._taskTodoSnapshotKey = nextTodoSnapshotKey;
        if (this._taskTodoCount === 0) {
            this._goalSuggestionDismissed = false;
        }
        if (!hadTodos && this.hasGoalSuggestion()) {
            this._host.switchToTaskPlan();
        }
        return { autoCollapseCurrentGoalDetails };
    }

    setGoalState(goal: GoalRenderSummaryLike | null | undefined): void {
        // goal active 期间宿主每秒轮询一次 getGoalStatus，内容多数不变。签名未变时
        // 内部状态迁移、编辑/创建态保护判断与面板全量 innerHTML 重建全部冗余，直接
        // 跳过；内容真正变化（revision/status/事件/评估）时才走完整迁移并重建。
        const signature = goal === null || goal === undefined ? null : JSON.stringify(goal);
        if (signature === this._lastGoalSignature) return;
        this._lastGoalSignature = signature;
        const hadGoal = this._goalState !== null;
        const hadGoalSuggestion = this.hasGoalSuggestion();
        const previousGoalId = this._goalState?.id;
        const previousGoalRevision = this._goalState?.revision;
        const wasEditing = this._goalEditing;
        this._goalState = goal ?? null;
        // 下面三处会把 _goalEvalProgress 清空/改写，签名缓存必须同步失效：
        // 否则下次 setGoalEvalProgress 下发与上一次内容相同的进度时会被短路吞掉，
        // 面板停在「没有评估进度」的状态。
        if (!this._goalState || previousGoalId !== this._goalState.id || this._isTerminalGoal(this._goalState)) {
            this._goalEvalProgress = null;
            this._lastGoalEvalSignature = undefined;
        } else if (this._goalEvalProgress) {
            const goalRevisionChanged =
                typeof previousGoalRevision === 'number' &&
                typeof this._goalState.revision === 'number' &&
                previousGoalRevision !== this._goalState.revision;
            if (
                goalRevisionChanged &&
                this._goalEvalProgress.phase === 'start' &&
                typeof this._goalEvalProgress.goalRevision === 'number' &&
                this._goalEvalProgress.goalRevision < this._goalState.revision
            ) {
                this._goalEvalProgress = {
                    ...this._goalEvalProgress,
                    phase: 'end',
                    status: 'superseded',
                    message: this._t('goal.eval.superseded_by_edit'),
                    updatedAt: this._goalState.updatedAt
                };
                this._lastGoalEvalSignature = undefined;
            }
            const progressEvaluationId = this._goalEvalProgress.evaluationId;
            const persistedProgress =
                progressEvaluationId &&
                this._goalState.evaluations?.some(
                    (evaluation) => evaluation.evaluationId === progressEvaluationId && evaluation.phase === 'end'
                );
            if (persistedProgress || (!progressEvaluationId && this._goalState.lastEvaluation)) {
                this._goalEvalProgress = null;
                this._lastGoalEvalSignature = undefined;
            }
        }
        if (this._goalState && previousGoalId !== this._goalState.id) {
            this._getGoalDisclosureState(this._goalState.id);
        }
        if (this._goalState && !this._isTerminalGoal(this._goalState)) {
            this._goalCreating = false;
            this._goalCreationObjectiveDraft = '';
        }
        // 无 goal 或终态（complete/cleared）时关闭编辑模式；
        // 终态下不再自动移除面板，保留显示当前状态。
        if (!this._goalState || this._isTerminalGoal(this._goalState)) {
            this._goalEditing = false;
        }
        this._host.syncTaskPlanVisibility();
        if ((!hadGoal && this._goalState) || (!hadGoalSuggestion && this.hasGoalSuggestion())) {
            this._host.switchToTaskPlan();
        }
        const keepEditingDom =
            wasEditing &&
            this._goalEditing &&
            this._goalState !== null &&
            previousGoalId === this._goalState.id &&
            !this._isTerminalGoal(this._goalState);
        const keepCreatingDom = this._goalCreating && !hasUnfinishedGoalStatus(this._goalState?.status);
        if (!keepEditingDom && !keepCreatingDom) {
            this._host.renderTaskPlanPanel();
        }
    }

    setGoalEditPending(pending: boolean): void {
        const nextPending = pending === true;
        if (this._goalEditPending === nextPending) return;
        this._goalEditPending = nextPending;
        if (nextPending) {
            this._goalEditing = false;
        }
        this._host.renderTaskPlanPanel();
    }

    setGoalEvalProgress(progress: GoalEvalProgressLike | null | undefined): void {
        // 与 setGoalState 同理：同一份评估进度会被流式回调与 1Hz 轮询重复下发，
        // 内容未变时整轮重建（含 innerHTML）纯属浪费。签名为 null 时也要能正确区分
        // 「从未设置」与「被清空」，因此用 undefined 作为初始哨兵。
        const signature = progress === null || progress === undefined ? null : JSON.stringify(progress);
        if (signature === this._lastGoalEvalSignature) return;
        this._lastGoalEvalSignature = signature;
        this._goalEvalProgress = progress
            ? {
                  ...progress,
                  ...(Array.isArray(progress.evidence) ? { evidence: [...progress.evidence] } : {})
              }
            : null;
        if (this._goalState) {
            // 评估开始时自动展开评估堆栈。用户的折叠意图由 prepareTaskPlanRender 里的
            // _rememberGoalEvalState 在读 DOM 时记录，并在本次渲染中覆盖这里的默认值，
            // 因此这里不需要额外的「是否被用户折叠过」判断。
            if (progress?.phase === 'start') {
                this._setGoalDisclosureState(this._goalState.id, { evaluationOpen: true });
            }
            this._host.switchToTaskPlan();
        }
        if (this.shouldPreserveEditorDom()) {
            this._renderGoalEvaluationStack();
        } else {
            this._host.renderTaskPlanPanel();
        }
    }

    /**
     * 打开 goal 创建表单（由外部“创建目标”按钮触发）。
     */
    async showGoalCreationForm(): Promise<void> {
        if (this._goalState && !this._isTerminalGoal(this._goalState)) {
            await this._showGoalInfoDialog(this._t('goal.create.requires_clear'));
            this._host.switchToTaskPlan();
            return;
        }
        // 创建表单已经打开时再次点击「创建目标」（agentinput 每次点击都会走到这里）：
        // 只保证面板可见，不重置草稿、不重建面板 DOM——全量重建会清掉用户已填的目标，
        // 且和右侧栏重新展开叠加，看起来就是界面被反复重开一次。
        if (this._goalCreating) {
            this._host.syncTaskPlanVisibility();
            this._host.switchToTaskPlan();
            return;
        }
        this._goalCreating = true;
        this._goalEditing = false;
        this._goalCreationObjectiveDraft = '';
        this._host.syncTaskPlanVisibility();
        this._host.switchToTaskPlan();
        this._host.renderTaskPlanPanel();
    }

    hasGoalSuggestion(): boolean {
        return shouldShowGoalSuggestion({
            todoCount: this._taskTodoCount,
            goalStatus: this._goalState?.status,
            goalCreating: this._goalCreating,
            dismissed: this._goalSuggestionDismissed
        });
    }

    hasGoalContent(): boolean {
        return this._goalState !== null || this._goalCreating;
    }

    shouldPreserveEditorDom(): boolean {
        return (
            this._goalCreating ||
            (this._goalEditing && this._goalState !== null && !this._isTerminalGoal(this._goalState))
        );
    }

    prepareTaskPlanRender(panel: HTMLElement, autoCollapseCurrentGoalDetails = false): void {
        this._rememberGoalTimelineState(panel);
        this._rememberGoalEvalState(panel);
        if (autoCollapseCurrentGoalDetails && this._goalState) {
            this._setGoalDisclosureState(this._goalState.id, {
                evaluationOpen: false,
                timelineOpen: false,
                autoCollapsedAfterTodoUpdate: true
            });
        }
    }

    renderTaskPlanContent(): string {
        const showGoalCreation = this._goalCreating && !hasUnfinishedGoalStatus(this._goalState?.status);
        const suggestionHtml = this.hasGoalSuggestion() ? this._renderGoalSuggestion() : '';
        const goalHtml = showGoalCreation
            ? this._renderGoalCreationForm()
            : this._goalState
              ? this._renderGoalSection(this._goalState)
              : '';
        return `${suggestionHtml}${goalHtml}`;
    }

    private _t(key: string, params?: Record<string, string | number>): string {
        return this._host.translate(key, params);
    }

    /**
     * goal 面板内的信息提示统一走页内模态弹窗：window.alert 是原生阻塞式
     * 对话框，Windows 下关闭后会使窗口失去焦点（issue #265）。
     */
    private async _showGoalInfoDialog(message: string): Promise<void> {
        await showInfoModal({
            title: this._t('goal.renderer.title'),
            message: escapeModalText(message),
            confirmText: this._t('common.confirm')
        });
    }

    private _isTerminalGoal(goal: GoalRenderSummaryLike): boolean {
        return isTerminalGoalStatus(goal.status);
    }

    private _getGoalEditUnavailableMessage(): string | null {
        if (this._goalEditPending) {
            return this._t('goal.renderer.edit_unavailable_pending');
        }
        if (!this._goalState || this._isTerminalGoal(this._goalState)) {
            return this._t('goal.renderer.edit_unavailable_status');
        }
        return null;
    }

    private _renderGoalSuggestion(): string {
        return `
        <section class="goal-suggestion-section">
            <div class="goal-suggestion-copy">
                <i class="fa-solid fa-bullseye"></i>
                <span>${escapeHtml(this._t('goal.renderer.suggestion'))}</span>
            </div>
            <div class="goal-suggestion-actions">
                <button type="button" class="goal-action-btn goal-action-primary" data-goal-action="suggest-create">${escapeHtml(this._t('goal.renderer.suggestion.accept'))}</button>
                <button type="button" class="goal-action-btn" data-goal-action="suggest-dismiss">${escapeHtml(this._t('goal.renderer.suggestion.dismiss'))}</button>
            </div>
        </section>`;
    }

    private _getGoalDisclosureState(goalId: string): GoalDisclosureState {
        let state = this._goalDisclosureByGoalId.get(goalId);
        if (!state) {
            state = {
                evaluationOpen: true,
                timelineOpen: true,
                autoCollapsedAfterTodoUpdate: false
            };
            this._goalDisclosureByGoalId.set(goalId, state);
        }
        return state;
    }

    private _setGoalDisclosureState(goalId: string, patch: Partial<GoalDisclosureState>): void {
        const current = this._getGoalDisclosureState(goalId);
        this._goalDisclosureByGoalId.set(goalId, { ...current, ...patch });
    }

    private _rememberGoalTimelineState(panel?: HTMLElement): void {
        const container =
            panel ?? this._host.getShadowRoot()?.querySelector<HTMLElement>('.tab-content[data-tab="task-plan"]');
        const timeline = container?.querySelector<HTMLDetailsElement>('details.goal-timeline');
        const goalId = timeline?.closest<HTMLElement>('[data-goal-id]')?.dataset.goalId;
        if (timeline && goalId) {
            this._setGoalDisclosureState(goalId, { timelineOpen: timeline.hasAttribute('open') });
        }
    }

    private _rememberGoalEvalState(panel?: HTMLElement): void {
        const container =
            panel ?? this._host.getShadowRoot()?.querySelector<HTMLElement>('.tab-content[data-tab="task-plan"]');
        const evalDetails = container?.querySelector<HTMLDetailsElement>('details.goal-eval-stack');
        const goalId = evalDetails?.closest<HTMLElement>('[data-goal-id]')?.dataset.goalId;
        if (evalDetails && goalId) {
            this._setGoalDisclosureState(goalId, { evaluationOpen: evalDetails.hasAttribute('open') });
        }
    }

    private _formatGoalLabel(prefix: string, value: string): string {
        const key = `${prefix}.${value}`;
        const label = this._t(key);
        return label === key ? value : label;
    }

    private _formatGoalEvalStatus(status?: string): string {
        if (!status) return this._t('goal.eval.status.unknown');
        return this._formatGoalLabel('goal.label.evaluation', status);
    }

    private _renderGoalEvalEvidence(evidence?: string[]): string {
        const visibleEvidence = Array.isArray(evidence)
            ? evidence.filter((item) => typeof item === 'string' && item.trim().length > 0)
            : [];
        if (visibleEvidence.length === 0) return '';
        return `<div class="goal-evaluation-evidence">
            <span class="goal-evaluation-evidence-title">${escapeHtml(this._t('goal.eval.evidence'))}</span>
            <ul>${visibleEvidence.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
        </div>`;
    }

    private _renderGoalEvalProgressCard(): string {
        const progress = this._goalEvalProgress;
        if (!progress) return '';
        return this._renderGoalEvaluationCard(normalizeGoalEvaluationDisplay(progress), 'live');
    }

    private _renderGoalEvaluationMeta(evaluation: GoalEvaluationLike): string {
        const metaItems: string[] = [];
        if (typeof evaluation.goalRevision === 'number') {
            metaItems.push(this._t('goal.label.revision', { revision: evaluation.goalRevision }));
        }
        const timestamp = getGoalEvaluationDisplayTimestamp(evaluation);
        if (timestamp) {
            metaItems.push(formatLocalDateTime(timestamp));
        }
        return metaItems.length > 0 ? escapeHtml(metaItems.join(' · ')) : '';
    }

    private _renderGoalEvaluationCard(evaluation: GoalEvaluationLike, kind: 'live' | 'result'): string {
        const normalized = normalizeGoalEvaluationDisplay(evaluation);
        const phase = normalized.phase;
        const status = normalized.status;
        const statusLabel = this._formatGoalEvalStatus(status);
        const title =
            phase === 'start'
                ? this._t('goal.eval.running')
                : this._t('goal.eval.result_title', { status: statusLabel });
        const message = normalized.message;
        const kindInfo = getGoalEvaluationDisplayKind(normalized);
        const icon =
            kindInfo === 'running'
                ? 'fa-circle-notch fa-spin'
                : kindInfo === 'success'
                  ? 'fa-circle-check'
                  : kindInfo === 'danger'
                    ? 'fa-triangle-exclamation'
                    : 'fa-circle-info';
        const metaText = this._renderGoalEvaluationMeta(normalized);
        return `<div class="goal-evaluation goal-evaluation-${kind} goal-evaluation-${escapeHtml(status || 'running')}">
            <div class="goal-evaluation-head">
                <i class="fa-solid ${icon}" aria-hidden="true"></i>
                <span class="goal-evaluation-title">${escapeHtml(title)}</span>
                ${metaText ? `<span class="goal-evaluation-meta">${metaText}</span>` : ''}
            </div>
            ${message ? `<div class="goal-evaluation-body">${escapeHtml(message)}</div>` : ''}
            ${this._renderGoalEvalEvidence(normalized.evidence)}
        </div>`;
    }

    private _renderGoalLatestEvaluationCard(goal: GoalRenderSummaryLike): string {
        const latestEvaluation = getLatestGoalEvaluationDisplay(goal);
        if (latestEvaluation) {
            return this._renderGoalEvaluationCard(latestEvaluation, 'result');
        }
        return '';
    }

    private _renderGoalEvaluationStackContent(goal: GoalRenderSummaryLike): string {
        return this._renderGoalEvalProgressCard() || this._renderGoalLatestEvaluationCard(goal);
    }

    private _renderGoalEvaluationStack(): void {
        if (!this._goalState) return;
        const stack = this._host.getShadowRoot()?.querySelector<HTMLElement>('.goal-evaluation-stack');
        if (!stack) {
            this._host.renderTaskPlanPanel();
            return;
        }
        stack.innerHTML = this._renderGoalEvaluationStackContent(this._goalState);
    }

    private _renderGoalCreationForm(): string {
        return `
        <section class="goal-creation-section">
            <div class="goal-creation-header">
                <i class="fa-solid fa-bullseye" style="color:#DE4433;font-size: var(--fs-lg);"></i>
                <div>
                    <div style="font-weight:500;font-size: var(--fs-base);color:var(--color-text-primary)">${escapeHtml(this._t('goal.renderer.followup_create_title'))}</div>
                    <div class="goal-creation-subtitle">${escapeHtml(this._t('goal.renderer.followup_create_description'))}</div>
                </div>
            </div>
            <div class="goal-creation-body">
                <div class="goal-form-group">
                    <label class="goal-form-label">${escapeHtml(this._t('goal.renderer.objective_label'))}</label>
                    <textarea
                        class="goal-form-textarea"
                        data-goal-creation-input="objective"
                        placeholder="${escapeHtml(this._t('goal.renderer.followup_placeholder'))}"
                        rows="3"
                    >${escapeHtml(this._goalCreationObjectiveDraft)}</textarea>
                </div>
            </div>
            <div class="goal-creation-footer">
                <button type="button" class="goal-action-btn" data-goal-action="creation-cancel">${escapeHtml(this._t('common.cancel'))}</button>
                <button type="button" class="goal-action-btn goal-action-primary" data-goal-action="creation-create">${escapeHtml(this._t('goal.renderer.start_followup'))}</button>
            </div>
        </section>`;
    }

    private _renderGoalSection(goal: GoalRenderSummaryLike): string {
        const actionLabels: Record<GoalActionId, string> = {
            'edit-start': this._t('goal.renderer.edit'),
            pause: this._t('goal.renderer.pause'),
            resume: this._t('goal.renderer.resume'),
            'create-new': this._t('goal.renderer.create'),
            clear: this._t('goal.renderer.clear')
        };
        const actionClasses: Record<GoalActionId, string> = {
            'edit-start': '',
            pause: '',
            resume: '',
            'create-new': ' goal-action-primary',
            clear: ' goal-action-danger-ghost'
        };
        // 窄面板下按钮文案会被隐藏，只保留图标，因此每个动作都必须有对应图标
        const actionIcons: Record<GoalActionId, string> = {
            'edit-start': 'fa-pen',
            pause: 'fa-pause',
            resume: 'fa-play',
            'create-new': 'fa-plus',
            clear: 'fa-trash'
        };
        const renderActionButton = (action: { id: GoalActionId; label: string; cls: string; icon: string }) =>
            `<button type="button" class="goal-action-btn${action.cls}" data-goal-action="${escapeHtml(action.id)}" title="${escapeHtml(action.label)}"><i class="fa-solid ${action.icon} goal-action-icon" aria-hidden="true"></i><span class="goal-action-label">${escapeHtml(action.label)}</span></button>`;
        const actionEntries = getGoalSectionActionIds(goal.status).map((id) => ({
            id,
            label: actionLabels[id],
            cls: actionClasses[id],
            icon: actionIcons[id]
        }));
        // 创建目标是全局动作留在头部，其余针对当前目标的动作放进目标卡片右下角
        const headerActions = actionEntries.filter((action) => action.id === 'create-new');
        const cardActions = actionEntries.filter((action) => action.id !== 'create-new');
        const attemptsText = typeof goal.attempts === 'number' ? String(goal.attempts) : '-';
        const disclosureState = this._getGoalDisclosureState(goal.id);
        const criteriaHtml =
            goal.successCriteria && goal.successCriteria.length > 0
                ? `<div class="goal-criteria">${goal.successCriteria
                      .map((criterion) => `<span class="goal-chip">${escapeHtml(criterion)}</span>`)
                      .join('')}</div>`
                : '';
        const evaluationStackContent = this._renderGoalEvaluationStackContent(goal);
        const evaluationHtml = evaluationStackContent
            ? `<details class="goal-eval-stack"${disclosureState.evaluationOpen ? ' open' : ''}>
                <summary class="goal-section-label">
                    <i class="fa-solid fa-clipboard-check" aria-hidden="true"></i>
                    ${escapeHtml(this._t('goal.panel.latest_evaluation'))}
                </summary>
                <div class="goal-evaluation-stack">${evaluationStackContent}</div>
            </details>`
            : '';
        const timelineEvents =
            goal.objectiveEvents && goal.objectiveEvents.length > 0 ? goal.objectiveEvents : (goal.recentEvents ?? []);
        const timelineHtml =
            timelineEvents.length > 0
                ? `<details class="goal-timeline"${disclosureState.timelineOpen ? ' open' : ''}>
                    <summary class="goal-section-label">
                        <i class="fa-solid fa-clock-rotate-left" aria-hidden="true"></i>
                        ${escapeHtml(this._t('goal.renderer.timeline'))}
                    </summary>
                    <div class="goal-timeline-card">
                        <div class="goal-timeline-list">${timelineEvents
                            .map((event) => {
                                const eventLabel = this._formatGoalLabel('goal.label.event', event.type);
                                const eventRevision = this._t('goal.label.revision', { revision: event.revision });
                                const objectiveLabel = this._t('goal.renderer.timeline.objective');
                                const previousLabel = this._t('goal.renderer.timeline.previous');
                                const noObjective = this._t('goal.renderer.timeline.no_objective');
                                const objectiveText = event.objective ?? '';
                                const previousText = event.previousObjective ?? '';
                                const displayMessageId =
                                    typeof event.displayMessageId === 'string' ? event.displayMessageId : '';
                                const hasObjective = objectiveText.length > 0;
                                const hasPrevious = previousText.length > 0;
                                const isAnchored = displayMessageId.length > 0;
                                const anchorAttrs = isAnchored
                                    ? ` role="button" tabindex="0" data-goal-message-id="${escapeHtml(displayMessageId)}"`
                                    : '';
                                const anchorClass = isAnchored ? ' goal-timeline-anchor' : '';
                                const anchorIcon = isAnchored
                                    ? '<i class="fa-solid fa-location-dot goal-timeline-anchor-icon" aria-hidden="true"></i>'
                                    : '';
                                const objectiveBlock = hasObjective
                                    ? `<div class="goal-timeline-objective">
                                        <span class="goal-timeline-objective-label">${escapeHtml(objectiveLabel)}</span>
                                        <span class="goal-timeline-objective-text">${escapeHtml(objectiveText)}</span>
                                    </div>`
                                    : '';
                                const previousBlock = hasPrevious
                                    ? `<div class="goal-timeline-objective goal-timeline-previous">
                                        <span class="goal-timeline-objective-label">${escapeHtml(previousLabel)}</span>
                                        <span class="goal-timeline-objective-text">${escapeHtml(previousText)}</span>
                                    </div>`
                                    : '';
                                const emptyHint =
                                    !hasObjective && !hasPrevious
                                        ? `<div class="goal-timeline-objective goal-timeline-empty">${escapeHtml(noObjective)}</div>`
                                        : '';
                                return `<div class="goal-timeline-item${anchorClass}"${anchorAttrs}>
                                    <span class="goal-timeline-dot"></span>
                                    <div class="goal-timeline-body">
                                        <div class="goal-timeline-head">
                                            <span class="goal-timeline-type">${escapeHtml(eventLabel)}</span>
                                            <span class="goal-timeline-revision">${escapeHtml(eventRevision)}</span>
                                            <span class="goal-timeline-time">${escapeHtml(formatLocalDateTime(event.timestamp))}</span>
                                            ${anchorIcon}
                                        </div>
                                        <div class="goal-timeline-snapshot">${objectiveBlock}${previousBlock}${emptyHint}</div>
                                    </div>
                                </div>`;
                            })
                            .join('')}</div>
                    </div>
                </details>`
                : '';
        const editUnavailableMessage = this._getGoalEditUnavailableMessage();
        const isCleared = goal.status === 'cleared';
        const objectiveHtml = this._goalEditing
            ? `<div class="goal-objective-editor">
                <label class="goal-form-label">${escapeHtml(this._t('goal.renderer.objective_label'))}</label>
                <textarea class="goal-objective-input" data-goal-edit-input="1">${escapeHtml(goal.objective || '')}</textarea>
                <div class="goal-editor-actions">
                    <button type="button" class="goal-action-btn" data-goal-action="edit-cancel">${escapeHtml(this._t('common.cancel'))}</button>
                    <button type="button" class="goal-action-btn" data-goal-action="edit-save"${this._goalEditPending ? ' disabled' : ''}>${escapeHtml(this._t('goal.renderer.save'))}</button>
                </div>
            </div>`
            : `<button type="button" class="goal-objective goal-text${isCleared ? ' goal-objective-cleared' : ''}" data-goal-action="edit-start"${editUnavailableMessage ? ' aria-disabled="true"' : ''}>${escapeHtml(goal.objective || '')}</button>`;
        const statusLabel = this._formatGoalLabel('goal.label.status', goal.status);
        const revisionLabel = this._t('goal.label.revision', { revision: goal.revision });
        return `
        <section class="goal-section" data-goal-id="${escapeHtml(goal.id)}">
            <div class="goal-header">
                <div class="goal-title">
                    <span class="goal-title-text">${escapeHtml(this._t('goal.renderer.followup_title'))}</span>
                    ${
                        isCleared
                            ? ''
                            : `<span class="goal-badge goal-${escapeHtml(goal.status)}"><i></i>${escapeHtml(statusLabel)} · ${escapeHtml(revisionLabel)}</span>`
                    }
                </div>
                ${
                    headerActions.length > 0
                        ? `<div class="goal-actions">${headerActions.map(renderActionButton).join('')}</div>`
                        : ''
                }
            </div>
            <div class="goal-card">
                <div class="goal-card-top">
                    <i class="fa-solid fa-bullseye" aria-hidden="true"></i>
                    <span class="goal-card-label">${escapeHtml(this._t(isCleared ? 'goal.panel.cleared_title' : 'goal.panel.title'))}</span>
                    <span class="goal-rev-chip">${escapeHtml(revisionLabel)}</span>
                </div>
                ${objectiveHtml}
                ${
                    cardActions.length > 0 && !this._goalEditing
                        ? `<div class="goal-card-actions">${cardActions.map(renderActionButton).join('')}</div>`
                        : ''
                }
            </div>
            <div class="goal-meta">
                <span class="goal-meta-key">${escapeHtml(this._t('goal.renderer.attempts'))}</span>
                <span class="goal-meta-value">${escapeHtml(attemptsText)}</span>
            </div>
            ${criteriaHtml}
            ${evaluationHtml}
            ${
                goal.pendingContinuation
                    ? `<div class="goal-continuation">${escapeHtml(this._t('goal.renderer.continuation_pending'))}</div>`
                    : ''
            }
            ${timelineHtml}
        </section>`;
    }

    private _emitGoalTimelineAnchor(anchor: Element): void {
        const messageId = anchor.getAttribute('data-goal-message-id') || '';
        if (!messageId) return;
        this._host.element.dispatchEvent(
            new CustomEvent('goal-message-anchor', {
                bubbles: true,
                composed: true,
                detail: { messageId }
            })
        );
    }

    private _onGoalTimelineKeydown = (event: KeyboardEvent): void => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const anchor = event.target instanceof Element ? event.target.closest('[data-goal-message-id]') : null;
        if (!anchor || !this._host.getShadowRoot()?.contains(anchor)) return;
        event.preventDefault();
        this._emitGoalTimelineAnchor(anchor);
    };

    private _onGoalInput = (event: Event): void => {
        const target = event.target;
        if (target instanceof HTMLTextAreaElement && target.getAttribute('data-goal-creation-input') === 'objective') {
            this._goalCreationObjectiveDraft = target.value;
        }
    };

    private _onGoalSectionClick = async (event: Event): Promise<void> => {
        const shadowRoot = this._host.getShadowRoot();
        const anchor = event.target instanceof Element ? event.target.closest('[data-goal-message-id]') : null;
        if (anchor && shadowRoot?.contains(anchor)) {
            event.preventDefault();
            this._emitGoalTimelineAnchor(anchor);
            return;
        }

        const target = event.target instanceof Element ? event.target.closest('[data-goal-action]') : null;
        if (!target || !shadowRoot?.contains(target)) return;
        event.preventDefault();
        const action = target.getAttribute('data-goal-action');
        const taskId = this._host.getTaskId();
        if (!action || !taskId) return;

        const button = target instanceof HTMLButtonElement ? target : undefined;
        if (button) button.disabled = true;
        try {
            let result: any;
            if (action === 'suggest-create' || action === 'create-new') {
                this._goalCreating = true;
                this._goalEditing = false;
                this._goalCreationObjectiveDraft = '';
                this._goalSuggestionDismissed = false;
                this._host.renderTaskPlanPanel();
                return;
            } else if (action === 'suggest-dismiss') {
                this._goalSuggestionDismissed = true;
                this._host.renderTaskPlanPanel();
                return;
            } else if (action === 'creation-cancel') {
                this._goalCreating = false;
                this._goalCreationObjectiveDraft = '';
                this._host.syncTaskPlanVisibility();
                this._host.renderTaskPlanPanel();
                return;
            } else if (action === 'creation-create') {
                const objectiveInput = shadowRoot?.querySelector<HTMLTextAreaElement>(
                    '[data-goal-creation-input="objective"]'
                );
                const rawObjective = objectiveInput?.value ?? this._goalCreationObjectiveDraft;
                this._goalCreationObjectiveDraft = rawObjective;
                const objective = rawObjective.trim();
                if (!objective) {
                    await this._showGoalInfoDialog(this._t('goal.renderer.empty_objective'));
                    if (button) button.disabled = false;
                    return;
                }
                try {
                    const createResult = await (window as any).taskManagerAPI.createGoal(taskId, objective);
                    if (createResult?.ok === false) {
                        if (isAttachedRunningGoalCreateResult(createResult)) {
                            this._goalState = createResult.summary;
                            // 直接赋值绕过了 setGoalState 的签名计算，签名必须同步失效：
                            // 否则后续下发与上一次内容相同的 goal 会被短路吞掉，
                            // 连同 _goalEvalProgress 清理、可见性同步、面板重建一起跳过。
                            this._lastGoalSignature = undefined;
                            this._goalCreating = false;
                            this._goalCreationObjectiveDraft = '';
                            this._goalSuggestionDismissed = false;
                            this._host.renderTaskPlanPanel();
                            this._dispatchGoalStateChanged();
                            return;
                        }
                        await this._showGoalInfoDialog(
                            this._t(createResult.messageKey || 'goal.error.unknown', createResult.messageArgs || {})
                        );
                        if (button) button.disabled = false;
                        return;
                    }
                    const createEvent =
                        createResult?.summary && typeof createResult.summary.id === 'string'
                            ? getLatestGoalDisplayMessageEvent(createResult.summary, 'create')
                            : undefined;
                    const hasValidCreateEvent =
                        createResult?.startedScheduler !== true &&
                        Boolean(createEvent) &&
                        createResult?.summary?.revision === createEvent?.revision &&
                        createResult?.summary?.status === 'active';
                    if (this._host.isTaskRunning() && hasValidCreateEvent) {
                        dispatchPendingGoalEvent(
                            taskId,
                            'create',
                            objective,
                            createResult.summary.id,
                            createEvent?.revision
                        );
                    }
                    this._goalCreating = false;
                    this._goalCreationObjectiveDraft = '';
                    this._goalSuggestionDismissed = false;
                    // 触发 goal 状态刷新
                    this._dispatchGoalStateChanged();
                    return;
                } catch (error: any) {
                    const message = error?.message || String(error);
                    await this._showGoalInfoDialog(this._t('goal.renderer.action_failed', { message }));
                    if (button) button.disabled = false;
                    return;
                }
            } else if (action === 'edit-start') {
                const editUnavailableMessage = this._getGoalEditUnavailableMessage();
                if (editUnavailableMessage) {
                    await this._showGoalInfoDialog(editUnavailableMessage);
                    return;
                }
                this._goalEditing = true;
                this._host.renderTaskPlanPanel();
                return;
            } else if (action === 'edit-cancel') {
                this._goalEditing = false;
                this._host.renderTaskPlanPanel();
                return;
            } else if (action === 'edit-save') {
                const editUnavailableMessage = this._getGoalEditUnavailableMessage();
                if (editUnavailableMessage) {
                    await this._showGoalInfoDialog(editUnavailableMessage);
                    return;
                }
                const currentObjective = this._goalState?.objective || '';
                const input = shadowRoot?.querySelector<HTMLTextAreaElement>('[data-goal-edit-input="1"]');
                const trimmedObjective = input?.value.trim() ?? '';
                if (!trimmedObjective) {
                    await this._showGoalInfoDialog(this._t('goal.renderer.empty_objective'));
                    return;
                }
                const objectiveChanged = trimmedObjective !== currentObjective.trim();
                if (!objectiveChanged) {
                    this._goalEditing = false;
                    this._host.renderTaskPlanPanel();
                    return;
                }
                result = await (window as any).taskManagerAPI.editGoal(taskId, trimmedObjective);
            } else if (action === 'pause') {
                result = await (window as any).taskManagerAPI.pauseGoal(taskId);
            } else if (action === 'resume') {
                result = await (window as any).taskManagerAPI.resumeGoal(taskId);
            } else if (action === 'clear') {
                result = await (window as any).taskManagerAPI.clearGoal(taskId);
            }

            if (result?.ok === false) {
                await this._showGoalInfoDialog(
                    this._t(result.messageKey || 'goal.error.unknown', result.messageArgs || {})
                );
                return;
            }
            if (result?.summary) {
                // 终态（含 cleared）也保留显示，不再置 null
                this._goalState = result.summary;
                // 与上面同理：绕过 setGoalState 直接赋值时必须让签名失效，
                // 否则后续同内容下发会被短路，状态迁移与面板重建都不会发生。
                this._lastGoalSignature = undefined;
                this._goalEditing = false;
                this._host.syncTaskPlanVisibility();
                this._host.renderTaskPlanPanel();
                if (action === 'edit-save' && this._host.isTaskRunning() && result.summary.status === 'active') {
                    const trimmedObjective = result.summary.objective;
                    const editEvent =
                        result.summary && typeof result.summary.id === 'string'
                            ? getLatestGoalDisplayMessageEvent(result.summary, 'edit')
                            : undefined;
                    if (result.startedScheduler !== true) {
                        dispatchPendingGoalEvent(
                            taskId,
                            'edit',
                            trimmedObjective,
                            result.summary.id,
                            editEvent?.revision ?? result.summary.revision
                        );
                    }
                }
            }
            this._dispatchGoalStateChanged();
            if (action === 'edit-save' && result?.summary) {
                const messageId = getLatestGoalDisplayMessageEvent(result.summary, 'edit')?.displayMessageId ?? '';
                if (messageId) {
                    this._host.element.dispatchEvent(
                        new CustomEvent('goal-message-anchor', {
                            bubbles: true,
                            composed: true,
                            detail: { messageId }
                        })
                    );
                }
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await this._showGoalInfoDialog(this._t('goal.renderer.action_failed', { message }));
        } finally {
            if (button) button.disabled = false;
        }
    };

    private _dispatchGoalStateChanged(): void {
        this._host.element.dispatchEvent(new CustomEvent('goal-state-changed', { bubbles: true, composed: true }));
    }
}
