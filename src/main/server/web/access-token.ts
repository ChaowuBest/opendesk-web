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
 * Web 服务的访问令牌（OPENDESK_WEB_TOKEN / --token）。
 *
 * 浏览器的 WebSocket 无法自定义请求头，因此令牌放在 HttpOnly Cookie 里：
 * 首次以 `/?token=<令牌>` 访问时写入 Cookie 并跳转到去掉令牌的地址，之后的页面、静态资源、
 * 上传接口和 WebSocket 升级都凭 Cookie 认证。脚本和反向代理也可以用 `Authorization: Bearer <令牌>`。
 * 存活探针 HEALTH_PATH 始终免认证。
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import type { MiddlewareHandler } from 'hono';

export const ACCESS_TOKEN_COOKIE = 'opendesk_web_token';
export const ACCESS_TOKEN_QUERY = 'token';
export const HEALTH_PATH = '/__opendesk/health';

const LOGIN_PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>OpenDesk</title>
<style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif;background:#f6f6f7}
form{display:flex;gap:8px;align-items:center;padding:24px;border-radius:12px;background:#fff;box-shadow:0 2px 12px rgba(0,0,0,.08)}
input{padding:8px 10px;border:1px solid #ccc;border-radius:8px;min-width:240px}button{padding:8px 14px;border:0;border-radius:8px;background:#e5484d;color:#fff;cursor:pointer}</style>
</head><body><form method="get" action="/"><strong>OpenDesk</strong><input name="${ACCESS_TOKEN_QUERY}" type="password" placeholder="Access token" autofocus><button type="submit">Sign in</button></form></body></html>`;

function digest(value: string): Buffer {
    return createHash('sha256').update(value, 'utf8').digest();
}

/** 定长摘要比较，避免按字符提前返回泄露令牌长度或前缀 */
export function tokenMatches(candidate: string | undefined | null, expected: string): boolean {
    if (!candidate || !expected) return false;
    return timingSafeEqual(digest(candidate), digest(expected));
}

export function parseCookies(header: string | undefined): Record<string, string> {
    const cookies: Record<string, string> = {};
    if (!header) return cookies;
    for (const part of header.split(';')) {
        const index = part.indexOf('=');
        const name = index > 0 ? part.slice(0, index).trim() : '';
        if (!name) continue;
        const value = part.slice(index + 1).trim();
        try {
            cookies[name] = decodeURIComponent(value);
        } catch {
            cookies[name] = value;
        }
    }
    return cookies;
}

function bearerToken(authorization: string | undefined): string | undefined {
    const match = /^Bearer\s+(.+)$/i.exec(authorization?.trim() ?? '');
    return match?.[1]?.trim();
}

/** Cookie 或 Bearer 头携带了正确令牌 */
export function isAuthorizedByHeaders(
    headers: Pick<IncomingHttpHeaders, 'cookie' | 'authorization'>,
    token: string
): boolean {
    return (
        tokenMatches(parseCookies(headers.cookie)[ACCESS_TOKEN_COOKIE], token) ||
        tokenMatches(bearerToken(headers.authorization), token)
    );
}

/** WebSocket 升级请求：Cookie、Bearer，或地址里的 ?token=（非浏览器客户端） */
export function isUpgradeAuthorized(
    req: { url?: string; headers: Pick<IncomingHttpHeaders, 'cookie' | 'authorization'> },
    token: string
): boolean {
    if (isAuthorizedByHeaders(req.headers, token)) return true;
    try {
        return tokenMatches(new URL(req.url ?? '/', 'http://localhost').searchParams.get(ACCESS_TOKEN_QUERY), token);
    } catch {
        return false;
    }
}

function isHttpsRequest(url: URL, forwardedProto: string | undefined): boolean {
    if (url.protocol === 'https:') return true;
    return forwardedProto?.split(',')[0]?.trim().toLowerCase() === 'https';
}

/** HTTP 访问控制中间件：须注册在所有页面、静态资源和接口路由之前 */
export function createAccessTokenMiddleware(token: string): MiddlewareHandler {
    return async (c, next) => {
        if (c.req.path === HEALTH_PATH) return next();

        const url = new URL(c.req.url);
        const queryToken = url.searchParams.get(ACCESS_TOKEN_QUERY);
        if (queryToken !== null && tokenMatches(queryToken, token)) {
            // 首次带 ?token= 访问：写 Cookie 后跳转到去掉令牌的地址，避免令牌留在地址栏和历史记录里
            url.searchParams.delete(ACCESS_TOKEN_QUERY);
            const secure = isHttpsRequest(url, c.req.header('x-forwarded-proto')) ? '; Secure' : '';
            c.header(
                'Set-Cookie',
                `${ACCESS_TOKEN_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${secure}`
            );
            return c.redirect(`${url.pathname}${url.search}`, 302);
        }

        const authorized = isAuthorizedByHeaders(
            { cookie: c.req.header('cookie'), authorization: c.req.header('authorization') },
            token
        );
        if (authorized) return next();

        const method = c.req.method.toUpperCase();
        if ((method === 'GET' || method === 'HEAD') && (c.req.header('accept') ?? '').includes('text/html')) {
            c.header('Cache-Control', 'no-store');
            return c.html(LOGIN_PAGE, 401);
        }
        return c.json({ status: 'error', message: 'Unauthorized' }, 401);
    };
}
