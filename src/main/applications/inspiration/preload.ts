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

import type { CommunityDownloadState } from './community.js';

interface InspirationPreloadBridgeOptions {
    expose: (apiKey: string, api: unknown) => boolean | void;
    invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
    /** 订阅主进程推送：宿主负责剥离 IPC event，回调只收业务 payload，返回取消订阅函数 */
    on: (channel: string, listener: (payload: unknown) => void) => () => void;
}

/** Expose the inspiration bridge without coupling the application module to Electron globals. */
export function exposeInspirationAPI({ expose, invoke, on }: InspirationPreloadBridgeOptions): void {
    const callInspiration = async (method: string, ...args: unknown[]) => {
        const result = (await invoke(`inspiration:${method}`, ...args)) as {
            status: string;
            code?: string;
            data?: unknown;
        };
        if (result.status !== 'ok') {
            const error = new Error(result.code || 'prepareFailed') as Error & { code?: string };
            error.code = result.code || 'prepareFailed';
            throw error;
        }
        return result.data;
    };

    expose('inspirationAPI', {
        listCases: () => callInspiration('listCases'),
        getPreview: (caseId: string, assetPath: string) => callInspiration('getPreview', caseId, assetPath),
        openPreviewExternal: (caseId: string, assetPath: string) =>
            callInspiration('openPreviewExternal', caseId, assetPath),
        startWebPreview: (caseId: string, entryIndex: number) =>
            callInspiration('startWebPreview', caseId, entryIndex) as Promise<{ url: string }>,
        heartbeatWebPreview: (caseId: string, entryIndex: number) =>
            callInspiration('heartbeatWebPreview', caseId, entryIndex),
        runPreviewCommand: (caseId: string, entryIndex: number) =>
            callInspiration('runPreviewCommand', caseId, entryIndex),
        markCaseViewed: (caseId: string) => callInspiration('markCaseViewed', caseId),
        listTargets: () => callInspiration('listTargets'),
        prepare: (request: unknown) => callInspiration('prepare', request),
        getCommunityCatalog: (channelId?: string) => callInspiration('getCommunityCatalog', channelId),
        refreshCommunityCatalog: (channelId?: string) => callInspiration('refreshCommunityCatalog', channelId),
        downloadCase: (entry: unknown, channelId?: string) => callInspiration('downloadCase', entry, channelId),
        deleteCase: (caseId: string) => callInspiration('deleteCase', caseId),
        listCommunityDownloads: () => callInspiration('listCommunityDownloads'),
        onDownloadsChanged: (listener: (states: CommunityDownloadState[]) => void) =>
            on('inspiration:downloadsChanged', (payload) => listener(payload as CommunityDownloadState[]))
    });
}
