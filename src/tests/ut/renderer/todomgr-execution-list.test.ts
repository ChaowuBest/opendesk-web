import { describe, expect, test } from '@jest/globals';
import fs from 'fs';
import { parse } from 'postcss';
import { measureRunStampWidth } from '../../../main/applications/todomgr/renderer/execution-list.js';
import { CENTER_CSS } from '../../../main/applications/todomgr/renderer/center-style.js';
import { declaration, ruleBody } from './cssRules.js';

const centerCss = parse(CENTER_CSS);
const sidebarCss = fs.readFileSync(new URL('../../../renderer/styles/custom.css', import.meta.url), 'utf8');

/** 指定选择器的第一条规则里某属性的值。 */
function firstValue(selector: string, prop: string): string | undefined {
    let value: string | undefined;
    centerCss.walkRules(selector, (rule) => {
        rule.walkDecls(prop, (decl) => {
            if (value === undefined) value = decl.value;
        });
    });
    return value;
}

/** 时间列宽探针的替身：按 `widthOf` 决定每个字符串的渲染宽度。 */
function fakeContainer(widthOf: (text: string) => number) {
    const appended: any[] = [];
    const container: any = {
        ownerDocument: {
            createElement: () => {
                const probe: any = {
                    textContent: '',
                    style: { cssText: '' },
                    setAttribute: () => undefined,
                    getBoundingClientRect: () => ({ width: widthOf(probe.textContent) }),
                    remove: () => {
                        const index = appended.indexOf(probe);
                        if (index >= 0) appended.splice(index, 1);
                    }
                };
                return probe;
            }
        },
        appendChild: (probe: any) => appended.push(probe)
    };
    return { container, appended };
}

const t = ((key: string) => key) as any;

describe('执行历史时间列宽', () => {
    test('按最宽样本取值后再留 3px 余量', () => {
        // 三条样本：今天 / 昨天 / 日期格式；取最宽的一条，取整后 +3
        const { container } = fakeContainer((text) => text.length * 2 + 0.4);
        const samples = [
            `${t('renderer.todo.datetime.today')} 23:59`,
            `${t('center.yesterday')} 23:59`,
            'date.format.monthDayTime'
        ];
        const widest = Math.max(...samples.map((text) => text.length * 2 + 0.4));
        expect(measureRunStampWidth(container, t)).toBe(Math.ceil(widest) + 3);
    });

    test('样本用完即移除探针，不往容器里堆节点', () => {
        const { container, appended } = fakeContainer(() => 20);
        measureRunStampWidth(container, t);
        expect(appended).toHaveLength(0);
    });

    test('量不出来时返回 0，交由调用方保留旧值或走 CSS 兜底', () => {
        const { container } = fakeContainer(() => 0);
        expect(measureRunStampWidth(container, t)).toBe(0);
        expect(measureRunStampWidth(null, t)).toBe(0);
    });

    test('列宽取实测变量，91px 只作兜底', () => {
        expect(firstValue('.stack', '--stamp')).toBe('var(--tm-run-stamp-width, 91px)');
    });
});

describe('立即执行按钮样式', () => {
    test('与「新建」按钮同一套描边白底样式，不再使用强调色浅底', () => {
        // 原先 .histactions .run-action 用 accent-tint 浅橙底 + accent 文字，在栏头里比同排按钮显眼得多
        // （用户可见反馈）。改为复用 #tm-create-btn 的一组描边/底色/高度数值。
        const create = (prop: string) => firstValue('#tm-create-btn', prop);
        const run = (prop: string) => firstValue('.histactions .run-action', prop);
        for (const prop of ['height', 'min-height', 'border', 'border-radius', 'background', 'color', 'font-size']) {
            expect(create(prop)).toBeDefined();
            expect(run(prop)).toBe(create(prop));
        }
        expect(run('background')).not.toBe('var(--accent-tint)');
        // hover / active 也不再回到强调色底
        expect(firstValue('.histactions .run-action:hover:enabled', 'background')).toBe('var(--hover)');
    });
});

describe('执行历史条目字号', () => {
    test('执行历史条目字号与侧边栏任务列表同源，不各写一档', () => {
        // 侧边栏任务名取 --fs-md（12px），执行历史条目曾继承 .tm-root 的 --fs-base（13px），
        // 左右两列并排时右侧条目明显大一档（用户可见回归）。
        const sidebarSize = declaration(ruleBody(sidebarCss, '.sb-task-name'), 'font-size');
        expect(sidebarSize).toBe('var(--fs-md)');
        expect(firstValue('.recordbtn', 'font-size')).toBe(sidebarSize);
    });

    test('窄屏容器查询不再单独放大执行历史条目字号', () => {
        // 原先在 @container (max-width: 620px) 里把 .recordbtn 设成 12.5px：
        // 基础字号统一成 12px 后，这条窄屏覆盖反而会让窄屏比宽屏大，必须一并去掉
        centerCss.walkAtRules('container', (atRule) => {
            atRule.walkRules('.recordbtn', (rule) => {
                rule.walkDecls('font-size', () => {
                    throw new Error(`窄屏容器查询仍覆盖 .recordbtn 字号：${atRule.params}`);
                });
            });
        });
    });
});
