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
import { z } from 'zod';
import { hasPluginInspirationChannelProvider, listPluginInspirationChannels } from './channels.js';
import { InspirationService, InspirationError } from './prepare.js';
import { setInspirationPreviewCases } from './preview-protocol.js';
import { ApplicationRegistry } from '../registry.js';
import { AgentRegistry } from '../../aikernel/agents/registry.js';
import { SkillRegistry } from '../../aikernel/skill.js';
import type { TaskManagerState } from '../../aikernel/task/manager.js';
import { InspirationCommunityCaseCardSchema, isPluginInspirationChannelId } from './common.js';
import type { InspirationCase, InspirationCommunityCaseCard, InspirationCommunityCaseEntry } from './common.js';
import {
    loadCommunityCatalog,
    pluginCommunityChannelCacheFile,
    prunePluginCommunityChannelCaches,
    INSPIRATION_COMMUNITY_CATALOG_URL,
    type CommunityDownloadState,
    type CommunityInspirationStore,
    type LoadCommunityCatalogOptions
} from './community.js';
import { resolveInspirationDownloadBlock } from './catalog-common.js';
import { translateInspiration } from './locale/index.js';
import { InspirationPreviewManager } from './preview-manager.js';

/** 一个灵感社区来源的清单加载参数：地址 + 磁盘兜底缓存文件 */
export interface InspirationChannelSource {
    url: string;
    cacheFile?: string;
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
    /**
     * 渠道 id → 清单地址与缓存文件（灵感社区页每个来源一个页签，各自加载自己的清单）。
     * 未提供时一律按官方渠道加载（CLI/单测可不接）；渠道不存在或已禁用时返回 undefined。
     */
    resolveChannelSource?: (channelId?: string) => InspirationChannelSource | undefined;
    /** 插件仓库的清单缓存目录；未提供时仅使用内存缓存 */
    communityChannelCacheDirectory?: string;
    /** 清单拉取与案例下载用的 fetch；主进程注入带代理配置的 platform fetch */
    communityFetch?: typeof fetch;
    /** 社区清单加载器；默认请求线上清单，测试可注入桩 */
    communityCatalogLoader?: (options?: LoadCommunityCatalogOptions) => Promise<InspirationCommunityCaseCard[]>;
    /** 用系统默认程序打开文件；主进程注入平台 openPath，测试可注入桩 */
    openPath?: (filePath: string) => Promise<void>;
    /** 下载状态变化回调；主进程据此向所有窗口广播进度 */
    onCommunityDownloadsChanged?: (states: CommunityDownloadState[]) => void;
    /** 预览管理器；默认按 PATH 查找解释器并分配空闲端口，测试可注入桩 */
    previewManager?: InspirationPreviewManager;
}

/** 注册结果：应用退出时由组合根调用 dispose，回收预览服务与临时工作簿 */
export interface InspirationElectronHandle {
    dispose: () => void;
}

/** Register the inspiration IPC surface owned by the inspiration application. */
export function registerInspirationHandlers(options: InspirationElectronOptions): InspirationElectronHandle {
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
        },
        onCaseReproduced: (caseId) => options.communityStore?.recordCaseReproduced(caseId)
    });

    // web / command 预览的进程管理：按案例目录启动解释器，心跳超时或案例更新/退出时回收
    const previews =
        options.previewManager ??
        new InspirationPreviewManager({
            resolveTarget: (caseId, entryIndex) => inspiration.resolvePreviewTarget(caseId, entryIndex)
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
            // IPC 入参不合法与其他非法请求同样报 invalidRequest，而不是笼统的 prepareFailed
            const code =
                error instanceof InspirationError
                    ? error.code
                    : error instanceof z.ZodError
                      ? 'invalidRequest'
                      : 'prepareFailed';
            return { status: 'error', code };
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
    const caseIdSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    const previewEntryIndexSchema = z.number().int().min(0).max(19);
    options.ipcMain.handle('inspiration:startWebPreview', (_event, rawCaseId, rawEntryIndex) =>
        inspirationReply(async () => {
            const caseId = caseIdSchema.parse(rawCaseId);
            const entryIndex = previewEntryIndexSchema.parse(rawEntryIndex);
            return previews.start(caseId, entryIndex);
        })
    );
    options.ipcMain.handle('inspiration:heartbeatWebPreview', (_event, rawCaseId, rawEntryIndex) =>
        inspirationReply(async () => {
            const caseId = caseIdSchema.parse(rawCaseId);
            const entryIndex = previewEntryIndexSchema.parse(rawEntryIndex);
            previews.heartbeat(caseId, entryIndex);
        })
    );
    options.ipcMain.handle('inspiration:runPreviewCommand', (_event, rawCaseId, rawEntryIndex) =>
        inspirationReply(async () => {
            const caseId = caseIdSchema.parse(rawCaseId);
            const entryIndex = previewEntryIndexSchema.parse(rawEntryIndex);
            await previews.runCommand(caseId, entryIndex);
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
    const findPluginChannel = (channelId: string) =>
        listPluginInspirationChannels().find((channel) => channel.id === channelId);
    /** 插件仓库的清单缓存文件：按渠道 id 的哈希区分，地址变化即换文件 */
    const pluginChannelCacheFile = (channel: { id: string; url: string }): string | undefined => {
        const cacheDirectory = options.communityChannelCacheDirectory;
        if (!cacheDirectory) return undefined;
        return pluginCommunityChannelCacheFile(cacheDirectory, channel.id, channel.url);
    };
    /** 清理插件停用/卸载或地址变更后遗留的仓库清单缓存 */
    const pruneStalePluginChannelCaches = (): void => {
        const cacheDirectory = options.communityChannelCacheDirectory;
        // provider 尚未注册（如 CLI/单测）时不清理，避免误删其它场景下仍有效的缓存
        if (!cacheDirectory || !hasPluginInspirationChannelProvider()) return;
        const activeCacheFiles = listPluginInspirationChannels()
            .map((channel) => pluginChannelCacheFile(channel))
            .filter((file): file is string => !!file);
        prunePluginCommunityChannelCaches(cacheDirectory, activeCacheFiles);
    };
    /**
     * 按渠道加载社区清单：channelId 缺省或指向官方渠道时用官方地址与官方缓存文件；
     * 注入了渠道解析时按解析结果加载（自定义渠道各有自己的地址与缓存文件）。
     */
    const loadCommunityCatalogEntries = (forceRefresh: boolean, channelId?: string) => {
        pruneStalePluginChannelCaches();
        // 未注入渠道解析时按官方渠道加载（CLI/单测可不接）；
        // 注入后渠道被删除/禁用会得到 undefined——渲染层可能还握着旧页签，
        // 此时明确报错而不是悄悄回落到官方清单
        let source: InspirationChannelSource | undefined;
        if (isPluginInspirationChannelId(channelId)) {
            const channel = findPluginChannel(channelId);
            if (!channel) throw new InspirationError('invalidRequest');
            source = { url: channel.url, cacheFile: pluginChannelCacheFile(channel) };
        } else {
            source = options.resolveChannelSource
                ? options.resolveChannelSource(channelId)
                : { url: INSPIRATION_COMMUNITY_CATALOG_URL, cacheFile: options.communityCatalogCacheFile };
        }
        if (!source) throw new InspirationError('invalidRequest');
        return (options.communityCatalogLoader ?? loadCommunityCatalog)({
            catalogUrl: source.url,
            cacheFile: source.cacheFile,
            fetchImpl: options.communityFetch,
            forceRefresh
        });
    };
    if (communityStore) {
        communityStore.onDownloadChange(() => options.onCommunityDownloadsChanged?.(communityStore.listDownloads()));
    }

    options.ipcMain.handle('inspiration:getCommunityCatalog', (_event, channelId?: string) =>
        inspirationReply(async () => {
            if (!communityStore) throw new InspirationError('communityUnavailable');
            return loadCommunityCatalogEntries(false, channelId);
        })
    );
    options.ipcMain.handle('inspiration:refreshCommunityCatalog', (_event, channelId?: string) =>
        inspirationReply(async () => {
            if (!communityStore) throw new InspirationError('communityUnavailable');
            return loadCommunityCatalogEntries(true, channelId);
        })
    );
    options.ipcMain.handle('inspiration:listCommunityDownloads', () =>
        inspirationReply(async () => {
            if (!communityStore) throw new InspirationError('communityUnavailable');
            return communityStore.listDownloads();
        })
    );
    options.ipcMain.handle('inspiration:downloadCase', (_event, rawEntry, channelId?: string) =>
        inspirationReply(async () => {
            if (!communityStore) throw new InspirationError('communityUnavailable');
            // 渲染层传回的条目必须先过一遍清单 schema，避免被诱导向任意 URL 发起下载；
            // 渲染层附带的缩略图 data URL 与来源渠道标注不属于清单字段，解析后丢弃
            let entry: InspirationCommunityCaseEntry;
            try {
                const {
                    thumbnail: _thumbnail,
                    channelId: _channelId,
                    ...card
                } = InspirationCommunityCaseCardSchema.parse(rawEntry);
                entry = card;
            } catch {
                throw new InspirationError('invalidRequest');
            }
            const installChannelId = typeof channelId === 'string' ? channelId.trim() || undefined : undefined;
            // 插件停用后拒绝其旧卡片发起新下载；用户配置渠道沿用原来的下载行为。
            if (isPluginInspirationChannelId(installChannelId) && !findPluginChannel(installChannelId)) {
                throw new InspirationError('invalidRequest');
            }
            const active = communityStore
                .listDownloads()
                .some(
                    (state) =>
                        state.caseId === entry.id && (state.status === 'downloading' || state.status === 'installing')
                );
            if (active) throw new InspirationError('downloadInProgress');
            // 与渲染层三态判定同口径的同步预检：store 闸门是真正的拦截层，
            // 这里只是为了立刻把错误码回给渲染层，省掉一次注定失败的下载
            const block = resolveInspirationDownloadBlock(
                communityStore.isInstalled(entry.id),
                communityStore.readInstalledManifest(entry.id)?.version,
                entry.version
            );
            if (block) throw new InspirationError(block);
            // 下载在后台进行，通道立即返回；进度与结果都通过下载状态（downloadsChanged）回到渲染层
            void communityStore
                .downloadCase(entry, { fetchImpl: options.communityFetch, channelId: installChannelId })
                .then(() => {
                    // 新案例落位后清掉合并目录缓存，案例列表立刻能看到它
                    inspiration.invalidateCatalog();
                    // 新案例目录可被运行态预览协议解析，需同步登记
                    syncPreviewCases();
                    // 更新安装会替换案例目录，旧目录上运行的预览服务必须一并停止
                    previews.stopCase(entry.id);
                })
                .catch(() => {
                    // 下载失败已由 store 记入下载状态并推送给渲染层，这里无需额外处理
                });
            return { caseId: entry.id };
        })
    );
    options.ipcMain.handle('inspiration:deleteCase', (_event, caseId: unknown) =>
        inspirationReply(async () => {
            if (!communityStore) throw new InspirationError('communityUnavailable');
            // caseId 白名单校验：社区案例 id 与清单 schema 同源（小写 kebab-case），
            // 路径分隔符、盘符、相对段一律不合法，越界请求在入口就被拒
            if (typeof caseId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(caseId)) {
                throw new InspirationError('invalidRequest');
            }
            // 与下载通道同口径的同步预检：立刻把错误码回给渲染层，store 是真正的拦截层
            const active = communityStore
                .listDownloads()
                .some(
                    (state) =>
                        state.caseId === caseId && (state.status === 'downloading' || state.status === 'installing')
                );
            if (active) throw new InspirationError('downloadInProgress');
            if (!communityStore.isInstalled(caseId)) throw new InspirationError('notInstalled');
            communityStore.deleteCase(caseId);
            // 案例目录被移除后清掉合并目录缓存并同步预览协议登记，案例列表立刻看不到它
            inspiration.invalidateCatalog();
            syncPreviewCases();
            // 案例目录已删除，运行在其上的预览服务必须一并停止
            previews.stopCase(caseId);
            return { caseId };
        })
    );
    // 打开已安装社区案例的详情时记录时间戳（仅社区安装的案例有记录）
    options.ipcMain.handle('inspiration:markCaseViewed', (_event, rawCaseId: unknown) =>
        inspirationReply(async () => {
            if (!communityStore) throw new InspirationError('communityUnavailable');
            if (typeof rawCaseId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(rawCaseId)) {
                throw new InspirationError('invalidRequest');
            }
            communityStore.recordCaseOpened(rawCaseId);
        })
    );
    return {
        dispose: () => {
            previews.stopAll();
            try {
                inspiration.dispose();
            } catch (error) {
                warn('[inspiration] failed to clean up CSV previews', error);
            }
        }
    };
}
