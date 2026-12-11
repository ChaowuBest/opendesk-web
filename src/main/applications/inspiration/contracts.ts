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

import type { InspirationPreviewCommandEntry, InspirationPreviewWebEntry } from './common.js';

export interface InspirationLaunchRequest {
    caseId: string;
    requestId: string;
    action: 'task' | 'chat' | 'attach';
    targetTaskId?: string;
    prompt?: string;
    inputPaths?: Record<string, string>;
    inputValues?: Record<string, string>;
    useSampleInputs?: boolean;
}

export interface PreparedInspirationDraft {
    taskId?: string;
    prompt: string;
    filePaths: string[];
    // Case files and outputs live in an isolated run directory inside taskWorkspace.
    workspace: string;
    taskWorkspace?: string;
    previewPath?: string;
    source: { caseId: string; version: number; agentRef: string | null };
}

/** web / command 预览条目的运行时解析结果：案例目录 + 条目定义，供预览管理器执行 */
export interface InspirationPreviewTarget {
    directory: string;
    entry: InspirationPreviewWebEntry | InspirationPreviewCommandEntry;
}
