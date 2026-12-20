import { describe, expect, jest, test } from '@jest/globals';
import { setupTodoWidget, todo } from './helpers/todo-widget.js';

describe('automation task timezone selection', () => {
    const { widgetFor, call } = setupTodoWidget();

    function mockSystemTimezone(timeZone: string) {
        const options = new Intl.DateTimeFormat().resolvedOptions();
        jest.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...options, timeZone });
    }

    function selectTimezone(widget: any, value: string) {
        widget.querySelector('#tm-edit-timezone').click();
        widget.querySelector(`#tm-edit-timezone-options [role="option"][value="${value}"]`).click();
    }

    test('Japanese timezone labels distinguish cities while preserving IANA option values', () => {
        const widget = widgetFor();
        widget._locale = 'ja-JP';
        const options = widget._getTimezoneOptions();
        for (const value of ['Africa/Abidjan', 'Africa/Accra']) {
            const name = new Intl.DateTimeFormat('ja-JP', { timeZone: value, timeZoneName: 'longGeneric' })
                .formatToParts()
                .find((part) => part.type === 'timeZoneName')!.value;
            expect(options.find((entry: { value: string }) => entry.value === value)?.label).toContain(name);
            expect(options.find((entry: { value: string }) => entry.value === value)?.label).toContain(value);
        }
    });

    test('cards and details show recurring wall time and its IANA timezone', () => {
        const widget = widgetFor(todo({ type: 'cron', cronExpression: '30 9 * * *', timezone: 'Asia/Kolkata' }));

        expect(widget.querySelector('.taskentry')?.textContent).toContain('9:30');
        expect(widget.querySelector('.taskentry')?.textContent).toContain('Asia/Kolkata');
        expect(widget.querySelector('.config')?.textContent).toContain('Asia/Kolkata');
    });

    test('editing an explicit recurring timezone preserves wall time without converting the expression', async () => {
        const plan = todo({ type: 'cron', cronExpression: '30 9 * * 1,3', timezone: 'Asia/Kolkata' });
        const widget = widgetFor(plan);
        await widget._enterEditMode(plan);

        expect(widget.querySelector('#tm-edit-timezone')?.getAttribute('value')).toBe('Asia/Kolkata');
        expect(widget.querySelector('#tm-cron-custom-input')?.value).toBe('30 9 * * 1,3');
        expect(widget.querySelector('#tm-cron-preview')?.textContent).toContain('Asia/Kolkata');
        await widget._saveEdit(plan);
        expect(call).toHaveBeenCalledWith(
            'updateGlobalTodo',
            plan.id,
            expect.objectContaining({ trigger: plan.trigger })
        );
    });

    test('legacy daily UTC rule: cards show local time, the editor keeps UTC, and a title edit preserves the schedule', async () => {
        mockSystemTimezone('Asia/Shanghai');
        const plan = todo({ type: 'cron', cronExpression: '30 9 * * *' });
        const widget = widgetFor(plan);
        expect(widget.querySelector('.taskentry')?.textContent).toContain('Daily at 17:30 (Asia/Shanghai)');
        expect(widget.querySelector('.config')?.textContent).toContain('Daily at 17:30 (Asia/Shanghai)');
        await widget._enterEditMode(plan);
        expect(widget.querySelector('#tm-edit-timezone')?.getAttribute('value')).toBe('UTC');
        expect(widget.querySelector('#tm-cron-custom-input')?.value).toBe('30 9 * * *');
        widget.querySelector('#tm-edit-title').value = 'Renamed';
        await widget._saveEdit(plan);
        expect(call).toHaveBeenCalledWith(
            'updateGlobalTodo',
            plan.id,
            expect.objectContaining({ title: 'Renamed', trigger: plan.trigger })
        );
    });

    test('legacy weekly UTC time keeps its wall clock and weekday, and a timezone change reinterprets them without converting', async () => {
        mockSystemTimezone('Asia/Kathmandu');
        const plan = todo({ type: 'cron', cronExpression: '45 23 * * 6' });
        const widget = widgetFor(plan);
        expect(widget.querySelector('.taskentry')?.textContent).toContain('Every Sun at 05:30 (Asia/Kathmandu)');
        await widget._enterEditMode(plan);
        expect(widget.querySelector('#tm-edit-timezone')?.getAttribute('value')).toBe('UTC');
        expect(widget.querySelector('#tm-cron-custom-input')?.value).toBe('45 23 * * 6');
        selectTimezone(widget, 'Asia/Kathmandu');
        expect(widget.querySelector('#tm-cron-custom-input')?.value).toBe('45 23 * * 6');
        await widget._saveEdit(plan);
        expect(call).toHaveBeenCalledWith(
            'updateGlobalTodo',
            plan.id,
            expect.objectContaining({ trigger: { ...plan.trigger, timezone: 'Asia/Kathmandu' } })
        );
    });

    test('new recurring tasks default to the system IANA timezone and changing zone keeps entered wall time', async () => {
        const widget = widgetFor();
        await widget._enterEditMode(null, 'cron');

        expect(widget.querySelector('#tm-edit-timezone')?.getAttribute('value')).toBe(
            Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
        );
        selectTimezone(widget, 'America/New_York');
        expect(widget.querySelector('#tm-cron-hour')?.getAttribute('value')).toBe('9');
        expect(widget.querySelector('#tm-cron-preview')?.textContent).toContain('America/New_York');
    });

    test('one-time tasks display and save the date in their selected timezone', async () => {
        const plan = todo({ type: 'scheduled', triggerAt: '2030-01-01T00:15:00.000Z', timezone: 'America/New_York' });
        const widget = widgetFor(plan);
        await widget._enterEditMode(plan);

        expect([widget._dtYear, widget._dtMonth, widget._dtDay, widget._dtHour, widget._dtMinute]).toEqual([
            2029, 12, 31, 19, 15
        ]);
        expect(widget.querySelector('#tm-dt-display-text')?.textContent).toContain('America/New_York');
        await widget._saveEdit(plan);
        expect(call).toHaveBeenCalledWith(
            'updateGlobalTodo',
            plan.id,
            expect.objectContaining({ trigger: plan.trigger })
        );
    });

    test('changing the timezone of a one-time task keeps wall time and updates the UTC instant', async () => {
        const plan = todo({ type: 'scheduled', triggerAt: '2030-01-01T00:15:00.000Z', timezone: 'America/New_York' });
        const widget = widgetFor(plan);
        await widget._enterEditMode(plan);
        selectTimezone(widget, 'UTC');
        await widget._saveEdit(plan);

        expect(call).toHaveBeenCalledWith(
            'updateGlobalTodo',
            plan.id,
            expect.objectContaining({
                trigger: { type: 'scheduled', triggerAt: '2029-12-31T19:15:00.000Z', timezone: 'UTC' }
            })
        );
    });
});
