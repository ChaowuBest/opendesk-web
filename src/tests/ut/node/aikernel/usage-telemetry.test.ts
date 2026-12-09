import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readFile, rm, writeFile, readdir, mkdir } from 'node:fs/promises';
import { Usage } from '../../../../main/aikernel/messages.js';
import {
    getUsageRankings,
    getUsageRankingsForPeriods,
    getUsageTelemetryDirectory,
    readUsageEvents,
    recordTaskUsage,
    summarizeUsageEvents,
    cleanupOldUsageEvents,
    type TokenUsageCounters,
    type UsageTelemetryEvent
} from '../../../../main/telemetry/local-telemetry.js';
import { setCustomOpendeskDirectory } from '../../../../main/utils/setting.js';
import { logger } from '../../../../main/utils/logger.js';

function counters(input: number, output: number): TokenUsageCounters {
    return {
        prompt_tokens: input,
        completion_tokens: output,
        total_tokens: input + output,
        input_tokens: input,
        output_tokens: output,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0
    };
}

function event(
    taskId: string,
    timestamp: string,
    input: number,
    output: number,
    taskName?: string,
    taskCreatedAt: string = timestamp,
    model?: string
): UsageTelemetryEvent {
    return {
        version: 1,
        id: `${taskId}-${timestamp}`,
        timestamp,
        task_id: taskId,
        task_name: taskName,
        task_created_at: taskCreatedAt,
        model,
        request_type: 'streamComplete',
        usage: counters(input, output)
    };
}

test('recordTaskUsage appends normalized events under telemetry directory', async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'opendesk-usage-telemetry-'));
    setCustomOpendeskDirectory(tempRoot);
    try {
        const timestamp = new Date();
        const recorded = await recordTaskUsage({
            taskId: 'task-alpha',
            taskName: 'alpha',
            parentId: null,
            model: 'demo-model',
            provider: 'openai',
            requestType: 'complete',
            usage: new Usage(12, 5, 17),
            taskCreatedAt: new Date('2026-07-09T11:30:00.000Z'),
            timestamp
        });

        assert.equal(recorded?.usage.input_tokens, 12);
        assert.equal(recorded?.usage.output_tokens, 5);
        assert.equal(recorded?.model, 'demo-model');
        assert.equal(recorded?.task_created_at, '2026-07-09T11:30:00.000Z');

        const files = await readdir(getUsageTelemetryDirectory());
        const dailyFile = files.find((f) => /^usage-events-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f));
        assert.ok(dailyFile, 'per-day usage events file should exist');
        const raw = await readFile(path.join(getUsageTelemetryDirectory(), dailyFile!), 'utf8');
        assert.match(raw, /"task_id":"task-alpha"/);
        assert.match(raw, /"task_created_at":"2026-07-09T11:30:00.000Z"/);

        const events = await readUsageEvents();
        assert.equal(events.length, 1);
        assert.equal(events[0].task_name, 'alpha');
        assert.equal(events[0].usage.total_tokens, 17);
    } finally {
        setCustomOpendeskDirectory(undefined);
        await rm(tempRoot, { recursive: true, force: true });
    }
});

test('summarizeUsageEvents builds period totals, daily trend, and monthly task ranking', () => {
    const summary = summarizeUsageEvents(
        [
            event('task-a', '2026-07-09T10:00:00.000Z', 100, 50, 'A', '2026-07-09T10:00:00.000Z', 'gpt-4o'),
            event('task-a', '2026-07-09T11:00:00.000Z', 30, 20, 'A', '2026-07-09T10:00:00.000Z', 'gpt-4o'),
            event(
                'task-created-yesterday',
                '2026-07-09T11:30:00.000Z',
                5,
                5,
                'Created Yesterday',
                '2026-07-08T12:00:00.000Z',
                'claude-3.5'
            ),
            event('task-b', '2026-07-07T10:00:00.000Z', 40, 10, 'B', '2026-07-07T10:00:00.000Z', 'gpt-4o'),
            event('task-c', '2026-07-01T10:00:00.000Z', 200, 100, 'C', '2026-07-01T10:00:00.000Z', 'claude-3.5'),
            event('task-old', '2026-06-20T10:00:00.000Z', 500, 500, 'Old', '2026-06-20T10:00:00.000Z', 'gpt-4o')
        ],
        {
            now: new Date('2026-07-09T12:00:00.000Z'),
            trendDays: 4,
            rankLimit: 2
        }
    );

    assert.equal(summary.today.task_count, 1);
    assert.equal(summary.today.request_count, 3);
    assert.equal(summary.today.input_tokens, 135);
    assert.equal(summary.today.output_tokens, 75);
    assert.equal(summary.today.total_tokens, 210);

    assert.equal(summary.week.task_count, 3);
    assert.equal(summary.week.request_count, 4);
    assert.equal(summary.week.total_tokens, 260);

    assert.deepEqual(
        summary.daily_trend.map((point) => point.day),
        ['2026-07-06', '2026-07-07', '2026-07-08', '2026-07-09']
    );
    assert.equal(summary.daily_trend[1].total_tokens, 50);
    assert.equal(summary.daily_trend[3].total_tokens, 210);

    assert.equal(summary.rank_top_tasks.length, 2);
    assert.equal(summary.rank_top_tasks[0].task_id, 'task-c');
    assert.equal(summary.rank_top_tasks[0].total_tokens, 300);
    assert.equal(summary.rank_top_tasks[1].task_id, 'task-a');
    assert.equal(summary.rank_top_tasks[1].total_tokens, 200);

    // Model ranking
    assert.equal(summary.rank_top_models.length, 2);
    assert.equal(summary.rank_top_models[0].model, 'claude-3.5');
    assert.equal(summary.rank_top_models[0].input_tokens, 205);
    assert.equal(summary.rank_top_models[0].output_tokens, 105);
    assert.equal(summary.rank_top_models[0].total_tokens, 310);
    assert.equal(summary.rank_top_models[0].request_count, 2);
    assert.equal(summary.rank_top_models[1].model, 'gpt-4o');
    assert.equal(summary.rank_top_models[1].input_tokens, 170);
    assert.equal(summary.rank_top_models[1].output_tokens, 80);
    assert.equal(summary.rank_top_models[1].total_tokens, 250);
    assert.equal(summary.rank_top_models[1].request_count, 3);

    // Hourly trend (today)
    assert.equal(summary.hourly_trend.length, 24);
    assert.equal(summary.hourly_trend[0].hour, '00:00');
    assert.equal(summary.hourly_trend[23].hour, '23:00');
    const hourlyTotal = summary.hourly_trend.reduce((sum, p) => sum + p.total_tokens, 0);
    assert.equal(hourlyTotal, 210);
});

test('summarizeUsageEvents ranks tasks and models over rolling local calendar days', () => {
    const now = new Date('2026-12-03T12:00:00');
    const events = [
        event('task', '2026-11-03T23:59:59.999', 1000, 0, undefined, undefined, 'demo'),
        event('task', '2026-11-04T00:00:00', 100, 0, undefined, undefined, 'demo'),
        event('task', '2026-11-26T23:59:59.999', 10, 0, undefined, undefined, 'demo'),
        event('task', '2026-11-27T00:00:00', 2, 0, undefined, undefined, 'demo'),
        event('task', '2026-12-03T11:00:00', 1, 0, undefined, undefined, 'demo'),
        event('task', '2026-12-04T00:00:00', 1000, 0, undefined, undefined, 'demo')
    ];

    const last7Days = summarizeUsageEvents(events, { now, rankPeriod: 'last7Days' });
    assert.equal(last7Days.rank_top_tasks[0].total_tokens, 3);
    assert.equal(last7Days.rank_top_models[0].total_tokens, 3);
    assert.equal(last7Days.week.total_tokens, 1);

    const last30Days = summarizeUsageEvents(events, { now, rankPeriod: 'last30Days' });
    assert.equal(last30Days.rank_top_tasks[0].total_tokens, 113);
    assert.equal(last30Days.rank_top_models[0].total_tokens, 113);
});

test('rank_top_* 字段跟随 rankPeriod，不再固定为自然月', () => {
    const now = new Date('2026-12-03T12:00:00');
    const events = [
        // 落在 last7Days（todayStart-6 起）窗口之外，但仍在 30 天滚动窗口内
        event('task-older', '2026-11-20T10:00:00', 500, 0, undefined, undefined, 'demo'),
        // 落在 last7Days 内
        event('task-week', '2026-12-02T10:00:00', 7, 0, undefined, undefined, 'demo')
    ];

    // 30 天滚动窗口：两条都算，累计更大的 task-older 排第一
    const last30Days = summarizeUsageEvents(events, { now, rankPeriod: 'last30Days' });
    assert.equal(last30Days.rank_top_tasks.length, 2);
    assert.equal(last30Days.rank_top_tasks[0].task_id, 'task-older');
    assert.equal(last30Days.rank_top_tasks[0].total_tokens, 500);

    // 滚动 7 天窗口：只剩 task-week，证明字段确实跟随 rankPeriod
    const last7Days = summarizeUsageEvents(events, { now, rankPeriod: 'last7Days' });
    assert.equal(last7Days.rank_top_tasks.length, 1);
    assert.equal(last7Days.rank_top_tasks[0].task_id, 'task-week');
    assert.equal(last7Days.rank_top_tasks[0].total_tokens, 7);
});

test('getUsageRankingsForPeriods 一次读盘返回多个周期榜单', async (t) => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'opendesk-usage-multi-rank-'));
    setCustomOpendeskDirectory(tempRoot);
    try {
        // 7 天窗口内 1 条，30 天窗口内另有 1 条更早的
        const now = new Date();
        const recent = new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000);
        const older = new Date(now.getTime() - 20 * 24 * 60 * 60 * 1000);
        await recordTaskUsage({
            taskId: 'task-recent',
            taskName: 'recent',
            parentId: null,
            model: 'demo-model',
            provider: 'openai',
            requestType: 'complete',
            usage: new Usage(1, 1, 2),
            timestamp: recent
        });
        await recordTaskUsage({
            taskId: 'task-older',
            taskName: 'older',
            parentId: null,
            model: 'demo-model',
            provider: 'openai',
            requestType: 'complete',
            usage: new Usage(5, 5, 10),
            timestamp: older
        });

        // 统计 readdir 次数：一次读盘意味着只发生一次目录扫描
        const readdirSpy = t.mock.method(fs.promises, 'readdir');
        const result = await getUsageRankingsForPeriods(['last7Days', 'last30Days'], 10);
        const readdirCalls = readdirSpy.mock.callCount();
        assert.equal(readdirCalls, 1, `两个周期应只读盘一次，实际 readdir 调用 ${readdirCalls} 次`);

        assert.deepEqual(Object.keys(result).sort(), ['last30Days', 'last7Days']);

        // 7 天窗口只有较新那条
        assert.equal(result.last7Days.tasks.length, 1);
        assert.equal(result.last7Days.tasks[0].task_id, 'task-recent');

        // 30 天窗口两条都有，且 token 更多的 task-older 排第一
        assert.equal(result.last30Days.tasks.length, 2);
        assert.equal(result.last30Days.tasks[0].task_id, 'task-older');
    } finally {
        setCustomOpendeskDirectory(undefined);
        await rm(tempRoot, { recursive: true, force: true });
    }
});

test('getUsageRankingsForPeriods 的结果必须与单周期调用完全一致', async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'opendesk-usage-multi-eq-'));
    setCustomOpendeskDirectory(tempRoot);
    try {
        // 覆盖 today / 7 天 / 30 天三个窗口的不同组合，确保周期之间不会串数据
        const now = Date.now();
        const specs: [string, number, number, string][] = [
            ['t-today', 0.02, 300, 'm-a'],
            ['t-3d', 3, 200, 'm-b'],
            ['t-10d', 10, 500, 'm-c'],
            ['t-25d', 25, 100, 'm-d'],
            ['t-3d', 3.5, 50, 'm-a'],
            ['t-25d', 25.5, 20, 'm-b']
        ];
        for (const [taskId, daysAgo, tokens, model] of specs) {
            await recordTaskUsage({
                taskId,
                taskName: taskId,
                parentId: null,
                model,
                provider: 'p',
                requestType: 'complete',
                usage: new Usage(tokens, 0, tokens),
                timestamp: new Date(now - daysAgo * 86400000)
            });
        }

        const periods = ['today', 'last7Days', 'last30Days'] as const;
        const multi = await getUsageRankingsForPeriods(periods, 10);
        for (const rankPeriod of periods) {
            const single = await getUsageRankings(rankPeriod, 10);
            assert.deepEqual(multi[rankPeriod], single, `${rankPeriod} 的多周期结果与单周期调用不一致`);
        }
    } finally {
        setCustomOpendeskDirectory(undefined);
        await rm(tempRoot, { recursive: true, force: true });
    }
});

test('getUsageRankings 的榜单必须与 summarizeUsageEvents 的 rank_top_* 一致', async () => {
    // 两个入口共用 computeRankings，本用例守住这条不变量：任何人改动其中一个聚合路径都会失败
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'opendesk-usage-rank-parity-'));
    setCustomOpendeskDirectory(tempRoot);
    try {
        const now = Date.now();
        const specs: [string, number, number, number, string, string][] = [
            ['t-a', 0.02, 300, 10, 'm-a', 'p1'],
            ['t-b', 3, 200, 20, 'm-b', 'p1'],
            ['t-c', 10, 500, 30, 'm-c', 'p2'],
            ['t-d', 25, 100, 40, 'm-d', 'p2'],
            ['t-b', 3.5, 50, 5, 'm-a', 'p1'],
            ['t-d', 25.5, 20, 15, 'm-b', 'p2']
        ];
        for (const [taskId, daysAgo, input, output, model, provider] of specs) {
            await recordTaskUsage({
                taskId,
                taskName: taskId,
                parentId: null,
                model,
                provider,
                requestType: 'complete',
                usage: new Usage(input, output, input + output),
                timestamp: new Date(now - daysAgo * 86400000)
            });
        }
        const events = await readUsageEvents();
        for (const rankPeriod of ['today', 'week', 'month', 'last7Days', 'last30Days'] as const) {
            const rankings = await getUsageRankings(rankPeriod, 30);
            const summary = summarizeUsageEvents(events, { rankPeriod, rankLimit: 30 });
            assert.deepEqual(rankings.tasks, summary.rank_top_tasks, `${rankPeriod} 任务榜单不一致`);
            assert.deepEqual(rankings.models, summary.rank_top_models, `${rankPeriod} 模型榜单不一致`);
        }
    } finally {
        setCustomOpendeskDirectory(undefined);
        await rm(tempRoot, { recursive: true, force: true });
    }
});

test('recordTaskUsage 丢弃超出保留期的事件并让调用方感知', async (t) => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'opendesk-usage-retention-'));
    setCustomOpendeskDirectory(tempRoot);
    try {
        const warnings: string[] = [];
        t.mock.method(logger, 'warn', (message: string) => {
            warnings.push(message);
        });

        // 远超 30 天保留期：写盘后也会被清理，因此直接丢弃并以 undefined 告知调用方
        const stale = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
        const staleRecorded = await recordTaskUsage({
            taskId: 'task-stale',
            taskName: 'stale',
            parentId: null,
            model: 'demo-model',
            provider: 'openai',
            requestType: 'complete',
            usage: new Usage(1, 1, 2),
            timestamp: stale
        });
        assert.equal(staleRecorded, undefined, '过期事件不应返回事件对象，调用方需要能感知到未落盘');
        assert.ok(
            warnings.some((message) => message.includes('task-stale') && message.includes('retention')),
            `应产生保留期告警，实际：${JSON.stringify(warnings)}`
        );
        // 不能留下“看起来写成功”的空文件痕迹：读回来不应有该事件
        const events = await readUsageEvents();
        assert.equal(events.filter((item) => item.task_id === 'task-stale').length, 0, '过期事件不应出现在落盘数据里');

        // 正常时间戳必须正常返回事件对象，且不应告警
        warnings.length = 0;
        const freshRecorded = await recordTaskUsage({
            taskId: 'task-fresh',
            taskName: 'fresh',
            parentId: null,
            model: 'demo-model',
            provider: 'openai',
            requestType: 'complete',
            usage: new Usage(1, 1, 2),
            timestamp: new Date()
        });
        assert.ok(freshRecorded, '当前时间戳应返回事件对象');
        assert.equal(
            warnings.filter((message) => message.includes('retention')).length,
            0,
            '当前时间戳不应触发保留期告警'
        );
    } finally {
        setCustomOpendeskDirectory(undefined);
        await rm(tempRoot, { recursive: true, force: true });
    }
});

test('summarizeUsageEvents aggregates cache hit/miss tokens inside input usage', () => {
    const cachedCounters = (input: number, output: number, read: number, creation = 0): TokenUsageCounters => ({
        ...counters(input, output),
        cache_read_input_tokens: read,
        cache_creation_input_tokens: creation
    });

    const summary = summarizeUsageEvents(
        [
            {
                ...event('task-a', '2026-07-09T10:00:00.000Z', 100, 50, 'A', '2026-07-09T10:00:00.000Z', 'gpt-4o'),
                usage: cachedCounters(100, 50, 300)
            },
            {
                ...event('task-b', '2026-07-09T11:00:00.000Z', 50, 10, 'B', '2026-07-09T11:00:00.000Z', 'gpt-4o'),
                usage: cachedCounters(50, 10, 50, 10)
            }
        ],
        { now: new Date('2026-07-09T12:00:00.000Z') }
    );

    // 命中缓存 300 + 50
    assert.equal(summary.today.cache_read_input_tokens, 350);
    // 未命中缓存 100 + (50 + 10)，其中缓存写入计入未命中
    assert.equal(summary.today.cache_miss_input_tokens, 160);
    // 输入总量 = 命中 + 未命中
    assert.equal(summary.today.input_tokens, 510);
    const lastTrendDay = summary.daily_trend.at(-1);
    assert.equal(lastTrendDay?.cache_read_input_tokens, 350);
    assert.equal(lastTrendDay?.cache_miss_input_tokens, 160);
    const hourlyInputTotal = summary.hourly_trend.reduce((sum, point) => sum + point.input_tokens, 0);
    const hourlyCacheReadTotal = summary.hourly_trend.reduce((sum, point) => sum + point.cache_read_input_tokens, 0);
    assert.equal(hourlyInputTotal, 510);
    assert.equal(hourlyCacheReadTotal, 350);
    assert.equal(summary.rank_top_tasks[0].task_id, 'task-a');
    assert.equal(summary.rank_top_tasks[0].input_tokens, 400);
    assert.equal(summary.rank_top_tasks[0].cache_read_input_tokens, 300);
    assert.equal(summary.rank_top_models[0].cache_read_input_tokens, 350);
});

test('cleanupOldUsageEvents deletes files older than retention period and keeps recent ones', async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'opendesk-usage-cleanup-'));
    setCustomOpendeskDirectory(tempRoot);
    try {
        const dir = getUsageTelemetryDirectory();
        await mkdir(dir, { recursive: true });

        const now = new Date('2026-07-09T12:00:00.000Z');
        const oldDate = '2026-06-01'; // 38+ days before now
        const recentDate = '2026-07-08';

        // Create old per-day file
        await writeFile(
            path.join(dir, `usage-events-${oldDate}.jsonl`),
            JSON.stringify(event('task-old', '2026-06-01T10:00:00.000Z', 10, 5, 'Old')) + '\n',
            'utf8'
        );
        // Create recent per-day file
        await writeFile(
            path.join(dir, `usage-events-${recentDate}.jsonl`),
            JSON.stringify(event('task-recent', '2026-07-08T10:00:00.000Z', 20, 10, 'Recent')) + '\n',
            'utf8'
        );

        cleanupOldUsageEvents(30, now);

        const remaining = await readdir(dir);
        const remainingDaily = remaining.filter((f) => /^usage-events-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f));
        assert.equal(remainingDaily.length, 1, 'only the recent file should remain');
        assert.ok(
            remainingDaily[0].includes(recentDate),
            `remaining file should be ${recentDate}, got ${remainingDaily[0]}`
        );
    } finally {
        setCustomOpendeskDirectory(undefined);
        await rm(tempRoot, { recursive: true, force: true });
    }
});

test('readUsageEvents aggregates events from multiple per-day files', async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'opendesk-usage-multi-'));
    setCustomOpendeskDirectory(tempRoot);
    try {
        const dir = getUsageTelemetryDirectory();
        await mkdir(dir, { recursive: true });

        await writeFile(
            path.join(dir, 'usage-events-2026-07-08.jsonl'),
            JSON.stringify(
                event('task-a', '2026-07-08T10:00:00.000Z', 100, 50, 'A', '2026-07-08T10:00:00.000Z', 'gpt-4o')
            ) + '\n',
            'utf8'
        );
        await writeFile(
            path.join(dir, 'usage-events-2026-07-09.jsonl'),
            JSON.stringify(
                event('task-b', '2026-07-09T10:00:00.000Z', 30, 20, 'B', '2026-07-09T10:00:00.000Z', 'claude-3.5')
            ) + '\n',
            'utf8'
        );

        const events = await readUsageEvents();
        assert.equal(events.length, 2);
        const taskIds = events.map((e) => e.task_id).sort();
        assert.deepEqual(taskIds, ['task-a', 'task-b']);
        const models = events.map((e) => e.model).sort();
        assert.deepEqual(models, ['claude-3.5', 'gpt-4o']);
    } finally {
        setCustomOpendeskDirectory(undefined);
        await rm(tempRoot, { recursive: true, force: true });
    }
});
