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

    test('clears queued notices when the task stops while draining', async () => {
        const { task } = createTask();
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
        await tick(); // 第一个 job 进入 sendNotice 并挂起
        task.task_status = 'stopped';
        notifier.send(retry({ error_message: 'queued while stopped' }));
        notifier.send(retry({ error_message: 'another queued' }));
        release();
        await tick();
        // 挂起恢复后 drain 检查到任务已终止，积压 job 一次性清空
        expect(send).toHaveBeenCalledTimes(1);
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
        expect(send.mock.calls[1][1]).toMatchObject({ nextRetryAt: 1_600_000, status: 'scheduled' });
        notifier.send(retry({ error_message: 'quota error' }));
        notifier.send(retry({ status: 'cleared' }));
        notifier.send(retry({ error_message: 'quota error' }));
        await tick();
        expect(send).toHaveBeenCalledTimes(4);
    });

    test('blocked delivery retains only the latest pending retry', async () => {
        const { task } = createTask();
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
        for (let i = 0; i < 1000; i++) notifier.send(retry({ error_message: `error ${i}` }));
        release();
        await tick();
        expect(send.mock.calls.map(([, info]) => info.errorMessage)).toEqual(['network error', 'error 999']);
    });

    test('cleared invalidates pending retries and in-flight dedupe state', async () => {
        const { task } = createTask();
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
        notifier.send(retry({ error_message: 'obsolete' }));
        notifier.send(retry({ status: 'cleared' }));
        notifier.send(retry());
        release();
        await tick();
        expect(send.mock.calls.map(([, info]) => info.errorMessage)).toEqual(['network error', 'network error']);
    });

    test('failed delivery leaves the next update eligible', async () => {
        const { task } = createTask();
        const send = jest.fn<() => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValue(true);
        const notifier = new ChannelTaskRetryNotifier(task, send);
        notifier.send(retry());
        await tick();
        notifier.send(retry());
        await tick();
        expect(send).toHaveBeenCalledTimes(2);
    });

    test('dedupe follows the current origin when a shared task changes recipients', async () => {
        const { task } = createTask();
        const send = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
        const notifier = new ChannelTaskRetryNotifier(task, send);
        notifier.send(retry());
        await tick();
        task.origin = { ...task.origin!, recipientId: 'another-user' };
        notifier.send(retry());
        await tick();
        expect(send).toHaveBeenCalledTimes(2);
    });

    test('dispose discards pending work even if the task is rebound before the old send returns', async () => {
        const { task } = createTask();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const send = jest
            .fn<() => Promise<void>>()
            .mockImplementationOnce(() => gate)
            .mockResolvedValue(undefined);
        const notifier = new ChannelTaskRetryNotifier(task, send);
        notifier.send(retry());
        notifier.send(retry({ error_message: 'obsolete' }));
        notifier.dispose();
        notifier.send(retry({ error_message: 'after disposal' }));
        release();
        await tick();
        expect(send).toHaveBeenCalledTimes(1);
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
