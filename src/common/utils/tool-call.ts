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

export const FILE_MODIFICATION_TOOLS = ['writeFile', 'editFile', 'searchReplace', 'applyPatch'] as const;

export function matchesToolName(toolName: string, candidate: string): boolean {
    return toolName === candidate || toolName.endsWith(`-${candidate}`);
}

/** 已解析参数优先，兼容仅持久化 JSON 字符串的旧调用。流式参数不完整时不尝试修复。 */
export function parseToolCallArgsObject(toolCall: {
    args_object?: unknown;
    args_string?: unknown;
}): Record<string, unknown> | undefined {
    if (
        toolCall.args_object &&
        typeof toolCall.args_object === 'object' &&
        !Array.isArray(toolCall.args_object) &&
        Object.keys(toolCall.args_object).length > 0
    ) {
        return toolCall.args_object as Record<string, unknown>;
    }

    if (typeof toolCall.args_string !== 'string' || toolCall.args_string.trim().length === 0) {
        return undefined;
    }

    try {
        const parsed = JSON.parse(toolCall.args_string);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
        }
    } catch {
        /* best-effort only */
    }

    return undefined;
}
