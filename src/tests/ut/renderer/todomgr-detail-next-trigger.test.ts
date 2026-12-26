import { describe, expect, jest, test } from '@jest/globals';
import { enUs } from '../../../main/applications/todomgr/locale/en-us.js';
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
    });

    const due = { type: 'scheduled', triggerAt: '2026-01-01T00:00:00Z' };
    const interval = { mode: 'interval', anchorAt: due.triggerAt, intervalUnit: 'hour', intervalValue: 2 };
    test('interval preview keeps its original anchor and timezone', () => {
        jest.useFakeTimers({ now: new Date('2026-01-01T01:30:00Z') });
        const widget = widgetFor(todo({ ...daily, recurrence: interval }));
        expect(widget.querySelector('#tm-detail-next-run').textContent).toContain('10:00');
    });

    test.each([
        [todo(due), enUs['center.waitingToRun']],
        [todo(due, { last_triggered_at: due.triggerAt }), enUs['renderer.todo.frequency.nextRunNone']],
        [todo({ ...due, triggerAt: 'invalid' }), enUs['center.nextUnavailable']],
        [todo({ type: 'cron', cronExpression: 'invalid' }), enUs['center.nextUnavailable']],
        [todo({ ...daily, recurrence: { ...interval, intervalValue: 0 } }), enUs['center.nextUnavailable']],
        [todo({ type: 'event', bundleName: 'calendar', eventName: 'sync' }), enUs['center.wait']]
    ] as const)('keeps a status for %j', (plan, status) => {
        jest.useFakeTimers({ now: new Date(due.triggerAt) });
        expect(widgetFor(plan).querySelector('#tm-detail-next-run')?.textContent).toBe(status);
    });

    test('disabled tasks show the disabled hint', () => {
        const widget = widgetFor(todo(daily, { enabled: false }));
        expect(widget.querySelector('#tm-detail-next-run').textContent).toBe(enUs['center.disabledHint']);
    });
});
