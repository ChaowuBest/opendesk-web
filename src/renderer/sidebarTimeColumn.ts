/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

/**
 * 侧边栏任务行时间列的宽度计算。
 *
 * 时间列要和「时:分」或日期共用一个宽度，各行内容长短不同时置顶按钮才能共线。
 * 固定 em 值在多语言下站不住：实测（10px 字号）zh-CN 的「11/30」「22:15」约 26~28px，
 * 而 en-US 的「12:00 AM」约 46px、ko-KR 的「오전 12:00」约 49px、bn-IN 的孟加拉数字约 52px。
 *
 * 为什么不用「几个真实时刻当样本」：早期版本取 22:58 / 09:58 / 12/30，在常规 locale 下
 * 恰好等于真实上限，但它的前提「tabular-nums ⇒ 同位数等宽」对非 ASCII 数字系统不成立。
 * 实测 ar-SA（阿拉伯-印度数字）样本只有 38.78px，真实上限 40.45px（「٠٣:٣٣ ص」，数字 ٣
 * 明显宽于 ٢），漏掉 1.67px。改用固定的「33 分」也只是碰巧命中——ar-SA 只有 33/37 两种
 * 分钟值能达到最宽，换个 locale 就不成立。
 *
 * 现在的做法：先在同一探针上量出该 locale 最宽的数字字形，再把模板里每个数字位都换成它，
 * 得到该 locale 的严格上界。数字宽度同样是实测而非按字符编码推测，因此不依赖任何
 * 字形等宽假设，也不需要枚举 24×60 个时刻（那样要 50~70ms，语言切换路径上负担不起）。
 */

/** 数字 0-9 的个数。 */
const DIGIT_COUNT = 10;

/**
 * 实测该 locale 时间列的宽度（像素，向上取整）。
 *
 * 采样与测量共用同一探针，保证字号、字体、font-variant-numeric 与真实单元格一致。
 * 返回 0 表示量不出来（container 未挂载，或父容器 display:none 导致 rect 恒为 0），
 * 调用方应保留上一次的有效宽度，而不是当成「该 locale 没有内容」。
 */
export function measureTimeColumnWidth(
    container: HTMLElement | null | undefined,
    locale?: string,
    className = 'sb-task-time'
): number {
    const doc = container?.ownerDocument;
    if (!doc || !container) return 0;

    const probe = doc.createElement('span');
    probe.className = className;
    probe.setAttribute('aria-hidden', 'true');
    // inline-style 覆盖被测类的 min-inline-size：否则探针会被上一次写下的列宽自身撑开，
    // 量出的宽度只增不减。其余声明（字号、tabular-nums、nowrap）保持与真实单元格一致
    probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;min-inline-size:0;inline-size:auto;';

    const measure = (text: string): number => {
        probe.textContent = text;
        const width = probe.getBoundingClientRect().width;
        return Number.isFinite(width) && width > 0 ? width : 0;
    };

    container.appendChild(probe);
    try {
        const digits = numberGlyphs(locale);
        const widestDigit = pickWidest(digits, measure);
        if (!widestDigit) return 0;
        const digitSet = new Set(digits);
        let width = 0;
        for (const template of timeColumnTemplates(locale)) {
            width = Math.max(width, measure(replaceDigits(template, digitSet, widestDigit)));
        }
        // 实测最宽值之上再留 3px 余量：个别设备（不同 DPI / 字体渲染）在取整宽度下
        // 仍出现日期被截断一格的现象（用户实测反馈），取整本身盖不住亚像素舍入。
        return Math.ceil(width) + 3;
    } finally {
        probe.remove();
    }
}

/**
 * 校验 locale 是否可用：不可用（格式非法 / Intl 不认识）时返回 undefined。
 *
 * `toLocaleTimeString` / `toLocaleDateString` 遇到这类 tag 会直接抛 RangeError，
 * 而传 undefined 会退回系统 locale。渲染（_formatTaskTime）与测量必须共用同一份
 * 判定结果，否则会出现「按 A 语言量宽度、按 B 语言渲染」的错配，因此导出给调用方复用。
 */
export function usableIntlLocale(locale?: string): string | undefined {
    if (!locale) return undefined;
    try {
        return Intl.DateTimeFormat.supportedLocalesOf(locale).length > 0 ? locale : undefined;
    } catch {
        return undefined;
    }
}

/** 部分日历会把数字月份格式化为名称，紧凑日期统一使用公历，保留 locale 的数字和顺序。 */
export function formatSidebarTaskDate(date: Date, locale?: string): string {
    return date.toLocaleDateString(locale, { calendar: 'gregory', month: 'numeric', day: 'numeric' });
}

/**
 * 该 locale 的时间/日期模板，数字位已由 `replaceDigits` 替换。
 *
 * 上下午各取一条时间模板：12 小时制 locale 的 AM/PM 标记宽度不同，且小时位数
 * （「03」vs「15」）会影响分隔符前后的排布。日期取 12/30 这种两位月份与两位日期，
 * 分隔符与数字系统都与真实渲染一致（来源于 Intl，而非手写格式）。
 */
function timeColumnTemplates(locale?: string): string[] {
    const safeLocale = usableIntlLocale(locale);
    return [
        formatTime(safeLocale, 3, 33),
        formatTime(safeLocale, 15, 33),
        formatSidebarTaskDate(new Date(2026, 11, 30), safeLocale)
    ];
}

/** 该 locale 的数字字形（0-9）。 */
function numberGlyphs(locale?: string): string[] {
    const format = createNumberFormat(usableIntlLocale(locale));
    return Array.from({ length: DIGIT_COUNT }, (_, index) => format.format(index));
}

/** 选出实测宽度最大的数字字形；宽度相同时取靠前者，保证结果稳定。 */
function pickWidest(digits: readonly string[], measure: (text: string) => number): string {
    let widest = '';
    let widestWidth = 0;
    for (const digit of digits) {
        const width = measure(digit);
        if (width > widestWidth) {
            widest = digit;
            widestWidth = width;
        }
    }
    return widest;
}

/** 把模板里的每个数字位替换成给定字形。 */
function replaceDigits(template: string, digitSet: Set<string>, digit: string): string {
    let widened = '';
    for (const char of template) {
        widened += digitSet.has(char) ? digit : char;
    }
    return widened;
}

function createNumberFormat(locale?: string): Intl.NumberFormat {
    try {
        return new Intl.NumberFormat(locale, { useGrouping: false });
    } catch {
        // 非法 locale tag 会让构造抛 RangeError；退回默认 locale，避免整块渲染中断
        return new Intl.NumberFormat(undefined, { useGrouping: false });
    }
}

function formatTime(locale: string | undefined, hour: number, minute: number): string {
    return new Date(2026, 0, 15, hour, minute).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}
