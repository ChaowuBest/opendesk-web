import { expect, jest, test } from '@jest/globals';

const release = jest.fn();
const lockSync = jest.fn(() => release);

jest.unstable_mockModule('proper-lockfile', () => ({
    default: { lockSync }
}));

test('uses the CommonJS default export to lock and release the task index', async () => {
    const { withTaskIndexLock } = await import('../../../main/aikernel/task/index-lock.js');
    const write = jest.fn(() => 'written');

    expect(withTaskIndexLock('task_list.json', write)).toBe('written');
    expect(lockSync).toHaveBeenCalledWith('task_list.json', { realpath: false, stale: 30_000 });
    expect(write).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
});
