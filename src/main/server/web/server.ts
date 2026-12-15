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

import { createAdaptorServer } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import fs from 'node:fs/promises';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { ServerChannel } from '../../../utils/channel.js';
import { WebServerChannel } from '../../../utils/web-channel.js';
import { HEALTH_PATH, createAccessTokenMiddleware, isUpgradeAuthorized } from './access-token.js';
import { injectSecureContextPolyfill } from './secure-context.js';

export type WebUpgradeAuthenticator = (req: IncomingMessage) => boolean | Promise<boolean>;

export interface WebServerOptions {
    hostname?: string;
    port?: number;
    wsPath?: string;
    corsOrigins?: string[];
    authenticateUpgrade?: WebUpgradeAuthenticator;
    /**
     * 访问令牌：设置后页面、静态资源、接口与 WebSocket 都需要认证（见 access-token.ts）。
     * 与 authenticateUpgrade 同时设置时，WebSocket 升级须两者都通过。
     */
    accessToken?: string;
    pages?: Record<string, string> | Map<string, string>;
    staticDir?: string;
}

export interface WebServer {
    readonly hostname: string;
    readonly port: number;
    readonly url: URL;
    readonly wsUrl: URL;
    readonly app: Hono;
    readonly wss: WebSocketServer;
    readonly channel: ServerChannel;
    readonly pages: Map<string, string>;

    start(): Promise<void>;
    stop(): Promise<void>;
}

const DEFAULT_HOSTNAME = '127.0.0.1';
const DEFAULT_PORT = 3000;
const DEFAULT_WS_PATH = '/channel';

function validatePort(port: number): number {
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new RangeError(`WebServer port must be an integer between 0 and 65535, received: ${port}`);
    }
    return port;
}

function normalizeRoutePath(rawPath: string): string {
    const trimmed = rawPath.trim();
    if (trimmed.length === 0) return '/';
    const withLeadingSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
    if (withLeadingSlash.length > 1 && withLeadingSlash.endsWith('/')) {
        return withLeadingSlash.replace(/\/+$/, '') || '/';
    }
    return withLeadingSlash;
}

class WebPageMap extends Map<string, string> {
    override set(route: string, filePath: string): this {
        const trimmed = filePath.trim();
        if (!trimmed) {
            throw new Error(`Page file path for route "${route}" must not be empty`);
        }
        return super.set(normalizeRoutePath(route), path.resolve(trimmed));
    }

    override get(route: string): string | undefined {
        return super.get(normalizeRoutePath(route));
    }

    override has(route: string): boolean {
        return super.has(normalizeRoutePath(route));
    }

    override delete(route: string): boolean {
        return super.delete(normalizeRoutePath(route));
    }
}

function formatHostForUrl(hostname: string): string {
    return hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname;
}

export function isOriginAllowedForRequest(
    originHeader: string | undefined,
    requestHost: string | undefined,
    corsOrigins: readonly string[] = []
): boolean {
    if (originHeader === undefined) return true;
    if (corsOrigins.includes('*')) return true;
    if (!originHeader || originHeader === 'null') return false;
    let parsedOrigin: URL;
    try {
        parsedOrigin = new URL(originHeader);
    } catch {
        return false;
    }
    if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
        return false;
    }
    if (requestHost && parsedOrigin.host.toLowerCase() === requestHost.trim().toLowerCase()) {
        return true;
    }
    if (corsOrigins.length > 0) {
        return corsOrigins.includes(originHeader);
    }
    return false;
}

function injectWsPathMeta(html: string, wsPath: string): string {
    const escaped = wsPath.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    const metaTag = `<meta name="opendesk-ws-path" content="${escaped}">`;
    const headCloseMatch = /<\/head>/i.exec(html);
    if (headCloseMatch) {
        return `${html.slice(0, headCloseMatch.index)}${metaTag}${html.slice(headCloseMatch.index)}`;
    }
    // 没有 </head> 时插在 <html> / <body> / doctype 之后：doctype 必须保持文档首个 token，
    // 否则文档会退化到怪异模式（渲染布局完全变样）。
    const anchor = /<html\b[^>]*>/i.exec(html) ?? /<body\b[^>]*>/i.exec(html) ?? /^\s*<!doctype[^>]*>/i.exec(html);
    if (!anchor) {
        return `${metaTag}${html}`;
    }
    const insertAt = anchor.index + anchor[0].length;
    return `${html.slice(0, insertAt)}${metaTag}${html.slice(insertAt)}`;
}

function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
    if (socket.writable) {
        socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    }
    socket.destroy();
}

export function createWebServer(options: WebServerOptions = {}): WebServer {
    const hostname = options.hostname?.trim() || DEFAULT_HOSTNAME;
    const configuredPort = validatePort(options.port ?? DEFAULT_PORT);
    const wsPath = normalizeRoutePath(options.wsPath ?? DEFAULT_WS_PATH);
    const corsOrigins = (options.corsOrigins ?? []).map((origin) => origin.trim()).filter(Boolean);
    const pages = new WebPageMap();
    if (options.pages) {
        const entries = options.pages instanceof Map ? options.pages.entries() : Object.entries(options.pages);
        for (const [route, filePath] of entries) {
            if (filePath.trim().length > 0) {
                pages.set(route, filePath);
            }
        }
    }

    const accessToken = options.accessToken?.trim() || undefined;

    const app = new Hono();
    app.onError((err, c) => {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[web-server] request error: ${c.req.method} ${c.req.path} - ${message}`);
        return c.json({ error: message }, 500);
    });

    // 存活探针免认证；访问控制须先于其余所有中间件与路由（含之后注册的上传接口）
    app.get(HEALTH_PATH, (c) => c.json({ status: 'ok' }));
    if (accessToken) {
        app.use('*', createAccessTokenMiddleware(accessToken));
    }

    const isOriginAllowed = (originHeader: string | undefined, requestHost: string | undefined): boolean => {
        const fallbackHost = `${formatHostForUrl(hostname)}:${boundPort ?? configuredPort}`;
        return isOriginAllowedForRequest(originHeader, requestHost?.trim() || fallbackHost, corsOrigins);
    };

    const UNSAFE_HTTP_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
    app.use('*', async (c, next) => {
        if (UNSAFE_HTTP_METHODS.has(c.req.method.toUpperCase())) {
            const origin = c.req.header('origin');
            if (!isOriginAllowed(origin, c.req.header('host'))) {
                return c.json({ status: 'error', message: 'Forbidden origin' }, 403);
            }
        }
        return next();
    });

    if (corsOrigins.length > 0) {
        app.use(
            '*',
            cors({
                origin: corsOrigins,
                allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
                allowHeaders: ['Content-Type', 'Authorization'],
                credentials: !corsOrigins.includes('*')
            })
        );
    }

    app.use('*', async (c, next) => {
        if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
            return next();
        }
        const routePath = normalizeRoutePath(c.req.path);
        const filePath = pages.get(routePath) ?? (routePath === '/index.html' ? pages.get('/') : undefined);
        if (!filePath) {
            return next();
        }
        try {
            const html = await fs.readFile(filePath, 'utf8');
            // 注入的 meta 决定 renderer 能否建立 Web bridge：沿用缓存里的旧 HTML 会让整页失去全部 API。
            c.header('Cache-Control', 'no-store');
            return c.html(injectSecureContextPolyfill(injectWsPathMeta(html, wsPath)));
        } catch (error) {
            if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
                return c.text('Not Found', 404);
            }
            throw error;
        }
    });

    const staticDir = options.staticDir?.trim();
    if (staticDir) {
        const resolvedStaticDir = path.resolve(staticDir);
        // 未登记为 pages 的静态 HTML（编辑器等 iframe 页面）同样要先注入安全上下文补丁
        app.use('*', async (c, next) => {
            if ((c.req.method !== 'GET' && c.req.method !== 'HEAD') || !c.req.path.toLowerCase().endsWith('.html')) {
                return next();
            }
            let filePath: string;
            try {
                filePath = path.resolve(resolvedStaticDir, `.${decodeURIComponent(c.req.path)}`);
            } catch {
                return next();
            }
            if (!filePath.startsWith(resolvedStaticDir + path.sep)) {
                return next();
            }
            let html: string;
            try {
                html = await fs.readFile(filePath, 'utf8');
            } catch {
                return next();
            }
            c.header('Cache-Control', 'no-store');
            return c.html(injectSecureContextPolyfill(html));
        });
        app.use('*', serveStatic({ root: resolvedStaticDir }));
    }

    const httpServer = createAdaptorServer({ fetch: app.fetch }) as HttpServer;
    const wss = new WebSocketServer({ noServer: true });
    const channel = new WebServerChannel(wss);

    let boundPort: number | undefined;
    let startPromise: Promise<void> | undefined;
    let stopPromise: Promise<void> | undefined;
    let stopping = false;
    let stopped = false;

    const assertMutable = () => {
        if (stopping || stopped) {
            throw new Error('WebServer has already been stopped');
        }
    };

    const handleUpgrade = async (req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> => {
        if (stopping || stopped) {
            rejectUpgrade(socket, 503, 'Service Unavailable');
            return;
        }

        let pathname: string;
        try {
            pathname = normalizeRoutePath(new URL(req.url ?? '/', 'http://localhost').pathname);
        } catch {
            rejectUpgrade(socket, 400, 'Bad Request');
            return;
        }

        if (pathname !== wsPath) {
            rejectUpgrade(socket, 404, 'Not Found');
            return;
        }

        if (!isOriginAllowed(req.headers.origin, req.headers.host)) {
            rejectUpgrade(socket, 403, 'Forbidden');
            return;
        }

        if (accessToken && !isUpgradeAuthorized(req, accessToken)) {
            rejectUpgrade(socket, 401, 'Unauthorized');
            return;
        }

        if (options.authenticateUpgrade) {
            let authorized = false;
            try {
                authorized = Boolean(await options.authenticateUpgrade(req));
            } catch {
                authorized = false;
            }
            if (!authorized) {
                rejectUpgrade(socket, 401, 'Unauthorized');
                return;
            }
        }

        if (stopping || stopped) {
            rejectUpgrade(socket, 503, 'Service Unavailable');
            return;
        }

        wss.handleUpgrade(req, socket, head, (ws) => {
            wss.emit('connection', ws, req);
        });
    };

    const upgradeListener = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
        void handleUpgrade(req, socket, head);
    };

    httpServer.on('upgrade', upgradeListener);

    const server: WebServer = {
        get hostname() {
            return hostname;
        },
        get port() {
            return boundPort ?? configuredPort;
        },
        get url() {
            return new URL(`http://${formatHostForUrl(hostname)}:${boundPort ?? configuredPort}`);
        },
        get wsUrl() {
            return new URL(`ws://${formatHostForUrl(hostname)}:${boundPort ?? configuredPort}${wsPath}`);
        },
        app,
        wss,
        channel,
        pages,

        start(): Promise<void> {
            assertMutable();
            if (startPromise) return startPromise;

            startPromise = new Promise<void>((resolve, reject) => {
                const onListening = () => {
                    httpServer.removeListener('error', onError);
                    const address = httpServer.address();
                    if (address && typeof address !== 'string') {
                        boundPort = (address as AddressInfo).port;
                    }
                    resolve();
                };

                const onError = (err: Error) => {
                    httpServer.removeListener('listening', onListening);
                    startPromise = undefined;
                    reject(err);
                };

                httpServer.once('listening', onListening);
                httpServer.once('error', onError);
                httpServer.listen(configuredPort, hostname);
            });

            return startPromise;
        },

        stop(): Promise<void> {
            if (stopPromise) return stopPromise;
            stopping = true;

            stopPromise = (async () => {
                try {
                    channel.dispose();
                } catch (error) {
                    console.error('[web-server] channel dispose failed during stop', error);
                }

                for (const client of wss.clients) {
                    try {
                        client.terminate();
                    } catch {
                        // best-effort socket termination
                    }
                }

                await new Promise<void>((resolve) => {
                    wss.close(() => resolve());
                });

                httpServer.removeListener('upgrade', upgradeListener);

                if (httpServer.listening) {
                    httpServer.closeAllConnections?.();
                    await new Promise<void>((resolve) => {
                        httpServer.close(() => resolve());
                    });
                }

                stopped = true;
            })();

            return stopPromise;
        }
    };

    return server;
}
