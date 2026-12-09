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

/**
 * GUI 专用 Slash Command 系统。
 * 每个命令有 name、description、icon，与技能一起出现在 AgentInput 的 / 触发菜单中。
 */

import { showConfirmModal, showInfoModal, escapeModalText } from './confirmModal.js';
import { showCommandResultDialog } from './commandResultDialog.js';
import { createRendererTranslator } from '../locale.ts';
import {
    decideGoalObjectiveAction,
    goalResultToMessageKey,
    parseGoalCommandArgs,
    validateGoalSubcommandArgs,
    type GoalCommandResultLike,
    type GoalSubcommand
} from '../../common/goal/command.js';

// ---- 颜色方案（与技能柔和色区分，使用更中性的色调）----
const CMD_COLORS = { bg: '#F0F0F5', text: '#636366' };
const CMD_DANGER_COLORS = { bg: '#FDE9E9', text: '#DC2626' };

export interface SlashCommandDef {
    /** 命令名（不含 /） */
    name: string;
    /** 一行简短介绍 */
    description: string;
    /** FontAwesome icon class */
    icon: string;
    /** 图标容器背景色 */
    iconBg: string;
    /** 图标颜色 */
    iconColor: string;
    /** 是否为危险操作（红色高亮） */
    danger?: boolean;
    /** 是否需要在命令后继续输入参数 */
    acceptsArgs?: boolean;
}

export interface PluginSlashCommandSummary {
    name: string;
    description: string;
    acceptsArgs: boolean;
}

export interface SlashCommandContext {
    globalControlAPI: any;
    taskManagerAPI: any;
    currentTaskId: string | null;
    stopCallback: (() => void) | null;
    /** 清空当前消息队列 */
    clearMessageQueue: (() => void) | null;
}

interface SlashCommandExecutionResult {
    inputDisposition: 'clear' | 'preserve';
}

const SLASH_CLEAR_INPUT: SlashCommandExecutionResult = { inputDisposition: 'clear' };
const SLASH_PRESERVE_INPUT: SlashCommandExecutionResult = { inputDisposition: 'preserve' };

let t = createRendererTranslator();

function updateTranslator(setting: unknown): void {
    t = createRendererTranslator(setting as any);
}

if (typeof window !== 'undefined') {
    const settingAPI = (window as any).settingAPI;
    void settingAPI
        ?.loadSettingObject?.()
        .then(updateTranslator)
        .catch(() => {});
    settingAPI?.onSettingChanged?.(updateTranslator);
}

// goal 提示统一走页内模态弹窗并 await：原生 window.alert 关闭后会使窗口失去
// 焦点（issue #265），且只有 await 到弹窗关闭后命令才结束，agentinput 才能在
// 正确的时机把焦点还给输入框。
async function showGoalInfo(message: string): Promise<void> {
    await showInfoModal({
        title: t('goal.renderer.title'),
        message: escapeModalText(message),
        confirmText: t('common.confirm')
    });
}

async function showGoalHelp(): Promise<void> {
    await showGoalInfo(t('goal.help'));
}

async function showGoalResult(result: GoalCommandResultLike | undefined): Promise<void> {
    const message = goalResultToMessageKey(result);
    if (!message) return;
    if (message.messageKey === 'goal.help') {
        await showGoalHelp();
        return;
    }
    await showGoalInfo(t(message.messageKey, message.messageArgs as Record<string, string | number> | undefined));
}

function dispatchPendingGoalEvent(
    taskId: string,
    type: 'create' | 'edit',
    objective: string,
    goalId: string | undefined,
    goalRevision: number | undefined,
    source: 'slash_command' = 'slash_command'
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

type GoalDisplayEvent = {
    type?: string;
    revision?: number;
    displayMessageId?: string;
};

function getLatestGoalDisplayMessageEvent(
    summary: Record<string, any> | null | undefined,
    type: 'create' | 'edit'
): GoalDisplayEvent | undefined {
    const objectiveEvents = Array.isArray(summary?.objectiveEvents) ? summary?.objectiveEvents : undefined;
    const recentEvents = Array.isArray(summary?.recentEvents) ? summary?.recentEvents : [];
    const events = objectiveEvents && objectiveEvents.length > 0 ? objectiveEvents : recentEvents;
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

function getGoalSummary(statusResult: any): any {
    return statusResult?.summary ?? statusResult?.data?.summary ?? null;
}

async function fetchGoalSummary(ctx: SlashCommandContext, taskId: string): Promise<any> {
    if (!ctx.taskManagerAPI?.getGoalStatus) return null;
    try {
        return getGoalSummary(await ctx.taskManagerAPI.getGoalStatus(taskId));
    } catch {
        return null;
    }
}

async function ensureGoalTask(ctx: SlashCommandContext): Promise<{ taskId: string | null; createdTask: boolean }> {
    if (ctx.currentTaskId) {
        return { taskId: ctx.currentTaskId, createdTask: false };
    }
    if (!ctx.taskManagerAPI?.createTask) {
        return { taskId: null, createdTask: false };
    }
    const taskId = await ctx.taskManagerAPI.createTask({});
    return { taskId, createdTask: true };
}

async function isTaskRunningAtInvocation(ctx: SlashCommandContext, taskId: string): Promise<boolean> {
    if (!ctx.taskManagerAPI?.getFullTask) return false;
    try {
        const task = await ctx.taskManagerAPI.getFullTask(taskId);
        return task?.task_status === 'running';
    } catch {
        return false;
    }
}

async function executeGoalSubcommand(
    subcommand: Exclude<GoalSubcommand, 'help'>,
    rest: string,
    ctx: SlashCommandContext,
    taskId: string
): Promise<void> {
    const validation = validateGoalSubcommandArgs(subcommand, rest);
    if (validation.ok === false) {
        await showGoalResult({ ok: false, messageKey: validation.messageKey });
        return;
    }

    if (subcommand === 'pause') {
        await showGoalResult(await ctx.taskManagerAPI?.pauseGoal?.(taskId));
        return;
    }
    if (subcommand === 'resume') {
        await showGoalResult(await ctx.taskManagerAPI?.resumeGoal?.(taskId));
        return;
    }
    if (subcommand === 'clear') {
        const result = await ctx.taskManagerAPI?.clearGoal?.(taskId);
        await showGoalResult(result);
        if (result?.ok !== false && result?.clearedActiveGoal === true) {
            ctx.clearMessageQueue?.();
        }
    }
}

async function confirmGoalEdit(currentObjective: string, nextObjective: string): Promise<boolean> {
    const message = escapeModalText(
        t('goal.edit.message', {
            objective: currentObjective,
            nextObjective
        })
    );
    return showConfirmModal({
        icon: 'fa-bullseye',
        iconBg: '#FFF7ED',
        iconColor: '#EA580C',
        title: t('goal.edit.title'),
        message,
        confirmText: t('goal.edit.confirm'),
        cancelText: t('common.cancel')
    });
}

async function executeGoalCommand(ctx: SlashCommandContext, args: string): Promise<SlashCommandExecutionResult> {
    const command = parseGoalCommandArgs(args);

    if (command.kind === 'help') {
        await showGoalHelp();
        return SLASH_CLEAR_INPUT;
    }

    if (command.kind === 'subcommand') {
        if (!ctx.currentTaskId) {
            await showGoalInfo(t('goal.error.no_task'));
            return SLASH_CLEAR_INPUT;
        }
        await executeGoalSubcommand(command.subcommand, command.rest, ctx, ctx.currentTaskId);
        return SLASH_CLEAR_INPUT;
    }

    try {
        const { taskId, createdTask } = await ensureGoalTask(ctx);
        if (!taskId) {
            await showGoalInfo(t('goal.error.no_task'));
            return SLASH_PRESERVE_INPUT;
        }

        const currentGoal = createdTask ? null : await fetchGoalSummary(ctx, taskId);
        const action = decideGoalObjectiveAction(currentGoal, command.objective);
        if (action.kind === 'noop') {
            return SLASH_CLEAR_INPUT;
        }
        if (action.kind === 'edit') {
            const confirmed = await confirmGoalEdit(action.currentGoal.objective, command.objective);
            if (!confirmed) {
                return SLASH_PRESERVE_INPUT;
            }
            const runningAtInvocation = await isTaskRunningAtInvocation(ctx, taskId);
            const result = await ctx.taskManagerAPI?.editGoal?.(taskId, command.objective, {
                ifMatch: action.ifMatch
            });
            await showGoalResult(result);
            if (!result || result.ok === false) {
                return SLASH_PRESERVE_INPUT;
            }
            const editEvent =
                result?.summary && typeof result.summary.id === 'string'
                    ? getLatestGoalDisplayMessageEvent(result.summary, 'edit')
                    : undefined;
            const hasValidEditEvent =
                runningAtInvocation &&
                result?.ok !== false &&
                result?.summary?.status === 'active' &&
                result.startedScheduler !== true &&
                typeof result.summary.revision === 'number';
            if (hasValidEditEvent) {
                dispatchPendingGoalEvent(
                    taskId,
                    'edit',
                    command.objective,
                    result.summary.id,
                    editEvent?.revision ?? result.summary.revision
                );
            }
            return SLASH_CLEAR_INPUT;
        }

        const runningAtInvocation = await isTaskRunningAtInvocation(ctx, taskId);
        const result = await ctx.taskManagerAPI?.createGoal?.(taskId, command.objective, undefined);
        await showGoalResult(result);
        if (!result || result.ok === false) {
            return SLASH_PRESERVE_INPUT;
        }
        const createEvent =
            result?.summary && typeof result.summary.id === 'string'
                ? getLatestGoalDisplayMessageEvent(result.summary, 'create')
                : undefined;
        const hasValidCreateEvent =
            runningAtInvocation &&
            result?.ok !== false &&
            result?.summary?.status === 'active' &&
            typeof result.summary.id === 'string' &&
            result.summary.id.length > 0 &&
            result.startedScheduler !== true;
        if (hasValidCreateEvent) {
            dispatchPendingGoalEvent(
                taskId,
                'create',
                command.objective,
                result.summary.id,
                createEvent?.revision ?? result.summary.revision
            );
        }
        if (createdTask) {
            ctx.globalControlAPI?.openTask?.(taskId);
        }
        return SLASH_CLEAR_INPUT;
    } catch (error: any) {
        await showGoalInfo(t('goal.renderer.action_failed', { message: error?.message || String(error) }));
        return SLASH_PRESERVE_INPUT;
    }
}

// ---- 命令定义 ----

function builtinSlashCommands(): SlashCommandDef[] {
    return [
        {
            name: 'new',
            description: t('renderer.slash.new'),
            icon: 'fa-plus',
            iconBg: CMD_COLORS.bg,
            iconColor: CMD_COLORS.text
        },
        {
            name: 'help',
            description: t('renderer.slash.help'),
            icon: 'fa-circle-question',
            iconBg: CMD_COLORS.bg,
            iconColor: CMD_COLORS.text
        },
        {
            name: 'goal',
            description: t('goal.description'),
            icon: 'fa-bullseye',
            iconBg: CMD_COLORS.bg,
            iconColor: CMD_COLORS.text,
            acceptsArgs: true
        },
        {
            name: 'exit',
            description: t('renderer.slash.exit'),
            icon: 'fa-right-from-bracket',
            iconBg: CMD_DANGER_COLORS.bg,
            iconColor: CMD_DANGER_COLORS.text,
            danger: true
        },
        {
            name: 'quit',
            description: t('renderer.slash.exit'),
            icon: 'fa-right-from-bracket',
            iconBg: CMD_DANGER_COLORS.bg,
            iconColor: CMD_DANGER_COLORS.text,
            danger: true
        },
        {
            name: 'cancel',
            description: t('renderer.slash.cancel'),
            icon: 'fa-ban',
            iconBg: CMD_COLORS.bg,
            iconColor: CMD_COLORS.text
        },
        {
            name: 'fork',
            description: t('renderer.slash.fork'),
            icon: 'fa-code-fork',
            iconBg: CMD_COLORS.bg,
            iconColor: CMD_COLORS.text
        },
        {
            name: 'compact',
            description: t('renderer.slash.compact'),
            icon: 'fa-compress',
            iconBg: CMD_COLORS.bg,
            iconColor: CMD_COLORS.text
        },
        {
            name: 'stop',
            description: t('renderer.slash.stop'),
            icon: 'fa-stop',
            iconBg: CMD_DANGER_COLORS.bg,
            iconColor: CMD_DANGER_COLORS.text,
            danger: true
        },
        {
            name: 'config',
            description: t('renderer.slash.config'),
            icon: 'fa-gear',
            iconBg: CMD_COLORS.bg,
            iconColor: CMD_COLORS.text
        }
    ];
}

let pluginSlashCommands: SlashCommandDef[] = [];

export function setPluginSlashCommands(commands: readonly PluginSlashCommandSummary[]): void {
    pluginSlashCommands = commands.map((command) => ({
        name: command.name,
        description: command.description,
        acceptsArgs: command.acceptsArgs,
        icon: 'fa-solid fa-puzzle-piece',
        iconBg: CMD_COLORS.bg,
        iconColor: CMD_COLORS.text
    }));
}

export async function refreshPluginSlashCommands(): Promise<void> {
    const api = (window as any).applicationRegistryAPI;
    if (!api?.callMainWorld) {
        setPluginSlashCommands([]);
        return;
    }
    try {
        await api.ensureFullyLoaded?.();
        const commands = (await api.callMainWorld('pluginmgr', 'listCommandsForUI')) as PluginSlashCommandSummary[];
        setPluginSlashCommands(commands);
    } catch (error) {
        setPluginSlashCommands([]);
        console.warn('Failed to load plugin slash commands:', error);
    }
}

/**
 * 获取所有 GUI slash command 的定义列表
 */
export function getSlashCommands(): SlashCommandDef[] {
    return [...builtinSlashCommands(), ...pluginSlashCommands];
}

/**
 * 根据用户输入的前缀过滤匹配的命令
 */
export function filterSlashCommands(prefix: string): SlashCommandDef[] {
    const commands = getSlashCommands();
    if (!prefix) return commands;
    const lower = prefix.toLowerCase();
    return commands.filter((cmd) => cmd.name.toLowerCase().startsWith(lower));
}

async function executePluginSlashCommand(
    command: SlashCommandDef,
    ctx: SlashCommandContext,
    args: string
): Promise<SlashCommandExecutionResult> {
    try {
        const outcome = await (window as any).applicationRegistryAPI.callMainWorld(
            'pluginmgr',
            'runCommandForUI',
            command.name,
            args,
            ctx.currentTaskId
        );
        if (outcome.status === 'invalid_arguments') {
            showCommandResultDialog({
                commandName: command.name,
                title: t('renderer.pluginCommand.invalidArguments'),
                output: `${outcome.message}\n\n${outcome.usage}`,
                variant: 'error'
            });
            return SLASH_PRESERVE_INPUT;
        }
        if (outcome.status === 'help') {
            showCommandResultDialog({
                commandName: command.name,
                title: t('renderer.pluginCommand.help'),
                output: outcome.text,
                variant: 'info'
            });
            return SLASH_CLEAR_INPUT;
        }
        const result = outcome.result;
        if (typeof result === 'string') {
            showCommandResultDialog({
                commandName: command.name,
                output: result,
                variant: 'success'
            });
        } else if (result) {
            showCommandResultDialog({
                commandName: command.name,
                title: result.title,
                output: result.output,
                variant: 'success'
            });
        }
        return SLASH_CLEAR_INPUT;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        showCommandResultDialog({
            commandName: command.name,
            title: t('renderer.pluginCommand.failed'),
            output: message,
            variant: 'error'
        });
        return SLASH_PRESERVE_INPUT;
    }
}

/**
 * 执行指定的 slash command
 */
export async function executeSlashCommand(
    name: string,
    ctx: SlashCommandContext,
    args = ''
): Promise<SlashCommandExecutionResult> {
    const pluginCommand = pluginSlashCommands.find((command) => command.name.toLowerCase() === name.toLowerCase());
    if (pluginCommand) return executePluginSlashCommand(pluginCommand, ctx, args);

    switch (name) {
        case 'new':
            ctx.globalControlAPI?.openHomePage();
            break;

        case 'help': {
            // 先打开浏览器应用，然后导航到帮助页面
            ctx.globalControlAPI?.openApplication('browser');
            let navigated = false;
            const doNavigate = () => {
                if (navigated) return;
                const browserWidget = document.querySelector('#nonAppSlot > browser-entry-widget');
                if (browserWidget && typeof (browserWidget as any).navigateTo === 'function') {
                    (browserWidget as any).navigateTo(
                        'https://opendesk.matrix.openharmony.cn/docs/quickstart/desktop/'
                    );
                    navigated = true;
                }
            };
            // 延迟导航以确保浏览器 app 已挂载；两次尝试中任意一次成功即停止
            setTimeout(doNavigate, 300);
            setTimeout(doNavigate, 800);
            break;
        }

        case 'goal': {
            return executeGoalCommand(ctx, args);
        }

        case 'exit':
        case 'quit': {
            const confirmed = await showConfirmModal({
                icon: 'fa-right-from-bracket',
                iconBg: '#FEF2F2',
                iconColor: '#DC2626',
                title: t('renderer.slash.exit'),
                message: t('renderer.slash.quitConfirm'),
                confirmText: t('renderer.slash.quit'),
                cancelText: escapeModalText(t('common.cancel')) || undefined,
                danger: true
            });
            if (confirmed) {
                // 使用 app:quit IPC 完全退出应用，而非仅关闭窗口
                if ((window as any).windowControlAPI?.quitApp) {
                    (window as any).windowControlAPI.quitApp();
                } else {
                    window.close();
                }
            }
            break;
        }

        case 'cancel':
            if (ctx.clearMessageQueue) {
                ctx.clearMessageQueue();
            }
            break;

        case 'fork': {
            if (!ctx.currentTaskId || !ctx.taskManagerAPI) break;
            try {
                const forkedTaskId = await ctx.taskManagerAPI.forkTask(ctx.currentTaskId);
                ctx.globalControlAPI?.openTask(forkedTaskId);
            } catch (err) {
                console.error('Failed to fork task:', err);
            }
            break;
        }

        case 'compact': {
            if (!ctx.currentTaskId || !ctx.taskManagerAPI?.compactTask) {
                window.notificationAPI?.sendNotification?.('warning', 'compact', t('compact.no.task'), '');
                break;
            }
            try {
                window.notificationAPI?.sendNotification?.('info', 'compact', t('compact.starting'), '');
                const result = await ctx.taskManagerAPI.compactTask(ctx.currentTaskId);
                if (result?.compacted) {
                    window.notificationAPI?.sendNotification?.('info', 'compact', t('compact.success'), '');
                } else {
                    window.notificationAPI?.sendNotification?.('warning', 'compact', t('compact.noop'), '');
                }
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                console.error('Failed to compact task:', err);
                window.notificationAPI?.sendNotification?.('error', 'compact', t('compact.fail.detail'), msg);
            }
            break;
        }

        case 'stop':
            if (ctx.stopCallback) {
                ctx.stopCallback();
            }
            break;

        case 'config':
            ctx.globalControlAPI?.openSettingEditor();
            break;

        default:
            console.warn(`Unknown slash command: /${name}`);
    }
    return SLASH_CLEAR_INPUT;
}
