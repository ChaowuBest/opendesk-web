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
 * 判断一个界面请求是否应该被注入 AgentGate/AgentMoss 的 Bearer token。
 *
 * 只按端口判断会把 token 注入到 defaultSession 里所有内容（包括第三方 iframe /
 * webview）。这里再按「发起请求的 frame」收紧：
 *   - 顶层应用窗口（renderer 自己的 fetch、看板 HTML 拉取）；
 *   - 两个内部 iframe：AgentGate 看板 / AgentMoss 策略控制台。
 *
 * 外部 https iframe、sandbox iframe、defaultSession 里的第三方 webview 都不在
 * 白名单内。dashboard/console 的内部 iframe 不依赖 initiator origin（打包后
 * file:// 的 origin 是 "null"，无法用来区分可信与不可信内容），而是直接比对
 * frame URL 的 loopback 端口和路径。
 */

export interface AuthInjectionRequest {
    /** 目标请求 URL */
    url: string;
    /** 发起请求的 frame URL；frame 已销毁时为 null */
    frameUrl: string | null;
    /** 是否为顶层 frame */
    frameIsTopLevel: boolean;
    /** Electron WebContents.getType()；window / webview / browserView 等 */
    webContentsType: string | null;
    gatePort: number;
    mossPort: number;
}

function parseUrl(raw: string): URL | null {
    try {
        return new URL(raw);
    } catch {
        return null;
    }
}

function portOf(url: URL): number {
    if (url.port) return Number(url.port);
    return url.protocol === 'http:' ? 80 : url.protocol === 'https:' ? 443 : 0;
}

function isLoopbackHost(hostname: string): boolean {
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1';
}

export function shouldInjectAuthHeader(request: AuthInjectionRequest): boolean {
    const target = parseUrl(request.url);
    if (!target || !isLoopbackHost(target.hostname)) return false;

    const targetPort = portOf(target);
    const isGate = targetPort > 0 && targetPort === request.gatePort;
    const isMoss = targetPort > 0 && targetPort === request.mossPort;
    if (!isGate && !isMoss) return false;

    // 应用自己的顶层窗口：renderer 的 fetch、看板 HTML 拉取、状态轮询。
    // 第三方 webview 的顶层 frame 虽然 parent 为 null，但 getType() 是 webview，
    // 不会进入这个分支。
    if (request.frameIsTopLevel && request.webContentsType === 'window') return true;

    // 内部 iframe：只允许它们自己的页面发起的请求。这里不信任 Origin（file://
    // 和 sandbox iframe 都是 "null"），直接看 frame URL 的端口 + 路径。
    if (!request.frameUrl) return false;
    const frame = parseUrl(request.frameUrl);
    if (!frame) return false;
    // OpenDesk 内部应用壳 iframe（`application.html?applicationBundleName=agentgate`）：
    // 安全中心/侧边栏应用都通过它加载 AgentGate/AgentMoss 界面。dev 下是
    // http://localhost:5173/application.html，打包后是 file://.../application.html。
    // 它的 fetch 既不是顶层 window，frame URL 也不以 /dashboard、/console 开头，
    // 必须单独放行（2026-12 回归：收紧 token 分发时漏掉，实时状态全部 401）。
    if (frame.pathname === '/application.html' || frame.pathname.endsWith('/application.html')) {
        return frame.protocol === 'file:' || isLoopbackHost(frame.hostname);
    }
    if (!isLoopbackHost(frame.hostname)) return false;
    if (portOf(frame) !== targetPort) return false;
    if (isGate && frame.pathname.startsWith('/dashboard')) return true;
    if (isMoss && frame.pathname.startsWith('/console')) return true;
    return false;
}
