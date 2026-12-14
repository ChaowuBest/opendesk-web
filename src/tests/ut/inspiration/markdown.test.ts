import { expect, test } from '@jest/globals';
import { renderInspirationMarkdown } from '../../../main/applications/inspiration/renderer/markdown.js';

test('renders headings, lists, tables and code blocks as rich text', () => {
    const html = renderInspirationMarkdown(
        [
            '# 周报',
            '',
            '**本周**完成 3 件事：',
            '',
            '- [x] 已上线',
            '- [ ] 待回顾',
            '',
            '| 指标 | 数值 |',
            '| --- | ---: |',
            '| 营收 | 100 |',
            '',
            '```js',
            "console.log('hi');",
            '```'
        ].join('\n')
    );
    expect(html).toContain('<h1>周报</h1>');
    expect(html).toContain('<strong>本周</strong>');
    expect(html).toContain('<li');
    expect(html).toContain('<table');
    expect(html).toContain('100');
    expect(html).toContain('console.log(&#039;hi&#039;);');
    expect(html).not.toContain('# 周报');
});

test('shows raw HTML as text instead of injecting case-provided markup', () => {
    const html = renderInspirationMarkdown(
        '<img src=x onerror="alert(1)">\n\n<script>alert(1)</script>\n\n<b>bold</b>'
    );
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;b&gt;bold&lt;/b&gt;');
});

test('never loads images referenced by the case markdown', () => {
    const html = renderInspirationMarkdown('![封面](cover.png)\n\n![跟踪像素](https://example.com/pixel.gif)');
    // 图片不加载：相对路径没有可解析的基址，远程图片会在打开详情页时自动发起网络请求
    expect(html).not.toContain('<img');
    expect(html).toContain('封面');
    expect(html).toContain('跟踪像素');
});

test('only links http(s) URLs and opens them outside the app window', () => {
    const html = renderInspirationMarkdown(
        '[官网](https://example.com "title")\n\n[坏链接](javascript:alert(1))\n\n[页内](#section)\n\n[文件](file:///C:/Windows)'
    );
    const links = [...html.matchAll(/<a [^>]*>/g)].map((match) => match[0]);
    expect(links).toHaveLength(1);
    expect(links[0]).toContain('href="https://example.com"');
    expect(links[0]).toContain('title="title"');
    expect(links[0]).toContain('rel="noopener noreferrer"');
    // 不安全的链接只保留文字
    expect(html).toContain('坏链接');
    expect(html).toContain('页内');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('file://');
});

test('links bare URLs next to CJK text', () => {
    const html = renderInspirationMarkdown('详见https://example.com/docs，谢谢');
    expect(html).toContain('<a href="https://example.com/docs"');
});
