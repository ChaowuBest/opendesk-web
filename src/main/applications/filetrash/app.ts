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

/**
 * 文件回收站应用：浏览 OpenDesk 统一回收站（`<opendeskDir>/trash/<taskId>/`），
 * 按任务分组展示被删除的文件，并支持"打开"（系统默认应用预览副本）与"找回"
 * （复制回原路径）。
 *
 * 除 GUI 应用列表外，任务右键菜单与设置页的沙箱选项也会直接打开它（右键时带上
 * 目标任务，进入后只展开该任务）。
 *
 * 数据读写全部复用 main/utils/trash.ts：条目由各平台沙箱在删除发生时写入
 * summary.json，宿主侧只读不写。
 */

import { BaseApplication } from '../base.js';
import { t } from './locale/index.js';
import { GlobalState } from '../../aikernel/states/global.js';
import {
    listTrashTaskGroups,
    prepareTrashPreviewCopy,
    restoreTrashEntry,
    type TrashEntry,
    type TrashFailureCode,
    type TrashRestoreResult
} from '../../utils/trash.js';
import { getPlatform } from '../../../platforms/base.js';

/** 渲染侧的一个任务分组：任务名用于手风琴标题，条目已按删除时间从近到远排序 */
export interface FileTrashTaskGroup {
    task_id: string;
    /** 任务名；任务存在但还没有名字时为空串（渲染侧显示占位文案） */
    task_name: string;
    entries: TrashEntry[];
}

/** 渲染侧展开分组时展示的任务上下文：最后一条用户消息给出"当时在做什么"的线索 */
export interface FileTrashTaskContext {
    task_id: string;
    task_name: string;
    last_user_message: string;
}

/** 失败原因 -> 应用词典键：技术信息（message）只进日志，用户看到的是本地化文案 */
function localizeFailureCode(code: TrashFailureCode | undefined): string | undefined {
    return code ? t(`error.${code}`) : undefined;
}

export class FileTrashApplication extends BaseApplication {
    constructor() {
        super('filetrash');
    }

    getName(): string {
        return t('app.name');
    }

    /**
     * 全量回收站分组（任务名 + 条目）。
     *
     * 搜索由渲染侧在本地完成：回收站条目量级是个位到百位级，一次取回比"输入即
     * IPC"更简单，也不会让连续输入压住主进程。
     *
     * 只返回仍存在的任务：超过保留期的任务回收站在启动时已清理，运行期残留的
     * 孤儿目录没有可展示的任务名，等下次启动的过期清理带走，不在列表里占位。
     */
    listTaskGroups(): FileTrashTaskGroup[] {
        const tasks = new Map(
            GlobalState.getInstance()
                .taskManagerState.getTaskList()
                .map((task) => [task.task_id, task])
        );
        return listTrashTaskGroups({ taskIds: new Set(tasks.keys()) }).map((group) => ({
            task_id: group.task_id,
            task_name: tasks.get(group.task_id)?.task_name ?? '',
            entries: group.entries
        }));
    }

    /**
     * 任务上下文：任务名 + 最后一条用户消息。展开分组时按需拉取（loadTaskAsync
     * 会先分片解析再懒加载完整任务），不在 listTaskGroups 里一次性解析所有任务。
     * 任务已不存在或入参非法时返回 null，由渲染侧当作"无上下文"处理。
     */
    async getTaskContext(taskId: string): Promise<FileTrashTaskContext | null> {
        if (typeof taskId !== 'string' || !taskId) return null;
        const { task } = await GlobalState.getInstance().taskManagerState.loadTaskAsync(taskId);
        if (!task) return null;
        const lastUserMessage = task.chat_context.lastUserMessage();
        return {
            task_id: task.task_id,
            task_name: task.task_name ?? '',
            last_user_message: lastUserMessage ? lastUserMessage.getPlainText() : ''
        };
    }

    /** 找回：复制回原始路径（回收站内容保留，可重复找回） */
    async restoreEntry(taskId: string, uuid: string, overwrite: boolean): Promise<TrashRestoreResult> {
        if (typeof taskId !== 'string' || !taskId || typeof uuid !== 'string' || !uuid) {
            return { restored: false, message: t('error.missing_identifiers') };
        }
        const result = await restoreTrashEntry({ taskId, uuid, overwrite: overwrite === true });
        const localized = localizeFailureCode(result.code);
        return localized ? { ...result, message: localized } : result;
    }

    /**
     * 打开：以原始文件名生成临时副本后用系统默认应用打开（`.back` 的扩展名没有
     * 应用关联，按原名命名系统才能选中正确程序）。属于预览语义，不改动回收站。
     */
    async openEntry(taskId: string, uuid: string): Promise<{ path: string }> {
        const preview = await prepareTrashPreviewCopy({
            taskId: typeof taskId === 'string' ? taskId : '',
            uuid: typeof uuid === 'string' ? uuid : ''
        });
        if (!preview.path) {
            throw new Error(localizeFailureCode(preview.code) ?? preview.message ?? 'preview copy failed');
        }
        await getPlatform().openPath(preview.path);
        return { path: preview.path };
    }
}
