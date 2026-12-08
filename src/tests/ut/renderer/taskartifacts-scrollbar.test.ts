/**
 * TaskArtifacts（右侧面板）滚动条必须和 TaskView 主对话区对齐。
 *
 * 历史问题：这两个滚动容器（.tab-content / .changes-file-list）只定义过深色 thumb 颜色，
 * 从未定义 width/height，实际渲染的是系统默认粗滚动条；右侧面板展开时看起来正常，
 * 收起后与 chat-history 的细条对比就出现明显落差。
 *
 * 组件样式写在 shadow root 的内联 <style> 里，令牌（--od-scrollbar-*）靠自定义属性继承穿透
 * shadow 边界——Electron 39.8 / Chromium 142 实测有效（6px 令牌 → 实测 6px；把令牌名写成
 * 不存在的变量则退化到 15px 系统样式）。所以这里既要断言引用了令牌，也要断言令牌确实有定义。
 */
import { describe, expect, it } from '@jest/globals';
import fs from 'fs';
import { declaration, ruleBody, ruleBodiesIncluding } from './cssRules.js';

const source = fs.readFileSync(new URL('../../../renderer/components/taskartifacts.ts', import.meta.url), 'utf8');

/** 组件内联样式（单 <style> 块）；cssRules 能正确处理其中的 @media 与 @keyframes。 */
function componentCss(): string {
    const match = source.match(/<style>\s*([\s\S]*?)\s*<\/style>/);
    expect(match).not.toBeNull();
    return match![1];
}

const THEME_CSS = fs.readFileSync(new URL('../../../renderer/theme/theme.css', import.meta.url), 'utf8');

describe('taskartifacts 滚动条', () => {
    const scrollScopes = ['.tab-content', '.changes-file-list'];

    for (const scope of scrollScopes) {
        it(`${scope} 使用与 TaskView 同档的尺寸令牌，而不是系统默认宽度`, () => {
            const sizes = ruleBody(componentCss(), `${scope}::-webkit-scrollbar`);
            // 与 chat-history 同档（roomy 6px），保证右侧面板展开时两处观感一致
            expect(declaration(sizes, 'width')).toBe('var(--od-scrollbar-size-roomy)');
            // 横向也要约束，否则横向溢出时回退到系统粗滚动条
            expect(declaration(sizes, 'height')).toBe('var(--od-scrollbar-size-roomy)');
        });

        it(`${scope} 的 thumb 走主题令牌，不写死 rgba`, () => {
            const css = componentCss();
            expect(declaration(ruleBody(css, `${scope}::-webkit-scrollbar-thumb`), 'background')).toBe(
                'var(--od-scrollbar-thumb)'
            );
            expect(declaration(ruleBody(css, `${scope}::-webkit-scrollbar-thumb:hover`), 'background')).toBe(
                'var(--od-scrollbar-thumb-hover)'
            );
        });
    }

    it('引用的滚动条令牌在 theme.css 中确实有定义', () => {
        // 组件是 shadow DOM，令牌缺失时 var() 整条失效 → 滚动条静默回退系统样式（实测 15px），
        // 而组件样式本身看不出问题。theme.css 顶部有 @import，:root 块按原文正则断言。
        expect(THEME_CSS).toMatch(/:root\s*\{[^}]*--od-scrollbar-size-roomy:\s*6px;/);
        expect(THEME_CSS).toMatch(/--od-scrollbar-thumb:\s*rgba\(/);
        expect(THEME_CSS).toMatch(/--od-scrollbar-thumb-hover:\s*rgba\(/);
    });

    it('不写 :host([data-theme]) 深色覆盖：令牌自身已按主题取值', () => {
        // 深色覆盖块原本是 `background: var(--od-scrollbar-thumb) !important`，与浅色规则的
        // 取值完全相同——同一个 var() 在两套主题下解析结果本就不同，覆盖纯属冗余。
        // 这里守两点：不再有深色覆盖块；浅色规则的取值继续走令牌。
        const css = componentCss();

        // 深色覆盖若存在，选择器形如 `:host([data-theme="dark"]) .tab-content::-webkit-scrollbar-thumb`。
        // 按完整片段匹配（含 :host 前缀 + 伪元素），普通浅色规则不会命中。
        for (const scope of scrollScopes) {
            for (const suffix of [
                '::-webkit-scrollbar',
                '::-webkit-scrollbar-thumb',
                '::-webkit-scrollbar-thumb:hover'
            ]) {
                expect(ruleBodiesIncluding(css, `:host([data-theme="dark"]) ${scope}${suffix}`)).toHaveLength(0);
            }
        }

        // 正例对照：确认「:host 深色覆盖」这类规则确实能被片段提取到（否则上面的「长度为 0」恒真）
        expect(ruleBodiesIncluding(css, ':host([data-theme="dark"]) .tab-header').length).toBeGreaterThan(0);

        // 颜色必须仍由令牌驱动，浅色/深色才会自动跟随
        for (const scope of scrollScopes) {
            expect(declaration(ruleBody(css, `${scope}::-webkit-scrollbar-thumb`), 'background')).toBe(
                'var(--od-scrollbar-thumb)'
            );
        }
    });
});
