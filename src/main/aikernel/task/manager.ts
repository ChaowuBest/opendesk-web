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

import { ordinaryTasks } from '../../../common/automation.js';
import fs from 'fs';
import path from 'path';
import { t } from '../../../locale/index.js';
import { logger } from '../../utils/logger.js';
import { parseJsonChunkedAsync } from '../../utils/json-chunked-parse.js';
import { Setting, getTaskArtifactDirectory, getTaskDirectory } from '../../utils/setting.js';
import { type ToolsetProvider, EmptyToolsetProvider } from '../tool.js';
import { deleteTaskTodos } from '../todos/task-todos.js';
import {
    createModePermissionEnforcer,
    createTaskArtifactPermissionRules,
    HarnessContext
} from '../security/harness.js';
import {
    createReadableDirectoryRules,
    GlobPermissionEnforcer,
    ReadableDirectoryRegistry
} from '../security/enforcer.js';
import type { PermissionEnforcer, PermissionPromptProvider } from '../security/permission.js';
import { getPlatform } from '../../../platforms/base.js';
import { AgentRegistry } from '../agents/registry.js';
import type { AgentDecl, ModeDecl } from '../agents/common.js';
import type { TaskOrigin } from '../types/participant.js';
import type { ReasoningEffort } from '../types/reasoning.js';
import {
    TaskState,
    removeTaskArtifacts,
    removeTaskJsonUnderIndexLock,
    TASK_VIEW_HEARTBEAT_TIMEOUT_MS
} from '../states/tasks.js';
import { TaskTransferError, type TaskTransferStage } from '../../utils/task-transfer-error.js';
import { atomicWriteFileSync } from '../../utils/temp.js';
import { atomicWriteJsonFile, atomicWriteJsonFileSync, writeJsonChunksToFile } from '../../utils/json-stream-write.js';
import { deserializeTaskFromIndex, indexEntryHasMetadata, normalizeTaskIndexEntry } from './serializer.js';
import { TaskView } from './view.js';
import { BrowserManager } from '../../../common/embedBrowserUse/main.js';
import { isTaskIndexLocked, retryTaskIndexOperation, withTaskIndexLock, withTaskIndexLockAsync } from './index-lock.js';
import {
    clearTaskDeletionMarker,
    getCachedTaskDeletionMarkers,
    isTaskDeletionMarked,
    readTaskDeletionMarkers,
    refreshTaskDeletionMarkers
} from './deletion-marker.js';
import {
    guiTaskDraftMarker,
    hasSharedWaitingTaskInput,
    listGuiTaskDraftFiles,
    reconcileGuiTaskDraftMarkers,
    removeExpiredWaitingTaskViews,
    setWaitingTaskMarker
} from './waiting-task-protection.js';

const BACKGROUND_TASK_RELEASE_MS = 10 * 60_000;
const BACKGROUND_TASK_SWEEP_MS = 60_000;
const TASK_MEMORY_SWEEP_MS = 10 * 60_000;
const TASK_INDEX_SNAPSHOT_ATTEMPTS = 3;
const TASK_DELETION_MARKER_POLL_MS = 2000;

type PendingTaskMemoryRelease =
    { source: 'background'; trackedAt: number; observedFinishedAt?: number } | { source: 'view' };

type TaskIndexEntry = ReturnType<TaskState['toIndexJSON']>;
type TaskIndexRow = TaskIndexEntry | Pick<TaskIndexEntry, 'task_id'>;
type CreateTaskOptions = { internal?: boolean; taskName?: string; background?: boolean };
type TaskListWriteOptions = { excludedTaskIds?: ReadonlySet<string> };
type TaskFileIndexSnapshot = { revision: string; entry: TaskIndexEntry };
type TaskDirectoryScan = { manager: TaskManagerState; revisions: Map<string, string> };

class TaskIndexChangedError extends Error {}

function readIndexEntries(json: string): Map<string, Record<string, unknown>> | undefined {
    const entries: unknown = JSON.parse(json);
    if (!Array.isArray(entries)) return undefined;
    return new Map(
        entries.filter((entry) => typeof entry?.task_id === 'string').map((entry) => [entry.task_id, entry])
    );
}

function handleIndexReadError(error: unknown): undefined {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
}

function taskJsonFiles(names: string[]): Set<string> {
    return new Set(names.filter((name) => name !== 'task_list.json' && name.endsWith('.json')));
}

function sameNames(first: ReadonlySet<string>, second: ReadonlySet<string>): boolean {
    return first.size === second.size && [...first].every((name) => second.has(name));
}

function taskFileRevision(file: string): string | undefined {
    const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
    if (!stat) return undefined;
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

function listTaskFiles(directory: string, deletedIds: ReadonlySet<string>): string[] {
    return fs
        .readdirSync(directory)
        .filter((file) => file !== 'task_list.json' && file.endsWith('.json') && !deletedIds.has(file.slice(0, -5)));
}

function isTransientIndexRenameError(error: unknown): boolean {
    const fileError = error as NodeJS.ErrnoException;
    return fileError?.syscall === 'rename' && ['EPERM', 'EACCES', 'EBUSY'].includes(fileError.code ?? '');
}

/**
 * 判断任务文件是否是「空等待任务」（无消息、无待处理输入的 waiting 任务）。
 *
 * 异步读盘 + 分片解析：这个判定发生在内存清理定时器里，同步解析几十 MB 的任务文件
 * 会直接卡住主线程。返回 true 表示可删（文件不存在也算可删，与旧实现一致）。
 */
async function isEmptyWaitingTaskFile(file: string): Promise<boolean> {
    try {
        const task = (await parseJsonChunkedAsync(await fs.promises.readFile(file, 'utf8'))) as {
            task_status?: unknown;
            idle_prune_allowed?: unknown;
            chat_context?: { messages?: unknown };
            pending_user_inputs?: unknown[];
            returned_user_inputs?: unknown[];
        } | null;
        return (
            task?.task_status === 'waiting' &&
            task.idle_prune_allowed === true &&
            Array.isArray(task.chat_context?.messages) &&
            task.chat_context.messages.length === 0 &&
            !task.pending_user_inputs?.length &&
            !task.returned_user_inputs?.length
        );
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
        throw error;
    }
}

export class BaseTaskManagerUpdateSubscriber {
    subscription_id: string = crypto.randomUUID();

    isAvailable() {
        return true;
    }

    send(_taskList: object[]): void {
        throw new Error('send not implemented');
    }
}

export class TaskManagerState {
    tasks: TaskState[] = [];
    subscribers: BaseTaskManagerUpdateSubscriber[] = [];
    private readonly _backgroundTasks = new WeakSet<TaskState>();
    private readonly _pendingTaskMemoryReleases = new Map<TaskState, PendingTaskMemoryRelease>();
    private _backgroundTaskSweepTimer?: ReturnType<typeof setInterval>;
    private _onTaskMemoryReleased?: (taskId: string) => void;
    private _isTaskActiveInHost?: (taskId: string) => boolean;
    /** 任务模式变化监听器：核心层不持有 ServerChannel，由宿主（handlers）订阅后转发到渲染端。 */
    private readonly _taskModeChangedListeners = new Set<(taskId: string, modeId: string) => void>();
    /**
     * 任务列表的视图偏好（目前是置顶任务、工作空间分组折叠状态），与任务自身数据分开持久化到 task_view.json。
     * 每个进程通过自己的 manager 读取同一配置目录的偏好，只有 GUI 会写入。
     */
    readonly taskView = new TaskView();
    toolsetProvider: ToolsetProvider = new EmptyToolsetProvider();
    private _sharedHarnessBaseEnforcers: Set<GlobPermissionEnforcer> = new Set();
    private _activeSharedHarnessBaseEnforcers: Set<GlobPermissionEnforcer> = new Set();
    private _disposeReadableDirectoryListener?: () => void;
    private _updateLazyHarnessMode?: (mode: ModeDecl) => void;
    private _lazyHarnessPromptModes: WeakMap<TaskState, ModeDecl> = new WeakMap();
    /**
     * Harness 延迟初始化回调，由宿主环境（Electron main / CLI）设置。
     * 当 getTaskLoadResult() 发现 task.harnessContext.workspace 为空时调用，
     * 避免启动时为所有 task 创建 GlobPermissionEnforcer（每个 ~70KB picomatch 编译开销）。
     */
    private _harnessInitializer?: (task: TaskState) => void;

    /**
     * 设置 harness 延迟初始化回调。
     * 宿主环境应在启动流程中（创建共享 enforcer 之后）调用此方法。
     */
    setHarnessInitializer(fn: (task: TaskState) => void): void {
        this._harnessInitializer = fn;
    }

    /**
     * 释放 lazy harness 使用的全局目录监听。
     * 仅应在 TaskManagerState 不再使用时调用。
     */
    disposeLazyHarnessInit(): void {
        this._disposeReadableDirectoryListener?.();
        this._disposeReadableDirectoryListener = undefined;
        this._sharedHarnessBaseEnforcers.clear();
        this._activeSharedHarnessBaseEnforcers.clear();
        this._harnessInitializer = undefined;
        this._updateLazyHarnessMode = undefined;
        this._lazyHarnessPromptModes = new WeakMap();
    }

    /**
     * 更新尚未初始化任务应使用的 mode。
     */
    updateLazyHarnessMode(mode: ModeDecl): void {
        this._updateLazyHarnessMode?.(mode);
    }

    /**
     * 为刚完成 lazy harness 初始化的任务刷新与该 mode 对应的 system prompt。
     * 生成失败时保留待刷新标记，允许后续入口重试。
     */
    async refreshLazyTaskSystemPrompt(task: TaskState): Promise<boolean> {
        const mode = this._lazyHarnessPromptModes.get(task);
        if (!mode) return false;

        const systemPrompt = await task.buildSystemPrompt();
        if (this._lazyHarnessPromptModes.get(task) !== mode) {
            return false;
        }
        task.installBuiltSystemPrompt(systemPrompt);
        this._lazyHarnessPromptModes.delete(task);
        return true;
    }

    clearLazyTaskSystemPromptRefresh(task: TaskState): void {
        this._lazyHarnessPromptModes.delete(task);
    }

    /**
     * 释放既不属于当前 lazy cache、也不再被任务 overlay 继承的共享权限基座。
     */
    pruneLazyHarnessBaseEnforcers(): void {
        const taskPermissions = this.tasks
            .map((task) => task.harnessContext.permission)
            .filter((permission): permission is PermissionEnforcer => permission !== null);
        for (const enforcer of this._sharedHarnessBaseEnforcers) {
            if (this._activeSharedHarnessBaseEnforcers.has(enforcer)) {
                continue;
            }
            const isInherited = taskPermissions.some(
                (permission) =>
                    permission === enforcer ||
                    (permission instanceof GlobPermissionEnforcer && permission.inheritsFrom(enforcer))
            );
            if (!isInherited) {
                this._sharedHarnessBaseEnforcers.delete(enforcer);
            }
        }
    }

    /**
     * 为已从磁盘恢复的旧任务设置延迟 harness 初始化。
     * 按 workspace 去重创建共享的只读基础 GlobPermissionEnforcer，避免重复编译 picomatch 规则。
     * 每个 task 使用独立 overlay 保存 artifact 和用户授权等运行期规则。
     * 同时监听 ReadableDirectoryRegistry 变更，将后续注册的可读目录传播到所有基础 enforcer。
     *
     * @param mode 用于生成权限规则的 ModeDecl
     * @param defaultWorkspace 全局默认 workspace（当 task 未指定 workspace 时回退使用）
     * @param permissionPromptFactory 为每个 task 创建 PermissionPromptProvider 的工厂函数
     */
    async setupLazyHarnessInit(
        mode: ModeDecl,
        defaultWorkspace: string,
        permissionPromptFactory: () => PermissionPromptProvider
    ): Promise<void> {
        this._activeSharedHarnessBaseEnforcers.clear();
        this.pruneLazyHarnessBaseEnforcers();

        // 收集所有 unique workspace，为每个预热一个共享基础 GlobPermissionEnforcer
        const uniqueWorkspaces = new Set<string>();
        for (const task of this.tasks) {
            if (task.workspace) uniqueWorkspaces.add(task.workspace);
        }
        uniqueWorkspaces.add(defaultWorkspace);

        let currentMode = mode;
        const sharedBaseEnforcers = new Map<string, PermissionEnforcer>();
        this._updateLazyHarnessMode = (nextMode: ModeDecl) => {
            if (currentMode.id === nextMode.id) {
                currentMode = nextMode;
                return;
            }
            for (const enforcer of sharedBaseEnforcers.values()) {
                if (enforcer instanceof GlobPermissionEnforcer) {
                    this._activeSharedHarnessBaseEnforcers.delete(enforcer);
                }
            }
            currentMode = nextMode;
            sharedBaseEnforcers.clear();
            this.pruneLazyHarnessBaseEnforcers();
        };
        const readableRegistry = ReadableDirectoryRegistry.getInstance();
        const mainAgent = AgentRegistry.getMainAgent();
        const createSharedBaseEnforcer = (
            workspace: string,
            agentId: string,
            taskMode: ModeDecl
        ): PermissionEnforcer | undefined => {
            const cacheKey = `${agentId}\0${taskMode.id}\0${workspace}`;
            const existing = sharedBaseEnforcers.get(cacheKey);
            if (existing) return existing;
            try {
                const enforcer = createModePermissionEnforcer(workspace, taskMode, readableRegistry.getReadRules());
                sharedBaseEnforcers.set(cacheKey, enforcer);
                if (enforcer instanceof GlobPermissionEnforcer) {
                    this._sharedHarnessBaseEnforcers.add(enforcer);
                    this._activeSharedHarnessBaseEnforcers.add(enforcer);
                }
                return enforcer;
            } catch (err) {
                logger.warn(`Failed to create shared permission enforcer for workspace ${workspace}: ${err}`);
                return undefined;
            }
        };
        for (const workspace of uniqueWorkspaces) {
            createSharedBaseEnforcer(workspace, mainAgent.agentId, currentMode);
        }

        // 监听后续注册的可读目录，传播到当前 manager 创建过的所有共享基础 enforcer。
        // setupLazyHarnessInit() 重复调用时，旧任务仍继承旧基础 enforcer，因此监听器必须覆盖全部历史实例。
        // 规则生成必须与 register 侧同一口径（createReadableDirectoryRules），否则含 glob
        // 特殊字符的目录（如 `C++ (v2)`）两条 pattern 不一致，addRule 去重失效且监听器那条匹配不到。
        if (!this._disposeReadableDirectoryListener) {
            this._disposeReadableDirectoryListener = readableRegistry.onRegister((dirPath: string) => {
                for (const rule of createReadableDirectoryRules(dirPath)) {
                    for (const enforcer of this._sharedHarnessBaseEnforcers) {
                        enforcer
                            .addRule(rule)
                            .catch((err) =>
                                logger.warn(`Failed to propagate readable rule to shared enforcer: ${err}`)
                            );
                    }
                }
            });
        }

        // 设置延迟初始化回调
        this.setHarnessInitializer((task) => {
            if (task.harnessContext.workspace) return;
            const savedExecutionHost = task.harnessContext.executionHost;
            const taskWorkspace = task.getWorkspace() || defaultWorkspace;
            const taskAgent = task.getAgent();
            const recordedModeId = this.taskView.getWorkspaceDefaultMode(taskWorkspace);
            const recordedMode = recordedModeId
                ? mainAgent.supportedModes().find((candidate) => candidate.id === recordedModeId)
                : undefined;
            // 任务自身记录的模式优先：activeModeId 已随任务 JSON 落盘，重启后恢复任务级记忆。
            // 工作空间默认模式只对没有记录模式的老任务生效，最后才回落到进程当前模式。
            const savedMode = task.activeModeId
                ? mainAgent.supportedModes().find((candidate) => candidate.id === task.activeModeId)
                : undefined;
            const taskMode = taskAgent === mainAgent ? (savedMode ?? recordedMode ?? currentMode) : task.getAgentMode();
            const sharedBaseEnforcer = createSharedBaseEnforcer(taskWorkspace, taskAgent.agentId, taskMode);
            if (!sharedBaseEnforcer) {
                task.harnessContext.workspace = taskWorkspace;
                return;
            }
            task.harnessContext = new HarnessContext();
            task.harnessContext.workspace = taskWorkspace;
            task.harnessContext.permission =
                sharedBaseEnforcer instanceof GlobPermissionEnforcer
                    ? sharedBaseEnforcer.createOverlay(
                          createTaskArtifactPermissionRules(getTaskArtifactDirectory(task.task_id, false))
                      )
                    : sharedBaseEnforcer;
            task.harnessContext.executionHost = savedExecutionHost;
            task.harnessContext.permissionPrompt = permissionPromptFactory();
            task.activeModeId = taskMode.id;
            task.allowedTools = taskMode.allowedTools;
            task.disabledTools = taskMode.disabledTools;
            this._lazyHarnessPromptModes.set(task, taskMode);
        });
    }

    /**
     * Load the task manager state from the file system.
     * 懒加载策略：仅读取 task_list.json 索引（1 次 I/O），用其中的简化元数据创建
     * 轻量 TaskState。chat_context 等重字段延迟到 getTask() -> ensureLoaded() 时加载。
     * 旧格式索引条目（仅有 task_id）回退到全量加载。
     * @returns the task manager state, or null if the files does not exist
     */
    static load(): TaskManagerState | null {
        const loaded = TaskManagerState.loadTasks();
        const manager = loaded ?? new TaskManagerState();
        const hasView = manager.taskView.load();
        if (!loaded && !hasView) return null;
        if (manager.taskView.favoritedTasks.length || manager.taskView.archivedTasks.length) {
            // 启动时任务表完整，可以据此校正视图偏好：子任务收敛到根任务，移除已删除任务的置顶和归档记录。
            const parentById = new Map(manager.tasks.map((task) => [task.task_id, task.parent_id] as const));
            manager.taskView.reconcile(parentById);
        }
        return manager;
    }

    private static loadTasks(): TaskManagerState | null {
        const taskDirectory = getTaskDirectory();
        const taskListFile = path.join(taskDirectory, 'task_list.json');
        if (!fs.existsSync(taskListFile)) {
            logger.info('task_list.json not found, attempting to rebuild from task files...');
            return this.recoverTaskIndexOnLoad(taskDirectory, taskListFile);
        }

        const taskManagerState = new TaskManagerState();
        taskManagerState._taskDeletionMarkers = getCachedTaskDeletionMarkers(taskDirectory);
        let needsIndexUpgrade = false;
        const rejectedLegacyTaskIds = new Set<string>();
        let taskList: ReturnType<typeof readIndexEntries>;
        try {
            taskList = readIndexEntries(fs.readFileSync(taskListFile, 'utf8'));
        } catch (err) {
            logger.error(`failed to parse task_list.json: ${err}, falling back to directory scan...`);
            return this.recoverTaskIndexOnLoad(taskDirectory, taskListFile);
        }
        if (!taskList) {
            logger.warn('task_list.json is not an array, falling back to directory scan...');
            return this.recoverTaskIndexOnLoad(taskDirectory, taskListFile);
        }
        const deletedIds = readTaskDeletionMarkers(taskDirectory);
        for (const [taskId, entry] of taskList) {
            if (!taskId || deletedIds.has(taskId)) continue;
            const taskFilePath = path.join(taskDirectory, `${taskId}.json`);
            try {
                if (indexEntryHasMetadata(entry)) {
                    // 新格式索引：含简化元数据，创建懒加载 TaskState
                    const task = deserializeTaskFromIndex(entry, taskFilePath, taskManagerState);
                    taskManagerState._persistedTasks.add(task);
                    taskManagerState.tasks.push(task);
                } else {
                    // 旧格式索引：仅有 task_id，回退到全量加载。
                    const revision = taskFileRevision(taskFilePath);
                    const task = TaskState.load(taskFilePath, taskManagerState);
                    if (task.task_id !== taskId) {
                        rejectedLegacyTaskIds.add(taskId);
                        needsIndexUpgrade = true;
                        throw new Error(
                            `task ID mismatch while loading ${taskFilePath}: expected ${taskId}, got ${task.task_id}`
                        );
                    }
                    if (revision)
                        taskManagerState._taskFileIndexSnapshots.set(task, { revision, entry: task.toIndexJSON() });
                    taskManagerState._persistedTasks.add(task);
                    taskManagerState.tasks.push(task);
                    needsIndexUpgrade = true;
                }
            } catch (err) {
                logger.warn(`error loading task ${taskId}: ${err}`);
                continue;
            }
        }
        if (taskManagerState.tasks.length > 0) {
            if (needsIndexUpgrade) {
                try {
                    taskManagerState.saveTaskListSync({ excludedTaskIds: rejectedLegacyTaskIds });
                } catch (error) {
                    if (!isTaskIndexLocked(error)) throw error;
                }
            }
            return taskManagerState;
        }
        // task_list.json 有条目但所有任务文件都加载失败，尝试从目录恢复
        logger.warn('all tasks in task_list.json failed to load, falling back to directory scan...');
        return this.recoverTaskIndexOnLoad(taskDirectory, taskListFile);
    }

    private static recoverTaskIndexOnLoad(taskDirectory: string, taskListFile: string): TaskManagerState | null {
        return this.rebuildTaskIndex(taskDirectory, taskListFile, true);
    }

    /**
     * 从任务目录中扫描所有任务 JSON 文件，重建 task_list.json。
     * 用于 task_list.json 丢失后的自动恢复以及 /recover tasks 命令。
     * @returns 重建后的 TaskManagerState，若无有效任务文件则返回 null
     */
    static rebuildTaskListFromDirectory(options: { includeDeletionMarked?: boolean } = {}): TaskManagerState | null {
        const taskDirectory = getTaskDirectory();
        const taskListFile = path.join(taskDirectory, 'task_list.json');
        return this.rebuildTaskIndex(taskDirectory, taskListFile, false, options.includeDeletionMarked);
    }

    adoptRecoveredTasks(tasks: TaskState[]): void {
        const recovered = new Set(tasks);
        const replaced = this.tasks.filter((task) => !recovered.has(task));
        for (const task of replaced) {
            this._deletedTasks.add(task);
            this.cancelBackgroundTaskMemoryRelease(task);
            task.cancelPendingTaskReview();
        }
        // Stop the old runtime while its subtasks still resolve against the old task list.
        for (const task of replaced) {
            if (task.task_status === 'running') this.stopDiscardedTask(task);
        }
        this.tasks = tasks;
        for (const task of tasks) {
            task.task_manager_state = this;
            this._persistedTasks.add(task);
        }
        this.publishTaskListUpdate();
    }

    private static rebuildTaskIndex(
        taskDirectory: string,
        taskListFile: string,
        automatic: boolean,
        includeDeletionMarked = false
    ): TaskManagerState | null {
        for (let attempt = 0; attempt < TASK_INDEX_SNAPSHOT_ATTEMPTS; attempt++) {
            const deletedIds = readTaskDeletionMarkers(taskDirectory);
            const scan = this.scanTaskFiles(taskDirectory, includeDeletionMarked ? new Set() : deletedIds);
            if (!scan) return null;
            const { manager, revisions } = scan;
            const index = manager.tasks.map((task) => task.toIndexJSON());
            // Rebuild exclusively from validated task files, even if the old index has extra entries.
            const json = JSON.stringify(index, null, 4);
            try {
                const committed = withTaskIndexLock(taskListFile, () => {
                    const currentDeletedIds = readTaskDeletionMarkers(taskDirectory);
                    const files = listTaskFiles(taskDirectory, includeDeletionMarked ? new Set() : currentDeletedIds);
                    // A concurrent save may replace a file without changing the set of names.
                    if (
                        files.length !== revisions.size ||
                        !files.every((file) => {
                            const revision = taskFileRevision(path.join(taskDirectory, file));
                            const id = file.slice(0, -5);
                            return (
                                revision !== undefined &&
                                revision === revisions.get(file) &&
                                deletedIds.has(id) === currentDeletedIds.has(id)
                            );
                        })
                    ) {
                        return false;
                    }
                    atomicWriteFileSync(taskListFile, json);
                    if (includeDeletionMarked) {
                        for (const task of manager.tasks) {
                            if (deletedIds.has(task.task_id)) clearTaskDeletionMarker(taskDirectory, task.task_id);
                        }
                    }
                    return true;
                });
                if (committed) {
                    logger.info(`task list rebuilt: ${manager.tasks.length} task(s) recovered`);
                    return manager.tasks.length ? manager : null;
                }
            } catch (error) {
                if (!automatic || !isTaskIndexLocked(error)) throw error;
                return this.useTaskScanWhileIndexBusy(taskDirectory, scan, index);
            }
            if (automatic && attempt === TASK_INDEX_SNAPSHOT_ATTEMPTS - 1) {
                return this.useTaskScanWhileIndexBusy(taskDirectory, scan, index);
            }
        }
        throw new Error(t('recover.task.failed.concurrentWrite'));
    }

    private static useTaskScanWhileIndexBusy(
        taskDirectory: string,
        { manager, revisions }: TaskDirectoryScan,
        index: TaskIndexEntry[]
    ): TaskManagerState | null {
        const deletedIds = readTaskDeletionMarkers(taskDirectory);
        manager.tasks = manager.tasks.filter((task, i) => {
            const file = `${task.task_id}.json`;
            const revision = revisions.get(file);
            if (deletedIds.has(task.task_id) || !revision || !fs.existsSync(path.join(taskDirectory, file)))
                return false;
            manager._taskFileIndexSnapshots.set(task, { revision, entry: index[i] });
            return true;
        });
        if (!manager.tasks.length) return null;
        manager.save();
        return manager;
    }

    private static scanTaskFiles(taskDirectory: string, deletedIds: ReadonlySet<string>): TaskDirectoryScan | null {
        const manager = new TaskManagerState();
        manager._taskDeletionMarkers = getCachedTaskDeletionMarkers(taskDirectory);
        const revisions = new Map<string, string>();
        let files: string[];
        try {
            files = listTaskFiles(taskDirectory, deletedIds);
        } catch {
            return null;
        }

        for (const file of files) {
            const expectedTaskId = path.basename(file, '.json');
            const filePath = path.join(taskDirectory, file);
            try {
                const revision = taskFileRevision(filePath);
                if (!revision) continue;
                revisions.set(file, revision);
                const task = TaskState.load(filePath, manager);
                if (task.task_id !== expectedTaskId) {
                    throw new Error(
                        `task ID mismatch while recovering ${filePath}: expected ${expectedTaskId}, got ${task.task_id}`
                    );
                }
                task._dirty = false;
                manager._persistedTasks.add(task);
                manager.tasks.push(task);
                logger.info(`recovered task: ${task.task_id} (${task.task_name ?? 'unnamed'})`);
            } catch (err) {
                logger.warn(`skipping unrecoverable task file ${file}: ${err}`);
                continue;
            }
        }

        manager.tasks.sort((a, b) => {
            const aTime = (a.updated_at ?? a.started_at)?.getTime() ?? 0;
            const bTime = (b.updated_at ?? b.started_at)?.getTime() ?? 0;
            return aTime - bTime;
        });

        return { manager, revisions };
    }

    private _saveTimer?: ReturnType<typeof setTimeout>;
    private readonly _pendingWrites = new Set<Promise<void>>();
    private readonly _taskFileWrites = new Map<string, Promise<void>>();
    private readonly _pendingTaskIndexes = new Set<string>();
    private _taskFileIndexSnapshots = new WeakMap<TaskState, TaskFileIndexSnapshot>();
    private _taskFileIndexVersion = 0;
    private readonly _persistedTasks = new WeakSet<TaskState>();
    private readonly _locallyCreatedTasks = new WeakSet<TaskState>();
    private readonly _deletedTasks = new WeakSet<TaskState>();
    private readonly _pendingCorruptedRemovals = new WeakSet<TaskState>();
    private _taskDeletionMarkers?: ReadonlySet<string>;
    private _savePendingAfterTimer: boolean = false;
    private static SAVE_THROTTLE_MS = 2000;

    /**
     * Schedule an async throttled write of all tasks to disk.
     * Multiple calls within the throttle window are coalesced into a single write
     * of the latest state snapshot, keeping the event loop free for UI rendering.
     *
     * 如果在 timer 等待期间再次调用 save()，会标记 _savePendingAfterTimer，
     * 确保 timer 触发写入后再安排一次写入以捕获最新状态。
     */
    save(): void {
        if (this._saveTimer) {
            this._savePendingAfterTimer = true;
            return;
        }
        // 调度时快照任务目录：2s 等待窗口内目录可能被切换（如测试环境的
        // setCustomOpendeskDirectory 重置），触发时再解析会把脏任务写进
        // 切换后的目录。生产环境目录恒定，该快照不改变行为。
        // 目录解析失败时保持旧有语义：不在调度路径上向 persistLater()
        // 调用方抛错，推迟到触发时由 _writeAll 解析并经 .catch 记录。
        let targetDirectory: string | undefined;
        try {
            targetDirectory = getTaskDirectory();
            this._taskDeletionMarkers = getCachedTaskDeletionMarkers(targetDirectory);
        } catch (err) {
            logger.warn(`failed to resolve task directory while scheduling save: ${err}`);
        }
        this._saveTimer = setTimeout(() => {
            this._saveTimer = undefined;
            const hadPending = this._savePendingAfterTimer;
            this._savePendingAfterTimer = false;
            this.trackPendingWrite(
                this._writeAll(targetDirectory)
                    .catch((err) => {
                        if (isTaskIndexLocked(err) || err instanceof TaskIndexChangedError) {
                            this._savePendingAfterTimer = true;
                        }
                        logger.error(`async save failed: ${err}`);
                    })
                    .finally(() => {
                        if (hadPending || this._savePendingAfterTimer) {
                            this._savePendingAfterTimer = false;
                            this.save();
                        }
                    })
            );
        }, TaskManagerState.SAVE_THROTTLE_MS);
    }

    private trackPendingWrite(write: Promise<void>): Promise<void> {
        this._pendingWrites.add(write);
        const finished = () => {
            this._pendingWrites.delete(write);
        };
        void write.then(finished, finished);
        return write;
    }

    private async waitForPendingWrites(reportFailure: boolean): Promise<void> {
        let failure: PromiseRejectedResult | undefined;
        while (this._pendingWrites.size) {
            const results = await Promise.allSettled(this._pendingWrites);
            failure ??= results.find((result) => result.status === 'rejected');
        }
        if (reportFailure && failure) throw failure.reason;
    }

    private async _writeAll(scheduledTaskDirectory?: string): Promise<void> {
        // 未传入调度时快照的目录（如 flushAllPendingSaves 直接落盘）时按当前目录解析
        const taskDirectory = scheduledTaskDirectory ?? getTaskDirectory();
        const taskListFile = path.join(taskDirectory, 'task_list.json');

        // 只写入在本进程中被修改过的任务文件，防止多进程互相覆盖。
        // 跳过未完全加载的懒加载任务：其 chat_context 为空，写入会覆盖磁盘上的真实数据。
        // 逐个任务串行获取快照；无关任务仍可并行落盘。
        const dirtyTasks = this.tasks.filter((t) => t._dirty && t._fullyLoaded);
        // 防御性检查：懒加载任务不应被标记为脏。如果出现，说明有代码路径
        // 绕过了 ensureLoaded() 保护直接修改了懒加载任务的状态。
        for (const task of this.tasks.filter((t) => t._dirty && !t._fullyLoaded)) {
            logger.warn(
                `lazy task ${task.task_id} is dirty — this indicates a code path that ` +
                    `modifies a lazy task without calling ensureLoaded() first. ` +
                    `Clearing dirty flag to prevent flushAllPendingSaves dead loop.`
            );
            task._dirty = false;
        }

        await Promise.all(dirtyTasks.map((task) => this._writeTaskFile(task, taskDirectory, taskListFile)));

        await this._writeTaskList(taskDirectory, taskListFile);
    }

    private async _writeTaskFile(task: TaskState, taskDirectory: string, taskListFile: string): Promise<void> {
        const taskFile = path.join(taskDirectory, `${task.task_id}.json`);
        let activeWrite = this._taskFileWrites.get(taskFile);
        if (activeWrite) {
            do {
                await activeWrite;
                activeWrite = this._taskFileWrites.get(taskFile);
            } while (activeWrite);
            if (!this.tasks.includes(task)) return;
        }
        if (!task._dirty || !task._fullyLoaded) return;

        // 获取最新快照前清标记。期间的 persistLater() 会重新标脏并进入后续写入。
        task._dirty = false;
        const write = task.withTaskMemoryRetained(async () => {
            try {
                // 流式序列化落盘（issue #341）：输出与 JSON.stringify(v, null, 4) 逐字节
                // 一致，但不再在内存里物化整个输出串，保存峰值只剩有界写批次
                const hasPersistableInput = task.hasPersistableTaskInput;
                const indexEntry = task.toIndexJSON();
                await atomicWriteJsonFile(taskFile, task.toJSON(), 4, (temporaryPath) =>
                    withTaskIndexLockAsync(taskListFile, () =>
                        this._commitTaskFile(task, taskFile, temporaryPath, indexEntry, hasPersistableInput)
                    )
                );
            } catch (error) {
                if (!this._deletedTasks.has(task)) {
                    task._dirty = true;
                    if (isTaskIndexLocked(error)) this.save();
                }
                logger.error(`failed to persist task ${task.task_id}: ${error}`);
            }
        });
        this._taskFileWrites.set(taskFile, write);
        try {
            await write;
        } finally {
            this._taskFileWrites.delete(taskFile);
        }
    }

    private async _writeTaskList(taskDirectory: string, taskListFile: string): Promise<void> {
        this._pendingTaskIndexes.add(taskDirectory);
        for (let attempt = 0; attempt < TASK_INDEX_SNAPSHOT_ATTEMPTS; attempt++) {
            const { revision, deletedIds } = await withTaskIndexLockAsync(taskListFile, () => ({
                revision: taskFileRevision(taskListFile),
                deletedIds: readTaskDeletionMarkers(taskDirectory)
            }));
            const [diskEntries, taskFiles] = await Promise.all([
                fs.promises.readFile(taskListFile, 'utf8').then(readIndexEntries).catch(handleIndexReadError),
                fs.promises.readdir(taskDirectory).then(taskJsonFiles)
            ]);
            const version = this._taskFileIndexVersion;
            const snapshotRevisions = new Map<string, string | undefined>();
            const mergedList = this._buildMergedTaskList(
                taskDirectory,
                diskEntries,
                taskFiles,
                deletedIds,
                {},
                snapshotRevisions
            );
            let committed = false;
            await atomicWriteJsonFile(taskListFile, mergedList, 4, (temporaryPath) =>
                withTaskIndexLockAsync(
                    taskListFile,
                    () => {
                        // A writer may commit task files before publishing its index. Check both sources.
                        if (
                            revision !== taskFileRevision(taskListFile) ||
                            version !== this._taskFileIndexVersion ||
                            !sameNames(deletedIds, readTaskDeletionMarkers(taskDirectory)) ||
                            !sameNames(taskFiles, taskJsonFiles(fs.readdirSync(taskDirectory))) ||
                            [...snapshotRevisions].some(([file, previous]) => taskFileRevision(file) !== previous)
                        ) {
                            return false;
                        }
                        fs.renameSync(temporaryPath, taskListFile);
                        this._finishTaskIndexWrite(taskDirectory);
                        committed = true;
                        return true;
                    },
                    isTransientIndexRenameError
                )
            );
            if (committed) return;
        }
        throw new TaskIndexChangedError('Task index changed while staging a replacement');
    }

    private _commitTaskFile(
        task: TaskState,
        taskFile: string,
        temporaryPath: string,
        indexEntry: TaskIndexEntry,
        hasPersistableInput: boolean
    ): boolean {
        // Once a task exists on disk, a missing file means another writer removed it.
        // Check and rename under the same lock used by deletion.
        if (!this.isTaskAvailable(task, taskFile)) {
            this._deletedTasks.add(task);
            task._dirty = false;
            return false;
        }
        fs.renameSync(temporaryPath, taskFile);
        this._persistedTasks.add(task);
        const revision = taskFileRevision(taskFile);
        if (revision) this._taskFileIndexSnapshots.set(task, { revision, entry: indexEntry });
        this._taskFileIndexVersion++;
        if (hasPersistableInput) {
            this._locallyCreatedTasks.delete(task);
            task.recordFirstInputPersisted();
        }
        return true;
    }

    isTaskAvailable(task: TaskState, taskFile = path.join(getTaskDirectory(), `${task.task_id}.json`)): boolean {
        return (
            !this._deletedTasks.has(task) &&
            !isTaskDeletionMarked(path.dirname(taskFile), task.task_id) &&
            (!this._persistedTasks.has(task) || fs.statSync(taskFile, { throwIfNoEntry: false }) !== undefined)
        );
    }

    /**
     * 构建合并后的任务列表：以内存任务为主，同时保留磁盘上由其他进程创建的任务条目。
     * 防止 CLI 和 GUI 同时运行时互相覆盖彼此的任务。
     */
    private _buildMergedTaskList(
        taskDirectory: string,
        diskIndex: ReadonlyMap<string, Record<string, unknown>> | undefined,
        taskFiles: ReadonlySet<string>,
        deletedIds: ReadonlySet<string>,
        { excludedTaskIds }: TaskListWriteOptions,
        snapshotRevisions?: Map<string, string | undefined>
    ): TaskIndexRow[] {
        const diskEntries = new Map(diskIndex);
        const mergedList: TaskIndexRow[] = [];
        for (const task of this.tasks) {
            const entry = diskEntries.get(task.task_id);
            diskEntries.delete(task.task_id);
            const file = `${task.task_id}.json`;
            if (deletedIds.has(task.task_id) || excludedTaskIds?.has(task.task_id) || !taskFiles.has(file)) continue;
            const snapshot = this._taskFileIndexSnapshots.get(task);
            const filePath = path.join(taskDirectory, file);
            const revision = snapshot && taskFileRevision(filePath);
            if (snapshot) snapshotRevisions?.set(filePath, revision);
            if (snapshot && snapshot.revision === revision) {
                mergedList.push(snapshot.entry);
            } else if (entry) {
                mergedList.push(normalizeTaskIndexEntry(entry));
            } else if (snapshot) {
                // The file changed before its new metadata reached the index. Load it on the next startup.
                mergedList.push({ task_id: task.task_id });
            } else if (!diskIndex || !this._persistedTasks.has(task)) {
                // A valid index can omit a task whose file was retained for manual recovery.
                mergedList.push(task.toIndexJSON());
            }
        }
        for (const [taskId, entry] of diskEntries) {
            if (deletedIds.has(taskId) || excludedTaskIds?.has(taskId)) continue;
            if (taskFiles.has(`${taskId}.json`)) {
                mergedList.push(normalizeTaskIndexEntry(entry));
            }
        }

        return mergedList;
    }

    /** Persist only task_list.json without treating any full task file as modified. */
    private saveTaskListSync(options: TaskListWriteOptions = {}): void {
        const taskDirectory = getTaskDirectory();
        const taskListFile = path.join(taskDirectory, 'task_list.json');
        withTaskIndexLock(taskListFile, () => this._commitTaskIndex(taskDirectory, taskListFile, options));
    }

    private _commitTaskIndex(taskDirectory: string, taskListFile: string, options: TaskListWriteOptions = {}): void {
        let diskEntries: ReturnType<typeof readIndexEntries>;
        try {
            diskEntries = readIndexEntries(fs.readFileSync(taskListFile, 'utf8'));
        } catch (error) {
            diskEntries = handleIndexReadError(error);
        }
        const deletedIds = readTaskDeletionMarkers(taskDirectory);
        const taskFiles = taskJsonFiles(fs.readdirSync(taskDirectory));
        const mergedList = this._buildMergedTaskList(taskDirectory, diskEntries, taskFiles, deletedIds, options);
        atomicWriteFileSync(taskListFile, JSON.stringify(mergedList, null, 4));
        this._finishTaskIndexWrite(taskDirectory);
    }

    private _finishTaskIndexWrite(taskDirectory: string): void {
        this._taskDeletionMarkers = getCachedTaskDeletionMarkers(taskDirectory);
        this._pendingTaskIndexes.delete(taskDirectory);
        this._taskFileIndexSnapshots = new WeakMap<TaskState, TaskFileIndexSnapshot>();
    }

    /**
     * Writes dirty tasks with no in-flight write and commits the index synchronously.
     * Callers that need all writes to finish must await flushAllPendingSaves().
     */
    saveSync(options: TaskListWriteOptions = {}): void {
        const taskDirectory = getTaskDirectory();
        const taskListFile = path.join(taskDirectory, 'task_list.json');
        try {
            this.saveDirtyTasksSync(taskDirectory, taskListFile);
            this.saveTaskListSync(options);
        } catch (error) {
            if (!isTaskIndexLocked(error) || options.excludedTaskIds?.size) throw error;
            this._pendingTaskIndexes.add(taskDirectory);
            this.save();
        }
    }

    private saveDirtyTasksSync(taskDirectory: string, taskListFile: string): void {
        // 只写入在本进程中被修改过的任务文件（跳过懒加载任务，防止空数据覆盖）
        const dirtyTasks = this.tasks.filter((t) => t._dirty && t._fullyLoaded);
        let deferred = false;
        for (const task of dirtyTasks) {
            const taskFile = path.join(taskDirectory, `${task.task_id}.json`);
            if (this._taskFileWrites.has(taskFile)) {
                // 正在提交的旧快照可能晚于同步写入完成。保留脏标记，交给串行写入接手。
                deferred = true;
                continue;
            }
            try {
                // 流式序列化落盘（issue #341）：saveSync 常见于退出/重建等大历史场景，
                // 同步全量 stringify 是崩溃主因之一，输出与原实现逐字节一致
                const hasPersistableInput = task.hasPersistableTaskInput;
                const indexEntry = task.toIndexJSON();
                atomicWriteJsonFileSync(taskFile, task.toJSON(), 4, (temporaryPath) =>
                    withTaskIndexLock(taskListFile, () =>
                        this._commitTaskFile(task, taskFile, temporaryPath, indexEntry, hasPersistableInput)
                    )
                );
                task._dirty = false;
            } catch (err) {
                // 写入失败保持 _dirty = true 以便后续重试
                if (isTaskIndexLocked(err)) {
                    deferred = true;
                    break;
                }
                logger.error(`failed to persist task ${task.task_id} synchronously: ${err}`);
            }
        }
        if (deferred) this.save();
        // 防御性检查：懒加载任务不应被标记为脏。如果出现，说明有代码路径
        // 绕过了 ensureLoaded() 保护直接修改了懒加载任务的状态。
        for (const task of this.tasks.filter((t) => t._dirty && !t._fullyLoaded)) {
            logger.warn(
                `lazy task ${task.task_id} is dirty during saveSync — this indicates a code path that ` +
                    `modifies a lazy task without calling ensureLoaded() first. ` +
                    `Clearing dirty flag.`
            );
            task._dirty = false;
        }
    }

    /**
     * Cancel pending throttling and wait for the remaining task writes.
     * Call before process exit to ensure no data is lost.
     *
     * 循环写入直到没有脏任务为止：如果在 _writeAll() 异步写入期间有新的
     * persistLater() 调用将 _dirty 重新设为 true，循环会捕获并再次写入。
     */
    async flushAllPendingSaves(): Promise<void> {
        await this.flushTaskWrites(false);
    }

    private async flushTaskWrites(reportPendingFailure: boolean): Promise<void> {
        // 取消当前节流定时器
        if (this._saveTimer) {
            clearTimeout(this._saveTimer);
            this._saveTimer = undefined;
        }
        this._savePendingAfterTimer = false;

        // 循环写入，直到没有脏任务或达到最大重试次数。
        // 防止在写入期间新产生的脏数据被遗漏。
        const MAX_FLUSH_RETRIES = 5;
        const taskDirectory = getTaskDirectory();
        let lockError: unknown;
        for (let attempt = 0; attempt < MAX_FLUSH_RETRIES; attempt++) {
            // 另一次 flush 可能已清除脏标记，同时还在写入。
            do {
                await this.waitForPendingWrites(reportPendingFailure);
            } while (this._pendingWrites.size);
            // 取消可能在等待期间被 save() 启动的新定时器
            if (this._saveTimer) {
                clearTimeout(this._saveTimer);
                this._saveTimer = undefined;
            }
            this._savePendingAfterTimer = false;

            if (!this._pendingTaskIndexes.has(taskDirectory) && !this.tasks.some((t) => t._dirty)) {
                return;
            }
            try {
                await this.trackPendingWrite(this._writeAll(taskDirectory));
            } catch (error) {
                if (!isTaskIndexLocked(error) && !(error instanceof TaskIndexChangedError)) throw error;
                lockError = error;
            }
        }
        const dirtyTasks = this.tasks.filter((task) => task._dirty).length;
        const pendingIndex = this._pendingTaskIndexes.has(taskDirectory);
        if (dirtyTasks || pendingIndex) {
            // The caller reports this diagnostic when shutdown could not finish persisting state.
            throw new Error(`Task saves did not finish (${dirtyTasks} dirty tasks, pending index: ${pendingIndex})`, {
                cause: lockError
            });
        }
    }

    /**
     * Get a simplified list of tasks. The renderer uses child task entries to
     * build nested sidebar groups, so this intentionally returns all tasks.
     * @returns {SimplifiedTaskSnapshot[]} the list of tasks
     */
    getTaskList() {
        return this.getListedTaskStates().map((task) => task.toSimplifiedJSON());
    }

    getListedTaskStates(): TaskState[] {
        return this.tasks.filter((task) => !this._taskDeletionMarkers?.has(task.task_id));
    }

    /**
     * 将任务移动到数组末尾，使其在列表中显示为最新（sidebar 以 reverse 顺序渲染）。
     */
    moveTaskToEnd(task: TaskState): void {
        const idx = this.tasks.indexOf(task);
        if (idx >= 0 && idx < this.tasks.length - 1) {
            this.tasks.splice(idx, 1);
            this.tasks.push(task);
        }
    }

    private async publishImportedTasks(tasks: TaskState[], directory: string, staging: string): Promise<void> {
        try {
            do {
                await this.flushTaskWrites(true);
            } while (this._pendingWrites.size || this.tasks.some((task) => task._dirty));
        } catch (error) {
            // No imported files have been promoted yet, so an index conflict here is safe to retry.
            throw new TaskTransferError(
                'writeFailed',
                error,
                'flushPending',
                undefined,
                isTransientIndexRenameError(error)
            );
        }

        const created: string[] = [];
        const indexPath = path.join(directory, 'task_list.json');
        let stage: TaskTransferStage = 'writeIndex';
        let filePath = indexPath;
        let rollbackComplete = true;
        try {
            await withTaskIndexLockAsync(indexPath, () => {
                try {
                    // An index rebuild must not commit a snapshot of a partially promoted batch.
                    stage = 'writeTask';
                    for (const task of tasks) {
                        const basename = `${task.task_id}.json`;
                        filePath = path.join(directory, basename);
                        const fd = fs.openSync(filePath, 'wx', 0o600);
                        created.push(filePath);
                        fs.closeSync(fd);
                        fs.renameSync(path.join(staging, basename), filePath);
                    }
                    this.tasks = this.tasks.concat(tasks);
                    stage = 'writeIndex';
                    filePath = indexPath;
                    this._commitTaskIndex(directory, indexPath);
                    for (const task of tasks) this._persistedTasks.add(task);
                } catch (error) {
                    if (stage === 'writeIndex') {
                        const batch = new Set(tasks);
                        this.tasks = this.tasks.filter((task) => !batch.has(task));
                    }
                    for (const file of created) {
                        try {
                            fs.unlinkSync(file);
                        } catch (cleanupError) {
                            rollbackComplete = false;
                            logger.error('Failed to clean up imported task', cleanupError);
                        }
                    }
                    throw error;
                }
            });
        } catch (error) {
            const retryable =
                rollbackComplete &&
                stage === 'writeIndex' &&
                (isTaskIndexLocked(error) || isTransientIndexRenameError(error));
            throw new TaskTransferError('writeFailed', error, stage, filePath, retryable);
        }
        // Persistence succeeded: a notification failure must not invite a duplicate import.
        try {
            this.publishTaskListUpdate();
        } catch (error) {
            logger.error('Failed to publish imported tasks after commit', error);
        }
    }

    /** Stage one task at a time, then publish the whole batch or roll it back. */
    async commitImportedTasks(imported: Iterable<TaskState> | AsyncIterable<TaskState>): Promise<void> {
        let directory: string;
        let staging: string;
        try {
            directory = getTaskDirectory();
            staging = await fs.promises.mkdtemp(path.join(directory, '.import-'));
        } catch (error) {
            throw new TaskTransferError('writeFailed', error, 'taskDirectory');
        }

        const tasks: TaskState[] = [];
        let stage: TaskTransferStage = 'serializeTask';
        let filePath: string | undefined;
        try {
            const ids = new Set(this.tasks.map((task) => task.task_id));
            for await (const task of imported) {
                if (!/^[a-zA-Z0-9_-]{1,128}$/.test(task.task_id) || ids.has(task.task_id)) {
                    throw new Error('duplicate import ID');
                }
                ids.add(task.task_id);
                const basename = `${task.task_id}.json`;
                filePath = path.join(directory, basename);
                const temporary = path.join(staging, basename);
                const indexEntry = task.toSimplifiedJSON();
                stage = 'writeTask';
                // 流式序列化写暂存（issue #341）：wx 互斥语义由直写路径保留，
                // 序列化与写盘融合后失败统一归入 writeTask 阶段
                await writeJsonChunksToFile(temporary, task.toJSON(), 4, { flag: 'wx', mode: 0o600 });
                tasks.push(deserializeTaskFromIndex(indexEntry, filePath, this));
            }
            await this.publishImportedTasks(tasks, directory, staging);
        } catch (error) {
            if (error instanceof TaskTransferError) throw error;
            throw new TaskTransferError('writeFailed', error, stage, filePath);
        } finally {
            await fs.promises.rm(staging, { recursive: true, force: true }).catch((error) => {
                logger.error('Failed to clean up staged task imports', error);
            });
        }
    }

    /** Create a task from user request. */
    createTask(model?: string, options: CreateTaskOptions = {}): TaskState {
        const task = new TaskState(this);
        this.publishNewTask(task, model, options);
        return task;
    }

    private publishNewTask(task: TaskState, model: string | undefined, options: CreateTaskOptions): void {
        this._locallyCreatedTasks.add(task);
        task.idlePruneAllowed = true;
        task.name_pending = options.taskName === undefined;
        if (model) {
            if (Setting.getInstance().getModelInstance(model, 'chat')) {
                task.model = model;
            } else {
                logger.warn(`task ${task.task_id} requested model "${model}" not found, using global default model`);
            }
        }
        if (options.taskName !== undefined) {
            task.task_name = options.taskName;
        }
        if (options.internal) {
            task.internal = true;
        }
        logger.info('task created', task.task_id);
        this.tasks.push(task);
        if (options.background) {
            this.scheduleBackgroundTaskMemoryRelease(task);
        }
        this.save();
        this.publishTaskListUpdate();
    }

    scheduleBackgroundTaskMemoryRelease(task: TaskState): void {
        this._backgroundTasks.add(task);
        if (!task.hasTaskViewSubscriber && !this._pendingTaskMemoryReleases.has(task)) {
            this.queueTaskMemoryRelease(task, { source: 'background', trackedAt: Date.now() });
        }
    }

    private markWaitingTaskInput(
        task: TaskState,
        marker: string,
        present: boolean,
        lock: typeof withTaskIndexLock
    ): (() => void) | undefined;
    private markWaitingTaskInput(
        task: TaskState,
        marker: string,
        present: boolean,
        lock: typeof withTaskIndexLockAsync,
        canMark?: () => boolean
    ): Promise<(() => void) | undefined>;
    private markWaitingTaskInput(
        task: TaskState,
        marker: string,
        present: boolean,
        lock: typeof withTaskIndexLock | typeof withTaskIndexLockAsync,
        canMark?: () => boolean
    ): (() => void) | undefined | Promise<(() => void) | undefined> {
        const directory = getTaskDirectory();
        const taskFile = path.join(directory, `${task.task_id}.json`);
        return lock(path.join(directory, 'task_list.json'), () => {
            if (!/^[a-zA-Z0-9_-]{1,128}$/.test(task.task_id)) return;
            if (canMark && !canMark()) return;
            if (present && !this.isTaskAvailable(task, taskFile)) return;
            return setWaitingTaskMarker(taskFile, marker, present);
        });
    }

    protectWaitingTaskInput(task: TaskState): () => void {
        let cancelled = false;
        let release: (() => void) | undefined;
        void Promise.resolve()
            .then(() => {
                if (cancelled) return;
                return this.markWaitingTaskInput(
                    task,
                    `work-${process.pid}-${crypto.randomUUID()}`,
                    true,
                    withTaskIndexLockAsync
                );
            })
            .then((protection) => {
                if (cancelled) protection?.();
                else release = protection;
            })
            .catch((error) => logger.warn(`Failed to protect waiting input for task ${task.task_id}: ${error}`));
        return () => {
            cancelled = true;
            release?.();
        };
    }

    protectWaitingTaskSubmission(task: TaskState): (() => void) | undefined | Promise<(() => void) | undefined> {
        const marker = `work-${process.pid}-${crypto.randomUUID()}`;
        try {
            return this.markWaitingTaskInput(task, marker, true, withTaskIndexLock);
        } catch (error) {
            if (!isTaskIndexLocked(error)) throw error;
            return this.markWaitingTaskInput(task, marker, true, withTaskIndexLockAsync);
        }
    }

    recordWaitingTaskView(task: TaskState, subscriptionId: string, isActive: () => boolean): void {
        if (/^[a-zA-Z0-9_-]{1,128}$/.test(subscriptionId)) {
            void this.markWaitingTaskInput(
                task,
                `view-${subscriptionId}`,
                true,
                withTaskIndexLockAsync,
                isActive
            ).catch((error) =>
                logger.warn(`Failed to renew waiting task view protection for ${task.task_id}: ${error}`)
            );
        }
    }

    releaseWaitingTaskView(task: TaskState, subscriptionId: string): void {
        if (/^[a-zA-Z0-9_-]{1,128}$/.test(subscriptionId)) {
            void this.markWaitingTaskInput(task, `view-${subscriptionId}`, false, withTaskIndexLockAsync).catch(
                (error) => logger.warn(`Failed to release waiting task view protection for ${task.task_id}: ${error}`)
            );
        }
    }

    async setTaskDraftPresence(
        taskId: string,
        present: boolean,
        scope: 'main' | 'application' = 'main'
    ): Promise<void> {
        const task = this.peekTask(taskId);
        if (!task) return;
        if (present && task.task_status !== 'waiting') return;
        await this.markWaitingTaskInput(task, guiTaskDraftMarker(scope), present, withTaskIndexLockAsync);
    }

    async reconcileTaskDrafts(taskIds: string[], scope: 'main' | 'application' = 'main'): Promise<void> {
        const directory = getTaskDirectory();
        const drafts = new Set(taskIds.filter((id) => /^[a-zA-Z0-9_-]{1,128}$/.test(id)));
        const marker = guiTaskDraftMarker(scope);
        const files = await listGuiTaskDraftFiles(directory, marker);
        await withTaskIndexLockAsync(path.join(directory, 'task_list.json'), () => {
            reconcileGuiTaskDraftMarkers(files, drafts, marker);
            for (const id of drafts) {
                if (
                    this.peekTask(id)?.task_status === 'waiting' &&
                    !isTaskDeletionMarked(directory, id) &&
                    fs.existsSync(path.join(directory, `${id}.json`))
                ) {
                    setWaitingTaskMarker(path.join(directory, `${id}.json`), marker, true);
                }
            }
        });
    }

    private queueTaskMemoryRelease(task: TaskState, release: PendingTaskMemoryRelease): void {
        this._pendingTaskMemoryReleases.set(task, release);
        this._backgroundTaskSweepTimer ??= setInterval(
            () => this.sweepBackgroundTaskMemory(),
            BACKGROUND_TASK_SWEEP_MS
        ).unref();
    }

    /** Stop tracking a task when its view takes over or the task is removed. */
    cancelBackgroundTaskMemoryRelease(task: TaskState): void {
        if (this._pendingTaskMemoryReleases.delete(task) && this._pendingTaskMemoryReleases.size === 0) {
            clearInterval(this._backgroundTaskSweepTimer);
            this._backgroundTaskSweepTimer = undefined;
        }
    }

    /** A released view can hand its cleanup back to the background sweep. */
    requestTaskMemoryRelease(task: TaskState): boolean {
        if (!task._fullyLoaded || task._corrupted) return false;
        let released = false;
        try {
            released = this.tryReleaseTaskMemory(task);
            return released;
        } finally {
            if (released) {
                this.cancelBackgroundTaskMemoryRelease(task);
            } else {
                this.queueTaskMemoryRelease(task, { source: 'view' });
            }
        }
    }

    private tryReleaseTaskMemory(task: TaskState): boolean {
        if (this.isTaskMemoryProtected(task)) return false;
        if (task.task_status !== 'stopped' && task.task_status !== 'failed') return false;
        // An async save clears _dirty before the file is committed. Wait for both conditions.
        if (task._dirty) {
            this.save();
            return false;
        }
        if (!task.unload()) return false;
        BrowserManager.removeController(task.task_id);
        this._onTaskMemoryReleased?.(task.task_id);
        return true;
    }

    private isTaskMemoryProtected(task: TaskState): boolean {
        return (
            task.isTaskMemoryRetained || task.hasPendingTaskReview || this._isTaskActiveInHost?.(task.task_id) === true
        );
    }

    /** Periodic fallback for tasks outside the view or background task lifecycle. */
    startTaskMemorySweep(onReleased?: (taskId: string) => void, isActive?: (taskId: string) => boolean): () => void {
        this._onTaskMemoryReleased = onReleased;
        this._isTaskActiveInHost = isActive;
        const directory = getTaskDirectory();
        this._taskDeletionMarkers = getCachedTaskDeletionMarkers(directory);
        let refreshing = false;
        let stopped = false;
        const markerPoll = setInterval(() => {
            if (refreshing) return;
            refreshing = true;
            void refreshTaskDeletionMarkers(directory)
                .then((changed) => {
                    if (changed && !stopped) this.publishTaskListUpdate();
                })
                .catch((error) => logger.warn(`Failed to refresh task deletion markers: ${error}`))
                .finally(() => {
                    refreshing = false;
                });
        }, TASK_DELETION_MARKER_POLL_MS).unref();
        const timer = setInterval(() => {
            const now = Date.now();
            const cutoff = now - TASK_VIEW_HEARTBEAT_TIMEOUT_MS;
            void removeExpiredWaitingTaskViews(directory, cutoff).catch((error) =>
                logger.warn(`Failed to remove expired task view protections: ${error}`)
            );
            const waitingTasks: TaskState[] = [];
            for (const task of this.tasks) {
                if (task._corrupted || this._pendingTaskMemoryReleases.has(task)) continue;
                if (!task._fullyLoaded && !(task.task_status === 'waiting' && task.idlePruneAllowed)) continue;
                if (task.lastTaskMemoryActivityAt > cutoff || (task.finished_at?.getTime() ?? 0) > cutoff) continue;
                if (task.subscribers.length > 0) task.retainAvailableTaskUpdateSubscribers('task memory sweep');
                if (task.task_status === 'waiting') waitingTasks.push(task);
                else this.releaseIdleTaskMemory(task);
            }
            this.scheduleIdleWaitingPrune(waitingTasks, now);
        }, TASK_MEMORY_SWEEP_MS).unref();
        return () => {
            stopped = true;
            clearInterval(markerPoll);
            clearInterval(timer);
            if (this._onTaskMemoryReleased === onReleased) this._onTaskMemoryReleased = undefined;
            if (this._isTaskActiveInHost === isActive) this._isTaskActiveInHost = undefined;
        };
    }

    private releaseIdleTaskMemory(task: TaskState): void {
        try {
            if (this.tryReleaseTaskMemory(task)) {
                this.cancelBackgroundTaskMemoryRelease(task);
            }
        } catch (error) {
            logger.warn(`Failed to unload task ${task.task_id}: ${error}`);
        }
    }

    private sweepBackgroundTaskMemory(): void {
        const now = Date.now();
        const waitingTasks: TaskState[] = [];
        for (const [task, release] of this._pendingTaskMemoryReleases) {
            if (!task._fullyLoaded || task._corrupted) {
                this.cancelBackgroundTaskMemoryRelease(task);
                continue;
            }
            if (task.task_status === 'waiting') {
                waitingTasks.push(task);
                continue;
            }
            if (release.source === 'background') {
                if (task.task_status !== 'stopped' && task.task_status !== 'failed') {
                    release.observedFinishedAt = undefined;
                    continue;
                }
                // Use the latest finish time, or the tracking time if saved history was loaded later.
                const finishedAt = task.finished_at?.getTime() ?? (release.observedFinishedAt ??= now);
                if (now - Math.max(release.trackedAt, finishedAt) < BACKGROUND_TASK_RELEASE_MS) continue;
            }
            this.releaseIdleTaskMemory(task);
        }
        this.scheduleIdleWaitingPrune(waitingTasks, now);
    }

    /**
     * 启动一次空等待任务清理。读盘是异步的，异常在这里统一收敛（定时器回调里没人接）。
     */
    private scheduleIdleWaitingPrune(tasks: TaskState[], now: number): void {
        void this.pruneIdleWaitingTasks(tasks, now).catch((error) => {
            logger.warn(`Failed to prune idle waiting tasks: ${error}`);
        });
    }

    /** 是否应跳过对该等待任务的空任务清理（活跃期未到、被保护、有子任务、已加载但非空）。 */
    private skipIdleWaitingPrune(task: TaskState, now: number, parents: ReadonlySet<string | null>): boolean {
        return (
            task.task_status !== 'waiting' ||
            now - task.lastTaskMemoryActivityAt < TASK_MEMORY_SWEEP_MS ||
            this.isTaskMemoryProtected(task) ||
            parents.has(task.task_id) ||
            (task._fullyLoaded && !task.isEmptyWaitingTask)
        );
    }

    private async pruneIdleWaitingTasks(tasks: TaskState[], now: number): Promise<void> {
        if (tasks.length === 0) return;
        const directory = getTaskDirectory();
        const indexPath = path.join(directory, 'task_list.json');
        const parents = new Set(this.tasks.map((task) => task.parent_id));
        const removedIds = new Set<string>();
        for (const task of tasks) {
            if (this.skipIdleWaitingPrune(task, now, parents)) continue;
            try {
                if (task.idlePruneAllowed && this._locallyCreatedTasks.has(task)) {
                    const file = path.join(directory, `${task.task_id}.json`);
                    const revision = taskFileRevision(file);
                    // Parse outside the lock, then check both the file revision and the latest protections.
                    if (
                        (await isEmptyWaitingTaskFile(file)) &&
                        // await 期间任务可能被重新打开/订阅/写入：内存态条件必须重新校验，
                        // 否则会把用户刚恢复的任务当成空任务删掉
                        !this.skipIdleWaitingPrune(task, now, parents) &&
                        !task._dirty &&
                        withTaskIndexLock(indexPath, () =>
                            removeTaskJsonUnderIndexLock(
                                directory,
                                task.task_id,
                                (currentFile) =>
                                    taskFileRevision(currentFile) === revision &&
                                    !hasSharedWaitingTaskInput(currentFile, TASK_VIEW_HEARTBEAT_TIMEOUT_MS)
                            )
                        )
                    ) {
                        removedIds.add(task.task_id);
                        logger.info(`Removed empty idle task ${task.task_id}`);
                    }
                }
                if (!removedIds.has(task.task_id) && !task._dirty && task.unload()) {
                    this.cancelBackgroundTaskMemoryRelease(task);
                    BrowserManager.removeController(task.task_id);
                    this._onTaskMemoryReleased?.(task.task_id);
                }
            } catch (error) {
                if (!isTaskIndexLocked(error)) logger.warn(`Failed to remove idle task ${task.task_id}: ${error}`);
            }
        }
        if (removedIds.size === 0) return;
        this.finishTaskRemoval(directory, removedIds);
        this.trackPendingWrite(
            this._writeTaskList(directory, indexPath).catch((error) => {
                logger.warn(`Failed to persist idle task removal: ${error}`);
                this.save();
            })
        );
        for (const taskId of removedIds) this._onTaskMemoryReleased?.(taskId);
    }

    /**
     * 为任务初始化 HarnessContext：根据 mode 创建权限引擎，设置 mode 相关属性，
     * 并调用 Platform.initPlatformHarness 注入平台特定提供者。
     */
    async initHarness(task: TaskState, workspace: string, mode: ModeDecl): Promise<void> {
        const previousExecutionHost = task.harnessContext.executionHost;
        try {
            task.harnessContext = await HarnessContext.createForMode(workspace, mode);
            task.harnessContext.executionHost = previousExecutionHost;
            task.workspace = workspace;
            task.activeModeId = mode.id;
            task.allowedTools = mode.allowedTools;
            task.disabledTools = mode.disabledTools;
            await task.harnessContext.grantTaskArtifactAccess(getTaskArtifactDirectory(task.task_id, false));
            await getPlatform().initPlatformHarness(task);
        } catch (err) {
            logger.warn(`Failed to init task harness, using empty context: ${err}`);
            task.harnessContext = HarnessContext.createEmpty();
            task.harnessContext.workspace = workspace;
            task.harnessContext.executionHost = previousExecutionHost;
            task.workspace = workspace;
        }
    }

    /**
     * 将 prompt 分发给指定 Agent 执行：创建任务、初始化 harness、提交消息。
     *
     * 注意：此入口提交消息时不带 `interactive` 标记，因此不会挂载交互工具集
     * （askUser / exitPlanMode）。仅适用于后台/自动化场景（如定时任务）；
     * 需要阻塞式用户交互的任务应通过 GUI/TUI 的 submitUserMessage 入口发起。
     *
     * @param agent Agent 声明，或供 AIKernel 内部使用的规范 agentId
     * @param modeName 使用的 Mode 名称，undefined 则使用 Agent 的默认 Mode
     * @param prompt 要提交的用户消息
     * @returns 创建好的 TaskState（已提交消息，任务开始执行）
     */
    async dispatchPromptToAgent(
        agent: AgentDecl | string,
        modeName: string | undefined,
        prompt: string,
        options?: {
            workspace?: string;
            origin?: TaskOrigin;
            model?: string;
            reasoningEffort?: ReasoningEffort;
            taskName?: string;
            beforePublish?: (task: TaskState) => Promise<void>;
        }
    ): Promise<TaskState> {
        let agentDecl: AgentDecl;
        if (typeof agent === 'string') {
            const registered = AgentRegistry.resolveAgentReference(agent);
            if (!registered) {
                throw new Error(`Agent "${agent}" not found in AgentRegistry`);
            }
            agentDecl = registered;
        } else {
            agentDecl = agent;
        }

        // 解析 Mode
        const modes = agentDecl.supportedModes();
        const activeMode = modes.find((mode) => mode.id === modeName) ?? agentDecl.getDefaultMode();

        // 获取 workspace
        const workspace = options?.workspace || getPlatform().getEffectiveWorkspace();

        // 首次发布就要有来源和运行归属，避免侧栏先把它当作普通对话。
        const task = new TaskState(this);
        task.origin = options?.origin;
        if (options?.beforePublish) await options.beforePublish(task);
        this.publishNewTask(task, options?.model, { taskName: options?.taskName, background: true });
        try {
            await this.initializeAgentTask(task, agentDecl, activeMode, workspace, prompt, options);
            return task;
        } catch (error) {
            if (task.task_status === 'waiting') task.stop('system');
            throw error;
        }
    }

    /** 把新建的后台任务配置到并提交首条消息；失败由调用方回收半成品任务。 */
    private async initializeAgentTask(
        task: TaskState,
        agentDecl: AgentDecl,
        activeMode: ModeDecl,
        workspace: string,
        prompt: string,
        options: Parameters<TaskManagerState['dispatchPromptToAgent']>[3]
    ): Promise<void> {
        if (options?.reasoningEffort !== undefined) {
            task.reasoningEffort = options.reasoningEffort;
        }
        task.agentId = agentDecl.agentId;

        // 先初始化 harness（设置 workspace、权限引擎等），
        // 这样 createSystemPrompt 中的 taskCtx.getWorkspace() 才能返回正确值
        await this.initHarness(task, workspace, activeMode);

        // initHarness 设置了 task.workspace，需要立即通知前端更新工具栏副标题，
        // 否则前端在 publishNewTask 发出的 taskListUpdate 中看到的是空 workspace，
        // 导致工具栏短暂显示全局工作区后才刷新为任务指定的工作区
        this.publishTaskListUpdate();

        // 使用最终可用工具集构建 system prompt，使工具携带的动态指令在首个 turn 前生效。
        const initialToolsets = await task.buildToolsets();
        await task.rebuildSystemPrompt(initialToolsets);

        // 触发 beforeTaskStart 钩子（在 system prompt 已设置但用户消息尚未提交时）
        await task.hooks.noticeBeforeTaskStart({ task });

        // 提交用户消息
        const submission = await task.submitUserMessage(prompt);
        if (submission.status === 'error') {
            if (options?.origin?.type === 'automation') throw new Error(t(submission.messageKey));
            if (task.task_status === 'waiting') task.stop('system');
        }
    }
    /**
     * Create a sub-task for tool isolation (新增方法)
     * @param {string} parentId
     * @returns {TaskState}
     */
    createSubTask(parentId: string) {
        const subTask = new TaskState(this, parentId);
        this.tasks.push(subTask);
        this.scheduleBackgroundTaskMemoryRelease(subTask);
        this.save();
        return subTask;
    }
    /**
     * Remove a task by its id (Recursive deletion)
     * @param {string} taskId
     */
    removeTask(taskId: string): string[] {
        const taskToRemove = this.tasks.find((task) => task.task_id === taskId);
        if (!taskToRemove) {
            logger.warn(`Task ${taskId} not found for deletion.`);
            return [];
        }

        return this.removeTaskTrees([taskToRemove]);
    }

    /** 多个根任务共享子树去重、索引锁和一次列表更新。 */
    removeTaskTrees(roots: readonly TaskState[]): string[] {
        const children = new Map<string, TaskState[]>();
        for (const task of this.tasks) {
            if (!task.parent_id) continue;
            const siblings = children.get(task.parent_id) ?? [];
            siblings.push(task);
            children.set(task.parent_id, siblings);
        }
        const subtree: TaskState[] = [];
        const visited = new Set<string>();
        const visit = (task: TaskState) => {
            if (visited.has(task.task_id)) return;
            visited.add(task.task_id);
            for (const child of children.get(task.task_id) ?? []) visit(child);
            subtree.push(task);
        };
        for (const root of roots) visit(root);
        return this.removeTasks(subtree);
    }

    private removeTasks(tasks: readonly TaskState[], includeUnindexed = false): string[] {
        const directory = getTaskDirectory();
        const indexPath = path.join(directory, 'task_list.json');
        const knownIds = new Set(tasks.map((task) => task.task_id));
        const removedIds = new Set<string>();
        try {
            // Acquire once before mutating the tree, and hold through the index replacement.
            withTaskIndexLock(indexPath, () => {
                const taskIds = new Set(knownIds);
                if (includeUnindexed) {
                    for (const file of listTaskFiles(directory, new Set())) taskIds.add(path.basename(file, '.json'));
                }
                try {
                    for (const taskId of taskIds) {
                        if (removeTaskJsonUnderIndexLock(directory, taskId)) removedIds.add(taskId);
                    }
                } finally {
                    if (removedIds.size > 0 || includeUnindexed) {
                        this._pendingTaskIndexes.add(directory);
                        this._commitTaskIndex(directory, indexPath, { excludedTaskIds: removedIds });
                    }
                }
            });
        } finally {
            // Runtime shutdown and recursive artifact cleanup can run after releasing the shared lock.
            this.finishTaskRemoval(directory, removedIds);
            if (
                this._pendingTaskIndexes.has(directory) ||
                (removedIds.size > 0 && this.tasks.some((task) => task._dirty))
            ) {
                this.save();
            }
        }
        return Array.from(removedIds).filter((taskId) => knownIds.has(taskId));
    }

    private finishTaskRemoval(directory: string, removedIds: Set<string>): void {
        if (!removedIds.size) return;
        const removedTasks = new Map<string, TaskState>();
        this.tasks = this.tasks.filter((task) => {
            if (!removedIds.has(task.task_id)) return true;
            this._deletedTasks.add(task);
            removedTasks.set(task.task_id, task);
            return false;
        });
        this.publishTaskListUpdate();
        for (const taskId of Array.from(removedIds).reverse()) {
            const task = removedTasks.get(taskId);
            try {
                if (task) this.releaseRemovedTaskResources(task);
            } finally {
                task?.disposeRemovedTask();
                removeTaskArtifacts(directory, taskId);
            }
        }
    }

    /**
     * Remove a corrupted task from task_list.json without touching its task JSON,
     * artifacts, todos, or child tasks. The preserved files can be recovered later
     * with /recover tasks after the underlying data issue is repaired.
     */
    removeCorruptedTaskEntry(taskId: string): boolean {
        const task = this.tasks.find((candidate) => candidate.task_id === taskId);
        if (!task || !task._corrupted) {
            return false;
        }

        const removeEntry = () => {
            if (this.peekTask(taskId) !== task || !task._corrupted) return false;
            // 保留原任务文件供 /recover 使用，仅剔除索引条目。
            this.saveTaskListSync({ excludedTaskIds: new Set([taskId]) });
            this.tasks = this.tasks.filter((candidate) => candidate !== task);
            this.cancelBackgroundTaskMemoryRelease(task);
            this.publishTaskListUpdate();
            BrowserManager.removeController(taskId);
            return true;
        };
        try {
            return removeEntry();
        } catch (error) {
            if (!isTaskIndexLocked(error)) throw error;
            if (!this._pendingCorruptedRemovals.has(task)) {
                this._pendingCorruptedRemovals.add(task);
                void retryTaskIndexOperation(removeEntry)
                    .catch((failure) => logger.warn(`Failed to remove corrupt task ${taskId} from index: ${failure}`))
                    .finally(() => this._pendingCorruptedRemovals.delete(task));
            }
            return false;
        }
    }

    private releaseRemovedTaskResources(task: TaskState): void {
        this.cancelBackgroundTaskMemoryRelease(task);
        this.stopDiscardedTask(task);
        deleteTaskTodos(task.task_id);
        // 释放该任务的 BrowserController，避免 CDP 会话与 debugger listener 残留到进程结束
        BrowserManager.removeController(task.task_id);
    }

    private stopDiscardedTask(task: TaskState): void {
        try {
            if (task._fullyLoaded && !task._corrupted) task.stop('system');
        } catch (error) {
            logger.warn(`Failed to stop discarded task ${task.task_id}: ${error}`);
        }
    }

    clearOrdinaryTasks(): string[] {
        return this.removeTasks(ordinaryTasks(this.tasks));
    }

    /**
     * Remove all tasks from the task manager
     */
    clearAllTasks(): string[] {
        return this.removeTasks(this.tasks, true);
    }

    /**
     * Find a task by its id.
     * 返回前会触发懒加载，确保调用方拿到的是含 chat_context 的完整 TaskState。
     * 同时触发 harness 延迟初始化（如果尚未设置 workspace）。
     * @returns the task, or undefined if the task is not found
     */
    getTaskLoadResult(taskId: string): { task: TaskState | undefined; corrupted: boolean } {
        const task = this.peekTask(taskId);
        if (task) {
            const wasUnloaded = !task._fullyLoaded;
            task.ensureLoaded();
            if (wasUnloaded && !task._corrupted && this.isBackgroundTask(task)) {
                this.scheduleBackgroundTaskMemoryRelease(task);
            }
            // 旧任务文件的内联大图片外置（issue #341）：在任务已 attach 到本 manager
            // 后触发（导入/重建等未 attach 路径不迁移，避免 staging 内容不确定）。
            // 异步单飞，完成后标脏等待下一次落盘瘦身；已外置的条目会被幂等跳过。
            void task.pendingImageMigration();
            if (!task.harnessContext.workspace && this._harnessInitializer) {
                this._harnessInitializer(task);
            }
        }
        return { task, corrupted: task?._corrupted === true };
    }

    /**
     * 异步版的 getTaskLoadResult：先分片解析任务 JSON 再进入同步加载路径。
     *
     * 打开任务时任务文件可能有几十 MB，直接走 getTaskLoadResult() 会在主线程同步解析并卡住事件循环。
     * 这里先 await preloadFullData()（分片解析 + 让出事件循环），随后的 ensureLoaded() 直接消费
     * 已解析的对象。其余语义（损坏标记、后台释放、图片外置、harness 初始化）与同步版完全一致。
     */
    async loadTaskAsync(taskId: string): Promise<{ task: TaskState | undefined; corrupted: boolean }> {
        const task = this.peekTask(taskId);
        if (task && !task._fullyLoaded) {
            await task.preloadFullData();
        }
        return this.getTaskLoadResult(taskId);
    }

    private isBackgroundTask(task: TaskState): boolean {
        return this._backgroundTasks.has(task) || task.parent_id !== null || !!task.origin;
    }

    /** Look up task metadata without materializing the conversation. */
    peekTask(taskId: string): TaskState | undefined {
        return this.tasks.find((task) => task.task_id === taskId);
    }

    getTaskStatus(taskId: string): TaskState['task_status'] | undefined {
        return this.peekTask(taskId)?.task_status;
    }

    getTask(taskId: string): TaskState | undefined {
        const result = this.getTaskLoadResult(taskId);
        if (result.corrupted) {
            this.removeCorruptedTaskEntry(taskId);
            return undefined;
        }
        return result.task;
    }

    /** getTask() 的异步版：先分片预读任务 JSON，避免在异步入口同步解析大文件。 */
    async getTaskAsync(taskId: string): Promise<TaskState | undefined> {
        const result = await this.loadTaskAsync(taskId);
        if (result.corrupted) {
            this.removeCorruptedTaskEntry(taskId);
            return undefined;
        }
        return result.task;
    }

    publishTaskListUpdate() {
        const isSubscriberAvailable = (subscriber: BaseTaskManagerUpdateSubscriber) =>
            typeof subscriber.isAvailable !== 'function' || subscriber.isAvailable();

        this.removeSubscriberByFilter(isSubscriberAvailable);
        if (this.subscribers.length === 0) return;

        const taskList = this.getTaskList();
        const failedSubscriptionIds = new Set<string>();
        for (const subscriber of this.subscribers) {
            try {
                subscriber.send(taskList);
            } catch (err) {
                failedSubscriptionIds.add(subscriber.subscription_id);
                logger.warn(
                    `failed to publish task list update to subscriber ${subscriber.subscription_id}: ${(err as Error)?.message || String(err)}`
                );
            }
        }

        if (failedSubscriptionIds.size > 0) {
            this.removeSubscriberByFilter(
                (subscriber) =>
                    isSubscriberAvailable(subscriber) && !failedSubscriptionIds.has(subscriber.subscription_id)
            );
        }
    }

    /** 订阅任务模式变化（供宿主向渲染端广播 mode:taskModeChanged，覆盖渠道/办公等非 GUI 切换路径）。 */
    onTaskModeChanged(listener: (taskId: string, modeId: string) => void): () => void {
        this._taskModeChangedListeners.add(listener);
        return () => this._taskModeChangedListeners.delete(listener);
    }

    notifyTaskModeChanged(taskId: string, modeId: string): void {
        for (const listener of this._taskModeChangedListeners) {
            try {
                listener(taskId, modeId);
            } catch (err) {
                logger.warn(
                    `failed to notify task mode change for ${taskId}: ${(err as Error)?.message || String(err)}`
                );
            }
        }
    }

    /**
     * Add a subscriber for task list update
     * @param subscriber the subscriber to add
     */
    addSubscriber(subscriber: BaseTaskManagerUpdateSubscriber) {
        this.subscribers.push(subscriber);
        return subscriber.subscription_id;
    }

    /**
     * Remove a subscriber for task list update
     * @param {Electron.WebContents} webContents
     */
    removeSubscriber(subscription_id: string) {
        const subscriber = this.subscribers.find((s) => s.subscription_id === subscription_id);
        if (subscriber === undefined) {
            logger.warn('subscriber not found for task list update');
            return false;
        }
        this.subscribers = this.subscribers.filter((s) => s.subscription_id !== subscription_id);
        return true;
    }

    removeSubscriberByFilter(filter: (subscriber: BaseTaskManagerUpdateSubscriber) => boolean) {
        this.subscribers = this.subscribers.filter(filter);
    }
}
