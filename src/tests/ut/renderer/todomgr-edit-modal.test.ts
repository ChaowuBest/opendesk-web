import { beforeEach, expect, jest, test } from '@jest/globals';
import { openAutomationConfig } from '../../../main/applications/todomgr/renderer/conversation.js';
import { setupTodoWidget, todo } from './helpers/todo-widget.js';

const { window, document, call } = setupTodoWidget();
const plan = todo({ type: 'scheduled', triggerAt: '2099-01-01T09:00:00.000Z', timezone: 'UTC' });
const other = {
    ...plan,
    id: 'other',
    title: 'Other',
    trigger: { type: 'event', bundleName: 'calendar', eventName: 'syncFinished' }
};
const initial = { todos: [plan, other], memory: true, archivedTitles: { deleted: plan.title } };
const confirmRule = jest.fn(async (_options: any) => true);
const confirmCascade = jest.fn(async ({ checkbox }: any) => ({ confirmed: true, checked: checkbox.checked }));
const main = jest.fn<(...args: any[]) => Promise<any>>();
const sendNotification = jest.fn();
const events = new Map<string, (todos?: unknown[]) => void>();
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const find = (selector: string) => document.querySelector(selector) as any;
const click = async (selector: string) => {
    find(selector).click();
    await tick();
};
function show(id?: string, taskId?: string) {
    window.dispatchEvent(
        Object.assign(new Event('message'), { source: window.parent, data: { type: 'TODO_CENTER', id, taskId } })
    );
    return tick();
}

function check(selector: string) {
    const box = find(selector);
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
}

function updateRuns(runs: unknown[]) {
    main.mockResolvedValueOnce({ runs, archivedTitles: initial.archivedTitles });
    events.get('scheduledRunsUpdated')!();
    return tick();
}

jest.unstable_mockModule('../../../renderer/components/confirmModal.js', () => ({
    showConfirmModal: confirmRule,
    showConfirmModalWithCheckbox: confirmCascade
}));

beforeEach(async () => {
    Object.assign(window, {
        parent: window,
        notificationAPI: { sendNotification },
        postMessage: jest.fn(),
        settingAPI: { loadSettingObject: async () => ({ locale: 'en-US' }) },
        applicationAPI: {
            call,
            callMainWorld: main,
            subscribe: events.set.bind(events),
            unsubscribe: events.delete.bind(events)
        }
    });
    main.mockReset().mockImplementation(async (method) => {
        if (method === 'getAllEventsForUI') return [{ ...other.trigger, eventDescription: 'Calendar synced' }];
        return method === 'getScheduledDefinitions' ? initial : [];
    });
    document.body.append(document.createElement('todomgr-entry-widget'));
    await tick();
    jest.clearAllMocks();
});
test('仅对话内的配置卡片点击会打开对应计划', () => {
    const openApplication = jest.fn();
    Object.assign(window, { globalControlAPI: { openApplication } });
    const host = document.createElement('div');
    host.innerHTML =
        '<task-view><button data-automation-config="daily"><i></i></button></task-view><button data-automation-config="outside"></button>';
    host.addEventListener('click', openAutomationConfig);
    host.querySelector('i')!.click();
    host.querySelector<HTMLButtonElement>('[data-automation-config=outside]')!.click();
    expect(openApplication).toHaveBeenCalledTimes(1);
    expect(openApplication).toHaveBeenCalledWith('todomgr', { automationId: 'daily' });
});
test('计划分组，原位折叠，停用保留选中，内置计划只读', async () => {
    expect(Array.from(document.querySelectorAll<HTMLElement>('.centertabs button'), (el) => el.dataset.tab)).toEqual([
        'mine',
        'templates'
    ]);
    expect(find('.centertabs').parentElement.querySelector('#tm-create-btn')).toBeTruthy();
    expect(find('#detailtitle').textContent).toBe(plan.title);
    expect(find('.config')).toBeTruthy();
    await click('.configtoggle');
    expect(find('.config')).toBeNull();
    await click('[role=switch]');
    expect(call).toHaveBeenCalledWith('updateGlobalTodo', plan.id, { enabled: false });
    events.get('globalTodosUpdated')!([other, { ...plan, enabled: false }]);
    expect(find('[aria-current=true]').dataset.id).toBe(plan.id);
    await click('[data-id=memory-review]');
    expect(find('.drop-task')).toBeNull();
    expect(find('[data-action=edit]')).toBeNull();
});
test('配置值始终可查看全文，列表仅截断时提示', () => {
    for (const value of document.querySelectorAll<HTMLElement>('.attrs .value')) {
        expect(value.title).toBe(value.textContent);
    }
    const item = find('.taskentry');
    const info = item.querySelector('.entry-info');
    const hover = () => info.dispatchEvent(new Event('mouseover', { bubbles: true }));
    hover();
    expect(item.title).toBeFalsy();
    Object.assign(info, { clientWidth: 40, scrollWidth: 96 });
    hover();
    expect(item.title).toContain(info.textContent);
    info.clientWidth = 100;
    hover();
    expect(item.title).toBeFalsy();
});
test('默认删除预检通过的记录，清理失败时提示在历史记录中重试', async () => {
    const targets = [{ id: 'a' }];
    main.mockResolvedValueOnce({ targets }).mockResolvedValueOnce({ cleanupFailed: true });
    await click('.drop-task');
    expect(main).toHaveBeenCalledWith('deleteScheduledAutomation', 'daily', targets);
    expect(sendNotification).toHaveBeenCalledWith(
        'warning',
        'Automations',
        expect.stringContaining('Retry deleting'),
        ''
    );
});
test('取消勾选后保留历史', async () => {
    main.mockResolvedValueOnce({ targets: [{ id: 'a' }] });
    confirmCascade.mockResolvedValueOnce({ confirmed: true, checked: false });
    await click('.drop-task');
    expect(main).toHaveBeenCalledWith('deleteScheduledAutomation', 'daily', []);
});
test.each([false, true])('没有可删记录时仅删除配置，预检失败=%s', async (failed) => {
    if (failed) main.mockRejectedValueOnce(new Error('offline'));
    else main.mockResolvedValueOnce({ targets: [], running: 1 });
    await click('.drop-task');
    expect(confirmCascade).not.toHaveBeenCalled();
    expect(main).toHaveBeenCalledWith('deleteScheduledAutomation', 'daily', failed ? null : []);
});
test('rename validates title and preserves scope, trigger, model and offline group delivery', async () => {
    const deliver = { type: 'channel', channel: 'chat', accountId: 'a', recipientId: 'team:21', chatType: 'group' };
    const todo = { ...plan, deliver, model: 'offline-model', reasoningEffort: 'high' };
    main.mockResolvedValueOnce({ ...initial, todos: [todo, other] });
    await show(plan.id);
    main.mockRejectedValue(new Error('offline'));
    await click('[data-action=edit]');
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    find('#tm-edit-title').value = '  ';
    await click('#tm-edit-save');
    expect(call).not.toHaveBeenCalled();
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    find('#tm-edit-title').value = 'Renamed';
    const renamed = { ...todo, title: 'Renamed' };
    call.mockImplementationOnce(() => events.get('globalTodosUpdated')!([renamed, other]));
    await click('#tm-edit-save');
    const { title, trigger, model, reasoningEffort } = renamed;
    const changes = { title, trigger, model, reasoningEffort, deliver };
    expect(call).toHaveBeenCalledWith('updateGlobalTodo', plan.id, expect.objectContaining(changes));
    expect(find('#tm-right').hidden).toBe(true);
    expect(find('#detailtitle').textContent).toBe('Renamed');
    expect(sendNotification).toHaveBeenCalledWith('info', 'Automations', 'Saved', '');
});

test('灵感模板整卡可操作，保留原有顺序、类型、说明和预填入口', async () => {
    await click('[data-tab=templates]');
    const cards = document.querySelectorAll('button[data-tpl-id]');
    expect(cards).toHaveLength(18);
    expect(cards[0].getAttribute('data-tpl-id')).toBe('tpl-interview-prep');
    await click('[data-tpl-id=tpl-agenda] .tm-tpl-desc');
    expect(find('#tm-edit-content').value).toBeTruthy();
    expect(call).not.toHaveBeenCalled();
    const created = { ...plan, id: 'new', title: 'Agenda' };
    call.mockImplementationOnce(() => {
        events.get('globalTodosUpdated')!([created, plan]);
        return created;
    });
    await click('#tm-edit-save');
    expect(call.mock.calls[0][0]).toBe('addGlobalTodo');
    expect(find('#detailtitle').textContent).toBe(created.title);
});

test('一句话创建只预填技能，首次发送才开内部会话，运行中可重开，完成后关闭清理', async () => {
    window.customElements.define(
        'agent-input',
        class extends window.HTMLElement {
            setText(value: string) {
                this.textContent = value;
            }
            clearAttachedFilePaths() {}
        }
    );
    const createTask = jest.fn(async () => 'compose');
    const submitMessage = jest.fn(async () => {});
    const removeTask = jest.fn(async () => 'compose');
    Object.assign(window, { taskManagerAPI: { createTask, submitMessage, removeTask } });
    const open = () => click('#tm-quick-add-btn');
    const close = () => click('#tm-edit-cancel-top');
    await open();
    const prompt = '/manage-global-todos Describe what you want to automate';
    expect(find('#tm-quick agent-input').textContent).toBe(prompt);
    find('#tm-quick agent-input').setText('discard me');
    await close();
    await open();
    const input = find('#tm-quick agent-input');
    expect(input.textContent).toBe(prompt);
    expect(createTask).not.toHaveBeenCalled();
    const detail = { message: '/manage-global-todos 收到客户邮件时提醒我', submissionId: 'first' };
    const respondWith = jest.fn();
    input.dispatchEvent(Object.assign(new window.CustomEvent('submit', { detail }), { respondWith }));
    await close();
    await expect(respondWith.mock.calls[0][0]).resolves.toBe(true);
    expect(createTask).toHaveBeenCalledWith(expect.objectContaining({ internal: true, creationId: 'first' }));
    expect(submitMessage).toHaveBeenCalledWith('compose', detail);
    const view = find('#tm-quick task-view');
    expect(view.getAttribute('task_id')).toBe('compose');
    expect(view.submissionContext).toBeUndefined();
    view.task_status = 'running';
    await open();
    events.get('globalTodosUpdated')!([plan]);
    await close();
    expect(removeTask).not.toHaveBeenCalled();
    await show(undefined, 'compose');
    expect(find('#tm-quick').hidden).toBe(false);
    expect(find('#tm-right').hidden).toBe(false);
    expect(find('#tm-quick task-view')).toBe(view);
    expect(main).toHaveBeenCalledWith('registerCreationNotifications', 'compose');
    view.task_status = 'stopped';
    await close();
    expect(removeTask).toHaveBeenCalledWith('compose');
    expect(call).not.toHaveBeenCalled();
});

const runs = Array.from({ length: 85 }, (_, i) => ({
    id: 'r' + i,
    automationId: i === 0 ? 'deleted' : 'daily',
    triggeredAt: Date.now(),
    status: i === 1 ? 'running' : 'succeeded',
    unread: i % 2 === 0,
    summary: 'result ' + i
}));
async function history(records: unknown[] = runs) {
    main.mockResolvedValueOnce({ ...initial, runs: records });
    await show('daily');
}
test('四个分类都可点击无箭头的标题独立收起和展开，保留当前详情和窄窗选项', async () => {
    main.mockResolvedValueOnce({ ...initial, todos: [plan, { ...other, enabled: false }], runs: [runs[0]] });
    await show(plan.id);
    const groups = ['enabled', 'disabled', 'builtin', 'archive'];
    const headings = document.querySelectorAll<HTMLButtonElement>('.tasklist h3 button');
    expect(Array.from(headings, (el) => el.dataset.group)).toEqual(groups);
    expect(find('.tasklist h3 svg')).toBeNull();
    for (const group of groups) {
        const heading = `[data-group="${group}"]`;
        expect(find(heading).getAttribute('aria-expanded')).toBe('true');
        await click(heading);
        expect(find(heading).getAttribute('aria-expanded')).toBe('false');
        expect(find(heading).closest('section').querySelector('.taskentry')).toBeNull();
        expect(document.querySelectorAll('.taskentry')).toHaveLength(3);
        expect(document.querySelectorAll('#chosen-task option')).toHaveLength(4);
        expect(find('#detailtitle').textContent).toBe(plan.title);
        await click(heading);
        expect(find(heading).getAttribute('aria-expanded')).toBe('true');
        expect(find('.taskentry[aria-current]').dataset.id).toBe(plan.id);
    }
});
test('无执行记录时只保留执行工具栏，筛选无匹配时仍可清除筛选', async () => {
    expect(find('.result-count').textContent).toBe('(0)');
    expect(find('#batch-start').disabled).toBe(true);
    expect(find('.history [data-action=start]')).toBeTruthy();
    expect(find('.history .empty')).toBeNull();

    await history([runs[3]]);
    await click('#filter-toggle');
    check('#filter-unread');
    expect(find('.history .empty h2').textContent).toBe('No matching runs');
    await click('.history .empty [data-action=reset]');
    expect(find('#run-r3')).toBeTruthy();
});
test('组内切换排序保留选中、折叠状态和窄窗选项，事件显示描述', async () => {
    const paused = { ...plan, id: 'paused', enabled: false };
    events.get('globalTodosUpdated')!([plan, paused, { ...other, created_at: '2026-02-01' }]);
    expect(find('.taskentry').dataset.id).toBe('other');
    expect(find('.entry-info').textContent).toBe('Calendar synced');
    await click('[data-group=disabled]');
    await updateRuns([runs[2]]);
    find('#plan-sort option[value=recent]').selected = true;
    find('#plan-sort').dispatchEvent(new Event('change', { bubbles: true }));
    expect(find('.taskentry').dataset.id).toBe(plan.id);
    expect(find('.taskentry[aria-current]').dataset.id).toBe(plan.id);
    expect(find('[data-group=disabled]').getAttribute('aria-expanded')).toBe('false');
    expect(find('#chosen-task option[value=paused]')).toBeTruthy();
    expect(find('.taskentry strong + .unread-num').textContent).toBe('(1 unread)');
});
test.each([
    ['zh-CN', 'acpmgr', 'agentsUpdated', 'ACP agent profiles changed', 'ACP 智能体配置变更时'],
    ['en-US', 'skillmgr', 'skillsChanged', '技能列表变更通知', 'When the skill list changes'],
    ['zh-CN', 'skillmgr', 'analysisStatusChanged', '技能分析状态变更通知', '分析状态变更时'],
    ['en-US', 'calendar', 'syncFinished', 'Calendar synced', 'Calendar synced']
])(
    '事件 %s %s:%s 在列表、详情和编辑器中使用同一描述',
    async (locale, bundleName, eventName, eventDescription, label) => {
        const trigger = { type: 'event', bundleName, eventName };
        document.body.replaceChildren();
        window.settingAPI.loadSettingObject = async () => ({ locale });
        main.mockImplementation(async (method) => {
            if (method === 'getAllEventsForUI') return [{ bundleName, appName: 'App', eventName, eventDescription }];
            if (method === 'getScheduledDefinitions') return { todos: [todo(trigger)] };
            return [];
        });
        document.body.append(document.createElement('todomgr-entry-widget'));
        await tick();
        expect(find('.entry-info').textContent).toBe(label);
        expect(find('[data-field=event] .value').textContent).toBe(label);
        await click('[data-action=edit]');
        expect(find('#tm-edit-event-name').textContent).toContain(label);
        expect(find('#tm-edit-event-name').getAttribute('value')).toBe(eventName);
    }
);
test('仅未读执行显示成功或失败图标，已读的失败与中断和已读成功使用相同气泡', async () => {
    await history([runs[2], runs[3], { ...runs[4], status: 'failed' }, { ...runs[5], status: 'interrupted' }]);
    const glyph = (id: string) => find(`#run-${id} .glyph`).outerHTML;
    expect(glyph('r5')).toBe(glyph('r3'));
    expect(glyph('r4')).toContain('--red');
    expect(glyph('r2')).toContain('--state-green');
    await updateRuns([{ ...runs[4], status: 'failed', unread: false }, runs[3]]);
    expect(glyph('r4')).toBe(glyph('r3'));
});
test('只批量处理当前计划的匹配结果，包括未渲染项，键盘操作保持焦点，切换计划后丢弃选区', async () => {
    await history();
    expect(find('.result-count').textContent).toBe('(84)');
    expect(find('[data-run=r0]')).toBeNull();
    expect(find('input[type=search]')).toBeNull();
    await click('[data-action=filters]');
    expect(find('[data-filter=task]')).toBeNull();
    const focus = jest.spyOn(window.HTMLElement.prototype, 'focus');
    check('[data-filter=unread]');
    expect(focus.mock.contexts.at(-1)).toBe(find('[data-filter=unread]'));
    Object.defineProperty(document, 'activeElement', { value: find('[data-filter=unread]'), configurable: true });
    try {
        await updateRuns(runs);
        expect(focus.mock.contexts.at(-1)).toBe(find('[data-filter=unread]'));
    } finally {
        Reflect.deleteProperty(document, 'activeElement');
    }
    expect(find('.result-count').textContent).toBe('(42)');
    await click('[data-action=reset]');
    await click('#batch-start');
    await click('.recordbtn');
    expect(focus.mock.contexts.at(-1)).toBe(find('.recordbtn'));
    expect(find('#batch-select').indeterminate).toBe(true);
    check('#batch-select');
    main.mockResolvedValueOnce([{ id: 'r2', automationId: 'daily' }]);
    await click('[data-action=read]');
    expect(main.mock.calls.find(([k]) => k === 'setScheduledRead')?.[1]).toHaveLength(42);
    expect(sendNotification).toHaveBeenCalledWith('info', 'Automations', 'Marked 1 as read', '');
    await click('#batch-start');
    await click('[data-id=other]');
    expect(find('.select-mode')).toBeNull();
});
test('批量删除确认期间不扩大到新结果和运行中的记录', async () => {
    await history();
    await click('#batch-start');
    check('#batch-select');
    const targets = runs.slice(2).map(({ id, automationId }) => ({ id, automationId }));
    main.mockResolvedValueOnce({ targets });
    const pending = Promise.withResolvers<boolean>();
    confirmRule.mockImplementationOnce(() => pending.promise);
    await click('[data-action=remove]');
    expect(main).toHaveBeenCalledWith('prepareScheduledRunDeletion', targets);
    await updateRuns([{ ...runs[2], id: 'later' }, ...runs]);
    main.mockResolvedValueOnce({ deleted: targets.map((t) => t.id), taskIds: [] });
    pending.resolve(true);
    await tick();
    expect(main).toHaveBeenCalledWith('deleteScheduledRuns', targets);
});

test.each([false, true])('新结果不打断换期，返回恢复列表开合与滚动 %s', async (folded) => {
    await history();
    if (folded) await click('.configtoggle');
    find('#page').scrollTop = 132;
    await click('.recordbtn');
    expect(find('.configarea, .detailhead, .turnbar time')).toBeNull();
    expect(find('.reader').dataset.currentRun).toBe('r1');
    expect(Array.from(document.querySelectorAll<HTMLElement>('.turnbar button'), (el) => el.dataset.action)).toEqual([
        'back',
        'prev',
        'next'
    ]);
    const next = find('[data-action=next]');
    await updateRuns([{ ...runs[2], id: 'new' }, ...runs]);
    expect(next.isConnected).toBe(true);
    await click('[data-action=next]');
    expect(find('.reader').dataset.currentRun).toBe('r2');
    await click('[data-action=prev]');
    expect(find('.reader').dataset.currentRun).toBe('r1');
    expect(find('[data-action=prev]').disabled).toBe(true);
    await click('#return-to-results');
    expect(find('.result-count').textContent).toBe('(85)');
    expect(!!find('.config')).toBe(!folded);
    expect(find('#page').scrollTop).toBe(132);
});

test('保留的执行按原计划 ID 分开，已删除的同名计划和早期会话仍可在列表及窄窗访问', async () => {
    const early = { ...runs[0], automationId: 'legacy-automations', id: 'old', summary: 'Old task' };
    await history([{ ...runs[0] }, early, runs[1]]);
    expect(find('[data-id=deleted] .unread-num')).toBeTruthy();
    expect(find('#chosen-task option[value=deleted]')).toBeTruthy();
    await click('[data-id=deleted]');
    expect(find('#detailtitle').textContent).toBe('Report');
    expect(find('.configarea, .task-actions, [data-action=start]')).toBeNull();
    expect(find('.result-count').textContent).toBe('(1)');
    await click('.recordbtn');
    expect(find('.reader').dataset.currentRun).toBe('r0');
    expect(find('[data-action=next]')).toBeNull();
    await click('[data-action=back]');
    expect(find('[aria-current=true]').dataset.id).toBe('deleted');
    await click('[data-id=legacy-automations]');
    expect(find('.recordbtn').textContent).toContain('Old task');
    expect(find('[data-action=start]')).toBeNull();
    await click('#batch-start');
    await updateRuns([runs[1]]);
    expect(find('.select-mode, [data-id=legacy-automations]')).toBeNull();
    expect(find('.taskentry[aria-current]').dataset.id).toBe('daily');

    events.get('globalTodosUpdated')!([other, { id: plan.id, title: 'Former' }]);
    await updateRuns([runs[1]]);
    expect(find('#detailtitle').textContent).toBe('Former');
    expect(find('.configarea, [data-action=start]')).toBeNull();
    events.get('globalTodosUpdated')!([other]);
    expect(find('.taskentry[aria-current]').dataset.id).toBe(plan.id);
});

test('缺少计划名称的旧记录集中到早期执行，通知定位后仍按原始归属标读', async () => {
    const old = [runs[0], runs[2]].map((r, i) => ({
        ...r,
        automationId: 'missing-' + i,
        taskId: 'old-' + i
    }));
    main.mockResolvedValueOnce({ ...initial, runs: [...old, runs[1]] });
    await show(undefined, 'old-1');
    expect(find('.taskentry[aria-current]').dataset.id).toBe('legacy-automations');
    expect(find('.reader').dataset.currentRun).toBe('r2');
    await click('[data-action=back]');
    expect(find('.result-count').textContent).toBe('(2)');
    expect(find('[data-id=missing-0]')).toBeNull();
    await click('#batch-start');
    await click('.recordbtn');
    await click('[data-action=read]');
    expect(main).toHaveBeenCalledWith('setScheduledRead', [{ id: 'r0', automationId: 'missing-0' }], true);
});

test('没有现存计划时仍可查看保留记录，移除末条后显示空状态', async () => {
    main.mockResolvedValueOnce({
        todos: [{ id: 'plain', title: 'Plain' }],
        runs: [runs[0]],
        archivedTitles: initial.archivedTitles
    });
    await show();
    expect(find('[data-run=r0]')).toBeTruthy();
    await updateRuns([]);
    expect(find('.empty')).toBeTruthy();
    expect(find('.recordbtn')).toBeNull();
});

test('共用对话时，权限入口定位发起追问的旧期次', async () => {
    const shared = [runs[2], runs[3]].map((r, i) => ({ ...r, taskId: 'shared', followUp: i === 1 }));
    main.mockResolvedValueOnce({ ...initial, runs: shared });
    await show(undefined, 'shared');
    expect(find('task-view').submissionContext.automationRunId).toBe('r3');
});

test('通知只打开对应会话，失效时不回落到最新记录', async () => {
    const notify = async (taskId: string) => {
        main.mockResolvedValueOnce({ ...initial, runs: runs.map((r, i) => ({ ...r, taskId: 'task' + i })) });
        await show(undefined, taskId);
    };
    await notify('task3');
    const view = find('task-view');
    expect(view.getAttribute('task_id')).toBe('task3');
    expect(view.submissionContext.automationRunId).toBe('r3');
    expect(find('[data-id=daily]').getAttribute('aria-current')).toBe('true');
    main.mockResolvedValueOnce({ ...initial, runs: [], historyError: true });
    await show();
    expect(find('task-view')).toBe(view);
    await notify('task80');
    await click('[data-action=back]');
    expect(find('.record.anchored .recordbtn')?.dataset.run).toBe('r80');
    await notify('task0');
    expect(find('.reader').dataset.currentRun).toBe('r0');
    expect(find('[data-id=deleted]').getAttribute('aria-current')).toBe('true');
    await click('[data-action=back]');
    expect(find('.recordbtn').dataset.run).toBe('r0');
    await notify('missing');
    expect(find('task-view')).toBeNull();
    expect(sendNotification).toHaveBeenCalledWith(
        'warning',
        'Automations',
        'Conversation unavailable for this run',
        ''
    );
});

test('date picker is initially compact and exposes its state to keyboards', async () => {
    await click('[data-action=edit]');
    const reveal = jest.fn();
    find('#tm-dt-panel').scrollIntoView = reveal;
    await click('#tm-dt-display');
    expect(reveal).toHaveBeenCalledWith({ block: 'nearest' });
    expect(find('#tm-dt-display').getAttribute('aria-expanded')).toBe('true');
    await click('#tm-dt-confirm');
    expect(find('#tm-dt-display').getAttribute('aria-expanded')).toBe('false');
});

test('只清理由后端确认已删除期次的本地草稿', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const removeItem = jest.fn();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { removeItem } });
    try {
        await history();
        await click('#batch-start');
        check('#batch-select');
        main.mockResolvedValueOnce({ targets: runs.slice(2, 4) }).mockResolvedValueOnce({
            deleted: ['r2'],
            taskIds: ['t2'],
            failed: ['r3']
        });
        await click('[data-action=remove]');
        expect(removeItem.mock.calls).toEqual([['opendesk:run-draft:r2'], ['opendesk:task-draft:t2']]);
    } finally {
        if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
        else Reflect.deleteProperty(globalThis, 'localStorage');
    }
});

test.each([true, false])('首屏和执行完成后只标读一次，首屏先到=%s', async (readyFirst) => {
    const running = { ...runs[1], taskId: 'chat' };
    const done = { ...running, status: 'succeeded', unread: true };
    await history([{ ...runs[1], status: 'reserved' }]);
    await click('.recordbtn');
    await updateRuns([running]);
    expect(find('.thread-area .empty')).toBeNull();
    const view = Object.assign(find('task-view'), { setAutoScrollingToBottom: jest.fn() });
    view.innerHTML = '<div id="taskview-chat-history"></div>';
    if (!readyFirst) await updateRuns([{ ...done }]);
    expect(main.mock.calls.some(([k]) => k === 'setScheduledRead')).toBe(false);
    view.dispatchEvent(new window.CustomEvent('task-view-content-ready', { detail: { loaded: true } }));
    if (readyFirst) await updateRuns([{ ...done }]);
    expect(main).toHaveBeenCalledWith('setScheduledRead', [{ id: done.id, automationId: plan.id }], true);
    await updateRuns([done]);
    expect(main.mock.calls.filter(([k]) => k === 'setScheduledRead')).toHaveLength(1);
});

test('派发期间打开执行，失败后原位显示原因并标读', async () => {
    const run = { ...runs[1], status: 'reserved', summary: '' };
    await history([run]);
    await click('.recordbtn');
    await updateRuns([{ ...run, status: 'failed', summary: 'Dispatch failed', unread: true }]);
    expect(find('.thread-area').textContent).toContain('Dispatch failed');
    expect(main).toHaveBeenCalledWith('setScheduledRead', [{ id: run.id, automationId: plan.id }], true);
});

test('拉取联系人期间取消投递，迟到的列表不能恢复原收件人', async () => {
    const deliver = { type: 'channel', channel: 'chat', accountId: 'a', recipientId: 'team' };
    main.mockResolvedValueOnce({ ...initial, todos: [{ ...plan, deliver }] });
    await show();
    const contacts = Promise.withResolvers<unknown[]>();
    main.mockImplementation(async (method) => (method === 'getConnectedChannelsForUI' ? contacts.promise : []));
    await click('[data-action=edit]');
    const target = find('#tm-edit-deliver-target');
    expect(target.getAttribute('value')).toBe('chat:a:team');
    target.setAttribute('value', '');
    contacts.resolve([]);
    await tick();
    await click('#tm-edit-save');
    expect(call).toHaveBeenCalledWith('updateGlobalTodo', plan.id, expect.objectContaining({ deliver: null }));
});

test('读取历史期间收到的新计划不能被较旧的快照覆盖', async () => {
    const pending = Promise.withResolvers<typeof initial>();
    main.mockReturnValueOnce(pending.promise);
    await show();
    events.get('globalTodosUpdated')!([{ ...plan, title: 'Current' }]);
    pending.resolve(initial);
    await tick();
    expect(find('#detailtitle').textContent).toBe('Current');
});
