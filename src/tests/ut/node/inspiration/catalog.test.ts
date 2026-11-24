import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
    InspirationCaseSchema,
    InspirationCatalogSchema,
    InspirationAssetPathSchema,
    localizeInspirationText,
    type InspirationCase
} from '../../../../main/applications/inspiration/common.js';
import { loadInspirationCatalog, resolveInspirationAsset } from '../../../../main/applications/inspiration/catalog.js';

function createManifest(): InspirationCase {
    const title = { 'zh-CN': '测试案例', 'en-US': 'Test case' };
    return {
        schemaVersion: 1,
        id: 'test-case',
        version: 1,
        kind: 'recipe',
        title,
        description: title,
        category: 'analysis',
        languages: ['zh-CN'],
        author: { name: 'Test author', source: 'builtin' },
        preview: { files: [{ path: 'assets/report.html', type: 'html', title }] },
        recipe: { prompt: title, agentRef: null, skills: [] },
        inputs: [
            {
                id: 'source',
                type: 'file',
                label: title,
                required: true,
                accept: ['.csv'],
                samplePath: 'assets/sample.csv'
            }
        ],
        outputs: [{ path: 'report.html', type: 'html' }]
    };
}

async function writeCatalogFixture(root: string): Promise<InspirationCase> {
    const manifest = createManifest();
    const directory = path.join(root, 'cases', manifest.id);
    await fs.mkdir(path.join(directory, 'assets'), { recursive: true });
    await fs.writeFile(path.join(directory, 'assets/report.html'), '<!doctype html><title>Test report</title>');
    await fs.writeFile(path.join(directory, 'assets/sample.csv'), 'value\n1\n');
    await fs.writeFile(path.join(directory, 'manifest.json'), JSON.stringify(manifest));
    await fs.writeFile(
        path.join(root, 'catalog.json'),
        JSON.stringify({
            schemaVersion: 1,
            cases: [{ id: manifest.id, version: manifest.version, manifest: `cases/${manifest.id}/manifest.json` }]
        })
    );
    return manifest;
}

test('loader reads an indexed case and resolves its assets', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-inspiration-catalog-'));
    try {
        const manifest = await writeCatalogFixture(root);
        const cases = await loadInspirationCatalog(root);
        assert.equal(cases.length, 1);
        assert.deepEqual(cases[0].manifest, manifest);
        const samplePath = await resolveInspirationAsset(cases[0].directory, 'assets/sample.csv');
        assert.equal(await fs.readFile(samplePath, 'utf8'), 'value\n1\n');
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('case JSON preserves reserved agent reference without selecting an agent', () => {
    const remote = createManifest();
    remote.author.source = 'remote';
    remote.recipe.agentRef = 'future-expert';
    assert.equal(InspirationCaseSchema.parse(JSON.parse(JSON.stringify(remote))).recipe.agentRef, 'future-expert');
    assert.equal(InspirationCaseSchema.safeParse({ ...remote, schemaVersion: 2 }).success, false);
    assert.equal(InspirationCaseSchema.safeParse({ ...remote, unexpected: true }).success, false);
});

test('case schema defaults missing or unknown categories to other', () => {
    const missing = createManifest();
    delete (missing as Record<string, unknown>).category;
    assert.equal(InspirationCaseSchema.parse(missing).category, 'other');

    const unknown = createManifest();
    (unknown as Record<string, unknown>).category = 'not-a-category';
    assert.equal(InspirationCaseSchema.parse(unknown).category, 'other');

    for (const category of ['games', 'image', 'video', 'music', '3d-model', 'other'] as const) {
        const manifest = createManifest();
        (manifest as Record<string, unknown>).category = category;
        assert.equal(InspirationCaseSchema.parse(manifest).category, category);
    }
});

test('resource paths reject cross-platform traversal, absolute paths, URLs and device names', () => {
    for (const value of [
        '../secret',
        'assets/../secret',
        '/tmp/secret',
        'C:/secret',
        'C:\\secret',
        '\\\\server\\share',
        'https://example.com/file',
        'assets\\..\\secret',
        'assets//file',
        'assets/./file',
        'assets/%2e%2e/file',
        'assets/file:stream',
        'assets/file.',
        'assets/CON.txt',
        'assets/NUL'
    ]) {
        assert.equal(InspirationAssetPathSchema.safeParse(value).success, false, value);
    }
    assert.equal(InspirationAssetPathSchema.parse('assets/report.html'), 'assets/report.html');
});

test('manifest validation requires template entry in file list and unique catalog ids', () => {
    const template = {
        ...createManifest(),
        kind: 'template',
        template: { entry: 'assets/index.html', files: ['assets/index.html'] }
    };
    assert.equal(InspirationCaseSchema.safeParse(template).success, true);
    assert.equal(InspirationCaseSchema.safeParse({ ...template, template: undefined }).success, false);
    assert.equal(
        InspirationCaseSchema.safeParse({
            ...template,
            template: { entry: 'missing.html', files: ['assets/index.html'] }
        }).success,
        false
    );
    const entry = { id: 'same', version: 1, manifest: 'cases/same/manifest.json' };
    assert.equal(InspirationCatalogSchema.safeParse({ schemaVersion: 1, cases: [entry, entry] }).success, false);
});

test('loader rejects mismatched index metadata and missing assets', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-inspiration-catalog-'));
    try {
        const manifest = await writeCatalogFixture(root);
        const indexPath = path.join(root, 'catalog.json');
        const index = JSON.parse(await fs.readFile(indexPath, 'utf8'));
        index.cases[0].version += 1;
        await fs.writeFile(indexPath, JSON.stringify(index));
        await assert.rejects(loadInspirationCatalog(root), /metadata/i);
        index.cases[0].version -= 1;
        await fs.writeFile(indexPath, JSON.stringify(index));
        await fs.rm(path.join(root, 'cases', manifest.id, 'assets/sample.csv'));
        await assert.rejects(loadInspirationCatalog(root));
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('asset resolution rejects symlink escape and directories', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-inspiration-path-'));
    try {
        const caseDir = path.join(root, 'case');
        const outside = path.join(root, 'outside');
        await fs.mkdir(caseDir);
        await fs.mkdir(outside);
        await fs.writeFile(path.join(outside, 'secret.txt'), 'private');
        await fs.symlink(outside, path.join(caseDir, 'assets'), process.platform === 'win32' ? 'junction' : 'dir');
        await assert.rejects(resolveInspirationAsset(caseDir, 'assets/secret.txt'), /outside/i);
        await assert.rejects(resolveInspirationAsset(caseDir, 'assets'));
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('localized content follows locale and falls back to English', () => {
    const value = { 'zh-CN': '灵感', 'en-US': 'Inspiration' };
    assert.equal(localizeInspirationText(value, 'zh-CN'), '灵感');
    assert.equal(localizeInspirationText(value, 'zh-TW'), '灵感');
    assert.equal(localizeInspirationText(value, 'en-US'), 'Inspiration');
    assert.equal(localizeInspirationText(value, 'fr-FR'), 'Inspiration');
});
