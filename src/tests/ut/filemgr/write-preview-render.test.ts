import { ToolCall } from '../../../main/aikernel/messages';
import { EditFileTool, ReadFileTool, WriteFileTool } from '../../../main/applications/filemgr/tools';
import { runWithRenderWorkspace } from '../../../main/utils/marked-file-link';

/**
 * writeFile 的就地预览策略：
 * - HTML/HTM 写入选与普通文本文件一致的紧凑行内卡片，不再就地渲染预览
 *   （预览是一个会重新加载整份文档的 iframe，流式快照下反复重建导致闪烁）；
 *   行内卡带上 data-file-context-path，右键弹与文件胶囊一致的文件菜单。
 * - SVG 保留预览，但只在覆盖写入完成（status === 'success'）后渲染，
 *   pending/running 阶段只显示生成中占位，append 模式不预览。
 */
function makeCall(args: Record<string, unknown>, status: ToolCall['status']): ToolCall {
    const call = new ToolCall(0, `write-${status}`, 'writeFile', JSON.stringify(args));
    call.args_object = args;
    call.status = status;
    return call;
}

const HTML_CONTENT = '<!doctype html><html><body><h1>hi</h1></body></html>';
const SVG_CONTENT = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';

/** 行内卡上的蓝色「编辑」徽标 */
const EDIT_BADGE_RE = /<span class="bg-blue-500 text-white[^"]*" data-open-editor="([^"]+)"/;

function attributeValue(html: string, attribute: string): string | undefined {
    return new RegExp(`${attribute}="([^"]+)"`).exec(html)?.[1];
}

/** 卡片动作属性必须是绝对路径：相对路径交给 shell.openPath 会按主进程 cwd 解析 */
function absolutePathEndingWith(relativePath: string): RegExp {
    return new RegExp(`^(?:[a-zA-Z]:/|/).*${relativePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
}

describe('writeFile 预览渲染策略', () => {
    const tool = new WriteFileTool();

    test('写入 HTML 成功态不生成就地预览，走普通行内工具卡片', async () => {
        const html = await tool.renderToolCall(
            makeCall({ path: 'out/index.html', content: HTML_CONTENT, mode: 'overwrite' }, 'success')
        );

        expect(html).toBeDefined();
        expect(html).toContain('od-inline-toolcall-container');
        expect(html).not.toContain('tool-preview-card');
        expect(html).not.toContain('data-preview-lang');
        expect(html).not.toContain('data-raw-code');
    });

    test('写入 HTM 流式阶段同样不生成预览', async () => {
        const html = await tool.renderToolCall(
            makeCall({ path: 'out/index.htm', content: '<p>partial', mode: 'overwrite' }, 'running')
        );

        expect(html).toBeDefined();
        expect(html).toContain('od-inline-toolcall-container');
        expect(html).not.toContain('tool-preview-card');
        expect(html).not.toContain('data-preview-lang');
    });

    test('写入 SVG 在 pending/running 阶段只显示占位，不渲染预览', async () => {
        for (const status of ['pending', 'running'] as const) {
            const html = await tool.renderToolCall(
                makeCall({ path: 'out/icon.svg', content: SVG_CONTENT, mode: 'overwrite' }, status)
            );

            expect(html).toBeDefined();
            expect(html).toContain('file-tool-card');
            expect(html).not.toContain('tool-preview-card');
            expect(html).not.toContain('data-preview-lang');
            expect(html).not.toContain('data-raw-code');
        }
    });

    test('写入 SVG 成功后渲染预览，language 为 svg', async () => {
        const html = await tool.renderToolCall(
            makeCall({ path: 'out/icon.svg', content: SVG_CONTENT, mode: 'overwrite' }, 'success')
        );

        expect(html).toBeDefined();
        expect(html).toContain('tool-preview-card');
        expect(html).toContain('data-preview-lang="svg"');
        expect(html).toContain(`data-raw-code="${Buffer.from(SVG_CONTENT).toString('base64')}"`);
    });

    test('写入 SVG 失败态不渲染预览', async () => {
        const html = await tool.renderToolCall(
            makeCall({ path: 'out/icon.svg', content: SVG_CONTENT, mode: 'overwrite' }, 'error')
        );

        expect(html).toBeDefined();
        expect(html).not.toContain('tool-preview-card');
        expect(html).not.toContain('data-preview-lang');
    });

    test('扩展名大小写不影响预览判定（.SVG 大写同样预览）', async () => {
        const html = await tool.renderToolCall(
            makeCall({ path: 'out/ICON.SVG', content: SVG_CONTENT, mode: 'overwrite' }, 'success')
        );

        expect(html).toBeDefined();
        expect(html).toContain('data-preview-lang="svg"');
    });

    test('追加模式写 SVG 不预览（文件内容不等于本次 content）', async () => {
        const html = await tool.renderToolCall(
            makeCall({ path: 'out/icon.svg', content: SVG_CONTENT, mode: 'append' }, 'success')
        );

        expect(html).toBeDefined();
        expect(html).toContain('od-inline-toolcall-container');
        expect(html).not.toContain('tool-preview-card');
        expect(html).not.toContain('data-raw-code');
    });

    test('网页文件的行内卡带 data-file-context-path，用于右键文件菜单', async () => {
        for (const filePath of ['out/index.html', 'out/index.htm']) {
            const html = await tool.renderToolCall(
                makeCall({ path: filePath, content: HTML_CONTENT, mode: 'overwrite' }, 'success')
            );

            expect(html).toContain('data-file-context-path="');
            expect(attributeValue(html, 'data-file-context-path')).toMatch(absolutePathEndingWith(filePath));
        }
    });

    test('非网页文件的单文件行内卡同样带右键菜单与预览入口', async () => {
        const html = await tool.renderToolCall(
            makeCall({ path: 'out/notes.txt', content: 'hi', mode: 'overwrite' }, 'success')
        );

        expect(html).toContain('od-inline-toolcall-container');
        expect(attributeValue(html, 'data-file-context-path')).toMatch(absolutePathEndingWith('out/notes.txt'));
        expect(attributeValue(html, 'data-open-preview')).toMatch(absolutePathEndingWith('out/notes.txt'));
        // 没有徽标：编辑入口只给网页文件
        expect(EDIT_BADGE_RE.test(html)).toBe(false);
    });
    test('readFile 的行内卡带预览入口与右键菜单，并保留行号', async () => {
        const readTool = new ReadFileTool();
        const html = await readTool.renderToolCall(
            makeCall({ file_path: 'src/app.ts', offset: 12, limit: 20 }, 'success')
        );

        expect(html).toBeDefined();
        expect(attributeValue(html, 'data-open-preview')).toMatch(absolutePathEndingWith('src/app.ts'));
        expect(attributeValue(html, 'data-file-context-path')).toMatch(absolutePathEndingWith('src/app.ts'));
        expect(attributeValue(html, 'data-preview-line')).toBe('12');
    });

    test('editFile 的 diff 卡标题区域带同一份右键菜单标记', async () => {
        const editTool = new EditFileTool();
        const html = await editTool.renderToolCall(
            makeCall(
                {
                    filePath: 'src/app.ts',
                    oldString: 'const a = 1;',
                    newString: 'const a = 2;'
                },
                'success'
            )
        );

        expect(html).toBeDefined();
        expect(html).toContain('diff-card');
        expect(attributeValue(html, 'data-file-context-path')).toMatch(absolutePathEndingWith('src/app.ts'));
    });

    test('预览卡的标题区域带右键菜单标记', async () => {
        const html = await tool.renderToolCall(
            makeCall({ path: 'out/icon.svg', content: SVG_CONTENT, mode: 'overwrite' }, 'success')
        );

        expect(attributeValue(html, 'data-file-context-path')).toMatch(absolutePathEndingWith('out/icon.svg'));
    });

    test('网页文件点路径打开预览，不再是编辑器', async () => {
        const html = await tool.renderToolCall(
            makeCall({ path: 'out/index.html', content: HTML_CONTENT, mode: 'overwrite' }, 'success')
        );

        expect(attributeValue(html, 'data-open-preview')).toMatch(absolutePathEndingWith('out/index.html'));
        // 路径链接不能同时带 data-open-editor，否则两个点击处理器都会触发
        expect(html).not.toMatch(/<a [^>]*data-open-preview="[^"]*"[^>]*data-open-editor=/);
        // 显示仍用模型给的相对路径，避免卡片里全是长绝对路径
        expect(html).toContain('>out/index.html · ');
    });

    test('网页文件成功态的「编辑」徽标跟在同一行，指向侧边栏编辑器', async () => {
        const html = await tool.renderToolCall(
            makeCall({ path: 'out/index.html', content: HTML_CONTENT, mode: 'overwrite' }, 'success')
        );

        const badgeMatch = EDIT_BADGE_RE.exec(html);
        expect(badgeMatch).not.toBeNull();
        expect(badgeMatch![1]).toMatch(absolutePathEndingWith('out/index.html'));
        // 徽标不再用 ml-auto 顶到行尾：短路径时紧跟字符数，长路径时靠可收缩的 detail 挤到右侧
        expect(html).not.toContain('ml-auto');
    });

    test('网页文件未写成时不给编辑徽标', async () => {
        for (const status of ['pending', 'running', 'error'] as const) {
            const html = await tool.renderToolCall(
                makeCall({ path: 'out/index.html', content: HTML_CONTENT, mode: 'overwrite' }, status)
            );

            expect(EDIT_BADGE_RE.test(html)).toBe(false);
        }
    });

    test('预览卡不再携带 data-base-dir（SVG 渲染器不消费它）', async () => {
        const html = await tool.renderToolCall(
            makeCall({ path: 'out/icon.svg', content: SVG_CONTENT, mode: 'overwrite' }, 'success')
        );

        expect(html).toContain('tool-preview-card');
        expect(html).not.toContain('data-base-dir');
    });

    test('预览卡的打开/编辑入口同样使用绝对路径（shell.openPath 不认相对路径）', async () => {
        const html = await tool.renderToolCall(
            makeCall({ path: 'out/icon.svg', content: SVG_CONTENT, mode: 'overwrite' }, 'success')
        );

        expect(attributeValue(html, 'data-open-file')).toMatch(absolutePathEndingWith('out/icon.svg'));
        expect(attributeValue(html, 'data-open-editor')).toMatch(absolutePathEndingWith('out/icon.svg'));
    });

    test('相对路径按渲染上下文的任务工作区解析，而不是全局默认工作区', async () => {
        // renderToolCall 拿不到 taskState，只能读渲染上下文里的工作区。
        // 若退回全局默认工作区，任务工作区不同时卡片会指向另一个目录里的同名文件。
        const taskWorkspace = '/task-scoped-workspace';
        const html = await runWithRenderWorkspace(taskWorkspace, () =>
            tool.renderToolCall(
                makeCall({ path: 'out/index.html', content: HTML_CONTENT, mode: 'overwrite' }, 'success')
            )
        );

        // Windows 上 path.resolve 会给 POSIX 风格绝对路径补盘符，故只断言工作区段与结尾
        const expected = /^(?:[a-zA-Z]:)?\/task-scoped-workspace\/out\/index\.html$/;
        expect(attributeValue(html, 'data-file-context-path')).toMatch(expected);
        expect(attributeValue(html, 'data-open-preview')).toMatch(expected);
    });
});
