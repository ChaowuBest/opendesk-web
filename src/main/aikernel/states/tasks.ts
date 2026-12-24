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

import { calculateCompactionBudget, fitRequestOutputTokens } from '../compaction/request-budget.js';
import type { UsageCompactRecovery } from '../compaction/full-compact.js';
import { CompactError, ContextPreparationBlockedError } from '../compaction/compact-error.js';
import { OpenAIAdapter } from '../adapters/openai.js';
import { estimateTextTokens } from '../../../utils/token-estimation.js';
import { t, getLocale } from '../../../locale/index.js';
import { formatLocaleDisplayName } from '../../../common/locale/pack.js';
import { ToolResultReplacementStates, type ToolResultReplacementState } from '../compaction/tool-results.js';
import { renderToolResultReferenceText } from '../tool-result-content.js';
import {
    resolveContextWindow,
    resolveMaxOutputTokens,
    limitSummaryOutputToModel,
    AutoCompactStates,
    type AutoCompactState
} from '../compaction/auto-compact.js';
import { ModelContextBudgets } from '../compaction/model-context-budget.js';
import { MicrocompactStates, type MicrocompactState } from '../compaction/microcompact-state.js';
import {
    SessionMemoryStates,
    shouldExtractSessionMemory,
    updateSessionMemoryFromChatContext,
    type SessionMemoryExtractionDecision,
    type SessionMemoryState,
    type SessionMemoryUpdateResult,
    type UpdateSessionMemoryOptions
} from '../compaction/session-memory-compact.js';
import {
    ChatContext,
    UserMessage,
    AssistantMessage,
    TextMessagePart,
    FileMessagePart,
    ImageMessagePart,
    SystemMessage,
    Usage,
    ToolCall,
    ToolCallMessagePart,
    ReasoningMessagePart,
    CompactSeparatorMessage,
    extractImagePaths,
    imageToDataUri,
    type AssistantMessagePart,
    type RuntimeMetadata
} from '../messages.js';
import { TaskInputQueue, type SteerUserMessageOptions } from '../task/input-queue.js';
import { runWithRenderWorkspace } from '../../utils/marked-file-link.js';
import { logCompactInfo } from '../compaction/compact-trace.js';
import type { MicrocompactTaskRole } from '../compaction/types.js';
import { compactContext } from '../compact.js';
import { buildTaskNamePrompt, normalizeGeneratedTaskName, truncateTaskName } from '../../utils/task-name.js';
import { BaseTool, BaseToolset, InteractiveToolset, type ToolDetachResult } from '../tool.js';
import { collectToolSystemPromptContributions } from '../tool-system-prompt.js';
import { LLM } from '../llm.js';
import {
    createEvidenceCardState,
    getEvidenceCardSettings,
    registerEvidenceCardTailcard,
    recordEvidenceCardToolCall,
    syncEvidenceCardTaskState,
    type EvidenceCardState
} from '../../utils/evidencecard.js';
import { Setting, getTaskArtifactDirectory, getTaskDirectory, type ReasoningEffort } from '../../utils/setting.js';
import { logger } from '../../utils/logger.js';
import { parseJsonWithRepair, repairJsonString } from '../../../utils/json.js';
import path from 'path';
import fs from 'fs';
import { SkillRegistry, makeSkillDirectoryReadable } from '../skill.js';
import { FileReadStateCache } from './read-state.js';
import { GlobalHooks, type Hooks } from '../hooks.js';
import type { Participant } from '../types/index.js';
import { HarnessContext, type ExecutionHost } from '../security/harness.js';
import { escapeGlobLiteralPath, type PermissionPromptProvider } from '../security/permission.js';
import { TaskProfiler } from '../profiler.js';
import { BenchmarkUsageLedger } from '../evaluation/index.js';
import {
    addUsageToTaskSummary,
    recordTaskUsage,
    type TaskUsageSummary,
    type UsageRequestType
} from '../../telemetry/local-telemetry.js';
import { AgentExecutionInstrumentationRegistry, normalizeTurnContext } from '../../telemetry/agent-execution.js';
import { TelemetryOperation, TelemetryOperationRegistry } from '../../telemetry/operation.js';
import { getPlatform } from '../../../platforms/base.js';
import { type AgentDecl, type ModeDecl, type TaskSkillExposure } from '../agents/common.js';
import { AgentRegistry } from '../agents/registry.js';
import { assertAttachmentFilePathsSupported, UnsupportedAttachmentFileTypeError } from '../attachment-support.js';
import { TaskExtensionManager } from '../task-extension.js';
import type { TaskManagerState } from '../task/manager.js';
import { isTaskIndexLocked } from '../task/index-lock.js';
import { clearTaskDeletionMarker, isTaskDeletionMarked, recordFailedTaskDeletion } from '../task/deletion-marker.js';
import { removeWaitingTaskMarkers } from '../task/waiting-task-protection.js';
import {
    serializeTask,
    serializeTaskSimplified,
    serializeTaskForIndex,
    normalizeTaskIndexEntry,
    serializeTaskForRender,
    deserializeTask,
    loadFullTaskData,
    readTaskJsonAsync,
    applyLoadedTaskJson,
    forkTask,
    type SimplifiedTaskSnapshot
} from '../task/serializer.js';
import { getTaskChangesFromTask, type TaskChangesResult } from '../task/changes.js';
import { migrateInlineToolResultImages } from '../task/image-externalization.js';
import {
    buildToolsetsForTask,
    ensureToolsResolvedForTask,
    resolveAllToolCallsForTask,
    resolveToolForCallForTask
} from '../task/tool-resolver.js';
import { handleToolPermissionsForTask } from '../task/permission.js';
import {
    processTaskCompletion,
    isLLMRetryDelayPendingForTask,
    skipRetryDelayForTask,
    sendRetryFeedbackForTask,
    type TurnInterruptFeedback
} from '../task/completion.js';
export type {
    DiffLine,
    DiffHunk,
    FileChangeEntry,
    FileChanges,
    TaskChangesResult,
    FileChangeOperation,
    FileChangeGroup
} from '../task/changes.js';

export type {
    TaskStatus,
    TaskCompletionStatus,
    TailCardSectionEntry,
    TaskRuntimeInterrupt,
    TaskModelRequestOptions,
    SubmitUserMessageOptions,
    ProcessTaskTurnOptions,
    StartInternalTurnOptions,
    InterruptRunningTurnOptions,
    TurnInteractionBinding,
    TaskUpdateUserChunk,
    TaskUpdateAssistantChunk,
    TaskUpdateAssistantReplaceChunk,
    TaskUpdateUserReplaceChunk,
    TaskUpdateRetryChunk,
    TaskUpdateGoalEvalChunk,
    TaskUpdateChunk
} from '../task/types.js';
import type {
    InterruptRunningTurnOptions,
    ProcessTaskTurnOptions,
    StartInternalTurnOptions,
    SubmitUserMessageOptions,
    TailCardSectionEntry,
    TaskCompletionStatus,
    TaskRuntimeInterrupt,
    TaskUpdateAssistantReplaceChunk,
    TaskUpdateChunk,
    TaskUpdateCompactChunk,
    TaskUpdateRetryChunk,
    TaskUpdateUserReplaceChunk,
    TurnInteractionBinding,
    TaskUsageSnapshot
} from '../task/types.js';
import {
    ATTEMPT_COMPLETION_TOOL_NAME,
    getLLMRetryDelayMs,
    errorToMessage,
    TaskModelRequestOptions,
    TaskStatus
} from '../task/types.js';
import { StreamFeedbackThrottle } from '../task/stream-feedback-throttle.js';
import { LiveFeedbackCoalescer } from '../task/live-feedback-coalescer.js';
export { ATTEMPT_COMPLETION_TOOL_NAME, getLLMRetryDelayMs };

export interface TaskCompactOptions {
    trigger?: 'manual' | 'auto';
    recover?: boolean;
    /** 仅用于本次压缩，不修改任务后续对话所使用的模型。 */
    model?: string;
    modelRequestOptions?: TaskModelRequestOptions;
    usageRecovery?: UsageCompactRecovery;
    toolResultOverrides?: Map<string, string>;
}

export interface TaskCompactResult {
    compacted: boolean;
    boundary?: CompactSeparatorMessage;
    summary?: string;
}

type TaskSubmissionResult =
    | { status: 'ok'; supplementId?: string }
    | { status: 'error'; messageKey: string; messageArgs?: Record<string, unknown> };

export const TASK_VIEW_HEARTBEAT_TIMEOUT_MS = 5 * 60_000;
const MAX_CONSECUTIVE_DEGENERATION = 3;

export class BaseTaskUpdateSubscriber {
    subscription_id: string = crypto.randomUUID();
    keepsTaskMemoryLoaded = false;
    taskViewHeartbeatAt?: number;
    waitingTaskViewProtected = false;

    /**
     * Whether this subscriber needs HTML-rendered content in update chunks.
     * ElectronTaskUpdateSubscriber sets this to true because the renderer
     * displays HTML. CallbackTaskUpdateSubscriber (used by waitUntilFinished)
     * leaves it false, avoiding unnecessary marked.parse() calls.
     */
    wantsHtmlRender: boolean = false;

    /**
     * Whether this subscriber understands incremental assistant_replace chunks
     * (unmodifiedTail omitted-prefix protocol). Only ElectronTaskUpdateSubscriber
     * opts in; TUI/headless/ACP/opencode subscribers keep full-snapshot semantics.
     */
    supportsReplaceDelta: boolean = false;

    isAvailable() {
        return true;
    }

    send(_chunkUpdate: TaskUpdateChunk, _sequence?: number) {
        throw new Error('send not implemented');
    }
}

/**
 * assistant_replace 增量发送的按订阅方跟踪状态：该订阅方上次收到的全量 replace
 * 的消息 id 与 part 数。订阅方移除后条目随之失效（以 subscription_id 为键，泄漏
 * 上限即订阅方生命周期，无需主动清理——订阅方集合本身随任务结束清空）。
 */
const replacePartCountTracker = new Map<string, { messageId: string; partCount: number }>();

class CallbackTaskUpdateSubscriber extends BaseTaskUpdateSubscriber {
    callback: (chunkUpdate: TaskUpdateChunk) => void | Promise<void>;

    constructor(callback: (chunkUpdate: TaskUpdateChunk) => void | Promise<void>) {
        super();
        this.callback = callback;
    }

    send(chunkUpdate: TaskUpdateChunk) {
        try {
            const result = this.callback(chunkUpdate);
            if (result && typeof result.catch === 'function') {
                void result.catch((err) => {
                    logger.error(`task update subscriber callback failed: ${errorToMessage(err)}`);
                });
            }
        } catch (err) {
            logger.error(`task update subscriber callback failed: ${errorToMessage(err)}`);
        }
    }
}

/**
 * 生成短任务ID
 * 格式: task_时间戳8位_随机4字符
 * 示例: task_a1b2c3d4_x7yz
 *
 * 碰撞概率分析：
 * - 时间戳部分（8位36进制）：可覆盖约282年，不同毫秒必不同
 * - 随机部分（4位36进制）：约168万种可能
 * - 同一毫秒内创建任务的碰撞概率约1/168万
 */
function generateShortTaskId(): string {
    const timestamp = Date.now().toString(36).slice(-8);
    const random = Math.random().toString(36).slice(2, 6);
    return `task_${timestamp}_${random}`;
}

/**
 * 按任务 id 删除其全部落盘文件：tasks/<id>.json、artifacts/<id>/ 整棵树
 * （外置原图、工具结果原文、session-memory 等）与旧版 tasks/artifacts/<id>_* 目录。
 *
 * 任务 JSON 删除失败时记录删除意图并保留产物，供手动恢复。
 * taskId 必须先过安全形状校验再拼路径：散落文件名可能畸形（如 `...json`），
 * 直接拼 `artifacts/<basename>` 有误删 `artifacts/..` 之类路径的风险。
 */
/** Delete persisted task state while the caller holds the task index lock. */
export function removeTaskJsonUnderIndexLock(
    taskDirectory: string,
    taskId: string,
    canPrune?: (taskFile: string) => boolean
): boolean {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(taskId)) {
        logger.warn(`Refusing to delete malformed task id: ${JSON.stringify(taskId)}`);
        return false;
    }
    const taskJsonPath = path.join(taskDirectory, `${taskId}.json`);
    if (canPrune && !canPrune(taskJsonPath)) return false;
    let fileRemoved = true;
    try {
        fs.unlinkSync(taskJsonPath);
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
            if (canPrune) throw err;
            fileRemoved = false;
            recordFailedTaskDeletion(taskDirectory, taskId);
            logger.error(`Failed to delete task file ${taskJsonPath}: ${(err as Error).message}`);
        }
    }
    if (fileRemoved && isTaskDeletionMarked(taskDirectory, taskId)) {
        clearTaskDeletionMarker(taskDirectory, taskId);
    }
    removeWaitingTaskMarkers(taskJsonPath);
    return true;
}

/** Called only for a task ID already validated by removeTaskJsonUnderIndexLock. */
export function removeTaskArtifacts(taskDirectory: string, taskId: string): void {
    // A failed unlink leaves the task recoverable, including its externalized history.
    if (isTaskDeletionMarked(taskDirectory, taskId) || fs.existsSync(path.join(taskDirectory, `${taskId}.json`)))
        return;
    // Delete task-scoped artifacts under artifacts/<taskId>/
    const taskArtifactDirectory = getTaskArtifactDirectory(taskId, false);
    if (fs.existsSync(taskArtifactDirectory)) {
        try {
            fs.rmSync(taskArtifactDirectory, { recursive: true, force: true });
        } catch (err) {
            logger.error(
                `Failed to cleanup task artifact directory ${taskArtifactDirectory}: ${(err as Error).message}`
            );
        }
    }

    // Compatibility cleanup for older task-scoped artifacts under tasks/artifacts/
    const legacyArtifactsDir = path.join(taskDirectory, 'artifacts');
    if (fs.existsSync(legacyArtifactsDir)) {
        try {
            const entries = fs.readdirSync(legacyArtifactsDir);
            for (const entry of entries) {
                if (!entry.startsWith(`${taskId}_`)) {
                    continue;
                }
                fs.rmSync(path.join(legacyArtifactsDir, entry), { recursive: true, force: true });
            }
        } catch (err) {
            logger.error(`Failed to cleanup legacy artifacts for task ${taskId}: ${(err as Error).message}`);
        }
    }
}

/**
 * live 渲染一致性签名。
 *
 * live tick 只会改动 toolcall 上的三样东西：状态、结果文本长度、待送达增量。
 * 用它们做轻量指纹，判断一次异步渲染期间 part 是否又变了（见 renderLiveStablePart）。
 */
function liveRenderSignature(part: AssistantMessagePart): string {
    if (part.type !== 'tool_call') return '';
    return part.toolcalls
        .map((toolcall) => `${toolcall.status}:${toolcall.result?.length ?? 0}:${toolcall.outputDelta?.length ?? -1}`)
        .join('|');
}

export class TaskState {
    task_id: string = generateShortTaskId();
    parent_id: string | null = null;
    task_name: string | null = null;
    codexImport?: {
        sourceId: string;
        sourcePath?: string;
        project?: string;
        modified?: number;
        importedAt: string;
        mode: 'full' | 'compact' | 'text';
        sha256: string;
        sourceParts?: number;
        transcript: string;
    };
    task_status: TaskStatus = 'waiting';
    /** Internal tasks are hidden from normal GUI task lists unless developer mode is enabled. */
    internal?: boolean;
    /** 内存标志：任务刚创建、名称待生成时为 true，submitUserMessage 后置 false。不持久化到磁盘。 */
    name_pending: boolean = false;
    private _chat_context: ChatContext = new ChatContext();
    private _unbindChatContextMessageAppend?: () => void;
    tool_result_replacement_state: ToolResultReplacementState = ToolResultReplacementStates.create();
    /** 自动压缩失败熔断状态，随 task JSON 持久化。 */
    auto_compact_state: AutoCompactState = AutoCompactStates.create();
    /** task-local microcompact 状态，供后续 Phase 3/5 策略与冷启动路径使用。 */
    microcompact_state: MicrocompactState = MicrocompactStates.create();
    /** task-local session memory 状态，文件位于 artifacts/<taskId>/session-memory/。 */
    session_memory_state: SessionMemoryState = SessionMemoryStates.create();
    runtimeInterrupt?: TaskRuntimeInterrupt;
    private file_read_state = new FileReadStateCache();
    benchmark_usage?: BenchmarkUsageLedger;
    enableEvidenceCard: boolean = false;
    evidencecard_state: EvidenceCardState = createEvidenceCardState(false);

    /**
     * 脏标记：标识本任务在当前进程中是否被修改过。
     * 仅被标记为脏的任务在 save 时才会写入磁盘，
     * 防止多进程同时运行时互相用过时的内存数据覆盖对方的任务文件。
     * 新创建的任务默认为 true（需要写入）；从磁盘加载的任务默认为 false。
     */
    _dirty: boolean = true;

    /**
     * 懒加载状态：当任务从 task_list.json 索引创建时，仅加载元数据字段，
     * chat_context 等重字段延迟到 ensureLoaded() 时才从磁盘读取。
     * _fullyLoaded = false 时，toSimplifiedJSON() 返回 _lazySimplifiedJSON 缓存，
     * 避免访问空 chat_context 导致数据不一致。
     */
    _fullyLoaded: boolean = true;
    lastTaskMemoryActivityAt = Date.now();
    idlePruneAllowed = false;
    _lazyFilePath?: string;
    _lazySimplifiedJSON?: SimplifiedTaskSnapshot;
    /** 防止 ensureLoaded() 递归：applyTaskJson 中会访问 chat_context，此时 _fullyLoaded 尚为 false */
    private _loading: boolean = false;
    /** 异步预读的任务 JSON：preloadFullData() 填充，ensureLoaded() 直接消费，省去同步解析大文件 */
    private _preloadedTaskJson?: unknown;
    /** 标记 _preloadedTaskJson 是否有效（JSON 原文可能是 null，不能用 undefined 判定） */
    private _hasPreloadedTaskJson: boolean = false;
    /** 预读单飞：并发打开同一任务时共用同一次读取，避免重复解析几十 MB 文件 */
    private _preloadPromise?: Promise<void>;
    /** 懒加载代次：unload() 回到壳状态时自增，使在途预读结果失效（避免把旧内容塞回新壳） */
    private _lazyGeneration: number = 0;
    /** 任务数据文件已损坏（缺失或无法解析）。ensureLoaded() 降级时标记为 true。 */
    _corrupted: boolean = false;
    private _taskMemoryRetainers = 0;
    /** 旧任务内联图片外置迁移的单飞 Promise（见 pendingImageMigration）。 */
    private _imageMigrationPromise?: Promise<number>;
    /** 本实例已完成过一次迁移检查（提交接缝负责后续新图片，无需重复全量遍历）。 */
    private _imageMigrationDone: boolean = false;

    model?: string;
    reasoningEffort?: ReasoningEffort;
    private _messageQueue: string[] = [];
    private _releaseWaitingQueueProtection?: () => void;
    private _releaseWaitingSubmissionProtection?: () => void;
    private _waitingSubmissionProtection?: {
        lease: ReturnType<TaskManagerState['protectWaitingTaskSubmission']>;
        users: number;
    };
    private _firstInputPersisted = false;
    get message_queue(): string[] {
        return this._messageQueue;
    }
    set message_queue(queue: string[]) {
        this._messageQueue = queue;
        if (queue.length > 0 && this.task_status === 'waiting') {
            this._releaseWaitingQueueProtection ??= this.task_manager_state.protectWaitingTaskInput(this);
        } else if (queue.length === 0) {
            this._releaseWaitingQueueProtection?.();
            this._releaseWaitingQueueProtection = undefined;
        }
    }
    readonly inputQueue = new TaskInputQueue();
    private readonly steeringSessionId = crypto.randomUUID();

    /**
     * 工程框架上下文：包含环境变量、权限等非聊天信息的外部约束。
     * 不参与序列化/持久化——其中的 environ 等字段可能包含敏感数据。
     */
    harnessContext: HarnessContext = HarnessContext.createEmpty();

    /**
     * 当前任务使用的运行模式 ID (如 'standard', 'plan', 'solo')。
     * 不参与序列化——Mode 在每次会话时由 TUI/GUI 设定。
     */
    activeModeId?: string;

    private _agentId: string | undefined = AgentRegistry.getMainAgent().agentId;

    /**
     * 由当前 Agent、Mode 和可用工具生成的 prompt。运行时派生，不单独触发持久化。
     */
    agent_system_prompt?: string;

    /**
     * 调用 setSystemPrompt() 设置的附加 prompt。它是任务数据的一部分，需要持久化。
     */
    custom_system_prompt?: string;

    /**
     * 任务当前对话语言（getLocale() 的解析值，永不为 'auto'），随 task JSON 持久化。
     * undefined 表示该任务还没有任何用户消息；每次 submitUserMessage 时与当前有效语言
     * 比对，不一致则在用户消息前注入一条对用户不可见的语言切换提醒
     * （见 maybeInjectLocaleChangeReminder），使语言切换后已有任务也能自动跟随新语言。
     */
    currentLocale?: string;

    /**
     * 当前任务对应的 Agent ID，用于筛选 agent 专属工具。
     * 修改此字段会触发任务持久化；system prompt 等派生状态不会。
     */
    get agentId(): string | undefined {
        return this._agentId;
    }

    set agentId(agentId: string | undefined) {
        if (this._agentId === agentId) return;
        const previousAgentId = this._agentId;
        this._agentId = agentId;
        this.extensions.notifyLifecycle({ type: 'agent_changed', previousAgentId, nextAgentId: agentId });
        this.agent_system_prompt = undefined;
        this.updateEffectiveSystemPrompt();
        if (this.task_manager_state.tasks.includes(this)) {
            this.persistLater();
        } else {
            this._dirty = true;
        }
    }

    /** 获取当前任务绑定的 Agent，并将失效的绑定修复为 main。 */
    getAgent(): AgentDecl {
        if (!this.agentId) {
            return AgentRegistry.getMainAgent();
        }
        const agent = AgentRegistry.resolveAgentReference(this.agentId);
        if (agent) {
            return agent;
        }

        const mainAgent = AgentRegistry.getMainAgent();
        if (this.agentId !== mainAgent.agentId) {
            // 应用被插件禁用时 Agent 仍注册着、只是不可见：本次回退 main 执行，但不改写任务绑定，
            // 插件停用后任务能回到原来的 Agent（真正不存在的 Agent 才会被永久改写为 main）
            if (AgentRegistry.hasRegisteredAgent(this.agentId)) {
                return mainAgent;
            }
            logger.warn(
                `TaskState: agent "${this.agentId}" not found for task ${this.task_id}, ` +
                    `falling back to ${mainAgent.agentId}`
            );
            this.agentId = mainAgent.agentId;
        }
        return mainAgent;
    }

    /**
     * 获取当前任务绑定 Agent 下与 activeModeId 对应的模式。
     */
    getAgentMode(): ModeDecl {
        const agent = this.getAgent();
        const modes = agent.supportedModes();
        return modes.find((candidate) => candidate.id === this.activeModeId) ?? agent.getDefaultMode();
    }

    /** 由当前 Agent、运行模式和最终可用工具集构建 system prompt。 */
    async buildSystemPrompt(toolsets?: readonly BaseToolset[]): Promise<string> {
        const agentSystemPrompt = this.agentId
            ? await this.getAgent().createSystemPrompt(this.getAgentMode(), this)
            : undefined;
        const effectiveToolsets = toolsets ?? (await this.buildToolsets());
        const toolSystemPrompt = collectToolSystemPromptContributions(effectiveToolsets, this)
            .map((contribution) => contribution.content)
            .join('\n\n');
        const baseSystemPrompt = [agentSystemPrompt, toolSystemPrompt].filter(Boolean).join('\n\n') || undefined;
        return this.composeSystemPrompt(baseSystemPrompt);
    }

    /**
     * 重建并安装当前任务的 system prompt。
     */
    async rebuildSystemPrompt(toolsets?: readonly BaseToolset[]): Promise<void> {
        const systemPrompt = await this.buildSystemPrompt(toolsets);
        this.installBuiltSystemPrompt(systemPrompt);
    }

    /**
     * 安装由 buildSystemPrompt() 生成的完整 prompt，不改变 custom_system_prompt，也不触发 dirty。
     */
    installBuiltSystemPrompt(systemPrompt: string): void {
        this.agent_system_prompt = this.extractAgentSystemPrompt(systemPrompt);
        this.chat_context.system_prompt = new SystemMessage(systemPrompt);
    }

    /**
     * 从落盘数据恢复 prompt 分层状态，同时保留 chat_context 中用于兼容和调试的完整 prompt。
     */
    restoreSystemPromptState(customSystemPrompt: unknown): void {
        this.custom_system_prompt = typeof customSystemPrompt === 'string' ? customSystemPrompt : undefined;
        const effectiveSystemPrompt = this.chat_context.system_prompt?.content;
        this.agent_system_prompt =
            typeof effectiveSystemPrompt === 'string'
                ? this.extractAgentSystemPrompt(effectiveSystemPrompt)
                : undefined;
    }

    private composeSystemPrompt(agentSystemPrompt = this.agent_system_prompt): string {
        if (agentSystemPrompt && this.custom_system_prompt) {
            return `${agentSystemPrompt}\n\n${this.custom_system_prompt}`;
        }
        return agentSystemPrompt ?? this.custom_system_prompt ?? '';
    }

    private extractAgentSystemPrompt(effectiveSystemPrompt: string): string | undefined {
        const customSystemPrompt = this.custom_system_prompt;
        if (customSystemPrompt === undefined) {
            return this.agentId ? effectiveSystemPrompt : undefined;
        }
        if (effectiveSystemPrompt === customSystemPrompt) {
            return undefined;
        }
        const suffix = `\n\n${customSystemPrompt}`;
        return effectiveSystemPrompt.endsWith(suffix) ? effectiveSystemPrompt.slice(0, -suffix.length) : undefined;
    }

    private updateEffectiveSystemPrompt(): void {
        const effectiveSystemPrompt = this.composeSystemPrompt();
        this.chat_context.system_prompt =
            effectiveSystemPrompt.length > 0 ? new SystemMessage(effectiveSystemPrompt) : undefined;
    }

    /**
     * 当前模式需要排除的工具名列表。
     * 不参与序列化——Mode 在每次会话时由 TUI/GUI 设定。
     */
    disabledTools?: string[];

    /**
     * 限定 system prompt 中向模型暴露的 Skill frontmatter。
     * 不参与序列化——仅用于批处理/分析类任务的临时上下文瘦身。
     */
    skillExposure?: TaskSkillExposure;

    /**
     * Mode 级别的工具白名单。非空时仅白名单内的工具可用。
     * 不参与序列化——由子任务 Agent 的 Mode 派发时设置。
     */
    allowedTools?: string[];

    /**
     * 记忆维护任务标记。为 true 时 buildToolsetsForTask 会注入带 updateMemory 的
     * 维护版记忆工具集。不参与序列化——仅长期记忆回顾等内部任务在运行时设置。
     */
    memoryMaintenance?: boolean;

    stop_requested_by_user: boolean = false;
    /** 最近一轮是否确实完成，用于历史列表；旧任务没有这个字段。 */
    finished_successfully?: boolean;
    waiting_for_reply?: boolean;
    /**
     * 最近一次 beforeFinishTurn 计算出的终止状态（finished/interrupted/question）。
     * 运行时状态，不持久化——会话重启后之前的终止状态无意义。
     * 用于 afterFinishTurn 回调判断会话是否真正结束（而非 turn 暂停等待用户）。
     */
    lastTerminationState: 'finished' | 'interrupted' | 'question' | null = null;
    /**
     * 本轮是否已通过工具向用户发出可见回复（如 agentoffice-sendReply）。
     * 为 true 时 beforeFinishTurn 不再把「assistant 末尾无文本」判为异常中断并强制续跑，
     * 否则工具型回复会被反复追加「继续对话」提示，形成重复回复循环。
     */
    userVisibleReplySent: boolean = false;
    created_at: Date = new Date();
    started_at?: Date;
    finished_at?: Date;
    /** 最后更新时间：每次提交新消息时更新，用于任务列表按活跃度排序 */
    updated_at?: Date;
    total_elapsed_ms: number = 0;
    bookmark_path?: string;
    /** Task origin - set for channel-initiated tasks to identify the source channel */
    origin?: Participant;
    /** Server/API session workspace. Persisted because harnessContext is runtime-only. */
    workspace?: string;
    /** OpenCode experimental workspace id when a compatible TUI attaches one. */
    workspaceID?: string;
    /** Selected execution node for node-aware tools. Empty means local execution. */
    executionNodeId?: string;
    executionNodeLabel?: string;
    /** 累计 task 级 LLM token 消耗，随 task JSON 持久化。 */
    usage_summary?: TaskUsageSummary;

    /** 性能分析器，当 CLI --profile 启用时创建 */
    profiler: TaskProfiler | null = null;

    /**
     * 任务默认的交互工具集（askUser / exitPlanMode），由 Electron/TUI 层在任务创建时注入。
     * 仅当当前 turn 由用户交互发起时才挂载；本轮 turn 的绑定（TurnInteractionBinding）可覆盖。
     */
    interactionToolset: InteractiveToolset | null = null;

    /**
     * 入口注入的额外工具集（如 workflow 完成协议、opencode / ACP 交互工具）。
     * 始终挂载，不受 turn 交互性影响。
     */
    entryToolset: BaseToolset | null = null;

    /**
     * 当前 turn 的交互归属绑定（运行时状态，不持久化）。
     * 每个 turn 起点由发起入口现场声明；null 表示本轮沿用任务默认 provider。
     */
    private _turnInteractionBinding: TurnInteractionBinding | null = null;

    /** 任务钩子，用于在一系列任务控制点中执行回调函数 */
    hooks: Hooks = GlobalHooks.createChildHooks();
    /** 订阅者，主要用于在 TUI/GUI 中获取任务状态更新等 */
    subscribers: BaseTaskUpdateSubscriber[] = [];
    /** 流式订阅反馈限流器（运行时状态，不持久化），按 (message_id, part_index) 限频发送全量快照 */
    private streaming_feedback_throttle = new StreamFeedbackThrottle();
    /**
     * 终端 live 输出的推送合并器（任务级）。
     *
     * 一个任务内并行跑多个命令时，若每个工具各自持有合并器，推送频率会按命令数
     * 线性叠加（3 条并行命令 = 15Hz 全量快照 + 15Hz 渲染进程解析）。提升到任务级后，
     * 无论多少命令在输出，同一时刻只有一次推送在飞，期间只补发最新状态。
     */
    private live_feedback_coalescer = new LiveFeedbackCoalescer(() => this.sendSubscriptionFeedback());
    /** 文本片段完成回调，用于 channel 增量发送 - 当一个文本片段生成结束时调用（下一个片段创建时） */
    onTextPartComplete?: (text: string) => void;
    /** 全局任务管理器的状态 */
    task_manager_state: TaskManagerState;
    /** 与任务执行生命周期集成的可选领域功能。 */
    private _extensions: TaskExtensionManager;

    get extensions(): TaskExtensionManager {
        // 与 chat_context getter 同：懒加载任务不应在 ensureLoaded() 之前通过
        // extensions 访问内部状态。此处作为防御性检查，防止绕过保护的代码路径。
        // _loading 标志防止 ensureLoaded() → applyTaskJson() 内部的 extensions 访问触发递归。
        if (!this._fullyLoaded && !this._loading) {
            logger.warn(
                `extensions accessed on not-fully-loaded task ${this.task_id} — ` +
                    `this indicates a code path that bypasses ensureLoaded(). Forcing load.`
            );
            this.ensureLoaded();
        }
        return this._extensions;
    }
    /** stop() 被调用时直接 resolve 所有 waitUntilFinished 的等待者 */
    private _stopResolvers: (() => void)[] = [];
    /** 父任务被新消息中断时，仅唤醒允许转为后台执行的等待者 */
    private _parentInterruptResolvers: (() => void)[] = [];
    /** 用户在 GUI 点击"立即重试"时 resolve，跳过 waitForLLMRetryDelay 的剩余等待 */
    _retryNowResolver: (() => void) | null = null;
    /** LLM 重试等待窗口是否已经对前端可见 */
    _retryDelayPending: boolean = false;
    /**
     * 正在执行中的插队中断（移交后台是异步的，复用同一次执行避免重复标记中断）
     */
    private _interruptInFlight?: Promise<void>;
    /** 标记 processTaskTurn 是否正在运行，stop() 据此决定是否立即发送 feedback */
    private _turnRunning: boolean = false;
    /** Turn 代数计数器，用于防止旧 turn 的清理代码干扰 submitUserMessage 发起的新 turn。 */
    private _turnGeneration: number = 0;
    private _pluginAbortController = new AbortController();
    private _activeTurnMetadata?: RuntimeMetadata;
    private _activeModelRequestOptions?: TaskModelRequestOptions;
    private _subTaskCreatedListeners = new Set<(subTask: TaskState) => void>();
    private readonly activeTailCardSections = new Map<string, string>();
    /** Step 8F: task-local session memory 后台更新锁，避免同一 task 并发抽取。 */
    private _sessionMemoryUpdatePromise?: Promise<SessionMemoryUpdateResult>;
    private _taskReviewTimer?: ReturnType<typeof setTimeout>;
    private _taskReviewGeneration: number = 0;
    private _taskReviewMessageCount: number = 0;
    private _taskReviewStartMessageIndex: number = 0;
    private _taskReviewActive: boolean = false;
    private _taskReviewHooksRunning = 0;
    memoryReviewQueued = false;
    static TASK_REVIEW_IDLE_MS = 10 * 60 * 1000;
    /**
     * 单次工具移交的超时（毫秒）。
     *
     * 移交的正常语义是"把运行中的子任务交给后台管理器"，实现上都是同步完成；
     * 但 GUI 是等这次中断返回后才提交新消息的（见 taskManager:interruptForNewMessage），
     * 卡住的工具实现不能让用户的消息永远发不出去。
     */
    static readonly TOOL_DETACH_TIMEOUT_MS = 3000;

    get chat_context(): ChatContext {
        // 懒加载任务在 ensureLoaded() 之前不应访问 chat_context。
        // 所有修改路径（stop、interruptRunningTurn 等）在入口处已调用 ensureLoaded()，
        // 此处作为防御性检查，帮助在开发阶段尽早发现绕过保护的代码路径。
        // _loading 标志防止 ensureLoaded() → applyTaskJson() 内部的 chat_context 访问触发递归。
        if (!this._fullyLoaded && !this._loading) {
            logger.warn(
                `chat_context accessed on not-fully-loaded task ${this.task_id} — ` +
                    `this indicates a code path that bypasses ensureLoaded(). Forcing load.`
            );
            this.ensureLoaded();
        }
        return this._chat_context;
    }

    set chat_context(chatContext: ChatContext) {
        if (this._chat_context === chatContext) {
            return;
        }
        this._unbindChatContextMessageAppend?.();
        this._chat_context = chatContext;
        // 加载历史消息后，新 turn 的代次不能与已保存的消息重叠。
        for (const message of chatContext.messages) {
            if (!(message instanceof UserMessage || message instanceof AssistantMessage)) continue;
            this._turnGeneration = Math.max(this._turnGeneration, message.metadata?.execution?.generation ?? 0);
        }
        this.bindChatContextMessageAppend();
        if (this._taskReviewActive) {
            this.recordTaskMessageActivityForReview();
        }
    }

    ensureBenchmarkUsageLedger(): BenchmarkUsageLedger {
        if (!this.benchmark_usage) {
            this.benchmark_usage = new BenchmarkUsageLedger(this.task_id);
        }
        return this.benchmark_usage;
    }

    resolveBenchmarkUsageModelInfo(): { model?: string; provider?: string } {
        try {
            if (this.model) {
                const modelInstance = Setting.getInstance().getModelInstance(this.model, 'chat');
                if (modelInstance) {
                    return {
                        model: modelInstance.model_name,
                        provider: modelInstance.getProviderName()
                    };
                }
                return { model: this.model };
            }

            const defaultModel = Setting.getInstance().getDefaultModelInstance();
            if (!defaultModel) {
                return this.model ? { model: this.model } : {};
            }
            return {
                model: defaultModel.model_name,
                provider: defaultModel.getProviderName()
            };
        } catch {
            return this.model ? { model: this.model } : {};
        }
    }

    private withUsageTelemetry(modelRequestOptions?: TaskModelRequestOptions): TaskModelRequestOptions {
        const previousOnUsage = modelRequestOptions?.onUsage;
        return {
            ...modelRequestOptions,
            task: this,
            onUsage: async (usage, context) => {
                if (previousOnUsage) {
                    try {
                        await previousOnUsage(usage, context);
                    } catch (error) {
                        logger.warn(`task ${this.task_id}: upstream usage callback failed: ${errorToMessage(error)}`);
                    }
                }
                await this.recordUsageTelemetry(usage, context);
            }
        };
    }

    createUsageTelemetryRequestOptions(modelRequestOptions?: TaskModelRequestOptions): TaskModelRequestOptions {
        return this.withUsageTelemetry(modelRequestOptions);
    }

    private async recordUsageTelemetry(
        usage: Usage,
        context?: { requestType: UsageRequestType; model?: string; provider?: string }
    ): Promise<void> {
        const recordedAt = new Date();
        const nextSummary = addUsageToTaskSummary(this.usage_summary, usage, recordedAt);
        if (nextSummary) {
            this.usage_summary = nextSummary;
            this.persistLater();
        }

        const modelInfo = this.resolveBenchmarkUsageModelInfo();
        await recordTaskUsage({
            taskId: this.task_id,
            taskName: this.task_name,
            parentId: this.parent_id,
            taskCreatedAt: this.created_at,
            model: context?.model ?? modelInfo.model,
            provider: context?.provider ?? modelInfo.provider,
            requestType: context?.requestType,
            turn: this._currentTurn,
            usage,
            timestamp: recordedAt
        });
    }

    /**
     * 返回任务在浮窗等 UI 中展示所需的 token 用量快照：
     * - usage_summary：任务级累计用量（随请求完成叠加，与个人中心任务统计同源）；
     * - live：当前在途/最后一条 assistant 消息的实时用量（随流式逐 chunk 更新，
     *   与主界面消息级展示同源）。
     */
    getUsageSnapshot(): TaskUsageSnapshot | undefined {
        const snapshot: TaskUsageSnapshot = { usage_summary: this.usage_summary };
        if (this._fullyLoaded) {
            const last = this.chat_context.lastMessage();
            if (last instanceof AssistantMessage && last.usage) {
                snapshot.live = {
                    message_id: last.message_id,
                    // 与旧 timestamp 语义对齐：优先 turn 收尾时间（≈最后一次请求提交时刻），
                    // 无 finishAt 时回退 startAt，供浮窗「请求是否已提交」启发式使用
                    message_timestamp: last.metadata?.execution?.finishAt ?? last.metadata?.execution?.startAt,
                    usage: last.usage
                };
            }
        }
        return snapshot;
    }

    constructor(task_manager_state: TaskManagerState, parent_id: string | null = null) {
        this.task_manager_state = task_manager_state;
        this.parent_id = parent_id;
        this._extensions = new TaskExtensionManager(this);
        syncEvidenceCardTaskState(this);
        registerEvidenceCardTailcard(this);
        this.registerActiveTailCardSections();
        this.bindChatContextMessageAppend();
    }

    getTurnGeneration(): number {
        return this._turnGeneration;
    }

    /** Runtime admission token; a reload must not reuse a previous process's turn. */
    getSteeringTurnId(): string | null {
        return this.task_status === 'running' && this.inputQueue.accepting
            ? `${this.steeringSessionId}:${this._turnGeneration}`
            : null;
    }

    /** 标记本轮已通过工具向用户发出可见回复（turn 开始时由 processTaskTurn 重置）。 */
    markUserVisibleReply(): void {
        this.userVisibleReplySent = true;
    }

    isTurnRunning(): boolean {
        return this._turnRunning;
    }

    getActiveModelRequestOptions(): TaskModelRequestOptions | undefined {
        return this._activeModelRequestOptions;
    }

    onSubTaskCreated(listener: (subTask: TaskState) => void): () => void {
        this._subTaskCreatedListeners.add(listener);
        return () => this._subTaskCreatedListeners.delete(listener);
    }

    notifySubTaskCreated(subTask: TaskState): void {
        for (const listener of this._subTaskCreatedListeners) {
            try {
                listener(subTask);
            } catch (err) {
                logger.error(`task ${this.task_id}: subtask created listener failed: ${errorToMessage(err)}`);
            }
        }
    }

    async materializeExtensionPromptTurn(prompt: string, metadata: RuntimeMetadata, rawText?: string): Promise<void> {
        const effectiveMetadata =
            this.withTurnGenerationMetadata(metadata, metadata.execution?.generation ?? this._turnGeneration) ??
            metadata;
        await this.appendInternalUserMessage(prompt, effectiveMetadata, rawText);
        const assistantMessage = new AssistantMessage();
        assistantMessage.metadata = effectiveMetadata
            ? this.withAssistantTurnExecutionMetadata(effectiveMetadata)
            : undefined;
        this.chat_context.appendMessage(assistantMessage);
        this._activeTurnMetadata = effectiveMetadata;
    }

    private bindChatContextMessageAppend(): void {
        this._unbindChatContextMessageAppend = this._chat_context.onMessageAppend(() => {
            this.recordTaskMessageActivityForReview();
        });
    }

    /** 记录一次用户交互，使任务进入 onTaskReview 的空闲观察窗口。 */
    recordTaskInteraction(): void {
        if (this.parent_id !== null) {
            return;
        }
        if (!this._taskReviewActive) {
            this._taskReviewStartMessageIndex = this.chat_context.messages.length;
        }
        this._taskReviewActive = true;
        this.recordTaskMessageActivityForReview();
    }

    private recordTaskMessageActivityForReview(): void {
        if (!this._taskReviewActive) {
            return;
        }
        this._taskReviewMessageCount = this.chat_context.messages.length;
        this.scheduleTaskReview();
    }

    retainAvailableTaskUpdateSubscribers(context: string): void {
        this.subscribers = this.subscribers.filter((subscriber) => {
            try {
                if (subscriber.isAvailable()) return true;
            } catch (err) {
                logger.error(
                    `task update subscriber availability check failed for ${context} (${subscriber.subscription_id}): ${errorToMessage(err)}`
                );
            }
            this.releaseWaitingTaskView(subscriber);
            return false;
        });
    }

    get needsHtmlRender(): boolean {
        // Rendering is requested by the subscriber, including hosts supplied by another repository.
        return this.subscribers.some((subscriber) => subscriber.wantsHtmlRender);
    }

    private _taskUpdateSequence = 0;

    get taskUpdateSequence(): number {
        return this._taskUpdateSequence;
    }

    private publishChunkUpdate(chunkUpdate: TaskUpdateChunk, context: string): void {
        const sequence = ++this._taskUpdateSequence;
        for (const subscriber of this.subscribers) {
            try {
                subscriber.send(chunkUpdate, sequence);
            } catch (err) {
                logger.error(
                    `failed to publish ${context} to subscriber ${subscriber.subscription_id}: ${errorToMessage(err)}`
                );
            }
        }
    }

    publishTaskUpdate(chunkUpdate: TaskUpdateChunk, context: string): void {
        this.publishChunkUpdate(chunkUpdate, context);
    }

    private scheduleTaskReview(): void {
        this._taskReviewGeneration++;
        const generation = this._taskReviewGeneration;
        if (this._taskReviewTimer) {
            clearTimeout(this._taskReviewTimer);
        }
        this._taskReviewTimer = setTimeout(() => {
            this._taskReviewTimer = undefined;
            void this.fireTaskReviewIfIdle(generation).catch((err) => {
                logger.error(`task ${this.task_id}: onTaskReview hook failed: ${err}`);
            });
        }, TaskState.TASK_REVIEW_IDLE_MS);
        (this._taskReviewTimer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.();
    }

    private async fireTaskReviewIfIdle(generation: number): Promise<void> {
        if (!this._taskReviewActive || generation !== this._taskReviewGeneration) {
            return;
        }

        if (this.chat_context.messages.length !== this._taskReviewMessageCount) {
            this.recordTaskMessageActivityForReview();
            return;
        }

        this._taskReviewActive = false;
        this._taskReviewGeneration++;
        this._taskReviewHooksRunning++;
        try {
            await this.hooks.noticeOnTaskReview({ task: this, startMessageIndex: this._taskReviewStartMessageIndex });
        } finally {
            this._taskReviewHooksRunning--;
        }
    }

    get hasPendingTaskReview(): boolean {
        return this._taskReviewActive || this._taskReviewHooksRunning > 0 || this.memoryReviewQueued;
    }

    cancelPendingTaskReview(): void {
        this._taskReviewActive = false;
        this._taskReviewGeneration++;
        if (this._taskReviewTimer) {
            clearTimeout(this._taskReviewTimer);
            this._taskReviewTimer = undefined;
        }
    }

    /**
     * 获取当前任务的工作空间路径。
     */
    getWorkspace(): string {
        return this.harnessContext?.workspace || this.workspace || '';
    }

    getExecutionHost(): ExecutionHost {
        return this.harnessContext?.executionHost ?? { type: 'local' };
    }

    getAbortSignal(): AbortSignal {
        return this._pluginAbortController.signal;
    }

    private resetPluginAbortSignal(): void {
        this._pluginAbortController.abort();
        this._pluginAbortController = new AbortController();
    }

    /**
     * Task-local model aliases can outlive their config entry. In that case,
     * clear the override so subsequent LLM calls use the current global default.
     */
    ensureValidModelOrFallback(): string | undefined {
        if (!this.model) {
            return undefined;
        }

        const setting = Setting.getInstance();
        const data = setting.getData();
        if ((data.models ?? []).length === 0) {
            return this.model;
        }
        if (setting.getModelInstance(this.model, 'chat')) {
            return this.model;
        }

        const invalidModel = this.model;
        const defaultModel = data.default_model || '';
        const defaultAvailable = !!defaultModel && !!setting.getModelInstance(defaultModel, 'chat');
        this.model = undefined;
        if (this.task_manager_state.tasks.includes(this)) {
            this.persistLater();
        } else {
            this._dirty = true;
        }
        logger.warn(
            defaultAvailable
                ? `task ${this.task_id} model "${invalidModel}" not found, falling back to default model "${defaultModel}"`
                : `task ${this.task_id} model "${invalidModel}" not found, clearing task model override`
        );
        return undefined;
    }

    /**
     * 标记当前任务为脏并触发异步落盘。
     * TaskState 内部所有修改了持久化字段的路径都应调用此方法，而非直接 task_manager_state.save()。
     */
    persistLater(): void {
        this._dirty = true;
        this.task_manager_state.save();
    }

    static load(task_json_path: string, task_manager_state: TaskManagerState): TaskState {
        return deserializeTask(task_json_path, task_manager_state);
    }

    /**
     * 异步预读完整任务 JSON（分片解析，不阻塞事件循环）。
     *
     * 供异步入口（打开任务、getFullTask）在调用同步的 ensureLoaded() 之前先预读，
     * 使随后的 ensureLoaded() 直接消费已解析的对象，避免在主线程同步解析几十 MB 的任务文件。
     * 预读失败时不抛错也不标记损坏，留给 ensureLoaded() 按原有路径降级。
     */
    async preloadFullData(): Promise<void> {
        if (this._fullyLoaded) return;
        if (this._hasPreloadedTaskJson) return;
        const filePath = this._lazyFilePath;
        if (!filePath) return;
        if (this._preloadPromise) {
            await this._preloadPromise;
            return;
        }
        const generation = this._lazyGeneration;
        const promise = readTaskJsonAsync(filePath)
            .then((parsed) => {
                // 预读期间任务可能已被加载/卸载/换了路径：只接受仍属同一代懒加载壳的结果，
                // 否则会把旧文件内容塞进刚被保存并重新卸载的壳里（丢数据）
                if (this._fullyLoaded || this._lazyFilePath !== filePath || this._lazyGeneration !== generation) return;
                this._preloadedTaskJson = parsed;
                this._hasPreloadedTaskJson = true;
            })
            .catch(() => {
                // 读取/解析失败由 ensureLoaded() 统一走降级与告警
            });
        this._preloadPromise = promise;
        try {
            await promise;
        } finally {
            if (this._preloadPromise === promise) this._preloadPromise = undefined;
        }
    }

    /**
     * 懒加载：如果任务仅从索引加载了元数据，此时从磁盘读取完整 JSON 文件，
     * 填充 chat_context 等重字段。多次调用安全（已加载时为 no-op）。
     */
    ensureLoaded(): void {
        if (this._fullyLoaded) return;
        if (!this._lazyFilePath) return;
        this._loading = true;
        try {
            if (this._hasPreloadedTaskJson) {
                applyLoadedTaskJson(this, this._lazyFilePath, this._preloadedTaskJson);
            } else {
                loadFullTaskData(this, this._lazyFilePath);
            }
        } catch (err) {
            logger.warn(
                `failed to load full task data for ${this.task_id} from ${this._lazyFilePath}: ` +
                    `${(err as Error)?.message || String(err)}. Degrading to empty task state.`
            );
            this._corrupted = true;
            // 显式重置为干净的 ChatContext，确保后续访问不会拿到半初始化的脏数据。
            // （虽然 _chat_context 在字段声明处有 new ChatContext() 默认值，
            // 但此处显式重置可防止未来有人修改默认值后引入空指针崩溃。）
            this._chat_context = new ChatContext();
        } finally {
            this._loading = false;
            this._preloadedTaskJson = undefined;
            this._hasPreloadedTaskJson = false;
        }
        this._fullyLoaded = true;
        this.lastTaskMemoryActivityAt = Date.now();
        this._lazySimplifiedJSON = undefined;
        this._lazyFilePath = undefined;
    }

    /**
     * 旧任务内联图片的外置迁移（issue #341 阶段一）：load 路径是同步的，
     * 迁移以 fire-and-forget 方式在任务打开（getTaskLoadResult）时触发；同一任务
     * 单飞，返回可等待的迁移 Promise（迁移完成后脏任务会在下一次落盘时瘦身）。
     */
    pendingImageMigration(): Promise<number> {
        // 提交接缝（processToolCall）负责新产生的图片，本实例完成过检查后无需重复全量遍历
        if (this._imageMigrationDone) {
            return Promise.resolve(0);
        }
        if (!this._imageMigrationPromise) {
            const migration = migrateInlineToolResultImages(this)
                .catch((error) => {
                    logger.warn(`inline image migration failed for task ${this.task_id}: ${error}`);
                    return 0;
                })
                .then((migrated) => {
                    this._imageMigrationDone = true;
                    return migrated;
                });
            this._imageMigrationPromise = migration;
            // 完成后解除占用：unload 的迁移守卫只在迁移进行中生效
            void migration.then(
                () => {
                    if (this._imageMigrationPromise === migration) {
                        this._imageMigrationPromise = undefined;
                    }
                },
                () => {
                    if (this._imageMigrationPromise === migration) {
                        this._imageMigrationPromise = undefined;
                    }
                }
            );
        }
        return this._imageMigrationPromise;
    }

    /**
     * 卸载任务：ensureLoaded() 的逆操作。
     *
     * 将重量级字段写回磁盘后清空，使任务回到轻量壳状态（_fullyLoaded=false），
     * 下次访问时再经 ensureLoaded() 从磁盘重新加载。用于在前台关闭/驱逐任务视图时
     * 回收 main 进程内存：长会话的 chat_context（含全部消息与工具结果）加载后常驻，
     * 仅靠启动时的懒加载无法回收。
     *
     * 以下情况跳过卸载：
     * - 任务未处于终态：running / waiting 是活跃态（waitUntilFinished、goal 调度、
     *   子任务队列都以其为准），后台流程仍可能读写任务状态；failed 与 stopped
     *   一样是终态，可以安全卸载；
     * - 消息队列非空：队列仅存于内存，清空会静默丢弃待发送内容；
     * - 存在 waitUntilFinished 等待者：清空状态会让等待方拿到空数据；
     * - turn 收尾仍在进行（_turnRunning）：状态翻转为 stopped 后、收尾写回
     *   （finished_at / persistLater / 订阅反馈）完成前隔着 await，此时卸载会让
     *   收尾写回落在 lazy shell 上被丢弃，扩展 afterTurnFinished hook 也会跑在
     *   已重置的状态上；
     * - 会话记忆抽取 / 手动压缩等后台异步流程仍在进行：它们完成后的写回会把
     *   lazy shell 标脏（被 saveSync 防御路径丢弃，导致结果丢失），且流程内部
     *   访问 chat_context 会立即把刚释放的数据重新加载回来；
     * - 已是懒加载壳：无需重复卸载。
     *
     * 顺序约束：必须先把未落盘的修改写回磁盘（此刻 _fullyLoaded 仍为 true），
     * 再清空重字段，最后置 _fullyLoaded=false。否则 TaskManagerState 的落盘过滤
     * （_dirty && _fullyLoaded）会跳过本任务，导致数据丢失。
     *
     * @returns 是否实际执行了卸载
     */
    unload(): boolean {
        if (!this._fullyLoaded || this.isTaskMemoryRetained) return false;
        if (this.task_status !== 'stopped' && this.task_status !== 'failed' && !this.isEmptyWaitingTask) return false;
        if (this.message_queue.length > 0) return false;
        if (this._stopResolvers.length > 0 || this._parentInterruptResolvers.length > 0) return false;
        if (this._turnRunning || this._interruptInFlight) return false;
        if (this._sessionMemoryUpdatePromise) return false;
        if (this._compactPromise || this.compactProgress) return false;
        // 图片外置迁移进行中：迁移完成后会 persistLater，先卸载会让写回落在
        // lazy shell 上（被落盘过滤丢弃），等迁移结束再卸载。
        if (this._imageMigrationPromise) return false;

        // 1) 先落盘：此刻 _fullyLoaded 仍为 true，脏数据才会被写入。
        if (this._dirty) {
            this.task_manager_state.saveSync();
            if (this._dirty) return false;
        }

        // 2) 生成当前元数据缓存，供卸载后 toSimplifiedJSON()/toIndexJSON() 直接返回。
        //    必须在清空 chat_context 之前完成（completion_status 依赖消息历史）。
        const lazySimplifiedJSON = this.toIndexJSON();
        const taskFilePath = path.join(getTaskDirectory(), `${this.task_id}.json`);

        // 3) 清理运行期资源与重量级字段。
        // 活跃视图会阻止换出；其余视图订阅已经失效，不能留在任务壳上。
        this.subscribers = this.subscribers.filter((subscriber) => {
            if (!subscriber.keepsTaskMemoryLoaded) return true;
            this.releaseWaitingTaskView(subscriber);
            return false;
        });
        this.cancelPendingTaskReview();
        this.extensions.unload();
        this.inputQueue.restore([]);
        this.chat_context = new ChatContext();
        this.file_read_state.clear();
        this.tool_result_replacement_state = ToolResultReplacementStates.create();
        this.auto_compact_state = AutoCompactStates.create();
        this.microcompact_state = MicrocompactStates.create();
        this.session_memory_state = SessionMemoryStates.create();
        this.benchmark_usage = undefined;
        this.evidencecard_state = createEvidenceCardState(false);
        this.agent_system_prompt = undefined;
        this.profiler = null;

        // 4) 切回懒加载壳状态。
        //    代次自增使在途的 preloadFullData() 结果失效（否则旧内容会被塞回这个新壳）。
        this._lazyGeneration += 1;
        this._preloadedTaskJson = undefined;
        this._hasPreloadedTaskJson = false;
        this._preloadPromise = undefined;
        this._lazyFilePath = taskFilePath;
        this._lazySimplifiedJSON = lazySimplifiedJSON;
        this._fullyLoaded = false;
        this._dirty = false;
        return true;
    }

    get hasTaskViewSubscriber(): boolean {
        const expiresBefore = Date.now() - TASK_VIEW_HEARTBEAT_TIMEOUT_MS;
        return this.subscribers.some(
            (subscriber) =>
                subscriber.keepsTaskMemoryLoaded &&
                subscriber.taskViewHeartbeatAt !== undefined &&
                subscriber.taskViewHeartbeatAt > expiresBefore &&
                subscriber.isAvailable()
        );
    }

    recordTaskViewHeartbeat(subscriber: BaseTaskUpdateSubscriber): void {
        subscriber.taskViewHeartbeatAt = Date.now();
        this.lastTaskMemoryActivityAt = subscriber.taskViewHeartbeatAt;
        if (this.task_status === 'waiting') {
            subscriber.waitingTaskViewProtected = true;
            this.task_manager_state.recordWaitingTaskView(
                this,
                subscriber.subscription_id,
                () => subscriber.waitingTaskViewProtected && this.task_status === 'waiting'
            );
        } else {
            this.releaseWaitingTaskView(subscriber);
        }
    }

    private releaseWaitingTaskView(subscriber: BaseTaskUpdateSubscriber): void {
        if (!subscriber.waitingTaskViewProtected) return;
        subscriber.waitingTaskViewProtected = false;
        this.task_manager_state.releaseWaitingTaskView(this, subscriber.subscription_id);
    }

    get isEmptyWaitingTask(): boolean {
        return !this.hasPersistableTaskInput && this.message_queue.length === 0;
    }

    get hasPersistableTaskInput(): boolean {
        return (
            this.task_status !== 'waiting' ||
            this.chat_context.messages.length > 0 ||
            this.inputQueue.hasPending ||
            this.inputQueue.returnedSnapshot().length > 0
        );
    }

    get isTaskMemoryRetained(): boolean {
        return this._taskMemoryRetainers > 0 || this.hasTaskViewSubscriber;
    }

    withTaskMemoryRetained<T>(operation: () => Promise<T>): Promise<T> {
        this._taskMemoryRetainers++;
        const release = () => {
            this._taskMemoryRetainers--;
        };
        try {
            const pending = operation();
            void pending.then(release, release);
            return pending;
        } catch (error) {
            release();
            return Promise.reject(error);
        }
    }

    withTaskInputRetained<T>(
        operation: () => Promise<T>,
        onUnavailable: () => T = () => {
            throw new Error(t('chat.submit.taskUnavailable'));
        }
    ): Promise<T> {
        return this.withTaskMemoryRetained(async () => {
            const submit = async () => {
                if (!this.task_manager_state.isTaskAvailable(this)) return onUnavailable();
                const result = await operation();
                return this.task_manager_state.isTaskAvailable(this) ? result : onUnavailable();
            };
            if (this.task_status !== 'waiting') return submit();
            const unavailable = (error: unknown) => {
                if (!isTaskIndexLocked(error))
                    logger.warn(`Failed to protect input for task ${this.task_id}: ${error}`);
                return onUnavailable();
            };
            let protection: NonNullable<TaskState['_waitingSubmissionProtection']>;
            try {
                protection = this._waitingSubmissionProtection ??= {
                    lease: this.task_manager_state.protectWaitingTaskSubmission(this),
                    users: 0
                };
            } catch (error) {
                return unavailable(error);
            }
            protection.users++;
            let release: (() => void) | undefined;
            try {
                try {
                    release = protection.lease instanceof Promise ? await protection.lease : protection.lease;
                } catch (error) {
                    return unavailable(error);
                }
                return release ? await submit() : onUnavailable();
            } finally {
                protection.users--;
                if (protection.users === 0) {
                    this._waitingSubmissionProtection = undefined;
                    if (release) {
                        if (
                            !this._firstInputPersisted &&
                            this.hasPersistableTaskInput &&
                            !this._releaseWaitingSubmissionProtection
                        ) {
                            // The first turn can return before its throttled save reaches disk.
                            this._releaseWaitingSubmissionProtection = release;
                        } else {
                            release();
                        }
                    }
                }
            }
        });
    }

    recordFirstInputPersisted(): void {
        this._firstInputPersisted = true;
        this._releaseWaitingSubmissionProtection?.();
        this._releaseWaitingSubmissionProtection = undefined;
    }

    toSimplifiedJSON(): SimplifiedTaskSnapshot {
        if (!this._fullyLoaded && this._lazySimplifiedJSON) {
            return this._lazySimplifiedJSON;
        }
        return serializeTaskSimplified(this);
    }

    toIndexJSON(): SimplifiedTaskSnapshot {
        if (!this._fullyLoaded && this._lazySimplifiedJSON) {
            return normalizeTaskIndexEntry(this._lazySimplifiedJSON);
        }
        return serializeTaskForIndex(this);
    }

    getTaskCompletionStatus(): TaskCompletionStatus | null {
        const messages = this.chat_context.messages;
        for (let i = messages.length - 1; i >= 0; i--) {
            const message = messages[i];
            if (!(message instanceof AssistantMessage)) continue;
            const content = Array.isArray(message.content) ? message.content : [];
            for (let j = content.length - 1; j >= 0; j--) {
                const part = content[j];
                if (!part || part.type !== 'tool_call') continue;
                const toolcalls = Array.isArray(part.toolcalls) ? part.toolcalls : [];
                for (let k = toolcalls.length - 1; k >= 0; k--) {
                    const toolcall = toolcalls[k];
                    if (!toolcall) continue;
                    if (toolcall.tool_name !== ATTEMPT_COMPLETION_TOOL_NAME || !toolcall.args_object) continue;
                    const args = toolcall.args_object;
                    if (args.type === 'success' || args.type === 'fail' || args.type === 'ask') {
                        return args.type;
                    }
                    if ('success' in args) {
                        return args.success === true ? 'success' : 'fail';
                    }
                }
            }
        }
        return null;
    }

    /**
     * 最后一条 assistant 消息是否以错误 part 收尾（模型服务错误等不可恢复错误的
     * 终止特征，见 completion 错误路径的 appendError）。hook 拒绝后 turn 继续时
     * 会追加新的 assistant 消息，因此该判断只反映最终一轮的结局。
     */
    private lastAssistantMessageEndsWithError(): boolean {
        const messages = this.chat_context.messages;
        for (let i = messages.length - 1; i >= 0; i--) {
            const message = messages[i];
            if (!(message instanceof AssistantMessage)) continue;
            const content = message.content;
            const last = content.length > 0 ? content[content.length - 1] : undefined;
            return last?.type === 'error';
        }
        return false;
    }

    /**
     * 从 chat_context 实时反推本会话已加载的 skill 列表（供安全网关拦截归因）。
     *
     * 取代原先持久化的 loadedSkills 字段。每条 LoadSkill 工具调用（含 LLM 主动调用
     * 与 /skillname 预加载两条路径，二者在 chat_context 中均记为 tool_name
     * 'skill-manager-LoadSkill'，见 skill.ts:369/977、tasks.ts:1703）都会在
     * chat_context 留下一条 ToolCall，其 args_object 携带 {bundleName, skillName}；
     * turn 取自所在 AssistantMessage 的 execution.generation。
     *
     * 相对旧字段的两点改进：
     * 1. /skillname 预加载路径不再漏记（旧 loadedSkills 从不 push 该路径）；
     * 2. 回退（rewindToUserMessage/rewindMessages 只 splice chat_context）后自动同步——
     *    旧字段会残留已被回退掉的幽灵 skill，此处随 chat_context 自然变短。
     *
     * @returns 按 chat_context 出现顺序、去重后的已加载 skill（含加载 turn）
     */
    getLoadedSkillsFromContext(): Array<{ bundleName: string; skillName: string; turn: number }> {
        const result: Array<{ bundleName: string; skillName: string; turn: number }> = [];
        const seen = new Set<string>();
        for (const message of this.chat_context.messages) {
            if (!(message instanceof AssistantMessage)) continue;
            const turn = message.metadata?.execution?.generation ?? 0;
            const content = Array.isArray(message.content) ? message.content : [];
            for (const part of content) {
                if (!part || part.type !== 'tool_call') continue;
                const toolcalls = Array.isArray(part.toolcalls) ? part.toolcalls : [];
                for (const tc of toolcalls) {
                    if (!tc) continue;
                    // tool_name 两条路径均写 'skill-manager-LoadSkill'；兼容个别 provider
                    // 可能返回裸名 'LoadSkill'（参考 hook.ts:511 的 endsWith 范式）。
                    if (tc.tool_name !== 'LoadSkill' && !tc.tool_name.endsWith('-LoadSkill')) continue;
                    let args: any = tc.args_object;
                    if (!args && tc.args_string) {
                        try {
                            args = parseJsonWithRepair(tc.args_string);
                        } catch {
                            continue;
                        }
                    }
                    const bundleName = args?.bundleName;
                    const skillName = args?.skillName;
                    if (typeof bundleName !== 'string' || typeof skillName !== 'string') continue;
                    const key = `${bundleName}/${skillName}`;
                    if (seen.has(key)) continue; // 去重，对应 skill.ts:453 旧逻辑
                    seen.add(key);
                    result.push({ bundleName, skillName, turn });
                }
            }
        }
        return result;
    }

    toJSON() {
        return serializeTask(this);
    }

    /** 仅包含前端渲染所需的字段（不含 args_string / result 等大字段） */
    toRenderJSON() {
        return serializeTaskForRender(this);
    }

    getTaskChanges(): TaskChangesResult {
        return getTaskChangesFromTask(this);
    }

    setSystemPrompt(prompt: string) {
        if (this.custom_system_prompt === prompt) {
            this.updateEffectiveSystemPrompt();
            return;
        }
        this.custom_system_prompt = prompt;
        this.updateEffectiveSystemPrompt();
        if (this.task_manager_state.tasks.includes(this)) {
            this.persistLater();
        } else {
            this._dirty = true;
        }
    }

    refreshEvidenceCardFeatureState(): boolean {
        return syncEvidenceCardTaskState(this);
    }

    resetEvidenceCardState(): void {
        const enabled = this.refreshEvidenceCardFeatureState();
        this.evidencecard_state = createEvidenceCardState(enabled, getEvidenceCardSettings(enabled).globalBudgetTokens);
    }

    /**
     * 向 chat_context 追加一条内部用户消息（用户不可见），并通知前端。
     */
    async appendInternalUserMessage(content: string, metadata?: RuntimeMetadata, rawText?: string): Promise<void> {
        this.appendInternalUserMessageToContext(content, metadata, rawText);
        await this.sendSubscriptionFeedback();
    }

    listFrontendTailCardSections(): TailCardSectionEntry[] {
        return Array.from(this.activeTailCardSections, ([id, content]) => ({ id, content }));
    }

    setFrontendTailCardSection(id: string, content: string): void {
        if (id === '') {
            throw new TypeError('id must not be empty');
        }
        if (content === '') {
            throw new TypeError('content must not be empty');
        }
        this.activeTailCardSections.set(id, content);
    }

    removeFrontendTailCardSection(id: string): void {
        this.activeTailCardSections.delete(id);
    }

    private registerActiveTailCardSections(): void {
        this.hooks.onTailcardGenerate(() => {
            const content = Array.from(this.activeTailCardSections.values())
                .map((section) => section.trim())
                .filter(Boolean)
                .join('\n\n');
            return content.length > 0 ? { id: 'task-tail-card-sections', content, priority: 100 } : undefined;
        });
    }

    private appendInternalUserMessageToContext(
        content: string,
        metadata?: RuntimeMetadata,
        rawText?: string,
        before?: AssistantMessage
    ): UserMessage {
        const userMessage = new UserMessage(content);
        userMessage.internal = true;
        userMessage.rawText = rawText;
        userMessage.metadata = metadata;
        this.chat_context.appendMessage(userMessage, before);
        return userMessage;
    }

    /**
     * 语言切换提醒：系统当前有效语言（getLocale() 的解析结果，'auto' 已解析为具体语言）
     * 与本任务记录的 currentLocale 不一致时（含首条消息，此时 currentLocale 为 undefined），
     * 在即将追加的用户消息之前插入一条对用户不可见的 internal user message，
     * 引导模型后续使用新语言回复，然后更新 currentLocale。语言未变化时不产生任何消息。
     * 文案为 LLM 协议文本，对用户不可见，不参与本地化。
     */
    private maybeInjectLocaleChangeReminder(): void {
        const locale = getLocale();
        if (locale === this.currentLocale) return;
        const displayName = formatLocaleDisplayName(locale);
        const reminder =
            `<system-reminder>The system language is now ${displayName} (${locale}); ` +
            `please respond with ${displayName} language in the following conversation.</system-reminder>`;
        this.appendInternalUserMessageToContext(reminder, { origin: { source: 'system', reason: 'locale_change' } });
        this.currentLocale = locale;
    }

    getNextTurnGeneration(): number {
        return this._turnGeneration + 1;
    }

    private getTurnId(generation: number): string {
        return `${this.task_id}:${generation}`;
    }

    private withTurnGenerationMetadata(
        metadata: RuntimeMetadata | undefined,
        generation: number
    ): RuntimeMetadata | undefined {
        if (!metadata) return undefined;
        return {
            ...metadata,
            execution: {
                ...metadata.execution,
                turnId: metadata.execution?.turnId ?? this.getTurnId(generation),
                generation
            }
        };
    }

    /** 为一条新建的 assistant 消息补齐 turn 级 execution 元数据（startAt 立即固化，finishAt 由 turn 收尾回填）。 */
    private withAssistantTurnExecutionMetadata(metadata: RuntimeMetadata | undefined): RuntimeMetadata {
        const base = metadata ?? {};
        return {
            ...base,
            execution: {
                ...base.execution,
                startAt: base.execution?.startAt ?? Date.now()
            }
        };
    }

    /**
     * turn 收尾时为本 turn 的所有 assistant 消息固化 finishAt。
     * 多轮工具循环共享同一条 assistant 消息，finishAt 记录整个 turn 的结束点，
     * 配合 startAt 即可得到"本轮耗时"；仅处理当前 generation 的消息，不触碰历史 turn。
     */
    private finalizeTurnFinishAt(myGeneration: number): void {
        for (const message of this.chat_context.messages) {
            if (!(message instanceof AssistantMessage)) continue;
            const execution = message.metadata?.execution;
            if (!execution || execution.finishAt !== undefined) continue;
            if (execution.generation !== undefined && execution.generation !== myGeneration) continue;
            message.metadata = {
                ...message.metadata,
                execution: { ...execution, finishAt: Date.now() }
            };
        }
    }

    applyRuntimeMetadataToAssistant(assistantMessage: AssistantMessage, metadata?: RuntimeMetadata): void {
        const effective = metadata ?? assistantMessage.metadata ?? this._activeTurnMetadata;
        if (!effective) return;
        assistantMessage.metadata = effective;
        for (const part of assistantMessage.content) {
            if (part.type !== 'tool_call') continue;
            for (const toolCall of part.toolcalls) {
                toolCall.metadata = {
                    ...effective,
                    origin: toolCall.metadata?.origin ?? effective.origin,
                    execution: {
                        ...effective.execution,
                        ...toolCall.metadata?.execution
                    }
                };
            }
        }
    }

    async startInternalTurn(options: StartInternalTurnOptions): Promise<void> {
        await this.task_manager_state.refreshLazyTaskSystemPrompt(this);
        const generation = ++this._turnGeneration;
        this.inputQueue.accepting = true;
        const metadata = this.withTurnGenerationMetadata(options.metadata, generation);
        this._activeTurnMetadata = metadata;
        // 内部 turn 不由任何用户入口发起，一律沿用任务默认 provider。
        this._turnInteractionBinding = null;
        const allToolsets = await this.buildToolsets();
        await this.rebuildSystemPrompt(allToolsets);
        this.task_status = 'running';
        this.resetPluginAbortSignal();
        this.started_at = new Date();
        this.updated_at = new Date();
        this.stop_requested_by_user = false;
        this.finished_at = undefined;
        this.finished_successfully = false;
        this.waiting_for_reply = false;
        this.clearRuntimeInterruptForNewTurn();
        this.publishInputQueue();
        this.task_manager_state.moveTaskToEnd(this);
        this.persistLater();
        this.task_manager_state.publishTaskListUpdate();

        const userMessage = this.appendInternalUserMessageToContext(options.prompt, metadata, options.rawText);
        for (let i = 0; i < userMessage.content.length; i++) {
            await this.sendSubscriptionFeedback(i);
        }

        const assistantMessage = new AssistantMessage();
        assistantMessage.metadata = this.withAssistantTurnExecutionMetadata(metadata);
        this.chat_context.appendMessage(assistantMessage);

        // 内部 turn 不挂载交互工具，同时要清掉上一个交互 turn 残留的受控工具集
        this.syncManagedToolsets(allToolsets);

        logger.info(`internal turn started for task ${this.task_id} (${options.source})`);
        this.processTaskTurn({
            generation,
            modelRequestOptions: this.withUsageTelemetry()
        });
    }

    rewindMessages(
        count: number,
        source: string = 'system'
    ): Array<UserMessage | AssistantMessage | CompactSeparatorMessage> {
        const actualCount = Math.min(Math.max(0, count), this.chat_context.messages.length);
        if (actualCount === 0) {
            return [];
        }
        const removed = this.chat_context.messages.splice(this.chat_context.messages.length - actualCount, actualCount);
        this.extensions.onHistoryMutation(source);
        this.resetEvidenceCardState();
        this.persistLater();
        return removed;
    }

    redoMessages(
        messages: Array<UserMessage | AssistantMessage | CompactSeparatorMessage>,
        source: string = 'system'
    ): void {
        if (messages.length === 0) {
            return;
        }
        this.chat_context.messages.push(...messages);
        this.extensions.onHistoryMutation(source);
        this.resetEvidenceCardState();
        this.persistLater();
    }

    async rewindToUserMessage(
        messageId: string,
        options: { resubmit?: boolean; source?: string; overrideMessageText?: string } = {}
    ): Promise<{ removedCount: number; resubmitted: boolean; userMessageText: string }> {
        const idx = this.chat_context.messages.findIndex(
            (message) => message.role === 'user' && message.message_id === messageId
        );
        if (idx === -1) {
            throw new Error(`user message ${messageId} not found`);
        }

        const userMessage = this.chat_context.messages[idx] as UserMessage;
        const messageText = options.overrideMessageText ?? (userMessage.rawText || userMessage.getPlainText());
        const imageDataUris = userMessage.content
            .filter((part): part is ImageMessagePart => part.type === 'image_url')
            .map((part) => part.image_url.url);
        const attachedFilePaths = userMessage.content
            .filter((part): part is FileMessagePart => part.type === 'file')
            .map((part) => part.path);

        const removedCount = await this.truncateMessagesFrom(idx, options.source ?? 'system');

        if (options.resubmit) {
            if (attachedFilePaths.length > 0) {
                await this.attachFiles(attachedFilePaths);
            }
            // 回退重发由用户在 GUI/TUI 主动触发，属于交互式 turn，需挂载 askUser 等交互工具。
            // 原消息若是内部消息（如"从这里继续对话"注入的接续提示），重发后仍保持不可见，
            // 否则一次"重新生成"就会把隐藏消息变成用户可见气泡。
            await this.submitUserMessage(messageText, {
                imageDataUris,
                interactive: true,
                ...(userMessage.internal === true ? { internal: true } : {})
            });
        }

        return { removedCount, resubmitted: options.resubmit === true, userMessageText: messageText };
    }

    /**
     * 截断到指定消息之后（保留该消息本身），返回被移除的消息数。
     * 供 GUI"从这里继续对话"在非链尾消息上重放：先清掉这条消息之后的内容，
     * 再以内部用户消息接续，语义与用户消息的"从这里继续对话"一致。
     */
    async rewindAfterMessage(messageId: string, source: string = 'system'): Promise<number> {
        // chat_context.messages 是 UserMessage | AssistantMessage | CompactSeparatorMessage，
        // compact 边界消息没有 message_id，必须先按 role 收窄再取 id
        const idx = this.chat_context.messages.findIndex(
            (message) => message.role !== 'compact_separator' && message.message_id === messageId
        );
        if (idx === -1) {
            throw new Error(`message ${messageId} not found`);
        }
        if (idx === this.chat_context.messages.length - 1) return 0;
        return this.truncateMessagesFrom(idx + 1, source);
    }

    /** 从 index 起删除后续消息，并把任务收敛到 stopped（与 rewind 的副作用保持一致）。 */
    private async truncateMessagesFrom(index: number, source: string): Promise<number> {
        const removedCount = this.chat_context.messages.length - index;
        if (removedCount <= 0) return 0;
        if (this.task_status !== 'stopped') {
            this.stop('user');
        }
        this.chat_context.messages.splice(index);
        this.extensions.onHistoryMutation(source);
        this.resetEvidenceCardState();
        this.task_status = 'stopped';
        this.stop_requested_by_user = false;
        this.finished_at = new Date();
        this.finished_successfully = false;
        this.waiting_for_reply = false;
        this.persistLater();
        this.task_manager_state.publishTaskListUpdate();
        // 触发 onTaskRevert 钩子
        await this.hooks.noticeOnTaskRevert({ task: this });
        return removedCount;
    }

    getSynchronizedToolResultReplacementState(): ToolResultReplacementState {
        this.tool_result_replacement_state = ToolResultReplacementStates.synchronize(
            this.tool_result_replacement_state,
            this.chat_context
        );
        return this.tool_result_replacement_state;
    }

    getAutoCompactState(): AutoCompactState {
        return AutoCompactStates.clone(this.auto_compact_state);
    }

    setAutoCompactState(state: AutoCompactState) {
        Object.assign(this.auto_compact_state, AutoCompactStates.clone(state));
        this.persistLater();
    }

    recordAutoCompactAttempt(at: Date = new Date()) {
        this.auto_compact_state = AutoCompactStates.recordAttempt(this.auto_compact_state, at);
        return this.auto_compact_state;
    }

    recordAutoCompactFailure(reason?: string, at: Date = new Date()) {
        this.auto_compact_state = AutoCompactStates.recordFailure(this.auto_compact_state, at, reason);
        return this.auto_compact_state;
    }

    recordAutoCompactSuccess(at: Date = new Date()) {
        this.auto_compact_state = AutoCompactStates.recordSuccess(this.auto_compact_state, at);
        return this.auto_compact_state;
    }

    resetAutoCompactState() {
        this.auto_compact_state = AutoCompactStates.create();
        return this.auto_compact_state;
    }

    getMicrocompactState(): MicrocompactState {
        return MicrocompactStates.clone(this.microcompact_state);
    }

    setMicrocompactState(state: MicrocompactState) {
        this.microcompact_state = MicrocompactStates.clone(state);
    }

    resetMicrocompactState() {
        this.microcompact_state = MicrocompactStates.create();
        return this.microcompact_state;
    }

    recordMicrocompactAssistantCompleted(at: Date = new Date()) {
        this.microcompact_state = MicrocompactStates.recordAssistantCompleted(this.microcompact_state, at);
        return this.microcompact_state;
    }

    getSessionMemoryState(): SessionMemoryState {
        return SessionMemoryStates.clone(this.session_memory_state);
    }

    setSessionMemoryState(state: SessionMemoryState) {
        this.session_memory_state = SessionMemoryStates.clone(state);
    }

    resetSessionMemoryState() {
        this.session_memory_state = SessionMemoryStates.create();
        return this.session_memory_state;
    }

    getFileReadState(): FileReadStateCache {
        return this.file_read_state;
    }

    resetFileReadState(): void {
        this.file_read_state = new FileReadStateCache();
    }

    private buildSkippedSessionMemoryUpdateResult(
        decision: SessionMemoryExtractionDecision
    ): SessionMemoryUpdateResult {
        return {
            updated: false,
            skipped: true,
            state: SessionMemoryStates.clone(this.session_memory_state),
            stateChanged: false,
            decision
        };
    }

    private saveSessionMemoryStateSafely() {
        try {
            this.persistLater();
        } catch (error) {
            logger.warn(
                `[Compact Step8F] failed to persist session memory state for task ${this.task_id}: ` +
                    errorToMessage(error)
            );
        }
    }

    private async runSessionMemoryUpdateAfterCompletion(
        options: UpdateSessionMemoryOptions,
        initialDecision: SessionMemoryExtractionDecision
    ): Promise<SessionMemoryUpdateResult> {
        try {
            const model = this.ensureValidModelOrFallback();
            logCompactInfo(this.task_id, {
                source: 'tasks',
                event: 'session_memory_update_starting',
                message:
                    `[Compact Step8F] session memory update starting for task ${this.task_id}: ` +
                    `reason=${initialDecision.reason}, tokens=${initialDecision.currentTokens}, ` +
                    `delta=${initialDecision.tokensSinceLastExtraction}, ` +
                    `toolCalls=${initialDecision.toolCallsSinceLastExtraction}`,
                data: {
                    reason: initialDecision.reason,
                    currentTokens: initialDecision.currentTokens,
                    tokensSinceLastExtraction: initialDecision.tokensSinceLastExtraction,
                    toolCallsSinceLastExtraction: initialDecision.toolCallsSinceLastExtraction
                }
            });

            const result = await updateSessionMemoryFromChatContext(
                this.chat_context,
                this.task_id,
                model,
                this.session_memory_state,
                options
            );

            this.setSessionMemoryState(result.state);
            if (result.stateChanged) {
                this.saveSessionMemoryStateSafely();
            }

            logCompactInfo(this.task_id, {
                source: 'tasks',
                event: 'session_memory_update_completed',
                message:
                    `[Compact Step8F] session memory update completed for task ${this.task_id}: ` +
                    `updated=${result.updated}, skipped=${result.skipped}, ` +
                    `reason=${result.decision.reason}, error=${result.error ?? 'none'}`,
                data: {
                    updated: result.updated,
                    skipped: result.skipped,
                    reason: result.decision.reason,
                    error: result.error ?? 'none'
                }
            });

            return result;
        } catch (error) {
            const failureState = SessionMemoryStates.recordExtractionFailure(this.session_memory_state, error);
            this.setSessionMemoryState(failureState);
            this.saveSessionMemoryStateSafely();

            const message = errorToMessage(error);
            logger.warn(`[Compact Step8F] session memory update failed for task ${this.task_id}: ${message}`);

            return {
                updated: false,
                skipped: false,
                state: failureState,
                stateChanged: true,
                decision: initialDecision,
                error: message
            };
        }
    }

    maybeUpdateSessionMemoryAfterCompletion(
        options: UpdateSessionMemoryOptions = {}
    ): Promise<SessionMemoryUpdateResult> {
        if (this._sessionMemoryUpdatePromise) {
            logCompactInfo(this.task_id, {
                source: 'tasks',
                event: 'session_memory_update_already_running',
                message: `[Compact Step8F] session memory update already running for task ${this.task_id}`
            });
            return this._sessionMemoryUpdatePromise;
        }

        const decision = shouldExtractSessionMemory(this.chat_context, this.session_memory_state, options);
        if (!options.force && !decision.shouldExtract) {
            logCompactInfo(this.task_id, {
                source: 'tasks',
                event: 'session_memory_update_skipped',
                message:
                    `[Compact Step8F] session memory update skipped for task ${this.task_id}: ` +
                    `reason=${decision.reason}, tokens=${decision.currentTokens}, ` +
                    `delta=${decision.tokensSinceLastExtraction}, ` +
                    `toolCalls=${decision.toolCallsSinceLastExtraction}`,
                data: {
                    reason: decision.reason,
                    currentTokens: decision.currentTokens,
                    tokensSinceLastExtraction: decision.tokensSinceLastExtraction,
                    toolCallsSinceLastExtraction: decision.toolCallsSinceLastExtraction
                }
            });
            return Promise.resolve(this.buildSkippedSessionMemoryUpdateResult(decision));
        }

        const updatePromise = this.runSessionMemoryUpdateAfterCompletion(options, decision);
        this._sessionMemoryUpdatePromise = updatePromise;
        void updatePromise.finally(() => {
            if (this._sessionMemoryUpdatePromise === updatePromise) {
                this._sessionMemoryUpdatePromise = undefined;
            }
        });

        return updatePromise;
    }

    private scheduleSessionMemoryUpdateAfterCompletion(modelRequestOptions?: TaskModelRequestOptions) {
        void this.maybeUpdateSessionMemoryAfterCompletion({ requestOptions: modelRequestOptions }).catch((error) => {
            logger.warn(
                `[Compact Step8F] unexpected session memory scheduler failure for task ${this.task_id}: ` +
                    errorToMessage(error)
            );
        });
    }

    async attachToolset(toolset: BaseToolset) {
        logger.info(`attaching toolset ${toolset.name} to task ${this.task_id}`);
        this.chat_context.toolsets.set(toolset.name, toolset);
    }

    async setExecutionHost(host: ExecutionHost): Promise<void> {
        this.harnessContext.executionHost = host;
        if (host.type === 'node') {
            this.executionNodeId = host.nodeId;
            this.executionNodeLabel = host.nodeLabel;
        } else {
            this.executionNodeId = undefined;
            this.executionNodeLabel = undefined;
        }
        this.persistLater();
        await this.refreshBaseToolsets();
    }

    /**
     * 用本轮构建的工具集同步 chat_context：挂载本次返回的工具集，并移除本次不再返回的
     * 受控工具集（interaction / entry）。
     *
     * 单纯 attachToolsets 只覆盖同名条目，不会移除缺席的工具集，导致上一个交互 turn 挂载的
     * askUser / exitPlanMode 残留到非交互 turn（如渠道不支持交互、内部 turn），本轮仍能调用。
     * renderer 动态挂载的工具集不在受控清单内，不受影响。
     */
    syncManagedToolsets(allToolsets: BaseToolset[]): void {
        const returnedNames = new Set(allToolsets.map((ts) => ts.name));
        for (const managedName of ['interaction', this.entryToolset?.name]) {
            if (managedName && !returnedNames.has(managedName)) {
                this.chat_context.toolsets.delete(managedName);
            }
        }
        for (const toolset of allToolsets) {
            this.chat_context.toolsets.set(toolset.name, toolset);
        }
    }

    /**
     * 重新构建基础工具集并同步到 chat_context。
     * 用于模式切换、执行主机切换等场景，使 isAvailable / 工具过滤立即重新求值。
     * 会移除本次不再返回的受控工具集（interaction / entry），但保留 renderer 动态挂载的工具集。
     */
    refreshBaseToolsets(): Promise<void> {
        return this.withTaskMemoryRetained(async () => {
            const allToolsets = await this.buildToolsets();
            await this.rebuildSystemPrompt(allToolsets);
            this.syncManagedToolsets(allToolsets);
            this.resolveAllToolCalls();
        });
    }

    refreshToolsets(): Promise<void> {
        return this.withTaskMemoryRetained(async () => {
            const allToolsets = await this.buildToolsets();
            await this.rebuildSystemPrompt(allToolsets);
            this.chat_context.toolsets.clear();
            this.chat_context.attachToolsets(...allToolsets);
            this.resolveAllToolCalls();
        });
    }

    async attachFiles(filePaths: string[]) {
        if (filePaths.length === 0) {
            return;
        }
        assertAttachmentFilePathsSupported(filePaths);

        const user_message = new UserMessage();
        for (const filePath of filePaths) {
            const extname = path.extname(filePath);
            logger.info(`attach file ${filePath} to task ${this.task_id} with extension ${extname}`);
            // 获取文件大小和修改时间用于卡片展示
            let size: number | undefined;
            let modifiedTime: number | undefined;
            try {
                const stat = fs.statSync(filePath);
                size = stat.size;
                modifiedTime = stat.mtimeMs;
            } catch {
                // 如果无法获取 stat 信息，忽略
            }
            user_message.content.push(new FileMessagePart(filePath, size, modifiedTime));
        }

        // 自动授权拖入的文件为可读，使 Agent 工具能直接读取这些文件
        if (this.harnessContext.permission) {
            for (const filePath of filePaths) {
                await this.harnessContext.permission.addRule({
                    resourceType: 'file',
                    action: 'read',
                    pathPattern: escapeGlobLiteralPath(filePath),
                    effect: 'allow'
                });
            }
        }

        this.chat_context.appendMessage(user_message);
        for (let i = 0; i < user_message.content.length; i++) {
            await this.sendSubscriptionFeedback(i);
        }
    }

    /** 当 TUI 层已经执行过压缩时置 true，防止 submitUserMessage 重复压缩 */
    private _compactedBeforeSubmit = false;
    private _compactPromise?: Promise<TaskCompactResult>;

    /** 标记外部已经完成一次压缩，submitUserMessage 应跳过自动压缩 */
    markCompacted() {
        this._compactedBeforeSubmit = true;
    }

    getMicrocompactTaskRole(): MicrocompactTaskRole {
        return this.parent_id === null ? 'main' : 'subtask';
    }

    private _compactModel?: string;
    compactProgress?: TaskUpdateCompactChunk;

    async compactTaskContext(options: TaskCompactOptions = {}): Promise<TaskCompactResult> {
        const requestedModel = options.model ?? this.ensureValidModelOrFallback();
        if (this._compactPromise) {
            if (this._compactModel === requestedModel) return this._compactPromise;
            try {
                await this._compactPromise;
            } catch {
                /* The original caller receives its failure. */
            }
            return this.compactTaskContext(options);
        }
        this._compactModel = requestedModel;

        const compactPromise = (async (): Promise<TaskCompactResult> => {
            const model = options.model ?? this.ensureValidModelOrFallback();
            const usageRecovery = options.usageRecovery ?? (options.trigger === 'auto' ? { attempts: 0 } : undefined);
            if (options.trigger !== 'auto' && this._pluginAbortController.signal.aborted) this.resetPluginAbortSignal();
            if (options.recover || options.trigger !== 'auto') {
                this.setAutoCompactState(AutoCompactStates.beginRecovery(this.auto_compact_state));
            }
            if (!AutoCompactStates.canAttempt(this.auto_compact_state))
                throw new ContextPreparationBlockedError('circuit_open');
            const previous = AutoCompactStates.clone(this.auto_compact_state);
            const generation = this.getTurnGeneration();
            const isCurrent = () =>
                this.getTurnGeneration() === generation && !this._pluginAbortController.signal.aborted;
            const instance = model
                ? Setting.getInstance().getModelInstance(model, 'chat')
                : Setting.getInstance().getDefaultModelInstance();
            const contextWindow =
                (await resolveContextWindow(model)) ||
                (instance ? ModelContextBudgets.getLastSuccessfulTokens(instance) : undefined);
            if (!contextWindow) throw new ContextPreparationBlockedError('unknown_context_window');
            const budget = calculateCompactionBudget(contextWindow);
            budget.summaryOutputTokens = limitSummaryOutputToModel(model, budget.summaryOutputTokens);
            const output = options.modelRequestOptions?.maxCompletionTokens ?? (await resolveMaxOutputTokens(model));
            const toolResultOverrides = new Map(
                Array.from(this.getSynchronizedToolResultReplacementState().replacements, ([id, record]) => {
                    // 结构化预览（新格式）按本机数据根渲染；旧自由文本原样兼容
                    const text =
                        typeof record.replacement_preview === 'string' && record.replacement_preview.length > 0
                            ? renderToolResultReferenceText(record.replacement_preview, record.relative_path)
                            : (record.replacement_text ?? '');
                    return [id, text] as const;
                }).filter(([, text]) => text.length > 0)
            );
            for (const [id, replacement] of options.toolResultOverrides ?? []) toolResultOverrides.set(id, replacement);
            this.setAutoCompactState(AutoCompactStates.recordAttempt(this.auto_compact_state));
            this.compactProgress = {
                type: 'compact',
                task_id: this.task_id,
                task_status: this.task_status,
                phase: 'start',
                trigger: options.trigger === 'auto' ? 'auto' : 'manual'
            };
            this.publishTaskUpdate(this.compactProgress, 'context compaction');
            let completed = false;
            try {
                const compacted = await compactContext(this.chat_context, model, {
                    taskId: this.task_id,
                    trigger: options.trigger ?? 'manual',
                    budget,
                    requestedOutputTokens: output,
                    usageRecovery,
                    toolResultOverrides,
                    requestOptions: {
                        ...this.withUsageTelemetry(options.modelRequestOptions),
                        signal: this._pluginAbortController.signal
                    },
                    halfOpen: previous.status === 'half_open',
                    isCurrent,
                    onAttemptFailure: (error) =>
                        this.setAutoCompactState(
                            AutoCompactStates.recordFailure(this.auto_compact_state, new Date(), error.code)
                        ),
                    canRetryEmpty: () => AutoCompactStates.canAttempt(this.auto_compact_state)
                });
                if (!isCurrent()) throw new ContextPreparationBlockedError('cancelled');
                if (!compacted) {
                    if (
                        options.trigger !== 'auto' &&
                        estimateTextTokens(
                            JSON.stringify(
                                OpenAIAdapter.buildMessages(this.chat_context, true, { toolResultOverrides })
                            )
                        ) < budget.triggerTokens
                    ) {
                        this.setAutoCompactState({
                            ...previous,
                            status: previous.status === 'half_open' ? 'circuit_open' : previous.status
                        });
                        return { compacted: false };
                    }
                    throw new ContextPreparationBlockedError('no_progress');
                }
                const payload = {
                    messages: OpenAIAdapter.buildMessages(this.chat_context, true, { toolResultOverrides }),
                    ...OpenAIAdapter.buildToolOptions(this.chat_context)
                };
                fitRequestOutputTokens(payload, output, budget.contextWindow, 0, true);
                if (options.trigger === 'auto') this.compactionAwaitingRequest = true;
                else this.setAutoCompactState(AutoCompactStates.recordSuccess(this.auto_compact_state));
                const boundary = this.chat_context.findCompactBoundary()?.message;
                this.clearFileReadStateAfterContextCompaction('full_compact');
                this.markCompacted();
                this.persistLater();
                completed = true;
                return { compacted: true, boundary, summary: boundary?.summary };
            } catch (error) {
                if (this.getTurnGeneration() === generation) {
                    const state = this.getAutoCompactState();
                    if (error instanceof CompactError && error.code === 'cancelled') {
                        this.setAutoCompactState({
                            ...previous,
                            status: previous.status === 'half_open' ? 'circuit_open' : previous.status
                        });
                    } else {
                        this.setAutoCompactState({
                            ...state,
                            status: state.status === 'circuit_open' ? 'circuit_open' : 'degraded',
                            lastFailureReason: error instanceof CompactError ? error.code : 'request_failed'
                        });
                    }
                }
                if (error instanceof CompactError) error.message = t('compact.reason.' + error.code);
                throw error;
            } finally {
                const boundary = completed ? this.chat_context.findCompactBoundary() : undefined;
                const progress = this.compactProgress;
                this.compactProgress = undefined;
                if (progress) {
                    this.publishTaskUpdate(
                        {
                            ...progress,
                            task_status: this.task_status,
                            phase: 'end',
                            compacted: completed,
                            boundary: boundary
                                ? {
                                      role: 'compact_separator',
                                      message_id: boundary.message.metadata.boundary_id,
                                      trigger: boundary.message.metadata.trigger,
                                      kept_anchor_message_id: boundary.message.metadata.kept_anchor_message_id,
                                      kept_anchor_start_part_index:
                                          boundary.message.metadata.kept_anchor_start_part_index
                                  }
                                : undefined,
                            before_message_id: boundary?.message.metadata.kept_anchor_message_id
                        },
                        'context compaction'
                    );
                }
            }
        })();

        this._compactPromise = compactPromise;
        try {
            return await compactPromise;
        } finally {
            if (this._compactPromise === compactPromise) {
                this._compactPromise = undefined;
            }
        }
    }

    compactionAwaitingRequest = false;

    confirmCompactionRequestBudget(): void {
        if (!this.compactionAwaitingRequest) return;
        this.compactionAwaitingRequest = false;
        this.setAutoCompactState(AutoCompactStates.recordSuccess(this.auto_compact_state));
    }

    private _contextCompactionPaused = false;

    async pauseForContextCompaction(error: unknown): Promise<void> {
        this._contextCompactionPaused = true;
        this.compactionAwaitingRequest = false;
        if (this.auto_compact_state.status !== 'circuit_open') {
            this.setAutoCompactState({ ...this.auto_compact_state, status: 'degraded' });
        }
        const reason = error instanceof CompactError ? error.code : 'request_failed';
        this.task_status = 'stopped';
        this.finished_at = new Date();
        this.finished_successfully = false;
        this.waiting_for_reply = false;
        const message = this.chat_context.lastMessage();
        if (message instanceof AssistantMessage) {
            message.appendError(
                t('compact.paused.title'),
                t('compact.paused.detail', {
                    reason: t('compact.reason.' + reason),
                    count: this.auto_compact_state.consecutiveFailures
                })
            );
            await this.sendSubscriptionFeedback();
        }
        this.persistLater();
    }

    async manualCompact(): Promise<boolean> {
        return (await this.compactTaskContext()).compacted;
    }

    clearFileReadStateAfterContextCompaction(reason: string): void {
        if (this.file_read_state.size === 0) {
            return;
        }

        const previousEntries = this.file_read_state.size;
        this.resetFileReadState();
        logCompactInfo(this.task_id, {
            source: 'tasks',
            event: 'file_read_state_cleared_after_compact',
            message: `[Compact] cleared file read state after ${reason}, entries=${previousEntries}`,
            data: {
                reason,
                previousEntries
            }
        });
    }

    /**
     * 将粘贴/拖入的图片 data URI 保存为文件到任务 artifacts 目录。
     * 保存后返回文件绝对路径，供模型通过 readImage / askImage 工具按需读取。
     * 普通提交、引导入队与 goal 补充共用此落盘入口。
     */
    savePastedImageToArtifacts(dataUri: string): string {
        const match = dataUri.match(/^data:([^;]+);base64,(.+)$/);
        if (!match) {
            throw new Error('invalid data URI format');
        }
        const mimeType = match[1];
        const base64Data = match[2];
        const ext = mimeType.split('/')[1]?.replace('svg+xml', 'svg') || 'png';
        const fileName = `pasted-image-${Date.now()}-${crypto.randomUUID()}.${ext}`;
        const taskArtifactDir = getTaskArtifactDirectory(this.task_id);
        const filePath = path.join(taskArtifactDir, fileName);
        fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'));
        return filePath;
    }

    steerUserMessage(message: string, options: SteerUserMessageOptions) {
        this.ensureLoaded();
        const inputId = options?.inputId ?? crypto.randomUUID();
        const invalidLists = (raw: unknown) =>
            raw !== undefined &&
            (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string' || item.length === 0));
        if (
            typeof message !== 'string' ||
            !message.trim() ||
            message.length > 64_000 ||
            !/^[A-Za-z0-9_-]{1,128}$/.test(inputId) ||
            invalidLists(options?.imageDataUris) ||
            invalidLists(options?.attachedFilePaths)
        ) {
            return { status: 'error' as const, code: 'invalid_input', messageKey: 'chat.steer.invalid' };
        }
        // 校验通过后列表必为数组且元素为非空字符串，只需拷贝
        const imageDataUris = options?.imageDataUris ? [...options.imageDataUris] : undefined;
        const attachedFilePaths = options?.attachedFilePaths ? [...options.attachedFilePaths] : undefined;
        try {
            assertAttachmentFilePathsSupported(attachedFilePaths ?? []);
        } catch (error) {
            if (error instanceof UnsupportedAttachmentFileTypeError) {
                return {
                    status: 'error' as const,
                    code: 'unsupported_file',
                    messageKey: 'renderer.agentInput.unsupportedFile.message',
                    messageArgs: {
                        extensions: [
                            ...new Set(
                                error.unsupportedFiles.map((file) =>
                                    file.extension
                                        ? `.${file.extension}`
                                        : t('renderer.agentInput.unsupportedFile.noExtension')
                                )
                            )
                        ].join(', '),
                        supportedExtensions: error.supportedExtensions.map((extension) => `.${extension}`).join(', ')
                    }
                };
            }
            throw error;
        }
        if (this.task_status !== 'running') {
            return { status: 'error' as const, code: 'not_running', messageKey: 'chat.steer.notRunning' };
        }
        if (!this.inputQueue.accepting || this.runtimeInterrupt?.requested) {
            return { status: 'error' as const, code: 'settling', messageKey: 'chat.steer.settling' };
        }
        const turnId = this.getSteeringTurnId()!;
        if (!options?.expectedTurnId || options.expectedTurnId !== turnId) {
            return { status: 'error' as const, code: 'turn_mismatch', messageKey: 'chat.steer.turnMismatch' };
        }
        const pending = this.inputQueue.snapshot();
        if (
            pending.some((input) => input.id === inputId) ||
            this.chat_context.messages.some((input) => input instanceof UserMessage && input.message_id === inputId)
        ) {
            return { status: 'ok' as const, inputId, turnId };
        }
        if (pending.length >= 50) {
            return { status: 'error' as const, code: 'queue_full', messageKey: 'chat.steer.full' };
        }
        this.inputQueue.enqueue({
            id: inputId,
            text: message,
            ...(imageDataUris && imageDataUris.length > 0 ? { imageDataUris } : {}),
            ...(attachedFilePaths && attachedFilePaths.length > 0 ? { attachedFilePaths } : {})
        });
        this.inputQueue.removeReturned(inputId);
        this.recordTaskInteraction();
        this.persistLater();
        this.publishInputQueue();
        return { status: 'ok' as const, inputId, turnId };
    }

    removeReturnedUserInput(inputId: string): boolean {
        this.ensureLoaded();
        if (!this.inputQueue.removeReturned(inputId)) return false;
        this.persistLater();
        this.publishInputQueue();
        return true;
    }

    /** 撤回一条已接受、尚未注入模型请求的引导输入（排队面板删除/编辑/立即发送待引导消息）。 */
    removePendingUserInput(inputId: string): boolean {
        this.ensureLoaded();
        const existed = this.inputQueue.has(inputId);
        if (!existed) return existed;
        this.inputQueue.remove(inputId);
        this.persistLater();
        this.publishInputQueue();
        return existed;
    }

    /** 将一条待引导输入移到主进程 pending 队首，使其成为下一个注入模型请求的消息。 */
    movePendingUserInputToFront(inputId: string): void {
        this.ensureLoaded();
        this.inputQueue.moveToFront(inputId);
        this.persistLater();
        this.publishInputQueue();
    }

    private publishInputQueue(): void {
        this.publishTaskUpdate(
            {
                type: 'input_queue',
                task_id: this.task_id,
                task_status: this.task_status,
                steering_turn_id: this.getSteeringTurnId(),
                inputs: this.inputQueue.snapshot(),
                returned_user_inputs: this.inputQueue.returnedSnapshot(),
                stop_requested_by_user: this.stop_requested_by_user
            },
            'pending user input'
        );
    }

    private async materializePendingUserInputs(generation: number, inputIds?: ReadonlySet<string>): Promise<boolean> {
        const isCurrent = () => this.getTurnGeneration() === generation && this.task_status === 'running';
        if (!this.inputQueue.hasPending || this.task_status !== 'running') return false;
        const inputs = this.inputQueue.snapshot().filter((input) => !inputIds || inputIds.has(input.id));
        if (inputs.length === 0) return false;
        const previous = this.chat_context.lastMessage();
        if (previous instanceof AssistantMessage) await this.sendFinalizedAssistantSnapshot(previous);
        if (!isCurrent()) return false;
        let materialized = false;
        const skillInputs: string[] = [];
        for (const input of inputs) {
            if (!isCurrent()) break;
            if (!this.inputQueue.has(input.id)) continue;
            const text = await this.replaceSlashSkillsInText(input.text);
            if (!isCurrent()) break;
            // await 期间该输入可能已从面板撤回（removePendingUserInput），注入前需复核
            if (!this.inputQueue.has(input.id)) continue;
            // 与 attachFiles 相同的授权语义：附件文件对 Agent 工具自动可读
            if (input.attachedFilePaths && input.attachedFilePaths.length > 0 && this.harnessContext.permission) {
                for (const filePath of input.attachedFilePaths) {
                    await this.harnessContext.permission.addRule({
                        resourceType: 'file',
                        action: 'read',
                        pathPattern: escapeGlobLiteralPath(filePath),
                        effect: 'allow'
                    });
                }
                // addRule 的 await 期间输入可能已被撤回，注入前需再次复核
                if (!this.inputQueue.has(input.id)) continue;
            }
            const message = new UserMessage(text);
            message.message_id = input.id;
            if (text !== input.text) message.rawText = input.text;
            for (const filePath of input.attachedFilePaths ?? []) {
                let size: number | undefined;
                let modifiedTime: number | undefined;
                try {
                    const stat = fs.statSync(filePath);
                    size = stat.size;
                    modifiedTime = stat.mtimeMs;
                } catch {
                    // 无法获取 stat 信息时按 attachFiles 的行为忽略，文件卡片不显示大小与时间
                }
                message.content.push(new FileMessagePart(filePath, size, modifiedTime));
            }
            // 与 submitUserMessage 的粘贴图片同路径：先落盘 artifacts，失败时退回直接发送 data URI
            for (const dataUri of input.imageDataUris ?? []) {
                try {
                    const filePath = this.savePastedImageToArtifacts(dataUri);
                    message.content.push(new ImageMessagePart(dataUri, filePath));
                } catch (err) {
                    message.content.push(new ImageMessagePart(dataUri));
                    logger.warn(`failed to save steered image to artifacts, sending data URI directly: ${err}`);
                }
            }
            message.metadata = {
                origin: { source: 'user', reason: 'steer' },
                execution: { generation, turnId: this.getTurnId(generation) }
            };
            this.chat_context.appendMessage(message);
            // Remove only after appending; failures before this point leave the input recoverable.
            this.inputQueue.remove(input.id);
            this.persistLater();
            materialized = true;
            skillInputs.push(input.text);
            await this.sendSubscriptionFeedback();
        }
        if (materialized && isCurrent()) {
            const assistant = new AssistantMessage();
            assistant.metadata = this.withAssistantTurnExecutionMetadata(
                this._activeTurnMetadata?.execution?.generation === generation
                    ? this._activeTurnMetadata
                    : { execution: { generation, turnId: this.getTurnId(generation) } }
            );
            this.chat_context.appendMessage(assistant);
            for (const input of skillInputs) {
                await this.preloadSlashSkills(input, assistant, isCurrent);
                if (!isCurrent()) break;
            }
            if (isCurrent()) {
                for (let i = 0; i < assistant.content.length; i++) {
                    if (!isCurrent()) break;
                    await this.sendSubscriptionFeedback(i);
                }
            }
            this.persistLater();
        }
        this.publishInputQueue();
        return materialized;
    }

    /**
     * Submit a message to the task
     */
    submitUserMessage(message: string, options: SubmitUserMessageOptions = {}): Promise<TaskSubmissionResult> {
        return this.withTaskInputRetained<TaskSubmissionResult>(
            () => this.prepareAndSubmitUserMessage(message, options),
            () => ({ status: 'error', messageKey: 'chat.submit.taskUnavailable' })
        );
    }

    private async prepareAndSubmitUserMessage(
        message: string,
        options: SubmitUserMessageOptions
    ): Promise<TaskSubmissionResult> {
        this.ensureLoaded();
        const checkReturnedInput = () => {
            if (!options.returnedInputId) return undefined;
            if (
                this.chat_context.messages.some(
                    (input) => input instanceof UserMessage && input.message_id === options.returnedInputId
                )
            ) {
                return { status: 'ok' as const };
            }
            if (!this.inputQueue.returnedSnapshot().some((input) => input.id === options.returnedInputId)) {
                return { status: 'error' as const, messageKey: 'chat.steer.invalid' };
            }
            return undefined;
        };
        const alreadySubmitted = checkReturnedInput();
        if (alreadySubmitted) return alreadySubmitted;
        // Only inputs already pending at submission precede the new message. Steering
        // arriving during asynchronous preparation belongs after that new message.
        const retainedInputIds = new Set(this.inputQueue.snapshot().map((input) => input.id));
        const instrumentationContext = normalizeTurnContext(options.instrumentationContext);
        const pendingCompact = this._compactPromise;
        if (pendingCompact) {
            try {
                await pendingCompact;
            } catch {
                // 压缩请求会向其调用方报告错误；新 turn 等待其结束后仍可继续。
            }
        }

        await this.task_manager_state.refreshLazyTaskSystemPrompt(this);
        if (!this.task_manager_state.isTaskAvailable(this)) {
            return { status: 'error', messageKey: 'chat.submit.taskUnavailable' };
        }
        // internal 提交（GUI"从这里继续对话"）是用户主动发起的新回合：扩展照常接管这一轮
        // （ACP 运行时、agentoffice 流程都靠这个钩子驱动），但会把这个意图传下去，
        // 让 goal 补充机制这类"改写用户输入"的扩展不要把它变成用户可见的补充消息。
        const extensionInputResult = await this.extensions.handleUserMessage(message, options.imageDataUris, {
            internal: options.internal === true
        });
        if (extensionInputResult) return extensionInputResult;
        const telemetryRequestOptions = this.withUsageTelemetry(options.modelRequestOptions);
        this.setAutoCompactState(AutoCompactStates.beginRecovery(this.auto_compact_state));
        this._contextCompactionPaused = false;
        // turn 起点重置交互归属：未显式声明绑定的入口（桌面 / TUI / ACP / 子任务）
        // 一律回到任务默认 provider，避免上一个渠道 turn 的绑定残留到本轮。
        this._turnInteractionBinding = options.interactive === true ? { interactive: true } : null;
        const allToolsets = await this.buildToolsets();
        await this.rebuildSystemPrompt(allToolsets);
        if (!this.task_manager_state.isTaskAvailable(this)) {
            return { status: 'error', messageKey: 'chat.submit.taskUnavailable' };
        }
        // Preparation can yield to a second send or a queue deletion.
        const changedWhilePreparing = checkReturnedInput();
        if (changedWhilePreparing) return changedWhilePreparing;
        // 此时懒加载已确保完成（rebuildSystemPrompt 触发 ensureLoaded），可安全读取
        // 磁盘恢复的 currentLocale；早于下方 persistLater，字段变更随本次落盘。
        this.maybeInjectLocaleChangeReminder();
        this.task_status = 'running';
        this.resetPluginAbortSignal();
        // 立即递增 _turnGeneration，让旧的 processTaskTurn 在下一个 await 点检测到
        // generation 变化后立即退出，避免旧 turn 与新 turn 并发运行造成竞态。
        const generation = ++this._turnGeneration;
        const isCurrent = () => generation === this._turnGeneration && this.task_status !== 'stopped';
        this.inputQueue.accepting = true;
        this._activeModelRequestOptions = options.modelRequestOptions;
        this.clearRuntimeInterruptForNewTurn();
        this.stop_requested_by_user = false;
        this.publishInputQueue();
        this.recordTaskInteraction();
        this.started_at = new Date();
        this.updated_at = new Date();
        this.finished_at = undefined;
        this.finished_successfully = false;
        this.waiting_for_reply = false;
        this.task_manager_state.moveTaskToEnd(this);
        this.persistLater();
        this.task_manager_state.publishTaskListUpdate();

        // 本轮不挂载的受控工具集（如交互工具）要从 chat_context 里移除，避免上一个
        // 交互 turn 挂载的 askUser / exitPlanMode 残留到本轮
        this.syncManagedToolsets(allToolsets);

        if (retainedInputIds.size > 0) {
            await this.materializePendingUserInputs(generation, retainedInputIds);
            if (!this.task_manager_state.isTaskAvailable(this)) {
                return { status: 'error', messageKey: 'chat.submit.taskUnavailable' };
            }
        }
        if (this.getTurnGeneration() !== generation || this.task_status !== 'running') {
            return { status: 'error', messageKey: 'chat.steer.notRunning' };
        }
        const changedBeforeAppend = checkReturnedInput();
        if (changedBeforeAppend) {
            if (changedBeforeAppend.status === 'error') this.stop('system');
            return changedBeforeAppend;
        }

        // 先构建用户消息并立即推送到前端，避免后续的 prepareContextForModel / replaceSlashSkills
        // 等耗时异步操作阻塞用户消息的显示
        const user_message = new UserMessage(message);
        // 内部用户消息：进入上下文但不作为用户可见消息渲染（GUI"从这里继续对话"的接续提示）。
        // origin 与 locale_change 等内部消息一致，便于排查这条消息从哪来。
        if (options.internal === true) {
            user_message.internal = true;
            user_message.metadata = {
                ...(user_message.metadata ?? {}),
                origin: { source: 'user', reason: 'continue_from_here' }
            };
        }
        // 标记本条用户消息所属的运行代次，与 startInternalTurn 路径一致（tasks.ts:781-782）。
        // generation 已在上方 1223 行递增，此处将其写入消息元数据，使下游
        // （安全网关 skill 归因等）能从 message 反查到 turn 归属。
        user_message.metadata = {
            ...(user_message.metadata ?? {}),
            execution: {
                ...(user_message.metadata?.execution ?? {}),
                turnId: user_message.metadata?.execution?.turnId ?? this.getTurnId(generation),
                generation
            }
        };

        const imagePaths = extractImagePaths(message);
        for (const imgPath of imagePaths) {
            try {
                const dataUri = imageToDataUri(imgPath);
                user_message.content.push(new ImageMessagePart(dataUri));
                logger.info(`attached image from message text: ${imgPath}`);
            } catch (err) {
                logger.warn(`failed to read image ${imgPath}: ${err}`);
            }
        }

        if (options.imageDataUris && options.imageDataUris.length > 0) {
            for (const dataUri of options.imageDataUris) {
                try {
                    const filePath = this.savePastedImageToArtifacts(dataUri);
                    user_message.content.push(new ImageMessagePart(dataUri, filePath));
                    logger.info(
                        `saved pasted image to artifacts: ${filePath} (${Math.round(dataUri.length / 1024)}KB)`
                    );
                } catch (err) {
                    user_message.content.push(new ImageMessagePart(dataUri));
                    logger.warn(`failed to save pasted image to artifacts, sending data URI directly: ${err}`);
                }
            }
        }

        if (options.returnedInputId) user_message.message_id = options.returnedInputId;
        this.chat_context.appendMessage(user_message);
        try {
            options.onUserMessageCommitted?.(user_message.message_id);
        } catch {
            // A delivery observer cannot interrupt a committed user turn.
        }
        if (options.returnedInputId) {
            this.inputQueue.removeReturned(options.returnedInputId);
            this.persistLater();
            this.publishInputQueue();
        }
        for (let i = 0; i < user_message.content.length; i++) {
            if (!isCurrent()) return { status: 'ok' };
            await this.sendSubscriptionFeedback(i);
        }

        if (!isCurrent()) return { status: 'ok' };

        // Compaction runs once at completion preparation, after skills and tools are attached.
        // The former pre-submit check could race that request and retry the same failure twice.
        this._compactedBeforeSubmit = false;

        // 检测用户消息中的 /skillname，替换文本（用户消息已经显示，如果有替换则更新显示）
        const displayMessage = await this.replaceSlashSkillsInText(message);
        if (!isCurrent()) return { status: 'ok' };

        // 如果文本被替换了，保留原始输入并更新显示文本，重新推送到前端
        if (displayMessage !== message) {
            user_message.rawText ??= message;
            const textPart = user_message.content.find((p) => p.type === 'text') as TextMessagePart | undefined;
            if (textPart) {
                textPart.text = displayMessage;
                textPart.invalidateRender();
            }
            // 文本被 slash skill 替换后需要重新推送用户消息到前端以更新显示
            await this.sendUserMessageReplace(user_message);
        }

        if (!isCurrent()) return { status: 'ok' };
        const autoParseThinkTags =
            Setting.getInstance().getModelInstance(
                this.model || Setting.getInstance().getData().default_model || '',
                'chat'
            )?.auto_parse_think_tags ?? false;
        logger.info(
            `task ${this.task_id}: creating AssistantMessage ` +
                `model=${this.model}, ` +
                `autoParseThinkTags=${autoParseThinkTags}`
        );
        const assistant_message = new AssistantMessage([], { allowThinkTagParsing: autoParseThinkTags });
        // 与 user_message 对称：保证 assistant 消息携带本 turn 的 generation，
        // 同时使 _activeTurnMetadata 非空，applyRuntimeMetadataToAssistant 不再 early-return（tasks.ts:763）。
        const extensionMetadata = this.extensions.getAssistantMetadata(user_message.metadata);
        assistant_message.metadata = this.withAssistantTurnExecutionMetadata({
            ...(extensionMetadata ?? {}),
            execution: {
                turnId:
                    extensionMetadata?.execution?.turnId ??
                    user_message.metadata?.execution?.turnId ??
                    this.getTurnId(generation),
                generation
            }
        });
        this.chat_context.appendMessage(assistant_message);

        // 检测用户消息中的 /skillname 引用并预加载到 assistant message
        await this.preloadSlashSkills(message, assistant_message, isCurrent);

        // 预加载产生的 parts 需要立即推送到前端，否则后续流式更新的 part_index 与 DOM 不同步
        for (let i = 0; i < assistant_message.content.length; i++) {
            if (!isCurrent()) return { status: 'ok' };
            await this.sendSubscriptionFeedback(i);
        }

        if (!isCurrent()) return { status: 'ok' };
        logger.info(`messsage submitted to task ${this.task_id}`);

        if (this.task_name === null) {
            const taskConfig = Setting.getInstance().getData().task_config;
            this.name_pending = false;
            if (taskConfig?.generate_taskname !== false) {
                this.task_name = '未命名任务';
                this.generateTaskName(message, telemetryRequestOptions).then(() => {
                    this.persistLater();
                    this.task_manager_state.publishTaskListUpdate();
                });
            } else {
                // 关闭自动生成时，使用用户 prompt 作为任务名
                this.task_name = truncateTaskName(message);
                this.persistLater();
                this.task_manager_state.publishTaskListUpdate();
            }
        }
        if (!isCurrent()) return { status: 'ok' };
        this._activeTurnMetadata = assistant_message.metadata;
        this.processTaskTurn({
            generation,
            modelRequestOptions: telemetryRequestOptions,
            instrumentationContext
        });
        return { status: 'ok' };
    }

    /**
     * Clean up the task resources (delete JSON file and artifacts)
     * Imported from tasks.js
     * 释放已删除任务的扩展资源。
     */
    disposeRemovedTask(): void {
        this.cancelPendingTaskReview();
        // 扩展 dispose 异常不得阻断文件清理：cleanup 是删除链路（含子任务递归）的
        // 收尾步骤，任何扩展挂掉都应与其余 fs 操作一致地"尽力而为"并继续
        try {
            this._extensions.notifyLifecycle({ type: 'dispose' });
        } catch (err) {
            logger.error(`Task ${this.task_id} extension dispose failed during cleanup: ${(err as Error).message}`);
        }
    }
    private isTaskStopped(): boolean {
        return this.task_status === 'stopped';
    }

    /**
     * 通知当前仍在执行的工具停止（不等待返回）。stop() 是同步 API，底层工具
     * （shell / 浏览器 / 网络请求等）的终止是异步的，因此这里 fire-and-forget；
     * 工具结果晚到时由 processToolCall 保留“任务已停止”标记。
     */
    private requestRunningToolStops(): void {
        for (const message of this.chat_context.messages) {
            if (!(message instanceof AssistantMessage)) continue;
            for (const part of message.content) {
                if (part.type !== 'tool_call') continue;
                for (const toolCall of part.toolcalls) {
                    if (toolCall.tool && toolCall.status === 'running' && typeof toolCall.tool.stop === 'function') {
                        void Promise.resolve()
                            .then(() => toolCall.tool?.stop())
                            .catch((error) => {
                                logger.warn(`Failed to stop tool ${toolCall.tool_name}: ${error}`);
                            });
                    }
                }
            }
        }
    }

    stop(reason: 'user' | 'system' = 'user', finishedSuccessfully = false) {
        // 确保任务已完全加载，否则 markInterruptedToolCalls 会访问空的 chat_context。
        // stop() 可能从 clearAllTasks() 直接遍历 this.tasks 调用（绕过 getTask()），
        // 此时任务可能处于懒加载状态。
        this.ensureLoaded();
        const alreadyStopped = this.task_status === 'stopped';
        this.inputQueue.returnPending();
        if (!alreadyStopped || reason === 'user') this.stop_requested_by_user = reason === 'user';
        this.publishInputQueue();
        this.persistLater();

        if (!alreadyStopped) {
            this.extensions.notifyLifecycle({ type: 'stop', reason });
            this.task_status = 'stopped';
            this._pluginAbortController.abort();
            this.stop_requested_by_user = reason === 'user';
            this.finished_at = new Date();
            this.finished_successfully = finishedSuccessfully;
            this.waiting_for_reply = false;
            logger.info(`task ${this.task_id} stopped (reason=${reason})`);
            this.getActivePermissionPrompt()?.cancelTaskPrompts?.([this.task_id]);
            // 取消 askUser / exitPlanMode 等阻塞式交互提示，避免任务停止后 GUI 中残留无响应的提示窗口
            this.cancelInteractionPrompts();
            // 通知仍在执行的工具终止底层进程；不能等它们返回后再改状态，
            // 否则 processToolCall 的晚到结果会覆盖下面的“任务已停止”标记。
            this.requestRunningToolStops();
            // turn 结束，清空交互绑定，避免模式切换时读到上一个 turn 的残留值
            this._turnInteractionBinding = null;
            this.markInterruptedToolCalls('任务已停止');
            // 清除 LLM 重试等待状态，防止 tick 在 task_status 被 submitUserMessage
            // 改回 'running' 后继续发送 scheduled 状态
            this._retryDelayPending = false;
        }

        // 级联停止子任务：即使父任务已经 stopped，也要确保子任务被停止
        for (const task of this.task_manager_state.tasks) {
            if (task.parent_id === this.task_id && task.task_status !== 'stopped') {
                task.stop(reason);
            }
        }

        if (alreadyStopped) {
            return;
        }

        const stopResolvers = this._stopResolvers;
        const parentInterruptResolvers = this._parentInterruptResolvers;
        this._stopResolvers = [];
        this._parentInterruptResolvers = [];
        for (const resolver of [...stopResolvers, ...parentInterruptResolvers]) {
            resolver();
        }

        if (!this._turnRunning) {
            this.sendSubscriptionFeedback();
        }
        this.persistLater();
        this.task_manager_state.publishTaskListUpdate();
    }

    /**
     * 唤醒允许因父任务中断而返回的等待者，但不停止任务。
     * 用于立即发送场景下让 startSubTask 返回而子任务继续在后台运行。
     */
    resolveParentInterruptWaiters() {
        const resolvers = this._parentInterruptResolvers;
        this._parentInterruptResolvers = [];
        for (const resolver of resolvers) {
            resolver();
        }
    }

    /**
     * 把支持后台化的运行中工具（如 shell 命令）移交后台继续运行，并把交接说明写回工具结果。
     *
     * 只有工具自己知道如何脱离本回合（子进程、服务等），这里只负责编排与回写。
     * 必须在 markInterruptedToolCalls 之前执行：那条路径会把结果改写成"任务已停止"，
     * 模型据此认为命令没跑成而重跑，与仍在后台运行的进程形成两份并发（吃内存的命令直接 OOM）。
     *
     * @returns 已经自行结算的工具调用集合（进程刚好跑完，或工具决定终止本回合执行）：
     *          它们的结果正等着执行方回写，后续的中断标记必须跳过，否则会被写成"任务已停止"
     */
    private async detachRunningToolsToBackground(): Promise<Set<ToolCall>> {
        const pending: Promise<void>[] = [];
        const settledToolCalls = new Set<ToolCall>();
        /**
         * 需要失效渲染缓存的 part。
         *
         * 不能就地 `part.rendered = undefined`：置位发生在下面的微任务里，同步循环
         * 走到判断时还看不到变化，缓存会一直留着移交前的"执行中"HTML。先记下来，
         * 等所有移交完成后再统一失效。
         */
        const changedParts = new Set<ToolCallMessagePart>();
        for (const message of this.chat_context.messages) {
            if (!(message instanceof AssistantMessage)) continue;
            const content = Array.isArray(message.content) ? message.content : [];
            for (const part of content) {
                if (!(part instanceof ToolCallMessagePart)) continue;
                const toolcalls = Array.isArray(part.toolcalls) ? part.toolcalls : [];
                for (const toolCall of toolcalls) {
                    if (!toolCall?.tool || toolCall.status !== 'running') continue;
                    pending.push(
                        this.detachOneToolToBackground(toolCall).then((detachResult) => {
                            // undefined = 移交失败/超时：没有可交接的结果，按普通工具交给中断标记兜底
                            if (!detachResult) return;
                            // 已结算的调用不产生交接，交给执行方回写真实结果
                            if (detachResult.status === 'settled') {
                                settledToolCalls.add(toolCall);
                                return;
                            }
                            const handoffs = detachResult.handoffs;
                            if (handoffs.length === 0) return;
                            toolCall.status = 'success';
                            toolCall.result = handoffs.map((handoff) => handoff.message).join('\n\n');
                            toolCall.result_object = {
                                backgrounded: true,
                                pids: handoffs.map((handoff) => handoff.pid)
                            };
                            toolCall.clearOutputDelta();
                            // 渲染缓存必须一起失效：ToolCall.render() 命中缓存就直接返回，
                            // 只清 part.rendered 会让界面继续显示"执行中"的旧卡片
                            toolCall.rendered = undefined;
                            changedParts.add(part);
                        })
                    );
                }
            }
        }
        await Promise.all(pending);
        for (const part of changedParts) part.rendered = undefined;
        return settledToolCalls;
    }

    /**
     * 移交单个工具调用，带超时兜底。
     *
     * @returns undefined 表示移交失败或超时：调用方据此按"没有可移交的任务"处理
     */
    private async detachOneToolToBackground(toolCall: ToolCall): Promise<ToolDetachResult | undefined> {
        const tool = toolCall.tool;
        if (!tool) return undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<undefined>((resolve) => {
            timer = setTimeout(() => {
                logger.warn(
                    `detachToBackground of tool ${toolCall.tool_name} timed out after ${TaskState.TOOL_DETACH_TIMEOUT_MS}ms`
                );
                resolve(undefined);
            }, TaskState.TOOL_DETACH_TIMEOUT_MS);
        });
        try {
            // 包一层 Promise.resolve：同步抛错的实现统一变成 reject，和异步失败走同一条出口
            return await Promise.race([Promise.resolve().then(() => tool.detachToBackground(toolCall)), timeout]);
        } catch (error) {
            logger.warn(`Failed to detach tool ${toolCall.tool_name} to background: ${error}`);
            return undefined;
        } finally {
            clearTimeout(timer);
        }
    }

    /**
     * 中断当前任务以提交新消息（立即发送场景），但不停止正在运行的子任务。
     * 子任务会被"分离"到后台继续执行，可通过 waitSubTask 获取结果。
     * 与 stop() 的区别：不级联停止子任务，而是唤醒子任务的等待者让 startSubTask 返回。
     */
    async interruptForNewMessage(): Promise<void> {
        // 复用同一次执行：用户在移交尚未结束时再发一条消息，第二次调用会撞上
        // "第一次已经置 stopped 但移交还在跑"的中间态，重复走一遍既没必要，
        // 也会让两次调用的订阅反馈/持久化互相覆盖。
        this._interruptInFlight ??= this.doInterruptForNewMessage().finally(() => {
            this._interruptInFlight = undefined;
        });
        return this._interruptInFlight;
    }

    private async doInterruptForNewMessage(): Promise<void> {
        this.ensureLoaded();
        const alreadyStopped = this.task_status === 'stopped';

        if (!alreadyStopped) {
            // 先翻转任务状态：这会立刻阻断后续工具调用的 spawn（shell 工具在 spawn 前检查
            // task_status），也避免 LLM 流在这段时间里把回合跑完后又被改写成"已停止"。
            // 移交必须放在状态翻转之后、markInterruptedToolCalls 之前：那条路径会把结果
            // 改写成"任务已停止"，模型据此重跑一条一样的命令，与仍在后台跑的进程形成两份并发。
            this.extensions.notifyLifecycle({ type: 'stop', reason: 'user' });
            this.task_status = 'stopped';
            this.stop_requested_by_user = true;
            this.finished_at = new Date();
            this.finished_successfully = false;
            this.waiting_for_reply = false;
            logger.info(`task ${this.task_id} interrupted for new message`);
            this.getActivePermissionPrompt()?.cancelTaskPrompts?.([this.task_id]);
            // 取消 askUser / exitPlanMode 等阻塞式交互提示，避免任务中断后 GUI 中残留无响应的提示窗口
            this.cancelInteractionPrompts();
            // turn 结束，清空交互绑定（与 stop 一致），避免残留到下一次 turn 起点之前
            this._turnInteractionBinding = null;
            this._retryDelayPending = false;
            const settledToolCalls = await this.detachRunningToolsToBackground();
            // 移交请求到达时已经结算的调用跳过标记：它们的真实结果马上就要回写，
            // 写成"任务已停止"会把成功的命令说成失败
            this.markInterruptedToolCalls('任务已停止', 'task_stopped', settledToolCalls);
        }

        // 不级联停止子任务，只唤醒允许因父任务中断而返回的 startSubTask 等待者
        // 子任务继续在后台运行，通过 pendingSubTasks 注册后可用 waitSubTask 获取结果
        for (const task of this.task_manager_state.tasks) {
            if (task.parent_id === this.task_id && task.task_status !== 'stopped') {
                task.resolveParentInterruptWaiters();
            }
        }

        if (alreadyStopped) {
            return;
        }

        const stopResolvers = this._stopResolvers;
        const parentInterruptResolvers = this._parentInterruptResolvers;
        this._stopResolvers = [];
        this._parentInterruptResolvers = [];
        for (const resolver of [...stopResolvers, ...parentInterruptResolvers]) {
            resolver();
        }

        if (!this._turnRunning) {
            this.sendSubscriptionFeedback();
        }
        this.persistLater();
        this.task_manager_state.publishTaskListUpdate();
    }

    async interruptRunningTurn(options: InterruptRunningTurnOptions): Promise<void> {
        // 与 stop() 同理：确保任务已完全加载，防止访问空的 chat_context
        this.ensureLoaded();
        this.extensions.notifyLifecycle({ type: 'stop', reason: options.userInitiated === true ? 'user' : 'system' });
        this._pluginAbortController.abort();
        const requestedAt = new Date().toISOString();
        this.runtimeInterrupt = {
            requested: true,
            reason: options.reason,
            requestedAt,
            turnGeneration: this._turnGeneration,
            skipFinishHooks: options.skipFinishHooks
        };
        if (options.cancelPermissionPrompts) {
            this.getActivePermissionPrompt()?.cancelTaskPrompts?.([this.task_id]);
        }
        // 取消 askUser / exitPlanMode 等阻塞式交互提示（goal 停止/清除、执行超时等中断场景）
        this.cancelInteractionPrompts();
        if (options.stopRunningTools) {
            const stops: Promise<void>[] = [];
            for (const message of this.chat_context.messages) {
                if (!(message instanceof AssistantMessage)) continue;
                for (const part of message.content) {
                    if (part.type !== 'tool_call') continue;
                    for (const toolCall of part.toolcalls) {
                        if (
                            toolCall.tool &&
                            toolCall.status === 'running' &&
                            typeof toolCall.tool.stop === 'function'
                        ) {
                            stops.push(
                                Promise.resolve()
                                    .then(() => toolCall.tool?.stop())
                                    .catch((error) => {
                                        logger.warn(`Failed to stop tool ${toolCall.tool_name}: ${error}`);
                                    })
                            );
                        }
                    }
                }
            }
            await Promise.allSettled(stops);
        }
        if (this.task_status !== 'stopped') {
            this.task_status = 'stopped';
            this.stop_requested_by_user = options.userInitiated === true;
            this.finished_at = new Date();
            this.finished_successfully = false;
            this.waiting_for_reply = false;
            this.markInterruptedToolCalls(options.reason, options.reason);
        }

        // runtime interruption 用于暂停目标、清除目标或执行超时，必须同时终止
        // 仍在执行的子任务。只有 interruptForNewMessage 会保留子任务并将其转到后台。
        for (const task of this.task_manager_state.tasks) {
            if (task.parent_id === this.task_id && task.task_status !== 'stopped') {
                task.stop(options.userInitiated === true ? 'user' : 'system');
            }
        }

        const stopResolvers = this._stopResolvers;
        const parentInterruptResolvers = this._parentInterruptResolvers;
        this._stopResolvers = [];
        this._parentInterruptResolvers = [];
        for (const resolver of [...stopResolvers, ...parentInterruptResolvers]) {
            resolver();
        }
        if (!this._turnRunning) {
            this.runtimeInterrupt.handledAt = new Date().toISOString();
            await this.sendSubscriptionFeedback();
        }
        this.persistLater();
        this.task_manager_state.publishTaskListUpdate();
    }

    settleRuntimeInterruptIfTaskStopped(): boolean {
        if (
            this.runtimeInterrupt?.requested !== true ||
            this.runtimeInterrupt.handledAt ||
            this.task_status === 'running'
        ) {
            return false;
        }
        this.runtimeInterrupt.handledAt = new Date().toISOString();
        this.runtimeInterrupt = undefined;
        this.persistLater();
        return true;
    }

    private clearRuntimeInterruptForNewTurn(): void {
        if (this.runtimeInterrupt?.requested === true && !this.runtimeInterrupt.handledAt) {
            this.runtimeInterrupt.handledAt = new Date().toISOString();
        }
        this.runtimeInterrupt = undefined;
    }

    private finishRuntimeInterruptIfCurrentTurn(generation: number): boolean {
        if (
            this.runtimeInterrupt?.requested === true &&
            !this.runtimeInterrupt.handledAt &&
            (this.runtimeInterrupt.turnGeneration === undefined || this.runtimeInterrupt.turnGeneration === generation)
        ) {
            this.runtimeInterrupt.handledAt = new Date().toISOString();
            const shouldSkipHooks = this.runtimeInterrupt.skipFinishHooks === true;
            this.runtimeInterrupt = undefined;
            return shouldSkipHooks;
        }
        return false;
    }

    /**
     * 把仍在等待中的工具调用统一改写成中断结果。
     *
     * @param exclude 移交时已经结算的调用：它们的结果正等着执行方回写，不能覆盖成"任务已停止"
     */
    markInterruptedToolCalls(
        result: string,
        reasonCode: string = 'task_stopped',
        exclude?: ReadonlySet<ToolCall>
    ): number {
        let changed = 0;
        for (const message of this.chat_context.messages) {
            if (!(message instanceof AssistantMessage)) {
                continue;
            }
            const content = Array.isArray(message.content) ? message.content : [];
            for (const part of content) {
                if (!(part instanceof ToolCallMessagePart)) {
                    continue;
                }
                let partChanged = false;
                const toolcalls = Array.isArray(part.toolcalls) ? part.toolcalls : [];
                for (const toolCall of toolcalls) {
                    if (!toolCall) continue;
                    if (exclude?.has(toolCall)) continue;
                    if (toolCall.status !== 'pending' && toolCall.status !== 'running') {
                        continue;
                    }
                    toolCall.status = 'error';
                    toolCall.result = result;
                    toolCall.result_object = { interrupted: true, reason: reasonCode };
                    toolCall.rendered = undefined;
                    // 中断后不会再有 live tick：残留的待送达增量只会被后续快照反复携带
                    toolCall.clearOutputDelta();
                    partChanged = true;
                    changed++;
                }
                if (partChanged) {
                    part.rendered = undefined;
                }
            }
        }
        return changed;
    }

    /**
     * 当前任务是否正处在 LLM 自动重试的等待窗口内。
     */
    isLLMRetryDelayPending(): boolean {
        return isLLMRetryDelayPendingForTask(this);
    }

    /**
     * 跳过 LLM 重试的等待时间，立即发起下一次重试。
     * 从 GUI "立即重试" 按钮或 TUI /retry 命令触发。
     */
    skipRetryDelay(): boolean {
        return skipRetryDelayForTask(this);
    }

    /**
     * Wait until task_status is no longer 'running' or 'waiting'.
     *
     * @param callback  每次收到更新 chunk 时的回调
     * @param resolveOnStop  如果为 true，当 stop() 被调用时立即 resolve（用于父任务等待子任务完成的场景）；
     *                       默认 false，则等待 processTaskTurn 正常结束后通过 sendSubscriptionFeedback 触发 resolve。
     * @param resolveOnParentInterrupt 如果为 true，父任务因新消息中断时也立即 resolve，
     *                                 仅供 startSubTask 将同步子任务转为后台执行。
     */
    async waitUntilFinished(
        callback?: (updateChunk: TaskUpdateChunk) => void | Promise<void>,
        resolveOnStop: boolean = false,
        resolveOnParentInterrupt: boolean = false
    ): Promise<void> {
        const activeStatuses: TaskStatus[] = ['running', 'waiting'];
        if (!activeStatuses.includes(this.task_status)) {
            return;
        }
        return new Promise<void>((resolve) => {
            let settled = false;
            const settle = () => {
                if (settled) return;
                settled = true;
                this._stopResolvers = this._stopResolvers.filter((resolver) => resolver !== settle);
                this._parentInterruptResolvers = this._parentInterruptResolvers.filter(
                    (resolver) => resolver !== settle
                );
                this.removeSubscriber(subscriber.subscription_id);
                resolve();
            };

            if (resolveOnStop) {
                this._stopResolvers.push(settle);
            }
            if (resolveOnParentInterrupt) {
                this._parentInterruptResolvers.push(settle);
            }

            const subscriber = new CallbackTaskUpdateSubscriber((chunkUpdate: TaskUpdateChunk) => {
                try {
                    return callback?.(chunkUpdate);
                } finally {
                    // 携带 finalized 标记的是消息级定型快照，不代表任务停止；
                    // 正常结束或失败的任务都需要唤醒等待者。
                    const isFinalizedSnapshot = 'finalized' in chunkUpdate && chunkUpdate.finalized === true;
                    if (
                        !isFinalizedSnapshot &&
                        (chunkUpdate.task_status === 'stopped' || chunkUpdate.task_status === 'failed')
                    ) {
                        settle();
                    }
                }
            });
            this.addSubscriber(subscriber);
        });
    }

    /**
     * 从用户消息中提取 /skillname 引用，逐一查找并预加载到 assistant message 中。
     * 未找到的 skill name 静默忽略（不报错）。
     */
    /**
     * 将用户消息中匹配到的 /skillName 替换为专用技能链接标签。
     * 在消息 append 到 chat_context 之前调用，确保渲染时已经是替换后的文本。
     */
    private async replaceSlashSkillsInText(message: string): Promise<string> {
        const skillNamePattern = /(?:^|\s)\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)(?=\s|$)/g;
        const matchedNames = new Set<string>();
        let match: RegExpExecArray | null;
        while ((match = skillNamePattern.exec(message)) !== null) {
            matchedNames.add(match[1]);
        }
        if (matchedNames.size === 0) return message;

        const registry = SkillRegistry.getInstance();
        const allSkills = await registry.getAllSkillsFlat(this.agentId);

        let updatedMessage = message;
        for (const name of matchedNames) {
            const entry = allSkills.find((e) => e.skill.frontmatter.name === name && e.skill.isUserInvocable);
            if (!entry) continue;

            try {
                const loadedSkill = await registry.getSkillForAgent(entry.bundleName, name, this.agentId);
                if (!loadedSkill) continue;

                const slashPattern = new RegExp(`(^|\\s)\\/${name.replace(/-/g, '\\-')}(?=\\s|$)`, 'g');
                updatedMessage = updatedMessage.replace(
                    slashPattern,
                    `$1[${name}](opendesk-skill:${entry.bundleName}/${name})`
                );
            } catch {
                // skill 加载失败时不替换
            }
        }
        return updatedMessage;
    }

    private async preloadSlashSkills(message: string, assistantMessage: AssistantMessage, isCurrent: () => boolean) {
        if (!isCurrent()) return;
        // 提取消息中所有 /skillname 模式（skill name 规则: 小写字母、数字、连字符）
        const skillNamePattern = /(?:^|\s)\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)(?=\s|$)/g;
        const matchedNames = new Set<string>();
        let match: RegExpExecArray | null;
        while ((match = skillNamePattern.exec(message)) !== null) {
            matchedNames.add(match[1]);
        }
        if (matchedNames.size === 0) return;

        const registry = SkillRegistry.getInstance();
        const allSkills = await registry.getAllSkillsFlat(this.agentId);

        for (const name of matchedNames) {
            if (!isCurrent()) return;
            // 查找 user-invocable 的 skill
            const entry = allSkills.find((e) => e.skill.frontmatter.name === name && e.skill.isUserInvocable);
            if (!entry) continue;

            const { bundleName } = entry;
            try {
                const loaded = await registry.loadSkillForAgent(bundleName, name, this.agentId, this.hooks);
                if (!isCurrent()) return;
                if (!loaded) continue;
                const { skill: loadedSkill, content: fullContent } = loaded;

                // 技能目录（含 test/ 等自定义子目录）随技能加载开放只读，避免模型读技能资源时被权限拦住
                await makeSkillDirectoryReadable(this, loadedSkill.directory);
                if (!isCurrent()) return;

                // 将 skill 的 .env 环境变量合并到当前 task 的 harnessContext.environ
                if (loadedSkill.env && Object.keys(loadedSkill.env).length > 0) {
                    Object.assign(this.harnessContext.environ, loadedSkill.env);
                    logger.info(
                        `preloaded skill ${name} env merged to task harnessContext.environ: ${Object.keys(loadedSkill.env).join(', ')}`
                    );
                }

                const qualifiedToolName = 'skill-manager-LoadSkill';
                const toolCall = new ToolCall(
                    0,
                    `preload_${crypto.randomUUID()}`,
                    qualifiedToolName,
                    JSON.stringify({ bundleName, skillName: name })
                );
                toolCall.args_object = { bundleName, skillName: name };
                toolCall.status = 'success';
                toolCall.result = fullContent;

                const loadSkillTool = this.chat_context.getTool(qualifiedToolName);
                if (loadSkillTool) toolCall.setTool(loadSkillTool);

                const toolCallPart = new ToolCallMessagePart();
                toolCallPart.push(toolCall);
                assistantMessage.content.push(
                    new ReasoningMessagePart(`User requested skill "${name}", loading it now.`, 'reasoning_content')
                );
                assistantMessage.content.push(toolCallPart);
                this.applyRuntimeMetadataToAssistant(assistantMessage);

                await AgentExecutionInstrumentationRegistry.recordToolCall({
                    taskId: this.task_id,
                    toolCall
                });
                logger.info(`preloaded skill via /skillname: ${bundleName}/${name}`);
            } catch (err) {
                logger.warn(`failed to preload skill ${name}: ${err}`);
            }
        }
    }

    async generateTaskName(user_message: string, modelRequestOptions?: TaskModelRequestOptions) {
        const operation = new TelemetryOperation('task.generate_name', {
            'task.id': this.task_id
        });
        await TelemetryOperationRegistry.aroundOperation(operation, async () => {
            // 回退名：用户消息清洗并按 Unicode 码点截断到统一长度（避免 emoji 代理对被截半），
            // 它同时是"用户输入是否含可命名内容"的判据——纯图片消息、纯空白或纯不可见字符都会得到空串
            const fallbackName = truncateTaskName(user_message);
            // 没有可命名的内容时，prompt 里的用户消息槽位是空的，模型只会复读格式占位符，
            // 因此直接保留当前任务名（通常是"未命名任务"）
            if (!fallbackName) {
                logger.info(`skip task name generation for ${this.task_id}: empty user message`);
                operation.setAttribute('task.name', this.task_name ?? '');
                return;
            }

            const quickModel = Setting.getInstance().getData().default_quick_model;
            const model = quickModel || this.ensureValidModelOrFallback();
            // 任务名语言跟随系统当前有效语言（与对话回复的语言一致），长度提示按书写系统区分；
            // prompt 的文案与长度约定集中在 task-name 模块，避免与截断规则脱节
            const prompt = buildTaskNamePrompt(user_message, getLocale());

            const output = await LLM.ask(prompt, model, {
                // 使用模型支持的最低推理档位，而非硬编码 'none' 强制关闭思考
                // （glm-5.3 等模型不支持关闭思考，'none' 会导致任务命名失败）
                reasoningEffort: LLM.getMinimalReasoningEffort(model),
                ...modelRequestOptions
            }).catch((err) => {
                logger.error(err);
                return null;
            });

            // 某些模型会把思维链和正文混在同一输出里，逐行取末行不可靠；
            // 改为从 <taskname></taskname> 标签中提取，标签可能出现在输出任意位置，且大小写不固定
            const match = output?.match(/<taskname>([\s\S]*?)<\/taskname>/i);
            // 解析失败、模型回显格式占位符或只输出省略号时回退为用户消息截断出来的名称
            this.task_name = normalizeGeneratedTaskName(match?.[1]) ?? fallbackName;
            operation.setAttribute('task.name', this.task_name ?? '');
        });
    }

    /**
     * Rename the task
     * @param name the new name for the task
     */
    rename(name: string) {
        this.task_name = name;
        this.persistLater();
        this.task_manager_state.publishTaskListUpdate();
        logger.info(`task ${this.task_id} renamed to "${name}"`);
    }

    markAsInternal(): void {
        if (this.internal !== true) {
            this.internal = true;
            this.persistLater();
        }
        this.task_manager_state.publishTaskListUpdate();
    }

    /**
     * Fork the current task to create a copy with a new task_id
     * The forked task's name will have "-fork" suffix
     * @returns the forked task
     */
    fork(upToMessageId?: string): TaskState {
        return forkTask(this, upToMessageId);
    }

    /**
     * Set bookmark path for the task
     * @param path the bookmark path, "/" for root, or unix-style path like "/folder/subfolder"
     */
    setBookmark(path: string) {
        this.bookmark_path = path;
        this.persistLater();
        this.task_manager_state.publishTaskListUpdate();
        logger.info(`task ${this.task_id} bookmark set to "${path}"`);
    }

    /**
     * Remove bookmark from the task
     */
    removeBookmark() {
        this.bookmark_path = undefined;
        this.persistLater();
        this.task_manager_state.publishTaskListUpdate();
        logger.info(`task ${this.task_id} bookmark removed`);
    }

    /**
     * 流式快照限流判断：同一 (message_id, part_index) 的全量快照按最小间隔发送，
     * 文本增量超过阈值时立即放行。作用于增长中的 text/reasoning part，以及参数
     * 仍在流式输出（全部 toolcall 均为 pending）的 tool_call part；执行阶段的
     * 状态迁移/结果快照不经过本限流器，始终即时发送。
     */
    private shouldSendStreamingFeedback(messageId: string, partIndex: number, part: AssistantMessagePart): boolean {
        const textLength =
            part.type === 'text'
                ? part.text.length
                : part.type === 'reasoning'
                  ? part.content.length
                  : part.type === 'tool_call' && Array.isArray(part.toolcalls)
                    ? part.toolcalls.reduce((sum, toolcall) => sum + (toolcall.args_string?.length ?? 0), 0)
                    : 0;
        return this.streaming_feedback_throttle.shouldSend(`${messageId}:${partIndex}`, textLength);
    }

    /**
     * 向前端的订阅者发布任务状态更新，如果指定了part_index，则只更新该part
     * 否则更新最后一个 part。根据最后一条消息类型发送 UserChunk 或 AssistantChunk。
     */
    async sendSubscriptionFeedback(part_index: number | undefined = undefined) {
        if (!this._fullyLoaded) return;
        const last_message = this.chat_context.lastMessage();
        if (last_message === undefined) {
            return;
        }

        if (last_message instanceof AssistantMessage && this.task_status !== 'running' && this.needsHtmlRender) {
            await this.sendAssistantMessageReplace(last_message);
            return;
        }

        this.retainAvailableTaskUpdateSubscribers('subscription feedback');
        if (this.subscribers.length === 0) return;

        try {
            let chunkUpdate: TaskUpdateChunk;
            if (last_message instanceof UserMessage) {
                const content = Array.isArray(last_message.content) ? last_message.content : [];
                if (content.length === 0) return;
                const updated_part_index = part_index !== undefined ? part_index : content.length - 1;
                const last_part = content[updated_part_index];
                if (last_part === undefined) {
                    logger.warn(
                        `sendSubscriptionFeedback: user part_index ${updated_part_index} out of bounds for last_message.content.length ${content.length}`
                    );
                    return;
                }
                if (this.needsHtmlRender) {
                    await this.renderInWorkspace(() => last_message.render());
                }
                chunkUpdate = {
                    type: 'user',
                    task_id: this.task_id,
                    task_status: this.task_status,
                    message_id: last_message.message_id,
                    last_part_index: updated_part_index,
                    last_part: last_part,
                    isLastPart: updated_part_index === content.length - 1,
                    rawText: last_message.rawText,
                    metadata: last_message.metadata,
                    internal: last_message.internal,
                    timestamp: last_message.timestamp
                };
            } else if (last_message instanceof AssistantMessage) {
                const content = Array.isArray(last_message.content) ? last_message.content : [];
                if (content.length === 0) return;
                const updated_part_index = part_index !== undefined ? part_index : content.length - 1;
                const last_part = content[updated_part_index];
                if (last_part === undefined) {
                    logger.warn(
                        `sendSubscriptionFeedback: part_index ${updated_part_index} out of bounds for last_message.content.length ${content.length}`
                    );
                    return;
                }
                const streaming =
                    this.task_status === 'running' &&
                    updated_part_index === content.length - 1 &&
                    (last_part.type === 'text' || last_part.type === 'reasoning');
                // tool_call 流式快照同样限频：模型正在输出工具参数时（所有 toolcall 仍为
                // pending），每个 LLM chunk 都会推送一次全量 part 快照，写大文件时 args
                // 高频增长会把渲染端拖入「每帧全量重建」的节奏。仅限 pending 阶段：
                // 执行阶段的状态迁移/结果快照保持即时审计语义；且 pending 帧不可能携带
                // live 增量（tick 只发生在执行阶段），提前返回不会漏清增量。
                const toolCallArgStreaming =
                    this.task_status === 'running' &&
                    updated_part_index === content.length - 1 &&
                    last_part.type === 'tool_call' &&
                    Array.isArray(last_part.toolcalls) &&
                    last_part.toolcalls.length > 0 &&
                    last_part.toolcalls.every((toolcall) => toolcall.status === 'pending');
                if (
                    (streaming || toolCallArgStreaming) &&
                    !this.shouldSendStreamingFeedback(last_message.message_id, updated_part_index, last_part)
                ) {
                    // 流式快照限频：跳过本次发送。快照始终携带全量累积文本，
                    // 下一次放行的快照会自然补齐，最终内容由非流式更新兜底。
                    return;
                }
                if (this.needsHtmlRender && !streaming) {
                    await this.renderLiveStablePart(last_part);
                }
                chunkUpdate = {
                    type: 'assistant',
                    task_id: this.task_id,
                    task_status: this.task_status,
                    message_id: last_message.message_id,
                    last_part_index: updated_part_index,
                    last_part: last_part,
                    streaming: streaming || undefined,
                    provisional: last_message.isImplicitThinkCandidatePart(updated_part_index)
                        ? 'implicit_think_close_candidate'
                        : undefined,
                    usage: last_message.usage
                };
            } else if (last_message instanceof CompactSeparatorMessage) {
                return;
            } else {
                logger.warn(
                    `unexpected last message type in sendSubscriptionFeedback: ${(last_message as { role?: string }).role}`
                );
                return;
            }

            this.publishTaskUpdate(chunkUpdate, 'subscription feedback');
            // live 增量是「一次性载荷」：快照一经发布（载荷已按 toRenderJSON 落成）就
            // 清空，否则下一次快照会把同一段文本再带一遍，渲染端的「只追加」快路径
            // 就会把这段文本重复追加一次。
            if (chunkUpdate.type === 'assistant' && chunkUpdate.last_part.type === 'tool_call') {
                for (const toolcall of chunkUpdate.last_part.toolcalls) {
                    toolcall.clearOutputDelta();
                }
            }
        } catch (err) {
            logger.error(`error sending subscription feedback for task ${this.task_id}: ${errorToMessage(err)}`);
        }
    }

    /**
     * 渲染 part，并保证 rendered 与随后随快照发出的 live 增量同源。
     *
     * live tick 与渲染都是异步的：渲染期间可能又落下一帧 tick，使 rendered 落后于
     * 增量终点。渲染端此时若走全量渲染，就会停在旧文本上，而后续增量都以新终点为
     * 基准，中间那段永久缺失（要等下一次全量渲染）。tick 间隔 200ms、渲染耗时毫秒级，
     * 检测到渲染期间发生变化后重渲染一次即可收敛。
     */
    private async renderLiveStablePart(part: AssistantMessagePart): Promise<void> {
        for (let attempt = 0; attempt < 2; attempt++) {
            const before = liveRenderSignature(part);
            await this.renderInWorkspace(async () => {
                await part.render();
            });
            if (liveRenderSignature(part) === before) return;
        }
    }

    /**
     * 向前端推送用户消息的完整替换更新（用于 slash skill 替换文本后重新渲染整条消息）
     */
    async sendUserMessageReplace(userMessage: UserMessage) {
        this.retainAvailableTaskUpdateSubscribers('user message replace');
        if (this.subscribers.length === 0) return;

        try {
            if (this.needsHtmlRender) {
                await this.renderInWorkspace(() => userMessage.render());
            }
            const chunkUpdate: TaskUpdateUserReplaceChunk = {
                type: 'user_replace',
                task_id: this.task_id,
                task_status: this.task_status,
                message_id: userMessage.message_id,
                parts: Array.isArray(userMessage.content) ? [...userMessage.content] : [],
                rawText: userMessage.rawText,
                metadata: userMessage.metadata,
                internal: userMessage.internal,
                timestamp: userMessage.timestamp
            };
            this.publishTaskUpdate(chunkUpdate, 'user message replace');
        } catch (err) {
            logger.error(`error sending user message replace for task ${this.task_id}: ${errorToMessage(err)}`);
        }
    }

    async sendAssistantMessageReplace(assistantMessage: AssistantMessage) {
        this.retainAvailableTaskUpdateSubscribers('assistant message replace');
        if (this.subscribers.length === 0) return;

        try {
            // 全量渲染一次（ALS workspace 上下文），保证所有 part 的 rendered 缓存
            // 对全量快照与后续增量快照都正确；增量只是发送侧的载荷裁剪。
            if (this.needsHtmlRender) {
                await this.renderInWorkspace(() => assistantMessage.render());
            }
            const allParts = Array.isArray(assistantMessage.content) ? [...assistantMessage.content] : [];
            const chunkUpdate: TaskUpdateAssistantReplaceChunk = {
                type: 'assistant_replace',
                task_id: this.task_id,
                task_status: this.task_status,
                message_id: assistantMessage.message_id,
                parts: allParts,
                usage: assistantMessage.usage,
                metadata: assistantMessage.metadata
            };

            // 增量优化：对支持增量的订阅方，消息只增长了尾部新 parts 且规模可观时，
            // 只发送尾部新 parts（unmodifiedTail 指明被省略的前缀长度）。收缩/等长/
            // 小规模追加一律走全量快照。partCount 按订阅方分别跟踪，各自独立演化。
            // 非增长替换意味着 parts 内容可能已变化（tool result、error 追加、回滚），
            // 用长度无法证明前缀未变，必须全量。
            const REPLACE_DELTA_MIN_TAIL = 8;
            const sequence = ++this._taskUpdateSequence;
            for (const subscriber of this.subscribers) {
                if (!subscriber.isAvailable()) continue;
                const perSubscriber: TaskUpdateAssistantReplaceChunk = { ...chunkUpdate };
                if (subscriber.supportsReplaceDelta) {
                    const tracking = replacePartCountTracker.get(subscriber.subscription_id);
                    const previousCount =
                        tracking?.messageId === assistantMessage.message_id ? tracking.partCount : undefined;
                    if (
                        previousCount !== undefined &&
                        allParts.length > previousCount &&
                        allParts.length - previousCount >= REPLACE_DELTA_MIN_TAIL
                    ) {
                        perSubscriber.parts = allParts.slice(previousCount);
                        perSubscriber.unmodifiedTail = previousCount;
                    }
                    replacePartCountTracker.set(subscriber.subscription_id, {
                        messageId: assistantMessage.message_id,
                        partCount: allParts.length
                    });
                }
                try {
                    subscriber.send(perSubscriber, sequence);
                } catch (err) {
                    logger.error(
                        `failed to publish assistant message replace to subscriber ${subscriber.subscription_id}: ${errorToMessage(err)}`
                    );
                }
            }
        } catch (err) {
            logger.error(`error sending assistant message replace for task ${this.task_id}: ${errorToMessage(err)}`);
        }
    }

    async sendRetryFeedback(update: Omit<TaskUpdateRetryChunk, 'type' | 'task_id' | 'task_status'>) {
        return sendRetryFeedbackForTask(this, update);
    }

    /**
     * 推送一条 assistant 消息的「终态渲染快照」（issue #332）。
     *
     * hook 拒绝后的重试会丢弃当前 assistant 消息并新建空消息重跑，若不补发快照，
     * 被打断的消息将永远停留在流式原始态：主进程从未执行最终 markdown+KaTeX
     * 渲染（流式期间的增量快照有意跳过渲染），前端会看到 `$...$` 等 LaTeX
     * 源码，思考块也停在"思考中"。
     *
     * 消息是否定型由 finalized 标记表达，task_status 必须携带真实值（快照
     * 发出时任务通常仍为 running）。若误报 stopped，waitUntilFinished 的
     * 等待者会被提前释放，headless 将在续跑轮次执行前导出退出（exit=0）。
     */
    private async sendFinalizedAssistantSnapshot(message: AssistantMessage): Promise<void> {
        this.retainAvailableTaskUpdateSubscribers('assistant final snapshot');
        if (this.subscribers.length === 0) return;
        try {
            if (this.needsHtmlRender) {
                await this.renderInWorkspace(() => message.render());
            }
            this.publishTaskUpdate(
                {
                    type: 'assistant_replace',
                    task_id: this.task_id,
                    task_status: this.task_status,
                    finalized: true,
                    message_id: message.message_id,
                    parts: Array.isArray(message.content) ? [...message.content] : [],
                    usage: message.usage,
                    metadata: message.metadata
                },
                'assistant final snapshot'
            );
        } catch (err) {
            logger.error(`error sending assistant final snapshot for task ${this.task_id}: ${errorToMessage(err)}`);
        }
    }

    async buildToolsets(): Promise<BaseToolset[]> {
        // 交互工具集仅在当前 turn 由用户交互发起时挂载，并优先使用本轮声明的绑定。
        const interactive = this.isTurnInteractive();
        let interactionToolset = interactive ? this.getActiveInteractionToolset() : null;
        if (interactive && !interactionToolset) {
            // 内部入口（channel/agentoffice 等）创建的任务未在创建时注入交互工具集，
            // 被用户手动打开后需按需从 platform 补充注入。
            interactionToolset = getPlatform().createInteractionToolset(this);
            this.interactionToolset = interactionToolset;
        }
        return buildToolsetsForTask(this, interactionToolset);
    }

    /**
     * 取消当前等待中的交互提示（模式切换为不交互模式时调用）。
     */
    cancelInteractionPrompts(): void {
        this.getActiveInteractionToolset()?.cancelAll();
    }

    /**
     * 声明本 turn 的交互归属（在 turn 起点、构建工具集之前调用）。
     * 传 null 表示本轮沿用任务默认 provider；绑定不做持久化，也不跨 turn 复用。
     */
    setTurnInteractionBinding(binding: TurnInteractionBinding | null): void {
        this._turnInteractionBinding = binding;
    }

    /** 本 turn 是否由用户交互发起（决定是否挂载交互工具集）。 */
    isTurnInteractive(): boolean {
        return this._turnInteractionBinding?.interactive === true;
    }

    /** 本 turn 生效的权限审批 provider：turn 绑定优先，其次任务默认。 */
    getActivePermissionPrompt(): PermissionPromptProvider | null {
        const bound = this._turnInteractionBinding?.permissionPrompt;
        return bound === undefined ? this.harnessContext.permissionPrompt : bound;
    }

    /** 本 turn 生效的交互工具集：turn 绑定优先，其次任务默认。 */
    getActiveInteractionToolset(): InteractiveToolset | null {
        const bound = this._turnInteractionBinding?.interactionToolset;
        return bound === undefined ? this.interactionToolset : bound;
    }

    async ensureToolsResolved() {
        return ensureToolsResolvedForTask(this);
    }

    resolveAllToolCalls() {
        return resolveAllToolCallsForTask(this);
    }

    resolveToolForCall(tool_call: ToolCall): BaseTool<any> | undefined {
        return resolveToolForCallForTask(this, tool_call);
    }

    async handleToolPermissions(
        tool: BaseTool<any>,
        args: Record<string, unknown>,
        tool_call: ToolCall
    ): Promise<boolean> {
        return handleToolPermissionsForTask(this, tool, args, tool_call);
    }

    /**
     * @returns 工具调用钩子的拒绝反馈或文本重复的中断反馈；未被中断时返回 false
     */
    async processCompletion(modelRequestOptions?: TaskModelRequestOptions): Promise<TurnInterruptFeedback | false> {
        return processTaskCompletion(this, modelRequestOptions);
    }

    /**
     * 完成一个工具调用的实际执行过程, 并将结果直接写入 tool_call 中
     * @param tool_call 要被执行的工具调用
     * @param skipPermission 是否跳过权限检查（已在 processToolCalls 预检阶段完成时为 true）
     */
    async processToolCall(tool_call: ToolCall, skipPermission = false): Promise<void> {
        if (!tool_call.tool_name) {
            logger.error('tool_call has no tool_name');
            tool_call.status = 'error';
            tool_call.result = 'tool_call has no tool_name';
            return;
        }

        const tool = this.chat_context.getTool(tool_call.tool_name);
        if (tool === undefined) {
            logger.error(`tool ${tool_call.tool_name} not found`);
            tool_call.status = 'error';
            tool_call.result = `tool ${tool_call.tool_name} not found`;
            return;
        }

        if (this.extensions.beforeToolCall(tool_call)) {
            return;
        }

        const profilerToken = this.profiler?.beginTool(tool_call.tool_name, this._currentTurn);

        tool_call.setTool(tool);
        // 进入执行阶段的标志：只要 beforeToolCall（执行阶段入口）被触发，
        // 无论 execute 成功/失败/抛错，afterToolCall 都必须成对触发
        let execEntered = false;
        try {
            let args: Record<string, unknown> = {};
            if (tool_call.args_string) {
                const repaired = repairJsonString(tool_call.args_string);
                args = JSON.parse(repaired);
                // 同步更新为修复后的合法 JSON，避免下游 sanitizeOutboundMessage
                // 因 JSON.parse 失败而清空参数
                tool_call.args_string = repaired;
            }
            // 让 validate 钩子可见初始参数，允许其就地修改 args_object/args_string
            tool_call.args_object = args;

            /* beforeToolCallValidate：在参数校验与权限检查之前触发，钩子可拒绝
             * 或就地修改 tool_call.args_object / args_string 以更正参数；
             * 修改后的参数随后进入校验与权限阶段 */
            const validateFeedback = await this.hooks.checkBeforeToolCallValidate({ task: this, toolCall: tool_call });
            if (validateFeedback.operation === 'deny') {
                tool_call.status = 'error';
                tool_call.result = validateFeedback.message;
                return;
            }

            // 钩子是否替换了参数对象（用于决定是否回写 args_string）
            const hookModifiedArgs = tool_call.args_object !== args;

            const validation = tool.validateArgs(tool_call.args_object ?? args);
            if (validation.success === false) {
                logger.error(`tool ${tool_call.tool_name} validation failed: ${validation.error}`);
                tool_call.args_object = tool_call.args_object ?? args;
                tool_call.status = 'error';
                tool_call.result = validation.error;
                return;
            }

            args = validation.data as Record<string, unknown>;
            tool_call.args_object = args;
            // 钩子替换过参数对象，或校验阶段发生过自动修复（如 CallSkillTool 平铺参数还原）时，
            // 将规范化参数回写 args_string（修复即回写策略），保证历史回放/持久化看到的是实际执行的参数；
            // 否则保留原始修复字符串，避免覆盖 jsonrepair 已修复的合法 JSON（见 sanitize-outbound 测试）
            if (hookModifiedArgs || validation.repaired) {
                tool_call.args_string = JSON.stringify(args);
            }
            tool_call.status = 'running';

            await this.sendSubscriptionFeedback();

            /* 在执行工具前检查是否任务已经被用户手动中止 */
            if (this.task_status === 'stopped') {
                logger.info(`tool ${tool_call.tool_name} skipped: task stopped`);
                tool_call.status = 'error';
                tool_call.result = '任务已停止';
                return;
            }

            if (!skipPermission) {
                /* 权限检查：工具声明所需权限 → 引擎判定 → allow/deny/ask */
                const permissionDenied = await handleToolPermissionsForTask(this, tool, args, tool_call);
                if (permissionDenied) {
                    return;
                }
            }

            // ===== 执行阶段开始：beforeToolCall / execute / afterToolCall 成对 =====
            const hookFeedback = await TelemetryOperationRegistry.aroundOperation(
                new TelemetryOperation('hook.before_tool_call', {
                    'tool.name': tool_call.tool_name
                }),
                () => this.hooks.checkBeforeToolCall({ task: this, toolCall: tool_call })
            );

            // 检查 beforeToolCall hook 是否已阻止执行（如 AgentGate 安全拦截）
            if (hookFeedback.operation === 'deny') {
                logger.error(`tool ${tool_call.tool_name} denied by hook: ${hookFeedback.message}`);
                tool_call.status = 'error';
                tool_call.result = hookFeedback.message;
                return;
            }

            // 至此通过所有前置检查，正式进入执行阶段：无论 execute 成功/抛错，
            // afterToolCall（afterexec）都必须成对触发
            execEntered = true;

            const toolOperation = new TelemetryOperation('tool.execute', {
                'tool.name': tool_call.tool_name
            });

            const result = await TelemetryOperationRegistry.aroundOperation(toolOperation, async () => {
                const r = await tool.execute(
                    args,
                    (result) => {
                        tool_call.result = result.result;
                        tool_call.result_object = result.result_object;
                        // 终端 live 增量：tick 推送携带 outputDelta 时同步到 toolcall，
                        // 供渲染端做无解析的文本追加；非终端工具不携带，显式清理残留。
                        if (result.outputDelta !== undefined) {
                            // 累积而不是覆盖：合并器会跳过中间帧，覆盖会让被跳过那帧
                            // 的文本从所有后续快照里消失（渲染端只追加，不会自愈）。
                            tool_call.queueOutputDelta(result.outputDelta, result.outputReset);
                            // 终端 live tick 走任务级合并器：单次快照渲染 + IPC 慢于 tick 间隔时，
                            // fire-and-forget 的推送会无界堆积（任务越多界面越卡）；合并后
                            // 同一时刻只有一次推送在飞，期间的新状态只补发一次最新值。
                            this.live_feedback_coalescer.push();
                            return;
                        }
                        tool_call.clearOutputDelta();
                        // 非 live 更新（一次性状态/结果）保持即时审计语义，不参与合并
                        return this.sendSubscriptionFeedback();
                    },
                    this,
                    tool_call
                );
                toolOperation.setAttribute('tool.status', r.status);
                return r;
            });
            // stop() 可能已在工具执行期间把该调用标记为 interrupted；
            // 晚到的真实结果不能覆盖“任务已停止”，否则用户会看到工具“成功”，
            // 但中断标记和副作用语义已经不一致。
            const interrupted =
                (tool_call.result_object as { interrupted?: boolean } | undefined)?.interrupted === true;
            if (!interrupted && !this.isTaskStopped()) {
                tool_call.status = result.status;
                tool_call.result = result.result;
                tool_call.result_object = result.result_object;
            }
            // 终态渲染走全量 rendered，live 增量字段不再有意义，避免持久化残留。
            tool_call.clearOutputDelta();
        } catch (err) {
            const interrupted =
                (tool_call.result_object as { interrupted?: boolean } | undefined)?.interrupted === true;
            if (!interrupted) {
                logger.error(err);
                tool_call.status = 'error';
                tool_call.result = `工具运行错误: ${err}`;
            }
        } finally {
            if (profilerToken !== undefined) {
                this.profiler?.endTool(profilerToken, { status: tool_call.status });
            }
            if (execEntered) {
                await TelemetryOperationRegistry.aroundOperation(
                    new TelemetryOperation('hook.after_tool_call', {
                        'tool.name': tool_call.tool_name,
                        'tool.status': tool_call.status
                    }),
                    () => this.hooks.noticeAfterToolCall({ task: this, toolCall: tool_call })
                );
            }
            try {
                await AgentExecutionInstrumentationRegistry.recordToolCall({
                    taskId: this.task_id,
                    toolCall: tool_call
                });
            } catch (instrumentationError) {
                logger.error('TaskState.processToolCall: instrumentation error', instrumentationError);
            }
            if (this.needsHtmlRender) {
                await this.renderInWorkspace(() => tool_call.freezeRenderResult());
            }
            recordEvidenceCardToolCall(this, tool_call);
            // 工具结果图片外置（issue #341）：只外置已被压缩接管（result_storage /
            // microcompact / legacy compress_id）的条目——压缩后模型可见内容不再依赖
            // result 本体，外置才是纯收益；未压缩条目的图片活跃窗口内每轮请求都要
            // 发给模型，保持内联可避免请求构建期的回灌读盘。本接缝通常已由全局
            // afterToolCallLargeResultToArtifact 压缩超长文本结果，未压缩的多为截图类
            // 小文本大图调用；函数内部按条目幂等且吞错，不影响工具结果本身。
            try {
                await migrateInlineToolResultImages(this);
            } catch (externalizeError) {
                logger.warn(`image externalization skipped for task ${this.task_id}: ${externalizeError}`);
            }
        }
    }
    /**
     * Process the tool calls in the last message
     * @returns true if there are tool calls to process, false otherwise
     */
    async processToolCalls(): Promise<boolean> {
        const lastMessage = this.chat_context.lastMessage();
        if (!(lastMessage instanceof AssistantMessage)) {
            return false;
        }

        const pendingCalls: { tool_call: ToolCall; partIndex: number }[] = [];

        for (const message of this.chat_context.messages) {
            if (message instanceof AssistantMessage) {
                const content = Array.isArray(message.content) ? message.content : [];
                for (let index = 0; index < content.length; index++) {
                    const part = content[index];
                    if (!part || part.type !== 'tool_call') {
                        continue;
                    }
                    const toolcalls = Array.isArray(part.toolcalls) ? part.toolcalls : [];
                    for (const tool_call of toolcalls) {
                        if (!tool_call) continue;
                        if (tool_call.status !== 'pending') {
                            continue;
                        }
                        pendingCalls.push({ tool_call, partIndex: index });
                    }
                }
            }
        }

        if (pendingCalls.length === 0) {
            return false;
        }

        // 阶段 1：串行完成所有权限检查（避免多个权限提示同时弹出）
        const permissionResults = new Map<ToolCall, boolean>();
        for (const { tool_call, partIndex } of pendingCalls) {
            if (this.extensions.beforeToolCall(tool_call)) {
                permissionResults.set(tool_call, true);
                if (this.needsHtmlRender)
                    await this.renderInWorkspace(async () => {
                        await tool_call.render();
                    });
                await this.sendSubscriptionFeedback(partIndex);
                continue;
            }
            const tool = resolveToolForCallForTask(this, tool_call);
            if (tool) {
                let args: Record<string, unknown> = {};
                try {
                    if (tool_call.args_string) {
                        const repaired = repairJsonString(tool_call.args_string);
                        args = JSON.parse(repaired);
                    }
                } catch {
                    // parse 失败时不做预检，让 processToolCall 里处理
                }
                const denied = await handleToolPermissionsForTask(this, tool, args, tool_call);
                permissionResults.set(tool_call, denied);
            }
        }

        // 阶段 2：执行所有通过权限检查的工具（已拒绝的跳过执行阶段）
        // 标记了 serialExecution 的工具（如文件写入类）按顺序串行执行，避免并发写入同一文件导致竞态条件
        // 其余工具并行执行；两组之间互相并发
        const executeOne = async ({ tool_call, partIndex }: { tool_call: ToolCall; partIndex: number }) => {
            try {
                const alreadyDenied = permissionResults.get(tool_call);
                if (alreadyDenied) {
                    if (this.needsHtmlRender)
                        await this.renderInWorkspace(async () => {
                            await tool_call.render();
                        });
                    await this.sendSubscriptionFeedback(partIndex);
                    return;
                }
                await this.processToolCall(tool_call, true);
                if (this.needsHtmlRender)
                    await this.renderInWorkspace(async () => {
                        await tool_call.render();
                    });
                await this.sendSubscriptionFeedback(partIndex);
            } catch (err) {
                logger.error(
                    `task ${this.task_id}: tool call execution crashed: ${(err as Error)?.message || String(err)}`
                );
                tool_call.status = 'error';
                tool_call.result = `工具执行异常: ${(err as Error)?.message || String(err)}`;
                try {
                    if (this.needsHtmlRender)
                        await this.renderInWorkspace(async () => {
                            await tool_call.render();
                        });
                    await this.sendSubscriptionFeedback(partIndex);
                } catch (renderErr) {
                    logger.error(
                        `task ${this.task_id}: failed to render tool call error state: ${(renderErr as Error)?.message || String(renderErr)}`
                    );
                }
            }
        };

        const serialCalls: { tool_call: ToolCall; partIndex: number }[] = [];
        const parallelCalls: { tool_call: ToolCall; partIndex: number }[] = [];
        for (const item of pendingCalls) {
            const tool = resolveToolForCallForTask(this, item.tool_call);
            if (tool?.serialExecution) {
                serialCalls.push(item);
            } else {
                parallelCalls.push(item);
            }
        }

        await Promise.all([
            // 串行执行文件写入类工具
            (async () => {
                for (const item of serialCalls) {
                    await executeOne(item);
                }
            })(),
            // 并行执行其余工具
            Promise.all(parallelCalls.map(executeOne))
        ]);

        return true;
    }

    /**
     * 执行任务的一个轮次
     *
     * 从收到消息，到反复执行工具获取结果，直到没有新的工具要执行为止，这样的过程我们
     * 称为一个轮次 (turn)。processTaskTurn 负责这个执行过程以及相关的钩子判断。
     */
    /** 当前 turn 索引，供 profiler 记录 */
    _currentTurn: number = 0;

    async processTaskTurn(options: ProcessTaskTurnOptions = {}) {
        const myGeneration = options.generation ?? ++this._turnGeneration;
        this.userVisibleReplySent = false;
        const modelRequestOptions = options.modelRequestOptions;
        this.lastTerminationState = null;
        this._turnRunning = true;
        this.inputQueue.accepting = true;
        this.publishInputQueue();
        const modelInfo = this.resolveBenchmarkUsageModelInfo();
        const instrumentationContext = options.instrumentationContext;
        let turnFailure: unknown;
        let userPrompt: string | undefined;
        for (let i = this.chat_context.messages.length - 1; i >= 0; i--) {
            const message = this.chat_context.messages[i];
            if (message instanceof UserMessage) {
                userPrompt = message.getPlainText().substring(0, 200);
                break;
            }
        }

        await AgentExecutionInstrumentationRegistry.aroundTaskTurn(
            {
                taskId: this.task_id,
                turnId: this._activeTurnMetadata?.execution?.turnId ?? this.getTurnId(myGeneration),
                taskName: this.task_name ?? undefined,
                parentTaskId: this.parent_id,
                userPrompt,
                workspace: this.getWorkspace(),
                chatContext: this.chat_context,
                externalContext: instrumentationContext,
                model: modelInfo.model,
                recordGenerations: modelInfo.provider !== 'myagent',
                metadata: {
                    taskName: this.task_name,
                    parentTaskId: this.parent_id,
                    provider: modelInfo.provider,
                    providerID: modelInfo.provider,
                    modelID: modelInfo.model,
                    ...instrumentationContext?.metadata
                },
                getOutcome: () => ({
                    taskID: this.task_id,
                    sessionID: instrumentationContext?.output?.sessionID,
                    workspace: this.getWorkspace(),
                    providerID: modelInfo.provider,
                    modelID: modelInfo.model,
                    mode: instrumentationContext?.output?.mode ?? this.activeModeId,
                    agent: instrumentationContext?.output?.agent ?? this.agentId,
                    cost: instrumentationContext?.output?.cost,
                    completedAt: this.finished_at?.getTime(),
                    failure: turnFailure,
                    metadata: {
                        providerID: modelInfo.provider,
                        modelID: modelInfo.model
                    }
                })
            },
            async () => {
                let hookRejectCount = 0;
                let consecutiveDegeneration = 0;
                this._currentTurn = 0;
                await TelemetryOperationRegistry.aroundOperation(new TelemetryOperation('hook.before_turn_start'), () =>
                    this.hooks.noticeBeforeTurnStart({ task: this })
                );
                let shouldScheduleSessionMemoryUpdate = false;
                let acceptedTurn = false;
                let pendingToolcallFeedback: string | undefined;
                const removeToolcallFeedback = this.hooks.onTailcardGenerate(({ task }) => {
                    if (task === this && this._turnGeneration === myGeneration && pendingToolcallFeedback) {
                        return { id: 'tool-call-rejection', content: pendingToolcallFeedback };
                    }
                    return undefined;
                });

                try {
                    while (this.task_status !== 'stopped') {
                        // 在每次异步操作后检查是否被新的 turn 取代
                        if (this._turnGeneration !== myGeneration) return;

                        try {
                            if (await this.materializePendingUserInputs(myGeneration)) consecutiveDegeneration = 0;
                            if (this._turnGeneration !== myGeneration) return;
                            if ((this.task_status as TaskStatus) === 'stopped') break;
                            const toolcallRejection = await this.processCompletion(modelRequestOptions);
                            pendingToolcallFeedback = undefined;
                            if (this._turnGeneration !== myGeneration) return;
                            // @ts-expect-error 这里的task_status可能通过前端的请求被随时中止
                            if (this.task_status === 'stopped') {
                                break;
                            }

                            // 拒绝原因是给模型的协议文本，不参与本地化。
                            // 只有工具调用被拒绝才走这条反馈；文本重复的中断通过 internal message 告知模型。
                            const rejectionReason =
                                toolcallRejection && toolcallRejection.operation === 'reject'
                                    ? (typeof toolcallRejection.message === 'string' &&
                                          toolcallRejection.message.trim()) ||
                                      'The previous tool call was rejected. Check the tool name and arguments before retrying.'
                                    : undefined;
                            const degeneration =
                                toolcallRejection && toolcallRejection.operation === 'degeneration'
                                    ? toolcallRejection
                                    : undefined;
                            const interrupted = degeneration ? this.chat_context.lastMessage() : undefined;
                            const materializedExtensionEvents = await this.extensions.checkpoint('after_completion', {
                                includeSupplements: false
                            });
                            if (this._turnGeneration !== myGeneration) return;
                            // @ts-expect-error 这里的task_status可能通过前端的请求被随时中止
                            if (this.task_status === 'stopped') {
                                break;
                            }
                            if (materializedExtensionEvents && degeneration) {
                                // 新目标优先。续跑请求发出前结算旧调用，防止模型补发后两份调用都被执行。
                                if (
                                    this.markInterruptedToolCalls(
                                        t('toolcall.interrupted_by_context_update'),
                                        'context_updated'
                                    )
                                ) {
                                    this.persistLater();
                                }
                            }
                            const hasToolCalls = !materializedExtensionEvents && (await this.processToolCalls());
                            if (this._turnGeneration !== myGeneration) return;

                            consecutiveDegeneration =
                                degeneration && !materializedExtensionEvents ? consecutiveDegeneration + 1 : 0;

                            // 正文/思考内容被判定为重复循环并已截断：把提示作为 internal message
                            // 注入上下文，让模型在下一轮重新给出结论或工具调用。
                            if (degeneration) {
                                const exhausted = consecutiveDegeneration >= MAX_CONSECUTIVE_DEGENERATION;
                                if (interrupted instanceof AssistantMessage) {
                                    if (exhausted) {
                                        interrupted.appendError(
                                            t('task.repetition_limit.title'),
                                            t('task.repetition_limit.detail')
                                        );
                                    }
                                    await this.sendFinalizedAssistantSnapshot(interrupted);
                                    if (this._turnGeneration !== myGeneration) return;
                                    if ((this.task_status as TaskStatus) === 'stopped') break;
                                }
                                if (exhausted) {
                                    this.extensions.onTurnIterationFailed('repetition_loop_limit', false);
                                    break;
                                }
                                // 扩展事件可能已经建立下一轮的 assistant，提示插在它前面。
                                const latest = this.chat_context.lastMessage();
                                const nextAssistant =
                                    materializedExtensionEvents &&
                                    latest instanceof AssistantMessage &&
                                    latest !== interrupted
                                        ? latest
                                        : undefined;
                                this.appendInternalUserMessageToContext(
                                    degeneration.message,
                                    { origin: { source: 'system', reason: 'repetition_loop' } },
                                    undefined,
                                    nextAssistant
                                );
                                if (!nextAssistant) {
                                    const assistant = new AssistantMessage([], {
                                        allowThinkTagParsing: this.model
                                            ? (Setting.getInstance().getModelInstance(this.model, 'chat')
                                                  ?.auto_parse_think_tags ?? false)
                                            : false
                                    });
                                    assistant.metadata = this.withAssistantTurnExecutionMetadata(
                                        this._activeTurnMetadata ?? {}
                                    );
                                    this.chat_context.appendMessage(assistant);
                                }
                                logger.warn(
                                    `task ${this.task_id}: repetition loop interrupted, ` +
                                        `${degeneration.discardedChars} chars discarded`
                                );
                            }
                            if (materializedExtensionEvents) {
                                hookRejectCount = 0;
                                this._currentTurn++;
                                continue;
                            }
                            if (hasToolCalls) {
                                // 工具结果沿用当前 assistant 消息，只在下一次请求的 TailCard 中附带拒绝原因。
                                pendingToolcallFeedback = rejectionReason;
                                const materializedExtensionEventsAfterTools = await this.extensions.checkpoint(
                                    'after_tools',
                                    {
                                        includeSupplements: false
                                    }
                                );
                                if (this._turnGeneration !== myGeneration) return;
                                // @ts-expect-error 这里的task_status可能通过前端的请求被随时中止
                                if (this.task_status === 'stopped') {
                                    break;
                                }
                                if (materializedExtensionEventsAfterTools) {
                                    hookRejectCount = 0;
                                    this._currentTurn++;
                                    continue;
                                }
                                hookRejectCount = 0;
                                this._currentTurn++;
                                await this.extensions.checkpoint('after_tool_turn');
                                if (this._turnGeneration !== myGeneration) return;
                                // @ts-expect-error 这里的task_status可能通过前端的请求被随时中止
                                if (this.task_status === 'stopped') {
                                    break;
                                }

                                continue;
                            }

                            // 没有工具调用但刚刚被重复检测打断：直接进入下一轮请求，
                            // 让模型在 internal message 的提示下重新组织输出。
                            if (degeneration) {
                                this._currentTurn++;
                                continue;
                            }

                            if (await this.materializePendingUserInputs(myGeneration)) continue;
                            const materializedExtensionEventsBeforeFinish =
                                await this.extensions.checkpoint('before_finish');
                            if (this._turnGeneration !== myGeneration) return;
                            // @ts-expect-error 这里的task_status可能通过前端的请求被随时中止
                            if (this.task_status === 'stopped') {
                                break;
                            }
                            if (materializedExtensionEventsBeforeFinish) {
                                hookRejectCount = 0;
                                this._currentTurn++;
                                continue;
                            }

                            // 检查是否需要拒绝当前 turn
                            let turnRejected: boolean;
                            let turnRejectedReason: string = '';

                            if (rejectionReason) {
                                turnRejected = true;
                                turnRejectedReason = rejectionReason;
                            } else {
                                const checkHooks = await TelemetryOperationRegistry.aroundOperation(
                                    new TelemetryOperation('hook.before_finish_turn'),
                                    () => this.hooks.checkBeforeFinishTurn({ task: this, modelRequestOptions })
                                );
                                if (this._turnGeneration !== myGeneration) return;
                                const materializedExtensionEventsAfterHooks =
                                    await this.extensions.checkpoint('after_finish_hooks');
                                if (this._turnGeneration !== myGeneration) return;
                                // @ts-expect-error 这里的task_status可能通过前端的请求被随时中止
                                if (this.task_status === 'stopped') {
                                    break;
                                }
                                if (materializedExtensionEventsAfterHooks) {
                                    hookRejectCount = 0;
                                    this._currentTurn++;
                                    continue;
                                }
                                if (checkHooks.operation === 'finish') {
                                    turnRejected = false;
                                } else {
                                    turnRejected = true;
                                    turnRejectedReason = checkHooks.message;
                                }
                            }

                            if (this.inputQueue.hasPending) continue;
                            if (turnRejected === false) {
                                if (!this.inputQueue.closeIfEmpty()) continue;
                                acceptedTurn = true;
                                shouldScheduleSessionMemoryUpdate = true;
                                break;
                            } else {
                                hookRejectCount++;
                                if (hookRejectCount >= 10) {
                                    logger.warn(
                                        `task ${this.task_id}: beforeFinishTurn hook rejected ${hookRejectCount} times consecutively, force-ending turn`
                                    );
                                    this.extensions.onTurnIterationFailed('hook_reject_safety_cap', false);
                                    shouldScheduleSessionMemoryUpdate = true;
                                    break;
                                }
                                const backoffMs = 5_000;
                                logger.info(
                                    `task ${this.task_id}: hook rejected (attempt ${hookRejectCount}), backing off ${backoffMs}ms before retry`
                                );
                                // 重跑会丢弃当前 assistant 消息，先补发终态渲染快照，
                                // 让被打断的长消息完成最终 markdown+KaTeX 渲染（issue #332）
                                const rejectedLastMessage = this.chat_context.lastMessage();
                                if (rejectedLastMessage instanceof AssistantMessage) {
                                    await this.sendFinalizedAssistantSnapshot(rejectedLastMessage);
                                }
                                await new Promise((resolve) => setTimeout(resolve, backoffMs));
                                if (this._turnGeneration !== myGeneration) return;
                                const materializedExtensionEventsAfterBackoff =
                                    await this.extensions.checkpoint('after_hook_backoff');
                                if (this._turnGeneration !== myGeneration) return;
                                // @ts-expect-error 这里的task_status可能通过前端的请求被随时中止
                                if (this.task_status === 'stopped') {
                                    break;
                                }
                                if (materializedExtensionEventsAfterBackoff) {
                                    hookRejectCount = 0;
                                    this._currentTurn++;
                                    continue;
                                }
                                await this.appendInternalUserMessage(turnRejectedReason);
                                const autoParseThinkTags = this.model
                                    ? (Setting.getInstance().getModelInstance(this.model, 'chat')
                                          ?.auto_parse_think_tags ?? false)
                                    : false;
                                const assistant_message = new AssistantMessage([], {
                                    allowThinkTagParsing: autoParseThinkTags
                                });
                                // hook 拒绝后的重试轮次与当前 turn 同代，沿用 active turn 元数据并补充 startAt
                                assistant_message.metadata = this.withAssistantTurnExecutionMetadata(
                                    this._activeTurnMetadata ?? {}
                                );
                                this.chat_context.appendMessage(assistant_message);
                                continue;
                            }
                        } catch (iterationErr) {
                            turnFailure = iterationErr;
                            logger.error(
                                `task ${this.task_id}: turn iteration crashed: ${(iterationErr as Error)?.message || String(iterationErr)}`
                            );
                            // 异常后任务标记为 stopped，安全退出
                            this.task_status = 'stopped';
                            this.finished_at = new Date();
                            this.extensions.onTurnIterationFailed('turn_iteration_failed');
                            break;
                        }
                    }

                    // 即使被新 turn 取代，也先完成当前 turn 的 runtime interrupt 清理
                    const skipInterruptedTurnHooks =
                        this.finishRuntimeInterruptIfCurrentTurn(myGeneration) || this._contextCompactionPaused;

                    // 清理代码：仅在未被新 turn 取代时执行
                    if (this._turnGeneration !== myGeneration) return;

                    if (this.task_status !== 'stopped') {
                        // turn 自然终止：以错误 part 收尾（模型服务错误等不可恢复错误）时标记
                        // failed，供侧栏/任务列表区分失败与正常完成。用户停止与压缩暂停已
                        // 先行置 stopped，不会进入此分支。
                        const failed = this.lastAssistantMessageEndsWithError();
                        this.task_status = failed ? 'failed' : 'stopped';
                        const goalStatus = this.goal_state?.status;
                        this.finished_successfully =
                            acceptedTurn &&
                            !failed &&
                            (!goalStatus || goalStatus === 'complete' || goalStatus === 'cleared') &&
                            (this.lastTerminationState === null || this.lastTerminationState === 'finished');
                        this.waiting_for_reply = acceptedTurn && !failed && this.lastTerminationState === 'question';
                    }
                    if (!skipInterruptedTurnHooks) {
                        try {
                            await this.hooks.noticeAfterFinishTurn({ task: this });
                        } catch (err) {
                            logger.error(
                                `task ${this.task_id}: noticeAfterFinishTurn failed: ${(err as Error)?.message || String(err)}`
                            );
                        }
                    } else {
                        shouldScheduleSessionMemoryUpdate = false;
                    }
                    if (this._turnGeneration !== myGeneration) return;
                    const completedAt = new Date();
                    this.finished_at = completedAt;
                    this.finalizeTurnFinishAt(myGeneration);
                    if (shouldScheduleSessionMemoryUpdate) {
                        this.recordMicrocompactAssistantCompleted(completedAt);
                    }
                    this.extensions.onTurnSettled();
                    this.inputQueue.returnPending();
                    this.publishInputQueue();
                    this.persistLater();
                    this.sendSubscriptionFeedback();
                    this.task_manager_state.publishTaskListUpdate();
                    this.extensions.afterTurnFinished();
                    if (shouldScheduleSessionMemoryUpdate) {
                        this.scheduleSessionMemoryUpdateAfterCompletion(modelRequestOptions);
                    }
                } catch (turnSettleErr) {
                    // 收尾阶段（finish hooks 之后）异常同样需要固化 finishAt，保证本轮耗时数据不丢失
                    if (this._turnGeneration === myGeneration) {
                        this.finalizeTurnFinishAt(myGeneration);
                        this.persistLater();
                    }
                    throw turnSettleErr;
                } finally {
                    removeToolcallFeedback();
                    if (this._turnGeneration === myGeneration) {
                        this.inputQueue.accepting = false;
                        this._turnRunning = false;
                        this._activeTurnMetadata = undefined;
                        this._activeModelRequestOptions = undefined;
                    }
                }
            }
        );
    }

    async render() {
        // 渲染链路含大量 await，模块级全局 workspace 会被并发任务互相覆盖；
        // ALS 把 workspace 绑定在本次调用的异步链上，per-part 解析始终正确。
        return runWithRenderWorkspace(this.getWorkspace() || null, async () => {
            for (const message of this.chat_context.messages) {
                await message.render();
            }
        });
    }

    /**
     * 在任务工作空间上下文中渲染消息/part。
     * file pill 扩展按渲染 workspace 解析相对路径；sendSubscriptionFeedback、
     * message replace 等带外渲染不在 render() 的作用域内，必须显式包上
     * workspace，否则相对路径会按主进程 CWD 解析成错误绝对路径并缓存进
     * rendered（表现为点击 pill 提示文件不存在）。
     */
    private renderInWorkspace(render: () => Promise<void>): Promise<void> {
        return runWithRenderWorkspace(this.getWorkspace() || null, render) as Promise<void>;
    }

    addSubscriber(subscriber: BaseTaskUpdateSubscriber) {
        this.subscribers.push(subscriber);
        if (subscriber.keepsTaskMemoryLoaded) this.recordTaskViewHeartbeat(subscriber);
        return subscriber.subscription_id;
    }

    /**
     * Remove a subscriber for task update
     * @param subscription_id the subscription id
     * @returns true if the subscriber was removed, false otherwise
     */
    removeSubscriber(subscription_id: string) {
        const subscriber = this.subscribers.find((s) => s.subscription_id === subscription_id);
        if (subscriber === undefined) {
            logger.error('subscriber not found for task', this.task_id);
            return false;
        }

        this.subscribers = this.subscribers.filter((s) => s.subscription_id !== subscription_id);
        this.releaseWaitingTaskView(subscriber);
        logger.info('task update subscriber removed for task', this.task_id);
        return true;
    }
}

export function isTaskVisibleForDeveloperMode(
    task: Pick<TaskState, 'internal'> | null | undefined,
    developerMode: boolean
): boolean {
    return developerMode || task?.internal !== true;
}

export { TaskManagerState, BaseTaskManagerUpdateSubscriber } from '../task/manager.js';
