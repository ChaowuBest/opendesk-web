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

import { t as translate } from '../../../locale/index.js';
import { getFeatureManager } from '../../../common/features/manager.js';
import { BaseApplication } from '../base';
import { t } from './locale/index.js';
import { BaseToolset } from '../../aikernel/tool';
import { Skill } from '../../aikernel/skill.js';
import { z } from 'zod';
import {
    TodoWriteTool,
    AddGlobalTodoTool,
    UpdateGlobalTodoTool,
    ListGlobalTodoDeliverTargetsTool,
    ListGlobalTodosTool,
    DeleteGlobalTodoTool,
    GetCurrentTimeTool,
    GetSupportedEventsTool
} from './tools';
import { getAdaptiveGreen } from '../../tui/theme.js';
import TodoMgrWorker from './worker';
import { MANAGE_GLOBAL_TODOS_SKILL } from './skills.js';
import { ApplicationRegistry } from '../registry.js';
import { GlobalState } from '../../aikernel/states/global.js';
import { AgentRegistry } from '../../aikernel/agents/registry.js';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { Marked } from 'marked';
import { parseHTML } from 'linkedom';
import stripAnsi from 'strip-ansi';
import { doubleTildeStrikethrough } from '../../../common/markdown/double-tilde-strikethrough.js';
import { AssistantMessage, type UserMessage } from '../../aikernel/messages.js';
import { busyTaskRoots } from '../../../common/utils/taskRoot.js';
import {
    extractRunResult,
    finalAnswer,
    isAutomationPrompt,
    isFirstAutomationTurn
} from '../../../common/automation.js';
import { TaskState } from '../../aikernel/states/tasks.js';

import { MEMORY_REVIEW_TASK_NAME } from '../../aikernel/memory/review.js';
import {
    AutomationRuns,
    deletionPlan,
    sharedTaskIds,
    type Outcome,
    type RunTarget,
    type Run,
    type TerminalStatus
} from './automation-runs.js';
import { buildTriggerMessage } from './trigger.js';
import { resolveTodoWorkspace } from './workspace.js';
import { logger } from '../../utils/logger.js';
import { registerTaskNotificationCommand } from '../../utils/system-notification.js';
import { getTaskDirectory, Setting } from '../../utils/setting.js';
import { resolveModelVisionSupport } from '../../utils/model-context.js';
import { resolveModelReasoningEfforts } from '../../aikernel/adapters/model-reasoning.js';
import chalk from 'chalk';
import { getDeliveryTarget, type Participant } from '../../aikernel/types/participant.js';
import {
    LEGACY_AUTOMATION_ID,
    MEMORY_REVIEW_AUTOMATION_ID,
    compareRuns,
    isActiveRun,
    isBuiltInAutomation,
    isScheduledTodo,
    type GlobalTodo,
    type TodoChatModelCatalog,
    type TodoWorkspaceConfig
} from './common.js';
import type { ReasoningEffort } from '../../aikernel/types/reasoning.js';

const summaryMarkdown = new Marked(doubleTildeStrikethrough);
const needsStop = (task?: TaskState) => task?.task_status === 'running' || task?.task_status === 'waiting';

function terminalStatusOf(task: TaskState): TerminalStatus {
    if (task.stop_requested_by_user) return 'stopped';
    if (task.waiting_for_reply) return 'interrupted';
    if (task.task_status === 'failed' || task.finished_successfully === false) return 'failed';
    return task.finished_successfully ? 'succeeded' : 'interrupted';
}

function readRunSummary(task: TaskState, status: Run['status']) {
    // 旧存档可能没有轮次元数据，甚至只保存了回答。首轮为空也不能越过追问找正文。
    let last, prompt;
    for (const message of task.chat_context.messages) {
        if (message.role === 'compact_separator') continue;
        if (message.metadata?.origin?.reason === 'continue_from_here') break;
        const turn = message.metadata?.execution;
        if ((turn?.generation ?? 1) > 1 || (turn?.turnId && prompt?.turnId && turn.turnId !== prompt.turnId)) break;
        if (isAutomationPrompt(message)) {
            if (prompt || last) break;
            prompt = turn ?? {};
        }
        if (message.role === 'assistant') last = message;
    }
    if (status === 'failed') {
        const error = last?.content.at(-1);
        return error?.type === 'error' ? error.title : translate('error.completion.response_generation_failed');
    }
    // 与极简模式一致，只合并最后一次工具调用之后的正文。
    let text = finalAnswer(last?.content ?? []).text.trim();
    if (!text) return;
    // 旧记录可能把思考保存在正文开头。沿用消息解析规则，避免把思考里的示例当成摘要协议。
    if (text.startsWith('<think>')) {
        const body = new AssistantMessage().appendText(text).content.at(-1);
        if (body?.type !== 'text') return;
        text = body.text.trim();
    }
    // 记忆维护提示词约定的固定回复，展示时使用本地化文案。
    const memoryReview = isMemoryReviewTask(task);
    if (status === 'succeeded' && memoryReview && /^无长期记忆更新。?$/.test(text)) return t('run.memoryUnchanged');
    const start = text.lastIndexOf('\n') + 1;
    const { summary } = extractRunResult(text.slice(start));
    if (summary) return summary;
    if (status !== 'succeeded') return;
    // 只剔除合法但内容为空的协议行。类型不符或带业务字段的 JSON 保留。
    return plainRunSummary(summary === '' ? text.slice(0, start) : text);
}

function plainRunSummary(text: string) {
    try {
        const html = summaryMarkdown.parse(stripAnsi(runSummaryPreview(text)), { async: false });
        const body = html.replace(/<(\/?think)>/gi, '&lt;$1&gt;');
        const { document } = parseHTML(`<html><body>${body}</body></html>`);
        for (const node of document.querySelectorAll('script,style,template,[hidden]')) node.remove();
        for (const cell of document.querySelectorAll('td,th')) cell.append(' ');
        const plain = document.body.innerText.replace(/[\s\p{Cc}]+/gu, ' ').trim();
        return Array.from(plain).slice(0, 200).join('') || undefined;
    } catch (error) {
        logger.warn(`[todomgr] 提取执行摘要失败: ${error}`);
    }
}

// 只在预览范围内找标记。保留代码里的字面内容，跳过注释和链接地址，避免截断后被当成正文。
function runSummaryPreview(text: string) {
    const marker = /(`+|~{3,})[\s\S]*?(?:\1|$)|<!--|<img\b(?=[^>]*data:image\/)|\]\((?=\s*(?:\w+:|[^\s)]+(?:\)|$)))/i;
    let preview = '';
    for (let i = 0; i < text.length && preview.length < 1024;) {
        const chunk = text.slice(i, i + 1024 - preview.length);
        const match = marker.exec(chunk);
        if (!match) return preview + chunk;
        preview += chunk.slice(0, match.index);
        i += match.index + match[0].length;
        if (match[1]) preview += match[0];
        else if (match[0].startsWith('<')) {
            const close = match[0] === '<!--' ? '-->' : '>';
            const end = text.indexOf(close, i);
            if (end === -1) break;
            i = end + close.length;
        } else {
            preview += match[0] + ')';
            const parens = /\\.|[()]/g;
            parens.lastIndex = i;
            let depth = 1;
            while (depth) {
                const next = parens.exec(text);
                if (!next) return preview;
                if (next[0] === '(') depth++;
                if (next[0] === ')') depth--;
            }
            i = parens.lastIndex;
        }
    }
    return preview;
}

function isMemoryReviewTask(task: TaskState) {
    return task.internal === true && (task.origin?.type === 'automation' || task.task_name === MEMORY_REVIEW_TASK_NAME);
}

// 侧表的 taskId 不能单独证明归属。预检和提交都要与任务索引核对，避免误删普通对话。
function ownsRun(task: TaskState, automationId: string) {
    if (automationId === MEMORY_REVIEW_AUTOMATION_ID) return isMemoryReviewTask(task);
    return !task.internal && !task.parent_id && task.origin?.type === 'automation';
}

/** 用索引恢复未登记的旧自动化和记忆更新。读取时不加载消息、不写回，也不按标题推断计划。 */
function projectRun(task: TaskState): Run | undefined {
    const memory = isMemoryReviewTask(task);
    if (!memory && !ownsRun(task, LEGACY_AUTOMATION_ID)) return undefined;
    const automationId = memory ? MEMORY_REVIEW_AUTOMATION_ID : LEGACY_AUTOMATION_ID;
    const triggeredAt = (task.started_at ?? task.created_at).getTime();
    if (!Number.isFinite(triggeredAt)) return undefined;
    const finishedAt = task.finished_at?.getTime();
    const id = `${automationId}:${task.task_id}`;
    return {
        id,
        automationId,
        triggerId: id,
        taskId: task.task_id,
        triggeredAt,
        finishedAt,
        status: needsStop(task) ? 'running' : terminalStatusOf(task)
    };
}

function isProjected({ automationId }: Pick<Run, 'automationId'>) {
    return automationId === MEMORY_REVIEW_AUTOMATION_ID || automationId === LEGACY_AUTOMATION_ID;
}

function projectMissingRuns(
    stored: readonly Run[],
    tasks = GlobalState.getInstance().taskManagerState.getListedTaskStates()
) {
    const known = new Set(stored.map((run) => run.taskId));
    const runs: Run[] = [];
    for (const task of tasks) {
        if (known.has(task.task_id)) continue;
        const run = projectRun(task);
        if (run) runs.push(run);
    }
    return runs;
}

type MissingSummary = { run: Run; task: TaskState };

export class TodoMgrApplication extends BaseApplication {
    // 旧记录可能共用对话。只记录当前轮已提交追问的来源，不改写历史。
    private readonly followUps = new WeakMap<TaskState, { id: string; generation: number }>();
    private readonly pendingFinishes = new Map<string, Outcome>();
    private readonly checkedSummaries = new WeakSet<TaskState>();

    constructor() {
        super('todomgr', true);
    }

    registerCreationNotifications(taskId: string) {
        const task = GlobalState.getInstance().taskManagerState.peekTask(taskId);
        if (!task?.internal || task.origin) return;
        task.extensions.attachFactory('automation_creation', () => {
            const release = registerTaskNotificationCommand(taskId, 'openAutomationCreation');
            const prefix = '/manage-global-todos ';
            let replayFirst = false;
            let restoreInput: (() => void) | undefined;
            const watchInput = (replay?: UserMessage) => {
                const context = task.chat_context;
                // 重发时窗口已订阅，暂时隐藏该条消息的原文和技能链接，回退后的 reload 会显示还原结果。
                if (replay) replay.internal = true;
                const unsubscribe = context.onMessageAppend((message) => {
                    if (message.role === 'assistant') restoreInput?.();
                });
                // 助手消息入列时技能链接已生成，预加载仍使用独立的提交原文。
                restoreInput = () => {
                    unsubscribe();
                    restoreInput = undefined;
                    if (replay) delete replay.internal;
                    const user = replay ?? context.lastUserMessage();
                    if (!user || user.internal) return;
                    const text = user.content.find((part) => part.type === 'text');
                    if (!text) return;
                    const link = '[manage-global-todos](opendesk-skill:todomgr/manage-global-todos) ';
                    if (user.rawText?.startsWith(prefix)) user.rawText = user.rawText.slice(prefix.length);
                    const injected = text.text.startsWith(link) ? link : prefix;
                    if (!text.text.startsWith(injected)) return;
                    text.text = text.text.slice(injected.length);
                    text.invalidateRender();
                };
            };
            watchInput();
            return {
                key: 'automation_creation',
                onHistoryMutation() {
                    replayFirst = !task.chat_context.messages.some((m) => m.role === 'user' && !m.internal);
                },
                async handleUserMessage(message, imageDataUris, options) {
                    if (!replayFirst || options?.internal) return;
                    // 重发也会经过本扩展，先消费标记，避免重复提交。
                    replayFirst = false;
                    try {
                        return await task.submitUserMessage(prefix + message, {
                            imageDataUris,
                            interactive: true,
                            onUserMessageCommitted: () => watchInput(task.chat_context.lastUserMessage())
                        });
                    } finally {
                        restoreInput?.();
                    }
                },
                onTaskLifecycle(event) {
                    if (event.type === 'stop' || event.type === 'dispose') restoreInput?.();
                    if (event.type === 'dispose') release();
                }
            };
        });
    }

    private get runs(): AutomationRuns {
        return new AutomationRuns(path.join(this.getDataDirectory(), 'automation_runs.json'));
    }

    /** 通常仅读取任务索引。只有执行进程退出且未登记终态时才读取对应对话。 */
    private async readScheduledHistory(unreadOnly = false) {
        for (const id of [...this.pendingFinishes.keys()]) await this.saveOutcome(id);
        const manager = GlobalState.getInstance().taskManagerState;
        function recover(run: Run) {
            delete run.owner;
            run.status = 'interrupted';
            if (isBuiltInAutomation(run.automationId)) delete run.unread;
            else run.unread = true;
            if (!run.taskId) return;
            let task = manager.peekTask(run.taskId);
            if (task && !ownsRun(task, run.automationId)) return;
            if (!task?._fullyLoaded) {
                // 另一进程写入的任务可能不在当前索引。只加载已绑定的文件，不注册到本窗口。
                // 已登记的懒加载任务也要独立读取，原地恢复 Agent 会触发任务索引保存。
                try {
                    const fileName = run.taskId + '.json';
                    const file = path.join(getTaskDirectory(), fileName);
                    if (path.basename(file) !== fileName) throw new Error('Invalid task file name');
                    task = TaskState.load(file, manager);
                    if (task.task_id !== run.taskId) {
                        throw new Error(
                            `task ID mismatch while recovering ${file}: expected ${run.taskId}, got ${task.task_id}`
                        );
                    }
                } catch (error) {
                    // 文件缺失不代表从未派发，保留绑定以阻止同一期被重领。
                    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
                        logger.warn(`[todomgr] 读取执行任务失败: ${error}`);
                    return;
                }
            }
            // 仅孤立运行按主线方式加载正文，追问后的任务终态不代表首次执行。
            if (!ownsRun(task, run.automationId)) return;
            if (task._corrupted || !task.finished_at || task.getTurnGeneration() > 1) return;
            if (!isFirstAutomationTurn(task.chat_context.messages)) return;
            run.finishedAt = task.finished_at.getTime();
            run.status = terminalStatusOf(task);
            run.summary ??= readRunSummary(task, run.status);
        }
        const indexed = new Map<string, TaskState>();
        const live: Run[] = [];
        function indexTasks(stored: readonly Run[], migrated: boolean) {
            indexed.clear();
            live.length = 0;
            // 未读只依赖已登记的终态，仅索引需要核对归属的对话。
            if (unreadOnly && migrated) {
                const wanted = new Set<string>();
                for (const r of stored) if (r.taskId && r.unread && !isActiveRun(r)) wanted.add(r.taskId);
                if (!wanted.size) return [];
                for (const task of manager.getListedTaskStates()) {
                    if (wanted.delete(task.task_id)) indexed.set(task.task_id, task);
                    if (!wanted.size) break;
                }
                return [];
            }
            const bound = new Set(stored.map((r) => r.taskId));
            const missing: Run[] = [];
            // 随归属索引识别新增的旧记录，已绑定的对话不再按当前状态补算。
            for (const task of manager.getListedTaskStates()) {
                indexed.set(task.task_id, task);
                if (bound.has(task.task_id) || (!task.internal && task.origin?.type !== 'automation')) continue;
                const run = projectRun(task);
                if (!run) continue;
                // 记忆维护的完成回调还要登记摘要和未读，不能抢先写入终态。
                if (isActiveRun(run) || task.memoryMaintenance) live.push(run);
                else if (manager.isTaskAvailable(task)) missing.push(run);
            }
            return missing;
        }
        const { runs: stored, archivedTitles } = await this.runs.readHistory(recover, indexTasks);
        const memoryEnabled =
            !getFeatureManager().isFeatureDisabled('memory') &&
            Setting.getInstance().getData().gui_config?.memory_enabled !== false;
        for (const run of live) stored.push(run);
        // 系统内置自动化不产生未读，历史记录里残留的标记在读取时一并忽略。
        for (const run of stored) if (isBuiltInAutomation(run.automationId) && run.unread) run.unread = false;
        const runs = stored.filter((run) => {
            if (unreadOnly && (!run.unread || isActiveRun(run))) return false;
            if (!memoryEnabled && run.automationId === MEMORY_REVIEW_AUTOMATION_ID) return false;
            if (!run.taskId) return true;
            const task = indexed.get(run.taskId);
            return !task || ownsRun(task, run.automationId);
        });
        return { runs, memoryEnabled, indexed, archivedTitles };
    }

    async getScheduledDefinitions() {
        const result = await this.callWorker('listGlobalTodos', 'all');
        if (result?.status !== 'ok') throw new Error(t('run.historyUnavailable'));
        // 移除触发器的待办仍可能有执行历史，只需保留分组所用的 ID 和名称。
        const todos = (result.data as GlobalTodo[]).map((todo) =>
            isScheduledTodo(todo) ? todo : { id: todo.id, title: todo.title }
        );
        try {
            return { todos, ...(await this.getScheduledOutcomes()) };
        } catch (error) {
            logger.warn(`[todomgr] 执行记录加载失败: ${error}`);
            return { todos, memory: false, runs: [], archivedTitles: {}, unavailable: [], historyError: true };
        }
    }

    async getScheduledOutcomes() {
        const { runs, memoryEnabled, indexed, archivedTitles } = await this.readScheduledHistory();
        const unavailable: string[] = [];
        const missing: MissingSummary[] = [];
        const shared = sharedTaskIds(runs);
        for (const run of runs) {
            delete run.owner;
            if (!run.taskId) continue;
            const task = indexed.get(run.taskId);
            const missingResult = !run.summary && !isActiveRun(run) && run.status !== 'failed';
            const eligible = task && !needsStop(task) && !task.memoryMaintenance && !task._corrupted;
            if (missingResult && eligible && !shared.has(run.taskId) && !this.checkedSummaries.has(task)) {
                this.checkedSummaries.add(task);
                missing.push({ run, task });
            }
            if (!task) unavailable.push(run.id);
            // 早期执行没有独立的计划名，只在展示时从任务索引补标题。
            else if (run.automationId === LEGACY_AUTOMATION_ID && !run.summary && task.task_name)
                run.summary = task.task_name;
            const source = task && this.followUps.get(task);
            if (source?.id === run.id && source.generation === task?.getTurnGeneration()) {
                // 追问沿用首轮终态，历史里仍要显示这一期正在执行，结束后随轮次通知撤回。
                Object.assign(run, { followUp: true, ...(needsStop(task) && { followUpRunning: true }) });
            }
        }
        if (missing.length)
            void this.fillSummaries(missing).catch((error) => {
                for (const { task } of missing) this.checkedSummaries.delete(task);
                logger.warn(`[todomgr] 补写执行摘要失败: ${error}`);
            });
        return { memory: memoryEnabled, runs: runs.sort((a, b) => compareRuns(b, a)), archivedTitles, unavailable };
    }

    private async fillSummaries(missing: MissingSummary[]) {
        const store = this.runs;
        const updates = new Map<string, Run>();
        for (const { run, task } of missing) {
            await yieldToEventLoop();
            try {
                // 锁外只读懒加载存档，不访问其 chat_context getter 或恢复 Agent。
                if (!task.task_manager_state.isTaskAvailable(task)) continue;
                let source = task;
                if (!task._fullyLoaded) {
                    const file = task._lazyFilePath;
                    if (!file || path.basename(file) !== task.task_id + '.json') continue;
                    source = JSON.parse(await readFile(file, 'utf8'));
                }
                if (source.task_id !== run.taskId || !ownsRun(source, run.automationId)) continue;
                if (!Array.isArray(source.chat_context?.messages)) continue;
                const summary = readRunSummary(source, run.status);
                if (summary) updates.set(run.id, { ...run, summary });
            } catch (error) {
                this.checkedSummaries.delete(task);
                logger.warn(`[todomgr] 读取执行摘要失败: ${error}`);
            }
        }
        // 索引按整份文件原子写入，收齐后只提交、刷新一次。
        if (updates.size && (await store.fillSummaries(updates))) this.publishRunChange();
    }

    async getUnreadRuns() {
        const { runs } = await this.readScheduledHistory(true);
        return runs.map(({ id, automationId }) => ({ id, automationId }));
    }

    /** 提交会重置任务的起止时间，未登记的任务需要在此之前保留原期，真正提交后才写入。 */
    prepareFollowUp(task: TaskState, runId?: string) {
        // 导入的对话也带调度消息，只有当前调度器登记的任务才挂载运行扩展。
        const run = task.extensions.get('automation_run') ? undefined : projectRun(task);
        if (!runId && (!run || isActiveRun(run))) return;
        return async () => {
            if (runId) {
                this.followUps.set(task, { id: runId, generation: task.getTurnGeneration() });
                this.publishRunChange();
                // 只有 triggerTodoTask 挂载的 trackRun 在轮次结束时负责广播；重启恢复、内置、导入任务
                // 用内建轮次结束订阅补一次广播（resolve 时 task_status 已是终态，订阅随结束自动注销）。
                if (!task.extensions.get('automation_run')) {
                    void task
                        .waitUntilFinished(undefined, true)
                        .then(() => this.publishRunChange())
                        .catch(logger.error);
                }
            }
            if (run && !isActiveRun(run)) await this.saveProjectedRun(task, run);
        };
    }

    async setScheduledRead(targets: Pick<Run, 'automationId' | 'id'>[], read: boolean) {
        const changed = await this.runs.setRead(targets, read);
        if (changed.length) this.publishRunChange();
        return changed;
    }

    async deleteScheduledAutomation(todoId: string, targets: RunTarget[] | null = []) {
        if (isProjected({ automationId: todoId })) throw new Error(t('run.deleteFailed'));
        const result = await this.callWorker('deleteGlobalTodo', todoId);
        if (result?.status !== 'ok') throw new Error(t('run.deleteFailed'));
        const deletedTodo: GlobalTodo = result.data;
        // 预检失败时保留全部历史。只要索引可读，仍能归档配置名。
        const selected = targets?.filter((target) => target.automationId === todoId) ?? [];
        try {
            const removed = await this.deleteScheduledRuns(selected, deletedTodo);
            return { ...removed, deletedTodo, cleanupFailed: removed.failed.length > 0 };
        } catch (error) {
            logger.error(`[todomgr] 清除运行记录失败: ${todoId}`, error);
            const failed = selected.map((target) => target.id);
            return { deletedTodo, taskIds: [], deleted: [], missing: [], failed, cleanupFailed: targets !== null };
        }
    }

    private publishRunChange(automationId?: string) {
        this.sendEventToSubscribers('scheduledRunsUpdated', automationId ?? '');
    }

    async prepareScheduledRunDeletion(selection: string | Pick<Run, 'automationId' | 'id'>[]) {
        const { runs, indexed } = await this.readScheduledHistory();
        const busy = busyTaskRoots([...indexed.values()]);
        return deletionPlan(runs, selection, this.favoriteCheck(), (id) => busy.has(id));
    }

    /** 预检与持锁提交各自按需读取主进程收藏；无对话记录不依赖 taskView。 */
    private favoriteCheck(protectIfUnavailable = false) {
        let favorites: Set<string> | undefined;
        return (taskId: string) => {
            if (!favorites) {
                const view = GlobalState.getInstance().taskManagerState.taskView;
                if (!view.isAvailable) {
                    if (protectIfUnavailable) return true;
                    throw new Error(t('run.deleteFailed'));
                }
                favorites = new Set(view.favoritedTasks);
            }
            return favorites.has(taskId);
        };
    }

    async deleteScheduledRuns(targets: RunTarget[], archive?: Pick<GlobalTodo, 'id' | 'title'>) {
        const manager = GlobalState.getInstance().taskManagerState;
        const projected = targets.some(isProjected);
        // 用写锁内的同一份索引核对共用对话和未登记的旧执行。
        let shared: Set<string>;
        const indexRuns = (stored: readonly Run[]) => {
            shared = sharedTaskIds(stored);
            return projected ? projectMissingRuns(stored) : [];
        };
        // 延迟到获得记录写锁之后，再检查确认期间启动的子任务。
        let busy: Set<string> | undefined;
        const removeConversations = (owners: Map<string, string>) => {
            const roots = manager.tasks.filter((task) => {
                const id = owners.get(task.task_id);
                return id && ownsRun(task, id);
            });
            const missing = Array.from(owners.keys()).filter((id) => !manager.peekTask(id));
            return roots.length ? [...missing, ...manager.removeTaskTrees(roots)] : missing;
        };
        const { archived, ...result } = await this.runs.removeHistory(
            targets,
            this.favoriteCheck(!!archive),
            removeConversations,
            (id) => shared.has(id) || (busy ??= busyTaskRoots(manager.tasks)).has(id),
            indexRuns,
            archive
        );
        if (result.deleted.length || archived) this.publishRunChange(archive?.id);
        return result;
    }

    /** 记忆任务只在完成后登记，沿用运行中投影的 ID，避免标读与完成回调生成两条记录。 */
    async recordMemoryReviewRun(task: TaskState): Promise<void> {
        const run = projectRun(task);
        if (run?.automationId !== MEMORY_REVIEW_AUTOMATION_ID) return;
        if (run.status === 'succeeded' || run.status === 'failed') run.summary = readRunSummary(task, run.status);
        // 系统内置任务属于后台维护，只登记摘要，不产生未读提醒。
        await this.saveProjectedRun(task, run);
    }

    private async saveProjectedRun(task: TaskState, run: Run) {
        if (await this.runs.recordCompleted(run, () => task.task_manager_state.isTaskAvailable(task)))
            this.publishRunChange(run.automationId);
    }

    getName(): string {
        return t('app.name');
    }

    async getTUIStatusBlock(): Promise<string | null> {
        try {
            const res = await this.callWorker('listGlobalTodos', 'all');
            if (res?.status === 'ok' && Array.isArray(res.data)) {
                const todos = res.data;
                const enabled = todos.filter((t: any) => t.enabled !== false).length;
                const total = todos.length;
                if (total === 0) return null;
                const filled = Math.round((enabled / total) * 8);
                const bar =
                    chalk.hex(getAdaptiveGreen())('█'.repeat(filled)) + chalk.hex('#4a4a4a')('░'.repeat(8 - filled));
                return `📋 ${bar} ${enabled}/${total}`;
            }
            return null;
        } catch {
            return null;
        }
    }

    static getWorkerClass() {
        return TodoMgrWorker;
    }

    static getConfigSchema(): z.ZodObject<any> {
        return z.object({});
    }

    async getToolsets(): Promise<BaseToolset[]> {
        const toolset = new BaseToolset('todomgr');

        toolset.addTool(new GetCurrentTimeTool());
        toolset.addTool(new TodoWriteTool(this));

        return [toolset];
    }

    async getSkills(): Promise<Skill[]> {
        const manageGlobalTodosSkill = Skill.parseMd(MANAGE_GLOBAL_TODOS_SKILL);
        const globalTodosToolset = new BaseToolset('global-todos');

        globalTodosToolset.addTool(new AddGlobalTodoTool(this));
        globalTodosToolset.addTool(new UpdateGlobalTodoTool(this));
        globalTodosToolset.addTool(new ListGlobalTodoDeliverTargetsTool(this));
        globalTodosToolset.addTool(new ListGlobalTodosTool(this));
        globalTodosToolset.addTool(new DeleteGlobalTodoTool(this));
        globalTodosToolset.addTool(new GetSupportedEventsTool(this));

        manageGlobalTodosSkill.toolsets = [globalTodosToolset];

        return [manageGlobalTodosSkill];
    }

    /**
     * 供 UI 调用：获取所有应用已注册的事件，附带应用名称
     */
    async getAllEventsForUI(): Promise<
        { bundleName: string; appName: string; eventName: string; eventDescription: string }[]
    > {
        if (!this.registry) return [];
        const eventsMap = await this.registry.getAllSupportedEvents();
        const result: { bundleName: string; appName: string; eventName: string; eventDescription: string }[] = [];
        for (const [bundleName, events] of eventsMap) {
            const app = ApplicationRegistry.getApplication(bundleName);
            const appName = app?.getName() || bundleName;
            for (const event of events) {
                result.push({
                    bundleName,
                    appName,
                    eventName: event.eventName,
                    eventDescription: event.eventDescription
                });
            }
        }
        return result;
    }

    /**
     * 供 UI 调用：获取当前已连接的消息渠道列表及已知联系人，用于投递目标选择。
     * 优先使用持久化的联系人列表（来自历史消息记录），确保重启后仍然可用。
     */
    async getConnectedChannelsForUI(): Promise<
        {
            channelId: string;
            accountId: string;
            label: string;
            online: boolean;
            recipients: { recipientId: string; displayName: string; chatType: string }[];
        }[]
    > {
        const channelMgr = ApplicationRegistry.getApplication('channelmgr') as any;
        if (!channelMgr?.getChannelStates) return [];

        const states = channelMgr.getChannelStates();

        return states.map((s: any) => ({
            channelId: s.channelId,
            accountId: s.accountId,
            label: s.label || s.channelId,
            online: s.status?.online ?? false,
            recipients: channelMgr.getPersistedContacts?.(s.channelId, s.accountId) || []
        }));
    }

    /**
     * 供编辑页使用：返回不包含凭据的聊天模型目录。
     */
    getChatModelsForUI(): TodoChatModelCatalog {
        const data = Setting.getInstance().getData();
        const seen = new Set<string>();
        const catalog: TodoChatModelCatalog = { default_model: data.default_model || '', models: [] };
        for (const model of [...(data.models || []), ...(data.builtin_models || [])]) {
            if (model.model_type === 'embedding' || !model.alias || seen.has(model.alias)) continue;
            seen.add(model.alias);
            const modelName = model.model_name || model.alias;
            catalog.models.push({
                alias: model.alias,
                provider_name: model.provider_name || '',
                model_name: modelName,
                vision: resolveModelVisionSupport({ model_name: modelName, vision: model.vision }) ?? false,
                reasoningEfforts: resolveModelReasoningEfforts({ model_name: modelName })
            });
        }
        return catalog;
    }

    /**
     * 供 UI 调用：立即触发指定的全局待办
     */
    async triggerGlobalTodoNowFromUI(todoId: string) {
        const result = await this.callWorker('triggerGlobalTodoNow', todoId);
        if (result.status !== 'ok') throw new Error(t('run.triggerFailed'));
        return result.data.triggerId as string;
    }

    /**
     * 处理触发器产生的任务：通过 dispatchPromptToAgent 分发给 main agent，处理投递。
     * 由 TodoMgrWorker 通过 callApp 调用，实现 todomgr 内部闭环。
     */
    async triggerTodoTask(
        todoId: string,
        todoTitle: string,
        todoContent: string,
        trigger: any,
        deliver?: Participant | null,
        workspace?: TodoWorkspaceConfig,
        model?: string,
        reasoningEffort?: ReasoningEffort,
        occurrence = { triggerId: 'manual:' + randomUUID(), triggeredAt: Date.now() }
    ): Promise<void> {
        const resolvedWorkspace = resolveTodoWorkspace(todoId, workspace, { ensureDirectory: false });
        const runs = this.runs;
        const run = await runs.reserve({ ...occurrence, automationId: todoId });
        if (run === null) throw new Error(t('run.triggerFailed'));
        if (!run) return;
        this.publishRunChange(todoId);

        // 只提交首轮的第一个终态。后续停止、释放和追问都不能改写本期结果。
        let captured: Promise<void> | undefined;
        const finish = (status: TerminalStatus, task?: TaskState) => {
            if (captured) {
                // 追问沿用首轮终态记录，结束只广播，让历史里的运行中标记回到终态图标。
                const pending = this.pendingFinishes.has(run.id) ? this.saveOutcome(run.id) : captured;
                return pending.then(() => this.publishRunChange(todoId));
            }
            captured = this.saveOutcome(run.id, {
                status,
                finishedAt: task?.finished_at?.getTime() ?? Date.now(),
                summary: task ? readRunSummary(task, status) : t('run.triggerFailed')
            });
            return captured;
        };

        const trackRun = (task: TaskState) => {
            // 任务自身的钩子先于全局渠道投递。等待投递时用户可能已经开始下一轮。
            const settle = () =>
                void finish(task.getTurnGeneration() === 1 ? terminalStatusOf(task) : 'interrupted', task);
            task.hooks.afterFinishTurn(settle);
            task.extensions.attachFactory('automation_run', () => ({
                key: 'automation_run',
                onTurnIterationFailed: (_reason, skipInterrupted) => {
                    if (!skipInterrupted || !task.runtimeInterrupt?.requested) finish('failed', task);
                },
                onTurnSettled: settle,
                onTaskLifecycle: (event) => {
                    // 初始化失败由派发异常登记。
                    if (event.type === 'stop' && event.reason === 'system' && task.getTurnGeneration() === 0) return;
                    if (event.type === 'stop') finish(event.reason === 'user' ? 'stopped' : 'interrupted', task);
                    if (event.type === 'dispose') finish('interrupted', task);
                }
            }));
        };

        try {
            const prompt = todoContent.trim() ? todoContent : todoTitle.trim();
            if (!prompt) throw new Error(t('run.triggerFailed'));
            if (workspace?.type === 'isolated') resolveTodoWorkspace(todoId, workspace);
            const context = buildTriggerMessage(todoId, todoTitle, trigger) + t('run.summaryInstruction');
            const taskManager = GlobalState.getInstance().taskManagerState;

            logger.info(`触发器创建任务: ${todoId}, workspace=${resolvedWorkspace}`);

            // 标志为自动触发任务（无交互 UI），禁用 askUser 等交互工具
            const origin = { type: 'automation', ...(deliver && { delivery: deliver }) } as const;
            const channelMgr = deliver ? (ApplicationRegistry.getApplication('channelmgr') as any) : undefined;
            const mainAgent = AgentRegistry.getMainAgent();
            const modelIsValid = !model || !!Setting.getInstance().getModelInstance(model, 'chat');
            if (model && !modelIsValid) {
                logger.warn(`触发器任务 ${todoId} 指定模型不可用，回退到当前全局默认模型: ${model}`);
            }
            // 档位不做本地能力校验：模型不支持时由模型服务在请求时报错，任务显式失败。
            const task = await taskManager.dispatchPromptToAgent(mainAgent, undefined, prompt, {
                taskName: todoTitle.trim() ? todoTitle : undefined,
                workspace: resolvedWorkspace,
                origin,
                model: modelIsValid ? model : undefined,
                reasoningEffort: modelIsValid ? reasoningEffort : undefined,
                beforePublish: async (created) => {
                    // 调度上下文在首条用户消息之前单独注入，技能展开和重新生成只处理用户原文。
                    created.hooks.beforeTaskStart(({ task }) =>
                        task.appendInternalUserMessage(context, {
                            origin: { source: 'scheduler', reason: 'automation_run' }
                        })
                    );
                    await runs.start(run.id, created.task_id);
                    this.publishRunChange(todoId);
                    trackRun(created);
                }
            });

            // 提交成功才向调度器确认，渠道按本轮消息绑定接收者，无需等待模型完成。
            if (!channelMgr) return;
            channelMgr.markSkipUserEcho(task);
            void task
                .waitUntilFinished(undefined, true)
                .then(() => {
                    const participant = getDeliveryTarget(task.origin);
                    if (participant && taskManager.isTaskAvailable(task)) {
                        channelMgr.getRouter()?.registerTaskForParticipant(task.task_id, participant, task.task_name);
                    }
                })
                .catch(logger.error);
        } catch (err) {
            await finish('failed');
            logger.error(`触发器任务创建失败: ${err}`);
            if (this.pendingFinishes.has(run.id)) throw err;
        }
    }

    private async saveOutcome(id: string, outcome = this.pendingFinishes.get(id)) {
        if (!outcome) return;
        // 写入期间不重复提交。立即重试一次仍失败时，保留原结果供后续回调或读取历史时补写。
        this.pendingFinishes.delete(id);
        const write = () => this.runs.finish(id, outcome);
        try {
            const saved = await write().catch(write);
            if (saved) this.publishRunChange(saved.automationId);
        } catch (error) {
            this.pendingFinishes.set(id, outcome);
            logger.error(`[todomgr] 运行终态保存失败: ${error}`);
        }
    }

    /**
     * 获取应用能够注册的事件
     */
    async getSupportedEvents(): Promise<{ eventName: string; eventDescription: string }[]> {
        return [
            {
                eventName: 'globalTodosUpdated',
                eventDescription: t('appEvent.globalTodosUpdated')
            },
            {
                eventName: 'taskTodosUpdated',
                eventDescription: t('appEvent.taskTodosUpdated')
            }
        ];
    }
}
