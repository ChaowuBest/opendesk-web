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

import lockfile from 'proper-lockfile';

const TASK_INDEX_RETRY_MS = 25;

export function isTaskIndexLocked(error: unknown): boolean {
    return (error as NodeJS.ErrnoException)?.code === 'ELOCKED';
}

export function withTaskIndexLock<T>(taskListFile: string, write: () => T): T {
    // Critical sections are synchronous so a synchronous writer never waits
    // on a lock held across an await in the same process.
    const release = lockfile.lockSync(taskListFile, { realpath: false, stale: 30_000 });
    try {
        return write();
    } finally {
        release();
    }
}

export function withTaskIndexLockAsync<T>(
    taskListFile: string,
    write: () => T,
    retryWriteError?: (error: unknown) => boolean
): Promise<T> {
    return retryTaskIndexOperation(() => withTaskIndexLock(taskListFile, write), retryWriteError);
}

export async function retryTaskIndexOperation<T>(
    operation: () => T,
    retryWriteError?: (error: unknown) => boolean
): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        try {
            return operation();
        } catch (error) {
            if (attempt === 40 || (!isTaskIndexLocked(error) && !retryWriteError?.(error))) throw error;
            await new Promise<void>((resolve) => setTimeout(resolve, TASK_INDEX_RETRY_MS));
        }
    }
}
