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

export type GuiAssistantOutputItem = GuiProcessItem | GuiBodyItem;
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

export function buildAssistantOutputItems(
    parts: GuiAssistantPart[],
    options: { isRunning: boolean }
): GuiAssistantOutputItem[] {
    const items: GuiAssistantOutputItem[] = [];
    let entries: GuiProcessEntry[] = [];
    let processIndex = 0;
    let processHasReasoning = false;

    const flushProcess = () => {
        if (entries.length === 0) return;
        items.push({
            type: 'process',
            key: `process-${processIndex}`,
            entries,
            hasReasoning: processHasReasoning,
            requiresUserAttention: entries.some(
                (entry) => entry.type === 'tool' && entry.tools?.some((tool) => tool.requires_user_attention === true)
            )
        });
        processIndex += 1;
        entries = [];
        processHasReasoning = false;
    };

    parts.forEach((part, partIndex) => {
        if (!part) return;
        if (part.type === 'reasoning') {
            // 无状态续轮的加密推理可以没有可见摘要。
            if (part.contentLength === 0) return;
            processHasReasoning = true;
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
        for (let index = items.length - 1; index >= 0; index -= 1) {
            if (items[index].type === 'body') {
                (items[index] as GuiBodyItem).type = 'final';
                break;
            }
        }
    }

    return items;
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
