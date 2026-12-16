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

import type { ClientChannel } from '../../utils/channel.js';
import { WebClientChannel } from '../../utils/web-channel.js';
import { createRendererBridge } from '../bridge/create-renderer-bridge.js';
import type { RendererBridgeEnv } from '../bridge/types.js';

export interface InstallWebBridgeOptions {
    wsUrl?: string | URL;
    channel?: ClientChannel;
}

const DEFAULT_WEB_ENV: RendererBridgeEnv = {
    platform: 'web',
    isWeb: true,
    isMac: false,
    isWindows: false,
    isLinux: false,
    isOpenHarmony: false,
    initialZoomFactor: 1,
    homePath: '',
    harmonyRuntime: null
};

function normalizeWsPath(rawPath?: string | null): string {
    const trimmed = rawPath?.trim() || '';
    if (!trimmed) return '/channel';
    return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function getWebChannelPath(): string | null | undefined {
    return globalThis.document?.querySelector?.('meta[name="opendesk-ws-path"]')?.getAttribute('content');
}

/** Electron preload 给所有 frame 打的宿主标记（含 application.html 应用 iframe）。 */
const ELECTRON_HOST_KIND = 'electron';

function isElectronHost(): boolean {
    const win = globalThis.window as unknown as Record<string, unknown> | undefined;
    if (win?.__opendeskHostKind === ELECTRON_HOST_KIND) return true;
    // 兜底：旧版 preload 产物还没有打标记
    return globalThis.navigator?.userAgent?.includes('Electron') === true;
}

export function resolveWebChannelUrl(locationLike?: Pick<Location, 'protocol' | 'host'>, wsPath?: string): string {
    const resolvedPath = normalizeWsPath(wsPath ?? getWebChannelPath());
    const loc = locationLike ?? globalThis.window?.location;
    if (!loc) {
        return `ws://127.0.0.1:3000${resolvedPath}`;
    }
    const wsProtocol = loc.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProtocol}//${loc.host}${resolvedPath}`;
}

export function installWebBridge(options: InstallWebBridgeOptions = {}): boolean {
    const win = globalThis.window as unknown as Record<string, unknown> | undefined;
    if (!win || win.systemInfo !== undefined) {
        return false;
    }

    // meta 由 web server 的 pages 路由注入，是「当前页面由 web 模式托管」的凭据。
    // Electron 的 application.html 帧同样没有 systemInfo，靠 host kind 标记排除掉，
    // 避免它去连一个并不存在的本地 WebSocket。
    const wsPath = getWebChannelPath();
    if (!wsPath) {
        if (!isElectronHost()) {
            console.warn(
                '[web-preload] 页面缺少 <meta name="opendesk-ws-path">，未安装 Web bridge；' +
                    'Web 页面出现该日志说明 HTML 未经 web server 的 pages 路由下发'
            );
        }
        return false;
    }

    if (globalThis.document?.documentElement) {
        globalThis.document.documentElement.dataset.platform = 'web';
    }

    const channel = options.channel ?? new WebClientChannel(options.wsUrl ?? resolveWebChannelUrl(undefined, wsPath));
    win.__opendeskWebChannel = channel;

    const bridge = createRendererBridge(channel, DEFAULT_WEB_ENV);
    for (const [key, value] of Object.entries(bridge)) {
        if (win[key] === undefined) {
            win[key] = value;
        }
    }

    const doc = globalThis.document;
    if (doc?.documentElement?.setAttribute) {
        doc.documentElement.setAttribute('data-od-lp-edit-menu', '1');
    }

    const clipboard = bridge.childFrameClipboard as
        { readText: () => Promise<string>; writeText: (text: string) => Promise<void> } | undefined;
    if (clipboard && typeof globalThis.window?.addEventListener === 'function') {
        globalThis.window.addEventListener('od-clipboard-write', (event: Event) => {
            const text = (event as CustomEvent<{ text?: unknown }>).detail?.text;
            if (typeof text !== 'string' || !text) return;
            void clipboard.writeText(text).catch(() => {});
        });
        globalThis.window.addEventListener('od-clipboard-read', (event: Event) => {
            const requestId = (event as CustomEvent<{ requestId?: unknown }>).detail?.requestId;
            if (typeof requestId !== 'number') return;
            void clipboard
                .readText()
                .then((text) => {
                    globalThis.window?.dispatchEvent?.(
                        new CustomEvent('od-clipboard-read-result', { detail: { requestId, text } })
                    );
                })
                .catch(() => {
                    globalThis.window?.dispatchEvent?.(
                        new CustomEvent('od-clipboard-read-result', { detail: { requestId, text: '' } })
                    );
                });
        });
    }

    return true;
}

if (typeof globalThis.window !== 'undefined') {
    installWebBridge();
}
