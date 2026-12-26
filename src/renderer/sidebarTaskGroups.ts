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

import { ordinaryTasks, type TaskListItem } from '../common/automation.js';
import { normalizeWorkspace, resolveRootTaskId, taskParentMap } from '../common/utils/taskRoot.js';

export { normalizeWorkspace };

export type SidebarTaskView = 'time' | 'workspace';

export interface SidebarTask extends TaskListItem {
    task_status?: string;
    completion_status?: string;
    name_pending?: boolean;
    created_at?: string;
    updated_at?: string;
    finished_at?: string;
    finished_successfully?: boolean;
    waiting_for_reply?: boolean;
    stop_requested_by_user?: boolean;
    goal?: { status?: string };
    workspace?: string;
    [key: string]: unknown;
}

export interface SidebarTaskTreeItem {
    task: SidebarTask;
    children: SidebarTask[];
    recentlyCompleted?: boolean;
}

export interface SidebarTaskGroup {
    id: string;
    label: string;
    workspace?: string;
    items: SidebarTaskTreeItem[];
}

export function isSidebarTaskVisible(task: SidebarTask | null | undefined): task is SidebarTask {
    return Boolean(
        task && ((typeof task.task_name === 'string' && task.task_name.trim()) || task.name_pending === true)
    );
}

export function getSidebarTaskStatus(task: SidebarTask) {
    if (task.task_status === 'running' || task.task_status === 'waiting') return task.task_status;
    if (task.task_status === 'failed') return 'fail';
    if (task.goal?.status === 'blocked') return 'blocked';
    if (task.stop_requested_by_user) return 'stopped';
    if (task.waiting_for_reply === true) return 'ask';
    if (task.finished_successfully === true) return 'success';
    if (task.completion_status === 'ask' || task.completion_status === 'fail') return task.completion_status;
    if (
        task.finished_successfully !== false &&
        (task.completion_status === 'success' || task.task_status === 'completed')
    ) {
        return 'success';
    }
    return task.task_status === 'stopped' ? 'stopped' : 'pending';
}

/**
 * 判断任务是否为根任务：无 parent_id，或 parent_id 指向的任务不在当前列表中（孤儿任务）。
 * 类型取宽松结构，供主进程侧（如任务状态浮窗）与渲染进程侧共用。
 */
export function isRootTask(
    task: { task_id?: string; parent_id?: string | null } | null | undefined,
    allTasks: readonly { task_id?: string }[] | null | undefined
): boolean {
    if (!task) {
        return false;
    }
    if (!task.parent_id) {
        return true;
    }
    const parentId = task.parent_id;
    return !(allTasks ?? []).some((other) => other.task_id === parentId);
}

/**
 * 取最近的根任务列表，口径与侧边栏「按时间」分组完全对齐：
 * 仅根任务（子任务并入父任务，不单独出现）、排除自动化任务、排除已归档任务、按活动时间降序。
 * 供收起态侧边栏的对话快捷菜单、反馈弹窗等「让用户从最近任务里挑一个」的场景使用。
 *
 * @param archivedTaskIds 已归档的根任务 id；归档是用户主动藏起来的任务，
 *                        不能出现在"最近任务"这类快捷入口里
 */
export function getSidebarRecentRootTasks(
    tasks: SidebarTask[],
    limit: number,
    archivedTaskIds: ReadonlySet<string> = new Set()
): SidebarTask[] {
    return selectVisibleRootTasks(ordinaryTasks(tasks), archivedTaskIds).slice(0, limit);
}

/** 统计侧边栏可见的根任务数量（口径同 getSidebarRecentRootTasks），供收起态菜单「查看更多任务」的阈值判断使用。 */
export function countSidebarVisibleRootTasks(
    tasks: SidebarTask[],
    archivedTaskIds: ReadonlySet<string> = new Set()
): number {
    return selectVisibleRootTasks(ordinaryTasks(tasks), archivedTaskIds).length;
}

/**
 * 从已排除自动化子树的列表中取根任务：先按可见性过滤（父任务不可见时其子任务按孤儿根任务计入），
 * 再排除已归档任务，按活动时间降序。
 */
export function selectVisibleRootTasks(tasks: SidebarTask[], archivedTaskIds: ReadonlySet<string>): SidebarTask[] {
    return buildRootItems(tasks, archivedTaskIds).map(({ task }) => task);
}

function timestamp(value?: string): number {
    if (!value) return 0;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
}

export function getTaskActivityTimestamp(task: SidebarTask): number {
    return Math.max(timestamp(task.updated_at), timestamp(task.finished_at), timestamp(task.created_at));
}

function sortTasks(tasks: SidebarTask[]): SidebarTask[] {
    return [...tasks].sort((left, right) => getTaskActivityTimestamp(right) - getTaskActivityTimestamp(left));
}

function sortChildTasks(tasks: SidebarTask[]): SidebarTask[] {
    return [...tasks].sort((left, right) => {
        const createdDifference = timestamp(left.created_at) - timestamp(right.created_at);
        return createdDifference || getTaskActivityTimestamp(left) - getTaskActivityTimestamp(right);
    });
}

function sortTreeItems(items: SidebarTaskTreeItem[]): SidebarTaskTreeItem[] {
    return [...items].sort((left, right) => getTaskActivityTimestamp(right.task) - getTaskActivityTimestamp(left.task));
}

function buildRootItems(
    tasks: SidebarTask[],
    excluded?: ReadonlySet<string>,
    parents = taskParentMap(tasks)
): SidebarTaskTreeItem[] {
    const visible = tasks.filter(isSidebarTaskVisible);
    const visibleIds = new Set(visible.map((task) => task.task_id));
    const childrenByParent = new Map<string, SidebarTask[]>();
    const roots: SidebarTask[] = [];
    for (const task of visible) {
        const parentId = task.parent_id;
        if (parentId && visibleIds.has(parentId)) {
            const children = childrenByParent.get(parentId) ?? [];
            children.push(task);
            childrenByParent.set(parentId, children);
        } else if (task.internal !== true && !excluded?.has(resolveRootTaskId(task.task_id, parents))) {
            roots.push(task);
        }
    }

    return sortTasks(roots).map((task) => ({
        task,
        children: sortChildTasks(childrenByParent.get(task.task_id) ?? [])
    }));
}

function workspaceName(workspace: string): string {
    if (!workspace) return '';
    const segments = workspace.split('/').filter(Boolean);
    return segments.at(-1) ?? workspace;
}

function startOfLocalDay(date: Date): Date {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * 统计分组内正在运行的任务数，供分组标题展示「(N 运行中)」。
 *
 * 口径说明：
 * - 只认 task_status === 'running'，与侧边栏转圈图标、「最近任务」菜单的 running 判定同源；
 *   waiting（等待确认）不算运行中，它的视觉语言是问号而不是转圈。
 * - 子任务一并计入：子任务在侧边栏不单独成行（挂在父任务分支里），但它确实在该分类下跑着；
 *   只看根任务会让「父任务已结束、子任务还在跑」的分组看起来毫无活动。
 * - 统计的是 group.items 全量而非当前分页，翻页不改变标题上的数字。
 */
export function countGroupRunningTasks(group: SidebarTaskGroup): number {
    let count = 0;
    for (const item of group.items) {
        if (item.task.task_status === 'running') count += 1;
        for (const child of item.children) {
            if (child.task_status === 'running') count += 1;
        }
    }
    return count;
}

/**
 * 统计分组内未读结果的任务数，供分组标题展示「(N 未读)」。
 *
 * 口径说明：
 * - 未读判定由调用方注入（侧边栏用 _getUnreadResultStamp：只有 success/ask 的结果算数，
 *   且完成时间晚于启动基准、任务没被点开过），这里只负责按同一口径数数，不重复实现判定；
 * - 只数根任务：子任务行右侧画的是状态文案，从不画未读标记，把子任务计入会得到一个
 *   列表里找不到对应标记的数字；
 * - 统计的是 group.items 全量而非当前分页，翻页不改变标题上的数字。
 */
export function countGroupUnreadTasks(group: SidebarTaskGroup, isUnread: (task: SidebarTask) => boolean): number {
    let count = 0;
    for (const item of group.items) {
        if (isUnread(item.task)) count += 1;
    }
    return count;
}

/**
 * 取正在运行/刚完成的任务，供收起态侧栏的对话角标与快捷菜单使用。
 *
 * @param archivedTaskIds 已归档的根任务 id：归档分组默认收起，
 *                        把归档任务算进「有任务在跑」的角标会让用户点了角标却找不到对应任务
 */
export function getSidebarRunningTasks(
    tasks: SidebarTask[],
    now: Date = new Date(),
    archivedTaskIds: ReadonlySet<string> = new Set()
): SidebarTaskTreeItem[] {
    const rootItems = buildRootItems(tasks, archivedTaskIds);
    const runningItems = rootItems
        .filter((item) => item.task.task_status === 'running')
        .map((item) => ({ ...item, recentlyCompleted: false }));
    const nowTimestamp = now.getTime();
    const recentlyCompletedItems = rootItems
        .filter((item) => {
            const status = getSidebarTaskStatus(item.task);
            if (status !== 'success' && status !== 'fail' && status !== 'ask' && status !== 'blocked') return false;
            const finishedAt = timestamp(item.task.finished_at);
            const elapsed = nowTimestamp - finishedAt;
            return finishedAt > 0 && elapsed >= 0 && elapsed <= 5 * 60 * 1000;
        })
        .sort((left, right) => timestamp(right.task.finished_at) - timestamp(left.task.finished_at))
        .slice(0, 2)
        .map((item) => ({ ...item, recentlyCompleted: true }));

    return [...runningItems, ...recentlyCompletedItems];
}

/**
 * 构建侧栏分组。
 *
 * 归档任务的处理口径与置顶对称但方向相反：
 * - 置顶：从时间/工作空间分组里抽出，汇入最前面的 pinned 分组（两条视图都有）；
 * - 归档：从时间/工作空间分组里抽出，汇入最后的 archived 分组（两条视图都有）。
 * 归档任务不参与"今天/更早"和工作空间的分流，所以已归档的旧任务不会挤在"更早"里。
 *
 * 置顶优先于归档：两个集合理论上互斥（TaskView 会保证），万一历史数据里同时存在，
 * 任务留在 pinned 分组——置顶是用户显式要求"把它放到最显眼的位置"，比归档的意图更强。
 *
 * @param archivedTaskIds 已归档的根任务 id
 */
export function buildSidebarTaskGroups(
    tasks: SidebarTask[],
    view: SidebarTaskView,
    now: Date = new Date(),
    pinnedTaskIds: ReadonlySet<string> = new Set(),
    archivedTaskIds: ReadonlySet<string> = new Set()
): SidebarTaskGroup[] {
    // 可见性仅决定展示层级，置顶和归档始终沿完整父链查找。
    const parents = taskParentMap(tasks);
    const visibleItems = buildRootItems(tasks, undefined, parents).map((item) => ({
        ...item,
        children: item.children.filter((child) => child.internal !== true)
    }));
    const pinnedGroup: SidebarTaskGroup = { id: 'pinned', label: 'pinned', items: [] };
    const archivedGroup: SidebarTaskGroup = { id: 'archived', label: 'archived', items: [] };
    const regularItems: SidebarTaskTreeItem[] = [];
    for (const item of visibleItems) {
        const taskId = resolveRootTaskId(item.task.task_id, parents);
        const items = pinnedTaskIds.has(taskId)
            ? pinnedGroup.items
            : archivedTaskIds.has(taskId)
              ? archivedGroup.items
              : regularItems;
        items.push(item);
    }

    const archivedTail = archivedGroup.items.length ? [archivedGroup] : [];

    if (view === 'workspace') {
        const workspaceGroups = new Map<string, SidebarTaskTreeItem[]>();
        for (const item of regularItems) {
            const workspace = normalizeWorkspace(item.task.workspace);
            const items = workspaceGroups.get(workspace) ?? [];
            items.push(item);
            workspaceGroups.set(workspace, items);
        }
        const groups = [...workspaceGroups.entries()]
            .map(([workspace, items]) => ({
                id: `workspace:${workspace}`,
                label: workspaceName(workspace),
                workspace,
                items: sortTreeItems(items)
            }))
            .sort(
                (left, right) =>
                    getTaskActivityTimestamp(right.items[0].task) - getTaskActivityTimestamp(left.items[0].task)
            );
        return [...(pinnedGroup.items.length ? [pinnedGroup] : []), ...groups, ...archivedTail];
    }

    const todayStart = startOfLocalDay(now).getTime();
    const today: SidebarTaskTreeItem[] = [];
    const earlier: SidebarTaskTreeItem[] = [];

    for (const item of regularItems) {
        if (getTaskActivityTimestamp(item.task) >= todayStart) {
            today.push(item);
        } else {
            earlier.push(item);
        }
    }

    return [
        pinnedGroup,
        { id: 'today', label: 'today', items: today },
        { id: 'earlier', label: 'earlier', items: earlier },
        ...archivedTail
    ];
}
