import { describe, expect, jest, test } from '@jest/globals';
import { setupTodoWidget, todo } from './helpers/todo-widget.js';

describe('automation task detail next trigger', () => {
    const { widgetFor } = setupTodoWidget();

    const daily = {
        type: 'cron',
        cronExpression: '* * * * *',
        recurrence: { mode: 'daily', time: '23:59' },
        timezone: 'Asia/Shanghai'
    };

    test.each([
        [daily, '2026-01-01T15:59:00Z'],
        [{ type: 'cron', cronExpression: '30 9 * * *' }, '2026-01-01T09:30:00Z']
    ] as const)('displays %j in the schedule timezone', (trigger, nextIso) => {
        jest.useFakeTimers({ doNotFake: ['Intl'], now: new Date('2026-01-01T00:00:00Z') });
        const widget = widgetFor(todo(trigger));
        const value = widget.querySelector('#tm-detail-next-run').textContent;
        expect(value).toContain('timezone' in trigger ? '23:59' : new Date(nextIso).toTimeString().slice(0, 5));
        const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
        expect(value.includes('(Asia/Shanghai)')).toBe('timezone' in trigger && trigger.timezone !== local);
    });

    test('disabled tasks show the disabled hint', () => {
        const widget = widgetFor(todo(daily, { enabled: false }));
        expect(widget.querySelector('#tm-detail-next-run').textContent).toBe('Schedule disabled');
    });
});
