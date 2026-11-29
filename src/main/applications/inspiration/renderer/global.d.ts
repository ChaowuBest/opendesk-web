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

import type { InspirationCase, InspirationCommunityCaseEntry } from '../common.js';
import type { CommunityDownloadState } from '../community.js';
import type { InspirationLaunchRequest, PreparedInspirationDraft } from '../contracts.js';

declare global {
    interface Window {
        inspirationAPI: {
            /** 社区安装的案例带 installedChannelId（安装来源渠道），渠道页签据此过滤展示 */
            listCases: () => Promise<Array<InspirationCase & { installedChannelId?: string }>>;
            getPreview: (
                caseId: string,
                assetPath: string
            ) => Promise<{ type: string; content: string } | { type: 'html-live'; url: string }>;
            openPreviewExternal: (caseId: string, assetPath: string) => Promise<void>;
            listTargets: () => Promise<Array<{ taskId: string; title: string }>>;
            prepare: (request: InspirationLaunchRequest) => Promise<PreparedInspirationDraft>;
            getCommunityCatalog: (channelId?: string) => Promise<InspirationCommunityCaseEntry[]>;
            refreshCommunityCatalog: (channelId?: string) => Promise<InspirationCommunityCaseEntry[]>;
            downloadCase: (entry: InspirationCommunityCaseEntry, channelId?: string) => Promise<void>;
            deleteCase: (caseId: string) => Promise<void>;
            listCommunityDownloads: () => Promise<CommunityDownloadState[]>;
            onDownloadsChanged: (listener: (states: CommunityDownloadState[]) => void) => () => void;
        };
    }
}

export {};
