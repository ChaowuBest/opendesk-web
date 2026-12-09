import { describe, expect, it } from '@jest/globals';
import fs from 'fs';
import { declaration, ruleBody, ruleBodiesIncluding } from './cssRules.js';

/**
 * 中间消息历史区域（#taskview-chat-history）与侧边栏任务历史的滚动条契约：
 * 1. ::-webkit-scrollbar 的 width 只约束纵向滚动条，横向粗细由 height 约束；
 *    只声明 width 会让横向滚动条回退到系统默认宽度（Windows 实测 15px，明显更粗）。
 * 2. 尺寸走 var(--od-scrollbar-size*) 令牌，令牌必须在 :root 定义。Chromium 实测：
 *    var() 引用未定义变量会让 width 整条声明失效，滚动条直接回退到 15px 系统样式，
 *    所以「令牌有定义」和「规则写了 width」一样是必须守住的。
 * 3. 结构属性只在 custom.css 定义一份，深色文件只换颜色。
 */

function readCss(relPath: string): string {
    return fs.readFileSync(new URL(relPath, import.meta.url), 'utf8');
}

const cases = [
    { scope: '#taskview-chat-history', sizeVar: '--od-scrollbar-size-roomy', expected: '6px' },
    { scope: '#task-list-container .sb-task-groups', sizeVar: '--od-scrollbar-size', expected: '4px' }
];

/** 从 var(--x) 里取出变量名，用于校验令牌确实有定义（而不是写了一个不存在的名字）。 */
function tokenNameOf(value: string): string {
    const match = value.match(/^var\(\s*(--[\w-]+)\s*\)$/);
    if (!match) throw new Error(`期望 var(--token) 形式的取值，实际是: ${value}`);
    return match[1];
}

describe('消息历史区域滚动条粗细一致性', () => {
    for (const { scope, sizeVar } of cases) {
        it(`${scope} 的横向滚动条粗细必须与纵向一致`, () => {
            const css = readCss('../../../renderer/styles/custom.css');
            const sizes = ruleBody(css, `${scope}::-webkit-scrollbar`);
            const width = declaration(sizes, 'width');
            expect(width).toBe(`var(${sizeVar})`);
            // 横向也要约束：只写 width 时横向回退到系统默认 15px 粗条
            expect(declaration(sizes, 'height')).toBe(width);
            // 令牌名必须与文档/theme.css 里的定义对得上
            expect(tokenNameOf(width!)).toBe(sizeVar);
        });
    }

    it('尺寸令牌在 :root 定义，与规则引用的名字一致', () => {
        // theme.css 顶部有 @import './theme-dark.css'（无花括号）：cssRules 的扁平扫描会把它并进
        // 首个规则前缀，:root 块因此解析不到，这里按原文正则断言令牌定义。
        const themeCss = readCss('../../../renderer/theme/theme.css');
        for (const { sizeVar, expected } of cases) {
            // 定义位置必须在 :root：只写在 html[data-theme='light'] 里的话，深色下变量无值，
            // width 整条声明失效 → 滚动条回退系统粗样式（Chromium 实测 15px）。
            expect(themeCss).toMatch(new RegExp(`:root\\s*\\{[^}]*${sizeVar}:\\s*${expected};`));
            // 反面：尺寸不能只写在主题块里
            expect(themeCss).not.toMatch(new RegExp(`html\\[data-theme='dark'\\][^{]*\\{[^}]*${sizeVar}:`));
        }
    });

    it('深色文件不重复定义滚动条结构属性', () => {
        const customCss = readCss('../../../renderer/styles/custom.css');
        const darkCss = readCss('../../../renderer/theme/theme-dark.css');

        /**
         * 取某个 CSS 文件里命中这些 scope 的 ::-webkit-scrollbar 规则体（含 thumb/track 伪元素）。
         * 用 `${scope}::-webkit-scrollbar` 作片段可避开 `#taskview-chat-history details […]` 这类
         * 后代选择器之外的规则（它们中间隔着 details，不成片段）。
         */
        const scrollbarBodies = (css: string): string[] =>
            cases.flatMap(({ scope }) => ruleBodiesIncluding(css, `${scope}::-webkit-scrollbar`));

        // 正例对照：同一套提取手段在浅色文件里确实能抓到规则并读到 width，
        // 否则下面「深色文件里没有结构属性」的断言可能只是因为提取逻辑失效而恒真。
        const customBodies = scrollbarBodies(customCss);
        expect(customBodies.length).toBeGreaterThan(0);
        expect(customBodies.some((body) => declaration(body, 'width') !== undefined)).toBe(true);

        // 深色文件只允许出现颜色类声明，尺寸/圆角必须留在 custom.css
        for (const body of scrollbarBodies(darkCss)) {
            expect(declaration(body, 'width')).toBeUndefined();
            expect(declaration(body, 'height')).toBeUndefined();
            expect(declaration(body, 'border-radius')).toBeUndefined();
        }
    });

    it('两处滚动容器自身不得出现 scrollbar-width / scrollbar-color', () => {
        // Chromium 实测：这两个属性任意一个在元素自身生效，同元素的 ::-webkit-scrollbar{width}
        // 就被整个忽略、退回系统样式（留着 thin 时量到 10px、否则 15px，两者都带箭头）。
        // 改动前 .sb-task-groups 上正带着 scrollbar-color，这才是 4px 一直没生效的真因，
        // 所以这条比「width 写了 4px」更接近故障本体，必须单独守住。
        //
        // 注意作用范围：必须按「滚动容器自身」的选择器匹配（.sb-task-groups / #taskview-chat-history），
        // 而不是上面 cases 里的 `#task-list-container .sb-task-groups`——后者只命中带祖先前缀的规则，
        // 而回归恰恰是直接写在 .sb-task-groups 上的（曾因此漏判过一次）。
        const customCss = readCss('../../../renderer/styles/custom.css');
        const containers = ['.sb-task-groups', '#taskview-chat-history'];

        for (const container of containers) {
            const bodies = ruleBodiesIncluding(customCss, container);
            // 正例对照：确认片段确实命中了容器自身的规则，否则下面的「没有」会因空集恒真
            expect(bodies.length).toBeGreaterThan(0);
            for (const body of bodies) {
                expect(declaration(body, 'scrollbar-width')).toBeUndefined();
                expect(declaration(body, 'scrollbar-color')).toBeUndefined();
            }
        }

        // 再确认滚动容器确实声明了 overflow：排除「规则命中了但根本不是滚动区」的误判
        expect(declaration(ruleBody(customCss, '.sb-task-groups'), 'overflow-y')).toBe('auto');
    });
});
