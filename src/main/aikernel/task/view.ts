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
import { logger } from '../../utils/logger.js';
import { getOpendeskDirectory } from '../../utils/setting.js';
import { atomicWriteFile } from '../../utils/temp.js';

/** 任务列表的分组口径：按时间（置顶/今天/更早）或按工作空间。 */
export type TaskViewMode = 'time' | 'workspace';

/**
 * 用户对任务列表的视图偏好，落盘在配置目录的 task_view.json。
 *
 * 与 TaskState / task_list.json 的分工：task_list.json 存的是任务自身的事实（状态、
 * 名称、workspace……），由任务生命周期驱动；task_view.json 存的是"用户怎么看这些任务"，
 * 由用户操作驱动。两者刻意分开，原因是：
 *
 * 1. 置顶是视图偏好而非任务属性，不能跟着任务字段清单走。一旦挂到 TaskState 上，
 *    fork / 导入导出 / 索引重建都要单独决定语义（尤其导出会把置顶带给别人）。
 * 2. task_list.json 会从全量任务 JSON 重建（索引损坏、旧格式升级、/recover tasks），
 *    而全量任务 JSON 里没有置顶字段，置顶会静默丢失。独立文件不被重建路径覆盖。
 * 3. 任务删除后置顶意图仍需有落脚点，独立文件与任务生命周期解耦。
 *
 * 启动时在内存中排除已删除的任务。配置文件与任务目录分开，搜索监听和任务重建不会扫描它。
 *
 * 除了置顶，这里还保存侧栏分组的折叠状态。同属"用户怎么看任务列表"，
 * 同样不能挂到 TaskState 上——否则 fork / 导出 / 索引重建都要各自决定语义，
 * 也会在索引重建时静默丢失。
 *
 * 只记置顶分组的收起态，不记时间视图的"今天/更早"：那两个分组按相对时间划分，
 * 今天的任务明天就落到"更早"，记住一个相对分组会让新任务静默不可见。
 *
 * 还记用户上次选的分组口径（按工作空间 / 按时间）。它同样是"怎么看任务列表"的偏好，
 * 放这里才能跨窗口、跨 origin 一致（渲染进程的 localStorage 会随 origin 分裂）。
 */
interface TaskViewData {
    favorited_tasks: string[];
    migrated_legacy_origins?: string[];
    unpinned_legacy_tasks?: string[];
    /**
     * 工作空间视图里被用户收起的分组（workspace:<path>）。
     * 只记"收起的"；字段缺失表示还没有记录（侧栏按默认策略只展开第一个工作空间），
     * 空数组表示所有分组展开，两者语义不同，load 时必须区分。
     * 分组来自历史任务保存的路径，目录离线或删除后仍可存在。
     */
    collapsed_workspace_groups?: string[];
    /** 时间视图里"置顶"分组是否被用户收起；缺省视为展开。 */
    collapsed_pinned?: boolean;
    /**
     * 用户上次选的分组口径。缺省表示还没有记录，侧栏按时间视图（历史默认）启动。
     * 与折叠状态一样不能落到 TaskState 上：fork / 导出 / 索引重建都不该带视图口径。
     */
    default_view?: TaskViewMode;
}

const TASK_VIEW_FILE = 'task_view.json';

/** 未落盘的写入任务，供退出/测试 await。 */
const pendingWrites = new Set<Promise<unknown>>();

function taskViewFilePath(): string {
    return path.join(getOpendeskDirectory(), TASK_VIEW_FILE);
}

/** 只接受非空字符串，去重并保持顺序。 */
function uniqueStrings(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const id of raw) {
        if (typeof id !== 'string') continue;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        result.push(id);
    }
    return result;
}

export class TaskView {
    private _data: TaskViewData = { favorited_tasks: [] };
    private _isAvailable = true;
    /**
     * 迁移和切换都在队列轮到自己时读取上一项提交的状态，避免用旧快照覆盖先前操作。
     */
    private _writeChain: Promise<void> = Promise.resolve();

    get isAvailable(): boolean {
        return this._isAvailable;
    }

    hasMigratedLegacyFavorites(origin: string): boolean {
        return this._data.migrated_legacy_origins?.includes(origin) ?? false;
    }
    /** 置顶顺序即用户操作顺序，读接口暴露副本，避免外部直接改写内部状态。 */
    get favoritedTasks(): string[] {
        return [...this._data.favorited_tasks];
    }

    /**
     * 工作空间视图里被用户收起的分组。
     *
     * undefined 表示还没有记录，侧栏按默认策略只展开第一个工作空间；
     * 空数组是"用户展开了全部分组"的记录。两者必须区分，否则全部展开的偏好
     * 重启后会退回默认策略。
     */
    get collapsedWorkspaceGroups(): string[] | undefined {
        const groups = this._data.collapsed_workspace_groups;
        return groups ? [...groups] : undefined;
    }

    /** 时间视图里"置顶"分组是否被用户收起，默认展开。 */
    get collapsedPinned(): boolean {
        return this._data.collapsed_pinned === true;
    }

    /** 用户上次选的分组口径；undefined 表示还没有记录，调用方自行决定默认值。 */
    get defaultView(): TaskViewMode | undefined {
        return this._data.default_view;
    }

    isFavorited(taskId: string): boolean {
        return this._data.favorited_tasks.includes(taskId);
    }

    /**
     * 从 task_view.json 读取视图偏好。
     * 文件不存在时使用空列表；读取失败或结构损坏时标记不可用，避免覆盖偏好，
     * 也让调用方能区分真正的空列表和无法判断置顶状态的情况。
     * @returns 是否找到偏好文件或遇到了无法确认文件内容的错误
     */
    load(): boolean {
        let raw: unknown;
        try {
            raw = JSON.parse(fs.readFileSync(taskViewFilePath(), 'utf8'));
        } catch (error) {
            this._data = { favorited_tasks: [] };
            this._isAvailable = (error as NodeJS.ErrnoException)?.code === 'ENOENT';
            if (!this._isAvailable) logger.warn(`failed to read ${TASK_VIEW_FILE}: ${error}`);
            return !this._isAvailable;
        }
        const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
        this._isAvailable =
            Array.isArray(data.favorited_tasks) &&
            (data.migrated_legacy_origins === undefined || Array.isArray(data.migrated_legacy_origins)) &&
            (data.unpinned_legacy_tasks === undefined || Array.isArray(data.unpinned_legacy_tasks)) &&
            (data.collapsed_workspace_groups === undefined || Array.isArray(data.collapsed_workspace_groups)) &&
            (data.collapsed_pinned === undefined || typeof data.collapsed_pinned === 'boolean') &&
            (data.default_view === undefined || data.default_view === 'time' || data.default_view === 'workspace');
        if (!this._isAvailable) {
            this._data = { favorited_tasks: [] };
            logger.warn(`invalid data in ${TASK_VIEW_FILE}`);
            return true;
        }
        this._data = { favorited_tasks: uniqueStrings(data.favorited_tasks) };
        const origins = uniqueStrings(data.migrated_legacy_origins);
        const unpinned = uniqueStrings(data.unpinned_legacy_tasks);
        if (origins.length > 0) this._data.migrated_legacy_origins = origins;
        if (unpinned.length > 0) this._data.unpinned_legacy_tasks = unpinned;
        // 空数组也要留住：它记录"用户展开了全部分组"，与字段缺失（从没写过）语义不同
        if (Array.isArray(data.collapsed_workspace_groups)) {
            this._data.collapsed_workspace_groups = uniqueStrings(data.collapsed_workspace_groups);
        }
        if (typeof data.collapsed_pinned === 'boolean') this._data.collapsed_pinned = data.collapsed_pinned;
        if (data.default_view === 'time' || data.default_view === 'workspace') {
            this._data.default_view = data.default_view;
        }
        return true;
    }

    /**
     * 把旧版存在渲染进程 localStorage 里的置顶数据并入 TaskView（一次性）。
     *
     * 迁移源在渲染进程，主进程读不到，因此由渲染进程在启动时上报一次；
     * 每个 origin 只并入一次，因为开发版和构建版的 localStorage 相互隔离。
     *
     * 只有真正写盘成功才确认迁移：旧 localStorage 是用户置顶的唯一副本，
     * 渲染进程收到当前来源已迁移的确认才会删除旧记录。写盘失败时保留内存状态和未迁移标记，
     * 下次启动会重新尝试迁移。
     *
     * @param parentById 任务 id 到 parent_id 的映射。旧数据里可能存的是子任务 id
     *                   （早期收藏夹允许收藏子任务），传入后会按侧栏口径收敛到根任务。
     * @returns migrated 表示本次调用提交了迁移
     */
    async migrateLegacyFavorites(
        origin: string,
        legacyTaskIds: readonly string[],
        parentById?: ReadonlyMap<string, string | null | undefined>
    ): Promise<{ migrated: boolean }> {
        const legacyIds = uniqueStrings(legacyTaskIds);
        if (!this._isAvailable || legacyIds.length === 0) return { migrated: false };
        return this._enqueueWrite(async (filePath) => {
            if (this.hasMigratedLegacyFavorites(origin)) return { migrated: false };
            const resolvedIds = parentById ? legacyIds.map((id) => this._resolveRootTaskId(id, parentById)) : legacyIds;
            // 其他来源可能仍保存用户已手动取消的置顶。
            const unpinned = new Set(this._data.unpinned_legacy_tasks);
            const merged = uniqueStrings([
                ...this._data.favorited_tasks,
                ...resolvedIds.filter((id) => !unpinned.has(id))
            ]);
            const migrated = await this._persist(filePath, {
                ...this._data,
                favorited_tasks: merged,
                migrated_legacy_origins: [...(this._data.migrated_legacy_origins ?? []), origin]
            });
            if (!migrated) return { migrated: false };
            logger.info(`migrated ${merged.length} favorited task(s) from legacy local storage`);
            return { migrated: true };
        });
    }

    /**
     * 把 id 归一化为所在子树的根任务 id。
     *
     * 置顶的对象是根任务（侧栏只展示根任务行，子任务挂在根任务的分支里），
     * 因此置顶一个子任务时收敛到它的顶层祖先。parent 链在深度上有限，
     * visited 仅用于防御异常数据造成的环。
     */
    private _resolveRootTaskId(taskId: string, parentById: ReadonlyMap<string, string | null | undefined>): string {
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

    /**
     * 切换置顶状态。
     * @param parentById 任务 id 到 parent_id 的映射，用于把子任务 id 归一化为根任务 id；
     *                   省略时按传入 id 原样处理。
     * @returns 切换后是否为置顶，参数无效或写入失败时返回 undefined
     */
    async toggleFavorite(
        taskId: string,
        parentById?: ReadonlyMap<string, string | null | undefined>
    ): Promise<boolean | undefined> {
        if (!this._isAvailable || !taskId || (parentById && !parentById.has(taskId))) return undefined;
        return this._enqueueWrite(async (filePath) => {
            const id = parentById ? this._resolveRootTaskId(taskId, parentById) : taskId;
            const favorites = [...this._data.favorited_tasks];
            const unpinned = new Set(this._data.unpinned_legacy_tasks);
            const index = favorites.indexOf(id);
            const favorited = index < 0;
            if (favorited) {
                favorites.push(id);
                unpinned.delete(id);
            } else {
                favorites.splice(index, 1);
                unpinned.add(id);
            }
            const persisted = await this._persist(filePath, {
                ...this._data,
                favorited_tasks: favorites,
                unpinned_legacy_tasks: unpinned.size > 0 ? [...unpinned] : undefined
            });
            return persisted ? favorited : undefined;
        });
    }

    /**
     * 保存侧栏分组的折叠状态（工作空间分组的收起集合 + 置顶分组是否收起）。
     *
     * 整份覆盖而不是增量：渲染进程持有内存状态，切换后把当前快照上报，
     * 主进程按队列顺序落盘。写失败时保留内存旧值，下一次切换会带上新快照重试。
     *
     * 空的工作空间数组是有效记录（用户展开了全部分组），与"从没写过"不同：
     * 后者字段缺失，侧栏按默认策略只展开第一个工作空间。
     *
     * @param state.collapsedWorkspaceGroups 收起的工作空间分组 id（workspace:<path>）；
     *                                        省略表示还没有记录，落盘时保持字段缺失
     * @param state.collapsedPinned "置顶"分组是否收起
     * @returns 是否写盘成功
     */
    async saveCollapsedGroups(state: {
        collapsedWorkspaceGroups?: readonly string[];
        collapsedPinned: boolean;
    }): Promise<boolean> {
        if (!this._isAvailable) return false;
        return this._enqueueWrite((filePath) =>
            this._persist(filePath, {
                ...this._data,
                // 省略时保持字段缺失（无记录），不能退化成空数组（那是"全部展开"）
                collapsed_workspace_groups: state.collapsedWorkspaceGroups
                    ? uniqueStrings(state.collapsedWorkspaceGroups)
                    : undefined,
                collapsed_pinned: state.collapsedPinned
            })
        );
    }

    /**
     * 保存用户选的分组口径（按工作空间 / 按时间）。
     *
     * 与折叠状态一样以内存状态为准整份落盘，由主进程按收到的顺序串行写入；
     * 写失败时保留内存旧值，下次切换会重新提交。
     *
     * @returns 是否写盘成功
     */
    async saveDefaultView(view: TaskViewMode): Promise<boolean> {
        if (!this._isAvailable || (view !== 'time' && view !== 'workspace')) return false;
        return this._enqueueWrite((filePath) => this._persist(filePath, { ...this._data, default_view: view }));
    }

    /**
     * 按当前任务树校正内存中的置顶集合：丢弃不存在的任务，把子任务收敛到根任务。
     *
     * 校正口径必须以主进程为准（渲染进程只拿到分页后的可见任务，用它来校正会把
     * 不在当前页的置顶误删）。CLI 启动也会加载任务表，校正结果只用于显示，以免覆盖
     * 另一个进程刚保存的置顶。
     */
    reconcile(parentById: ReadonlyMap<string, string | null | undefined>): void {
        this._data.favorited_tasks = uniqueStrings(
            this._data.favorited_tasks
                .filter((id) => parentById.has(id))
                .map((id) => this._resolveRootTaskId(id, parentById))
        );
    }

    private async _persist(filePath: string, data: TaskViewData): Promise<boolean> {
        try {
            await atomicWriteFile(filePath, JSON.stringify(data, null, 4));
            this._data = data;
            return true;
        } catch (error) {
            logger.warn(`failed to persist ${TASK_VIEW_FILE}: ${error}`);
            return false;
        }
    }

    private _enqueueWrite<T>(operation: (filePath: string) => Promise<T>): Promise<T> {
        const filePath = taskViewFilePath();
        const write = this._writeChain.then(() => operation(filePath));
        this._writeChain = write.then(
            () => undefined,
            () => undefined
        );
        pendingWrites.add(write);
        void write.then(
            () => pendingWrites.delete(write),
            () => pendingWrites.delete(write)
        );
        return write;
    }

    /** 等待所有进行中的写入完成（退出流程与测试使用）。 */
    static async flushPendingWrites(): Promise<void> {
        while (pendingWrites.size > 0) {
            await Promise.allSettled([...pendingWrites]);
        }
    }
}
