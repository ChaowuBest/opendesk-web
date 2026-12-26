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
 * window.taskManagerAPI 的类型契约。
 *
 * 存在的理由：这个对象由 `src/renderer/preload.js` 手写登记（不走
 * createRendererBridge，那份 bridge 只服务 web 模式）。手写的问题在于同一份接口
 * 在两处各写一遍、谁都不约束谁——新增一个通道时漏了 preload 那一处，渲染进程里
 * 拿到的就是 undefined，只有运行时点到才会发现。
 *
 * 现在 preload.js 用 JSDoc `@type {import('./taskManagerApi.js').TaskManagerApiContract}`
 * 标注了那份对象字面量，并纳入 `tsconfig.preload.json` 的 checkJs 检查（见 npm run typecheck）。
 * 于是"漏写方法"、"拼错方法名"、"签名不符"都会在 typecheck 阶段报错，
 * 而不是等到用户点按钮。
 *
 * 维护约定：新增/删除 preload 的 taskManager 方法时，这里必须同步改，
 * 否则 `npm run typecheck` 会报 TS2741（缺属性）或 TS2353（未知属性）。
 */

/**
 * getTaskView 的读回结果。
 *
 * 字段缺省语义都是有用的信号：`collapsed_workspace_groups` 缺省表示"还没有记录"，
 * 与空数组（"用户展开了全部分组"）不同，侧栏靠这个区别决定是否套用默认策略。
 */
export interface TaskViewSnapshot {
    favorited_tasks: string[];
    legacy_favorites_migrated: boolean;
    /** 收起的工作空间分组（workspace:<path>）；缺省表示还没有记录，侧栏默认只展开第一个 */
    collapsed_workspace_groups?: string[];
    /** 时间视图里"置顶"分组是否收起（今天/更早不落盘） */
    collapsed_pinned: boolean;
    /** 用户归档的根任务 id；缺省等价于空列表 */
    archived_tasks?: string[];
    /** 上次选的分组口径；缺省表示还没有记录，侧栏按时间视图启动 */
    default_view?: 'time' | 'workspace';
}

/** 置顶与归档互斥，每次切换都返回两份最新集合。 */
type TaskGroupMembership = Required<Pick<TaskViewSnapshot, 'favorited_tasks' | 'archived_tasks'>>;

/**
 * 渲染进程可用的任务管理接口。
 *
 * 方法按用途分组，顺序与 preload.js 中的登记顺序大致对应，便于两边对照。
 * 返回 `Promise<any>` 的地方是尚未收敛的历史接口，改动它们需要先梳理调用方，
 * 不在"补齐契约"这一轮的范围内。
 */
export interface TaskManagerApiContract {
    // ---- 任务生命周期 ----
    /**
     * modeIdOrOptions 既接受模式 id 字符串，也接受完整 options 对象（历史调用两种都有）。
     * 用 any 而不是 unknown：实现里要对它做 spread 与属性访问，unknown 会让调用点报错。
     */
    createTask: (modeIdOrOptions?: any, maybeOptions?: Record<string, any>) => Promise<any>;
    removeTask: {
        (taskId: string): Promise<string>;
        (taskId: string, includeRemovedIds: true, expectedArchived?: boolean): Promise<string[]>;
    };
    releaseTaskMemory: (taskId: string) => Promise<any>;
    forkTask: (taskId: string, upToMessageId?: string) => Promise<any>;
    compactTask: (taskId: string) => Promise<any>;
    renameTask: (taskId: string, newName: string) => Promise<any>;
    updateTaskWorkspace: (taskId: string, newWorkspace: string) => Promise<void>;
    clearAllTasks: () => Promise<void>;
    stopTask: (taskId: string) => Promise<any>;
    interruptForNewMessage: (taskId: string) => Promise<any>;
    skipRetryDelay: (taskId: string) => Promise<any>;
    triggerTaskReview: (taskId: string) => Promise<any>;
    setTaskModel: (taskId: string, modelAlias: string, reasoningEffort?: string) => Promise<any>;
    setSystemPrompt: (taskId: string, prompt: unknown) => Promise<any>;

    // ---- 侧栏视图偏好（task_view.json） ----
    subscribeTaskMembership: (callback: (membership: TaskGroupMembership) => void) => () => void;
    getTaskView: () => Promise<TaskViewSnapshot>;
    toggleFavoriteTask: (taskId: string, desired?: boolean) => Promise<TaskGroupMembership>;
    /** 切换归档；与置顶互斥，回包同时带回两份集合，避免渲染进程自行推导 */
    toggleArchiveTask: (taskId: string, desired?: boolean) => Promise<TaskGroupMembership>;
    archiveWorkspaceTasks: (workspace: string, ids: string[]) => Promise<TaskGroupMembership>;
    saveCollapsedGroups: (collapsedWorkspaceGroups: string[] | undefined, collapsedPinned: boolean) => Promise<void>;
    saveDefaultView: (view: 'time' | 'workspace') => Promise<void>;
    migrateLegacyFavorites: (
        taskIds: string[]
    ) => Promise<{ favorited_tasks: string[]; legacy_favorites_migrated: boolean; archived_tasks?: string[] }>;

    // ---- 任务读取与订阅 ----
    getTaskList: () => Promise<any[]>;
    getTaskInfo: (taskId: string) => Promise<any>;
    getFullTask: (taskId: string, subscriptionId?: string | null) => Promise<any>;
    renewTaskViewMemory: (taskId: string, subscriptionId?: string | null) => Promise<boolean>;
    setTaskDraftPresence: (taskId: string, present: boolean, scope: 'main' | 'application') => Promise<void>;
    reconcileTaskDrafts: (taskIds: string[], scope: 'main' | 'application') => Promise<void>;
    getContextDiagnostics: (taskId: string) => Promise<any>;
    getSessionMemory: (taskId: string) => Promise<any>;
    getTaskChanges: (taskId: string) => Promise<any>;
    getModelContextSize: (modelAlias: string) => Promise<any>;
    subscribeTaskUpdate: (
        taskId: string,
        callback: (...args: unknown[]) => void,
        fromTaskView?: boolean,
        heartbeatFromThisFrame?: boolean
    ) => Promise<any>;
    unsubscribeTaskUpdate: (taskId: string, subscriptionId: string) => Promise<void>;
    /** 返回退订函数（不是订阅 id）；重复调用幂等 */
    subscribeTaskListUpdate: (callback: (taskList: unknown) => void) => Promise<() => void>;
    searchTasks: (query: string, limit: number) => Promise<any>;
    /** 返回退订函数（不是订阅 id）；同时会请求主进程刷新搜索索引 */
    subscribeSearchUpdates: (callback: (payload: unknown) => void) => () => void;

    // ---- 目标（goal） ----
    getTaskTodos: (taskId: string) => Promise<any>;
    getGoalStatus: (taskId: string) => Promise<any>;
    createGoal: (taskId: string, objective: string) => Promise<any>;
    editGoal: (taskId: string, objective: string, options?: unknown) => Promise<any>;
    addGoalSupplement: (taskId: string, details: unknown) => Promise<any>;
    pauseGoal: (taskId: string) => Promise<any>;
    resumeGoal: (taskId: string) => Promise<any>;
    clearGoal: (taskId: string) => Promise<any>;

    // ---- 消息投递 ----
    steerMessage: (
        taskId: string,
        request: {
            message: string;
            inputId: string;
            expectedTurnId: string;
            attachedImages?: string[];
            attachedFilePaths?: string[];
        }
    ) => Promise<any>;
    removeReturnedInput: (taskId: string, inputId: string) => Promise<void>;
    removePendingUserInput: (taskId: string, inputId: string) => Promise<void>;
    movePendingUserInputToFront: (taskId: string, inputId: string) => Promise<void>;
    submitMessage: (taskId: string, request: unknown) => Promise<any>;
    /** 通道名是 taskManager:submitMessage，方法名多一个 Result 后缀，是历史上唯一的不一致处 */
    submitMessageResult?: (
        taskId: string,
        request: unknown
    ) => Promise<{ status: 'ok' } | { status: 'error'; message: string }>;
    continueFromMessage: (taskId: string, messageId: string) => Promise<any>;
    rewindToUserMessage: (taskId: string, messageId: string, options?: unknown) => Promise<any>;
    attachToolset: (
        taskId: string,
        /** 工具集描述对象；实现里读它的 name 字段作为注册键 */
        toolset: { name: string; [key: string]: any },
        callback?: (toolName: string, args: any) => Promise<string>
    ) => Promise<any>;

    // ---- 输入附件 ----
    getAttachmentFileSupport: () => Promise<any>;

    // ---- 任务卡片与导入导出 ----
    listFrontendTailCardSections: (taskId: string) => Promise<any>;
    setFrontendTailCardSection: (taskId: string, id: string, content: string) => Promise<void>;
    removeFrontendTailCardSection: (taskId: string, id: string) => Promise<void>;
    previewTaskImport: (mode?: 'import' | 'codex') => Promise<any>;
    discardTaskImport: (token: string) => Promise<void>;
    importTaskBundle: (
        token: string,
        selectedIds: unknown,
        workspace?: string,
        tools?: boolean | 'compact'
    ) => Promise<any>;
    exportTaskBundle: (selectedIds: unknown) => Promise<any>;
    exportTaskToHtml: (taskId: string) => Promise<any>;
    exportTask: (taskId: string, filePath?: string) => Promise<any>;
    saveExportHtml: (filePath: string, html: string, fontUrls?: string[]) => Promise<any>;
    exportTaskJson: (taskId: string, filePath?: string) => Promise<any>;
    readExternalizedImage: (taskId: string, relativePath: string) => Promise<any>;

    // ---- 诊断日志 ----
    /** 同步返回：只 fire-and-forget 发给主进程，不等待回执 */
    log: (level: string, message: string) => void;
}
