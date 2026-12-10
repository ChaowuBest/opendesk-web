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
            const indexHtml = '<!doctype html><html><body><h1>Pilot</h1></body></html>';
            const aboutHtml = '<!doctype html><html><body><h1>About</h1></body></html>';
            const dynamicHtml = '<!doctype html><html><body><h1>Dynamic</h1></body></html>';
            await fs.writeFile(indexPath, indexHtml, 'utf8');
            await fs.writeFile(aboutPath, aboutHtml, 'utf8');
            await fs.writeFile(dynamicPath, dynamicHtml, 'utf8');

            const server = createWebServer({
                port: 0,
                pages: {
                    '/': indexPath,
                    '/about': aboutPath,
                    '/missing': path.join(tempDir, 'missing.html')
                }
            });
            server.app.get('/api/ping', (c) => c.json({ ok: true }));
            activeServers.push(server);
            await server.start();

            const rootRes = await fetch(new URL('/', server.url));
            expect(rootRes.status).toBe(200);
            expect(rootRes.headers.get('content-type')).toContain('text/html');
            await expect(rootRes.text()).resolves.toBe(indexHtml);

            const indexRes = await fetch(new URL('/index.html', server.url));
            expect(indexRes.status).toBe(200);
            expect(indexRes.headers.get('content-type')).toContain('text/html');
            await expect(indexRes.text()).resolves.toBe(indexHtml);

            const aboutRes = await fetch(new URL('/about', server.url));
            expect(aboutRes.status).toBe(200);
            await expect(aboutRes.text()).resolves.toBe(aboutHtml);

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
            await expect(dynamicRes.text()).resolves.toBe(dynamicHtml);

            server.pages.delete('/dynamic');
            const deletedRes = await fetch(new URL('/dynamic', server.url));
            expect(deletedRes.status).toBe(404);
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
});
