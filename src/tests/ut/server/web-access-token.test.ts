import { afterEach, describe, expect, test } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WebSocket as WsClient } from 'ws';
import {
    ACCESS_TOKEN_COOKIE,
    HEALTH_PATH,
    isUpgradeAuthorized,
    parseCookies,
    tokenMatches
} from '../../../main/server/web/access-token.js';
import { createWebServer, type WebServer } from '../../../main/server/web/server.js';
import { parseWebMainArgs } from '../../../main/web-main.js';

const TOKEN = 's3cret-token';

function wsStatus(url: URL, headers?: Record<string, string>): Promise<number> {
    return new Promise((resolve, reject) => {
        const ws = new WsClient(url, headers ? { headers } : undefined);
        ws.once('open', () => {
            ws.close();
            resolve(101);
        });
        ws.once('unexpected-response', (_req, res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
        });
        ws.once('error', reject);
    });
}

describe('web access token helpers', () => {
    test('tokenMatches compares exact values only', () => {
        expect(tokenMatches(TOKEN, TOKEN)).toBe(true);
        expect(tokenMatches(`${TOKEN}x`, TOKEN)).toBe(false);
        expect(tokenMatches('', TOKEN)).toBe(false);
        expect(tokenMatches(undefined, TOKEN)).toBe(false);
    });

    test('parseCookies decodes values and tolerates malformed parts', () => {
        expect(parseCookies(`a=1; ${ACCESS_TOKEN_COOKIE}=${encodeURIComponent('x y')}; broken; =z`)).toEqual({
            a: '1',
            [ACCESS_TOKEN_COOKIE]: 'x y'
        });
    });

    test('isUpgradeAuthorized accepts cookie, bearer and query token', () => {
        expect(isUpgradeAuthorized({ headers: { cookie: `${ACCESS_TOKEN_COOKIE}=${TOKEN}` } }, TOKEN)).toBe(true);
        expect(isUpgradeAuthorized({ headers: { authorization: `Bearer ${TOKEN}` } }, TOKEN)).toBe(true);
        expect(isUpgradeAuthorized({ url: `/channel?token=${TOKEN}`, headers: {} }, TOKEN)).toBe(true);
        expect(isUpgradeAuthorized({ url: '/channel?token=wrong', headers: {} }, TOKEN)).toBe(false);
        expect(isUpgradeAuthorized({ headers: {} }, TOKEN)).toBe(false);
    });

    test('parseWebMainArgs reads the token from env and --token', () => {
        expect(parseWebMainArgs([], { OPENDESK_WEB_TOKEN: ` ${TOKEN} ` }).accessToken).toBe(TOKEN);
        expect(parseWebMainArgs(['--token', 'cli'], { OPENDESK_WEB_TOKEN: TOKEN }).accessToken).toBe('cli');
        expect(parseWebMainArgs([], {}).accessToken).toBeUndefined();
    });
});

describe('createWebServer with accessToken', () => {
    const servers: WebServer[] = [];
    const dirs: string[] = [];

    afterEach(async () => {
        for (const server of servers.splice(0)) await server.stop();
        for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
    });

    async function start(): Promise<WebServer> {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'od-web-token-'));
        dirs.push(dir);
        const page = path.join(dir, 'index.html');
        await fs.writeFile(page, '<html><head></head><body>app</body></html>');
        await fs.writeFile(path.join(dir, 'app.js'), 'console.log(1)');
        const server = createWebServer({ port: 0, accessToken: TOKEN, pages: { '/': page }, staticDir: dir });
        servers.push(server);
        await server.start();
        return server;
    }

    test('health probe needs no token', async () => {
        const server = await start();
        const res = await fetch(new URL(HEALTH_PATH, server.url));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ status: 'ok' });
    });

    test('pages and static files require the token', async () => {
        const server = await start();
        const page = await fetch(server.url, { headers: { accept: 'text/html' } });
        expect(page.status).toBe(401);
        expect(await page.text()).toContain('name="token"');
        const asset = await fetch(new URL('/app.js', server.url));
        expect(asset.status).toBe(401);
    });

    test('?token= sets an HttpOnly cookie and redirects without the token', async () => {
        const server = await start();
        const res = await fetch(new URL(`/?token=${TOKEN}&x=1`, server.url), { redirect: 'manual' });
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toBe('/?x=1');
        const cookie = res.headers.get('set-cookie') ?? '';
        expect(cookie).toContain(`${ACCESS_TOKEN_COOKIE}=${TOKEN}`);
        expect(cookie).toContain('HttpOnly');

        const page = await fetch(server.url, { headers: { cookie: `${ACCESS_TOKEN_COOKIE}=${TOKEN}` } });
        expect(page.status).toBe(200);
        expect(await page.text()).toContain('opendesk-ws-path');
        const asset = await fetch(new URL('/app.js', server.url), { headers: { authorization: `Bearer ${TOKEN}` } });
        expect(asset.status).toBe(200);
    });

    test('a wrong ?token= is rejected', async () => {
        const server = await start();
        const res = await fetch(new URL('/?token=wrong', server.url), { redirect: 'manual' });
        expect(res.status).toBe(401);
    });

    test('WebSocket upgrade requires the token', async () => {
        const server = await start();
        expect(await wsStatus(server.wsUrl)).toBe(401);
        expect(await wsStatus(server.wsUrl, { cookie: `${ACCESS_TOKEN_COOKIE}=${TOKEN}` })).toBe(101);
    });
});
