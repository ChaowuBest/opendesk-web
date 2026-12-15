import { afterEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WebSocket as WsClient } from 'ws';
import { createWebServer, type WebServer } from '../../../main/server/web/server.js';
import { WebClientChannel } from '../../../utils/web-channel.js';

function connectWsExpectingStatus(url: URL, headers?: Record<string, string>): Promise<number> {
    return new Promise((resolve, reject) => {
        const ws = new WsClient(url, headers ? { headers } : undefined);
        ws.once('open', () => {
            ws.close();
            reject(new Error('Expected WebSocket upgrade to be rejected, but it succeeded'));
        });
        ws.once('unexpected-response', (_req, res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
        });
        ws.once('error', (error) => {
            reject(error);
        });
    });
}

/** HTML 响应会在最前面注入安全上下文补丁（见 secure-context.ts）；比较页面原文时先去掉它 */
function withoutPolyfill(html: string): string {
    return html.replace(/<script data-opendesk-secure-context>[\s\S]*?<\/script>/, '');
}

function waitFor<T>(condition: () => T | undefined, timeoutMs = 2000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve, reject) => {
        const poll = () => {
            const value = condition();
            if (value !== undefined) {
                resolve(value);
                return;
            }
            if (Date.now() >= deadline) {
                reject(new Error('Timed out waiting for condition'));
                return;
            }
            setTimeout(poll, 10);
        };
        poll();
    });
}

describe('createWebServer', () => {
    const activeServers: WebServer[] = [];
    const activeClients: WebClientChannel[] = [];

    afterEach(async () => {
        for (const client of activeClients.splice(0)) {
            try {
                client.dispose();
            } catch {
                // ignore cleanup failures
            }
        }
        for (const server of activeServers.splice(0)) {
            await server.stop();
        }
    });

    test('starts without pre-registered handlers and rejects unregistered invoke requests', async () => {
        const server = createWebServer({ port: 0 });
        activeServers.push(server);

        await server.start();
        expect(server.port).toBeGreaterThan(0);
        expect(server.url.href).toBe(`http://127.0.0.1:${server.port}/`);
        expect(server.wsUrl.href).toBe(`ws://127.0.0.1:${server.port}/channel`);

        const client = new WebClientChannel(server.wsUrl);
        activeClients.push(client);

        await expect(client.invoke('unregistered:ping')).rejects.toThrow(
            'No handler registered for "unregistered:ping"'
        );
    });

    test('supports dynamic channel handle, on, sendTo, broadcast, and disposes channel on stop', async () => {
        const server = createWebServer({ port: 0, wsPath: '/rpc/' });
        activeServers.push(server);

        let capturedSenderId = '';
        const receivedSends: unknown[][] = [];

        server.channel.handle('math:add', (_event, left, right) => Number(left) + Number(right));

        server.channel.on('client:hello', (event, name) => {
            capturedSenderId = event.senderId;
            receivedSends.push([event.senderId, name]);
        });

        await server.start();
        expect(server.wsUrl.pathname).toBe('/rpc');

        const client = new WebClientChannel(server.wsUrl);
        activeClients.push(client);

        const directEvents: unknown[][] = [];
        const broadcastEvents: unknown[][] = [];
        client.on('notice:direct', (_event, payload) => directEvents.push([payload]));
        client.on('notice:all', (_event, payload) => broadcastEvents.push([payload]));

        await expect(client.invoke<number>('math:add', 7, 5)).resolves.toBe(12);

        client.send('client:hello', 'browser-1');
        const senderId = await waitFor(() => (capturedSenderId ? capturedSenderId : undefined));
        expect(receivedSends).toEqual([[senderId, 'browser-1']]);

        server.channel.sendTo(senderId, 'notice:direct', { ok: true });
        server.channel.broadcast('notice:all', 'hello-everyone');

        await waitFor(() => (directEvents.length === 1 && broadcastEvents.length === 1 ? true : undefined));
        expect(directEvents).toEqual([[{ ok: true }]]);
        expect(broadcastEvents).toEqual([['hello-everyone']]);

        server.channel.removeHandler('math:add');
        await expect(client.invoke('math:add', 1, 2)).rejects.toThrow('No handler registered for "math:add"');

        client.dispose();
        await server.stop();
        await server.stop();
        expect(() => server.channel.handle('after:stop', () => {})).toThrow('Server channel has been disposed');
    });

    test('supports custom HTTP routes and CORS configuration', async () => {
        const server = createWebServer({
            port: 0,
            corsOrigins: ['https://app.example.test']
        });
        activeServers.push(server);

        server.app.get('/health', (c) => c.json({ status: 'ok' }));

        await server.start();

        const response = await fetch(new URL('/health', server.url), {
            headers: { Origin: 'https://app.example.test' }
        });
        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual({ status: 'ok' });
        expect(response.headers.get('access-control-allow-origin')).toBe('https://app.example.test');
    });

    test('serves multi-page map routes dynamically and returns 404 when mapped file is missing', async () => {
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-web-server-'));
        try {
            const indexPath = path.join(tempDir, 'web_index.html');
            const aboutPath = path.join(tempDir, 'about.html');
            const dynamicPath = path.join(tempDir, 'dynamic.html');
            const noHeadPath = path.join(tempDir, 'nohead.html');
            const indexHtml = '<!doctype html><html><head></head><body><h1>Pilot</h1></body></html>';
            const aboutHtml = '<!doctype html><html><head></head><body><h1>About</h1></body></html>';
            const dynamicHtml = '<!doctype html><html><head></head><body><h1>Dynamic</h1></body></html>';
            const noHeadHtml = '<!doctype html><html><body><h1>NoHead</h1></body></html>';
            const withChannelMeta = (html: string) =>
                html.replace('</head>', '<meta name="opendesk-ws-path" content="/channel"></head>');
            await fs.writeFile(indexPath, indexHtml, 'utf8');
            await fs.writeFile(aboutPath, aboutHtml, 'utf8');
            await fs.writeFile(dynamicPath, dynamicHtml, 'utf8');
            await fs.writeFile(noHeadPath, noHeadHtml, 'utf8');

            const server = createWebServer({
                port: 0,
                pages: {
                    '/': indexPath,
                    '/about': aboutPath,
                    '/nohead': noHeadPath,
                    '/missing': path.join(tempDir, 'missing.html')
                }
            });
            server.app.get('/api/ping', (c) => c.json({ ok: true }));
            activeServers.push(server);
            await server.start();

            const rootRes = await fetch(new URL('/', server.url));
            expect(rootRes.status).toBe(200);
            expect(rootRes.headers.get('content-type')).toContain('text/html');
            // 注入的 meta 决定 renderer 能否装上 Web bridge，页面不能被缓存
            expect(rootRes.headers.get('cache-control')).toBe('no-store');
            expect(withoutPolyfill(await rootRes.text())).toBe(withChannelMeta(indexHtml));

            const indexRes = await fetch(new URL('/index.html', server.url));
            expect(indexRes.status).toBe(200);
            expect(indexRes.headers.get('content-type')).toContain('text/html');
            expect(withoutPolyfill(await indexRes.text())).toBe(withChannelMeta(indexHtml));

            const aboutRes = await fetch(new URL('/about', server.url));
            expect(aboutRes.status).toBe(200);
            expect(withoutPolyfill(await aboutRes.text())).toBe(withChannelMeta(aboutHtml));

            // 没有 </head> 的页面：meta 插在 <html> 之后，doctype 必须仍是文档首个 token（否则怪异模式）
            const noHeadRes = await fetch(new URL('/nohead', server.url));
            expect(noHeadRes.status).toBe(200);
            expect(withoutPolyfill(await noHeadRes.text())).toBe(
                '<!doctype html><html><meta name="opendesk-ws-path" content="/channel"><body><h1>NoHead</h1></body></html>'
            );

            const missingRes = await fetch(new URL('/missing', server.url));
            expect(missingRes.status).toBe(404);

            // Unmapped routes fall through to custom Hono routes
            const apiRes = await fetch(new URL('/api/ping', server.url));
            expect(apiRes.status).toBe(200);
            await expect(apiRes.json()).resolves.toEqual({ ok: true });

            // Runtime page addition & deletion
            server.pages.set('/dynamic/', dynamicPath);
            const dynamicRes = await fetch(new URL('/dynamic', server.url));
            expect(dynamicRes.status).toBe(200);
            expect(withoutPolyfill(await dynamicRes.text())).toBe(withChannelMeta(dynamicHtml));

            server.pages.delete('/dynamic');
            const deletedRes = await fetch(new URL('/dynamic', server.url));
            expect(deletedRes.status).toBe(404);
        } finally {
            await fs.rm(tempDir, { recursive: true, force: true });
        }
    });

    test('serves staticDir assets with pages taking precedence and blocks path traversal', async () => {
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-web-static-'));
        try {
            const staticRoot = path.join(tempDir, 'dist');
            const assetsDir = path.join(staticRoot, 'assets');
            await fs.mkdir(assetsDir, { recursive: true });
            const overridePath = path.join(tempDir, 'override.html');
            await fs.writeFile(overridePath, '<!doctype html><html><body>Page Override</body></html>', 'utf8');
            await fs.writeFile(path.join(staticRoot, 'index.html'), '<html><body>Static Index</body></html>', 'utf8');
            await fs.writeFile(
                path.join(staticRoot, 'standalone.html'),
                '<!doctype html><html><body>Static Standalone</body></html>',
                'utf8'
            );
            await fs.writeFile(path.join(assetsDir, 'app.js'), 'console.log("ok");', 'utf8');
            await fs.writeFile(path.join(assetsDir, 'style.css'), 'body { color: #000; }', 'utf8');
            await fs.writeFile(path.join(tempDir, 'secret.txt'), 'secret-outside-root', 'utf8');

            const server = createWebServer({
                port: 0,
                staticDir: staticRoot,
                pages: { '/': overridePath }
            });
            activeServers.push(server);
            await server.start();

            const rootRes = await fetch(new URL('/', server.url));
            expect(rootRes.status).toBe(200);
            await expect(rootRes.text()).resolves.toContain('Page Override');

            const jsRes = await fetch(new URL('/assets/app.js', server.url));
            expect(jsRes.status).toBe(200);
            expect(jsRes.headers.get('content-type')).toContain('javascript');
            await expect(jsRes.text()).resolves.toBe('console.log("ok");');

            const cssRes = await fetch(new URL('/assets/style.css', server.url));
            expect(cssRes.status).toBe(200);
            expect(cssRes.headers.get('content-type')).toContain('text/css');

            // 契约：未登记为 pages 路由的 HTML 不带 opendesk-ws-path meta（只注入安全上下文补丁），
            // 因而也装不上 Web bridge。新增页面若需要 API，必须登记到 STATIC_PAGE_ENTRIES。
            const standaloneRes = await fetch(new URL('/standalone.html', server.url));
            expect(standaloneRes.status).toBe(200);
            expect(withoutPolyfill(await standaloneRes.text())).toBe(
                '<!doctype html><html><body>Static Standalone</body></html>'
            );

            const traversalRes = await fetch(`${server.url.origin}/../secret.txt`);
            expect(traversalRes.status).toBe(404);
        } finally {
            await fs.rm(tempDir, { recursive: true, force: true });
        }
    });

    test('enforces wsPath, CORS origin check, and authenticateUpgrade on WebSocket handshake', async () => {
        const authenticateUpgrade = jest.fn((req) => req.headers['x-auth'] === 'secret');
        const server = createWebServer({
            port: 0,
            wsPath: '/channel',
            corsOrigins: ['https://allowed.example.test'],
            authenticateUpgrade
        });
        activeServers.push(server);
        await server.start();

        const wrongPathUrl = new URL('/other', server.wsUrl);
        await expect(connectWsExpectingStatus(wrongPathUrl)).resolves.toBe(404);

        await expect(
            connectWsExpectingStatus(server.wsUrl, {
                Origin: 'https://evil.example.test',
                'x-auth': 'secret'
            })
        ).resolves.toBe(403);

        await expect(
            connectWsExpectingStatus(server.wsUrl, {
                Origin: 'https://allowed.example.test',
                'x-auth': 'wrong'
            })
        ).resolves.toBe(401);

        const authorizedWs = await new Promise<WsClient>((resolve, reject) => {
            const ws = new WsClient(server.wsUrl, {
                headers: {
                    Origin: 'https://allowed.example.test',
                    'x-auth': 'secret'
                }
            });
            ws.once('open', () => resolve(ws));
            ws.once('error', reject);
        });
        authorizedWs.close();
        expect(authenticateUpgrade).toHaveBeenCalledTimes(2);
    });

    test('validates port bounds eagerly', () => {
        expect(() => createWebServer({ port: -1 })).toThrow(RangeError);
        expect(() => createWebServer({ port: 65536 })).toThrow(RangeError);
        expect(() => createWebServer({ port: 1.5 })).toThrow(RangeError);
    });

    test('rejects cross-origin WebSocket upgrades and unsafe HTTP requests by default (same-origin enforcement)', async () => {
        const server = createWebServer({ port: 0 });
        server.app.post('/api/mutate', (c) => c.json({ ok: true }));
        activeServers.push(server);
        await server.start();

        // Cross-origin and null-origin WS handshakes must be rejected with 403
        await expect(
            connectWsExpectingStatus(server.wsUrl, {
                Origin: 'https://evil.example.test'
            })
        ).resolves.toBe(403);

        await expect(
            connectWsExpectingStatus(server.wsUrl, {
                Origin: 'null'
            })
        ).resolves.toBe(403);

        // Same-origin WS handshake is allowed
        const sameOriginWs = await new Promise<WsClient>((resolve, reject) => {
            const ws = new WsClient(server.wsUrl, {
                headers: {
                    Origin: server.url.origin
                }
            });
            ws.once('open', () => resolve(ws));
            ws.once('error', reject);
        });
        sameOriginWs.close();

        // Cross-origin POST request is rejected with 403, while same-origin POST succeeds
        const crossOriginPost = await fetch(new URL('/api/mutate', server.url), {
            method: 'POST',
            headers: { Origin: 'https://evil.example.test' }
        });
        expect(crossOriginPost.status).toBe(403);

        const sameOriginPost = await fetch(new URL('/api/mutate', server.url), {
            method: 'POST',
            headers: { Origin: server.url.origin }
        });
        expect(sameOriginPost.status).toBe(200);
        await expect(sameOriginPost.json()).resolves.toEqual({ ok: true });
    });

    test('allows same-origin requests even when corsOrigins is configured and injects custom wsPath meta', async () => {
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-web-wspath-'));
        try {
            const indexPath = path.join(tempDir, 'index.html');
            const rawHtml = '<!doctype html><html><head><title>App</title></head><body>Hi</body></html>';
            await fs.writeFile(indexPath, rawHtml, 'utf8');

            const server = createWebServer({
                port: 0,
                wsPath: '/custom-ws',
                corsOrigins: ['https://allowed.example.test'],
                pages: { '/': indexPath }
            });
            server.app.post('/api/action', (c) => c.json({ ok: true }));
            activeServers.push(server);
            await server.start();

            // Same-origin WS and HTTP POST must remain allowed alongside explicit corsOrigins
            const sameOriginWs = await new Promise<WsClient>((resolve, reject) => {
                const ws = new WsClient(server.wsUrl, {
                    headers: { Origin: server.url.origin }
                });
                ws.once('open', () => resolve(ws));
                ws.once('error', reject);
            });
            sameOriginWs.close();

            const sameOriginPost = await fetch(new URL('/api/action', server.url), {
                method: 'POST',
                headers: { Origin: server.url.origin }
            });
            expect(sameOriginPost.status).toBe(200);

            const crossAllowedPost = await fetch(new URL('/api/action', server.url), {
                method: 'POST',
                headers: { Origin: 'https://allowed.example.test' }
            });
            expect(crossAllowedPost.status).toBe(200);

            const evilPost = await fetch(new URL('/api/action', server.url), {
                method: 'POST',
                headers: { Origin: 'https://evil.example.test' }
            });
            expect(evilPost.status).toBe(403);

            // Custom wsPath injects <meta name="opendesk-ws-path">
            const htmlRes = await fetch(new URL('/', server.url));
            expect(htmlRes.status).toBe(200);
            const html = await htmlRes.text();
            expect(html).toContain('<meta name="opendesk-ws-path" content="/custom-ws">');
            expect(html).toContain('<title>App</title>');
        } finally {
            await fs.rm(tempDir, { recursive: true, force: true });
        }
    });
});
