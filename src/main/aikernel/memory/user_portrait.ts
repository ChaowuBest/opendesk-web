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

import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import chalk from 'chalk';
import { getOpendeskDirectory } from '../../utils/setting.js';
import { BaseTool } from '../tool.js';
import { ToolCall } from '../messages.js';
import type { TaskState } from '../states/tasks.js';
import {
    appendCliError,
    cliField,
    metaRowHtml,
    parseToolResult,
    renderMemoryCardCli,
    renderMemoryCardHtml,
    textBlockHtml,
    truncMemoryText
} from './tool_render.js';
import { t } from '../../../locale/index.js';

export const USER_PORTRAIT_FILE_NAME = 'user.md';
export const UPDATE_USER_PORTRAIT_TOOL_NAME = 'updateUserPortrait';

const expectedUserPortraitContentByTask = new WeakMap<TaskState, string>();

export interface UserPortraitPathOptions {
    baseDir?: string;
}

export function getGlobalMemoryDir(options: UserPortraitPathOptions = {}): string {
    const base = options.baseDir ?? getOpendeskDirectory();
    return path.join(base, 'memory');
}

export function getUserPortraitPath(options: UserPortraitPathOptions = {}): string {
    return path.join(getGlobalMemoryDir(options), USER_PORTRAIT_FILE_NAME);
}

export async function readUserPortrait(options: UserPortraitPathOptions = {}): Promise<string> {
    try {
        return await fs.promises.readFile(getUserPortraitPath(options), 'utf-8');
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            return '';
        }
        throw err;
    }
}

export async function writeUserPortrait(content: string, options: UserPortraitPathOptions = {}): Promise<void> {
    const memoryDir = getGlobalMemoryDir(options);
    const userPortraitPath = getUserPortraitPath(options);
    await fs.promises.mkdir(memoryDir, { recursive: true });
    await writeFileAtomically(userPortraitPath, normalizeUserPortraitContent(content));
}

export function normalizeUserPortraitContent(content: string): string {
    const trimmed = content.trim();
    return trimmed ? `${trimmed}\n` : '';
}

async function writeFileAtomically(filePath: string, content: string): Promise<void> {
    const dir = path.dirname(filePath);
    const name = path.basename(filePath);
    const tempPath = path.join(dir, `.${name}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);
    try {
        await fs.promises.writeFile(tempPath, content, 'utf-8');
        await fs.promises.rename(tempPath, filePath);
    } catch (err) {
        await fs.promises.rm(tempPath, { force: true }).catch(() => {});
        throw err;
    }
}

const UpdateUserPortraitArgsSchema = z.object({
    content: z.string().describe('更新后的完整 user.md Markdown 内容。无变化时传入原内容。')
});

export class UpdateUserPortraitTool extends BaseTool<typeof UpdateUserPortraitArgsSchema> {
    constructor() {
        super(
            UPDATE_USER_PORTRAIT_TOOL_NAME,
            '写入全局用户画像 user.md。必须传入完整 Markdown 内容，而不是增量 patch。',
            UpdateUserPortraitArgsSchema,
            'tools.memory.updateUserPortrait.name'
        );
        this.serialExecution = true;
        this.setExecutor(this.handleExecute.bind(this));
    }

    renderToolCallCli(toolcall: ToolCall, width: number): string[] | undefined {
        const args = toolcall.args_object as z.output<typeof UpdateUserPortraitArgsSchema> | undefined;
        const body: string[] = [];
        if (args?.content !== undefined) {
            body.push(cliField(t('tools.memory.content'), truncMemoryText(args.content, 220), width));
        }
        if (toolcall.status === 'success') {
            const result = parseToolResult<{ path?: string }>(toolcall);
            body.push(chalk.greenBright(`  ✓ ${t('tools.memory.updatedPortrait')}`));
            if (result?.path) {
                body.push(cliField(t('tools.memory.path'), result.path, width));
            }
        }
        appendCliError(body, toolcall, width);

        return renderMemoryCardCli(toolcall, width, {
            icon: '◉',
            title: t('tools.memory.updateUserPortrait.name'),
            body,
            maxLines: 10,
            truncateStrategy: 'tail'
        });
    }

    async renderToolCall(toolcall: ToolCall): Promise<string | undefined> {
        const args = toolcall.args_object as z.output<typeof UpdateUserPortraitArgsSchema> | undefined;
        const result = parseToolResult<{ path?: string }>(toolcall);
        const rows: string[] = [];
        if (result?.path) {
            rows.push(metaRowHtml(t('tools.memory.path'), result.path));
        }
        if (args?.content !== undefined) {
            rows.push(textBlockHtml(args.content, 4000));
        }

        return renderMemoryCardHtml(toolcall, {
            iconClass: 'fa-solid fa-user-pen',
            title: t('tools.memory.updateUserPortrait.name'),
            subtitle: t('tools.memory.userPortrait'),
            bodyHtml: rows.join('')
        });
    }

    private async handleExecute(
        args: z.output<typeof UpdateUserPortraitArgsSchema>,
        taskState?: TaskState
    ): Promise<string> {
        const expectedContent = taskState ? expectedUserPortraitContentByTask.get(taskState) : undefined;
        if (expectedContent !== undefined) {
            const currentContent = normalizeUserPortraitContent(await readUserPortrait());
            const normalizedExpectedContent = normalizeUserPortraitContent(expectedContent);
            if (currentContent !== normalizedExpectedContent) {
                throw new Error('user.md 在画像总结任务启动后已被修改，请重新触发画像总结以避免覆盖外部修改。');
            }
        }
        await writeUserPortrait(args.content);
        // 本任务写入成功后的内容即新基线，避免同任务后续写入被误判为外部修改
        if (taskState && expectedUserPortraitContentByTask.has(taskState)) {
            setExpectedUserPortraitContentForTask(taskState, normalizeUserPortraitContent(args.content));
        }
        return JSON.stringify({
            success: true,
            path: getUserPortraitPath()
        });
    }
}

export function setExpectedUserPortraitContentForTask(task: TaskState, content: string): void {
    expectedUserPortraitContentByTask.set(task, content);
}
