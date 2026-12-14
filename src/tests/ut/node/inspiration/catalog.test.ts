import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
    InspirationAssetPathSchema,
    InspirationCaseSchema,
    InspirationCatalogSchema,
    InspirationLocalizedTextSchema,
    InspirationPreviewEntrySchema,
    fillInspirationPreviewPlaceholders,
    inspirationPreviewFileTypeFor,
    localizeInspirationText,
    splitInspirationPreviewArgs,
    type InspirationCase,
    type InspirationPreviewEntry
} from '../../../../main/applications/inspiration/common.js';
import { loadInspirationCatalog, resolveInspirationAsset } from '../../../../main/applications/inspiration/catalog.js';

function createManifest(): InspirationCase {
    const title = { 'zh-CN': '测试案例', 'en-US': 'Test case' };
    const previewDescription = { 'zh-CN': '示例报告预览', 'en-US': 'Sample report preview' };
    return {
        schemaVersion: 1,
        id: 'test-case',
        version: 1,
        title,
        description: title,
        category: 'analysis',
        languages: ['zh-CN'],
        author: { name: 'Test author' },
        previewEntries: [{ type: 'file', title, description: previewDescription, path: 'assets/report.html' }],
        recipe: { prompt: title, skills: [] },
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
        outputs: ['report.html']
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

test('loader accepts web and command entries without resolving their scripts as assets', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-inspiration-catalog-'));
    try {
        const manifest = await writeCatalogFixture(root);
        manifest.previewEntries = [
            ...manifest.previewEntries,
            {
                type: 'web',
                title: 'Live',
                description: 'Live site served from the case',
                interpreter: 'node',
                args: 'server.js ${PORT}',
                previewUrl: 'http://${HOST}:${PORT}/'
            },
            {
                type: 'command',
                title: 'Open',
                description: 'Opens the generated report',
                interpreter: 'python',
                args: 'tool.py'
            }
        ];
        await fs.writeFile(path.join(root, 'cases', manifest.id, 'manifest.json'), JSON.stringify(manifest));
        const cases = await loadInspirationCatalog(root);
        assert.deepEqual(
            cases[0].manifest.previewEntries.map((entry) => entry.type),
            ['file', 'web', 'command']
        );
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('case JSON keeps named author and optional institution', () => {
    const remote = createManifest();
    remote.institution = { name: 'OpenDesk Lab', homepage: 'https://example.com/lab' };
    const parsed = InspirationCaseSchema.parse(JSON.parse(JSON.stringify(remote)));
    assert.deepEqual(parsed.author, { name: 'Test author' });
    assert.deepEqual(parsed.institution, { name: 'OpenDesk Lab', homepage: 'https://example.com/lab' });
    // agentRef 已从标准移除，携带该字段的清单被拒绝
    assert.equal(
        InspirationCaseSchema.safeParse({ ...remote, recipe: { ...remote.recipe, agentRef: null } }).success,
        false
    );
    assert.equal(InspirationCaseSchema.safeParse({ ...remote, schemaVersion: 2 }).success, false);
    assert.equal(InspirationCaseSchema.safeParse({ ...remote, unexpected: true }).success, false);
    // 旧格式的 kind 与 author.source 已移除
    assert.equal(InspirationCaseSchema.safeParse({ ...remote, kind: 'recipe' }).success, false);
    assert.equal(
        InspirationCaseSchema.safeParse({ ...remote, author: { name: 'A', source: 'builtin' } }).success,
        false
    );
    assert.equal(
        InspirationCaseSchema.safeParse({ ...remote, author: { homepage: 'https://example.com' } }).success,
        false
    );
    const { author, ...anonymous } = remote;
    assert.ok(author);
    assert.equal(InspirationCaseSchema.safeParse(anonymous).success, false);
    for (const homepage of ['ftp://example.com', 'not a url']) {
        assert.equal(
            InspirationCaseSchema.safeParse({ ...remote, author: { name: 'A', homepage } }).success,
            false,
            homepage
        );
        assert.equal(
            InspirationCaseSchema.safeParse({ ...remote, institution: { name: 'Lab', homepage } }).success,
            false,
            homepage
        );
    }
    assert.equal(
        InspirationCaseSchema.safeParse({ ...remote, institution: { name: 'Lab', extra: true } }).success,
        false
    );
    // 作者 / 机构名称与其它文案一样支持多语种
    const localizedAuthor = InspirationCaseSchema.parse({
        ...remote,
        author: { name: { 'zh-CN': '作者', 'en-US': 'Author' }, homepage: 'https://example.com' },
        institution: { name: 'OpenDesk Lab' }
    });
    assert.equal(localizeInspirationText(localizedAuthor.author.name, ['zh-CN'], 'en-US'), 'Author');
});

test('case languages default to Chinese and reject malformed declarations', () => {
    const manifest = createManifest();
    const { languages, ...undeclared } = manifest;
    assert.ok(languages);
    assert.deepEqual(InspirationCaseSchema.parse(undeclared).languages, ['zh-CN']);
    const declared = InspirationCaseSchema.parse({ ...manifest, languages: ['zh-CN', 'en-US'] });
    assert.deepEqual(declared.languages, ['zh-CN', 'en-US']);
    for (const value of [
        [],
        ['zh-CN', 'ZH-cn'],
        ['en'],
        ['zh_CN'],
        ['xx', 'x-invalid-language-tag'],
        new Array(11).fill('en-US').map((_, index) => `en-${index}`)
    ]) {
        assert.equal(InspirationCaseSchema.safeParse({ ...manifest, languages: value }).success, false, String(value));
    }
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

test('preview entries validate file, web and command variants', () => {
    const file: InspirationPreviewEntry = {
        type: 'file',
        title: 'Report',
        description: 'Sample report preview',
        path: 'assets/report.html'
    };
    assert.equal(InspirationPreviewEntrySchema.safeParse(file).success, true);
    // 示例文件按扩展名决定预览方式，不支持的扩展名在清单阶段就拒绝
    assert.equal(InspirationPreviewEntrySchema.safeParse({ ...file, path: 'assets/data.json' }).success, true);
    // 图片与 PDF 同样支持内嵌预览；SVG 可以内嵌脚本，不纳入
    assert.equal(InspirationPreviewEntrySchema.safeParse({ ...file, path: 'assets/logo.png' }).success, true);
    assert.equal(InspirationPreviewEntrySchema.safeParse({ ...file, path: 'assets/manual.pdf' }).success, true);
    assert.equal(InspirationPreviewEntrySchema.safeParse({ ...file, path: 'assets/icon.svg' }).success, false);
    assert.equal(InspirationPreviewEntrySchema.safeParse({ ...file, path: 'assets/README' }).success, false);
    assert.equal(InspirationPreviewEntrySchema.safeParse({ ...file, extra: true }).success, false);

    const web: InspirationPreviewEntry = {
        type: 'web',
        title: 'Live',
        description: 'Live site served from the case',
        interpreter: 'node',
        args: 'server.js ${PORT}',
        previewUrl: 'http://${HOST}:${PORT}/'
    };
    assert.equal(InspirationPreviewEntrySchema.safeParse(web).success, true);
    for (const previewUrl of ['http://localhost:18080/index.html', 'http://[::1]:18080/']) {
        assert.equal(InspirationPreviewEntrySchema.safeParse({ ...web, previewUrl }).success, true, previewUrl);
    }
    // 预览服务只能指向回环地址：避免案例把预览页指向任意外部站点
    for (const previewUrl of [
        'https://${HOST}:${PORT}/',
        'http://example.com:8080/',
        'http://127.0.0.1.example.com/',
        'ftp://127.0.0.1/',
        'not a url',
        ''
    ]) {
        assert.equal(InspirationPreviewEntrySchema.safeParse({ ...web, previewUrl }).success, false, previewUrl);
    }
    for (const args of ['server.js ${HOME}', '   ', 'server.js "unterminated']) {
        assert.equal(InspirationPreviewEntrySchema.safeParse({ ...web, args }).success, false, args);
    }
    assert.equal(InspirationPreviewEntrySchema.safeParse({ ...web, interpreter: 'bash' }).success, false);
    assert.equal(InspirationPreviewEntrySchema.safeParse({ ...web, interpreter: 'python' }).success, true);

    const command: InspirationPreviewEntry = {
        type: 'command',
        title: 'Open',
        description: 'Opens the generated report',
        interpreter: 'python',
        args: 'tool.py --verbose'
    };
    assert.equal(InspirationPreviewEntrySchema.safeParse(command).success, true);
    // command 条目与 web 条目同口径，可以引用 ${HOST} / ${PORT}；引号包住的纯空白参数仍不可执行
    for (const args of ['tool.py ${PORT}', 'tool.py ${HOST}']) {
        assert.equal(InspirationPreviewEntrySchema.safeParse({ ...command, args }).success, true, args);
    }
    assert.equal(InspirationPreviewEntrySchema.safeParse({ ...command, args: '   ' }).success, false);
});

test('preview entries are required, bounded and validated inside the manifest', () => {
    for (const previewEntries of [
        [],
        new Array(21).fill({ type: 'file', title: 'Report', description: 'Report preview', path: 'a.md' })
    ]) {
        assert.equal(InspirationCaseSchema.safeParse({ ...createManifest(), previewEntries }).success, false);
    }
});

test('required inputs must ship samples and identifiers stay unique', () => {
    const manifest = createManifest();
    const input = { id: 'source', type: 'file', label: 'Source', required: true } as const;
    assert.equal(InspirationCaseSchema.safeParse({ ...manifest, inputs: [input] }).success, false);
    assert.equal(
        InspirationCaseSchema.safeParse({ ...manifest, inputs: [{ ...input, required: false }] }).success,
        true
    );
    const sample = { ...input, samplePath: 'assets/sample.csv' };
    assert.equal(InspirationCaseSchema.safeParse({ ...manifest, inputs: [sample, sample] }).success, false);
    assert.equal(
        InspirationCaseSchema.safeParse({ ...manifest, outputs: ['report.html', 'report.html'] }).success,
        false
    );
    // outputs 只声明产物路径：格式按扩展名推断，不再接受带 type 字段的旧写法
    assert.equal(
        InspirationCaseSchema.safeParse({
            ...manifest,
            outputs: [{ path: 'report.html', type: 'html' }]
        }).success,
        false
    );
    const template = { entry: 'assets/index.html', files: ['assets/index.html'] };
    assert.equal(
        InspirationCaseSchema.safeParse({
            ...manifest,
            template: { ...template, files: ['assets/index.html', 'assets/index.html'] }
        }).success,
        false
    );
});

test('preview args are split like a command line without a shell', () => {
    assert.deepEqual(splitInspirationPreviewArgs(`server.js --port \${PORT} --name "two words" 'single quoted'`), [
        'server.js',
        '--port',
        '${PORT}',
        '--name',
        'two words',
        'single quoted'
    ]);
    // 双引号内只有 " 与 \ 需要转义；单引号内反斜杠原样保留
    assert.deepEqual(splitInspirationPreviewArgs(`--path "C:\\work \\"dir\\""`), ['--path', 'C:\\work "dir"']);
    assert.deepEqual(splitInspirationPreviewArgs(`--path "C:\\temp\\name"`), ['--path', 'C:\\temp\\name']);
    assert.deepEqual(splitInspirationPreviewArgs(`server.js 'C:\\dir\\file.js'`), ['server.js', 'C:\\dir\\file.js']);
    // 空引号产生空参数；空白两端被忽略
    assert.deepEqual(splitInspirationPreviewArgs(`  server.js "" --name=x\t--flag\n`), [
        'server.js',
        '',
        '--name=x',
        '--flag'
    ]);
    assert.deepEqual(splitInspirationPreviewArgs(`   `), []);
    assert.throws(() => splitInspirationPreviewArgs('server.js "unterminated'), /unterminated/i);
    assert.throws(() => splitInspirationPreviewArgs("server.js 'unterminated"), /unterminated/i);
});

test('preview placeholders are filled with the assigned host and port', () => {
    assert.equal(
        fillInspirationPreviewPlaceholders('http://${HOST}:${PORT}/preview?host=${HOST}', '127.0.0.1', 4321),
        'http://127.0.0.1:4321/preview?host=127.0.0.1'
    );
    assert.equal(fillInspirationPreviewPlaceholders('static/value', '127.0.0.1', 4321), 'static/value');
});

test('preview file types follow the file extension', () => {
    for (const [file, expected] of [
        ['index.html', 'html'],
        ['index.htm', 'html'],
        ['index.HTML', 'html'],
        ['README.md', 'markdown'],
        ['README.markdown', 'markdown'],
        ['notes.txt', 'text'],
        ['notes.text', 'text'],
        ['notes.log', 'text'],
        ['data.json', 'text'],
        ['data.csv', 'csv'],
        ['logo.png', 'image'],
        ['photo.JPG', 'image'],
        ['diagram.webp', 'image'],
        ['manual.pdf', 'pdf'],
        // SVG 可以内嵌脚本，不纳入内嵌图片预览
        ['icon.svg', undefined],
        ['archive.tar.gz', undefined],
        ['README', undefined],
        ['.hidden', undefined]
    ] as const) {
        assert.equal(inspirationPreviewFileTypeFor(file), expected, file);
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
        template: { entry: 'assets/index.html', files: ['assets/index.html'] }
    };
    assert.equal(InspirationCaseSchema.safeParse(template).success, true);
    // template 本身是可选项：不声明模板的案例同样合法
    assert.equal(InspirationCaseSchema.safeParse({ ...template, template: undefined }).success, true);
    assert.equal(
        InspirationCaseSchema.safeParse({ ...template, template: { entry: 'assets/index.html', files: [] } }).success,
        false
    );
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
        // 示例输入与示例预览文件都是必须在包内的资源
        await fs.rm(path.join(root, 'cases', manifest.id, 'assets/sample.csv'));
        await assert.rejects(loadInspirationCatalog(root));
        await fs.writeFile(path.join(root, 'cases', manifest.id, 'assets/sample.csv'), 'value\n1\n');
        await fs.rm(path.join(root, 'cases', manifest.id, 'assets/report.html'));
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
        // Windows 上 junction 的删除是延迟完成的，紧接着删父目录可能报 ENOTEMPTY，交给 rm 自带的重试处理
        await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});

test('localized content follows locale and falls back to English', () => {
    const value = { 'zh-CN': '灵感', 'en-US': 'Inspiration' };
    assert.equal(localizeInspirationText(value, ['zh-CN'], 'zh-CN'), '灵感');
    // 同主语言的地区变体（繁体）复用简体文案
    assert.equal(localizeInspirationText(value, ['zh-CN'], 'zh-TW'), '灵感');
    assert.equal(localizeInspirationText(value, ['zh-CN'], 'en-US'), 'Inspiration');
    assert.equal(localizeInspirationText(value, ['zh-CN'], 'fr-FR'), 'Inspiration');
    assert.equal(localizeInspirationText('Plain', ['zh-CN'], 'fr-FR'), 'Plain');
});

test('localized content falls back to declared languages and then to the first entry', () => {
    const partial = { 'fr-FR': 'Bonjour', 'ja-JP': 'こんにちは' };
    assert.equal(localizeInspirationText(partial, ['ja-JP'], 'de-DE'), 'こんにちは');
    assert.equal(localizeInspirationText(partial, ['xx-XX'], 'de-DE'), 'Bonjour');
    // 语种码比较大小写不敏感
    assert.equal(localizeInspirationText({ 'ZH-cn': '中文' }, ['zh-CN'], 'zh-CN'), '中文');
    assert.equal(localizeInspirationText({ 'fr-FR': 'Bonjour' }, ['fr-FR'], 'FR-fr'), 'Bonjour');
});

test('localized text records validate language codes and size limits', () => {
    assert.equal(InspirationLocalizedTextSchema.safeParse('Plain').success, true);
    assert.equal(InspirationLocalizedTextSchema.safeParse({ 'zh-CN': '中文', 'en-us': 'English' }).success, true);
    for (const value of ['', { 'zh-CN': '' }, { en: 'English' }, { zh_CN: '中文' }, 'x'.repeat(30001)]) {
        assert.equal(InspirationLocalizedTextSchema.safeParse(value).success, false, JSON.stringify(value));
    }
    const tooMany = Object.fromEntries(new Array(21).fill(0).map((_, index) => [`en-${index}`, 'x']));
    assert.equal(InspirationLocalizedTextSchema.safeParse(tooMany).success, false);
});
