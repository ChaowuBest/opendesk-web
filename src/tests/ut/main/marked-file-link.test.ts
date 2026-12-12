import { describe, expect, test } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { Marked } from 'marked';
import {
    fileLinkExtension,
    setRenderWorkspace,
    resolveFilePath,
    parseFileReference,
    parseLineAnchor
} from '../../../main/utils/marked-file-link.js';
import { marked as messagesMarked } from '../../../main/aikernel/messages.js';

// ── Integration tests with Marked ──────────────────────────────────

function setupMarked(tmpDir: string): Marked {
    setRenderWorkspace(tmpDir);
    const marked = new Marked();
    marked.use(fileLinkExtension);
    return marked;
}

describe('messages marked: 文件链接渲染为非导航按钮', () => {
    test('file links are non-navigation buttons, including encoded file URLs and line ranges', async () => {
        const html = await messagesMarked.parse('[report.ts:12-20](file:///tmp/report%20%231.ts#L12-L20)');
        expect(html).toMatch(/<button type="button" class="od-file-pill"/);
        expect(html.includes('data-open-preview="/tmp/report #1.ts"')).toBeTruthy();
        expect(html.includes('data-preview-line="12"')).toBeTruthy();
        expect(html.includes('od-file-pill-line">:12-20</span>')).toBeTruthy();
        expect(html.includes('href=')).toBeFalsy();
    });
});

describe('resolveFilePath', () => {
    test('resolveFilePath: returns absolute path when file exists (absolute input)', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const filePath = path.join(tmp, 'main.ts');
            fs.writeFileSync(filePath, 'export {};');
            setRenderWorkspace(tmp);
            expect(resolveFilePath(filePath)).toBe(filePath);
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('resolveFilePath: resolves relative path against workspace', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.writeFileSync(path.join(tmp, 'main.ts'), 'export {};');
            setRenderWorkspace(tmp);
            expect(resolveFilePath('main.ts')).toBe(path.join(tmp, 'main.ts'));
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    // 渲染阶段零 IO：resolveFilePath 只做纯字符串解析，不校验存在性。
    // "看似路径实则不存在"允许误报，由前端点击时校验并提示。

    test('resolveFilePath: returns resolved path even when file does not exist', () => {
        setRenderWorkspace('/tmp');
        expect(resolveFilePath('/nonexistent/path/file.ts')).toBe('/nonexistent/path/file.ts');
        setRenderWorkspace(null);
    });

    test('resolveFilePath: returns resolved path for directories', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            expect(resolveFilePath(tmp)).toBe(tmp);
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('resolveFilePath: resolves relative path against workspace', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.writeFileSync(path.join(tmp, 'main.ts'), 'export {};');
            setRenderWorkspace(tmp);
            expect(resolveFilePath('main.ts')).toBe(path.join(tmp, 'main.ts'));
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('resolveFilePath: returns null for URLs', () => {
        expect(resolveFilePath('https://example.com/file.ts')).toBeNull();
    });

    test('resolveFilePath: returns null for hash links', () => {
        expect(resolveFilePath('#section')).toBeNull();
    });

    test('resolveFilePath: returns null for paths containing ellipsis', () => {
        setRenderWorkspace('/tmp');
        expect(resolveFilePath('…\\agent.ts')).toBeNull();
        expect(resolveFilePath('src/…/utils.ts')).toBeNull();
        expect(resolveFilePath('D:\\proj\\…\\main.ts')).toBeNull();
        setRenderWorkspace(null);
    });

    test('resolveFilePath: returns null for empty string', () => {
        expect(resolveFilePath('')).toBeNull();
    });

    test('resolveFilePath: 虚拟盘符视图路径在 Windows 上还原为宿主路径', () => {
        // 模型从 bash 环境抄来 "/c/Projects/..."（或 WSL 的 "/mnt/c/..."）时，pill 必须存宿主
        // 路径 C:/Projects/...，否则点击时的存在性校验会按"当前盘根目录下的 c 目录"解析，
        // 误弹「文件不存在」。
        const cases: [string, string][] = [
            ['/c/Projects/demo/src/main.ts', 'C:/Projects/demo/src/main.ts'],
            ['/mnt/c/Projects/demo/src/main.ts', 'C:/Projects/demo/src/main.ts']
        ];
        for (const [input, expected] of cases) {
            const resolved = resolveFilePath(input);
            if (process.platform === 'win32') {
                expect(resolved).toBe(expected);
            } else {
                // POSIX 上这些是真实绝对路径，不能被改写成 "C:/..."
                expect(resolved).toBe(input);
            }
        }
    });
});

// ── tokenizer hardening ─────────────────────────────────────────────

describe('tokenizer hardening', () => {
    test('plain text: domain-like token stays plain text', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const marked = setupMarked(tmp);
            const html = marked.parse('Visit docs.example.com/guide/setup.md for info.') as string;
            // path-like text must not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            // text must be preserved
            expect(html.includes('docs.example.com/guide/setup.md')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});

// ── 仅 markdown 链接渲染为 pill ─────────────────────────────────────
// 真实案例（task_mtx6k01g_9aw1）：模型在正文/codespan 里写的裸文件名
// （`previewer.ts`）与点分标识符（`context.mock`）曾被按 workspace 根目录
// 解析成必然不存在的胶囊，点击即弹"文件不存在"。现约定：只有显式的
// [...]() 链接才转换为 pill，纯文本、codespan、围栏代码块一律不解析。

describe('仅 markdown 链接渲染为 pill', () => {
    test('plain text: existing file path stays plain text', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'utils.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('See src/utils.ts for details.') as string;
            // plain text path must not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            // path text must be preserved
            expect(html.includes('src/utils.ts')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('plain text: absolute file path stays plain text', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const absPath = path.join(tmp, 'main.ts');
            fs.writeFileSync(absPath, 'export {};');
            const marked = setupMarked(tmp);
            const textPath = absPath.replaceAll('\\', '/');
            const html = marked.parse(`Check ${textPath} now.`) as string;
            // plain text path must not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            // path text must be preserved
            expect(html.includes(textPath)).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('plain text: nonexistent path-like text stays plain text', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const marked = setupMarked(tmp);
            const html = marked.parse('See src/nonexistent.ts for details.') as string;
            // path-like text should stay plain text
            expect(html.includes('od-file-pill')).toBeFalsy();
            // path text must be preserved
            expect(html.includes('src/nonexistent.ts')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('codespan: existing file path stays as code', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'utils.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('Run `src/utils.ts` now.') as string;
            // codespan must not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            // codespan stays as inline code
            expect(html.includes('<code>')).toBeTruthy();
            // path text must be preserved
            expect(html.includes('src/utils.ts')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('codespan: non-file text stays as code', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const marked = setupMarked(tmp);
            const html = marked.parse('Run `npm install` now.') as string;
            expect(html.includes('od-file-pill')).toBeFalsy();
            expect(html.includes('<code>')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('plain text: URLs stay plain text', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const marked = setupMarked(tmp);
            const html = marked.parse('Visit https://example.com/file.ts for info.') as string;
            expect(html.includes('od-file-pill')).toBeFalsy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('plain text: multiple file paths stay plain text', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'main.ts'), 'export {};');
            fs.writeFileSync(path.join(tmp, 'src', 'utils.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('See src/main.ts and src/utils.ts.') as string;
            // plain text must not produce pills
            expect((html.match(/data-open-preview/g) || []).length).toBe(0);
            // text must be preserved
            expect(html.includes('src/main.ts') && html.includes('src/utils.ts')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: pill contains file icon SVG', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'main.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('[main.ts](src/main.ts)') as string;
            expect(html.includes('od-file-pill-icon')).toBeTruthy();
            expect(html.includes('<svg')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: renders link to existing file as pill', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'utils.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('[utils.ts](src/utils.ts)') as string;
            expect(html).toMatch(/<button type="button" class="od-file-pill"/);
            expect(html.includes('data-open-preview')).toBeTruthy();
            expect(html.includes('href=')).toBeFalsy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: renders OpenDesk skill links as skill pills', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const marked = setupMarked(tmp);
            const html = marked.parse('[calendar](opendesk-skill:calendar/calendar)') as string;
            expect(html.includes('<button type="button" class="od-skill-pill"')).toBeTruthy();
            expect(html.includes('data-skill-bundle="calendar"')).toBeTruthy();
            expect(html.includes('data-skill-name="calendar"')).toBeTruthy();
            expect(html.includes('od-skill-pill-icon')).toBeTruthy();
            expect(html.includes('data-open-preview')).toBeFalsy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: renders directory link as pill (existence validated at click time)', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const marked = setupMarked(tmp);
            const html = marked.parse(`[root](${tmp})`) as string;
            // path-like href renders as pill; existence is validated on click
            expect(html.includes('od-file-pill')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: renders link with custom label as pill', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'utils.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('[click here](src/utils.ts)') as string;
            expect(html.includes('od-file-pill')).toBeTruthy();
            expect(html.includes('click here')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: does not render URL links as pills', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const marked = setupMarked(tmp);
            const html = marked.parse('[example](https://example.com)') as string;
            expect(html.includes('od-file-pill')).toBeFalsy();
            expect(html.includes('<a')).toBeTruthy();
            expect(html.includes('href="https://example.com"')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: renders path-like hrefs as pills even if file does not exist', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const marked = setupMarked(tmp);
            const html = marked.parse('[missing](src/nonexistent.ts)') as string;
            // link with path-like href should render as pill (click-time validation)
            expect(html.includes('od-file-pill')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('plain text: file path at end of sentence stays plain text', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'utils.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('Check src/utils.ts.') as string;
            // plain text path must not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            // path text must be preserved
            expect(html.includes('src/utils.ts')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('plain text: file path followed by comma stays plain text', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'utils.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('Check src/utils.ts, then continue.') as string;
            // plain text path must not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            // path text must be preserved
            expect(html.includes('src/utils.ts')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('plain text: file path in parentheses stays plain text', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'utils.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('(see src/utils.ts)') as string;
            // plain text path must not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            // path text must be preserved
            expect(html.includes('src/utils.ts')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('edge case: does not affect code blocks', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'utils.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('```\nsrc/utils.ts\n```') as string;
            expect(html.includes('od-file-pill')).toBeFalsy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: path with multiple dots in filename renders pill', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'test.spec.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('[test.spec.ts](src/test.spec.ts)') as string;
            expect(html.includes('od-file-pill')).toBeTruthy();
            expect(html).toMatch(/data-open-preview="[^"]*test\.spec\.ts"/);
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('plain text: path with spaces stays plain text', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'My Documents'));
            fs.writeFileSync(path.join(tmp, 'My Documents', 'report.pptx'), 'dummy');
            const marked = setupMarked(tmp);
            const html = marked.parse('See My Documents/report.pptx for details.') as string;
            // plain text path must not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            // path text must be preserved
            expect(html.includes('My Documents/report.pptx')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('plain text: absolute path with spaces stays plain text', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const dir = path.join(tmp, 'Documents', 'Opendesk AI');
            fs.mkdirSync(dir, { recursive: true });
            const filePath = path.join(dir, 'dev.pptx');
            fs.writeFileSync(filePath, 'dummy');
            const marked = setupMarked(tmp);
            const textPath = filePath.replaceAll('\\', '/');
            const html = marked.parse(`Check ${textPath} now.`) as string;
            // plain text path must not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            // path text must be preserved
            expect(html.includes(textPath)).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: URL-encoded href with spaces is decoded', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'My Documents'));
            fs.writeFileSync(path.join(tmp, 'My Documents', 'report.pptx'), 'dummy');
            const marked = setupMarked(tmp);
            const html = marked.parse('[report](My%20Documents/report.pptx)') as string;
            // should decode %20 and match file
            expect(html.includes('od-file-pill')).toBeTruthy();
            expect(html.includes('data-open-preview')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: #L anchor works with %20-encoded spaces', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'My Documents'));
            const filePath = path.join(tmp, 'My Documents', 'report.pptx');
            fs.writeFileSync(filePath, 'dummy');
            const marked = setupMarked(tmp);
            const html = marked.parse('[report:3](My%20Documents/report.pptx#L3)') as string;
            // anchor must be parsed after %20 decoding
            expect(html.includes('od-file-pill')).toBeTruthy();
            expect(html.includes(`data-open-preview="${filePath}"`)).toBeTruthy();
            expect(html.includes('data-preview-line="3"')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: angle-bracket destination with spaces and #L anchor', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'My Docs'));
            const filePath = path.join(tmp, 'My Docs', 'report.pptx');
            fs.writeFileSync(filePath, 'dummy');
            const marked = setupMarked(tmp);
            const html = marked.parse('[report:3](<My Docs/report.pptx#L3>)') as string;
            // angle-bracket destination must support spaces
            expect(html.includes('od-file-pill')).toBeTruthy();
            expect(html.includes(`data-open-preview="${filePath}"`)).toBeTruthy();
            expect(html.includes('data-preview-line="3"')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});

// ── File path + line reference parsing ───────────────────────────────

describe('文件路径 + 行号引用解析', () => {
    test('parseFileReference: strips trailing line number', () => {
        expect(parseFileReference('/path/to/file.ts:134')).toEqual({
            filePath: '/path/to/file.ts',
            line: 134
        });
    });

    test('parseFileReference: strips line and column', () => {
        expect(parseFileReference('/path/to/file.ts:12:8')).toEqual({
            filePath: '/path/to/file.ts',
            line: 12
        });
    });

    test('parseFileReference: returns null line when no suffix', () => {
        expect(parseFileReference('/path/to/file.ts')).toEqual({
            filePath: '/path/to/file.ts',
            line: null
        });
    });

    test('parseFileReference: returns null line for URL', () => {
        expect(parseFileReference('https://example.com/file.ts')).toEqual({
            filePath: 'https://example.com/file.ts',
            line: null
        });
    });

    test('parseFileReference: returns null line for non-numeric suffix', () => {
        expect(parseFileReference('/path/to/file.ts:abc')).toEqual({
            filePath: '/path/to/file.ts:abc',
            line: null
        });
    });

    test('parseFileReference: returns null line for zero line number', () => {
        expect(parseFileReference('/path/to/file.ts:0')).toEqual({
            filePath: '/path/to/file.ts:0',
            line: null
        });
    });

    test('markdown link: renders link with line number as pill with data-preview-line', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'utils.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('[utils.ts](src/utils.ts:134)') as string;
            expect(html.includes('od-file-pill')).toBeTruthy();
            expect(html.includes('data-open-preview')).toBeTruthy();
            expect(html.includes('data-preview-line="134"')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('plain text: path with line number stays plain text', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'utils.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('See src/utils.ts:134 for details.') as string;
            // plain text path must not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            // path and line text must be preserved
            expect(html.includes('src/utils.ts:134')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: pill without line number has no data-preview-line', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'utils.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('[utils.ts](src/utils.ts)') as string;
            expect(html.includes('od-file-pill')).toBeTruthy();
            expect(html.includes('data-preview-line')).toBeFalsy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('codespan: path with line number stays as code', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'utils.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('See `src/utils.ts:134` for details.') as string;
            // codespan must not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            // codespan stays as inline code
            expect(html.includes('<code>')).toBeTruthy();
            // path and line text must be preserved
            expect(html.includes('src/utils.ts:134')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('codespan: absolute path with line number stays as code', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const absPath = path.join(tmp, 'main.ts');
            fs.writeFileSync(absPath, 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse(`See \`${absPath}:3\` now.`) as string;
            // codespan must not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            // codespan stays as inline code
            expect(html.includes('<code>')).toBeTruthy();
            // path and line text must be preserved
            expect(html.includes(`${absPath}:3`)).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});

// ── #L line anchor hrefs (markdown links) ────────────────────────────

describe('#L 行锚点 href（markdown 链接）', () => {
    test('parseLineAnchor: parses single line anchor', () => {
        expect(parseLineAnchor('src/utils.ts#L134')).toEqual({
            filePath: 'src/utils.ts',
            line: 134,
            lineEnd: null
        });
    });

    test('parseLineAnchor: parses line range anchor', () => {
        expect(parseLineAnchor('src/utils.ts#L12-20')).toEqual({
            filePath: 'src/utils.ts',
            line: 12,
            lineEnd: 20
        });
    });

    test('parseLineAnchor: parses GitHub-style range anchor with second L', () => {
        expect(parseLineAnchor('src/utils.ts#L12-L20')).toEqual({
            filePath: 'src/utils.ts',
            line: 12,
            lineEnd: 20
        });
    });

    test('parseLineAnchor: returns null without anchor', () => {
        expect(parseLineAnchor('src/utils.ts')).toBeNull();
    });

    test('parseLineAnchor: returns null for non-line anchor', () => {
        expect(parseLineAnchor('src/utils.ts#section')).toBeNull();
    });

    test('parseLineAnchor: returns null for zero line anchor', () => {
        expect(parseLineAnchor('src/utils.ts#L0')).toBeNull();
    });

    test('parseLineAnchor: drops reversed range', () => {
        expect(parseLineAnchor('src/utils.ts#L20-L5')).toEqual({
            filePath: 'src/utils.ts',
            line: 20,
            lineEnd: null
        });
    });

    test('parseLineAnchor: collapses single-line range', () => {
        expect(parseLineAnchor('src/utils.ts#L5-L5')).toEqual({
            filePath: 'src/utils.ts',
            line: 5,
            lineEnd: null
        });
    });

    test('markdown link: #L anchor renders pill with line badge and clean path', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            const filePath = path.join(tmp, 'src', 'utils.ts');
            fs.writeFileSync(filePath, 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('[utils.ts](src/utils.ts#L134)') as string;
            expect(html.includes('od-file-pill')).toBeTruthy();
            // anchor must be stripped from the opened path
            expect(html.includes(`data-open-preview="${filePath}"`)).toBeTruthy();
            expect(html.includes('data-preview-line="134"')).toBeTruthy();
            expect(html.includes('od-file-pill-line">:134')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: #L range anchor renders range badge', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'utils.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('[utils.ts](src/utils.ts#L12-20)') as string;
            expect(html.includes('od-file-pill')).toBeTruthy();
            expect(html.includes('data-preview-line="12"')).toBeTruthy();
            expect(html.includes('od-file-pill-line">:12-20')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: ranged label with start-only anchor keeps full range', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'utils.ts'), 'export {};');
            const marked = setupMarked(tmp);
            // ZCode 风格：文字带起止区间，锚点只带起始行；区间信息不能丢失，也不能重复展示
            const html = marked.parse('[utils.ts:12-20](src/utils.ts#L12)') as string;
            expect(html.includes('data-preview-line="12"')).toBeTruthy();
            expect(html.includes('od-file-pill-line">:12-20')).toBeTruthy();
            // label range must not duplicate with href badge
            expect(html.includes(':12-20:12')).toBeFalsy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: reversed range in label falls back to single line badge', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'utils.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('[utils.ts:12-5](src/utils.ts#L12)') as string;
            expect(html.includes('data-preview-line="12"')).toBeTruthy();
            // invalid range must collapse to single line
            expect(html.includes('od-file-pill-line">:12</span>')).toBeTruthy();
            expect(html.includes(':12-5')).toBeFalsy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: legacy href line suffix is not duplicated in label', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'utils.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('[utils.ts:134](src/utils.ts:134)') as string;
            expect(html.includes('od-file-pill')).toBeTruthy();
            expect(html.includes('data-preview-line="134"')).toBeTruthy();
            expect(html.includes(':134:134')).toBeFalsy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: backslash absolute href with #L anchor renders pill', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const absPath = path.join(tmp, 'main.ts');
            fs.writeFileSync(absPath, 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse(`[main.ts](${absPath}#L3)`) as string;
            expect(html.includes('od-file-pill')).toBeTruthy();
            expect(html.includes(`data-open-preview="${absPath}"`)).toBeTruthy();
            expect(html.includes('data-preview-line="3"')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: URL href with #L anchor stays a normal link', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const marked = setupMarked(tmp);
            const html = marked.parse('[example](https://example.com/file.ts#L2)') as string;
            expect(html.includes('od-file-pill')).toBeFalsy();
            expect(html.includes('href="https://example.com/file.ts#L2"')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('plain text: ellipsis-abbreviated path stays plain text', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const marked = setupMarked(tmp);
            const html = marked.parse('See src/…/utils.ts for details.') as string;
            // ellipsis-abbreviated path must not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('codespan: ellipsis-abbreviated path stays as code', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const marked = setupMarked(tmp);
            const html = marked.parse('打开 `…\\agent.ts` 查看。') as string;
            // ellipsis-abbreviated path must not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            expect(html.includes('<code>')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('markdown link: ellipsis href renders as normal link, not pill', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const marked = setupMarked(tmp);
            const html = marked.parse('[agent.ts](src/…/agent.ts)') as string;
            // ellipsis href must not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            // marked 默认渲染器会对 href 做 percent-encode（… → %E2%80%A6）
            expect(html.includes('<a href="src/%E2%80%A6/agent.ts"')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});

// ── POSIX-style drive-root paths (/C:/...) ───────────────────────────

describe('POSIX 风格盘符根路径（/C:/...）', () => {
    test('resolveFilePath: normalizes POSIX-style drive-root path (/C:/...)', () => {
        setRenderWorkspace(null);
        expect(resolveFilePath('/C:/Projects/OpenDesk-ohos/ohos_hap/build_hap.py')).toBe(
            'C:/Projects/OpenDesk-ohos/ohos_hap/build_hap.py'
        );
    });

    test('resolveFilePath: normalizes lowercase drive-root path and backslash form', () => {
        setRenderWorkspace(null);
        expect(resolveFilePath('/c:/Users/me/file.ts')).toBe('c:/Users/me/file.ts');
        expect(resolveFilePath('/C:\\Users\\me\\file.ts')).toBe('C:\\Users\\me\\file.ts');
    });

    test('resolveFilePath: POSIX absolute paths are not affected', () => {
        setRenderWorkspace(null);
        expect(resolveFilePath('/home/user/file.ts')).toBe('/home/user/file.ts');
        // 盘符必须为单字母，多段名（如 /cc:/）不是盘符根路径
        expect(resolveFilePath('/cc:/file.ts')).toBe('/cc:/file.ts');
    });

    test('markdown link: POSIX-style drive-root href with #L anchor renders normalized pill', () => {
        const marked = setupMarked('C:/Projects/OpenDesk-ohos/ohos_hap');
        const html = marked.parse(
            '[build_hap.py:1938-1954](/C:/Projects/OpenDesk-ohos/ohos_hap/build_hap.py#L1938-L1954)'
        ) as string;
        // drive-root href should render as pill
        expect(html.includes('od-file-pill')).toBeTruthy();
        // leading slash before the drive letter must be stripped
        expect(html.includes('data-open-preview="C:/Projects/OpenDesk-ohos/ohos_hap/build_hap.py"')).toBeTruthy();
        expect(html.includes('data-preview-line="1938"')).toBeTruthy();
        expect(html.includes('od-file-pill-line">:1938-1954')).toBeTruthy();
    });

    test('plain text: path with line suffix stays plain text', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            fs.writeFileSync(path.join(tmp, 'src', 'utils.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('See src/utils.ts:134 for details.') as string;
            expect(html.includes('od-file-pill')).toBeFalsy();
            expect(html.includes('od-file-pill-line')).toBeFalsy();
            expect(html.includes('src/utils.ts:134')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});

// ── fenced code block integration (messages.ts marked) ───────────────

describe('围栏代码块集成（messages.ts marked）', () => {
    test('fenced code block: single file path stays as code block (messages marked)', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const absPath = path.join(tmp, 'main.ts');
            fs.writeFileSync(absPath, 'export {};');
            setRenderWorkspace(tmp);
            const html = messagesMarked.parse('```\n' + absPath + ':3\n```') as string;
            // fenced block with a single path must stay a code block
            expect(html.includes('od-file-pill')).toBeFalsy();
            expect(html.includes('code-block-wrapper')).toBeTruthy();
            // path and line text must be preserved
            expect(html.includes(`${absPath}:3`)).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('fenced code block: multi-line code stays as code block (messages marked)', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.writeFileSync(path.join(tmp, 'main.ts'), 'export {};');
            setRenderWorkspace(tmp);
            const html = messagesMarked.parse('```js\nconsole.log(1);\n```') as string;
            expect(html.includes('code-block-wrapper')).toBeTruthy();
            expect(html.includes('od-file-pill')).toBeFalsy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('indented code block: single file path stays as code block (messages marked)', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const absPath = path.join(tmp, 'main.ts');
            fs.writeFileSync(absPath, 'export {};');
            setRenderWorkspace(tmp);
            const html = messagesMarked.parse('    ' + absPath) as string;
            expect(html.includes('code-block-wrapper')).toBeTruthy();
            expect(html.includes('od-file-pill')).toBeFalsy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});

// ── 误报胶囊治理（历史案例回归）──────────────────────────────────────
// 真实案例（task_mtx6k01g_9aw1）：模型在 codespan 里写 `previewer.ts`、
// `SemanticSearchTool.isAvailable` 等裸名/标识符，曾被按 workspace 根目录
// 解析成必然不存在的胶囊，点击即弹"文件不存在"。codespan 现已不再解析。

describe('误报胶囊治理（历史案例回归）', () => {
    test('codespan: bare filename without directory stays as code even if it exists at workspace root', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.writeFileSync(path.join(tmp, 'previewer.ts'), 'export {};');
            const marked = setupMarked(tmp);
            const html = marked.parse('未夹带：`previewer.ts` 仍留在工作区') as string;
            // bare filename in codespan should not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            // bare filename should stay as inline code
            expect(html.includes('<code>')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('codespan: dotted code identifier stays as code', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const marked = setupMarked(tmp);
            const html = marked.parse(
                '表格里写 `SemanticSearchTool.isAvailable`，mock 基于 `context.mock` 与 `context.mock.method`。'
            ) as string;
            // dotted identifier should not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            // dotted identifier should stay as inline code
            expect(html.includes('<code>')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('codespan: relative path with separator stays as code', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            fs.mkdirSync(path.join(tmp, 'src'));
            const marked = setupMarked(tmp);
            const html = marked.parse('改动见 `src/utils.ts`。') as string;
            // codespan must not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            // codespan stays as inline code
            expect(html.includes('<code>')).toBeTruthy();
            // path text must be preserved
            expect(html.includes('src/utils.ts')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('codespan: absolute Windows backslash path stays as code', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const marked = setupMarked(tmp);
            const html = marked.parse('见 `C:\\Projects\\OpenDesk\\src\\main\\a.ts`') as string;
            // codespan must not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            // codespan stays as inline code
            expect(html.includes('<code>')).toBeTruthy();
            // path text must be preserved
            expect(html.includes('C:\\Projects\\OpenDesk\\src\\main\\a.ts')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('fenced code block: bare filename stays as code block (messages marked)', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            setRenderWorkspace(tmp);
            const html = messagesMarked.parse('```\npreviewer.ts\n```') as string;
            // bare filename in fenced block should not become a pill
            expect(html.includes('od-file-pill')).toBeFalsy();
            expect(html.includes('code-block-wrapper')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});

// ── 误报胶囊治理（历史案例回归）：纯文本不再产生任何胶囊 ─────────────
// 真实案例（task_mtx6k01g_9aw1）：整句中文 "……无关（storage.js/worker.js 均无改动"
// 曾被内联自动识别吞成单个巨型胶囊。自动识别已移除，此类文本一律保持原样。

describe('误报胶囊治理：纯文本不再产生任何胶囊', () => {
    test('plain text: CJK sentence containing path fragments produces no pill', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const marked = setupMarked(tmp);
            const text =
                'storage.test.js 头部注明使用真实 LLM API（OpenRouter），这类测试依赖外部凭证，与本次改动无关（storage.js/worker.js 均无改动，测试也不导入 tools.ts）。';
            const html = marked.parse(text) as string;
            // plain text must never produce pills
            expect(html.includes('od-file-pill')).toBeFalsy();
            // path fragment text must be preserved
            expect(html.includes('storage.js/worker.js')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('plain text: CJK enumeration between paths produces no pill', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const marked = setupMarked(tmp);
            const html = marked.parse('改动涉及 src/a.ts、src/b.ts 两个文件。') as string;
            // plain text must never produce pills
            expect(html.includes('od-file-pill')).toBeFalsy();
            // text must be preserved
            expect(html.includes('src/a.ts、src/b.ts')).toBeTruthy();
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});

// ── 沙箱产物路径还原（Dynobox --automount: /C/foo ↔ 宿主 C:\foo）─────────

describe('沙箱产物路径还原（Dynobox --automount）', () => {
    test('resolveFilePath: resolves sandbox automount artifact path to the host path', () => {
        setRenderWorkspace(null);
        // 沙箱内看到的恒等视图是 "/C/Users/..."（--automount 把盘符挂成 /<盘符>），
        // 不做还原的话 Windows 存在性校验会去查工作盘根下的 c 目录。
        const result = resolveFilePath('/C/Users/tester/AppData/Local/Temp/out.pptx');
        if (process.platform === 'win32') {
            expect(result).toBe('C:/Users/tester/AppData/Local/Temp/out.pptx');
        } else {
            expect(result).toBe('/C/Users/tester/AppData/Local/Temp/out.pptx');
        }
    });

    test('markdown link: sandbox automount href renders a pill with host path', () => {
        const marked = new Marked(fileLinkExtension);
        setRenderWorkspace(null);
        try {
            const href = '/C/Users/tester/AppData/Local/Temp/out.pptx';
            const html = marked.parse(`[产物](${href})`) as string;
            // sandbox path must still render a pill
            expect(html.includes('od-file-pill')).toBeTruthy();
            if (process.platform === 'win32') {
                // automount view prefix must be stripped
                expect(html.includes('data-open-preview="/C/')).toBeFalsy();
                // pill must carry the host path
                expect(html.includes('data-open-preview="C:')).toBeTruthy();
            }
        } finally {
            setRenderWorkspace(null);
        }
    });

    test('markdown link: plain CJK characters in href still render pills', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfl-'));
        try {
            const marked = setupMarked(tmp);
            // 链接是显式引用：汉字是合法路径字符，胶囊路径解析不能对汉字过度排除
            const html = marked.parse('[报告](说明文档/报告.docx)') as string;
            expect(html.includes('od-file-pill')).toBeTruthy();
            // data-open-preview 在 Windows 上经 path.resolve 变为反斜杠分隔
            // CJK characters themselves must not be excluded
            expect(html).toMatch(/data-open-preview="[^"]*说明文档[\\/]+报告\.docx"/);
        } finally {
            setRenderWorkspace(null);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});
