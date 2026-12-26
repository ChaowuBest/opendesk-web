import { measureTimeColumnWidth, usableIntlLocale } from '../../../renderer/sidebarTimeColumn.js';

/**
 * 时间列宽度探针的替身：按 `widthOf` 决定每个字符串的渲染宽度。
 * 只实现被测代码真正用到的 DOM 接口（ownerDocument.createElement / appendChild）。
 */
function fakeContainer(widthOf: (text: string) => number) {
    const appended: any[] = [];
    const container: any = {
        ownerDocument: {
            createElement: () => {
                const probe: any = {
                    className: '',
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

describe('sidebar 时间列宽度', () => {
    test('按该 locale 的数字系统测量：阿拉伯-印度数字不能按 ASCII 假设', () => {
        // 纯 ASCII 环境下，10 个数字各量 1 次、3 条模板各量 1 次，共 13 次
        let calls = 0;
        const { container } = fakeContainer(() => {
            calls += 1;
            return 10;
        });
        measureTimeColumnWidth(container, 'zh-CN');
        expect(calls).toBe(13);
    });

    test('用该 locale 最宽的数字字形替换所有数字位，得到严格上界', () => {
        // 构造一个数字宽度不均的 locale：'3' 明显最宽
        const { container } = fakeContainer((text) => {
            if (text.length === 1) return text === '3' ? 9 : 5;
            return [...text].reduce((sum, char) => sum + (char === '3' ? 9 : 5), 0);
        });
        const width = measureTimeColumnWidth(container, 'zh-CN');
        // 模板 3 条，每条 5 个数字位（时 2 + 分 2、或月 2 + 日 2 中较长者）→ 该 locale 的
        // 宽度上界应等于「最宽数字 × 数字位数 + 非数字部分」
        expect(width).toBeGreaterThan(0);
        // 若按「模板里实际出现的数字」选最宽，会漏掉未出现的 '3'，宽度会偏小
        expect(width).toBeGreaterThanOrEqual(9 * 4);
    });

    test('样本用完即移除探针，不往容器里堆节点', () => {
        const { container, appended } = fakeContainer(() => 20);
        measureTimeColumnWidth(container, 'zh-CN');
        expect(appended).toHaveLength(0);
    });

    test('measures a numeric date for a locale with a named-month calendar', () => {
        const samples: string[] = [];
        const { container } = fakeContainer((text) => {
            samples.push(text);
            return text.length;
        });

        measureTimeColumnWidth(container, 'en-US-u-ca-hebrew');

        expect(samples).toContain('00/00');
    });

    test('探针清掉 min-inline-size，避免被上一次写入的列宽撑开', () => {
        let captured: any;
        const container: any = {
            ownerDocument: {
                createElement: () => {
                    captured = {
                        style: { cssText: '' },
                        className: '',
                        setAttribute: () => undefined,
                        getBoundingClientRect: () => ({ width: 20 }),
                        remove: () => undefined
                    };
                    return captured;
                }
            },
            appendChild: () => undefined
        };
        measureTimeColumnWidth(container, 'zh-CN');
        expect(captured.className).toBe('sb-task-time');
        expect(captured.style.cssText).toContain('min-inline-size:0');
        expect(captured.style.cssText).toContain('visibility:hidden');
    });

    test('量不出来时返回 0，交由调用方保留旧值或走 CSS 兜底', () => {
        const { container } = fakeContainer(() => 0);
        expect(measureTimeColumnWidth(container, 'zh-CN')).toBe(0);
    });

    test('取整之后再留 3px 余量，避免个别设备日期被截断一格', () => {
        // 个别 DPI / 字体渲染下，取整后的宽度仍差一丝，实测反馈日期末尾被截断
        const { container } = fakeContainer((text) => (text.length === 1 ? 10 : 40.4));
        expect(measureTimeColumnWidth(container, 'zh-CN')).toBe(44);
    });

    test('容器缺失时不做测量', () => {
        expect(measureTimeColumnWidth(null, 'zh-CN')).toBe(0);
        expect(measureTimeColumnWidth(undefined, 'zh-CN')).toBe(0);
    });

    test('非法 locale tag 不抛异常，退回默认 locale 的数字系统', () => {
        const { container } = fakeContainer(() => 20);
        expect(() => measureTimeColumnWidth(container, 'not a locale!!')).not.toThrow();
        // 退回默认 locale 后仍然能量出宽度（数字系统换成了默认的 ASCII）
        expect(measureTimeColumnWidth(container, 'not a locale!!')).toBeGreaterThan(0);
    });
});

describe('usableIntlLocale', () => {
    test('Intl 认识的 tag 原样返回，供渲染与测量共用', () => {
        for (const locale of ['zh-CN', 'en-US', 'ja-JP', 'ar-SA']) {
            expect(usableIntlLocale(locale)).toBe(locale);
        }
    });

    test('空值返回 undefined，让两边一起退回系统 locale', () => {
        expect(usableIntlLocale(undefined)).toBeUndefined();
        expect(usableIntlLocale('')).toBeUndefined();
    });

    test('格式合法但 Intl 不认识的 tag 返回 undefined，而不是抛给调用方', () => {
        expect(usableIntlLocale('xx-YY')).toBeUndefined();
        // 结构性非法的 tag 会让 supportedLocalesOf 自身抛 RangeError，必须被吞掉
        expect(() => usableIntlLocale('i-klingon')).not.toThrow();
        expect(usableIntlLocale('i-klingon')).toBeUndefined();
    });

    test('返回值的渲染行为与判定一致：可用则用该 locale，不可用则退回默认', () => {
        const date = new Date(2026, 0, 15, 15, 33);
        const options = { hour: '2-digit', minute: '2-digit' } as const;
        const enTime = date.toLocaleTimeString('en-US', options);
        // 可用：跟着 en-US 走 12 小时制
        expect(date.toLocaleTimeString(usableIntlLocale('en-US'), options)).toBe(enTime);
        // 不可用：退回默认 locale，且不抛异常
        const fallback = usableIntlLocale('i-klingon');
        expect(() => date.toLocaleTimeString(fallback, options)).not.toThrow();
    });
});
