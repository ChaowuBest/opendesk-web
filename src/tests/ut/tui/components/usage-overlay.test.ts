import { jest } from '@jest/globals';
import { Key } from '@earendil-works/pi-tui';
import stripAnsi from 'strip-ansi';
import { setRuntimeLocale } from '../../../../locale/index';

function rankingsFor(rankPeriod: string) {
    return {
        tasks: [
            {
                task_id: `${rankPeriod}-task`,
                task_name: rankPeriod.toUpperCase(),
                input_tokens: 3,
                output_tokens: 3,
                total_tokens: 6,
                request_count: 1,
                cache_read_input_tokens: 0,
                last_used_at: '2026-12-01T00:00:00.000Z'
            }
        ],
        models: [
            {
                model: `${rankPeriod}-model`,
                provider: 'openai',
                input_tokens: 3,
                output_tokens: 3,
                total_tokens: 6,
                request_count: 1,
                cache_read_input_tokens: 0,
                last_used_at: '2026-12-01T00:00:00.000Z'
            }
        ]
    };
}

// 与真实实现的返回类型一致：只包含被请求的周期
const getUsageRankingsForPeriods = jest.fn(async (rankPeriods: readonly string[]) => {
    const result: Record<string, unknown> = {};
    for (const rankPeriod of rankPeriods) {
        result[rankPeriod] = rankingsFor(rankPeriod);
    }
    return result;
});

jest.unstable_mockModule('../../../../main/telemetry/index.js', () => ({
    getUsageRankingsForPeriods
}));

function createHarness(withTask = false) {
    const task = withTask
        ? {
              task_id: 'task-1',
              task_name: 'T1',
              resolveBenchmarkUsageModelInfo: () => ({ model: 'demo', provider: 'openai' }),
              usage_summary: undefined
          }
        : null;
    return {
        getActiveTask: () => task,
        isTaskStarted: () => true,
        tui: { requestRender: jest.fn() }
    } as any;
}

async function flush(): Promise<void> {
    for (let i = 0; i < 8; i++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
}

describe('UsageOverlay 滚动周期 tab', () => {
    beforeEach(() => {
        setRuntimeLocale('zh-CN');
        getUsageRankingsForPeriods.mockClear();
    });

    test('一次读盘取回全部周期榜单，不再按周期重复请求', async () => {
        const { UsageOverlay } = await import('../../../../main/tui/components/usage-overlay');
        new UsageOverlay(createHarness());
        await flush();

        expect(getUsageRankingsForPeriods).toHaveBeenCalledTimes(1);
        const [periods, limit] = getUsageRankingsForPeriods.mock.calls[0];
        expect(periods).toEqual(['today', 'last7Days', 'last30Days']);
        expect(limit).toBe(10);
    });

    test('tab 栏只保留今天/近 7 天/近 30 天，与个人中心下拉一致', async () => {
        const { UsageOverlay } = await import('../../../../main/tui/components/usage-overlay');
        const overlay = new UsageOverlay(createHarness());
        await flush();

        const frame = stripAnsi(overlay.render(120).join('\n'));
        expect(frame).toContain('今日');
        expect(frame).toContain('近 7 天');
        expect(frame).toContain('近 30 天');
        // 本周/本月与滚动周期语义重叠，已移除
        expect(frame).not.toContain('本周');
        expect(frame).not.toContain('本月');
    });

    test('方向键可切到近 7 天 tab 并渲染对应榜单', async () => {
        const { UsageOverlay } = await import('../../../../main/tui/components/usage-overlay');
        const overlay = new UsageOverlay(createHarness());
        await flush();

        // today -> last7Days
        overlay.handleInput(Key.right);
        await flush();

        const frame = stripAnsi(overlay.render(120).join('\n'));
        expect(frame).toContain('LAST7DAYS');
        expect(frame).toContain('last7Days-model');
    });

    test('近 30 天 tab 渲染自己的榜单', async () => {
        const { UsageOverlay } = await import('../../../../main/tui/components/usage-overlay');
        const overlay = new UsageOverlay(createHarness());
        await flush();

        // today -> last7Days -> last30Days
        for (let i = 0; i < 2; i++) overlay.handleInput(Key.right);
        await flush();

        const frame = stripAnsi(overlay.render(120).join('\n'));
        expect(frame).toContain('LAST30DAYS');
        expect(frame).toContain('last30Days-model');
    });

    test('周期 tab 与个人中心对齐：只显示榜单，不显示周期聚合数字', async () => {
        const { UsageOverlay } = await import('../../../../main/tui/components/usage-overlay');
        const overlay = new UsageOverlay(createHarness());
        await flush();

        // 逐个周期 tab 检查：都不应出现「任务数 / 请求数 / 合计」这类聚合行
        for (let i = 0; i < 3; i++) {
            const frame = stripAnsi(overlay.render(120).join('\n'));
            expect(frame).not.toContain('任务数');
            expect(frame).not.toContain('请求数');
            expect(frame).not.toContain('合计');
            // 榜单本身仍然正常渲染
            expect(frame).toMatch(/模型排行|任务排行/);
            overlay.handleInput(Key.right);
            await flush();
        }
    });

    test('读盘失败时整体报错', async () => {
        const { UsageOverlay } = await import('../../../../main/tui/components/usage-overlay');
        getUsageRankingsForPeriods.mockImplementationOnce(async () => {
            throw new Error('telemetry read failed');
        });
        const overlay = new UsageOverlay(createHarness());
        await flush();

        const frame = stripAnsi(overlay.render(120).join('\n'));
        expect(frame).toContain('加载用量数据失败');
        expect(frame).toContain('telemetry read failed');
    });

    test('有活跃任务时 tab 首位为当前任务，滚动周期 tab 仍然存在', async () => {
        const { UsageOverlay } = await import('../../../../main/tui/components/usage-overlay');
        const overlay = new UsageOverlay(createHarness(true));
        await flush();

        const frame = stripAnsi(overlay.render(120).join('\n'));
        expect(frame).toContain('当前任务');
        expect(frame).toContain('近 7 天');
        expect(frame).toContain('近 30 天');
    });

    test('窄终端下优先保留 tab，放不下时才丢弃切换提示', async () => {
        const { UsageOverlay } = await import('../../../../main/tui/components/usage-overlay');
        const overlay = new UsageOverlay(createHarness(true));
        await flush();

        // 70 列够宽：tab 与切换提示都在
        const wideBar = stripAnsi(overlay.render(70).join('\n'))
            .split('\n')
            .find((line) => line.includes('当前任务'))!;
        for (const label of ['当前任务', '今日', '近 7 天', '近 30 天']) {
            expect(wideBar).toContain(label);
        }
        expect(wideBar).toContain('切换');
        expect(wideBar).not.toContain('…');

        // 50 列放不下切换提示：提示被丢弃，但 4 个 tab 仍然完整可读
        const narrowBar = stripAnsi(overlay.render(50).join('\n'))
            .split('\n')
            .find((line) => line.includes('当前任务'))!;
        for (const label of ['当前任务', '今日', '近 7 天', '近 30 天']) {
            expect(narrowBar).toContain(label);
        }
        expect(narrowBar).not.toContain('切换');
        expect(narrowBar).not.toContain('…');
    });
});
