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

import type { IpcMain } from 'electron';
import { InspirationService, InspirationError } from './prepare.js';
import { ApplicationRegistry } from '../registry.js';
import { AgentRegistry } from '../../aikernel/agents/registry.js';
import { SkillRegistry } from '../../aikernel/skill.js';
import type { TaskManagerState } from '../../aikernel/task/manager.js';
import type { InspirationCase } from './common.js';
import { translateInspiration } from './locale/index.js';

export interface InspirationElectronOptions {
    ipcMain: Pick<IpcMain, 'handle'>;
    catalogDirectory: string;
    runsDirectory: string;
    locale: () => string;
    taskManager: Pick<TaskManagerState, 'tasks' | 'getTask'>;
    createTask: (workspace: string, taskName: string) => Promise<string | undefined>;
    ensureFullyLoaded?: () => Promise<void>;
    getAvailableSkills?: (
        agentId: string
    ) => Promise<Array<{ bundleName: string; skill: { frontmatter: { name: string } } }>>;
    getMainAgentId?: () => string;
    warn?: (message: string, error?: unknown) => void;
}

/** Register the inspiration IPC surface owned by the inspiration application. */
export function registerInspirationHandlers(options: InspirationElectronOptions): void {
    const warn = options.warn ?? (() => undefined);
    const ensureFullyLoaded = options.ensureFullyLoaded ?? (() => ApplicationRegistry.ensureFullyLoaded());
    const getMainAgentId = options.getMainAgentId ?? (() => AgentRegistry.getMainAgent().agentId);
    const getAvailableSkills =
        options.getAvailableSkills ?? ((agentId: string) => SkillRegistry.getInstance().getAllSkillsFlat(agentId));
    const inspiration = new InspirationService({
        catalogDirectory: options.catalogDirectory,
        runsDirectory: options.runsDirectory,
        locale: options.locale,
        translate: (key, params) => translateInspiration(options.locale(), key, params),
        validateSkills: async (skills: InspirationCase['recipe']['skills']) => {
            if (skills.length === 0) return;
            await ensureFullyLoaded();
            const available = await getAvailableSkills(getMainAgentId());
            for (const skill of skills) {
                if (
                    !available.some(
                        (entry) => entry.bundleName === skill.bundleName && entry.skill.frontmatter.name === skill.name
                    )
                ) {
                    throw new InspirationError('skillUnavailable');
                }
            }
        },
        validateTarget: async (taskId, expectedWorkspace) => {
            const task = options.taskManager.getTask(taskId);
            if (
                !task ||
                task.internal ||
                task.parent_id ||
                task.task_status === 'running' ||
                task.agentId !== getMainAgentId() ||
                task.getExecutionHost().type !== 'local'
            ) {
                throw new InspirationError('invalidTarget');
            }
            if (expectedWorkspace && task.workspace !== expectedWorkspace) throw new InspirationError('invalidReceipt');
        },
        createTask: async (workspace, taskName) => {
            const existing = options.taskManager.tasks.find(
                (task) =>
                    !task.internal &&
                    !task.parent_id &&
                    task.workspace === workspace &&
                    task.agentId === getMainAgentId()
            );
            if (existing) return existing.task_id;
            const taskId = await options.createTask(workspace, taskName);
            if (!taskId) throw new InspirationError('prepareFailed');
            return taskId;
        }
    });

    const inspirationReply = async (operation: () => Promise<unknown>) => {
        try {
            return { status: 'ok', data: await operation() };
        } catch (error) {
            warn('[inspiration] operation failed', error);
            return { status: 'error', code: error instanceof InspirationError ? error.code : 'prepareFailed' };
        }
    };

    options.ipcMain.handle('inspiration:listCases', () => inspirationReply(() => inspiration.listCases()));
    options.ipcMain.handle('inspiration:getPreview', (_event, caseId, assetPath) =>
        inspirationReply(() => inspiration.getPreview(caseId, assetPath))
    );
    options.ipcMain.handle('inspiration:prepare', (_event, request) =>
        inspirationReply(() => inspiration.prepare(request))
    );
    options.ipcMain.handle('inspiration:listTargets', () =>
        inspirationReply(async () =>
            options.taskManager.tasks
                .filter(
                    (task) =>
                        !task.internal &&
                        !task.parent_id &&
                        task.task_status !== 'running' &&
                        task.agentId === getMainAgentId() &&
                        task.getExecutionHost().type === 'local'
                )
                .map((task) => ({ taskId: task.task_id, title: task.task_name }))
        )
    );
}
