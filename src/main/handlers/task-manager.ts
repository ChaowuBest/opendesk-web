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

import { busyTaskRoots, isTaskTreeBusy, normalizeWorkspace, taskParentMap } from '../../common/utils/taskRoot.js';
import path from 'node:path';
import { getFeatureManager } from '../../common/features/manager.js';
import { toErrorMessage } from '../../common/utils/error.js';
import { t } from '../../locale/index.js';
import { getPlatform } from '../../platforms/base.js';
import type { ChannelEvent, ChannelHandler, ServerChannel } from '../../utils/channel.js';
import { getAttachmentFileSupport } from '../aikernel/attachment-support.js';
import { MEMORY_REVIEW_TASK_NAME } from '../aikernel/memory/review.js';
import { readTaskSessionMemoryForDisplay } from '../aikernel/compaction/session-memory-compact.js';
import { buildTaskContextDiagnostics } from '../aikernel/context/task-diagnostics.js';
import type { PermissionPromptProvider } from '../aikernel/security/permission.js';
import { GlobalState } from '../aikernel/states/global.js';
import type { TaskState } from '../aikernel/states/tasks.js';
import { retryTaskIndexOperation } from '../aikernel/task/index-lock.js';
import { releaseTaskMemory } from '../aikernel/task/memory.js';
import { readExternalizedImageFile } from '../aikernel/task/image-externalization.js';
import { updateTaskWorkspace } from '../aikernel/task/mode.js';
import { resolveTaskModelContextSize, setTaskModel } from '../aikernel/task/model.js';
import { getTaskTodosForDisplay } from '../aikernel/todos/task-todos.js';
import { listExecutionNodes } from '../applications/devicemgr/execution.js';
import { applyTaskExecutionNode } from '../applications/devicemgr/task-execution.js';
import { ApplicationRegistry } from '../applications/registry.js';
import { createGuiGoalOperations } from '../applications/task-gui/goals.js';
import {
    continueGuiTaskFromMessage,
    createGuiTask,
    submitGuiTaskMessage
} from '../applications/task-gui/operations.js';
import { generateTaskHtml } from '../utils/export.js';
import { logger } from '../utils/logger.js';
import { getTaskDirectory } from '../utils/setting.js';

type ChannelInvokeHandler = (event: ChannelEvent, ...args: any[]) => unknown | Promise<unknown>;

function publishTaskTodosCleared(taskIds: Iterable<string>): void {
    const seen = new Set(taskIds);
    for (const taskId of seen) {
        ApplicationRegistry.dispatchEvent('todomgr', 'taskTodosUpdated', { taskId, todos: [] });
    }
}

function legacyFavoritesOrigin(frameUrl: string | undefined): string | undefined {
    if (!frameUrl || !URL.canParse(frameUrl)) return undefined;
    const url = new URL(frameUrl);
    if (url.protocol === 'file:') return 'file:';
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin;
    return undefined;
}

export interface TaskManagerHandlerOptions {
    getCurrentModeId: () => string | null;
    getPermissionPromptProvider: () => PermissionPromptProvider;
    sessionMemoryRenderCache?: Map<string, { content: string; rendered: string }>;
    resolveLegacyFavoritesOrigin?: (event: ChannelEvent) => string | undefined;
    renewTaskViewHeartbeat?: (task: TaskState, event: ChannelEvent, subscriptionId: string) => boolean;
}

export function registerTaskManagerHandlers(
    channel: ServerChannel,
    handlerOptions: TaskManagerHandlerOptions
): () => void {
    const globalState = GlobalState.getInstance();
    const guiGoalOperations = createGuiGoalOperations(globalState.taskManagerState);

    // session memory 渲染缓存：内容未变化时直接复用上次 rendered，
    // 省去周期性轮询的重复 parse 开销。任务删除时一并清理，避免条目长期驻留。
    const sessionMemoryRenderCache =
        handlerOptions.sessionMemoryRenderCache ?? new Map<string, { content: string; rendered: string }>();
    const stopTaskMemorySweep = globalState.taskManagerState.startTaskMemorySweep((taskId) => {
        sessionMemoryRenderCache.delete(taskId);
    });

    const registeredChannels: string[] = [];
    const register = (name: string, handler: ChannelInvokeHandler) => {
        channel.handle(name, handler as ChannelHandler);
        registeredChannels.push(name);
    };

    register('taskManager:listFrontendTailCardSections', async (_event, taskId: unknown) => {
        if (typeof taskId !== 'string') {
            return { status: 'error', message: 'taskId must be a string' };
        }
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        return { status: 'ok', data: task.listFrontendTailCardSections() };
    });

    register(
        'taskManager:setFrontendTailCardSection',
        async (_event, taskId: unknown, id: unknown, content: unknown) => {
            if (typeof taskId !== 'string') {
                return { status: 'error', message: 'taskId must be a string' };
            }
            if (typeof id !== 'string') {
                return { status: 'error', message: 'id must be a string' };
            }
            if (typeof content !== 'string') {
                return { status: 'error', message: 'content must be a string' };
            }
            if (id === '') {
                return { status: 'error', message: 'id must not be empty' };
            }
            if (content === '') {
                return { status: 'error', message: 'content must not be empty' };
            }
            const task = await globalState.taskManagerState.getTaskAsync(taskId);
            if (task === undefined) {
                return { status: 'error', message: `task ${taskId} not found` };
            }
            task.setFrontendTailCardSection(id, content);
            return { status: 'ok' };
        }
    );

    register('taskManager:removeFrontendTailCardSection', async (_event, taskId: unknown, id: unknown) => {
        if (typeof taskId !== 'string') {
            return { status: 'error', message: 'taskId must be a string' };
        }
        if (typeof id !== 'string') {
            return { status: 'error', message: 'id must be a string' };
        }
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        task.removeFrontendTailCardSection(id);
        return { status: 'ok' };
    });

    register('taskManager:createTask', async (_event, rawOptions) => {
        return createGuiTask(globalState.taskManagerState, rawOptions, {
            defaultExecutionNodeId: globalState.getDefaultExecutionNodeId(),
            permissionPromptFactory: () => handlerOptions.getPermissionPromptProvider(),
            createInteractionToolset: (task) => getPlatform().createInteractionToolset(task)
        });
    });

    register('taskManager:triggerTaskReview', async (_event, taskId: string) => {
        try {
            if (getFeatureManager().isFeatureDisabled('memory')) {
                return { status: 'error', message: t('feature.memory.disabled') };
            }
            const task = await globalState.taskManagerState.getTaskAsync(taskId);
            if (!task) {
                return { status: 'error', message: `task ${taskId} not found` };
            }
            task.cancelPendingTaskReview();
            await task.withTaskMemoryRetained(() =>
                task.hooks.noticeOnTaskReview({ task, startMessageIndex: 0, force: true })
            );
            return { status: 'ok' };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });
    register('taskManager:removeTask', async (_event, taskId, includeRemovedIds = false, expectedArchived) => {
        const manager = globalState.taskManagerState;
        const remove = () => retryTaskIndexOperation(() => manager.removeTask(taskId));
        const guarded = expectedArchived !== undefined;
        if (guarded && typeof expectedArchived !== 'boolean') {
            return { status: 'error', message: 'invalid archive scope' };
        }
        const removedTaskIds = guarded
            ? await manager.taskView.removeIfEligible(
                  taskId,
                  expectedArchived,
                  () => taskParentMap(manager.tasks),
                  remove
              )
            : await remove();
        if (guarded && !removedTaskIds.length) return { status: 'ok', data: [] };
        if (removedTaskIds.length === 0) {
            return { status: 'error', message: `task ${taskId} not found` };
        }

        for (const removedId of removedTaskIds) {
            sessionMemoryRenderCache.delete(removedId);
        }
        publishTaskTodosCleared(removedTaskIds);
        return { status: 'ok', data: includeRemovedIds ? removedTaskIds : taskId };
    });
    /**
     * 前台关闭/驱逐任务视图时，回收该任务在 main 进程中的重量级内存
     * （chat_context、扩展快照等），使其回到懒加载壳状态，下次打开时重新加载。
     * 暂时无法卸载时由任务管理器安排重试。
     */
    register('taskManager:releaseTaskMemory', (_event, taskId) => {
        return releaseTaskMemory(taskId, globalState.taskManagerState);
    });
    register('taskManager:forkTask', async (_event, taskId, upToMessageId?: string) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        const forkedTask = task.fork(upToMessageId);
        return { status: 'ok', data: forkedTask.task_id };
    });
    register('taskManager:compactTask', async (_event, taskId) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        try {
            const compacted = await task.manualCompact();
            task._dirty = true;
            globalState.taskManagerState.save();
            return { status: 'ok', data: { compacted } };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            logger.error(`Compact failed for task ${taskId}: ${msg}`);
            return { status: 'error', message: msg };
        }
    });
    register('taskManager:renameTask', async (_event, taskId, newName) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        // 旧记忆任务依赖固定标题识别，改名时与新标题一同保存来源。
        if (task.internal && !task.origin && task.task_name === MEMORY_REVIEW_TASK_NAME)
            task.origin = { type: 'automation' };
        task.rename(newName);
        return { status: 'ok' };
    });
    register('taskManager:updateTaskWorkspace', async (_event, taskId, newWorkspace) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        try {
            await updateTaskWorkspace(task, newWorkspace, {
                currentModeId: handlerOptions.getCurrentModeId(),
                permissionPromptFactory: () => handlerOptions.getPermissionPromptProvider()
            });
            return { status: 'ok' };
        } catch (err: any) {
            logger.error(`Failed to update task workspace: ${err?.message ?? err}`);
            return { status: 'error', message: err?.message ?? String(err) };
        }
    });
    register('taskManager:clearAllTasks', async () => {
        const removedTaskIds = await retryTaskIndexOperation(() => globalState.taskManagerState.clearOrdinaryTasks());
        sessionMemoryRenderCache.clear();
        publishTaskTodosCleared(removedTaskIds);
        return { status: 'ok' };
    });
    register('taskManager:getTaskInfo', async (_event, taskId) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        const taskJsonPath = path.join(getTaskDirectory(), `${taskId}.json`);
        return {
            status: 'ok',
            data: {
                task_id: task.task_id,
                task_name: task.task_name,
                task_status: task.task_status,
                task_json_path: taskJsonPath,
                model: task.model,
                parent_id: task.parent_id,
                // 导出 header 需要的元数据：任务起止时间与累计 token 消耗
                started_at: task.started_at,
                created_at: task.created_at,
                finished_at: task.finished_at,
                total_elapsed_ms: task.total_elapsed_ms,
                usage_summary: task.usage_summary
            }
        };
    });
    register('taskManager:getFullTask', async (event, taskId, subscriptionId: unknown) => {
        const result = await globalState.taskManagerState.loadTaskAsync(taskId);
        const task = result.task;
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        if (result.corrupted) {
            globalState.taskManagerState.removeCorruptedTaskEntry(taskId);
            return { status: 'error', code: 'TASK_CORRUPTED', message: t('task.corrupted.detail', { taskId }) };
        }

        if (typeof subscriptionId === 'string') handlerOptions.renewTaskViewHeartbeat?.(task, event, subscriptionId);
        // 任务模式由懒加载 harness 初始化器按「任务自身记录的模式 → 工作空间默认模式 → 进程当前模式」
        // 解析（见 TaskManagerState.setupLazyHarnessInit），加载时不再强制切到工作空间默认模式，
        // 否则会覆盖任务级模式记忆。
        return task.withTaskMemoryRetained(async () => {
            await globalState.taskManagerState.refreshLazyTaskSystemPrompt(task);
            task.ensureValidModelOrFallback();
            await task.ensureToolsResolved();
            await task.render();
            return { status: 'ok', data: task.toRenderJSON() };
        });
    });
    register('taskManager:getContextDiagnostics', async (_event, taskId) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        try {
            // 复用 TUI /context 命令同款诊断管线，只读不写回任务状态
            const data = await task.withTaskMemoryRetained(() => buildTaskContextDiagnostics(task));
            return { status: 'ok', data };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            logger.error(`Context diagnostics failed for task ${taskId}: ${msg}`);
            return { status: 'error', message: msg };
        }
    });
    register('taskManager:getTaskTodos', async (_event, taskId) => {
        try {
            const todos = getTaskTodosForDisplay(taskId);
            return { status: 'ok', data: todos };
        } catch (err) {
            return { status: 'error', message: toErrorMessage(err) };
        }
    });
    register('taskManager:getGoalStatus', async (_event, taskId) => {
        return guiGoalOperations.getGoalStatus(taskId);
    });
    register('taskManager:createGoal', async (_event, taskId, objective) => {
        return guiGoalOperations.createGoal(taskId, objective);
    });
    register('taskManager:editGoal', async (_event, taskId, objective, options) => {
        return guiGoalOperations.editGoal(taskId, objective, options);
    });
    register('taskManager:addGoalSupplement', async (_event, taskId, details) => {
        return guiGoalOperations.addGoalSupplement(taskId, details);
    });
    register('taskManager:pauseGoal', async (_event, taskId) => {
        return guiGoalOperations.pauseGoal(taskId);
    });
    register('taskManager:resumeGoal', async (_event, taskId) => {
        return guiGoalOperations.resumeGoal(taskId);
    });
    register('taskManager:clearGoal', async (_event, taskId) => {
        return guiGoalOperations.clearGoal(taskId);
    });

    register('taskManager:getTaskList', (_event) => {
        return { status: 'ok', data: globalState.taskManagerState.getTaskList() };
    });
    register('taskManager:setSystemPrompt', async (_event, taskId, prompt) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        task.agentId = undefined;
        task.setSystemPrompt(prompt);
    });
    async function setTaskExecutionNode(taskId: string, nodeId?: string | null) {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        const result = await applyTaskExecutionNode(task, nodeId);
        if (result.status !== 'ok') return result;
        return result;
    }
    register('node:listExecutionNodes', async () => {
        return { status: 'ok', data: listExecutionNodes() };
    });
    register('node:setTaskExecutionNode', async (_event, taskId, nodeId) => {
        return await setTaskExecutionNode(taskId, nodeId);
    });
    register('node:setDefaultExecutionNode', async (_event, nodeId: string | null, label?: string) => {
        globalState.setDefaultExecutionNode(nodeId ?? '', label ?? '');
        return { status: 'ok' };
    });
    register('node:getDefaultExecutionNode', async () => {
        return {
            status: 'ok',
            data: {
                nodeId: globalState.getDefaultExecutionNodeId(),
                label: globalState.getDefaultExecutionNodeLabel()
            }
        };
    });
    register('taskManager:getAttachmentFileSupport', () => {
        return { status: 'ok', data: getAttachmentFileSupport() };
    });
    register('taskManager:steerMessage', async (_event, taskId, details) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (!task) return { status: 'error', code: 'not_found', messageKey: 'chat.steer.notFound' };
        if (
            typeof details?.message !== 'string' ||
            typeof details?.inputId !== 'string' ||
            typeof details?.expectedTurnId !== 'string'
        ) {
            return { status: 'error', code: 'invalid_input', messageKey: 'chat.steer.invalid' };
        }
        return task.steerUserMessage(details.message, {
            inputId: details.inputId,
            expectedTurnId: details.expectedTurnId,
            ...(Array.isArray(details.attachedImages) ? { imageDataUris: details.attachedImages } : {}),
            ...(Array.isArray(details.attachedFilePaths) ? { attachedFilePaths: details.attachedFilePaths } : {})
        });
    });
    register('taskManager:removeReturnedInput', async (_event, taskId, inputId) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (!task || typeof inputId !== 'string') return { status: 'error', message: t('chat.steer.invalid') };
        if (!task.removeReturnedUserInput(inputId)) return { status: 'error', message: t('chat.steer.invalid') };
        return { status: 'ok' };
    });
    register('taskManager:removePendingUserInput', async (_event, taskId, inputId) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (!task || typeof inputId !== 'string') return { status: 'error', message: t('chat.steer.invalid') };
        // 已注入消费或不存在时返回 error，renderer 据此放弃本地乐观更新
        if (!task.removePendingUserInput(inputId)) return { status: 'error', message: t('chat.steer.invalid') };
        return { status: 'ok' };
    });
    register('taskManager:movePendingUserInputToFront', async (_event, taskId, inputId) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (!task || typeof inputId !== 'string') return { status: 'error', message: t('chat.steer.invalid') };
        task.movePendingUserInputToFront(inputId);
        return { status: 'ok' };
    });
    register('taskManager:submitMessage', async (_event, taskId, details) => {
        return submitGuiTaskMessage(globalState.taskManagerState, taskId, details);
    });
    register('taskManager:continueFromMessage', async (_event, taskId, messageId) => {
        return continueGuiTaskFromMessage(globalState.taskManagerState, taskId, messageId);
    });
    register('taskManager:rewindToUserMessage', async (_event, taskId, messageId, options) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        try {
            const result = await task.withTaskMemoryRetained(() =>
                task.rewindToUserMessage(messageId, {
                    resubmit: options?.resubmit === true,
                    source: options?.source,
                    overrideMessageText: options?.overrideMessageText
                })
            );
            return { status: 'ok', data: result };
        } catch (err: any) {
            return { status: 'error', message: err?.message || String(err) };
        }
    });
    register('taskManager:setTaskModel', async (_event, taskId, modelAlias, reasoningEffort) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        return setTaskModel(task, modelAlias, reasoningEffort);
    });
    register('taskManager:stopTask', async (_event, taskId) => {
        return guiGoalOperations.stopTask(taskId);
    });
    register('taskManager:interruptForNewMessage', async (_event, taskId) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        // 必须等移交后台完成再返回：GUI 紧接着就会提交新消息，
        // 上下文里此刻必须是"命令仍在后台运行"，而不是"任务已停止"
        try {
            await task.interruptForNewMessage();
        } catch (error) {
            // 中断流程出错不能连累用户的新消息：GUI 收到 reject 会直接放弃提交，
            // 用户刚输入的内容就只能留在队列里等下一次机会
            logger.error(`taskManager:interruptForNewMessage failed for task ${taskId}: ${String(error)}`);
        }
        return { status: 'ok' };
    });
    register('taskManager:skipRetryDelay', async (_event, taskId) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        task.skipRetryDelay();
        return { status: 'ok' };
    });
    // session memory 渲染缓存
    register('taskManager:getSessionMemory', async (_event, taskId) => {
        try {
            return { status: 'ok', data: await readTaskSessionMemoryForDisplay(taskId, sessionMemoryRenderCache) };
        } catch {
            return { status: 'ok', data: null };
        } finally {
            // The disk read may finish after the view's task has been swapped out or deleted.
            if (!globalState.taskManagerState.peekTask(taskId)?._fullyLoaded) sessionMemoryRenderCache.delete(taskId);
        }
    });
    register('taskManager:getTaskChanges', async (_event, taskId) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        try {
            const changes = task.getTaskChanges();
            return { status: 'ok', data: changes };
        } catch (err: any) {
            return { status: 'error', message: err?.message || String(err) };
        }
    });
    register('taskManager:getModelContextSize', async (_event, modelAlias) => {
        return { status: 'ok', data: await resolveTaskModelContextSize(modelAlias) };
    });

    register('taskManager:exportTaskToHtml', async (_event, taskId) => {
        const task = await globalState.taskManagerState.getTaskAsync(taskId);
        if (task === undefined) {
            return { status: 'error', message: `task ${taskId} not found` };
        }
        try {
            // 直接生成 HTML 内容，不写入文件。
            const htmlContent = await task.withTaskMemoryRetained(() => generateTaskHtml(task));
            return { status: 'ok', data: htmlContent };
        } catch (error: any) {
            logger.error('exporting task failed', error);
            return { status: 'error', message: error.message };
        }
    });

    // 读取外置的工具结果原图（issue #341）：恢复任务时内存里只有缩略图，
    // 点击查看大图等显式消费场景才通过本通道从磁盘按需加载
    register('taskManager:readExternalizedImage', async (_event, taskId, relativePath) => {
        if (typeof taskId !== 'string' || taskId.length === 0 || typeof relativePath !== 'string') {
            return { status: 'error', message: 'invalid externalized image request' };
        }
        try {
            return { status: 'ok', data: await readExternalizedImageFile(taskId, relativePath) };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });

    const resolveOrigin =
        handlerOptions.resolveLegacyFavoritesOrigin ??
        ((event: ChannelEvent) => legacyFavoritesOrigin(event.senderFrameUrl));
    const unsubscribeMembership = globalState.taskManagerState.taskView.onMembershipChanged(() => {
        const view = globalState.taskManagerState.taskView;
        channel.broadcast('taskManager:membershipChanged', {
            favorited_tasks: view.favoritedTasks,
            archived_tasks: view.archivedTasks
        });
    });
    const getTaskView = (origin: string | undefined) => {
        const taskView = globalState.taskManagerState.taskView;
        if (!taskView.isAvailable) return { status: 'error', message: 'task view unavailable' };
        return {
            status: 'ok',
            data: {
                favorited_tasks: taskView.favoritedTasks,
                legacy_favorites_migrated: origin !== undefined && taskView.hasMigratedLegacyFavorites(origin),
                // 侧栏工作空间视图里被用户收起的分组；缺省表示没有记录，侧栏默认只展开第一个
                collapsed_workspace_groups: taskView.collapsedWorkspaceGroups,
                // 时间视图里"置顶"分组是否收起（今天/更早不落盘）
                collapsed_pinned: taskView.collapsedPinned,
                // 用户归档的根任务 id；缺省等价于空列表
                archived_tasks: taskView.archivedTasks,
                // 上次选的分组口径：缺省表示没有记录，侧栏按历史默认（按时间）启动
                default_view: taskView.defaultView
            }
        };
    };

    /** 从主进程读取置顶列表及当前来源的迁移状态。 */
    register('taskManager:getTaskView', (event) => {
        return getTaskView(resolveOrigin(event));
    });

    /** 保存侧栏分组的折叠状态：工作空间分组收起集合 + 置顶分组是否收起。 */
    register('taskManager:saveCollapsedGroups', async (_event, state) => {
        const workspaceGroups = state?.collapsed_workspace_groups;
        if (typeof state?.collapsed_pinned !== 'boolean') {
            return { status: 'error', message: 'invalid collapsed groups' };
        }
        // 缺省表示还没有工作空间折叠记录，落盘时保持字段缺失
        if (workspaceGroups !== undefined && !Array.isArray(workspaceGroups)) {
            return { status: 'error', message: 'invalid collapsed groups' };
        }
        // 非字符串、重复项和空串由 TaskView 统一清洗，这里只挡掉结构不合法
        const saved = await globalState.taskManagerState.taskView.saveCollapsedGroups({
            collapsedWorkspaceGroups: workspaceGroups,
            collapsedPinned: state.collapsed_pinned
        });
        return saved ? { status: 'ok' } : { status: 'error', message: 'failed to save collapsed groups' };
    });

    /** 保存侧栏的分组口径（按工作空间 / 按时间）。 */
    register('taskManager:saveDefaultView', async (_event, view) => {
        if (view !== 'time' && view !== 'workspace') {
            return { status: 'error', message: 'invalid default view' };
        }
        const saved = await globalState.taskManagerState.taskView.saveDefaultView(view);
        return saved ? { status: 'ok' } : { status: 'error', message: 'failed to save default view' };
    });

    /** 切换置顶或归档状态，返回两份完整列表，避免渲染进程自行推导。 */
    // 在写队列中读取完整任务树，排队期间任务可能被删除或新增运行中的子任务。
    const changeMembership = async (group: 'pinned' | 'archived', taskId: unknown, desired: unknown) => {
        if (typeof taskId !== 'string' || !taskId) {
            return { status: 'error', message: 'invalid task id' };
        }
        if (desired !== undefined && typeof desired !== 'boolean') {
            return { status: 'error', message: 'invalid task group state' };
        }
        const manager = globalState.taskManagerState;
        const view = manager.taskView;
        const parents = () => taskParentMap(manager.tasks);
        const result =
            group === 'pinned'
                ? await view.toggleFavorite(taskId, parents, desired)
                : await view.toggleArchived(
                      taskId,
                      parents,
                      desired,
                      (root, map) => !isTaskTreeBusy(root, manager.tasks, map)
                  );
        if (result === undefined) {
            return {
                status: 'error',
                message: group === 'pinned' ? 'failed to update favorite task' : 'failed to update archived task'
            };
        }
        return {
            status: 'ok',
            data: { favorited_tasks: view.favoritedTasks, archived_tasks: view.archivedTasks }
        };
    };
    register('taskManager:toggleFavoriteTask', (_event, taskId, desired) =>
        changeMembership('pinned', taskId, desired)
    );
    register('taskManager:toggleArchiveTask', (_event, taskId, desired) =>
        changeMembership('archived', taskId, desired)
    );

    register('taskManager:archiveWorkspaceTasks', async (_event, workspace, ids) => {
        if (typeof workspace !== 'string' || !Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) {
            return { status: 'error', message: 'invalid workspace archive request' };
        }
        const manager = globalState.taskManagerState;
        const view = manager.taskView;
        const selected = new Set(ids);
        const target = normalizeWorkspace(workspace);
        const saved = await view.archiveUnpinnedTasks(() => {
            const busy = busyTaskRoots(manager.tasks);
            return manager.tasks
                .filter(
                    (task) =>
                        selected.has(task.task_id) &&
                        !task.parent_id &&
                        !task.internal &&
                        task.origin?.type !== 'automation' &&
                        normalizeWorkspace(task.workspace) === target &&
                        !busy.has(task.task_id)
                )
                .map((task) => task.task_id);
        });
        if (!saved) return { status: 'error', message: 'failed to archive workspace tasks' };
        return { status: 'ok', data: { favorited_tasks: view.favoritedTasks, archived_tasks: view.archivedTasks } };
    });

    /**
     * 旧版本把置顶存在渲染进程 localStorage（键 od_favorited_tasks）里，
     * 主进程按发送窗口的 origin 记录迁移。只有该来源确认落盘后，渲染进程才清除旧键。
     */
    register('taskManager:migrateLegacyFavorites', async (event, legacyTaskIds) => {
        const origin = resolveOrigin(event);
        if (!origin) return { status: 'error', message: 'invalid legacy favorites origin' };
        const ids = Array.isArray(legacyTaskIds)
            ? legacyTaskIds.filter((id): id is string => typeof id === 'string')
            : [];
        const taskView = globalState.taskManagerState.taskView;
        const parentById = taskParentMap(globalState.taskManagerState.tasks);
        await taskView.migrateLegacyFavorites(origin, ids, parentById);
        return getTaskView(origin);
    });

    return () => {
        unsubscribeMembership();
        stopTaskMemorySweep();
        for (const name of registeredChannels) {
            channel.removeHandler(name);
        }
    };
}
