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

import { type MemoryScope, type ScopedMemoryChunk } from './common.js';

const MAX_MEMORY_INDEX_ITEMS = 120;

function scopeLabel(scope: MemoryScope): string {
    return scope === 'global' ? 'global / 全局' : 'workspace / 工作区';
}

export function formatMemoryIndexForReview(memories: ScopedMemoryChunk[]): string {
    if (memories.length === 0) {
        return '(当前没有关键事实记忆。)';
    }

    const sorted = [...memories].sort((left, right) => {
        const scopeOrder = left.scope.localeCompare(right.scope);
        if (scopeOrder !== 0) {
            return scopeOrder;
        }
        return right.chunk.heat - left.chunk.heat || left.chunk.title.localeCompare(right.chunk.title);
    });

    const visible = sorted.slice(0, MAX_MEMORY_INDEX_ITEMS);
    const lines = visible.map(
        ({ scope, chunk }) => `- [${scopeLabel(scope)}] ${chunk.uid} · heat=${chunk.heat} · ${chunk.title}`
    );
    if (sorted.length > visible.length) {
        lines.push(`- ... 还有 ${sorted.length - visible.length} 条未列出`);
    }
    return lines.join('\n');
}
