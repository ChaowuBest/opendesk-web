import { describe, expect, test } from '@jest/globals';
import { parseLocalDateRange } from '../../../main/aikernel/task/tools.js';

describe('parseLocalDateRange', () => {
    test('同一天解析为本地 00:00:00.000 ~ 23:59:59.999', () => {
        const { start, end } = parseLocalDateRange('2026-11-24', '2026-11-24');

        expect(start.getTime()).toBe(new Date(2026, 10, 24).getTime());
        expect(end.getTime()).toBe(new Date(2026, 10, 24, 23, 59, 59, 999).getTime());
        expect(end.getTime() - start.getTime()).toBe(86_399_999);
    });

    test('起止跨天时各自落在本地日界', () => {
        const { start, end } = parseLocalDateRange('2026-11-24', '2026-11-26');

        expect(start).toEqual(new Date(2026, 10, 24));
        expect(end).toEqual(new Date(2026, 10, 26, 23, 59, 59, 999));
    });

    test('start/end 属于同一个本地日期（不受 UTC 解析基准影响）', () => {
        const { start, end } = parseLocalDateRange('2026-11-24', '2026-11-24');

        expect(start.getFullYear()).toBe(end.getFullYear());
        expect(start.getMonth()).toBe(end.getMonth());
        expect(start.getDate()).toBe(end.getDate());
    });

    test('非法格式返回 Invalid Date', () => {
        expect(parseLocalDateRange('2026/11/24', '2026-11-24').start.getTime()).toBeNaN();
        expect(parseLocalDateRange('2026-11-24', 'not-a-date').end.getTime()).toBeNaN();
    });

    test('被构造器滚动的非法日期返回 Invalid Date', () => {
        expect(parseLocalDateRange('2026-02-31', '2026-02-31').start.getTime()).toBeNaN();
        expect(parseLocalDateRange('2026-11-24', '2026-13-01').end.getTime()).toBeNaN();
    });
});
