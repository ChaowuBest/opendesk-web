import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { afterEach, beforeEach, test } from 'node:test';
import {
    lintInspirationCaseDirectory,
    lintInspirationCatalogFile
} from '../../../../main/applications/inspiration/case-lint.js';

const TEXT = { 'zh-CN': '经营周报', 'en-US': 'Weekly report' };

const MANIFEST = {
    schemaVersion: 1,
    id: 'weekly-report',
    version: 1,
    title: TEXT,
    description: TEXT,
    category: 'analysis',
    languages: ['zh-CN', 'en-US'],
    author: { name: TEXT, homepage: 'https://example.com/alice' },
    previewEntries: [
        { type: 'file', title: TEXT, description: TEXT, path: 'assets/index.html' },
        { type: 'command', title: TEXT, description: TEXT, interpreter: 'node', args: 'node preview.js' }
    ],
    recipe: { prompt: TEXT, skills: [] },
    inputs: [
        {
            id: 'source-csv',
            type: 'file',
            label: TEXT,
            required: true,
            accept: ['.csv'],
            samplePath: 'assets/sample.csv'
        }
    ],
    outputs: ['report.html'],
    template: { entry: 'assets/index.html', files: ['assets/index.html'] }
};

const ENTRY = {
    id: 'weekly-report',
    version: 1,
    title: TEXT,
    description: TEXT,
    category: 'analysis',
    languages: ['zh-CN', 'en-US'],
    downloadUrl: 'https://example.com/weekly-report-v1.zip',
    sha256: 'a'.repeat(64)
};

let root: string;
let caseDirectory: string;

beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-inspiration-case-lint-'));
    caseDirectory = path.join(root, 'case');
    await fs.mkdir(path.join(caseDirectory, 'assets'), { recursive: true });
    await fs.writeFile(path.join(caseDirectory, 'assets', 'sample.csv'), 'channel,revenue\n');
    await fs.writeFile(path.join(caseDirectory, 'assets', 'index.html'), '<html></html>');
    await fs.writeFile(path.join(caseDirectory, 'assets', 'diagram.png'), 'png');
    await writeJson(path.join(caseDirectory, 'manifest.json'), MANIFEST);
});

afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
});

async function writeJson(file: string, value: unknown): Promise<void> {
    await fs.writeFile(file, JSON.stringify(value, null, 4));
}

/** 经统一的测试入口脚本启动校验 CLI，返回退出码与合并后的输出 */
function runCli(...args: string[]): Promise<{ code: number | null; output: string }> {
    return new Promise((resolve, reject) => {
        const child = spawn(
            process.execPath,
            [
                '--import',
                'tsx',
                'scripts/run-tests.ts',
                'node',
                '--import',
                'tsx',
                'scripts/validate-inspiration-cases.ts',
                ...args
            ],
            { cwd: process.cwd() }
        );
        let output = '';
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
            output += chunk;
        });
        child.stderr.on('data', (chunk: string) => {
            output += chunk;
        });
        child.on('error', reject);
        child.on('close', (code) => resolve({ code, output }));
    });
}

async function lintManifest(patch: Record<string, unknown> = {}): Promise<string[]> {
    await writeJson(path.join(caseDirectory, 'manifest.json'), { ...structuredClone(MANIFEST), ...patch });
    return lintInspirationCaseDirectory(caseDirectory);
}

async function lintCatalog(value: unknown, catalogUrl?: string): Promise<string[]> {
    const file = path.join(root, 'catalog.json');
    await writeJson(file, value);
    return lintInspirationCatalogFile(file, { catalogUrl });
}

// ── 案例目录 ───────────────────────────────────────────────────────────────

test('a complete case directory passes when every referenced file and translation is present', async () => {
    assert.deepEqual(await lintManifest(), []);
});

test('language tags are compared case-insensitively against the declared languages', async () => {
    assert.deepEqual(await lintManifest({ title: { 'zh-cn': '经营周报', 'en-us': 'Weekly report' } }), []);
});

test('a directory without manifest.json is reported', () => {
    assert.deepEqual(lintInspirationCaseDirectory(path.join(root, 'missing')), ['manifest.json not found']);
});

test('a manifest that is not valid JSON is reported', async () => {
    await fs.writeFile(path.join(caseDirectory, 'manifest.json'), '{ not json');
    const problems = lintInspirationCaseDirectory(caseDirectory);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /^manifest\.json is not valid JSON: /);
});

test('every file referenced by the manifest must exist inside the case directory', async () => {
    const problems = await lintManifest({
        previewEntries: [{ type: 'file', title: TEXT, description: TEXT, path: 'assets/missing-preview.html' }],
        inputs: [{ ...MANIFEST.inputs[0], samplePath: 'assets/missing-sample.csv' }],
        template: {
            entry: 'assets/missing-entry.html',
            files: ['assets/missing-entry.html', 'assets/missing-template.html']
        }
    });
    assert.deepEqual(problems, [
        'previewEntries[0].path "assets/missing-preview.html" does not exist in the case directory',
        'inputs[0].samplePath "assets/missing-sample.csv" does not exist in the case directory',
        'template.entry "assets/missing-entry.html" does not exist in the case directory',
        'template.files[0] "assets/missing-entry.html" does not exist in the case directory',
        'template.files[1] "assets/missing-template.html" does not exist in the case directory'
    ]);
});

test('a referenced path that is a directory is reported instead of being accepted as a file', async () => {
    const problems = await lintManifest({ inputs: [{ ...MANIFEST.inputs[0], samplePath: 'assets' }] });
    assert.deepEqual(problems, ['inputs[0].samplePath "assets" is not a regular file']);
});

test('referenced paths may neither contain ".." segments nor be absolute', async () => {
    const problems = await lintManifest({
        inputs: [{ ...MANIFEST.inputs[0], samplePath: '../outside.csv' }],
        outputs: ['C:\\report.html']
    });
    assert.ok(problems.includes('inputs[0].samplePath "../outside.csv" escapes the case directory'));
    assert.ok(problems.includes('outputs[0] "C:\\report.html" escapes the case directory'));
});

test('outputs are generated at run time, so they only need to stay inside the case directory', async () => {
    assert.deepEqual(await lintManifest({ outputs: ['report.html'] }), []);
    const problems = await lintManifest({ outputs: ['../report.html'] });
    assert.ok(problems.includes('outputs[0] "../report.html" escapes the case directory'));
});

test('localized text objects must cover every declared language with non-empty text', async () => {
    const problems = await lintManifest({
        title: { 'zh-CN': '经营周报' },
        author: { name: { 'en-US': 'Alice' } },
        recipe: { ...MANIFEST.recipe, prompt: { 'zh-CN': '写一份周报', 'en-US': ' ' } }
    });
    assert.deepEqual(problems, [
        'title is missing a non-empty translation for declared language "en-US"',
        'author.name is missing a non-empty translation for declared language "zh-CN"',
        'recipe.prompt is missing a non-empty translation for declared language "en-US"'
    ]);
});

test('localized text of preview entries and inputs is covered as well', async () => {
    const problems = await lintManifest({
        previewEntries: [{ type: 'file', title: TEXT, description: { 'en-US': 'Preview' }, path: 'assets/index.html' }],
        inputs: [{ ...MANIFEST.inputs[0], label: { 'zh-CN': '经营数据' } }]
    });
    assert.deepEqual(problems, [
        'previewEntries[0].description is missing a non-empty translation for declared language "zh-CN"',
        'inputs[0].label is missing a non-empty translation for declared language "en-US"'
    ]);
});

test('preview entries are reported together with their field path', async () => {
    const problems = await lintManifest({
        previewEntries: [
            { type: 'file', title: TEXT, description: TEXT, path: 'assets/diagram.svg' },
            {
                type: 'web',
                title: TEXT,
                description: TEXT,
                interpreter: 'node',
                args: 'node server.js',
                previewUrl: 'http://example.com/'
            }
        ]
    });
    // 扩展名不支持与文件不存在是两个独立问题，一并报告
    assert.deepEqual(problems, [
        'previewEntries[0].path: Preview files must have a supported extension (html, md, txt, log, json, csv, png, jpg, gif, webp, bmp, pptx, xlsx, docx, pdf)',
        'previewEntries[1].previewUrl: Preview URL must be an http URL on the loopback address',
        'previewEntries[0].path "assets/diagram.svg" does not exist in the case directory'
    ]);
});

test('preview entry types unknown to this version are reported before publishing', async () => {
    const problems = await lintManifest({
        previewEntries: [{ type: 'vr-scene', title: TEXT, description: TEXT, scene: 'scene.json' }]
    });
    assert.deepEqual(problems, [
        'previewEntries[0].type: Unsupported preview entry type "vr-scene" (expected file, web, command)'
    ]);
});

test('manifests of the old format are reported for every unknown or missing field', async () => {
    const problems = await lintManifest({ kind: 'recipe', author: undefined });
    assert.ok(problems.includes('Unrecognized key: "kind"'));
    assert.ok(problems.some((problem) => /^author: /.test(problem)));
});

test('paths of a manifest that fails the schema are still checked', async () => {
    const problems = await lintManifest({ kind: 'recipe', files: ['assets/missing.txt'] });
    assert.deepEqual(problems, [
        'Unrecognized keys: "kind", "files"',
        'files[0] "assets/missing.txt" does not exist in the case directory'
    ]);
});

// ── 社区案例清单 ───────────────────────────────────────────────────────────

test('a catalog of valid entries passes and accepts absolute or relative thumbnail urls', async () => {
    assert.deepEqual(
        await lintCatalog({
            schemaVersion: 1,
            cases: [
                ENTRY,
                { ...ENTRY, id: 'landing-page', thumbnailUrl: 'https://example.com/landing.png' },
                { ...ENTRY, id: 'todo-list', thumbnailUrl: 'thumbnails/todo.png' }
            ]
        }),
        []
    );
});

test('every invalid catalog entry is reported with its 1-based position', async () => {
    const problems = await lintCatalog({
        schemaVersion: 1,
        cases: [
            ENTRY,
            { ...ENTRY, id: 'bad-url', downloadUrl: 'example.com/a.zip' },
            { ...ENTRY, id: 'old-format', kind: 'recipe' }
        ]
    });
    assert.equal(problems.length, 2);
    assert.match(problems[0], /^cases\[1\] \(entry #2\): downloadUrl: /);
    assert.match(problems[1], /^cases\[2\] \(entry #3\): Unrecognized key: "kind"$/);
});

test('download urls must use https unless the catalog comes from a non-https location', async () => {
    const catalog = { schemaVersion: 1, cases: [{ ...ENTRY, downloadUrl: 'http://example.com/a.zip' }] };
    assert.deepEqual(await lintCatalog(catalog), []);
    assert.deepEqual(await lintCatalog(catalog, 'http://example.com/catalog.json'), []);
    assert.deepEqual(await lintCatalog(catalog, 'https://gitcode.com/openharmony-robot/OpenDesk/catalog.json'), [
        'cases[0] (entry #1): downloadUrl must use https: http://example.com/a.zip'
    ]);
});

test('requireHttpsDownloadUrl enforces https even without a catalog url', async () => {
    const file = path.join(root, 'catalog.json');
    await writeJson(file, { schemaVersion: 1, cases: [{ ...ENTRY, downloadUrl: 'http://example.com/a.zip' }] });
    assert.deepEqual(lintInspirationCatalogFile(file), []);
    assert.deepEqual(lintInspirationCatalogFile(file, { requireHttpsDownloadUrl: true }), [
        'cases[0] (entry #1): downloadUrl must use https: http://example.com/a.zip'
    ]);
});

test('cli rejects http download urls unless --local is passed', async () => {
    const file = path.join(root, 'catalog.json');
    await writeJson(file, { schemaVersion: 1, cases: [{ ...ENTRY, downloadUrl: 'http://example.com/a.zip' }] });
    const published = await runCli(file);
    assert.equal(published.code, 1);
    assert.match(published.output, /downloadUrl must use https/);
    const local = await runCli('--local', file);
    assert.equal(local.code, 0, local.output);
});

test('download urls of local catalogs may use http at most', async () => {
    const problems = await lintCatalog({
        schemaVersion: 1,
        cases: [{ ...ENTRY, downloadUrl: 'ftp://example.com/a.zip' }]
    });
    assert.deepEqual(problems, ['cases[0] (entry #1): downloadUrl must use http or https: ftp://example.com/a.zip']);
});

test('thumbnail urls must be absolute http(s) urls or relative paths', async () => {
    const problems = await lintCatalog({
        schemaVersion: 1,
        cases: [
            { ...ENTRY, id: 'ftp', thumbnailUrl: 'ftp://example.com/a.png' },
            { ...ENTRY, id: 'script', thumbnailUrl: 'javascript:alert(1)' }
        ]
    });
    assert.deepEqual(problems, [
        'cases[0] (entry #1): thumbnailUrl must be an absolute http(s) URL or a relative path: ftp://example.com/a.png',
        'cases[1] (entry #2): thumbnailUrl must be an absolute http(s) URL or a relative path: javascript:alert(1)'
    ]);
});

test('duplicate case ids are reported at the entry that repeats one', async () => {
    const problems = await lintCatalog({ schemaVersion: 1, cases: [ENTRY, ENTRY] });
    assert.deepEqual(problems, [
        'cases[1] (entry #2): duplicate case id "weekly-report" (already declared by entry #1)'
    ]);
});

test('catalog documents must declare schemaVersion 1 and a cases array', async () => {
    assert.deepEqual(await lintCatalog({ schemaVersion: 2, cases: [] }), ['catalog must declare schemaVersion 1']);
    assert.deepEqual(await lintCatalog({ schemaVersion: 1, cases: 'weekly-report', extra: true }), [
        'catalog must not contain unexpected key "extra"',
        'catalog must contain a cases array'
    ]);
    assert.deepEqual(await lintCatalog([]), ['catalog must contain a JSON object']);
});

test('a catalog that is not valid JSON is reported', async () => {
    const file = path.join(root, 'catalog.json');
    await fs.writeFile(file, '{ not json');
    const problems = lintInspirationCatalogFile(file);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /^catalog\.json is not valid JSON: /);
});
