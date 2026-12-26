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

import { FILE_MODIFICATION_TOOLS, matchesToolName } from '../../../common/utils/tool-call.js';

export { matchesToolName };

export const MICROCOMPACTABLE_TOOL_NAMES = new Set<string>([
    'readFile',
    'extractText',
    'executePowerShell',
    'executePwsh',
    'executeBash',
    'executeZsh',
    ...FILE_MODIFICATION_TOOLS,
    'globFiles',
    'grepFiles',
    'webFetch',
    'ExaSearch'
]);

export const TOOL_RESULT_BUDGET_EXCLUDED_TOOL_NAMES = new Set<string>(['readFile']);

function matchesToolNameSet(toolName: string, candidates: Iterable<string>): boolean {
    for (const candidate of candidates) {
        if (matchesToolName(toolName, candidate)) {
            return true;
        }
    }
    return false;
}

export function isMicrocompactableToolName(toolName: string): boolean {
    if (toolName.endsWith('Search')) {
        return true;
    }

    return matchesToolNameSet(toolName, MICROCOMPACTABLE_TOOL_NAMES);
}

export function isToolResultBudgetExcludedToolName(
    toolName: string,
    extraExcludedToolNames?: Iterable<string>
): boolean {
    if (matchesToolNameSet(toolName, TOOL_RESULT_BUDGET_EXCLUDED_TOOL_NAMES)) {
        return true;
    }

    return extraExcludedToolNames ? matchesToolNameSet(toolName, extraExcludedToolNames) : false;
}
