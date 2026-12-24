import {
    collectTurnReferencedFiles,
    hasTurnReferencedFiles,
    renderTurnReferencedFilesCard
} from '../../../renderer/components/taskview-turn-files.js';

describe('逻辑 turn 末尾的文件卡片', () => {
    const labels = { title: '本轮涉及的文件', edited: '已编辑', mentioned: '提及' };
    const pill = (filePath: string) =>
        `<button type="button" class="od-file-pill" data-type="code" data-open-preview="${filePath}" title="${filePath}">` +
        `<span class="od-file-pill-name">x.ts</span></button>`;

    test('汇总工具修改过的文件与正文提及的文件', () => {
        const parts = [
            {
                type: 'tool_call',
                toolcalls: [{ modified_files: ['src/a.ts'] }, { modified_files: ['src/a.ts', 'src/b.ts'] }]
            },
            { type: 'text', rendered: `<p>参考 ${pill('/repo/src/c.ts')} 与 ${pill('/repo/src/a.ts')}</p>` }
        ];
        const files = collectTurnReferencedFiles(parts, { workspace: '/repo', isWindows: false });
        expect(files.edited).toEqual(['/repo/src/a.ts', '/repo/src/b.ts']);
        // a.ts 已编辑过，不在「提及」里重复出现
        expect(files.mentioned).toEqual(['/repo/src/c.ts']);
    });

    test('相对路径与绝对路径按工作区归一化后去重', () => {
        const parts = [
            { type: 'tool_call', toolcalls: [{ modified_files: ['src/a.ts'] }] },
            { type: 'text', rendered: pill('/repo/src/a.ts') }
        ];
        const files = collectTurnReferencedFiles(parts, { workspace: '/repo', isWindows: false });
        expect(files.edited).toEqual(['/repo/src/a.ts']);
        expect(files.mentioned).toEqual([]);
    });

    test('Windows 虚拟盘符、父目录与任务相对路径使用同一个实际预览路径', () => {
        const files = collectTurnReferencedFiles(
            [
                { toolcalls: [{ modified_files: ['.\\src\\..\\A.ts', '/mnt/c/Repo/A.ts'] }] },
                { type: 'text', rendered: pill('/C:/repo/a.ts') }
            ],
            { workspace: 'C:\\Repo', isWindows: true }
        );
        expect(files).toEqual({ edited: ['C:/Repo/A.ts'], mentioned: [] });
    });

    test('Windows 下路径大小写与反斜杠差异视为同一文件', () => {
        const parts = [
            { type: 'tool_call', toolcalls: [{ modified_files: ['C:\\Repo\\Src\\A.ts'] }] },
            { type: 'text', rendered: pill('C:/repo/src/a.ts') }
        ];
        const files = collectTurnReferencedFiles(parts, { workspace: 'C:\\Repo', isWindows: true });
        expect(files.mentioned).toEqual([]);
    });

    test('根工作区和末尾带斜杠的工作区不被解析成 UNC 共享路径', () => {
        const parts = [{ toolcalls: [{ modified_files: ['src/../a.ts', '~/b.ts'] }] }];
        const files = collectTurnReferencedFiles(parts, { workspace: '/', homePath: '/home/me' });
        expect(files.edited).toEqual(['/a.ts', '/home/me/b.ts']);
        const network = collectTurnReferencedFiles(parts, { workspace: '//server/share/', isWindows: true });
        expect(network.edited[0]).toBe('//server/share/a.ts');
    });

    test('工具卡片的 rendered 不算正文提及', () => {
        const parts = [{ type: 'tool_call', rendered: `<div class="od-file-pill" data-open-preview="/x.ts"></div>` }];
        const files = collectTurnReferencedFiles(parts, { workspace: '/repo', isWindows: false });
        expect(files.mentioned).toEqual([]);
    });

    test('正文中的 HTML 实体路径会被还原', () => {
        const parts = [{ type: 'text', rendered: pill('/repo/a&amp;b.ts') }];
        const files = collectTurnReferencedFiles(parts, { workspace: '/repo', isWindows: false });
        expect(files.mentioned).toEqual(['/repo/a&b.ts']);
    });

    test('没有任何文件时不渲染卡片', () => {
        const files = collectTurnReferencedFiles([{ type: 'text', rendered: '<p>纯文本</p>' }]);
        expect(hasTurnReferencedFiles(files)).toBe(false);
        expect(renderTurnReferencedFilesCard(files, labels)).toBe('');
    });

    test('渲染卡片时带出分组标题与可点击胶囊', () => {
        const files = {
            edited: ['src/a.ts'],
            mentioned: ['/repo/src/b.md']
        };
        const html = renderTurnReferencedFilesCard(files, labels);
        expect(html).toContain('本轮涉及的文件');
        expect(html).toContain('已编辑');
        expect(html).toContain('提及');
        // 胶囊复用正文胶囊的 data-open-preview 链路，点击即走既有预览逻辑
        expect(html).toContain('data-open-preview="src/a.ts"');
        expect(html).toContain('data-open-preview="/repo/src/b.md"');
        // 名称显示为文件名，完整路径在 title
        expect(html).toContain('>a.ts<');
        expect(html).toContain('title="src/a.ts"');
        // 类型配色沿用共享映射：.md → text
        expect(html).toContain('data-type="text"');
        expect(html).toContain('data-type="code"');
    });

    test('只有提及文件时不渲染「已编辑」分组', () => {
        const html = renderTurnReferencedFilesCard({ edited: [], mentioned: ['a.ts'] }, labels);
        expect(html).not.toContain('已编辑');
        expect(html).toContain('提及');
    });

    test('切换按钮带可见文字标注；展开态换成收起文案', () => {
        const fullLabels = { ...labels, expandText: '展开', collapseText: '收起' };
        const collapsed = renderTurnReferencedFilesCard({ edited: ['a.ts'], mentioned: [] }, fullLabels);
        expect(collapsed).toContain('<span class="od-turn-files-toggle-text">展开</span>');
        expect(collapsed).toContain('aria-expanded="false"');
        // 按钮同时带 SVG 图标
        expect(collapsed).toContain('<svg class="od-turn-files-toggle-icon"');

        const expanded = renderTurnReferencedFilesCard({ edited: ['a.ts'], mentioned: [] }, fullLabels, {
            expanded: true
        });
        expect(expanded).toContain('<span class="od-turn-files-toggle-text">收起</span>');
        expect(expanded).toContain('aria-expanded="true"');
    });

    test('收起态「等 N 个」标记把文案与数量带进卡片', () => {
        const html = renderTurnReferencedFilesCard(
            { edited: ['a.ts'], mentioned: ['b.md'] },
            { ...labels, moreFiles: '等 2 个' }
        );
        expect(html).toContain('class="od-turn-files-more"');
        expect(html).toContain('>等 2 个<');
    });

    test('没有 moreFiles 文案时不渲染「等 N 个」标记', () => {
        const html = renderTurnReferencedFilesCard({ edited: ['a.ts'], mentioned: [] }, labels);
        expect(html).not.toContain('data-turn-files-more');
    });

    test('文件路径中的引号会被转义，不能注入属性', () => {
        const html = renderTurnReferencedFilesCard({ edited: ['a" onmouseover="x.ts'], mentioned: [] }, labels);
        expect(html).not.toContain('onmouseover="x"');
        expect(html).toContain('&quot;');
    });
});
