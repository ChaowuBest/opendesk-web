import { afterAll, beforeAll, expect, test } from '@jest/globals';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { InspirationService } from '../../../main/applications/inspiration/prepare.js';

const localized = (value: string) => ({ 'zh-CN': value, 'en-US': value });
type PreviewEntry = Record<string, unknown>;

const manifestOf = (
    id: string,
    category: string,
    previewEntries: PreviewEntry[],
    outputs: Array<Record<string, unknown>>
) => ({
    schemaVersion: 1,
    id,
    version: 1,
    title: localized(`Case ${id}`),
    description: localized(`Description ${id}`),
    category,
    author: { name: 'OpenDesk' },
    previewEntries,
    recipe: { prompt: localized(`Make ${id}`), agentRef: null, skills: [] },
    inputs: [],
    template: { entry: 'assets/index.html', files: ['assets/index.html'] },
    outputs
});
const htmlEntry = {
    type: 'file',
    path: 'assets/index.html',
    title: localized('Preview'),
    description: localized('Sample page preview')
};

let root: string;

beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'opendesk-inspiration-live-'));
    const cases = [
        manifestOf('plain', 'analysis', [htmlEntry], [{ path: 'template/assets/index.html', type: 'html' }]),
        manifestOf('mini-game', 'games', [htmlEntry], [{ path: 'template/assets/index.html', type: 'html' }]),
        manifestOf(
            'texts',
            'analysis',
            [
                {
                    type: 'file',
                    path: 'assets/notes.md',
                    title: localized('Notes'),
                    description: localized('Sample notes')
                },
                {
                    type: 'file',
                    path: 'assets/debug.log',
                    title: localized('Log'),
                    description: localized('Sample log output')
                },
                {
                    type: 'file',
                    path: 'assets/data.csv',
                    title: localized('Data'),
                    description: localized('Sample data table')
                }
            ],
            [{ path: 'report.md', type: 'markdown' }]
        ),
        manifestOf(
            'scripted',
            'website',
            [
                {
                    type: 'web',
                    interpreter: 'node',
                    args: 'serve.mjs --port ${PORT}',
                    previewUrl: 'http://127.0.0.1:${PORT}/',
                    title: localized('Live site'),
                    description: localized('Live site served from the case')
                },
                {
                    type: 'command',
                    interpreter: 'python',
                    args: 'open.py',
                    title: localized('Report tool'),
                    description: localized('Opens the generated report')
                }
            ],
            [{ path: 'template/assets/index.html', type: 'html' }]
        )
    ];
    for (const manifest of cases) {
        const caseDir = path.join(root, 'cases', manifest.id);
        await mkdir(path.join(caseDir, 'assets'), { recursive: true });
        await writeFile(path.join(caseDir, 'manifest.json'), JSON.stringify(manifest, null, 4));
        await writeFile(path.join(caseDir, 'assets', 'index.html'), '<!doctype html><title>Playable</title>');
        await writeFile(path.join(caseDir, 'assets', 'notes.md'), '# Notes\n\n- item');
        await writeFile(path.join(caseDir, 'assets', 'debug.log'), 'started\n');
        await writeFile(path.join(caseDir, 'assets', 'data.csv'), 'week,revenue\n1,100\n');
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

test('serves html file preview entries through the live preview protocol', async () => {
    const service = makeService();
    const preview = await service.getPreview('plain', 'assets/index.html');
    expect(preview).toEqual({ type: 'html-live', url: 'inspiration-preview://plain/assets/index.html' });
});

test('treats games-category HTML as runnable like every other html entry', async () => {
    const service = makeService();
    const sample = await service.getPreview('mini-game', 'assets/index.html');
    expect(sample).toEqual({ type: 'html-live', url: 'inspiration-preview://mini-game/assets/index.html' });
});

test('serves markdown, text and csv entries as text content', async () => {
    const service = makeService();
    expect(await service.getPreview('texts', 'assets/notes.md')).toEqual({
        type: 'markdown',
        content: '# Notes\n\n- item'
    });
    expect(await service.getPreview('texts', 'assets/debug.log')).toEqual({ type: 'text', content: 'started\n' });
    expect(await service.getPreview('texts', 'assets/data.csv')).toEqual({
        type: 'csv',
        content: 'week,revenue\n1,100\n'
    });
});

test('no longer exposes undeclared outputs through the preview protocol', async () => {
    const service = makeService();
    // outputs 只是产物说明：没有列入 previewEntries 的文件不再可预览，也不能在外部打开
    await expect(service.getPreview('plain', 'template/assets/index.html')).rejects.toMatchObject({
        code: 'invalidAsset'
    });
    await expect(service.openPreviewExternal('plain', 'template/assets/index.html')).rejects.toMatchObject({
        code: 'invalidAsset'
    });
    // 目录穿越与未声明的路径一律拒绝
    await expect(service.getPreview('plain', '../cases/plain/assets/index.html')).rejects.toMatchObject({
        code: 'invalidAsset'
    });
});

test('resolves only declared file entries for inline and external previews', async () => {
    const service = makeService();
    // web / command 条目没有可供内嵌预览的示例文件
    await expect(service.getPreview('scripted', 'assets/index.html')).rejects.toMatchObject({
        code: 'invalidAsset'
    });
    await expect(service.openPreviewExternal('texts', 'assets/index.html')).rejects.toMatchObject({
        code: 'invalidAsset'
    });
    const external = await service.openPreviewExternal('texts', 'assets/notes.md');
    expect(external).toBe(path.join(root, 'cases', 'texts', 'assets', 'notes.md'));
});

test('resolves web and command entries for the preview manager', async () => {
    const service = makeService();
    const web = await service.resolvePreviewTarget('scripted', 0);
    expect(web.directory).toBe(path.join(root, 'cases', 'scripted'));
    expect(web.entry).toEqual({
        type: 'web',
        interpreter: 'node',
        args: 'serve.mjs --port ${PORT}',
        previewUrl: 'http://127.0.0.1:${PORT}/',
        title: localized('Live site'),
        description: localized('Live site served from the case')
    });
    const command = await service.resolvePreviewTarget('scripted', 1);
    expect(command.directory).toBe(path.join(root, 'cases', 'scripted'));
    expect(command.entry).toEqual({
        type: 'command',
        interpreter: 'python',
        args: 'open.py',
        title: localized('Report tool'),
        description: localized('Opens the generated report')
    });
    // file 条目与越界索引不属于预览管理器的执行目标
    await expect(service.resolvePreviewTarget('plain', 0)).rejects.toMatchObject({ code: 'invalidAsset' });
    await expect(service.resolvePreviewTarget('scripted', 2)).rejects.toMatchObject({ code: 'invalidAsset' });
});

test('exposes case directories for the preview protocol registry', async () => {
    const service = makeService();
    const directories = await service.listCaseDirectories();
    expect(directories.map((item) => item.id).sort()).toEqual(['mini-game', 'plain', 'scripted', 'texts']);
    expect(directories).toContainEqual({ id: 'mini-game', directory: path.join(root, 'cases', 'mini-game') });
});
