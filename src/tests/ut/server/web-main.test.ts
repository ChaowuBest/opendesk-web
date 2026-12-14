import { afterEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getPlatform } from '../../../platforms/base.js';
import { PlatformOptions } from '../../../platforms/factory.js';
import { parseWebMainArgs, startWebApplication, type WebApplicationHandle } from '../../../main/web-main.js';
import type { ServerChannel } from '../../../utils/channel.js';
import { WebClientChannel } from '../../../utils/web-channel.js';
import type { TaskState } from '../../../main/aikernel/states/tasks.js';

describe('web-main', () => {
    const activeHandles: WebApplicationHandle[] = [];
    const activeClients: WebClientChannel[] = [];

    afterEach(async () => {
        for (const client of activeClients.splice(0)) {
            try {
                client.dispose();
            } catch {
                // ignore cleanup failures
            }
        }
        for (const handle of activeHandles.splice(0)) {
            await handle.stop();
        }
        PlatformOptions.resetServerChannel();
    });

    test('parses CLI flags and environment variable fallbacks', () => {
        const fromEnv = parseWebMainArgs([], {
            OPENDESK_WEB_HOST: '0.0.0.0',
            OPENDESK_WEB_PORT: '8080',
            OPENDESK_WEB_WS_PATH: '/ws',
            OPENDESK_WEB_WORKSPACE: '/env-workspace',
            OPENDESK_WEB_CONFIG_DIR: '/env-config',
            OPENDESK_WEB_CORS: 'https://a.test, https://b.test',
            OPENDESK_WEB_STATIC_DIR: '/env/static',
            OPENDESK_WEB_PAGES: '/=/env/index.html, /app=/env/app.html'
        });

        expect(fromEnv).toEqual({
            hostname: '0.0.0.0',
            port: 8080,
            wsPath: '/ws',
            workspace: '/env-workspace',
            configDirectory: '/env-config',
            corsOrigins: ['https://a.test', 'https://b.test'],
            staticDir: '/env/static',
            pages: new Map([
                ['/', '/env/index.html'],
                ['/app', '/env/app.html']
            ])
        });

        const overridden = parseWebMainArgs(
            [
                '--hostname',
                '127.0.0.1',
                '--port=9090',
                '--ws-path=/channel',
                '--workspace',
                '/cli-workspace',
                '--config-directory=/cli-config',
                '--cors=https://c.test',
                '--static-dir=/cli/static',
                '--page',
                '/=/cli/index.html',
                '--page=/extra=/cli/extra.html'
            ],
            {
                OPENDESK_WEB_HOST: '0.0.0.0',
                OPENDESK_WEB_PORT: '8080',
                OPENDESK_WEB_STATIC_DIR: '/env/static',
                OPENDESK_WEB_PAGES: '/=/env/index.html, /app=/env/app.html'
            }
        );

        expect(overridden).toEqual({
            hostname: '127.0.0.1',
            port: 9090,
            wsPath: '/channel',
            workspace: '/cli-workspace',
            configDirectory: '/cli-config',
            corsOrigins: ['https://c.test'],
            staticDir: '/cli/static',
            pages: new Map([
                ['/', '/cli/index.html'],
                ['/app', '/env/app.html'],
                ['/extra', '/cli/extra.html']
            ])
        });

        expect(() => parseWebMainArgs(['--port', 'not-a-number'], {})).toThrow(RangeError);
        expect(() => parseWebMainArgs(['--port'], {})).toThrow('Missing value for --port');
        expect(() => parseWebMainArgs(['--page', 'invalid-entry'], {})).toThrow('Invalid page mapping');
    });

    test('boots WebPlatform, binds PlatformOptions, invokes registered handlers, and cleans up on stop', async () => {
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-web-main-'));
        const extraPagePath = path.join(tempDir, 'extra.html');
        const staticDir = path.join(tempDir, 'renderer');
        await fs.mkdir(path.join(staticDir, 'assets'), { recursive: true });
        await fs.writeFile(extraPagePath, '<!doctype html><html><body>Extra Page</body></html>', 'utf8');
        await fs.writeFile(
            path.join(staticDir, 'index.html'),
            '<!doctype html><html><title>OpenDesk</title></html>',
            'utf8'
        );
        await fs.writeFile(
            path.join(staticDir, 'logview_window.html'),
            '<!doctype html><html><title>Logs</title></html>',
            'utf8'
        );
        await fs.writeFile(
            path.join(staticDir, 'application_window.html'),
            '<!doctype html><html><title>Application</title></html>',
            'utf8'
        );
        await fs.writeFile(
            path.join(staticDir, 'application.html'),
            '<!doctype html><html><title>App Frame</title></html>',
            'utf8'
        );
        await fs.writeFile(path.join(staticDir, 'assets', 'main.js'), 'console.log("web");', 'utf8');

        try {
            const handle = await startWebApplication({
                port: 0,
                workspace: '/tmp/opendesk-web-test',
                staticDir,
                pages: { '/extra': extraPagePath },
                registerHandlers: (channel) => {
                    channel.handle('echo:say', (_event, message) => `echo:${String(message)}`);
                }
            });
            activeHandles.push(handle);
            handle.server.app.get('/ready', (c) => c.json({ ok: true }));

            expect(getPlatform()).toBe(handle.platform);
            expect(handle.platform.getName()).toBe('web');
            expect(handle.platform.getEffectiveWorkspace()).toBe('/tmp/opendesk-web-test');
            expect(PlatformOptions.getServerChannel('web')).toBe(handle.server.channel);
            expect(handle.server.pages.has('/')).toBe(true);
            expect(handle.server.pages.has('/pilot')).toBe(true);
            expect(handle.server.pages.has('/logs')).toBe(true);
            expect(handle.server.pages.has('/application')).toBe(true);
            expect(handle.server.pages.has('/extra')).toBe(true);

            const client = new WebClientChannel(handle.server.wsUrl);
            activeClients.push(client);
            await expect(client.invoke<string>('echo:say', 'opendesk')).resolves.toBe('echo:opendesk');

            const httpResponse = await fetch(new URL('/ready', handle.server.url));
            expect(httpResponse.status).toBe(200);
            await expect(httpResponse.json()).resolves.toEqual({ ok: true });

            const indexResponse = await fetch(new URL('/', handle.server.url));
            expect(indexResponse.status).toBe(200);
            expect(indexResponse.headers.get('content-type')).toContain('text/html');
            const webChannelMeta = '<meta name="opendesk-ws-path" content="/channel">';
            const indexHtml = await indexResponse.text();
            expect(indexHtml).toContain('<title>OpenDesk</title>');
            expect(indexHtml).toContain(webChannelMeta);

            const pilotResponse = await fetch(new URL('/pilot', handle.server.url));
            expect(pilotResponse.status).toBe(200);
            await expect(pilotResponse.text()).resolves.toContain('OpenDesk Web');

            const assetResponse = await fetch(new URL('/assets/main.js', handle.server.url));
            expect(assetResponse.status).toBe(200);
            await expect(assetResponse.text()).resolves.toBe('console.log("web");');

            const extraResponse = await fetch(new URL('/extra', handle.server.url));
            expect(extraResponse.status).toBe(200);
            await expect(extraResponse.text()).resolves.toContain('Extra Page');

            const logsResponse = await fetch(new URL('/logs', handle.server.url));
            expect(logsResponse.status).toBe(200);
            await expect(logsResponse.text()).resolves.toContain('<title>Logs</title>');

            const appWindowResponse = await fetch(
                new URL('/application?applicationBundleName=demo', handle.server.url)
            );
            expect(appWindowResponse.status).toBe(200);
            const appWindowHtml = await appWindowResponse.text();
            expect(appWindowHtml).toContain('<title>Application</title>');
            expect(appWindowHtml).toContain(webChannelMeta);

            const appFrameResponse = await fetch(
                new URL('/application.html?applicationBundleName=demo', handle.server.url)
            );
            expect(appFrameResponse.status).toBe(200);
            const appFrameHtml = await appFrameResponse.text();
            expect(appFrameHtml).toContain('<title>App Frame</title>');
            expect(appFrameHtml).toContain(webChannelMeta);

            // Default placeholder interaction providers fail closed without throwing
            const task = { harnessContext: {} } as unknown as TaskState;
            await handle.platform.initPlatformHarness(task);
            await expect(
                task.harnessContext.permissionPrompt!.prompt({
                    action: 'read',
                    resourceType: 'file',
                    resourcePath: '/tmp/a.txt',
                    prefixes: []
                } as never)
            ).resolves.toEqual({
                decision: 'deny',
                rememberScope: 'none',
                denyReason: 'no_prompt_provider'
            });

            client.dispose();
            await handle.stop();
            expect(PlatformOptions.webSocketServer).toBeUndefined();
            expect(() => PlatformOptions.getServerChannel('web')).toThrow(
                'WebSocketServer must be configured before creating the server channel'
            );

            // Subsequent startup without staticDir falls back to pilot web_index.html at /
            const secondHandle = await startWebApplication({
                port: 0,
                workspace: '/tmp/opendesk-web-test-2',
                staticDir: '',
                registerHandlers: (channel) => {
                    channel.handle('ping', () => 'pong');
                }
            });
            activeHandles.push(secondHandle);
            expect(PlatformOptions.getServerChannel('web')).toBe(secondHandle.server.channel);
            const fallbackIndexRes = await fetch(new URL('/', secondHandle.server.url));
            expect(fallbackIndexRes.status).toBe(200);
            await expect(fallbackIndexRes.text()).resolves.toContain('OpenDesk Web');
            const secondClient = new WebClientChannel(secondHandle.server.wsUrl);
            activeClients.push(secondClient);
            await expect(secondClient.invoke<string>('ping')).resolves.toBe('pong');
        } finally {
            await fs.rm(tempDir, { recursive: true, force: true });
        }
    });

    test('rolls back server and PlatformOptions if registerHandlers throws', async () => {
        let capturedChannel: ServerChannel | undefined;
        await expect(
            startWebApplication({
                port: 0,
                workspace: '/tmp/opendesk-web-fail',
                registerHandlers: (channel) => {
                    capturedChannel = channel;
                    throw new Error('handler registration failed');
                }
            })
        ).rejects.toThrow('handler registration failed');

        expect(capturedChannel).toBeDefined();
        expect(() => capturedChannel!.handle('after:fail', () => {})).toThrow('Server channel has been disposed');
        expect(PlatformOptions.webSocketServer).toBeUndefined();
        expect(() => PlatformOptions.getServerChannel('web')).toThrow(
            'WebSocketServer must be configured before creating the server channel'
        );
    });
});
