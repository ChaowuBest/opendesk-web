import { afterAll, beforeAll, jest } from '@jest/globals';
import { getRuntimeLocale, setRuntimeLocale } from '../../../locale/index.js';
import { enUs } from '../../../main/applications/terminal/locale/en-us.js';

const getStatus = jest.fn();
jest.unstable_mockModule('../../../main/applications/terminal/background.js', () => ({
    BackgroundProcessManager: class {
        static getInstance() {
            return {
                getStatus,
                beginStatusPoll: () => ({ allowed: true, cooldownMs: 0, blockedCount: 0, sinceLastPollMs: 0 }),
                completeStatusPoll: () => undefined
            };
        }
    },
    SILENT_OUTPUT_HINT_ELAPSED_MS: 5 * 60 * 1000,
    silentBackgroundHint: (command: string) => `silent hint for ${command}`
}));
const previousLocale = getRuntimeLocale();
beforeAll(() => setRuntimeLocale('en-US'));
afterAll(() => setRuntimeLocale(previousLocale));

const { CheckShellStatusTool } = await import('../../../main/applications/terminal/shells/status.js');

test('only sandbox status results explain a rejected host drive path', async () => {
    getStatus.mockReturnValue({
        found: true,
        finished: true,
        exitCode: 1,
        elapsedMs: 1000,
        command: 'Get-Content C:\\file.txt',
        output: 'Access is denied: C:\\file.txt'
    });
    const sandboxResult = { updateResult: jest.fn() };
    const hostResult = { updateResult: jest.fn() };

    await new CheckShellStatusTool('powershell', true).executeCheck({ pid: 42, kill: false }, sandboxResult as any);
    await new CheckShellStatusTool('powershell', false).executeCheck({ pid: 42, kill: false }, hostResult as any);

    expect(sandboxResult.updateResult.mock.lastCall![0]).toContain(enUs['sandbox.pathErrorHint']);
    expect(hostResult.updateResult.mock.lastCall![0]).not.toContain(enUs['sandbox.pathErrorHint']);
});

test('does not use the echoed command as evidence of a rejected path', async () => {
    getStatus.mockReturnValue({
        found: true,
        finished: false,
        exitCode: null,
        elapsedMs: 1000,
        command: 'Get-Content C:\\file.txt',
        output: 'Access is denied'
    });
    const result = { updateResult: jest.fn() };

    await new CheckShellStatusTool('powershell', true).executeCheck({ pid: 42, kill: false }, result as any);

    expect(result.updateResult.mock.lastCall![0]).not.toContain(enUs['sandbox.pathErrorHint']);
});
