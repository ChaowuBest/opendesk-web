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

import type { InspirationCase, InspirationCommunityCaseCard, InspirationPreviewContent } from '../common.js';
import type { CommunityDownloadState } from '../community.js';
import type { InspirationLaunchRequest, PreparedInspirationDraft } from '../contracts.js';

declare global {
    interface Window {
        inspirationAPI: {
            /** 社区安装的案例带 installedChannelId（安装来源渠道），渠道页签据此过滤展示 */
            listCases: () => Promise<Array<InspirationCase & { installedChannelId?: string }>>;
            getPreview: (caseId: string, assetPath: string) => Promise<InspirationPreviewContent>;
            openPreviewExternal: (caseId: string, assetPath: string) => Promise<void>;
            /** 启动（或复用）web 预览服务，返回内嵌页面地址 */
            startWebPreview: (caseId: string, entryIndex: number) => Promise<{ url: string }>;
            /** 预览期间定期调用；主进程长时间收不到心跳即回收预览进程 */
            heartbeatWebPreview: (caseId: string, entryIndex: number) => Promise<void>;
            /** 执行 command 预览条目（用户点击「打开」后才触发） */
            runPreviewCommand: (caseId: string, entryIndex: number) => Promise<void>;
            /** 记录打开案例详情的时间戳（仅社区安装的案例有记录） */
            markCaseViewed: (caseId: string) => Promise<void>;
            listTargets: () => Promise<Array<{ taskId: string; title: string }>>;
            prepare: (request: InspirationLaunchRequest) => Promise<PreparedInspirationDraft>;
            getCommunityCatalog: (channelId?: string) => Promise<InspirationCommunityCaseCard[]>;
            refreshCommunityCatalog: (channelId?: string) => Promise<InspirationCommunityCaseCard[]>;
            downloadCase: (entry: InspirationCommunityCaseCard, channelId?: string) => Promise<void>;
            deleteCase: (caseId: string) => Promise<void>;
            listCommunityDownloads: () => Promise<CommunityDownloadState[]>;
            onDownloadsChanged: (listener: (states: CommunityDownloadState[]) => void) => () => void;
        };
    }
}

export {};
