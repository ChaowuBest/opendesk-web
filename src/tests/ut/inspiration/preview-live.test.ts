import { afterAll, beforeAll, expect, test } from '@jest/globals';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { InspirationService } from '../../../main/applications/inspiration/prepare.js';

const localized = (value: string) => ({ 'zh-CN': value, 'en-US': value });

const manifestOf = (id: string, category: string, outputs: Array<Record<string, unknown>>) => ({
    schemaVersion: 1,
    id,
    version: 1,
    kind: 'template',
    title: localized(`Case ${id}`),
    description: localized(`Description ${id}`),
    category,
    author: { name: 'OpenDesk', source: 'builtin' },
    preview: { files: [{ path: 'assets/index.html', type: 'html', title: localized('Preview') }] },
    recipe: { prompt: localized(`Make ${id}`), agentRef: null, skills: [] },
    inputs: [],
    template: { entry: 'assets/index.html', files: ['assets/index.html'] },
    outputs
});

let root: string;

beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'opendesk-inspiration-live-'));
    const cases = [
        manifestOf('plain', 'analysis', [{ path: 'template/assets/index.html', type: 'html' }]),
        manifestOf('browser-marked', 'website', [
            { path: 'template/assets/index.html', type: 'html', preview: 'browser' }
        ]),
        manifestOf('mini-game', 'games', [{ path: 'template/assets/index.html', type: 'html' }])
    ];
    for (const manifest of cases) {
        const caseDir = path.join(root, 'cases', manifest.id);
        await mkdir(path.join(caseDir, 'assets'), { recursive: true });
        await writeFile(path.join(caseDir, 'manifest.json'), JSON.stringify(manifest, null, 4));
        await writeFile(path.join(caseDir, 'assets', 'index.html'), '<!doctype html><title>Playable</title>');
    }
    await writeFile(
        path.join(root, 'catalog.json'),
        JSON.stringify({
            schemaVersion: 1,
            cases: cases.map((manifest) => ({
                id: manifest.id,
                version: 1,
                manifest: `cases/${manifest.id}/manifest.json`
            }))
        })
    );
});

afterAll(async () => {
    await rm(root, { recursive: true, force: true });
});

const makeService = () =>
    new InspirationService({
        catalogDirectory: root,
        runsDirectory: path.join(root, 'runs'),
        locale: () => 'zh-CN',
        validateSkills: async () => undefined,
        validateTarget: async () => undefined,
        createTask: async () => 'task-1'
    });

test('serves outputs marked for browser preview through the live preview protocol', async () => {
    const service = makeService();
    const preview = await service.getPreview('browser-marked', 'template/assets/index.html');
    expect(preview).toEqual({ type: 'html-live', url: 'inspiration-preview://browser-marked/assets/index.html' });
});

test('treats games-category HTML as runnable even without the browser marker', async () => {
    const service = makeService();
    const sample = await service.getPreview('mini-game', 'assets/index.html');
    expect(sample).toEqual({ type: 'html-live', url: 'inspiration-preview://mini-game/assets/index.html' });
    const output = await service.getPreview('mini-game', 'template/assets/index.html');
    expect(output).toEqual({ type: 'html-live', url: 'inspiration-preview://mini-game/assets/index.html' });
});

test('keeps unmarked non-game HTML inside the sandboxed preview', async () => {
    const service = makeService();
    const output = await service.getPreview('plain', 'template/assets/index.html');
    expect(output.type).toBe('html');
    expect((output as { content: string }).content).toContain('Content-Security-Policy');
    expect((output as { content: string }).content).toContain('Playable');
    // 显式标记只作用于 outputs：同一案例的示例预览仍走静态沙箱
    const sample = await service.getPreview('browser-marked', 'assets/index.html');
    expect(sample.type).toBe('html');
});

test('exposes case directories for the preview protocol registry', async () => {
    const service = makeService();
    const directories = await service.listCaseDirectories();
    expect(directories.map((item) => item.id).sort()).toEqual(['browser-marked', 'mini-game', 'plain']);
    expect(directories).toContainEqual({ id: 'mini-game', directory: path.join(root, 'cases', 'mini-game') });
});
