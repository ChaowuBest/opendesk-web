/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import { FactorialMemoryStore } from '../aikernel/memory/store.js';
import { Skill } from '../aikernel/skill.js';
import { TOOL_RESULT_STORAGE_VERSION } from '../aikernel/messages.js';
import {
    buildToolResultReplacementText,
    getToolResultArtifactRelativePath,
    persistToolResultArtifact,
    truncateToolResultForPreview
} from '../aikernel/compaction/tool-results.js';
import type { TaskManagerState } from '../aikernel/task/manager.js';
import type { TaskState } from '../aikernel/states/tasks.js';
import { deserializeTaskData } from '../aikernel/task/serializer.js';
import {
    discoverCodex,
    migrateCodex,
    previewCodexMigration,
    type CodexMigrationPorts,
    type CodexMigrationReport,
    type Mode
} from '../utils/migration/codex/index.js';
import type { TaskImportEntry, TaskImportPreview } from '../utils/task-bundle.js';

export interface CodexMigrationRunner {
    discover(): Promise<TaskImportPreview>;
    preview(files: string[]): Promise<TaskImportPreview>;
    migrate(entries: TaskImportEntry[], workspace: string, tools: Mode): Promise<CodexMigrationReport>;
}

const ports: CodexMigrationPorts = {
    createTask: (json, manager) => deserializeTaskData(json, manager as TaskManagerState),
    commitTasks: (manager, tasks) => (manager as TaskManagerState).commitImportedTasks(tasks as unknown as TaskState[]),
    toolResults: {
        storageVersion: TOOL_RESULT_STORAGE_VERSION,
        truncateForPreview: (result, options) => truncateToolResultForPreview(result, options),
        persistArtifact: (taskId, resultId, result) => persistToolResultArtifact(taskId, resultId, result),
        relativePath: (taskId, resultId) => getToolResultArtifactRelativePath(taskId, resultId),
        replacementText: (previewText, relativePath) => buildToolResultReplacementText(previewText, relativePath)
    },
    importMemory: ({ workspace, sourcePath, project, name, content }) =>
        FactorialMemoryStore.getInstance(workspace).importCodexMemory(sourcePath, project, name, content),
    parseSkillMd: (raw) => Skill.parseMd(raw)
};

/** 在 services 组合层把 aikernel 的任务/记忆/工具结果能力注入 utils/migration 的纯迁移逻辑。 */
export function createCodexMigrationRunner(getManager: () => TaskManagerState): CodexMigrationRunner {
    return {
        discover: () => discoverCodex(),
        preview: (files) => previewCodexMigration(files),
        migrate: (entries, workspace, tools) => migrateCodex(entries, getManager(), workspace, tools, ports)
    };
}
