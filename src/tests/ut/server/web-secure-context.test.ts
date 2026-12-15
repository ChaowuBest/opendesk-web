import { afterEach, describe, expect, test } from '@jest/globals';
import { webcrypto } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { SECURE_CONTEXT_POLYFILL, injectSecureContextPolyfill } from '../../../main/server/web/secure-context.js';
import { createWebServer, type WebServer } from '../../../main/server/web/server.js';

/** 模拟非安全上下文：有 getRandomValues，没有 randomUUID 和 navigator.clipboard */
function runInInsecureContext(): Record<string, any> {
    const sandbox: Record<string, any> = {
        crypto: { getRandomValues: (array: Uint8Array) => webcrypto.getRandomValues(array) },
        navigator: {},
        Uint8Array,
        Promise,
        DOMException
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(SECURE_CONTEXT_POLYFILL, sandbox);
    return sandbox;
}

describe('secure context polyfill', () => {
    test('adds a v4 crypto.randomUUID when it is missing', () => {
        const sandbox = runInInsecureContext();
        const ids = new Set(Array.from({ length: 50 }, () => sandbox.crypto.randomUUID()));
        expect(ids.size).toBe(50);
        for (const id of ids) {
            expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        }
    });

    test('adds a page-local navigator.clipboard when it is missing', async () => {
        const sandbox = runInInsecureContext();
        expect(typeof sandbox.navigator.clipboard.writeText).toBe('function');
        await expect(sandbox.navigator.clipboard.readText()).resolves.toBe('');
    });

    test('keeps native implementations', () => {
        const native = () => 'native';
        const clipboard = { readText: async () => 'system' };
        const sandbox: Record<string, any> = {
            crypto: { getRandomValues: () => undefined, randomUUID: native },
            navigator: { clipboard }
        };
        sandbox.globalThis = sandbox;
        vm.runInNewContext(SECURE_CONTEXT_POLYFILL, sandbox);
        expect(sandbox.crypto.randomUUID).toBe(native);
        expect(sandbox.navigator.clipboard).toBe(clipboard);
    });

    test('is injected at the start of <head>, before any page script, only once', () => {
        const html = '<!doctype html><html><head><script src="a.js"></script></head><body></body></html>';
        const injected = injectSecureContextPolyfill(html);
        expect(injected.indexOf('data-opendesk-secure-context')).toBeLessThan(injected.indexOf('a.js'));
        expect(injected.startsWith('<!doctype html><html><head><script data-opendesk-secure-context>')).toBe(true);
        expect(injectSecureContextPolyfill(injected)).toBe(injected);
    });

    test('keeps the doctype first when there is no <head>', () => {
        const injected = injectSecureContextPolyfill('<!DOCTYPE html><body>x</body>');
        expect(injected.startsWith('<!DOCTYPE html><script data-opendesk-secure-context>')).toBe(true);
    });
});

describe('createWebServer serves HTML with the polyfill', () => {
    const servers: WebServer[] = [];
    const dirs: string[] = [];

    afterEach(async () => {
        for (const server of servers.splice(0)) await server.stop();
        for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
    });

    test('pages and static .html files both get it; other files are untouched', async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'od-web-secure-'));
        dirs.push(dir);
        await fs.writeFile(path.join(dir, 'index.html'), '<html><head></head><body>app</body></html>');
        await fs.writeFile(path.join(dir, 'editor.html'), '<html><head><title>e</title></head></html>');
        await fs.writeFile(path.join(dir, 'app.js'), 'console.log(1)');
        const server = createWebServer({ port: 0, pages: { '/': path.join(dir, 'index.html') }, staticDir: dir });
        servers.push(server);
        await server.start();

        const page = await (await fetch(server.url)).text();
        expect(page).toContain('data-opendesk-secure-context');
        expect(page).toContain('opendesk-ws-path');

        const editor = await (await fetch(new URL('/editor.html', server.url))).text();
        expect(editor.startsWith('<html><head><script data-opendesk-secure-context>')).toBe(true);

        expect(await (await fetch(new URL('/app.js', server.url))).text()).toBe('console.log(1)');
        expect((await fetch(new URL('/missing.html', server.url))).status).toBe(404);
    });
});
