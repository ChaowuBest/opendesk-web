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
import { setInspirationPreviewCases } from './preview-protocol.js';
import { ApplicationRegistry } from '../registry.js';
import { AgentRegistry } from '../../aikernel/agents/registry.js';
import { SkillRegistry } from '../../aikernel/skill.js';
import type { TaskManagerState } from '../../aikernel/task/manager.js';
import { InspirationCommunityCaseEntrySchema, localizeInspirationText } from './common.js';
import type { InspirationCase, InspirationCommunityCaseEntry } from './common.js';
import { loadCommunityCatalog } from './community.js';
import type { CommunityDownloadState, CommunityInspirationStore, LoadCommunityCatalogOptions } from './community.js';
import { toErrorMessage } from '../../../common/utils/error.js';
import { translateInspiration } from './locale/index.js';

/** 单个社区案例下载结束的结果（主进程据此发系统通知） */
export interface InspirationCommunityDownloadResult {
    caseId: string;
    title: string;
    success: boolean;
    error: string;
}

export interface InspirationElectronOptions {
    ipcMain: Pick<IpcMain, 'handle'>;
    catalogDirectory: string;
    runsDirectory: string;
    getTaskWorkspace: () => string;
    locale: () => string;
    taskManager: Pick<TaskManagerState, 'tasks' | 'getTask'>;
    createTask: (workspace: string, taskName: string) => Promise<string | undefined>;
    ensureFullyLoaded?: () => Promise<void>;
    getAvailableSkills?: (
        agentId: string
    ) => Promise<Array<{ bundleName: string; skill: { frontmatter: { name: string } } }>>;
    getMainAgentId?: () => string;
    warn?: (message: string, error?: unknown) => void;
    /** 社区案例存储；未提供时社区相关通道返回 communityUnavailable（CLI/单测可不接） */
    communityStore?: CommunityInspirationStore;
    /** 社区清单磁盘兜底缓存文件；断网时回退上次成功拉到的清单 */
    communityCatalogCacheFile?: string;
    /** 清单拉取与案例下载用的 fetch；主进程注入带代理配置的 platform fetch */
    communityFetch?: typeof fetch;
    /** 社区清单加载器；默认请求线上清单，测试可注入桩 */
    communityCatalogLoader?: (options?: LoadCommunityCatalogOptions) => Promise<InspirationCommunityCaseEntry[]>;
    /** 用系统默认程序打开文件；主进程注入平台 openPath，测试可注入桩 */
    openPath?: (filePath: string) => Promise<void>;
    /** 下载状态变化回调；主进程据此向所有窗口广播进度 */
    onCommunityDownloadsChanged?: (states: CommunityDownloadState[]) => void;
    /** 单个案例下载结束回调；主进程据此发系统通知 */
    onCommunityDownloadFinished?: (result: InspirationCommunityDownloadResult) => void;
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
        getTaskWorkspace: options.getTaskWorkspace,
        locale: options.locale,
        communityStore: options.communityStore,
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
            const taskId = await options.createTask(workspace, taskName);
            if (!taskId) throw new InspirationError('prepareFailed');
            return taskId;
        }
    });

    // 运行态预览协议：登记 id → 案例目录映射，webview 通过自定义协议加载案例资源
    const syncPreviewCases = () => {
        void inspiration
            .listCaseDirectories()
            .then((cases) => setInspirationPreviewCases(cases))
            .catch((error) => warn('[inspiration] preview catalog unavailable', error));
    };
    syncPreviewCases();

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
    options.ipcMain.handle('inspiration:openPreviewExternal', (_event, caseId, assetPath) =>
        inspirationReply(async () => {
            if (!options.openPath) throw new InspirationError('openUnavailable');
            await options.openPath(await inspiration.openPreviewExternal(caseId, assetPath));
        })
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

    const communityStore = options.communityStore;
    const communityTitle = (entry: InspirationCommunityCaseEntry): string =>
        localizeInspirationText(entry.title, options.locale());
    const loadCommunityCatalogEntries = (forceRefresh: boolean) =>
        (options.communityCatalogLoader ?? loadCommunityCatalog)({
            cacheFile: options.communityCatalogCacheFile,
            fetchImpl: options.communityFetch,
            forceRefresh
        });
    if (communityStore) {
        communityStore.onDownloadChange(() => options.onCommunityDownloadsChanged?.(communityStore.listDownloads()));
    }

    options.ipcMain.handle('inspiration:getCommunityCatalog', () =>
        inspirationReply(async () => {
            if (!communityStore) throw new InspirationError('communityUnavailable');
            return loadCommunityCatalogEntries(false);
        })
    );
    options.ipcMain.handle('inspiration:refreshCommunityCatalog', () =>
        inspirationReply(async () => {
            if (!communityStore) throw new InspirationError('communityUnavailable');
            return loadCommunityCatalogEntries(true);
        })
    );
    options.ipcMain.handle('inspiration:listCommunityDownloads', () =>
        inspirationReply(async () => {
            if (!communityStore) throw new InspirationError('communityUnavailable');
            return communityStore.listDownloads();
        })
    );
    options.ipcMain.handle('inspiration:downloadCase', (_event, rawEntry) =>
        inspirationReply(async () => {
            if (!communityStore) throw new InspirationError('communityUnavailable');
            // 渲染层传回的条目必须先过一遍清单 schema，避免被诱导向任意 URL 发起下载
            let entry: InspirationCommunityCaseEntry;
            try {
                entry = InspirationCommunityCaseEntrySchema.parse(rawEntry);
            } catch {
                throw new InspirationError('invalidRequest');
            }
            const active = communityStore
                .listDownloads()
                .some(
                    (state) =>
                        state.caseId === entry.id && (state.status === 'downloading' || state.status === 'installing')
                );
            if (active) throw new InspirationError('downloadInProgress');
            // 下载在后台进行，通道立即返回；进度走 downloadsChanged 推送，结果走 finished 回调
            void communityStore
                .downloadCase(entry, { fetchImpl: options.communityFetch })
                .then(() => {
                    // 新案例落位后清掉合并目录缓存，案例列表立刻能看到它
                    inspiration.invalidateCatalog();
                    // 新案例目录可被运行态预览协议解析，需同步登记
                    syncPreviewCases();
                    options.onCommunityDownloadFinished?.({
                        caseId: entry.id,
                        title: communityTitle(entry),
                        success: true,
                        error: ''
                    });
                })
                .catch((error) => {
                    options.onCommunityDownloadFinished?.({
                        caseId: entry.id,
                        title: communityTitle(entry),
                        success: false,
                        error: toErrorMessage(error)
                    });
                });
            return { caseId: entry.id };
        })
    );
}
