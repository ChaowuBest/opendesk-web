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

import type { OutputDisplayLevel } from '../../common/output-display.js';
import { GENUI_ASK_TOOL, genUiToolBaseName, isGenUiTool } from '../../common/genui/protocol.js';

export type GuiReasonDisplayMode = 'inline' | 'bubble';

export interface GuiToolCall {
    tool_name?: string;
    display_name_key?: string;
    /** 工具自描述的显示名（string 或按语言映射），解析优先级高于 display_name_key。 */
    display_name?: string | Record<string, string>;
    requires_user_attention?: boolean;
    status?: string;
}

export interface GuiAssistantPart {
    type?: string;
    contentLength?: number;
    rendered?: string;
    text?: string;
    streaming?: boolean;
    toolcalls?: GuiToolCall[];
}

export interface GuiProcessEntry {
    type: 'reasoning' | 'tool';
    key: string;
    partIndex: number;
    part: GuiAssistantPart;
    tools?: GuiToolCall[];
}

export interface GuiProcessItem {
    type: 'process';
    key: string;
    entries: GuiProcessEntry[];
    hasReasoning: boolean;
    requiresUserAttention: boolean;
}

export interface GuiBodyItem {
    /** widget：showUI/askUI 渲染的界面组件，始终显示在对话里，不折叠进过程 */
    type: 'body' | 'final' | 'error' | 'widget';
    key: string;
    partIndex: number;
    part: GuiAssistantPart;
}

export interface GuiStatusItem {
    type: 'status';
    key: 'running-status';
    kind: 'reasoning' | 'tool' | 'working';
    tool?: GuiToolCall;
}

/**
 * 子任务结束（attemptCompletion）的独立渲染项。
 *
 * 该工具的结果正文全部在调用参数里，卡片本身就是最终结果：终态必须脱离
 * 「查看过程」并排在最后，否则界面只会显示它之前最后一条过程性正文。
 */
export interface GuiCompletionItem {
    type: 'completion';
    key: string;
    /** 原始过程 entry，渲染时按单个 entry 输出（不套过程折叠外壳）。 */
    entry: GuiProcessEntry;
}

export type GuiAssistantOutputItem = GuiProcessItem | GuiBodyItem | GuiCompletionItem;
export type GuiVisibleAssistantOutputItem = GuiAssistantOutputItem | GuiStatusItem;

export function normalizeGuiOutputMode(value: unknown): OutputDisplayLevel {
    return value === 'verbose' ? 'verbose' : 'minimal';
}

export function normalizeGuiReasonDisplayMode(value: unknown): GuiReasonDisplayMode {
    return value === 'bubble' ? 'bubble' : 'inline';
}

export function getDefaultExpanded(mode: OutputDisplayLevel): boolean {
    return mode === 'verbose';
}

function hasVisibleContent(part: GuiAssistantPart): boolean {
    return Boolean(String(part.rendered ?? part.text ?? '').trim());
}

function isWidgetPart(part: GuiAssistantPart): boolean {
    return part.type === 'tool_call' && (part.toolcalls ?? []).some((tool) => isGenUiTool(tool.tool_name));
}

/** askUI 正在等用户操作：运行状态行只会重复卡片本身，不再显示。 */
function isAwaitingWidget(item: GuiAssistantOutputItem | undefined): boolean {
    return (
        item?.type === 'widget' &&
        (item.part.toolcalls ?? []).some(
            (tool) => genUiToolBaseName(tool.tool_name) === GENUI_ASK_TOOL && tool.status === 'running'
        )
    );
}

/**
 * 是否为子任务结束工具（attemptCompletion）。
 *
 * 后端推送的 tool_name 可能带工具集前缀（如 planning-attemptCompletion），
 * 因此按短名比较；display_name_key 作为旧数据/别名兜底。
 */
export function isAttemptCompletionTool(tool: GuiToolCall | undefined): boolean {
    if (!tool) return false;
    if (tool.display_name_key === 'tools.attemptCompletion.name') return true;
    const name = typeof tool.tool_name === 'string' ? tool.tool_name.trim() : '';
    if (!name) return false;
    const shortName = name.slice(name.lastIndexOf('-') + 1).toLowerCase();
    return shortName === 'attemptcompletion';
}

/**
 * 由 entries 构造过程项：摘要里的思考/工具统计是 entries 的派生值，
 * 因此入口统一在这里派生，避免调用方各自维护（见 extractCompletionItems）。
 */
function createProcessItem(key: string, entries: GuiProcessEntry[]): GuiProcessItem {
    return {
        type: 'process',
        key,
        entries,
        hasReasoning: entries.some((entry) => entry.type === 'reasoning'),
        requiresUserAttention: entries.some(
            (entry) => entry.type === 'tool' && entry.tools?.some((tool) => tool.requires_user_attention === true)
        )
    };
}

export function buildAssistantOutputItems(
    parts: GuiAssistantPart[],
    options: { isRunning: boolean }
): GuiAssistantOutputItem[] {
    const items: GuiAssistantOutputItem[] = [];
    let entries: GuiProcessEntry[] = [];
    let processIndex = 0;

    const flushProcess = () => {
        if (entries.length === 0) return;
        items.push(createProcessItem(`process-${processIndex}`, entries));
        processIndex += 1;
        entries = [];
    };

    parts.forEach((part, partIndex) => {
        if (!part) return;
        if (part.type === 'reasoning') {
            // 无状态续轮的加密推理可以没有可见摘要。
            if (part.contentLength === 0) return;
            entries.push({
                type: 'reasoning',
                key: `reasoning-${partIndex}`,
                partIndex,
                part
            });
            return;
        }

        if (isWidgetPart(part) && hasVisibleContent(part)) {
            flushProcess();
            items.push({ type: 'widget', key: `widget-${partIndex}`, partIndex, part });
            return;
        }

        if (part.type === 'tool_call') {
            const toolcalls = Array.isArray(part.toolcalls) ? part.toolcalls : [];
            if (toolcalls.length > 0 || hasVisibleContent(part)) {
                entries.push({
                    type: 'tool',
                    key: `tool-${partIndex}`,
                    partIndex,
                    part,
                    tools: toolcalls
                });
            }
            return;
        }

        if (!hasVisibleContent(part)) return;
        flushProcess();
        items.push({
            type: part.type === 'error' ? 'error' : 'body',
            key: `${part.type || 'body'}-${partIndex}`,
            partIndex,
            part
        });
    });

    flushProcess();

    if (!options.isRunning) {
        // 子任务结束信号的结果正文全在 attemptCompletion 卡片里：终态把它从所在过程块
        // 摘成独立项排到最后，否则会被折叠进「查看过程」，界面上只剩它前面的过程性正文。
        items.push(...extractCompletionItems(items));
        for (let index = items.length - 1; index >= 0; index -= 1) {
            if (items[index].type === 'body') {
                (items[index] as GuiBodyItem).type = 'final';
                break;
            }
        }
    }

    return items;
}

/**
 * 把过程块里的 attemptCompletion entry 摘成独立的 completion 项（保持原有先后顺序）。
 *
 * 按 entry（即一个 tool_call part）粒度整体摘出：一次调用里若还带着别的工具调用，
 * 它们在同一张卡片里，跟着走才能保证卡片内容完整。
 */
function extractCompletionItems(items: GuiAssistantOutputItem[]): GuiCompletionItem[] {
    const extracted: GuiCompletionItem[] = [];
    for (let index = items.length - 1; index >= 0; index -= 1) {
        const item = items[index];
        if (item.type !== 'process') continue;
        const completionEntries = item.entries.filter(
            (entry) => entry.type === 'tool' && entry.tools?.some((tool) => isAttemptCompletionTool(tool))
        );
        if (completionEntries.length === 0) continue;
        const remainingEntries = item.entries.filter((entry) => !completionEntries.includes(entry));
        extracted.unshift(
            ...completionEntries.map((entry, offset) => ({
                type: 'completion' as const,
                key: `completion-${entry.key}${offset === 0 ? '' : `-${offset}`}`,
                entry
            }))
        );
        if (remainingEntries.length === 0) {
            items.splice(index, 1);
            continue;
        }
        items[index] = createProcessItem(item.key, remainingEntries);
    }
    return extracted;
}

/**
 * 终态渲染顺序：结束卡片排在结尾 error 段之前。
 *
 * fail 型结束卡片是 harness 在错误 part 之后追加的（见 appendSyntheticErrorAttemptCompletion），
 * 卡片若继续排在错误后面，看起来会像错误的注解而不是本轮结论。两条终态渲染分支
 * （折叠过程布局 / 普通布局）都按这个顺序输出，避免同一份数据在两种布局下顺序相反。
 */
export function moveCompletionItemsBeforeTrailingErrors(
    items: GuiVisibleAssistantOutputItem[]
): GuiVisibleAssistantOutputItem[] {
    const completionItems = items.filter((item) => item.type === 'completion');
    if (completionItems.length === 0) return items;
    const rest = items.filter((item) => item.type !== 'completion');
    let insertAt = rest.length;
    while (insertAt > 0 && rest[insertAt - 1].type === 'error') insertAt -= 1;
    return [...rest.slice(0, insertAt), ...completionItems, ...rest.slice(insertAt)];
}

function buildRunningStatus(parts: GuiAssistantPart[]): GuiStatusItem | undefined {
    for (let index = parts.length - 1; index >= 0; index -= 1) {
        const part = parts[index];
        if (!part) continue;
        if (part.type === 'text' && hasVisibleContent(part)) {
            return undefined;
        }
        if (part.type === 'tool_call') {
            const toolcalls = Array.isArray(part.toolcalls) ? part.toolcalls : [];
            return {
                type: 'status',
                key: 'running-status',
                kind: 'tool',
                tool: toolcalls[toolcalls.length - 1]
            };
        }
        if (part.type === 'reasoning') {
            if (part.contentLength === 0) continue;
            return { type: 'status', key: 'running-status', kind: 'reasoning' };
        }
    }
    return { type: 'status', key: 'running-status', kind: 'working' };
}

export function getVisibleAssistantOutputItems(
    items: GuiAssistantOutputItem[],
    options: {
        mode: OutputDisplayLevel;
        isRunning: boolean;
        showRunningDetails?: boolean;
        parts?: GuiAssistantPart[];
    }
): GuiVisibleAssistantOutputItem[] {
    if (!options.isRunning) return items;
    // 详细模式下每个思考/工具块都直接展示自身卡片，运行中再追加状态行
    // 会与卡片内容重复（如"正在 搜索记忆"出现在搜索记忆卡片下方）。
    if (options.mode === 'verbose') return items;

    const parts =
        options.parts ??
        items.flatMap((item) => {
            if (item.type === 'process') {
                return item.entries.map((entry) => entry.part);
            }
            if (item.type === 'completion') return [item.entry.part];
            return [item.part];
        });
    const status = buildRunningStatus(parts);
    if (!status || isAwaitingWidget(items.at(-1))) return items;
    if (!options.showRunningDetails) {
        const activeProcess = items.at(-1);
        if (activeProcess?.type === 'process' && activeProcess.requiresUserAttention) {
            const attentionEntries = activeProcess.entries.filter(
                (entry) => entry.type === 'tool' && entry.tools?.some((tool) => tool.requires_user_attention === true)
            );
            return [
                ...items.slice(0, -1),
                {
                    ...activeProcess,
                    entries: attentionEntries,
                    hasReasoning: false
                }
            ];
        }
        const hasBody = items.some((item) => item.type === 'body' || item.type === 'error' || item.type === 'widget');
        if (!hasBody) return [status];

        const committedItems = items.at(-1)?.type === 'process' ? items.slice(0, -1) : items;
        // 内联工具边界：无 toolcalls 但有可见 rendered 内容的 tool entry 表示已经产生的
        // 工具结果/边界（如 tool result 卡片），minimal 运行中不能折叠成 status 使其从 DOM
        // 消失，否则后续 buffered text 刷新时该边界会被错误覆盖。
        const lastItem = items.at(-1);
        const hasInlineToolBoundary =
            lastItem?.type === 'process' &&
            lastItem.entries.some(
                (entry) => entry.type === 'tool' && entry.tools?.length === 0 && hasVisibleContent(entry.part)
            );
        if (hasInlineToolBoundary) return [...committedItems, lastItem];
        return [...committedItems, status];
    }
    if (items.at(-1)?.type === 'process') {
        return [...items.slice(0, -1), status, items[items.length - 1]];
    }
    return [...items, status];
}
