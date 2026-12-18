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
 * 权限系统的公共类型定义与声明接口。
 *
 * 设计原则：
 * - 本文件只包含纯类型定义和接口，不依赖任何具体的权限引擎实现
 * - 所有需要权限检查的模块只需引用本文件即可，无需感知引擎实现细节
 */

import type { ToolDisplayName } from '../../../common/tool-display-name.js';
import { normalizePath } from '../../../utils/path.js';
import type {
    PermissionAction,
    PermissionEffect,
    PermissionRequest,
    PermissionResourceType,
    PermissionRule
} from '../types/permissions.js';
import type { PermissionUserResponse } from '../interaction/contracts.js';

export type { PermissionAction, PermissionEffect, PermissionRequest, PermissionResourceType, PermissionRule };
export type { PermissionDenyReason, PermissionUserResponse } from '../interaction/contracts.js';

// ─── ResourcePath：统一的权限客体路径抽象 ────────────────────────

/**
 * 统一的权限客体路径抽象。
 *
 * 为文件、网络、技能等不同类型的资源提供统一的路径表示和前缀计算。
 * 核心能力：
 * - `getPrefixes()`: 返回从精确路径到最宽泛父级的逐层前缀列表，
 *   用于权限授权时让用户选择授权范围。
 * - `toGlobPattern()`: 将一个前缀转换为可匹配其下所有子路径的 glob 模式。
 */
export abstract class ResourcePath {
    /** 资源类别 */
    abstract readonly resourceType: PermissionResourceType;
    /** 规范化后的原始路径 */
    abstract readonly normalized: string;

    /**
     * 返回从最精确到最宽泛的前缀层级列表。
     * 每一层都是一个 { label, pattern } 对：
     * - label: 展示给用户看的可读路径
     * - pattern: 用于写入权限规则的 glob pathPattern
     *
     * 示例（文件路径 C:/Projects/OpenDesk/src/a.txt）：
     * [
     *   { label: 'C:/Projects/OpenDesk/src/a.txt', pattern: 'C:/Projects/OpenDesk/src/a.txt' },
     *   { label: 'C:/Projects/OpenDesk/src/',       pattern: 'C:/Projects/OpenDesk/src/**' },
     *   { label: 'C:/Projects/OpenDesk/',            pattern: 'C:/Projects/OpenDesk/**' },
     *   { label: 'C:/Projects/',                     pattern: 'C:/Projects/**' },
     * ]
     */
    abstract getPrefixes(): { label: string; pattern: string }[];

    /**
     * 将自身路径转换为 glob 模式，用于写入权限规则。
     * 对于精确路径直接返回自身，对于目录型（以 /** 结尾）返回 glob 模式。
     */
    abstract toGlobPattern(): string;
}

/**
 * 文件资源路径。前缀按父目录逐层展开。
 */
export class FileResourcePath extends ResourcePath {
    readonly resourceType = 'file' as const;
    readonly normalized: string;

    constructor(normalizedPath: string) {
        super();
        this.normalized = normalizedPath;
    }

    getPrefixes(): { label: string; pattern: string }[] {
        const prefixes: { label: string; pattern: string }[] = [];
        const p = this.normalized;

        // 如果路径自身是 glob 模式（如 searchPath/**），先提取 concrete 部分
        const concreteBase = p.includes('*') ? p.split('*')[0].replace(/\/+$/, '') : null;
        // 以 '/' 结尾的路径视为目录路径
        const isDirectory = !concreteBase && p.endsWith('/');

        if (isDirectory) {
            // 目录路径：第一项直接用 dir/** 作为 pattern
            const dirPath = p.replace(/\/+$/, '');
            prefixes.push({ label: dirPath + '/', pattern: escapeGlobLiteralPath(dirPath) + '/**' });
        } else if (!concreteBase) {
            // 精确文件路径：先加自身
            prefixes.push({ label: p, pattern: escapeGlobLiteralPath(p) });
        }

        // 从父目录开始逐层向上
        let dir = concreteBase || (isDirectory ? parentDir(p.replace(/\/+$/, '')) : parentDir(p));
        const seen = new Set<string>();
        while (dir && !seen.has(dir)) {
            seen.add(dir);
            prefixes.push({ label: dir + '/', pattern: escapeGlobLiteralPath(dir) + '/**' });
            const next = parentDir(dir);
            if (next === dir) break;
            dir = next;
        }

        return prefixes;
    }

    toGlobPattern(): string {
        return this.normalized;
    }
}

/**
 * 网络资源路径。前缀按 URL 层级展开。
 * 例如 https://api.example.com/v1/users → [精确URL, https://api.example.com/v1/**, https://api.example.com/**]
 */
export class NetworkResourcePath extends ResourcePath {
    readonly resourceType = 'network' as const;
    readonly normalized: string;

    constructor(normalizedUrl: string) {
        super();
        this.normalized = normalizedUrl;
    }

    getPrefixes(): { label: string; pattern: string }[] {
        const prefixes: { label: string; pattern: string }[] = [];
        prefixes.push({ label: this.normalized, pattern: escapeGlobLiteralPath(this.normalized) });

        try {
            const url = new URL(this.normalized);
            const origin = url.origin;
            const pathParts = url.pathname.split('/').filter(Boolean);

            for (let i = pathParts.length - 1; i >= 0; i--) {
                if (i > 0) {
                    const subPath = pathParts.slice(0, i).join('/');
                    prefixes.push({
                        label: origin + '/' + subPath + '/',
                        pattern: escapeGlobLiteralPath(origin + '/' + subPath) + '/**'
                    });
                } else {
                    prefixes.push({ label: origin + '/', pattern: escapeGlobLiteralPath(origin) + '/**' });
                }
            }
        } catch {
            // URL 解析失败，只返回精确路径
        }
        return prefixes;
    }

    toGlobPattern(): string {
        return this.normalized;
    }
}

/**
 * 技能资源路径。前缀为 bundleName/skillName → bundleName/**。
 */
export class SkillResourcePath extends ResourcePath {
    readonly resourceType = 'skill' as const;
    readonly normalized: string;

    constructor(normalizedPath: string) {
        super();
        this.normalized = normalizedPath;
    }

    getPrefixes(): { label: string; pattern: string }[] {
        const prefixes: { label: string; pattern: string }[] = [];
        prefixes.push({ label: this.normalized, pattern: escapeGlobLiteralPath(this.normalized) });

        const slashIdx = this.normalized.indexOf('/');
        if (slashIdx > 0) {
            const bundle = this.normalized.slice(0, slashIdx);
            prefixes.push({ label: bundle + '/', pattern: escapeGlobLiteralPath(bundle) + '/**' });
        }
        return prefixes;
    }

    toGlobPattern(): string {
        return this.normalized;
    }
}

/** 插件资源路径。插件 ID 是独立权限客体，不按文件路径拆分。 */
export class PluginResourcePath extends ResourcePath {
    readonly resourceType = 'plugin' as const;
    readonly normalized: string;

    constructor(normalizedPath: string) {
        super();
        this.normalized = normalizedPath;
    }

    getPrefixes(): { label: string; pattern: string }[] {
        return [{ label: this.normalized, pattern: escapeGlobLiteralPath(this.normalized) }];
    }

    toGlobPattern(): string {
        return this.normalized;
    }
}

/**
 * 工厂函数：根据资源类型创建对应的 ResourcePath 实例。
 */
export function createResourcePath(resourceType: PermissionResourceType, path: string): ResourcePath {
    switch (resourceType) {
        case 'file':
            return new FileResourcePath(path);
        case 'network':
            return new NetworkResourcePath(path);
        case 'skill':
            return new SkillResourcePath(path);
        case 'plugin':
            return new PluginResourcePath(path);
        default:
            return new FileResourcePath(path);
    }
}

function parentDir(p: string): string {
    const lastSlash = p.lastIndexOf('/');
    if (lastSlash <= 0) return '';
    // Windows 盘符根目录：D:/foo → D: （下一轮 parentDir('D:') 返回 '' 终止递归）
    if (lastSlash === 2 && p[1] === ':') return p.slice(0, 2);
    return p.slice(0, lastSlash);
}

/**
 * 权限检查结果
 */
export interface PermissionCheckResult {
    /** 判定结果 */
    effect: PermissionEffect;
    /** 可读的原因说明 */
    reason?: string;
    /** 原始的权限请求 */
    request: PermissionRequest;
}

/** 工具调用级权限上下文，用于命令等无法仅由资源声明表达的权限检查。 */
export interface PermissionToolCallContext {
    toolName: string;
    args: Record<string, unknown>;
    workspace?: string;
}

/**
 * 将具体资源路径转换为只匹配该路径的 glob pattern。
 * 使用字符类转义而不是反斜杠，避免路径规范化把转义符误当成目录分隔符。
 */
export function escapeGlobLiteralPath(resourcePath: string): string {
    return normalizePath(resourcePath).replace(/[*?[\]{}()!+@]/g, (character) => {
        if (character === '[') return '[[]';
        if (character === ']') return '[]]';
        return `[${character}]`;
    });
}

/**
 * 权限引擎的抽象接口。
 * 具体实现（如 GlobPermissionEnforcer）需要实现此接口。
 */
export interface PermissionEnforcer {
    /**
     * 检查单条权限请求
     */
    check(request: PermissionRequest): Promise<PermissionCheckResult>;

    /**
     * 批量检查权限请求，返回第一条不是 allow 的结果，如果全部 allow 则返回 null
     */
    checkAll(requests: PermissionRequest[]): Promise<PermissionCheckResult | null>;

    /**
     * 批量检查权限请求，返回所有非 allow 的结果列表。
     * 全部 allow 时返回空数组。
     */
    checkAllDetailed(requests: PermissionRequest[]): Promise<PermissionCheckResult[]>;

    /**
     * 可选的工具调用级检查。普通 Mode 权限引擎无需实现，保持原有行为。
     */
    checkToolCall?(context: PermissionToolCallContext): Promise<PermissionCheckResult[]>;

    /**
     * 动态包装权限引擎可通过此钩子更新其 Mode 回退执行器。
     */
    setFallbackEnforcer?(enforcer: PermissionEnforcer): void;

    /**
     * 动态添加一条权限规则
     */
    addRule(rule: PermissionRule): Promise<void>;

    /**
     * 动态移除匹配的权限规则
     */
    removeRule(rule: PermissionRule): Promise<void>;

    /** 当前模式的规则快照，供需要把权限传递给隔离执行宿主的适配层使用。 */
    getRules?(): PermissionRule[];
}

/**
 * 权限请求的任务上下文信息，用于在 UI 中标识请求来源。
 */
export interface PermissionTaskInfo {
    /**
     * The task view where the prompt should be displayed. For child tasks this
     * may be the parent task id so the parent owns the permission UI queue.
     */
    taskId: string;
    taskName: string | null;
    workspace?: string;
    /** The task that originally triggered the permission request. */
    sourceTaskId?: string;
    sourceTaskName?: string | null;
    /** Parent task id when the source is a child task. */
    parentTaskId?: string | null;
}

export interface PermissionPromptContext {
    toolDisplayNameKey?: string;
    toolDisplayName?: ToolDisplayName;
    toolCallId?: string;
    messageId?: string;
    input?: Record<string, unknown>;
}

export interface PermissionRecheckOptions {
    /**
     * 当前任务模式不提供交互（如效率模式/无限制模式）：重评后仍未放通的请求
     * 不应继续挂着等待用户点击，而是直接按拒绝收尾并关闭弹窗。
     */
    nonInteractive?: boolean;
}

/**
 * 权限引擎复评后的自动收尾判定：全部放通返回 allow；已明确拒绝或切到非交互模式后
 * 仍未放通返回 policy_denied 拒绝；仍为 ask 返回 null，继续展示/等待用户确认。
 */
export function resolvePermissionRecheckResponse(
    results: PermissionCheckResult[],
    options?: PermissionRecheckOptions
): PermissionUserResponse | null {
    if (results.length === 0) {
        return { decision: 'allow', rememberScope: 'none' };
    }
    if (options?.nonInteractive || results.some((result) => result.effect === 'deny')) {
        return { decision: 'deny', rememberScope: 'none', denyReason: 'policy_denied' };
    }
    return null;
}

/**
 * 权限确认回调接口。
 * TUI 和 Electron 各自实现此接口来展示权限确认 UI。
 *
 * prompt 接收一组同类型的权限请求（已合并），向用户展示并获取响应。
 */
export interface PermissionPromptProvider {
    /**
     * 向用户展示权限确认请求（支持合并后的多个同类请求）
     * @param requests 被询问的权限请求列表（同一 resourceType + action）
     * @param toolName 触发此权限请求的工具名称
     * @param prefixOptions 所有请求路径的共同前缀选项（用于让用户选择授权范围）
     * @param taskInfo 可选的任务上下文信息，用于标识请求来源
     * @returns 用户的响应
     */
    prompt(
        requests: PermissionRequest[],
        toolName: string,
        prefixOptions: { label: string; pattern: string }[],
        taskInfo?: PermissionTaskInfo,
        context?: PermissionPromptContext
    ): Promise<PermissionUserResponse>;

    /**
     * Called after a task writes a persistent permission rule or changes mode.
     * Providers with queues re-check pending requests: newly allowed items resolve
     * as allow, items denied by the new enforcer (or still blocked in a
     * non-interactive mode) resolve as deny so their prompt is dismissed.
     */
    notifyPermissionRulesChanged?(
        enforcer: PermissionEnforcer,
        taskIds?: string[],
        options?: PermissionRecheckOptions
    ): Promise<void> | void;

    /**
     * Cancel pending prompts associated with stopped or removed tasks.
     */
    cancelTaskPrompts?(taskIds: string[]): void;
}
