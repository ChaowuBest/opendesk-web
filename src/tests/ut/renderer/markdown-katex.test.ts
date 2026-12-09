/**
 * Issue #332 回归测试：渲染端流式兜底渲染必须支持 KaTeX 数学公式。
 *
 * 现象（截图 screenshot_20261022_203010.jpg）：中断轮的消息由渲染端
 * renderSafeMarkdown 兜底渲染，但 renderer 的 safeMarked 实例未启用
 * marked-katex-extension，`$E=mc^2$` 等行内/块级公式以源码露出。
 * 修复：renderer 的 safeMarked 启用与主进程一致的 KaTeX 扩展
 * （nonStandard: true，$..$ 行内 + $$..$$ 块级），其余安全策略不变。
 */
import { jest } from '@jest/globals';
import { Lexer, Parser } from 'marked';
import { renderReasoningMarkdown, renderSafeMarkdown } from '../../../renderer/utils/markdown.js';

describe('思考内容 Markdown 解析保护', () => {
    test.each([
        ['重复强调标记', String.raw`\(x\) ` + '*a'.repeat(8000)],
        ['重复图片标记', String.raw`\(x\) ` + '!a'.repeat(8000)],
        ['重复未闭合链接', String.raw`\(x\) ` + '[x]('.repeat(4000)],
        ['深层引用', '> '.repeat(4000) + String.raw`\(x\)`]
    ])('对%s直接回退纯文本，不进入 Markdown 词法解析', (_name, text) => {
        const lexer = jest.spyOn(Lexer, 'lex');
        try {
            expect(renderReasoningMarkdown(text)).toBeUndefined();
            expect(lexer).not.toHaveBeenCalled();
        } finally {
            lexer.mockRestore();
        }
    });

    test('正常长文本仍可渲染公式', () => {
        expect(renderReasoningMarkdown('普通说明 '.repeat(2000) + String.raw`\(x\)`)).toContain('class="katex"');
    });

    test('允许原有预算内的密集公式', () => {
        const html = renderReasoningMarkdown(String.raw`\(x\) `.repeat(128));
        expect(html?.match(/class="katex"/g)).toHaveLength(128);
    });

    test.each(['lexer', 'parser'])('Markdown %s 阶段抛错时回退纯文本', (stage) => {
        const spy = stage === 'lexer' ? jest.spyOn(Lexer, 'lex') : jest.spyOn(Parser, 'parse');
        spy.mockImplementation(() => {
            throw new RangeError('解析失败');
        });
        try {
            expect(renderReasoningMarkdown(String.raw`思考 \(x\)`)).toBeUndefined();
        } finally {
            spy.mockRestore();
        }
    });
});

describe('renderer 兜底 markdown 渲染的 KaTeX 支持 (issue #332)', () => {
    test('渲染 LaTeX 行内和行间定界符，保留代码中的定界符', () => {
        const html = renderSafeMarkdown(
            String.raw`若 \(a\) 为实数

\[
a^2-a-1<0
\]

` + '`\\(code\\)`\n\n```text\n\\[literal\\]\n```'
        );
        expect(html.match(/class="katex"/g)).toHaveLength(2);
        expect(html).toContain('katex-display');
        expect(html).toContain('<code>\\(code\\)</code>');
        expect(html).toContain('\\[literal\\]');
    });

    test('行内公式 $...$ 渲染为 KaTeX HTML', () => {
        const html = renderSafeMarkdown('质能方程 $E=mc^2$ 是物理学基石。');

        expect(html).toContain('katex');
        expect(html).not.toContain('$E=mc^2$');
    });

    test('未闭合的定界符不吞掉后续公式与段落', () => {
        const html = renderSafeMarkdown(String.raw`前 \(未闭合 仍可显示 \(x\) 后

\[a\] 同行文字

下一段 \[b\]`);
        expect(html.match(/class="katex"/g)).toHaveLength(3);
        expect(html).toContain('未闭合 仍可显示');
        expect(html).toContain('同行文字');
        expect(html).toContain('下一段');
        expect(html).not.toContain('katex-error');
    });

    test('未闭合的行间公式不吞掉代码围栏中的闭合符', () => {
        const html = renderSafeMarkdown('\\[\n未闭合\n\n```text\n\\]\n```\n\n可见段落');
        expect(html).toContain('code-block-wrapper');
        expect(html).toContain('可见段落');
        expect(html).not.toContain('katex');
    });

    test('未闭合的行内公式不吞掉行内代码中的闭合符', () => {
        const html = renderSafeMarkdown('前 \\(未闭合 `代码 \\)` 后 \\(x\\)');
        expect(html).toContain('<code>代码 \\)</code>');
        expect(html.match(/class="katex"/g)).toHaveLength(1);
        expect(html).not.toContain('katex-error');
    });

    test('未闭合公式保留原始 HTML 代码中的定界符', () => {
        const inline = renderSafeMarkdown('前 \\(未闭合 <code>\\)</code> 后 \\(x\\)');
        expect(inline).toContain('&lt;code&gt;');
        expect(inline.match(/class="katex"/g)).toHaveLength(1);
        const block = renderSafeMarkdown('\\[\n未闭合\n\n<pre>\n\\]\n</pre>\n\n正常段落');
        expect(block).toContain('&lt;pre&gt;');
        expect(block).not.toContain('katex');
    });

    test('保留四空格缩进的 Markdown 代码块', () => {
        const html = renderSafeMarkdown('    \\[\n    x\n    \\]');
        expect(html).toContain('code-block-wrapper');
        expect(html).toContain('\\[');
        expect(html).not.toContain('katex');
    });

    test('过长的 LaTeX 保留文本而不生成大量 KaTeX 节点', () => {
        const text = `\\(${'x+'.repeat(3900)}x\\)`;
        const html = renderSafeMarkdown(`${text} 后续`);
        expect(html.includes(text)).toBe(true);
        expect(html).toContain('后续');
        expect(html.includes('katex')).toBe(false);
    });

    test('KaTeX 生成的标记超出预算时保留公式原文', () => {
        const formula = `\\(${'x+'.repeat(1010)}x\\)`;
        const html = renderSafeMarkdown(formula);
        expect(html.includes(formula)).toBe(true);
        expect(html.includes('katex')).toBe(false);
    });

    test('密集公式超出单次渲染预算时保留剩余源码，预算按消息重置', () => {
        const html = renderSafeMarkdown(String.raw`\(x\) `.repeat(130));
        expect(html.match(/class="katex"/g)).toHaveLength(128);
        expect(html).toContain(String.raw`\(x\) \(x\)`);
        expect(renderSafeMarkdown(String.raw`\(y\)`)).toContain('class="katex"');
    });

    test('块级公式 $$...$$ 渲染为 KaTeX display 块', () => {
        const html = renderSafeMarkdown('$$\\begin{pmatrix}0&-r\\\\r&0\\end{pmatrix}$$');

        expect(html).toContain('katex');
        expect(html).toContain('katex-display');
        // 源码露出的形态是 <p>$$\begin{pmatrix}...$$</p> 纯文本；KaTeX 的
        // MathML annotation 内含原始 TeX 属正常无障碍输出，不算露出
        expect(html).not.toContain('<p>$$');
    });

    test('公式渲染失败时降级为源码而非抛错', () => {
        const html = renderSafeMarkdown('公式 $\\notacommand{x}$ 保持可读。');

        expect(html).toContain('保持可读');
    });

    test('既有安全策略不回退：HTML 转义与 javascript: 链接拦截仍然生效', () => {
        const html = renderSafeMarkdown('<script>alert(1)</script>\n\n[x](javascript:alert(2))');

        expect(html).not.toContain('<script>');
        expect(html).not.toContain('href="javascript:');
        expect(html).toContain('&lt;script&gt;');
    });

    test('既有 GFM 行为不回退：标题、加粗、删除线', () => {
        const html = renderSafeMarkdown('## 状态\n\n**完成** 与 ~~废弃~~');

        expect(html).toContain('<h2>状态</h2>');
        expect(html).toContain('<strong>完成</strong>');
        expect(html).toContain('<del>废弃</del>');
    });
});
