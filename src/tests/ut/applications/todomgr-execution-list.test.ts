import { ExecutionList, type ExecutionSource } from '../../../main/applications/todomgr/renderer/execution-list.js';
import { createTranslatorForTodoMgr } from '../../../main/applications/todomgr/locale/renderer.js';
import type { Run } from '../../../main/applications/todomgr/automation-runs.js';
import type { GlobalTodo } from '../../../main/applications/todomgr/common.js';

type RunView = Run & { followUp?: boolean; followUpRunning?: boolean };

const t = createTranslatorForTodoMgr({ locale: 'zh-CN' });
const appText = (key: string) => key;
const todo = {
    id: 'daily',
    title: 'Digest',
    content: 'Digest',
    priority: 'medium',
    trigger: { type: 'event', bundleName: 'notes', eventName: 'created' },
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z'
} as GlobalTodo;

function run(overrides: Partial<RunView> = {}): RunView {
    return {
        id: 'one',
        automationId: 'daily',
        triggerId: 'key',
        triggeredAt: Date.now(),
        status: 'succeeded',
        summary: '完成',
        ...overrides
    };
}

function render(source: { id: string; title: string; todo?: GlobalTodo; runs: RunView[] }) {
    return new ExecutionList().render(source as ExecutionSource, t, appText, false);
}

const spinning = (html: string) => html.includes('animate-spin');

test('追问运行期间这一期仍显示为运行中，结束后回到终态图标', () => {
    // 追问沿用首轮的终态记录，运行状态只能由历史读取投射出来。
    const active = render({
        id: 'daily',
        title: 'Digest',
        todo,
        runs: [run({ followUp: true, followUpRunning: true })]
    });
    expect(spinning(active)).toBe(true);
    expect(active).toContain('data-action="stop"');
    // 运行中不能单行删除，避免删掉正在使用的对话。
    expect(active).not.toContain('data-action="remove" data-run="one"');

    const settled = render({ id: 'daily', title: 'Digest', todo, runs: [run({ followUp: true })] });
    expect(spinning(settled)).toBe(false);
    expect(settled).toContain('data-action="start"');
    expect(settled).toContain('data-action="remove" data-run="one"');
});

test('运行中筛选与批量操作都把追问中的这一期当作运行中', () => {
    const list = new ExecutionList();
    const source = { id: 'daily', title: 'Digest', todo, runs: [run({ followUp: true, followUpRunning: true })] };
    list.filter = { status: 'running' };
    expect(spinning(list.render(source as ExecutionSource, t, appText, false))).toBe(true);
    list.filter = { status: 'succeeded' };
    list.render(source as ExecutionSource, t, appText, false);
    expect(list.matches).toEqual([]);

    list.filter = {};
    list.selected = new Set(['one']);
    const selected = list.render(source as ExecutionSource, t, appText, false);
    expect(spinning(selected)).toBe(true);
    // 追问运行中的执行不能标记已读，也不能批量删除。
    expect(selected).toContain('data-action="read" disabled');
    expect(selected).toContain('data-action="remove" disabled');
});
