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

export interface RendererBridgeEnv {
    platform: string;
    isWeb: boolean;
    isMac: boolean;
    isWindows: boolean;
    isLinux: boolean;
    isOpenHarmony: boolean;
    initialZoomFactor: number;
    homePath: string;
    harmonyRuntime: null;
}

export type WebUnsupportedFeatureKey =
    | 'openPath'
    | 'showItemInFolder'
    | 'openWorkspaceDirectory'
    | 'openTrash'
    | 'trashItem'
    | 'openDevTools'
    | 'openConfigDirectory'
    | 'displayScale'
    | 'fullscreen'
    | 'quitApp'
    | 'builtinTerminal'
    | 'account'
    | 'update'
    | 'generic';

export interface RendererBridgePlatformDeps {
    openWindow?: (url: string, target?: string, features?: string) => unknown;
    pickFiles?: (options?: { multiple?: boolean; accept?: string }) => Promise<File[]>;
    uploadFiles?: (
        files: File[],
        options?: { mode?: 'files' | 'chat-attachments'; uploadUrl?: string }
    ) => Promise<{
        filePaths: string[];
        images: Array<{ name: string; dataUrl: string }>;
        failedImageNames: string[];
    }>;
    downloadFile?: (filename: string, content: string | Blob, mimeType?: string) => void;
    pickDirectory?: (defaultPath?: string) => Promise<string | null>;
    clipboard?: {
        readText: () => Promise<string>;
        writeText: (text: string) => Promise<void>;
    };
    now?: () => number;
    showFallbackToast?: (title: string, message: string) => void;
}

export interface ChannelEnvelope<T = unknown> {
    status: string;
    data?: T;
    message?: string;
    code?: string;
    sideEffectFailures?: unknown[];
}
