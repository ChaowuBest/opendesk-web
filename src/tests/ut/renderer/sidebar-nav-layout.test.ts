import { describe, expect, it } from '@jest/globals';
import fs from 'fs';
import { allRules, declaration, ruleBodiesIncluding, ruleBody } from './cssRules.js';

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

    it('自动化任务入口的悬停高亮覆盖整行，不只覆盖左半边的导航按钮', () => {
        // 「标为已读」胶囊是 #open-automation-btn 的兄弟节点，整行容器才是它的父级。
        // 底色曾挂在 .sb-nav-btn 上：悬停时只覆盖左侧按钮，右半行（未读计数 + 胶囊）留白，
        // 观感是浮层被切掉一半（用户可见回归）。
        const hover = allRules(css).filter((rule) => rule.selectors.includes('.sb-nav-row .sb-automation:hover'));
        expect(hover).toHaveLength(1);
        expect(hover[0].selectors).toContain('.sb-nav-row .sb-automation:focus-within');
        expect(declaration(hover[0].body, 'background')).toBe('color-mix(in srgb, var(--od-text) 7%, transparent)');
        // 按钮自身不得再自绘底色：与整行底色叠加会变成一块深色半行
        for (const selector of [
            '.sb-nav-row .sb-automation > .sb-nav-btn:hover',
            '.sb-nav-row .sb-automation > .sb-nav-btn-active'
        ]) {
            expect(declaration(ruleBody(css, selector), 'background')).toBe('transparent');
        }
        // 基础规则不设 padding：背景左边缘与相邻导航按钮的背景对齐（展开态的右侧留白见下一条用例）
        for (const property of ['padding', 'padding-inline']) {
            expect(declaration(ruleBody(css, '.sb-automation'), property)).toBeUndefined();
        }
        // 收起态窄条按钮复用了 .sb-automation 类：整行底色必须限定在 .sb-nav-row 内，
        // 否则会压过 .sb-collapsed-btn:hover 的底色，让窄条里只有自动化任务按钮变灰
        const bare = allRules(css)
            .filter((rule) =>
                rule.selectors.some((selector) => /^\.sb-automation:(hover|focus-within)$/.test(selector))
            )
            .filter((rule) => declaration(rule.body, 'background') !== undefined);
        expect(bare).toEqual([]);
    });

    it('已读胶囊绝对定位不占布局宽度，非悬停透明隐藏时不挤压标题，间距仍与上下同源', () => {
        // 胶囊若在文档流里参与 flex 布局，非悬停 opacity:0 隐藏时会按整段文案宽度占位，
        // 把「自动化任务」挤成省略号。脱离文档流后无论显隐都不挤压 #open-automation-btn。
        const pill = ruleBody(css, '.sb-automation-read');
        expect(declaration(pill, 'position')).toBe('absolute');
        expect(declaration(ruleBody(css, '.sb-automation'), 'padding-inline-end')).toBeUndefined();
        expect(declaration(ruleBody(css, '.sb-automation .sb-nav-btn'), 'min-width')).toBe('0');

        // 行盒高度来自导航按钮的 min-height，胶囊在其中居中，上下各余 (行高 - 胶囊高) / 2。
        // 右侧留白写同一个表达式：否则胶囊贴着行尾，与上下间隙不对称。
        const rowHeight = parseFloat(declaration(ruleBody(css, '.sb-nav-btn'), 'min-height')!);
        const pillHeight = parseFloat(declaration(pill, 'height')!);
        expect((rowHeight - pillHeight) / 2).toBeGreaterThan(0);
        const expectedInset = `calc((${rowHeight}px-${pillHeight}px)/2)`;
        expect(declaration(pill, 'top')?.replace(/\s+/g, '')).toBe(expectedInset);
        expect(declaration(pill, 'inset-inline-end')?.replace(/\s+/g, '')).toBe(expectedInset);
        // 浮层胶囊浮在按钮上方时需要不透明底色，避免下方文案透出重叠
        expect(declaration(pill, 'background')).toBe('var(--od-bg)');
        expect(declaration(ruleBody(css, '.sb-automation-read-label'), 'text-overflow')).toBe('ellipsis');
    });

    it('无悬停设备常显的已读胶囊回到行内占位，不用浮层遮住标题与未读数', () => {
        // 触摸/粗指针设备没有 hover 显隐，胶囊常显；绝对定位浮在不透明底色上会盖住
        // 「自动化任务」文案尾部与未读数。悬停能力媒体（hover:none / pointer:coarse）
        // 与桌面隐藏规则（hover:hover + pointer:fine）互补，常显时改回文档流布局占位。
        expect(css).toMatch(
            /@media \(hover: none\), \(pointer: coarse\)\s*\{\s*\.sb-automation-read\s*\{[^}]*position:\s*static;[^}]*inset:\s*auto/
        );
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

    it('标题后的任务数量常显且不参与标题省略', () => {
        const heading = ruleBody(css, '.sb-history-heading');
        // 标题与数量是同一行的两个片段：标题自身收缩省略，数量永远完整可见
        expect(declaration(heading, 'display')).toBe('flex');
        expect(declaration(heading, 'flex')).toBe('1 1 auto');
        expect(declaration(heading, 'min-width')).toBe('0');
        expect(declaration(ruleBody(css, '.sb-history-title'), 'text-overflow')).toBe('ellipsis');
        expect(declaration(ruleBody(css, '.sb-history-title'), 'min-width')).toBe('0');
        const count = ruleBody(css, '.sb-history-count');
        expect(declaration(count, 'flex')).toBe('none');
        // 数量比标题低一档，避免把标题挤成次要信息
        expect(declaration(count, 'font-size')).toBe('var(--fs-xs)');
        expect(declaration(count, 'color')).toBe('var(--sb-history-muted)');
    });

    it('两种视图共用紧凑的任务行距', () => {
        const row = ruleBody(css, '.sb-task-row-main');
        expect(declaration(ruleBody(css, '.sb-task-name'), 'font-size')).toBe('var(--fs-md)');
        expect(declaration(row, 'min-height')).toBe('27px');
        const minHeight = parseFloat(declaration(row, 'min-height')!);
        const padding = parseFloat(declaration(row, 'padding-block')!);
        for (const action of ['pin', 'archive', 'more']) {
            const button = ruleBody(css, `.sb-history-${action}`);
            expect(minHeight - 2 * padding).toBeGreaterThanOrEqual(parseFloat(declaration(button, 'height')!));
        }
        expect(declaration(row, 'padding-block')).toBe('4.5px');
        expect(declaration(row, 'padding-inline')).toBe('var(--sb-task-start-padding) var(--sb-task-inline-padding)');
        expect(ruleBodiesIncluding(css, '.sb-task-groups.is-time-view .sb-task-row-main')).toHaveLength(0);
        expect(declaration(ruleBody(css, '.sb-history-card + .sb-history-card'), 'margin-top')).toBe('1px');
    });

    it('任务行向左扩展悬停背景，行内容相对分组标题缩进 10px', () => {
        const history = ruleBody(css, '.sb-task-container');
        const row = ruleBody(css, '.sb-task-row');
        expect(declaration(history, '--sb-task-start-padding')).toBe('6px');
        expect(declaration(row, 'margin-inline-start')).toBe('calc(-1 * var(--sb-task-start-padding))');
        expect(declaration(row, 'padding-left')).toBe('10px');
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
        expect(declaration(ruleBody(css, '.sb-task-groups'), 'padding-left')).toBeUndefined();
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

    it('文件夹图标、分类图标与任务图标共用尺寸', () => {
        const folder = ruleBody(css, '.sb-workspace-icon');
        const task = ruleBody(css, '.sb-task-row .sb-history-task-icon');
        // 日期分类标题的图标（置顶的图钉、今天/更早的日历）与文件夹图标同一档：
        // 时间视图与工作空间视图切换时，分类名的水平起点不能因为图标尺寸不同而左右跳
        const groupIcon = ruleBodiesIncluding(css, '.sb-date-group-icon').join(';');
        for (const body of [folder, groupIcon]) {
            expect(declaration(body, 'width')).toBe(declaration(task, 'width'));
            expect(declaration(body, 'height')).toBe(declaration(task, 'height'));
            expect(declaration(body, 'color')).toBe(declaration(folder, 'color'));
        }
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
        expect(declaration(summary, 'cursor')).toBe('pointer');
        expect(ruleBodiesIncluding(css, '.sb-task-group > summary:hover')).toHaveLength(0);
    });

    it('长状态标记可换行，为分组名称和折叠箭头保留空间', () => {
        const badge = ruleBody(css, '.sb-group-badge');
        expect(declaration(badge, 'max-inline-size')).toBe('55%');
        expect(declaration(badge, 'white-space')).toBe('normal');
        const name = ruleBody(css, '.sb-date-group-name');
        expect(declaration(name, 'min-width')).toBe('0');
        expect(declaration(name, 'text-overflow')).toBe('ellipsis');
        expect(declaration(ruleBody(css, '.sb-date-title .sb-date-chevron'), 'flex')).toBe('none');
    });

    it('时间分类名与文件夹行共用同一组标题行盒数值', () => {
        // 用户可见问题：文件夹行顶上留白正常，而「今天」「更早」贴顶。
        // 两行都是 border-box（Tailwind preflight 给所有元素设了 box-sizing:border-box），
        // 所以只要 min-height / padding / gap / align-items 取同一组值，行高与文字留白就一致。
        const summary = ruleBody(css, '.sb-task-group > summary');
        const title = ruleBody(css, 'button.sb-date-title');
        for (const property of ['min-height', 'padding', 'align-items', 'gap']) {
            const value = declaration(summary, property);
            expect(value).toBeDefined();
            expect(declaration(title, property)).toBe(value);
        }
        // 不要靠 padding/margin 堆高度：两侧都只由 min-height 撑起 29px 行盒
        expect(declaration(summary, 'min-height')).toBe('29px');
        expect(declaration(title, 'margin')).toBeUndefined();
        // 显式加 content-box 会让两侧行盒各涨 8px，整列间距被撑开（回归过）
        for (const body of [summary, title]) {
            expect(declaration(body, 'box-sizing')).toBeUndefined();
        }
    });

    it('工作空间任务与置顶、时间分组共用任务行左边缘', () => {
        const body = ruleBody(css, '.sb-task-group.is-workspace > .sb-task-group-body');
        for (const property of ['margin', 'padding-left', 'border-inline-start']) {
            expect(declaration(body, property)).toBeUndefined();
        }
    });
});

describe('日期分组收起', () => {
    it('标题整行可点，背景保持透明', () => {
        // 共享排版规则是 .sb-date-title，按钮补 UA 缺口的规则是 button.sb-date-title，聚合断言
        const title = ruleBodiesIncluding(css, '.sb-date-title').join(';');
        expect(declaration(title, 'cursor')).toBe('pointer');
        expect(declaration(title, 'background')).toBe('transparent');
    });

    it('按钮规则不覆盖共享排版，字号字重颜色只有一个来源', () => {
        // button 规则特异性更高，写 font/color 会压过共享排版规则（回归过：分类字体变大变黑）
        const button = ruleBody(css, 'button.sb-date-title');
        for (const property of ['font', 'font-size', 'font-weight', 'color']) {
            expect(declaration(button, property)).toBeUndefined();
        }
    });

    it('箭头与分类名称拉开间距，颜色比标题更淡', () => {
        const chevron = ruleBody(css, '.sb-date-title .sb-date-chevron');
        // inline 布局让箭头自然落在文字右侧，不用绝对定位钉在行尾
        expect(declaration(chevron, 'position')).toBeUndefined();
        expect(declaration(chevron, 'margin-inline-start')).toBe('5px');
        expect(declaration(chevron, 'inline-size')).toBe('1em');
        // 比分类标题（--od-text-muted）更淡一档
        expect(declaration(chevron, 'color')).toBe('var(--od-text-disabled)');
        // 共享 chevron 的 2.5 线宽为菜单箭头设计，小尺寸下收细
        expect(declaration(ruleBody(css, '.sb-date-title .sb-date-chevron svg'), 'stroke-width')).toBe('2');
    });

    it('收起态箭头朝右、展开态旋成朝下，两个状态可区分', () => {
        // 收起（常显）朝右表达「可展开」；hover 展开行旋成朝下表达「可收起」
        const collapsed = ruleBody(css, '.sb-task-group[data-collapsed] .sb-date-chevron');
        expect(declaration(collapsed, 'transform')).toBe('rotate(0deg)');
        const reveal = ruleBody(css, '.sb-date-title:hover .sb-date-chevron');
        expect(declaration(reveal, 'transform')).toBe('rotate(90deg)');
    });

    it('收起分组的组间距与工作空间文件夹行取同一档', () => {
        // 用户可见问题：全部收起时「置顶→今天/更早」的间距比工作空间视图里
        // 相邻文件夹行的间距大一截（曾给收起态单独加 margin-block-end:12px）。
        // 两处都是一行标题，呼吸位必须一致：都不加额外间距，只剩 29px 行盒的上下 padding。
        for (const body of ruleBodiesIncluding(css, '[data-collapsed]')) {
            expect(declaration(body, 'margin-block-end')).toBeUndefined();
        }
        // 判定只看「前一个分组是否收起」，与后一个分组展开/收起无关：
        // 7px 的语义是分隔上一组的内容行与下一组标题，前一组收起就没有内容行要隔开。
        // 曾按「后一组也收起」收窄条件，导致「置顶收起 + 今天展开」时又冒出 7px——
        // 表现就是同一个分类的上下边距随展开/收起变化。
        const collapsedNext = ruleBody(css, '.sb-task-group.is-date-group[data-collapsed] + .sb-task-group');
        expect(declaration(collapsedNext, 'margin-top')).toBe('0');
        // 展开态的下一条分组仍有内容行要隔开，保留 7px（不回退）
        expect(declaration(ruleBody(css, '.sb-task-group.is-date-group + .sb-task-group'), 'margin-top')).toBe('7px');
        // 工作空间之间本就没有额外间距，这是「合适」的那一档基准
        expect(ruleBodiesIncluding(css, '.sb-task-group.is-workspace + ')).toHaveLength(0);
    });

    it('展开态箭头 hover 才显示，收起态箭头常显', () => {
        // 收起态箭头常显是功能要求：收起后列表里看不到分组内容，
        // 没有常显箭头就无法发现这里可以点开
        const collapsed = ruleBody(css, '.sb-task-group[data-collapsed] .sb-date-chevron');
        expect(declaration(collapsed, 'opacity')).toBe('1');
        // 展开态默认 opacity:0，hover 标题行才浮现
        const hidden = ruleBody(css, '.sb-date-title .sb-date-chevron');
        expect(declaration(hidden, 'opacity')).toBe('0');
        const reveal = ruleBody(css, '.sb-date-title:hover .sb-date-chevron');
        expect(declaration(reveal, 'opacity')).toBe('1');
    });

    it('置顶任务名略微加粗，颜色介于普通和选中文字之间，选中时沿用选中色', () => {
        const pinned = ruleBody(css, '.sb-task-group[data-group-id="pinned"] .sb-task-name-text');
        expect(declaration(pinned, 'color')).toBe(
            'color-mix(in srgb, currentColor 45%, var(--sb-history-current-text))'
        );
        expect(declaration(pinned, 'font-weight')).toBe('450');
        expect(declaration(pinned, '-webkit-text-stroke-width')).toBeUndefined();
    });

    it.each(['pin', 'archive', 'more'])('%s 按钮只在 hover/焦点时显示，不做触摸设备常显兜底', (action) => {
        // 鸿蒙 PC 内核把主输入设备报成触摸类（hover: none），曾经的
        // @media (hover: none) 常显兜底导致所有任务的 pin 图标全部显示。
        // 现统一所有平台：默认隐藏，仅 hover 和行内焦点两条路径显示。
        const hidden = ruleBody(css, `.sb-history-${action}`);
        expect(declaration(hidden, 'position')).toBe('absolute');
        expect(declaration(hidden, 'opacity')).toBe('0');
        // 隐形但可点会成为任务行正中间的误触靶子（误点即静默置顶），
        // 不可见的默认态必须同时不可点，两处状态成对切换
        expect(declaration(hidden, 'pointer-events')).toBe('none');
        // 不能用 visibility:hidden 换掉隐形态：那会让按钮不可聚焦（且不可点），
        // 行内 :focus-within 的键盘入口随之失效
        expect(declaration(hidden, 'visibility')).toBeUndefined();

        // 两条显示路径共用同一规则体（ruleBody 命中选择器组里的任一成员）
        const reveal = ruleBody(css, `.sb-task-row:hover .sb-history-${action}`);
        expect(declaration(reveal, 'position')).toBe('static');
        expect(declaration(reveal, 'opacity')).toBe('1');
        expect(declaration(reveal, 'pointer-events')).toBe('auto');
        const focused = ruleBody(css, `.sb-task-row:focus-within .sb-history-${action}`);
        expect(declaration(focused, 'position')).toBe('static');
        expect(declaration(focused, 'opacity')).toBe('1');
    });

    it('除白名单外没有规则再给置顶按钮加常显路径', () => {
        // 白名单按选择器判定，不能靠规则体文本比对：@media 里一字不差的 `opacity: 1`
        // 会被当成同一条规则放行（本次删掉的就是这种形态）。
        const REVEAL_SELECTORS = ['.sb-task-row:hover .sb-history-pin', '.sb-task-row:focus-within .sb-history-pin'];
        // 也不用固定片段枚举扫描面：`.sb-history-pin` 抓不到 `[data-pin-task]`，
        // `.sb-task-row` 又会把左滑删除按钮的常显规则一起算成误报。改成按选择器结构判定：
        // 只有最右侧复合选择器（决定命中元素的那个）才说明规则打在这个按钮上。
        //   - 主体含按钮的两个模板钩子（类名 + data-pin-task）→ 直接算按钮；
        //   - 主体是 button 且祖先落在按钮容器内 → 算按钮（覆盖不点名类名的后代规则）。
        const PIN_MARKUP = ['.sb-history-pin', 'data-pin-task'];
        const PIN_CONTAINERS = ['.sb-task-meta', '.sb-task-row'];
        const targetsPin = (selector: string): boolean => {
            const subject = selector.split(/[\s>+~]+/).pop() as string;
            if (PIN_MARKUP.some((markup) => subject.includes(markup))) return true;
            return /^button/.test(subject) && PIN_CONTAINERS.some((container) => selector.includes(container));
        };
        const pinRules = allRules(css).filter((rule) => rule.selectors.some(targetsPin));
        expect(pinRules.length).toBeGreaterThan(0);
        const offenders = pinRules
            .filter((rule) => declaration(rule.body, 'opacity') === '1')
            .flatMap((rule) => rule.selectors)
            .filter((selector) => targetsPin(selector) && !REVEAL_SELECTORS.includes(selector));
        expect(offenders).toEqual([]);
    });

    it('触摸设备没有 hover，箭头常显且展开态仍旋成朝下', () => {
        // 分组标题整行可点，箭头只是状态指示，触摸设备常显不影响可达性
        // （与置顶按钮不同，后者已移除 @media (hover: none) 兜底）；只常显不旋转的话，
        // 触摸设备上展开/收起的箭头同为朝右，两个状态无从区分。
        // 截取 media 块用配平计数，不能用非贪婪正则：块内有多条规则时会在第一条就截断
        const blocks: string[] = [];
        for (const match of css.matchAll(/@media \(hover: none\)\s*\{/g)) {
            let depth = 1;
            let cursor = match.index! + match[0].length;
            const start = cursor;
            while (cursor < css.length && depth > 0) {
                if (css[cursor] === '{') depth++;
                else if (css[cursor] === '}') depth--;
                cursor++;
            }
            blocks.push(css.slice(start, cursor - 1));
        }
        const block = blocks.find((body) => body.includes('.sb-date-title .sb-date-chevron'));
        expect(block).toBeTruthy();
        expect(declaration(ruleBody(block!, '.sb-date-title .sb-date-chevron'), 'opacity')).toBe('1');
        // 选择器必须压过顶层收起规则（.sb-task-group[data-collapsed] .sb-date-chevron，
        // 特异性 0,3,0），否则收起+触摸时箭头被 media 内规则旋成朝下
        const expanded = ruleBody(
            block!,
            '.sb-task-group.is-date-group:not([data-collapsed]) > .sb-date-title .sb-date-chevron'
        );
        expect(declaration(expanded, 'transform')).toBe('rotate(90deg)');
    });

    it('收起态由 CSS 隐藏，展开/收起共用子任务分支的 180ms 高度过渡', () => {
        // 隐藏写在 data-collapsed 属性上，不写内联样式：动画先让面板以目标高度参与布局
        const hide = ruleBody(css, '.sb-task-group.is-date-group[data-collapsed] > .sb-task-group-body');
        expect(declaration(hide, 'display')).toBe('none');
        const animating = ruleBody(css, '.sb-task-group-body.is-animating');
        expect(declaration(animating, 'overflow')).toBe('clip');
        expect(declaration(animating, 'transition')).toBe('height 180ms ease');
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

    it('分支箭头与分类标题箭头共用间距、颜色和过渡', () => {
        // 两处箭头是同一语义（展开/收起一个容器），不该各有一套数值：
        // 逐条比对而不是各写常量，任一侧改了另一边没跟上都会在这里报出来
        const groupChevron = ruleBody(css, '.sb-date-title .sb-date-chevron');
        const branchChevron = ruleBody(css, '.sb-history-branch-chevron');
        for (const property of ['margin-inline-start', 'inline-size', 'color', 'opacity', 'transform', 'transition']) {
            expect(declaration(branchChevron, property)).toBe(declaration(groupChevron, property));
        }
        // 线宽同理：13px 下共享的 2.5 偏重，两处一起收细
        expect(declaration(ruleBody(css, '.sb-history-branch-chevron svg'), 'stroke-width')).toBe(
            declaration(ruleBody(css, '.sb-date-title .sb-date-chevron svg'), 'stroke-width')
        );
        // 箭头与文字同一行，靠文字定位；行尾绝对定位会被任务名剩余宽度顶到远离文字的位置
        expect(declaration(branchChevron, 'position')).toBeUndefined();
    });

    it('分支箭头盒子钉成正方形，旋转不改变包围盒', () => {
        // 箭头靠 rotate 表达展开态。盒子不是正方形时（继承任务名的 1.3 行高 →
        // 宽 12 × 高 15.6），旋转 90° 后包围盒变成 15.6 × 12：
        // 箭头相对文字右移半个行高（实测 2.7px），观感宽度也和分类箭头对不上。
        const branchChevron = ruleBody(css, '.sb-history-branch-chevron');
        expect(declaration(branchChevron, 'inline-size')).toBe('1em');
        expect(declaration(branchChevron, 'block-size')).toBe('1em');
        // line-height 必须显式写死：不写就继承任务名的 line-height:1.3
        expect(declaration(branchChevron, 'line-height')).toBe('1');
    });

    it('展开态箭头 hover 才淡入，折叠态常显朝右', () => {
        // 折叠态常显：分支收起后列表里看不到子任务，没有常显箭头就无从发现可以再展开
        const collapsed = ruleBody(css, ".sb-task-name[aria-expanded='false'] > .sb-history-branch-chevron");
        expect(declaration(collapsed, 'opacity')).toBe('1');
        expect(declaration(collapsed, 'transform')).toBe('rotate(0deg)');
        const hidden = ruleBody(css, '.sb-history-branch-chevron');
        expect(declaration(hidden, 'opacity')).toBe('0');
        const reveal = ruleBody(css, '.sb-task-row:hover .sb-history-branch-chevron');
        expect(declaration(reveal, 'opacity')).toBe('1');
        const expanded = ruleBody(css, ".sb-task-name[aria-expanded='true'] > .sb-history-branch-chevron");
        expect(declaration(expanded, 'transform')).toBe('rotate(90deg)');
    });

    it('不支持 hover 的设备始终显示任务分支箭头', () => {
        const blocks = [...css.matchAll(/@media\s*\(hover:\s*none\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)];
        const block = blocks.find((match) => match[1].includes('.sb-task-name > .sb-history-branch-chevron'));
        expect(declaration(ruleBody(block?.[1] ?? '', '.sb-task-name > .sb-history-branch-chevron'), 'opacity')).toBe(
            '1'
        );
    });

    it('工作空间分组的箭头与日期分组箭头共用间距、颜色和过渡', () => {
        // 侧边栏里一共有三处折叠（置顶/今天等分类、工作空间文件夹、任务子分支），
        // 它们都是「标题行 + 可折叠面板」，观感必须同源。
        const dateChevron = ruleBody(css, '.sb-date-title .sb-date-chevron');
        const workspaceChevron = ruleBody(css, '.sb-workspace-chevron');
        for (const property of ['margin-inline-start', 'inline-size', 'color', 'opacity']) {
            expect(declaration(workspaceChevron, property)).toBe(declaration(dateChevron, property));
        }
        // 线宽同样收细一档
        expect(declaration(ruleBody(css, '.sb-workspace-chevron svg'), 'stroke-width')).toBe(
            declaration(ruleBody(css, '.sb-date-title .sb-date-chevron svg'), 'stroke-width')
        );
        // 旋转写在内部 svg 上：span 继承标题行高，非正方形盒子旋转后包围盒变形，
        // 箭头会相对文字偏移（任务行分支箭头踩过同一个坑）
        expect(declaration(ruleBody(css, '.sb-workspace-chevron'), 'transform')).toBeUndefined();
        expect(
            declaration(
                ruleBody(css, '.sb-task-group.is-workspace[open] > summary .sb-workspace-chevron svg'),
                'transform'
            )
        ).toBe('rotate(90deg)');
    });

    it('工作空间箭头展开态 hover 才淡入，收起态常显朝右', () => {
        const hidden = ruleBody(css, '.sb-workspace-chevron');
        expect(declaration(hidden, 'opacity')).toBe('0');
        const reveal = ruleBody(css, '.sb-task-group.is-workspace > summary:hover .sb-workspace-chevron');
        expect(declaration(reveal, 'opacity')).toBe('1');
        // 收起态常显：分组收起后看不到内容，没有常显箭头就无从发现可以点开
        const collapsed = ruleBody(css, '.sb-task-group.is-workspace:not([open]) > summary .sb-workspace-chevron');
        expect(declaration(collapsed, 'opacity')).toBe('1');
    });

    it('工作空间分组收起过程中的 body 保持可见，高度过渡才播得出来', () => {
        // display:none 会让过渡直接失效（元素不参与布局），
        // 与日期分组同一机制：.is-animating 期间豁免隐藏，播完由 JS 摘除节点
        const animating = ruleBody(css, '.sb-task-group.is-workspace:not([open]) > .sb-task-group-body.is-animating');
        expect(declaration(animating, 'display')).toBe('block');
        expect(
            declaration(ruleBody(css, '.sb-task-group.is-workspace:not([open]) > .sb-task-group-body'), 'display')
        ).toBe('none');
    });

    it('任务名收窄后箭头仍紧跟在文字右侧，省略号只作用于文字', () => {
        // 名称块是按钮内部的行内组合，自身不能承担 overflow：否则箭头会被一起裁掉或顶到行尾
        const name = ruleBody(css, '.sb-task-name');
        expect(declaration(name, 'overflow')).toBeUndefined();
        expect(declaration(name, 'text-overflow')).toBeUndefined();
        expect(declaration(ruleBody(css, 'button.sb-task-name'), 'display')).toBe('flex');
        // 省略号落在内层文字上
        const text = ruleBody(css, '.sb-task-name-text');
        expect(declaration(text, 'overflow')).toBe('hidden');
        expect(declaration(text, 'text-overflow')).toBe('ellipsis');
        expect(declaration(text, 'white-space')).toBe('nowrap');
    });
});
