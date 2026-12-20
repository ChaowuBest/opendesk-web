import { expect, test } from '@jest/globals';
import { parse } from 'postcss';
import { CENTER_CSS } from '../../../main/applications/todomgr/renderer/center-style.js';

const css = parse(CENTER_CSS);

test('阅读页沿用普通对话的水平边距，标题、正文和表格不单独限宽或外扩', () => {
    const horizontal = /^(width|max-width|scrollbar-width|(margin|padding)(-inline|-left|-right)?)$/;
    const message =
        /#taskview-chat-history|\.od-(user|assistant)-msg-container|\.markdown-body|data-agent-input-height-reference/;
    css.walkRules((rule) => {
        // 单元格可以根据内容分配列宽。
        if (/\b(th|td)\b/.test(rule.selector)) return;
        if (rule.selector === '.reader' || message.test(rule.selector)) {
            rule.walkDecls((decl) => {
                expect(decl.prop).not.toMatch(horizontal);
            });
        }
    });
});

test('追问沿用普通输入框的动态高度上限', () => {
    css.walkRules(/#agent-input-textarea$/, (rule) => {
        rule.walkDecls((decl) => expect(decl.prop).not.toBe('max-height'));
    });
});

test('追问占位符沿用主对话的排版和颜色', () => {
    css.walkRules(/\.agent-input-placeholder$/, (rule) => {
        rule.walkDecls((decl) => expect(decl.prop).not.toMatch(/^(font.*|color|line-height)$/));
    });
});

test('运行中的追问沿用普通对话的输入区内边距和工具栏布局', () => {
    expect(CENTER_CSS).toMatch(/\.automation-conversation #agent-input-textarea:focus\s*{\s*outline: none/);
    css.walkRules(/#agent-input-container|\.agent-input-toolbar$/, (rule) => {
        rule.walkDecls(/^(padding|grid-template-columns)$/, () => {
            expect(rule.parent).toMatchObject({ name: 'scope', params: expect.stringContaining(':not([streaming])') });
        });
    });
});
