import { jest } from '@jest/globals';
import type { TaskState } from '../../../main/aikernel/states/tasks.js';
import type { TaskUpdateRetryChunk } from '../../../main/aikernel/task/types.js';
import {
    ChannelTaskRetryNotifier,
    type ChannelRetryNoticeInfo
} from '../../../main/applications/channelmgr/task-retry-notifier.js';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function createTask() {
    let generation = 1;
    const task = {
        task_id: 'retry-task',
        task_status: 'running',
        origin: { type: 'channel', channel: 'test', accountId: 'account', recipientId: 'user' },
        getTurnGeneration: () => generation,
        addSubscriber: jest.fn(() => 'subscription')
    } as unknown as TaskState;
    return { task, nextTurn: () => generation++ };
}

function retry(overrides: Partial<TaskUpdateRetryChunk> = {}): TaskUpdateRetryChunk {
    return {
        type: 'retry',
        task_id: 'retry-task',
        task_status: 'running',
        attempt: 1,
        delay_ms: 600_000,
        next_retry_at: 1_600_000,
        error_message: 'network error',
        status: 'scheduled',
        ...overrides
    };
}

describe('channel retry notices', () => {
    afterEach(() => jest.restoreAllMocks());

    test('drops queued notices and clears from a superseded turn', async () => {
        const { task, nextTurn } = createTask();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const send = jest
            .fn<(task: TaskState, info: ChannelRetryNoticeInfo) => Promise<void>>()
            .mockImplementationOnce(() => gate)
            .mockResolvedValue(undefined);
        const notifier = new ChannelTaskRetryNotifier(task, send);
        notifier.send(retry());
        notifier.send(retry({ error_message: 'old quota error' }));
        notifier.send(retry({ status: 'cleared' }));
        nextTurn();
        notifier.send(retry());
        release();
        await tick();
        expect(send.mock.calls.map(([, info]) => info.errorMessage)).toEqual(['network error', 'network error']);
    });

    test('deduplicates countdown refreshes, resets on cleared and allows changed errors', async () => {
        let now = 1_000_000;
        jest.spyOn(Date, 'now').mockImplementation(() => now);
        const { task } = createTask();
        const send = jest
            .fn<(task: TaskState, info: ChannelRetryNoticeInfo) => Promise<void>>()
            .mockResolvedValue(undefined);
        const notifier = new ChannelTaskRetryNotifier(task, send);
        notifier.send(retry());
        await tick();
        now += 10_000;
        notifier.send(retry({ error_message: ' NETWORK   ERROR ' }));
        notifier.send(retry({ status: 'retrying' }));
        await tick();
        expect(send).toHaveBeenCalledTimes(1);
        now += 290_000;
        notifier.send(retry());
        await tick();
        expect(send).toHaveBeenCalledTimes(2);
        notifier.send(retry({ error_message: 'quota error' }));
        notifier.send(retry({ status: 'cleared' }));
        notifier.send(retry({ error_message: 'quota error' }));
        await tick();
        expect(send).toHaveBeenCalledTimes(4);
    });

    test.each(['stopped', 'failed'] as const)('skips notices after task becomes %s', async (status) => {
        const { task } = createTask();
        task.task_status = status;
        const send = jest.fn<(task: TaskState, info: ChannelRetryNoticeInfo) => Promise<void>>();
        new ChannelTaskRetryNotifier(task, send).send(retry());
        await tick();
        expect(send).not.toHaveBeenCalled();
    });
});
