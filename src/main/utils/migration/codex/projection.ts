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

import type { TaskJson } from '../../task-bundle.js';

export type Mode = 'text' | 'compact' | 'full';

function bounded(value: string, limit: number) {
    if (value.length <= limit) return value;
    const chars = Array.from(value.slice(0, limit * 2 + 1));
    return chars.length > limit ? chars.slice(0, limit).join('') + '…' : value;
}

function toolNote(tc: TaskJson) {
    const args = tc.args_object ?? {};
    const details = [
        args.description && 'description: ' + args.description,
        args.command && 'command: ' + args.command,
        (args.file_path || args.file) && 'file: ' + (args.file_path || args.file)
    ].filter(Boolean);
    const input = details.length ? details.join('\n') : 'input: ' + tc.args_string;
    const lines = [
        '[external_agent_tool_call: ' + (tc.codex?.name || tc.tool_name) + ']',
        bounded(input, 2000),
        '[/external_agent_tool_call]'
    ];
    if (tc.codex?.returns?.length !== 0) {
        lines.push(
            tc.status === 'error' ? '[external_agent_tool_result: error]' : '[external_agent_tool_result]',
            bounded(tc.result ?? '', 4000),
            '[/external_agent_tool_result]'
        );
    }
    return { type: 'text', text: lines.join('\n'), codex: { type: 'tool_note', call_id: tc.id } };
}

export function projectMessages(messages: TaskJson[], mode: Mode): TaskJson[] {
    if (mode === 'full') return messages;
    const result: TaskJson[] = [];
    for (const message of messages) {
        if (message.role === 'compact_separator') {
            result.push(message);
            continue;
        }
        const content: TaskJson[] = [];
        for (const part of message.content) {
            if (part.type === 'tool_call') {
                if (mode === 'compact') content.push(...part.toolcalls.map(toolNote));
            } else if (part.codex?.call_id) {
                if (mode === 'compact') content.push({ ...part, text: bounded(part.text, 4000) });
            } else if (mode !== 'compact' || part.type !== 'reasoning') content.push(part);
        }
        if (content.length) result.push({ ...message, content });
    }
    return result;
}
