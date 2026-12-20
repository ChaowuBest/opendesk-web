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

import { normalizeExplorerFilePath, resolveFileReferencePath } from '../../../common/utils/path.js';
import { parseFilePatch } from '../../utils/file-patch.js';
import { cleanPathInput } from '../../../utils/path.js';
import { sanitizeLocalPath } from '../../utils/path.js';
import { FILE_MODIFICATION_TOOLS, matchesToolName, parseToolCallArgsObject } from '../../../common/utils/tool-call.js';
import type { ToolCall } from '../messages.js';

type FileTool = (typeof FILE_MODIFICATION_TOOLS)[number];
type FileCall = Partial<
    Pick<
        ToolCall,
        | 'tool_name'
        | 'status'
        | 'args_object'
        | 'args_string'
        | 'result'
        | 'file_modifications'
        | 'result_storage'
        | 'microcompact'
        | 'compress_id'
    >
>;

/** 空数组表示执行过但没有落盘。patchIndex 区分同一补丁内对同一路径的多次操作。 */
export interface FileModification {
    path: string;
    patchIndex?: number;
}

// 旧任务只有工具返回给模型的文本。拒绝提示只可能出现在开头，不能匹配成功回读的文件正文。
const WRITE_REJECTED_PREFIXES = [
    'File has not been read yet.',
    'File has only been partially read.',
    'File has been modified since read.'
];

function fileArgumentPath(name: FileTool, args: Record<string, unknown>): string {
    const raw = name === 'writeFile' ? args.path : args.filePath;
    return typeof raw === 'string' || typeof raw === 'number' ? cleanPathInput(String(raw)) : '';
}

function originalResult(call: FileCall): string | undefined {
    if (
        call.microcompact ||
        call.compress_id ||
        call.result_storage?.replacement_preview ||
        call.result_storage?.replacement_text
    ) {
        return undefined;
    }
    return typeof call.result === 'string' ? call.result : '';
}

/** 旧补丁仅信任逐项成功回执。undefined 表示结果缺失，不能推断成败。 */
export function getAppliedPatchFiles(call: FileCall): FileModification[] | undefined {
    if (Array.isArray(call.file_modifications)) return call.file_modifications;
    const result = originalResult(call);
    if (!result) return undefined;
    const applied: FileModification[] = [];
    let patchIndex = 0;
    for (const line of result.split('\n')) {
        const match = /^✅\s*(?:创建|更新|删除):\s*(.+)$/.exec(line);
        if (match) applied.push({ path: match[1].trim(), patchIndex });
        if (match || /^(?:❌ 失败:|⚠️ 文件不存在:)/.test(line)) patchIndex++;
    }
    return applied;
}

function legacyModifications(
    call: FileCall,
    name: FileTool,
    args: Record<string, unknown>,
    workspace: string
): FileModification[] {
    const result = originalResult(call);
    if (result === undefined) return [];
    if (result.startsWith('错误:')) return [];
    if (name === 'writeFile' && WRITE_REJECTED_PREFIXES.some((prefix) => result.startsWith(prefix))) return [];
    const path = fileArgumentPath(name, args);
    if (!path) return [];
    return [{ path: workspace ? sanitizeLocalPath(path, workspace) : path }];
}

/** 对话卡片和任务变更面板共享工具识别、历史参数解析、执行结果和路径口径。 */
function resolveFileToolCall(call: FileCall, workspace: string) {
    if (call?.status !== 'success' || typeof call.tool_name !== 'string') return;
    const toolName = call.tool_name.trim();
    const name = FILE_MODIFICATION_TOOLS.find((candidate) => matchesToolName(toolName, candidate));
    if (!name) return;
    // 新记录的渲染热路径不需要解析可能包含整份文件或补丁的 args_string。
    const recorded =
        name === 'applyPatch'
            ? (getAppliedPatchFiles(call) ?? [])
            : Array.isArray(call.file_modifications)
              ? call.file_modifications
              : undefined;
    const args = recorded ? undefined : parseToolCallArgsObject(call);
    const modifications = recorded ?? legacyModifications(call, name, args ?? {}, workspace);
    if (!modifications.length) return;
    return {
        name,
        args,
        files: modifications.flatMap((item) => {
            if (typeof item?.path !== 'string' || !item.path.trim()) return [];
            const { absolutePath, key } = resolveFileReferencePath(item.path, workspace, process.platform === 'win32');
            return key ? [{ absolutePath, key, patchIndex: item.patchIndex }] : [];
        })
    };
}

/** 仅变更面板需要具体的补丁片段。对话渲染只读已记录的路径。 */
export function getFileChangeOperations(call: FileCall, workspace: string) {
    const resolved = resolveFileToolCall(call, workspace);
    if (!resolved) return [];
    const { name, files } = resolved;
    const args = resolved.args ?? parseToolCallArgsObject(call);
    if (!args) return [];
    const patches = name === 'applyPatch' && typeof args.patch === 'string' ? parseFilePatch(args.patch) : [];
    return files.flatMap(({ absolutePath, key, patchIndex }) => {
        const patch = patchIndex === undefined ? undefined : patches[patchIndex];
        if (name === 'applyPatch' && !patch) return [];
        const displayPath = normalizeExplorerFilePath(patch?.path || fileArgumentPath(name, args) || absolutePath);
        return [{ name, args, patch, key, absolutePath, displayPath }];
    });
}

export function getToolCallModifiedFiles(call: FileCall, workspace = ''): string[] {
    const resolved = resolveFileToolCall(call, workspace);
    if (!resolved) return [];
    return [...new Map(resolved.files.map(({ key, absolutePath }) => [key, absolutePath])).values()];
}
