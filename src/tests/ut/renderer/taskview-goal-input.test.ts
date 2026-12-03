import {
    getGoalSummaryFromStatusResult,
    isGoalRunningInput
} from '../../../renderer/components/taskview-goal/input.js';

describe('task view goal input helpers', () => {
    test('goal input is captured only while running with an active goal', () => {
        expect(isGoalRunningInput('running', 'active')).toBe(true);
        expect(isGoalRunningInput('stopped', 'active')).toBe(false);
        expect(isGoalRunningInput('running', 'paused')).toBe(false);
        expect(isGoalRunningInput('running', undefined)).toBe(false);
    });

    test('extracts goal summary from direct and wrapped status results', () => {
        const summary = { status: 'active', id: 'goal-1' };

        expect(getGoalSummaryFromStatusResult({ summary })).toBe(summary);
        expect(getGoalSummaryFromStatusResult({ status: 'ok', data: { summary } })).toBe(summary);
        expect(getGoalSummaryFromStatusResult({ status: 'ok' })).toBeUndefined();
    });
});
