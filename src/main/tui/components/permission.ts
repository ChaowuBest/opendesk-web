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
 * TUI 权限确认组件。
 *
 * 当工具调用需要 ask 权限时，临时隐藏输入框（Editor），在输入框的位置
 * 显示权限确认信息和选项列表，让用户做出选择。
 * 确认完成后恢复输入框和焦点。
 *
 * 支持合并后的多条同类请求（相同 resourceType + action），一次展示所有路径。
 * 自动适配终端深色/浅色主题。
 */

import {
    type Component,
    SelectList,
    Text,
    visibleWidth,
    truncateToWidth,
    wrapTextWithAnsi
} from '@earendil-works/pi-tui';
import { defaultSelectListTheme } from '../theme';
import type { OpenDeskTUI } from '../entry';
import type {
    PermissionRequest,
    PermissionUserResponse,
    PermissionPromptProvider,
    PermissionTaskInfo,
    PermissionPromptContext,
    PermissionEnforcer,
    PermissionRecheckOptions
} from '../../aikernel/security/permission';
import { resolvePermissionRecheckResponse } from '../../aikernel/security/permission';
import { createPermissionDeliveryOptions } from '../../aikernel/security/permission-delivery-options.js';
import { RemoteFinishBarrier } from '../../aikernel/interaction/remote-finish-barrier.js';
import { getInteractionTimeoutMs } from '../../utils/setting.js';
import type {
    InteractionDeliveryChannel,
    InteractionDeliveryHandle,
    InteractionRemoteSettlement
} from '../../aikernel/interaction/delivery.js';
import { takeItem } from './interactionLatch.js';
import { startInteractionTimeout } from './interactionTimeout.js';
import chalk from 'chalk';
import { logger } from '../../utils/logger.js';
import { t } from '../../../locale/index.js';

function getActionLabel(action: string): string {
    const key = `permission.action.${action}`;
    const result = t(key);
    return result === key ? action : result;
}

function getResourceTypeLabel(resourceType: string): string {
    const key = `permission.resource.${resourceType}`;
    const result = t(key);
    return result === key ? resourceType : result;
}

function padBgLine(line: string, width: number, bgFn: (s: string) => string): string {
    const truncated = truncateToWidth(line, width);
    const w = visibleWidth(truncated);
    const pad = Math.max(0, width - w);
    return bgFn(truncated + ' '.repeat(pad));
}

/**
 * 从左边截断文本，省略号在左边，保留右边的路径/信息完整。
 * 适用于文件路径等场景：用户更关心路径的尾部（文件名和最近目录），
 * 而非路径的头部（根目录和上层目录）。
 *
 * 正确处理 ANSI 转义码（不计入可见宽度）和宽字符（如中文）。
 * 不添加 reset 码，避免破坏外层样式（如背景色）。
 */
function truncateToWidthFromLeft(text: string, maxWidth: number, ellipsis: string = '...'): string {
    const textVisibleWidth = visibleWidth(text);
    if (textVisibleWidth <= maxWidth) {
        return text;
    }
    const ellipsisWidth = visibleWidth(ellipsis);
    const targetWidth = maxWidth - ellipsisWidth;
    if (targetWidth <= 0) {
        return ellipsis.substring(0, maxWidth);
    }

    // 使用 Intl.Segmenter 逐 grapheme 从右向左扫描
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    const segments: { type: 'ansi' | 'grapheme'; value: string; width: number }[] = [];

    // 先分离 ANSI 码和可见字符
    let i = 0;
    while (i < text.length) {
        const code = text.charCodeAt(i);
        // 检测 ANSI 转义序列
        if (code === 0x1b && i + 1 < text.length) {
            const next = text[i + 1];
            let end = i + 2;
            if (next === '[') {
                while (end < text.length && !/[mGKHJ]/.test(text[end])) end++;
                if (end < text.length) end++;
            } else if (next === ']' || next === '_') {
                while (end < text.length) {
                    if (text[end] === '\x07') {
                        end++;
                        break;
                    }
                    if (text[end] === '\x1b' && text[end + 1] === '\\') {
                        end += 2;
                        break;
                    }
                    end++;
                }
            } else {
                segments.push({ type: 'grapheme', value: text[i], width: visibleWidth(text[i]) });
                i++;
                continue;
            }
            segments.push({ type: 'ansi', value: text.slice(i, end), width: 0 });
            i = end;
        } else {
            // 找到下一个 ANSI 码或字符串结尾
            let textEnd = i;
            while (textEnd < text.length && text.charCodeAt(textEnd) !== 0x1b) textEnd++;
            for (const seg of segmenter.segment(text.slice(i, textEnd))) {
                segments.push({ type: 'grapheme', value: seg.segment, width: visibleWidth(seg.segment) });
            }
            i = textEnd;
        }
    }

    // 从右向左收集 grapheme，直到达到 targetWidth
    // 同时收集这些 grapheme 之前的 ANSI 码（保持样式连续性）
    let accumulatedWidth = 0;
    let cutIndex = segments.length; // 从哪个位置开始保留
    for (let j = segments.length - 1; j >= 0; j--) {
        const seg = segments[j];
        if (seg.type === 'ansi') continue;
        if (accumulatedWidth + seg.width > targetWidth) {
            cutIndex = j + 1;
            break;
        }
        accumulatedWidth += seg.width;
        cutIndex = j;
    }

    // 向前扫描，将截断点之前的连续 ANSI 码也包含进来，保持颜色样式
    while (cutIndex > 0 && segments[cutIndex - 1].type === 'ansi') {
        cutIndex--;
    }

    // 从 cutIndex 开始收集所有 segment（包括 ANSI 码）
    let result = '';
    for (let j = cutIndex; j < segments.length; j++) {
        result += segments[j].value;
    }

    return ellipsis + result;
}

/**
 * 根据选项类型为标签文本着色。
 * 与构造函数中原来的颜色逻辑一致：allow=绿色，prefix/allow_type=亮蓝色，deny=红色。
 */
function colorizeOptionLabel(value: string, text: string, c: typeof permissionColors): string {
    if (value === 'allow') return c.allow(text);
    if (value === 'deny') return c.deny(text);
    // prefix:* 和 allow_type
    return c.allowBright(text);
}

/**
 * 权限确认框配色——不区分深浅主题，选用在黑底和白底下都有良好可读性的中性色值。
 * 背景使用 ANSI 256 色中的深灰蓝 (#2e3440)，在浅色终端上有足够区分度，
 * 在深色终端上也不会与纯黑背景混为一体。
 */
const permissionColors = {
    bg: (s: string) => chalk.bgHex('#2e3440')(s),
    title: (s: string) => chalk.bgHex('#d08700').hex('#1a1a1a').bold(s),
    taskBadge: (s: string) => chalk.bgHex('#4c566a').hex('#ebcb8b').bold(s),
    path: (s: string) => chalk.hex('#5cbbf6')(s),
    question: (s: string) => chalk.hex('#e0e0e0').bold(s),
    allow: (s: string) => chalk.hex('#5cbb5c')(s),
    allowBright: (s: string) => chalk.hex('#6cb6e6')(s),
    deny: (s: string) => chalk.hex('#e05555')(s),
    hint: (s: string) => chalk.hex('#888888')(s),
    separator: (s: string) => chalk.hex('#888888')(s)
};

/**
 * 权限确认 widget，直接嵌入输入区域替换 Editor。
 * 支持一组同类型的合并请求，展示所有资源路径。
 * 支持前缀选项：用户可以选择授权精确路径、某个父目录、或所有同类操作。
 */
export class PermissionPromptWidget implements Component {
    private list: SelectList;
    private titleLine: Text;
    private rawPaths: string[];
    private questionText: string;
    private hintLine: Text;
    private taskBadge: string | null;
    private queueHint: string | null;
    /** 被执行的命令（沙箱弹窗经 context.input.command 传入；空串表示无） */
    private commandLine: string | null;

    onDone?: (response: PermissionUserResponse) => void;

    constructor(
        requests: PermissionRequest[],
        toolName: string,
        prefixOptions: { label: string; pattern: string }[] = [],
        options?: { isBackground?: boolean; taskName?: string | null; queueSize?: number; command?: string }
    ) {
        const c = permissionColors;

        const first = requests[0];
        const actionLabel = getActionLabel(first.action);
        const typeLabel = getResourceTypeLabel(first.resourceType);
        const typeActionLabel = `${actionLabel}${typeLabel}`;

        // 命令折叠为单行并截断，避免长命令把弹窗撑高
        const commandRaw = (options?.command ?? '').replace(/\s*\r?\n\s*/g, ' ').trim();
        this.commandLine = commandRaw ? (commandRaw.length > 200 ? `${commandRaw.slice(0, 199)}…` : commandRaw) : null;

        if (options?.isBackground) {
            const name = options.taskName || t('permission.task.unnamed');
            this.taskBadge = c.taskBadge(` ${t('permission.task.background', { name })} `);
        } else {
            this.taskBadge = null;
        }

        this.queueHint =
            options?.queueSize && options.queueSize > 0
                ? c.hint(`  ${t('permission.queue.remaining', { count: options.queueSize })}`)
                : null;

        this.titleLine = new Text(c.title(` ${typeActionLabel} `));

        this.rawPaths = requests.map((req) => req.resourcePath);

        this.questionText = c.question(`  ${t('permission.question', { toolName, typeAction: typeActionLabel })}`);

        const items: { value: string; label: string }[] = [];
        items.push({ value: 'allow', label: t('permission.option.allow') });

        for (let i = 0; i < Math.min(prefixOptions.length, 4); i++) {
            const opt = prefixOptions[i];
            items.push({
                value: `prefix:${opt.pattern}`,
                label: t('permission.option.always.prefix', { label: opt.label, typeAction: typeActionLabel })
            });
        }

        items.push({ value: 'allow_type', label: t('permission.option.always.type', { typeAction: typeActionLabel }) });
        items.push({ value: 'deny', label: t('permission.option.deny') });

        this.list = new SelectList(items, items.length, defaultSelectListTheme, {
            maxPrimaryColumnWidth: 999,
            truncatePrimary: (ctx) => {
                const text = ctx.text;
                if (visibleWidth(text) <= ctx.maxWidth) {
                    return colorizeOptionLabel(ctx.item.value, text, c);
                }
                const prefixStr = t('permission.truncate.prefix');
                const suffixPattern = `${t('permission.truncate.suffix')}${typeActionLabel}`;
                if (text.startsWith(prefixStr) && text.includes(suffixPattern)) {
                    const suffixStart = text.lastIndexOf(suffixPattern);
                    const pathPart = text.slice(prefixStr.length, suffixStart);
                    const prefixWidth = visibleWidth(prefixStr);
                    const suffixWidth = visibleWidth(suffixPattern);
                    const maxPathWidth = ctx.maxWidth - prefixWidth - suffixWidth;
                    if (maxPathWidth > 5) {
                        const truncatedPath = truncateToWidthFromLeft(pathPart, maxPathWidth);
                        return colorizeOptionLabel(ctx.item.value, prefixStr + truncatedPath + suffixPattern, c);
                    }
                }
                // 其他情况：从左边截断
                return colorizeOptionLabel(ctx.item.value, truncateToWidthFromLeft(text, ctx.maxWidth), c);
            }
        });

        this.hintLine = new Text(c.hint(t('permission.hint.cancel')));

        this.list.onSelect = (item) => {
            if (item.value === 'allow') {
                this.onDone?.({ decision: 'allow', rememberScope: 'none' });
            } else if (item.value === 'allow_type') {
                this.onDone?.({ decision: 'allow', rememberScope: 'type' });
            } else if (item.value === 'deny') {
                this.onDone?.({ decision: 'deny', rememberScope: 'none', denyReason: 'user_denied' });
            } else if (item.value.startsWith('prefix:')) {
                const pattern = item.value.slice('prefix:'.length);
                this.onDone?.({ decision: 'allow', rememberScope: 'prefix', selectedPrefixPattern: pattern });
            } else {
                this.onDone?.({ decision: 'deny', rememberScope: 'none', denyReason: 'user_denied' });
            }
        };

        this.list.onCancel = () => {
            this.onDone?.({ decision: 'deny', rememberScope: 'none', denyReason: 'user_denied' });
        };
    }

    getSelectList(): SelectList {
        return this.list;
    }

    invalidate(): void {
        this.titleLine.invalidate();
        this.list.invalidate();
        this.hintLine.invalidate();
    }

    render(width: number): string[] {
        const c = permissionColors;
        const bgFn = c.bg;
        const emptyLine = bgFn(' '.repeat(width));
        const indent = '  ';
        const pathWidth = Math.max(10, width - visibleWidth(indent));

        const lines: string[] = [];
        lines.push(c.separator('─'.repeat(width)));
        lines.push(emptyLine);
        if (this.taskBadge) {
            lines.push(padBgLine(this.taskBadge, width, bgFn));
        }
        for (const l of this.titleLine.render(width)) {
            lines.push(padBgLine(l, width, bgFn));
        }
        for (const rawPath of this.rawPaths) {
            const coloredPath = c.path(rawPath);
            // 右边留出与左边 indent 相同的 padding，避免换行后文字紧贴右边界
            const wrapped = wrapTextWithAnsi(coloredPath, pathWidth - visibleWidth(indent));
            for (const wrappedLine of wrapped) {
                lines.push(padBgLine(indent + wrappedLine, width, bgFn));
            }
        }
        if (this.commandLine) {
            const wrappedCommand = wrapTextWithAnsi(c.path(this.commandLine), pathWidth - visibleWidth(indent));
            for (const wrappedLine of wrappedCommand) {
                lines.push(padBgLine(indent + wrappedLine, width, bgFn));
            }
        }
        lines.push(emptyLine);
        lines.push(padBgLine(this.questionText, width, bgFn));
        for (const l of this.list.render(width)) {
            lines.push(padBgLine(l, width, bgFn));
        }
        lines.push(emptyLine);
        for (const l of this.hintLine.render(width)) {
            lines.push(padBgLine(l, width, bgFn));
        }
        if (this.queueHint) {
            lines.push(padBgLine(this.queueHint, width, bgFn));
        }
        return lines;
    }
}

interface QueuedPermissionRequest {
    requestId: string;
    requests: PermissionRequest[];
    toolName: string;
    prefixOptions: { label: string; pattern: string }[];
    taskInfo?: PermissionTaskInfo;
    /** 弹窗附加上下文（工具调用参数，如沙箱命令的 command） */
    context?: PermissionPromptContext;
    resolve: (response: PermissionUserResponse) => void;
    widget?: PermissionPromptWidget;
    settled: boolean;
    delivery?: InteractionDeliveryHandle;
    /** Endpoint generation this request was published to, so a re-offer never repeats. */
    deliveredGeneration?: number;
    deadlineMs: number;
    /** 用户交互超时定时器：入队即启动，排队等待不会延长等待时长。 */
    timeoutTimer?: ReturnType<typeof setTimeout>;
}

/**
 * 用户通过"始终允许"授予的宽泛权限，用于自动批准队列中的后续同类请求。
 */
interface GrantedPermission {
    resourceType: string;
    action: string;
    scope: 'prefix' | 'type';
    /** scope='prefix' 时的目录前缀（不含尾部 / 和 **） */
    prefixPath?: string;
    /** 原始 glob pattern，传给 auto-resolve 的 response */
    pattern?: string;
}

/**
 * TUI 环境下的 PermissionPromptProvider 实现。
 *
 * 通过 AgentInputArea 的 showPromptWidget/hidePromptWidget 方法
 * 在输入框位置显示权限确认 widget，取代 overlay 弹窗方式。
 *
 * 内置请求队列：当多个任务并发请求权限时，依次弹出弹窗而非同时显示，
 * 避免焦点冲突导致的输入失效问题。
 *
 * 自动批准：用户选择"始终允许"后，队列中匹配的后续请求自动批准，无需再次弹窗。
 */
export class TUIPermissionPromptProvider implements PermissionPromptProvider {
    private openDeskTUI: OpenDeskTUI;
    private queue: QueuedPermissionRequest[] = [];
    private current: QueuedPermissionRequest | null = null;
    /** 弹窗是否正在显示（widget 已显示且用户未完成交互） */
    private isShowing = false;
    /** 阻塞状态下请求已入队但未处理 */
    private isPending = false;
    private grantedPermissions: GrantedPermission[] = [];
    private readonly remoteFinish = new RemoteFinishBarrier();

    constructor(
        openDeskTUI: OpenDeskTUI,
        private readonly deliveryChannel?: InteractionDeliveryChannel
    ) {
        this.openDeskTUI = openDeskTUI;
        // One Provider per TUI instance, so this subscription lives as long as the host and needs no
        // per-request scoping (unlike the Electron Providers, which are created per Task).
        deliveryChannel?.subscribeEndpointReady((generation) => this.reofferCurrentToMobile(generation));
    }

    async prompt(
        requests: PermissionRequest[],
        toolName: string,
        prefixOptions: { label: string; pattern: string }[],
        taskInfo?: PermissionTaskInfo,
        context?: PermissionPromptContext
    ): Promise<PermissionUserResponse> {
        return new Promise<PermissionUserResponse>((resolve) => {
            const timeoutMs = getInteractionTimeoutMs();
            const item: QueuedPermissionRequest = {
                requestId: `perm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                requests,
                toolName,
                prefixOptions,
                taskInfo,
                context,
                deadlineMs: Date.now() + timeoutMs,
                resolve,
                settled: false
            };
            // 入队即启动超时：排队等待与远端重发都不会延长这条请求的等待时长
            item.timeoutTimer = startInteractionTimeout(timeoutMs, () => this.settleTimedOut(item));
            this.queue.push(item);
            // 标记有请求待处理，避免 taskview 在此期间渲染 tool card
            this.isPending = true;
            // 配置/overlay 模式下不入队显示，等退出后再处理
            if (this.openDeskTUI.isInputBlocked()) {
                return;
            }
            this.processQueue();
        });
    }

    /**
     * 用户交互超时：无论请求仍在排队还是已经显示，都按 timeout 拒绝并推进队列，
     * 避免一条无人应答的授权请求把后续请求和 TUI 一直挂住。
     */
    private settleTimedOut(item: QueuedPermissionRequest): void {
        if (item.settled) return;
        const active = this.current === item;
        if (!active) {
            const queueIndex = this.queue.indexOf(item);
            if (queueIndex >= 0) this.queue.splice(queueIndex, 1);
        }
        logger.warn(`TUI permission prompt timed out (request=${item.requestId}), denying`);
        if (this.queue.length === 0) this.isPending = false;
        this.settlePermissionItem(item, { decision: 'deny', rememberScope: 'none', denyReason: 'timeout' }, 'timeout');
        if (!active) this.openDeskTUI.tui.requestRender();
    }

    /**
     * 尝试处理队列（仅在非阻塞状态下才真正显示弹窗）。
     * 供外部在退出配置/overlay 模式后调用。
     */
    processQueueIfReady(): void {
        this.processQueue();
    }

    cancelTaskPrompts(taskIds: string[]): void {
        if (taskIds.length === 0) return;
        const ids = new Set(taskIds);
        let cancelledAny = false;

        this.queue = this.queue.filter((item) => {
            if (!this.matchesTask(item, ids)) return true;
            this.settlePermissionItem(
                item,
                { decision: 'deny', rememberScope: 'none', denyReason: 'task_stopped' },
                'cancel'
            );
            cancelledAny = true;
            return false;
        });

        if (this.current && this.matchesTask(this.current, ids)) {
            const current = this.current;
            this.settlePermissionItem(
                current,
                { decision: 'deny', rememberScope: 'none', denyReason: 'task_stopped' },
                'cancel'
            );
            cancelledAny = true;
        } else if (cancelledAny) {
            if (this.queue.length === 0) {
                this.isPending = false;
                if (!this.isShowing && !this.openDeskTUI.isInputBlocked()) {
                    this.openDeskTUI.focusInputAreaIfAvailable();
                }
            } else {
                this.processQueue();
            }
            this.openDeskTUI.tui.requestRender();
        }
    }

    async notifyPermissionRulesChanged(
        enforcer: PermissionEnforcer,
        taskIds?: string[],
        options?: PermissionRecheckOptions
    ): Promise<void> {
        const ids = taskIds ? new Set(taskIds) : null;
        const matches = (item: QueuedPermissionRequest) => !ids || this.matchesTask(item, ids);
        try {
            // 复评 await 期间可能发生用户应答当前弹窗、排队请求升为 current 等变化，
            // 循环复评直到一整轮状态不再变化，避免漏评。
            for (;;) {
                let mutated = false;
                const current = this.current;
                if (current && !current.settled && matches(current)) {
                    try {
                        const remaining = await enforcer.checkAllDetailed(current.requests);
                        const resolution = resolvePermissionRecheckResponse(remaining, options);
                        if (this.current === current && !current.settled && resolution) {
                            if (this.settlePermissionItem(current, resolution, 'rule')) mutated = true;
                        }
                    } catch (err) {
                        logger.warn(`Permission current prompt re-check failed: ${err}`);
                    }
                    if (this.current !== current || current.settled) {
                        mutated = true;
                    }
                }

                const queuedItems = [...this.queue];
                for (const item of queuedItems) {
                    if (item.settled) {
                        mutated = true;
                        continue;
                    }
                    if (!matches(item)) {
                        continue;
                    }
                    try {
                        const remaining = await enforcer.checkAllDetailed(item.requests);
                        if (item.settled) {
                            mutated = true;
                            continue;
                        }
                        const resolution = resolvePermissionRecheckResponse(remaining, options);
                        if (resolution) {
                            const index = this.queue.indexOf(item);
                            if (index >= 0) {
                                this.queue.splice(index, 1);
                                if (this.settlePermissionItem(item, resolution, 'rule')) mutated = true;
                            } else {
                                // 排队项在复评 await 期间已升为 current（或已被结算）：
                                // 直接按本次结果结算当前项，避免复评结果丢失
                                if (this.current === item && !item.settled) {
                                    if (this.settlePermissionItem(item, resolution, 'rule')) mutated = true;
                                }
                                mutated = true;
                            }
                        }
                    } catch (err) {
                        logger.warn(`Permission queue re-check failed: ${err}`);
                    }
                }
                this.isPending = this.queue.length > 0;

                if (!this.isShowing) {
                    this.processQueue();
                }
                if (!this.current && this.queue.length === 0 && !this.openDeskTUI.isInputBlocked()) {
                    this.isPending = false;
                    this.openDeskTUI.focusInputAreaIfAvailable();
                }
                this.openDeskTUI.tui.requestRender();
                if (!mutated) break;
            }
        } catch (err) {
            logger.warn(`Permission notifyPermissionRulesChanged failed: ${err}`);
        }
    }

    private closePermissionWidget(item: QueuedPermissionRequest): Component | null {
        const restored = item.widget ? this.openDeskTUI.closeInputPrompt(item.widget) : null;
        item.widget = undefined;
        return restored;
    }

    /**
     * 检查请求是否可被已授权规则自动批准。
     * 返回自动生成的 response，或 null 表示仍需用户确认。
     */
    private tryAutoResolve(item: QueuedPermissionRequest): PermissionUserResponse | null {
        const first = item.requests[0];
        if (!first) return null;

        for (const granted of this.grantedPermissions) {
            if (granted.resourceType !== first.resourceType || granted.action !== first.action) {
                continue;
            }
            if (granted.scope === 'type') {
                return { decision: 'allow', rememberScope: 'type' };
            }
            if (granted.scope === 'prefix' && granted.prefixPath) {
                const prefix = granted.prefixPath;
                const allCovered = item.requests.every(
                    (r) => r.resourcePath === prefix || r.resourcePath.startsWith(prefix + '/')
                );
                if (allCovered) {
                    return {
                        decision: 'allow',
                        rememberScope: 'prefix',
                        selectedPrefixPattern: granted.pattern
                    };
                }
            }
        }
        return null;
    }

    /**
     * 记录用户授予的宽泛权限，用于自动批准后续同类请求。
     */
    private recordGrant(item: QueuedPermissionRequest, response: PermissionUserResponse): void {
        const first = item.requests[0];
        if (!first || response.decision !== 'allow') return;

        if (response.rememberScope === 'type') {
            this.grantedPermissions.push({
                resourceType: first.resourceType,
                action: first.action,
                scope: 'type'
            });
        } else if (response.rememberScope === 'prefix' && response.selectedPrefixPattern) {
            const prefixPath = response.selectedPrefixPattern.replace(/\/\*\*$/, '');
            this.grantedPermissions.push({
                resourceType: first.resourceType,
                action: first.action,
                scope: 'prefix',
                prefixPath,
                pattern: response.selectedPrefixPattern
            });
        }
    }

    private processQueue(): void {
        if (this.isShowing || this.queue.length === 0) return;
        // Every advance entry point waits out a closing remote delivery, not just the deferred one.
        if (this.remoteFinish.blocked) return;

        // 阻塞状态下不弹窗，等待退出后再处理
        if (this.openDeskTUI.isInputBlocked()) {
            return;
        }

        // 自动批准匹配已授权规则的请求，无需弹窗
        while (this.queue.length > 0) {
            const item = this.queue[0];
            if (item.deadlineMs <= Date.now()) {
                this.settleTimedOut(item);
                continue;
            }
            const autoResponse = this.tryAutoResolve(item);
            if (!autoResponse) break;
            const autoItem = this.queue.shift()!;
            if (autoItem.timeoutTimer) clearTimeout(autoItem.timeoutTimer);
            autoItem.timeoutTimer = undefined;
            if (takeItem(autoItem)) autoItem.resolve(autoResponse);
        }

        if (this.queue.length === 0) {
            this.isPending = false;
            this.openDeskTUI.focusInputAreaIfAvailable();
            this.openDeskTUI.tui.requestRender();
            return;
        }

        this.isShowing = true;
        this.isPending = false;
        const item = this.queue.shift()!;
        this.current = item;
        this.publishPermissionToMobile(item);
        const remainingCount = this.queue.length;

        const isBackground = item.taskInfo ? item.taskInfo.taskId !== this.openDeskTUI.activeTaskId : false;

        const widget = new PermissionPromptWidget(item.requests, item.toolName, item.prefixOptions, {
            isBackground,
            taskName: item.taskInfo?.taskName,
            queueSize: remainingCount,
            command:
                item.context?.input && typeof item.context.input.command === 'string'
                    ? item.context.input.command
                    : undefined
        });
        item.widget = widget;

        widget.onDone = (response) => {
            this.settlePermissionItem(item, response, 'local');
        };

        this.openDeskTUI.inputArea.showPromptWidget(widget);
        this.openDeskTUI.tui.setFocus(widget.getSelectList());
        this.openDeskTUI.tui.requestRender();
    }

    /**
     * Re-offers the request still being waited on to a newly ready endpoint. This Provider owns the
     * queue, the settle gate and the lifetime; nothing is revived and no answer is replayed.
     */
    private reofferCurrentToMobile(generation: number): void {
        const item = this.current;
        if (!item || item.settled || item.deadlineMs <= Date.now()) return;
        if (item.deliveredGeneration === generation) return;
        this.publishPermissionToMobile(item);
    }

    private publishPermissionToMobile(item: QueuedPermissionRequest): void {
        const sourceTaskId = item.taskInfo?.sourceTaskId;
        if (typeof sourceTaskId !== 'string' || sourceTaskId.trim().length === 0) return;
        const options = createPermissionDeliveryOptions(item.toolName, item.prefixOptions);
        const delivery = this.deliveryChannel?.publishPermission(
            {
                type: 'permission',
                requestId: item.requestId,
                sourceTaskId,
                ...(item.taskInfo?.sourceTaskName ? { taskName: item.taskInfo.sourceTaskName } : {}),
                expiresAt: item.deadlineMs,
                toolName: item.toolName,
                resources: item.requests.map((request) => request.resourcePath),
                options
            },
            (response, settlement) => this.settlePermissionItem(item, response, 'mobile', settlement)
        );
        // A failed re-offer must keep the handle from the delivery that is still open.
        if (!delivery) return;
        item.delivery = delivery;
        item.deliveredGeneration = this.deliveryChannel?.endpointGeneration;
    }

    private settlePermissionItem(
        item: QueuedPermissionRequest,
        response: PermissionUserResponse,
        source: 'local' | 'mobile' | 'rule' | 'cancel' | 'timeout',
        settlement?: InteractionRemoteSettlement
    ): boolean {
        if (item.settled) return false;
        if (source !== 'timeout' && source !== 'cancel' && item.deadlineMs <= Date.now()) {
            this.settleTimedOut(item);
            return false;
        }
        if (!takeItem(item)) return false;
        if (item.timeoutTimer) clearTimeout(item.timeoutTimer);
        item.timeoutTimer = undefined;
        const active = this.current === item;
        let restored: Component | null = null;
        if (active) {
            restored = this.closePermissionWidget(item);
            this.current = null;
            this.isShowing = false;
        }
        if (source === 'local') {
            this.recordGrant(item, response);
            item.delivery?.close('superseded');
        }
        if (source === 'rule') item.delivery?.close('resolved');
        if (source === 'cancel') item.delivery?.close('cancelled');
        if (source === 'timeout') item.delivery?.close('timeout');
        item.resolve(response);
        if (active) {
            this.openDeskTUI.focusAfterInputPromptClose(restored);
            const advance = (): void => {
                this.processQueue();
                this.openDeskTUI.tui.requestRender();
            };
            // A remote answer must release the remote exit before the next item is published.
            if (settlement) {
                const release = this.remoteFinish.hold();
                settlement.afterRemoteClose(() => {
                    release();
                    advance();
                });
            } else {
                advance();
            }
        }
        return true;
    }

    private matchesTask(item: QueuedPermissionRequest, taskIds: Set<string>): boolean {
        const taskInfo = item.taskInfo;
        if (!taskInfo) return false;
        return (
            taskIds.has(taskInfo.taskId) ||
            (taskInfo.sourceTaskId ? taskIds.has(taskInfo.sourceTaskId) : false) ||
            (taskInfo.parentTaskId ? taskIds.has(taskInfo.parentTaskId) : false)
        );
    }
}
