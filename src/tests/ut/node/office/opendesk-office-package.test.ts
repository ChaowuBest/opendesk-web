import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const officePackageRoot = path.resolve(path.dirname(require.resolve('@bitclub.ai/opendesk-office/hap')), '..');

test('OpenDesk Office exposes an npm-like host package boundary', () => {
    for (const subpath of [
        'main',
        'word-main',
        'sheets-main',
        'pdf-main',
        'host-security',
        'preload',
        'word-preload',
        'sheets-preload',
        'pdf-preload',
        'renderer',
        'word-renderer',
        'sheets-renderer',
        'pdf-renderer',
        'vite',
        'hap',
        'hap-manifest',
        'engine',
        'word-engine',
        'workbook-engine',
        'ironcalc-wasm'
    ]) {
        assert.ok(require.resolve(`@bitclub.ai/opendesk-office/${subpath}`));
    }
});

test('OpenDesk Office declares every HAP runtime dependency and asset', async () => {
    const manifest = JSON.parse(await readFile(path.join(officePackageRoot, 'hap-manifest.json'), 'utf8')) as {
        artifacts: string[];
        legalArtifacts: string[];
        prebundledPackages: string[];
        runtimePackages: string[];
        wasmAssets: string[];
    };

    assert.deepEqual(manifest.artifacts.sort(), [
        'dist/main/assets/opendesk-office-ironcalc.wasm',
        'dist/main/assets/opendesk-office-pdf-viewer-bridge.mjs',
        'dist/main/assets/opendesk-office-pdfjs-MPL-2.0.txt',
        'dist/main/assets/opendesk-office-pdfjs-README.md',
        'dist/main/assets/opendesk-office-pdfjs.zip',
        'dist/preload/pdfPreload.js',
        'dist/preload/sheetsPreload.js',
        'dist/preload/slidesPreload.js',
        'dist/preload/wordPreload.js',
        'dist/renderer/pdf_editor.html',
        'dist/renderer/sheets_editor.html',
        'dist/renderer/slides_editor.html',
        'dist/renderer/word_editor.html'
    ]);
    assert.deepEqual(manifest.wasmAssets, [
        'dist/main/chunks/harfbuzz-*.wasm',
        'dist/main/assets/opendesk-office-ironcalc.wasm'
    ]);
    assert.deepEqual(manifest.legalArtifacts, [
        'third_party_licenses/opendesk-office/LICENSE',
        'third_party_licenses/opendesk-office/NOTICE',
        'third_party_licenses/opendesk-office/UPSTREAM.md'
    ]);

    for (const releasePath of [...manifest.artifacts, ...manifest.wasmAssets]) {
        assert.match(releasePath, /^dist\//);
        assert.doesNotMatch(releasePath, /(?:^|\/)(?:src|test|tests|vendor)(?:\/|$)/);
    }

    assert.deepEqual(manifest.runtimePackages, []);
    assert.deepEqual(manifest.prebundledPackages, ['@bitclub.ai/opendesk-office']);
});
