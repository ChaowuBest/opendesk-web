import { expect, test } from '@jest/globals';
import {
    fillInspirationPreviewPlaceholders,
    inspirationPreviewFileTypeFor,
    InspirationCaseSchema,
    InspirationCommunityCaseCardSchema,
    InspirationCommunityCaseEntrySchema,
    InspirationPreviewEntrySchema,
    localizeInspirationText,
    splitInspirationPreviewArgs
} from '../../../main/applications/inspiration/common.js';

const localized = (value: string) => ({ 'zh-CN': value, 'en-US': value });
const fileEntry = (path = 'assets/index.html') => ({ type: 'file', path, title: localized('Preview') });

const validManifest = () => ({
    schemaVersion: 1,
    id: 'sample-case',
    version: 1,
    title: localized('Sample case'),
    description: localized('A sample case'),
    category: 'analysis',
    languages: ['zh-CN', 'en-US'],
    author: { name: localized('OpenDesk Team') },
    previewEntries: [fileEntry()],
    recipe: { prompt: localized('Make a report'), agentRef: null, skills: [] },
    inputs: [
        {
            id: 'source',
            type: 'file',
            label: localized('Source'),
            required: true,
            samplePath: 'assets/sample.csv'
        }
    ],
    outputs: [{ path: 'report.html', type: 'html' }]
});

/** 解析失败时返回「路径: 文案」形式的问题列表（可用 pattern 只保留匹配项），成功时返回空数组 */
const issuesOf = (manifest: unknown, pattern?: RegExp) => {
    const result = InspirationCaseSchema.safeParse(manifest);
    if (result.success) return [];
    const issues = result.error.issues.map((issue: any) => `${issue.path.join('.')}: ${issue.message}`);
    return pattern ? issues.filter((issue: string) => pattern.test(issue)) : issues;
};
const manifestWith = (patch: Record<string, unknown>) => ({ ...validManifest(), ...patch });

test('previewEntries accepts file, web and command entries', () => {
    const manifest = manifestWith({
        previewEntries: [
            fileEntry('assets/index.html'),
            fileEntry('assets/notes.md'),
            {
                type: 'web',
                title: localized('Live site'),
                description: localized('Started on demand'),
                interpreter: 'node',
                args: 'serve.mjs --host ${HOST} --port ${PORT}',
                previewUrl: 'http://${HOST}:${PORT}/'
            },
            { type: 'command', title: localized('Open tool'), interpreter: 'python', args: 'open.py report.html' }
        ]
    });
    expect(issuesOf(manifest)).toEqual([]);
    const parsed = InspirationCaseSchema.parse(manifest);
    expect(parsed.previewEntries.map((entry) => entry.type)).toEqual(['file', 'file', 'web', 'command']);
});

test('previewEntries requires between 1 and 20 entries', () => {
    expect(issuesOf(manifestWith({ previewEntries: [] }), /previewEntries/)).not.toEqual([]);
    const twenty = Array.from({ length: 20 }, (_, index) => fileEntry(`assets/file-${index}.html`));
    expect(issuesOf(manifestWith({ previewEntries: twenty }))).toEqual([]);
    const tooMany = Array.from({ length: 21 }, (_, index) => fileEntry(`assets/file-${index}.html`));
    expect(issuesOf(manifestWith({ previewEntries: tooMany }))).not.toEqual([]);
});

test('previewEntries rejects unknown entry types and unknown entry keys', () => {
    expect(
        issuesOf(manifestWith({ previewEntries: [{ type: 'iframe', title: localized('x'), path: 'a.html' }] }))
    ).not.toEqual([]);
    // kind 已移除：预览条目同样不接受多余字段
    expect(issuesOf(manifestWith({ previewEntries: [{ ...fileEntry(), kind: 'browser' }] }))).not.toEqual([]);
    // web 条目必须声明 previewUrl；file 条目不能带 previewUrl
    expect(
        issuesOf(
            manifestWith({
                previewEntries: [{ type: 'web', title: localized('x'), interpreter: 'node', args: 'serve.mjs' }]
            }),
            /previewUrl/
        )
    ).not.toEqual([]);
    expect(
        issuesOf(manifestWith({ previewEntries: [{ ...fileEntry(), previewUrl: 'http://127.0.0.1/' }] }))
    ).not.toEqual([]);
});

test('previewEntries rejects file entries without a supported preview extension', () => {
    for (const path of ['assets/report.pdf', 'assets/tool.exe', 'assets/archive.tar.gz', 'assets/noext', 'a.svg']) {
        const issues = issuesOf(manifestWith({ previewEntries: [{ ...fileEntry(), path }] }));
        expect(issues.some((issue: string) => /supported extension/.test(issue))).toBe(true);
    }
    // 支持的扩展名：html/htm、md/markdown、txt/text/log/json、csv；扩展名大小写不敏感
    for (const path of [
        'a.html',
        'a.htm',
        'a.md',
        'a.markdown',
        'a.txt',
        'a.text',
        'a.log',
        'a.json',
        'a.csv',
        'assets/Report.HTML'
    ]) {
        expect(issuesOf(manifestWith({ previewEntries: [fileEntry(path)] }))).toEqual([]);
    }
});

test('web previewUrl must be a loopback http URL once placeholders are substituted', () => {
    const webEntry = (previewUrl: string) => ({
        type: 'web',
        title: localized('Live'),
        interpreter: 'node' as const,
        args: 'serve.mjs --port ${PORT}',
        previewUrl
    });
    for (const previewUrl of [
        'http://127.0.0.1:${PORT}/',
        'http://localhost:${PORT}/report',
        'http://[::1]:${PORT}/',
        'http://127.0.0.1:8080/'
    ]) {
        expect(issuesOf(manifestWith({ previewEntries: [webEntry(previewUrl)] }))).toEqual([]);
    }
    for (const previewUrl of [
        'https://127.0.0.1:${PORT}/',
        'http://example.com:${PORT}/',
        'http://192.168.1.10:${PORT}/',
        'file:///tmp/preview.html',
        'not a url'
    ]) {
        const issues = issuesOf(manifestWith({ previewEntries: [webEntry(previewUrl)] }));
        expect(issues.some((issue: string) => /loopback/.test(issue))).toBe(true);
    }
});

test('web and command args must name a command and only reference known placeholders', () => {
    const webEntry = (args: string) => ({
        type: 'web',
        title: localized('Live'),
        interpreter: 'node' as const,
        args,
        previewUrl: 'http://127.0.0.1:${PORT}/'
    });
    for (const args of ['', '   ', '${TOKEN} serve.mjs', 'serve.mjs --token ${API_TOKEN}']) {
        expect(issuesOf(manifestWith({ previewEntries: [webEntry(args)] }))).not.toEqual([]);
    }
    const commandEntry = (args: string) => ({
        type: 'command',
        title: localized('Open'),
        interpreter: 'python' as const,
        args
    });
    for (const args of ['', '${TOKEN} open.py']) {
        expect(issuesOf(manifestWith({ previewEntries: [commandEntry(args)] }))).not.toEqual([]);
    }
});

test('web and command args made only of blank quoted tokens are rejected while a blank argument beside a command stays valid', () => {
    const webEntry = (args: string) => ({
        type: 'web',
        title: localized('Live'),
        interpreter: 'node' as const,
        args,
        previewUrl: 'http://127.0.0.1:${PORT}/'
    });
    const commandEntry = (args: string) => ({
        type: 'command',
        title: localized('Open'),
        interpreter: 'python' as const,
        args
    });
    // 引号包住的纯空白与空引号会被切成 token（因此不是「空字符串」），但没有任何一个是可执行的命令
    const blankOnly = ['"   "', "'   '", '""', "''", '"   " ""', '"  " \'  \''];
    for (const entry of [webEntry, commandEntry]) {
        for (const args of blankOnly) {
            expect(issuesOf(manifestWith({ previewEntries: [entry(args)] }), /must contain a command/)).not.toEqual([]);
            expect(InspirationPreviewEntrySchema.safeParse(entry(args)).success).toBe(false);
        }
    }
    // 空白参数与真实命令混用时保持有效：空白参数本身是合法的命令行参数
    for (const args of ['serve.mjs "   "', 'serve.mjs ""', "serve.mjs --title '  ' --port ${PORT}"]) {
        expect(issuesOf(manifestWith({ previewEntries: [webEntry(args)] }))).toEqual([]);
    }
    for (const args of ['open.py "" report.html', "open.py '   ' report.html"]) {
        expect(issuesOf(manifestWith({ previewEntries: [commandEntry(args)] }))).toEqual([]);
    }
});

test('command entries cannot reference the preview HOST or PORT placeholders', () => {
    const commandEntry = (args: string) => ({
        type: 'command',
        title: localized('Open'),
        interpreter: 'node' as const,
        args
    });
    // 一次性命令没有预览服务可连：HOST / PORT 对它没有意义
    for (const args of ['open.mjs http://${HOST}:${PORT}/', 'open.mjs --port ${PORT}', 'open.mjs ${HOST}']) {
        const issues = issuesOf(manifestWith({ previewEntries: [commandEntry(args)] }));
        expect(issues.some((issue: string) => /cannot reference \$\{HOST\} or \$\{PORT\}/.test(issue))).toBe(true);
    }
    expect(issuesOf(manifestWith({ previewEntries: [commandEntry('open.mjs --report report.html')] }))).toEqual([]);
});

test('author is required, institution is optional and legacy or unknown keys are rejected', () => {
    const { author, ...withoutAuthor } = validManifest();
    expect(issuesOf(withoutAuthor, /author/)).not.toEqual([]);

    expect(issuesOf(manifestWith({ author: { name: localized('Jane') } }))).toEqual([]);
    expect(issuesOf(manifestWith({ author: { name: 'Jane Doe', homepage: 'https://example.com/jane' } }))).toEqual([]);
    expect(
        issuesOf(manifestWith({ institution: { name: localized('Example Lab'), homepage: 'https://lab.example.com' } }))
    ).toEqual([]);
    expect(issuesOf(manifestWith({ institution: { name: localized('Example Lab') } }))).toEqual([]);

    // 旧版 author.source 已移除；主页必须是 http(s) 地址
    expect(issuesOf(manifestWith({ author: { name: 'Jane', source: 'builtin' } }), /source|unrecognized/i)).not.toEqual(
        []
    );
    expect(issuesOf(manifestWith({ author: { name: 'Jane', homepage: 'ftp://example.com' } }))).not.toEqual([]);
    expect(issuesOf(manifestWith({ author: { name: 'Jane' }, institution: { name: 'Lab', extra: true } }))).not.toEqual(
        []
    );
    // kind 已由 template 是否存在区分，不再接受
    expect(issuesOf(manifestWith({ kind: 'template' }))).not.toEqual([]);
    expect(issuesOf(manifestWith({ unknownKey: true }))).not.toEqual([]);
});

test('a template is inferred from the template block instead of a kind flag', () => {
    const template = { entry: 'assets/index.html', files: ['assets/index.html'] };
    expect(issuesOf(manifestWith({ template }))).toEqual([]);
    expect(
        issuesOf(
            manifestWith({
                template: { entry: 'assets/missing.html', files: ['assets/index.html'] }
            }),
            /Template entry must be listed in files/
        )
    ).not.toEqual([]);
});

test('required inputs must declare a sample file while optional inputs need not', () => {
    const { samplePath, ...withoutSample } = validManifest().inputs[0];
    expect(issuesOf(manifestWith({ inputs: [withoutSample] }), /Required inputs must declare samplePath/)).not.toEqual(
        []
    );
    expect(issuesOf(manifestWith({ inputs: [{ ...withoutSample, required: false }] }))).toEqual([]);
    expect(issuesOf(manifestWith({ inputs: [{ ...withoutSample, samplePath }] }))).toEqual([]);
});

test('languages default to Chinese and must be well-formed unique language tags', () => {
    const { languages, ...withoutLanguages } = validManifest();
    expect(InspirationCaseSchema.parse(withoutLanguages).languages).toEqual(['zh-CN']);
    for (const languages of [[], ['english'], ['zh-CN', 'ZH-cn'], ['en']]) {
        expect(issuesOf({ ...withoutLanguages, languages })).not.toEqual([]);
    }
});

test('community entries accept an optional thumbnailUrl but no legacy kind', () => {
    const entry = {
        id: 'community-case',
        version: 1,
        title: localized('Community case'),
        description: localized('A community case'),
        category: 'analysis',
        languages: ['zh-CN'],
        downloadUrl: 'https://example.com/community-case-v1.zip',
        sha256: 'a'.repeat(64)
    };
    expect(InspirationCommunityCaseEntrySchema.safeParse(entry).success).toBe(true);
    expect(
        InspirationCommunityCaseEntrySchema.safeParse({
            ...entry,
            thumbnailUrl: 'https://example.com/thumbnails/community-case.png'
        }).success
    ).toBe(true);
    expect(InspirationCommunityCaseEntrySchema.safeParse({ ...entry, kind: 'recipe' }).success).toBe(false);
    // 缩略图是主进程预取后内联到卡片上的，清单条目本身不能携带
    expect(
        InspirationCommunityCaseEntrySchema.safeParse({ ...entry, thumbnail: 'data:image/png;base64,AA' }).success
    ).toBe(false);

    // 渲染层拿到的卡片 = 清单条目 + 可选 thumbnail（data URL）
    expect(InspirationCommunityCaseCardSchema.safeParse(entry).success).toBe(true);
    expect(
        InspirationCommunityCaseCardSchema.safeParse({ ...entry, thumbnail: 'data:image/png;base64,AA' }).success
    ).toBe(true);
    expect(InspirationCommunityCaseCardSchema.safeParse({ ...entry, kind: 'recipe' }).success).toBe(false);
});

test('localizeInspirationText resolves the interface language in a deterministic order', () => {
    // 单一字符串原样返回
    expect(localizeInspirationText('Plain title', ['zh-CN'], 'zh-CN')).toBe('Plain title');
    // 1. 精确匹配（语种码大小写不敏感）
    expect(localizeInspirationText({ 'de-DE': 'de', 'en-US': 'en' }, ['de-DE'], 'en-us')).toBe('en');
    // 2. 同主语言的其它地区变体优先于 en-US
    expect(localizeInspirationText({ 'zh-CN': '简体', 'en-US': 'English' }, ['zh-CN', 'en-US'], 'zh-TW')).toBe('简体');
    expect(localizeInspirationText({ 'zh-CN': '简体', 'en-US': 'English' }, ['zh-CN', 'en-US'], 'zh')).toBe('简体');
    // 3. en-US 兜底优先于案例声明的其它语言
    expect(localizeInspirationText({ 'de-DE': 'de', 'en-US': 'en' }, ['de-DE'], 'fr-FR')).toBe('en');
    // 4. 没有 en-US 时取案例声明语言中首个有文案的
    expect(localizeInspirationText({ 'de-DE': 'de', 'ja-JP': 'ja' }, ['ja-JP', 'de-DE'], 'fr-FR')).toBe('ja');
    expect(localizeInspirationText({ 'de-DE': 'de', 'ja-JP': 'ja' }, ['ko-KR', 'de-DE'], 'fr-FR')).toBe('de');
    // 5. 声明语言都取不到时退回映射中的首个文案
    expect(localizeInspirationText({ 'de-DE': 'de', 'fr-FR': 'fr' }, ['ko-KR'], 'ja-JP')).toBe('de');
    expect(localizeInspirationText({}, ['ko-KR'], 'ja-JP')).toBe('');
});

test('splitInspirationPreviewArgs splits on whitespace and honours quotes without a shell', () => {
    expect(splitInspirationPreviewArgs('')).toEqual([]);
    expect(splitInspirationPreviewArgs('   serve.mjs   --port 8080  ')).toEqual(['serve.mjs', '--port', '8080']);
    // 单引号内原样保留：反斜杠不转义
    expect(splitInspirationPreviewArgs("open.py 'my report.html'")).toEqual(['open.py', 'my report.html']);
    expect(splitInspirationPreviewArgs("run 'a\\b'")).toEqual(['run', 'a\\b']);
    // 双引号内仅 \" 与 \\ 是转义，其余反斜杠原样保留；空引号是空参数
    expect(splitInspirationPreviewArgs('run "my file.txt" "a\\"b" "c\\\\d" "e\\nx" ""')).toEqual([
        'run',
        'my file.txt',
        'a"b',
        'c\\d',
        'e\\nx',
        ''
    ]);
    // 引号可以出现在参数中间；不在引号内的引号字符会开启新的引号段
    expect(splitInspirationPreviewArgs('--title=Weekly "report"')).toEqual(['--title=Weekly', 'report']);
    // 未闭合的引号直接报错，不猜测作者意图
    expect(() => splitInspirationPreviewArgs('serve.mjs "unterminated')).toThrow(/unterminated quote/i);
    expect(() => splitInspirationPreviewArgs("serve.mjs 'unterminated")).toThrow(/unterminated quote/i);
});

test('fillInspirationPreviewPlaceholders substitutes host and port everywhere', () => {
    expect(fillInspirationPreviewPlaceholders('http://${HOST}:${PORT}/?h=${HOST}', '127.0.0.1', 4173)).toBe(
        'http://127.0.0.1:4173/?h=127.0.0.1'
    );
    expect(fillInspirationPreviewPlaceholders('serve.mjs --port ${PORT}', '127.0.0.1', 4173)).toBe(
        'serve.mjs --port 4173'
    );
    expect(fillInspirationPreviewPlaceholders('${OTHER}', '127.0.0.1', 4173)).toBe('${OTHER}');
});

test('inspirationPreviewFileTypeFor maps extensions to preview types', () => {
    expect(inspirationPreviewFileTypeFor('assets/index.html')).toBe('html');
    expect(inspirationPreviewFileTypeFor('index.htm')).toBe('html');
    expect(inspirationPreviewFileTypeFor('assets/Report.HTML')).toBe('html');
    expect(inspirationPreviewFileTypeFor('README.md')).toBe('markdown');
    expect(inspirationPreviewFileTypeFor('notes.markdown')).toBe('markdown');
    expect(inspirationPreviewFileTypeFor('debug.log')).toBe('text');
    expect(inspirationPreviewFileTypeFor('data.json')).toBe('text');
    expect(inspirationPreviewFileTypeFor('notes.txt')).toBe('text');
    expect(inspirationPreviewFileTypeFor('notes.text')).toBe('text');
    expect(inspirationPreviewFileTypeFor('data.csv')).toBe('csv');
    // 不支持预览的扩展名与无扩展名文件返回 undefined
    expect(inspirationPreviewFileTypeFor('report.pdf')).toBeUndefined();
    expect(inspirationPreviewFileTypeFor('archive.tar.gz')).toBeUndefined();
    expect(inspirationPreviewFileTypeFor('assets/index')).toBeUndefined();
});
