import { expect, test } from '@jest/globals';
import { parse } from 'postcss';
import type { Rule } from 'postcss';
import { CENTER_CSS } from '../../../main/applications/todomgr/renderer/center-style.js';

const css = parse(CENTER_CSS);

/** 取一条规则里的属性值（同名属性取第一条）。 */
function declarationsOf(rule: Rule): Record<string, string> {
    const values: Record<string, string> = {};
    rule.walkDecls((decl) => {
        if (values[decl.prop] === undefined) values[decl.prop] = decl.value;
    });
    return values;
}

/** `@media (pointer: coarse)` 块内的全部规则选择器（含 @scope 内嵌套的那块）。 */
function coarseSelectors(): string[] {
    const selectors: string[] = [];
    css.walkAtRules('media', (atRule) => {
        if (!/pointer:\s*coarse/.test(atRule.params)) return;
        atRule.walkRules((rule) => selectors.push(rule.selector));
    });
    return selectors;
}

/** 指定选择器的第一条规则里某属性的值。 */
function firstValue(selector: string, prop: string): string | undefined {
    let value: string | undefined;
    css.walkRules(selector, (rule) => {
        rule.walkDecls(prop, (decl) => {
            if (value === undefined) value = decl.value;
        });
    });
    return value;
}

test('追问输入框与阅读页追问选项不再被触控兜底放大', () => {
    // 发送/停止按钮常态 28px（.agent-send-btn / .agent-clear-btn），coarse 下
    // min-height:44px 会把整个按钮组撑成大块；输入框字号也被 !important 抬到 16px。
    // 与栏头控件同因：本机带触摸屏时 Chromium 命中 (pointer: coarse)。
    expect(coarseSelectors()).toEqual([]);
    // 常态尺寸来自组件自身样式，不在 center-style 里另写一档
    expect(firstValue('agent-input[compact] #agent-input-textarea', 'font-size')).toBeUndefined();
});

test('栏头底线比内容区多让出 5px，标题与按钮位置不变', () => {
    // 底线在栏头底边：往下压 5px 只能靠 min-height 与 padding-bottom 同步 +5px，
    // 这样内容区（min-height - padding-top - padding-bottom）保持不变，标题/按钮不动；
    // padding-top 承担顶部拖拽区避让（--od-titlebar-height），必须保持原值。
    // 规则写成选择器组（.listbar, .detailhead {…}），按选择器组包含匹配而不是精确匹配。
    let barRule: Rule | undefined;
    css.walkRules((rule) => {
        if (barRule === undefined && rule.selectors.includes('.listbar') && rule.selectors.includes('.detailhead')) {
            barRule = rule;
        }
    });
    expect(barRule).toBeDefined();
    const values = declarationsOf(barRule!);
    const minHeight = values['min-height'].replace(/\s+/g, '');
    expect(minHeight).toBe('calc(var(--od-titlebar-height,32px)+41px)');
    expect(values['padding-bottom']).toBe('5px');
    expect(values['padding-top']).toBe('var(--od-titlebar-height, 32px)');
    // 内容区 = 41 - 5 = 36px，与压线前一致
    const contentHeight = Number(/\+(\d+)px\)$/.exec(minHeight)?.[1]) - 5;
    expect(contentHeight).toBe(36);
});

test('窄屏堆叠的详情头不受压线影响', () => {
    // 窄屏下详情头离开窗口顶部（不与列表栏连成一条线），高度与上下留白保持原值
    let found = false;
    css.walkAtRules('container', (atRule) => {
        if (!/691px/.test(atRule.params)) return;
        atRule.walkRules('.detailhead', (rule) => {
            found = true;
            const values = declarationsOf(rule);
            expect(values['min-height']).toBe('44px');
            expect(values['padding-top']).toBe('7px');
            expect(values['padding-bottom']).toBe('7px');
        });
    });
    expect(found).toBe(true);
});

test('栏头控件不被触控兜底撑大：新建按钮与排序触发器都保持 28px 行高', () => {
    // 本机带触摸屏时 Chromium 会命中 (pointer: coarse)：min-height/min-width:44px 会把
    // 新建按钮撑成 59×45px、排序触发器撑成 44×44，排序触发器 hover 灰底显形后
    // 比同排 28px 控件大一圈（用户可见回归）。
    // 命中检查必须用子串：触控兜底常写成选择器组（#tm-create-btn, .xxx {…}），
    // postcss 的 rule.selector 是整组原文（含逗号换行），精确匹配整组会漏检（假绿灯，踩过）。
    const coarse = coarseSelectors();
    expect(coarse.some((selector) => selector.includes('#tm-create-btn'))).toBe(false);
    expect(coarse.some((selector) => selector.includes('.plan-sort-select'))).toBe(false);
    expect(firstValue('#tm-create-btn', 'height')).toBe('28px');
    expect(firstValue('#tm-create-btn', 'min-height')).toBe('28px');
});

test('排序触发器常态 28×28，与栏头其它控件等大', () => {
    expect(firstValue('.plan-sort-select .od-dropdown', '--od-dropdown-control-height')).toBe('28px');
    expect(firstValue('.plan-sort-select .od-dropdown-control', 'width')).toBe('28px');
    expect(firstValue('.plan-sort-select .od-dropdown-control', 'height')).toBe('28px');
});

test('栏头收起排序入口时整块隐藏，标题优先占用宽度', () => {
    // 宽度不足时先收起排序（entry.ts 实测标题截断后写入 listbar-compact），
    // 因此隐藏必须落在排序槽本身，标题的 truncate 只在极窄宽度下兜底。
    expect(firstValue('.listbar.listbar-compact .plan-sort-slot', 'display')).toBe('none');
});
