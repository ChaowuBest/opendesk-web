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

export function taskParentMap(tasks: readonly { task_id: string; parent_id?: string | null }[]) {
    return new Map(tasks.map((task) => [task.task_id, task.parent_id] as const));
}

/**
 * 把 id 归一化为所在子树的根任务 id。
 *
 * 置顶和归档的对象是根任务（侧栏只展示根任务行，子任务挂在根任务的分支里），
 * 因此置顶一个子任务时收敛到它的顶层祖先。parent 链在深度上有限，
 * visited 仅用于防御异常数据造成的环。
 */
export function resolveRootTaskId(taskId: string, parentById: ReadonlyMap<string, string | null | undefined>): string {
    let current = taskId;
    const visited = new Set([current]);
    let parentId = parentById.get(current);
    while (parentId && parentById.has(parentId) && !visited.has(parentId)) {
        current = parentId;
        visited.add(current);
        parentId = parentById.get(current);
    }
    return current;
}

function isBusy(task: { task_id: string; task_status?: string }, waiting?: ReadonlySet<string>): boolean {
    return task.task_status === 'running' || task.task_status === 'waiting' || waiting?.has(task.task_id) === true;
}

/** 运行或等待中的子任务也需要保留在侧栏。 */
export function isTaskTreeBusy(
    root: string,
    tasks: readonly { task_id: string; task_status?: string }[],
    parents: ReadonlyMap<string, string | null | undefined>,
    waiting?: ReadonlySet<string>
): boolean {
    return tasks.some((task) => isBusy(task, waiting) && resolveRootTaskId(task.task_id, parents) === root);
}

export function normalizeWorkspace(workspace?: string): string {
    const normalized = (workspace ?? '').replace(/\\/g, '/');
    if (normalized === '/') return normalized;
    return normalized.replace(/\/+$/, '');
}

/** 批量操作一次收集所有忙碌的根任务，避免按每个工作空间任务重复扫描子任务。 */
export function busyTaskRoots(
    tasks: readonly { task_id: string; parent_id?: string | null; task_status?: string }[],
    waiting?: ReadonlySet<string>
): Set<string> {
    const parents = taskParentMap(tasks);
    const busy = new Set<string>();
    for (const task of tasks) {
        if (isBusy(task, waiting)) {
            busy.add(resolveRootTaskId(task.task_id, parents));
        }
    }
    return busy;
}
