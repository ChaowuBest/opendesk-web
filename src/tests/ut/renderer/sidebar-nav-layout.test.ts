import { describe, expect, it } from '@jest/globals';
import fs from 'fs';
import { declaration, ruleBodiesIncluding, ruleBody } from './cssRules.js';

const CSS_URL = new URL('../../../renderer/styles/custom.css', import.meta.url);
const css = fs.readFileSync(CSS_URL, 'utf8');
const CONTEXT_MENU_CSS_URL = new URL('../../../renderer/styles/context-menu.css', import.meta.url);
const contextMenuCss = fs.readFileSync(CONTEXT_MENU_CSS_URL, 'utf8');
const THEME_CSS_URL = new URL('../../../renderer/theme/theme.css', import.meta.url);
const themeCss = fs.readFileSync(THEME_CSS_URL, 'utf8');

describe('侧边栏顶部菜单', () => {
    it('竖排导航按钮，窄侧栏按单行省略长文案', () => {
        const row = ruleBody(css, '.sb-nav-row');
        const button = ruleBody(css, '.sb-nav-btn');
        const label = ruleBody(css, '.sb-nav-btn > [data-sidebar-label]');
        expect(declaration(row, 'flex-direction')).toBe('column');
        expect(declaration(button, 'text-align')).toBe('start');
        expect(declaration(label, 'white-space')).toBe('nowrap');
        expect(declaration(label, 'text-overflow')).toBe('ellipsis');
    });

    it('收紧导航行距并让图标从任务历史标题的左边缘开始', () => {
        const row = ruleBody(css, '.sb-nav-row');
        const button = ruleBody(css, '.sb-nav-btn');
        expect(declaration(row, 'gap')).toBe('0');
        expect(declaration(button, 'min-height')).toBe('28px');
        expect(declaration(button, 'padding-inline')).toBe('var(--sb-nav-button-inset)');
    });
});

describe('收起态窄条', () => {
    it('间距只由 custom.css 决定，模板不再重复声明', () => {
        const source = fs.readFileSync(new URL('../../../renderer/components/sidebar.js', import.meta.url), 'utf8');
        // custom.css 是 unlayered，Tailwind 工具类在 @layer utilities 内，层叠优先级永远更低：
        // 模板里的 gap-*/pt-*/pb-* 其实从未生效过，删掉只是让间距只有一个来源，不是修样式失效
        for (const className of ['sb-collapsed-top', 'sb-collapsed-bottom']) {
            const markup = source.match(new RegExp(`class="${className}[^"]*"`))?.[0] ?? '';
            expect(markup).not.toBe('');
            expect(markup).not.toContain('gap-');
            expect(markup).not.toContain('pt-');
            expect(markup).not.toContain('pb-');
        }
    });

    it('窄条按钮行距收紧到 4px，gap 与 row-gap 两种等价写法都算数', () => {
        for (const selector of ['.sb-collapsed-top', '.sb-collapsed-bottom']) {
            const gap = ruleBodiesIncluding(css, selector)
                .map((body) => declaration(body, 'gap') ?? declaration(body, 'row-gap'))
                .find((value) => value !== undefined);
            expect(gap).toBe('4px');
        }
    });

    it('32px 按钮块完整落在收起态窄条内', () => {
        // 窄条宽度以 splitter 的 :host([collapsed]) #leftPanel 为唯一来源：
        // 硬写 50 会在窄条改宽度后变成一条永远成立的假断言
        const splitter = fs.readFileSync(new URL('../../../renderer/components/splitter.js', import.meta.url), 'utf8');
        const collapsedWidth = Number(
            splitter.match(/:host\(\[collapsed\]\) #leftPanel\s*\{[^}]*?width:\s*(\d+)px/)?.[1]
        );
        expect(collapsedWidth).toBeGreaterThan(0);
        const button = ruleBody(css, '.sb-collapsed-btn');
        const buttonWidth = Number(declaration(button, 'width').replace('px', ''));
        // 尺寸要钉死：只断言 height === width 的话，按钮放大到 34px 依然能过
        expect(buttonWidth).toBe(32);
        expect(declaration(button, 'height')).toBe(declaration(button, 'width'));
        // items-center 下左右各余 (窄条 - 按钮) / 2，必须为正才算完整落在窄条内
        expect((collapsedWidth - buttonWidth) / 2).toBeGreaterThan(0);
    });
});

describe('任务历史标题与切换', () => {
    it('使用胶囊切换并保证标题可收缩', () => {
        expect(declaration(ruleBody(css, '.sb-history-modes'), 'border-radius')).toBe('999px');
        expect(declaration(ruleBody(css, '.sb-history-heading'), 'min-width')).toBe('0');
    });

    it('两种视图共用紧凑的任务行距', () => {
        const row = ruleBody(css, '.sb-task-row-main');
        expect(declaration(ruleBody(css, '.sb-task-name'), 'font-size')).toBe('var(--fs-md)');
        expect(declaration(row, 'min-height')).toBe('27px');
        expect(declaration(row, 'padding-block')).toBe('5px');
        expect(declaration(row, 'padding-inline')).toBe('var(--sb-task-start-padding) var(--sb-task-inline-padding)');
        expect(ruleBodiesIncluding(css, '.sb-task-groups.is-time-view .sb-task-row-main')).toHaveLength(0);
        expect(declaration(ruleBody(css, '.sb-history-card + .sb-history-card'), 'margin-top')).toBe('1px');
    });

    it('任务行向左扩展悬停背景，任务图标仍与分组标题左对齐', () => {
        const history = ruleBody(css, '.sb-task-container');
        const row = ruleBody(css, '.sb-task-row');
        expect(declaration(history, '--sb-task-start-padding')).toBe('6px');
        expect(declaration(row, 'margin-inline-start')).toBe('calc(-1 * var(--sb-task-start-padding))');
    });

    it('任务和子任务用主题强调色区分悬停与当前选中状态', () => {
        for (const row of ['.sb-task-row', '.sb-history-subtask']) {
            expect(declaration(ruleBody(css, `${row}:hover`), 'background')).toBe(
                'color-mix(in srgb, var(--chat-accent-soft) 50%, transparent)'
            );
            expect(declaration(ruleBody(css, `${row}.is-current`), 'background')).toBe('var(--chat-accent-soft)');
        }
        expect(declaration(ruleBody(css, '.sb-task-row.is-current .sb-history-task-icon'), 'color')).toBe(
            'var(--chat-accent)'
        );
    });

    it('选中的任务名称在浅色主题使用纯黑，深色主题使用正文色', () => {
        for (const selector of [
            '.sb-task-row.is-current .sb-task-name',
            '.sb-history-subtask.is-current .sb-subtask-name'
        ]) {
            expect(declaration(ruleBody(css, selector), 'color')).toBe('var(--sb-history-current-text)');
        }
        expect(declaration(ruleBody(css, '.sb-task-container'), '--sb-history-current-text')).toBe('#000');
        expect(
            declaration(ruleBody(css, "html[data-theme='dark'] .sb-task-container"), '--sb-history-current-text')
        ).toBe('var(--od-text)');
    });

    it('顶部菜单与任务历史保持左对齐，任务历史共用更窄的右侧留白', () => {
        const navPadding = declaration(ruleBody(css, '.sb-nav-row'), 'padding-inline');
        expect(navPadding).toContain('var(--sb-content-start-inset)');
        expect(navPadding).toContain('var(--sb-content-end-inset)');
        const history = ruleBody(css, '.sb-task-container');
        expect(declaration(history, '--sb-history-end-inset')).toBe('6px');
        const groupsPadding = declaration(ruleBody(css, '.sb-task-groups'), 'padding-inline');
        expect(groupsPadding).toBe('var(--sb-content-start-inset) var(--sb-history-end-inset)');
        // 标题行要多让出滚动条常驻槽位，右边缘才与列表内容对齐：
        // 列表的 scrollbar-gutter:stable 让内容收在 inset + 槽位 处，标题行的切换胶囊
        // 若只留 inset，展开工作空间冒出滚动条时就比任务行右探一个滚动条宽度。
        // 取值前先压掉换行与多余空白：这条 padding 的计算式较长，可能被格式化工具折行。
        const headerPadding = declaration(ruleBody(css, '.sb-task-list-header'), 'padding-inline')
            ?.replace(/\s+/g, ' ')
            .trim();
        expect(headerPadding).toBe(
            'var(--sb-content-start-inset) calc(var(--sb-history-end-inset) + var(--sb-history-scroll-rail))'
        );
    });

    it('任务历史常驻预留滚动条槽位，有/无滚动条两态内容宽度一致', () => {
        const groups = ruleBody(css, '.sb-task-groups');
        // overflow-y:auto 时滚动条只在实际溢出后占布局宽度，列表内容会横向左移一个滚动条宽度。
        // 改成常驻槽位（scrollbar-gutter:stable）后两态内容宽度一致，视觉不跳。
        // 注意这是 CSS 契约断言：两态等宽本身由 Chromium 实现保证，见
        // docs/specifications/scrollbar_specification.md 的实测表。
        expect(declaration(groups, 'overflow-y')).toBe('auto');
        expect(declaration(groups, 'scrollbar-gutter')).toBe('stable');
        // 槽位宽必须与滚动条实际宽度同源：写死 4px 之类会在滚动条改档后留下几像素差值
        expect(declaration(ruleBody(css, '.sb-task-container'), '--sb-history-scroll-rail')).toBe(
            'var(--od-scrollbar-size)'
        );
        // 「容器自身不得出现 scrollbar-width/color」不在这里重复断言：
        // chat-history-scrollbar.test.ts 已用 ruleBodiesIncluding 覆盖全部规则，
        // 此处用 ruleBody 只取首条命中规则，覆盖范围更弱。
    });

    it('两种视图的历史标题、分组标题和目录名共用字号、字重与颜色', () => {
        for (const selector of ['.sb-history-heading', '.sb-date-title', '.sb-workspace-name']) {
            const title = ruleBodiesIncluding(css, selector).join(';');
            expect(declaration(title, 'font-size')).toBe('var(--fs-md)');
            expect(declaration(title, 'font-weight')).toBe('500');
            expect(declaration(title, '-webkit-text-stroke-width')).toBe('0.2px');
            expect(declaration(title, 'color')).toBe('var(--od-text-muted)');
        }
    });

    it('文件夹图标与任务图标共用尺寸', () => {
        const folder = ruleBody(css, '.sb-workspace-icon');
        const task = ruleBody(css, '.sb-task-row .sb-history-task-icon');
        expect(declaration(folder, 'width')).toBe(declaration(task, 'width'));
        expect(declaration(folder, 'height')).toBe(declaration(task, 'height'));
    });

    it('运行中转圈的视觉尺寸小于线性图标槽，避免圆环比消息图标大一圈', () => {
        const slot = ruleBody(css, '.sb-task-row .sb-history-task-icon');
        const spinner = ruleBody(css, '.sb-running-spinner');
        const slotSize = Number(declaration(slot, 'width').replace('px', ''));
        const spinnerSize = Number(declaration(spinner, 'width').replace('px', ''));
        expect(spinnerSize).toBeLessThan(slotSize);
        expect(declaration(spinner, 'width')).toBe(declaration(spinner, 'height'));
        // 圆环是实心描边，不能被 15px 图标槽的宽高选择器拉大：
        // 任何命中任务行内圆环的规则都不许再写 width/height
        for (const body of ruleBodiesIncluding(css, '.sb-task-row .sb-running-spinner')) {
            expect(declaration(body, 'width')).toBeUndefined();
            expect(declaration(body, 'height')).toBeUndefined();
        }
    });

    it('运行中转圈的描边走主题色变量，深色主题只换轨道', () => {
        const spinner = ruleBody(css, '.sb-running-spinner');
        // 旋转弧取品牌强调色，不写字面量，深色主题才能自动跟随
        expect(declaration(spinner, 'border-top-color')).toBe('var(--chat-accent)');
        expect(declaration(spinner, 'border')).toContain('var(--sb-spinner-track)');
        const dark = ruleBody(css, "html[data-theme='dark'] .sb-running-spinner");
        expect(declaration(dark, '--sb-spinner-track')).toBe('color-mix(in srgb, var(--od-text) 18%, transparent)');
        // 深色下不再覆写弧色，避免两套红色并存
        expect(declaration(dark, 'border-top-color')).toBeUndefined();
    });

    it('动效敏感用户下侧边栏转圈停转，与终端卡片转圈同一降级', () => {
        // cssRules 的规则遍历会丢掉 at-rule 前置条件，这里直接在原文里定位媒体块
        const blocks = css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\n\}/g) ?? [];
        const target = blocks.find((block) => block.includes('.sb-running-spinner'));
        expect(target).toBeDefined();
        // 只在该媒体块内的 .sb-running-spinner 规则里断言，别被基础规则的 animation 干扰
        const rule = target!.match(/\.sb-running-spinner\s*\{([^}]*)\}/);
        expect(rule).not.toBeNull();
        expect(rule![1]).toContain('animation: none');
    });

    it('状态色不跟位置走：任务历史行与收起态菜单共用同一套语义色', () => {
        // 同一个状态在两个入口必须同色，否则菜单里的「需补充信息」会变灰
        const cases = [
            { state: 'is-question', color: 'var(--chat-accent)' },
            { state: 'is-failed', color: 'var(--chat-accent)' },
            { state: 'is-unread', color: 'var(--chat-green)' }
        ];
        for (const { state, color } of cases) {
            for (const scope of ['.sb-task-row', '.ctx-icon-sm']) {
                const selector = `${scope} .sb-task-result.${state}`;
                const bodies = ruleBodiesIncluding(css, selector).filter(
                    (body) => declaration(body, 'color') !== undefined
                );
                expect(bodies.length).toBeGreaterThan(0);
                expect(declaration(bodies[0], 'color')).toBe(color);
            }
        }
    });

    it('收起态菜单图标不超出 14px 图标槽', () => {
        // .ctx-icon-sm 在 context-menu.css 里是 14px，状态图标不能比槽还大
        const slot = ruleBody(contextMenuCss, '.ctx-icon-sm');
        const result = ruleBody(css, '.ctx-icon-sm .sb-task-result');
        expect(declaration(slot, 'width')).toBe('14px');
        expect(declaration(result, 'width')).toBe(declaration(slot, 'width'));
        expect(declaration(result, 'height')).toBe(declaration(slot, 'height'));
        // 圆环再小一档，闭环的墨迹才不会比线性图标显得更重
        const spinner = ruleBody(css, '.ctx-icon-sm .sb-running-spinner');
        expect(Number(declaration(spinner, 'width').replace('px', ''))).toBeLessThan(
            Number(declaration(result, 'width').replace('px', ''))
        );
    });

    it('收纳窄滚动条：不用 scrollbar-width，且两处滚动区共用同一套令牌', () => {
        // scrollbar-width:thin 在 Windows 上回退到带箭头的系统经典滚动条，必须避免
        for (const selector of ['.sb-task-groups', '#taskview-chat-history']) {
            for (const body of ruleBodiesIncluding(css, selector)) {
                expect(declaration(body, 'scrollbar-width')).toBeUndefined();
            }
        }
        // 两处滚动区共用同一组颜色令牌；尺寸分档：侧边栏 4px、TaskView 主对话区 6px
        const scopes = [
            { scope: '#task-list-container .sb-task-groups', size: 'var(--od-scrollbar-size)' },
            { scope: '#taskview-chat-history', size: 'var(--od-scrollbar-size-roomy)' }
        ];
        for (const { scope, size } of scopes) {
            const bar = ruleBody(css, `${scope}::-webkit-scrollbar`);
            expect(declaration(bar, 'width')).toBe(size);
            // 横向也要约束，否则横向溢出时回退到系统粗滚动条
            expect(declaration(bar, 'height')).toBe(size);
            const thumb = ruleBody(css, `${scope}::-webkit-scrollbar-thumb`);
            expect(declaration(thumb, 'background')).toBe('var(--od-scrollbar-thumb)');
            const hover = ruleBody(css, `${scope}::-webkit-scrollbar-thumb:hover`);
            expect(declaration(hover, 'background')).toBe('var(--od-scrollbar-thumb-hover)');
        }
        // 令牌在 :root 定义（与主题无关），保证深色下也能解析；
        // theme.css 顶部有 @import（无花括号），cssRules 会把它并进首个规则前缀并跳过该块声明，
        // 所以这里按原文正则断言。
        expect(themeCss).toMatch(/:root\s*\{[^}]*--od-scrollbar-size:\s*4px;/);
        expect(themeCss).toMatch(/--od-scrollbar-thumb:\s*rgba\(0, 0, 0, 0\.14\);/);
        const dark = ruleBody(themeCss, "html[data-theme='dark']");
        expect(declaration(dark, '--od-scrollbar-thumb')).toBe('rgba(255, 255, 255, 0.18)');
        expect(declaration(dark, '--od-scrollbar-thumb-hover')).toBe('rgba(255, 255, 255, 0.28)');
        // 尺寸不能只写在浅色主题块里：深色下变量缺失会让 width 整条声明失效并回退系统粗滚动条
        expect(declaration(dark, '--od-scrollbar-size')).toBeUndefined();
    });

    it('工作空间标题沿分组左边缘对齐，悬停不绘制背景', () => {
        const summary = ruleBody(css, '.sb-task-group > summary');
        const dateTitle = ruleBodiesIncluding(css, '.sb-date-title').join(';');
        expect(declaration(dateTitle, 'margin')).toBe('4px 0 5px');
        expect(declaration(summary, 'padding')).toBe('4px 0');
        expect(declaration(summary, 'cursor')).toBe('pointer');
        expect(ruleBodiesIncluding(css, '.sb-task-group > summary:hover')).toHaveLength(0);
    });

    it('工作空间任务与置顶、时间分组共用任务行左边缘', () => {
        const body = ruleBody(css, '.sb-task-group.is-workspace > .sb-task-group-body');
        for (const property of ['margin', 'padding-left', 'border-inline-start']) {
            expect(declaration(body, property)).toBeUndefined();
        }
    });
});

describe('任务历史子任务分支', () => {
    it('子任务状态与主任务时间共用右侧留白', () => {
        const subtask = ruleBody(css, '.sb-history-subtask');
        expect(declaration(subtask, 'padding-inline')).toBe('7px var(--sb-task-inline-padding)');
    });

    it('时间列贴合内容并靠右对齐，置顶按钮紧跟在时间左侧', () => {
        const meta = ruleBody(css, '.sb-task-meta');
        expect(declaration(meta, 'gap')).toBe('2px');
        const time = ruleBody(css, '.sb-task-time');
        // 宽度改为按 locale 实测（sidebarTimeColumn.ts 写 --sb-task-time-column），
        // CSS 只保留量不出来时的兜底值，因此这里断言的是变量而非写死的 em
        expect(declaration(time, 'inline-size')).toBeUndefined();
        expect(declaration(time, 'min-inline-size')).toBe('var(--sb-task-time-column, 2.8em)');
        expect(declaration(time, 'text-align')).toBe('end');
        expect(declaration(time, 'font-variant-numeric')).toBe('tabular-nums');
        // 测量探针复用该类来取得真实字号，字号一旦变化两侧都会跟着失准
        expect(declaration(time, 'font-size')).toBe('var(--fs-xs)');
    });

    it('时间列不再依赖 overflow 裁切，12 小时制 locale 的长内容不会被截断', () => {
        const time = ruleBody(css, '.sb-task-time');
        // 原先 inline-size:4.5em 配 overflow:hidden + ellipsis 会把 en-US 的「09:05 AM」(45.6px)
        // 截成省略号；现在列宽按 locale 实测撑开，这两条都得消失
        expect(declaration(time, 'overflow')).toBeUndefined();
        expect(declaration(time, 'text-overflow')).toBeUndefined();
        expect(declaration(time, 'white-space')).toBe('nowrap');
    });

    it('直接在父任务下缩进展开，分支线在末项结束', () => {
        const group = ruleBody(css, '.sb-history-subtasks');
        expect(declaration(group, 'padding-inline-start')).toBe('18px');
        expect(declaration(group, 'border-top')).toBeUndefined();
        expect(ruleBodiesIncluding(css, '.sb-history-card:has(> .sb-history-subtasks)')).toHaveLength(0);

        const connector = ruleBodiesIncluding(css, '.sb-history-subtask::after').join(';');
        expect(declaration(connector, 'block-size')).toBe('50%');
        expect(declaration(connector, 'border-block-end')).toBe('1px solid var(--od-border-strong)');
        const stem = ruleBodiesIncluding(css, '.sb-history-subtask:not(:last-of-type)::before').join(';');
        expect(declaration(stem, 'inset-block')).toBe('0');
    });
});
