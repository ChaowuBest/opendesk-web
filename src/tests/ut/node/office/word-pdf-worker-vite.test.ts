import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { resolveConfig } from 'electron-vite';
import { createServer } from 'vite';

async function verifyViteStartup(cacheDir: string, legacy = false): Promise<void> {
    const { config } = await resolveConfig({}, 'serve', 'development');
    assert.ok(config?.renderer, 'OpenDesk must provide a renderer Vite configuration');
    const renderer = config.renderer;
    const server = await createServer({
        ...renderer,
        // 旧版 Windows 启动只扫到了 HTML，缓存里缺少懒加载的 Word 依赖。
        ...(legacy && {
            optimizeDeps: { ...renderer.optimizeDeps, entries: ['**/*.html'], include: [] }
        }),
        cacheDir,
        server: { ...renderer.server, host: '127.0.0.1', port: 0, strictPort: true }
    });

    try {
        await server.listen();
        const address = server.httpServer?.address();
        assert.ok(address && typeof address === 'object');
        const origin = `http://127.0.0.1:${address.port}`;
        async function get(resource: string): Promise<string> {
            const url = new URL(resource, origin);
            assert.equal(url.origin, origin);
            const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
            const body = await response.text();
            assert.equal(response.status, 200, `${url.pathname}${url.search}: ${body.slice(0, 240)}`);
            return body;
        }

        // Exercise the real optimizer, including a restart with an existing cache.
        const optimizer = server.environments.client.depsOptimizer;
        assert.ok(optimizer, 'the renderer dependency optimizer must be enabled');
        await optimizer.scanProcessing;

        assert.match(await get('/'), /scripts\/index\.js/);
        await get('/scripts/index.js');
        if (legacy) {
            await server.waitForRequestsIdle();
            await Promise.all(Object.values(optimizer.metadata.discovered).map((dependency) => dependency.processing));
            assert.ok(Object.keys(optimizer.metadata.optimized).length, 'the initial server must cache dependencies');
            assert.ok(!optimizer.metadata.optimized.react, 'the legacy cache must omit Word dependencies');
            return;
        }
        assert.match(await get('/word_editor.html'), /wordEditorEntry\.ts/);
        assert.match(await get('/wordEditorEntry.ts'), /bootstrapOpenDeskOfficeWordEditor/);

        const wordRenderer = import.meta.resolve('@bitclub.ai/opendesk-office/word-renderer');
        const locale = new URL('../dist/vendor/apps/docs/src/renderer/i18n/locale.tsx', wordRenderer);
        const localeSource = (await get('/@fs' + locale.pathname)).split('//# sourceMappingURL')[0];
        assert.match(localeSource, /\/deps\/react\.js/, 'Word must use the optimized React module');
        const fileActions = new URL('../dist/vendor/apps/docs/src/renderer/file-actions.ts', wordRenderer);
        const actions = await get('/@fs' + fileActions.pathname);
        const workerUrlModule = actions.match(/["']([^"']+\/pdf\.worker\.min\.mjs\?url[^"']*)["']/)?.[1];
        assert.ok(workerUrlModule, 'Word must load its PDF worker through a Vite asset URL');

        const workerUrl = (await get(workerUrlModule)).match(/export default\s+(".*?")[;\n]/)?.[1];
        assert.ok(workerUrl, 'the asset module must export the resolved worker URL');
        assert.match(await get(JSON.parse(workerUrl)), /WorkerMessageHandler/);

        await server.waitForRequestsIdle();
        await Promise.all(Object.values(optimizer.metadata.discovered).map((dependency) => dependency.processing));
        for (const name of ['react', 'react-dom/client', '@tiptap/react']) {
            assert.ok(optimizer.metadata.optimized[name], `Word must receive optimized ${name}`);
        }
        assert.match(await get('/'), /scripts\/index\.js/);
    } finally {
        await server.close();
    }
}

if (process.argv[2] === '--vite-probe') {
    await verifyViteStartup(path.join(process.argv[3], 'fresh'));
    const reused = path.join(process.argv[3], 'reused');
    await verifyViteStartup(reused, true);
    await verifyViteStartup(reused);
} else {
    test('Word loads React and its PDF worker with fresh and legacy Vite caches', { timeout: 150_000 }, async (t) => {
        const cacheDir = await mkdtemp(path.join(os.tmpdir(), 'opendesk-vite-office-'));
        t.after(() => rm(cacheDir, { recursive: true, force: true }));

        // Vite can reject asynchronously from its optimizer. A standalone process
        // makes that rejection fail the test and releases the listening server.
        await promisify(execFile)(
            process.execPath,
            [
                '--unhandled-rejections=strict',
                '--import',
                'tsx',
                fileURLToPath(import.meta.url),
                '--vite-probe',
                cacheDir
            ],
            { timeout: 150_000, signal: t.signal }
        );
    });
}
