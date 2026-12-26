import { beforeEach, expect, jest, test } from '@jest/globals';
import { openAutomationConfig } from '../../../main/applications/todomgr/renderer/conversation.js';
import { getSystemTimezone } from '../../../main/applications/todomgr/timezone.js';
import { CENTER_CSS } from '../../../main/applications/todomgr/renderer/center-style.js';
import { setupTodoWidget, todo } from './helpers/todo-widget.js';

const { window, document, call } = setupTodoWidget();
window.customElements.define(
    'agent-input',
    class extends window.HTMLElement {
        setText(value: string) {
            this.textContent = value;
        }
        clearAttachedFilePaths() {}
    }
);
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
// 弹窗淡出动画结束后才隐藏并清空内容，等它跑完再断言关闭后的状态
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 200));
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
    expect(find('#detailtitle').textContent).toBe(plan.title);
    expect(find('.config')).toBeTruthy();
    await click('.configtoggle');
    expect(find('.config')).toBeNull();
    const paused = { ...other, enabled: false };
    events.get('globalTodosUpdated')!([plan, paused]);
    await click('[data-group=disabled]');
    main.mockResolvedValueOnce({ ...initial, todos: [{ ...plan, enabled: false }, paused] });
    await click('[role=switch]');
    expect(call).toHaveBeenCalledWith('updateGlobalTodo', plan.id, { enabled: false });
    expect(find('[data-group=disabled]').getAttribute('aria-expanded')).toBe('true');
    expect(find('[aria-current=true]').dataset.id).toBe(plan.id);
    await click('[data-id=memory-review]');
    expect(find('[data-id=memory-review] .entry-info').textContent).toBe('After 10 min of chat inactivity');
    expect(find('[data-field=time] .value').textContent).toBe('After 10 min of chat inactivity');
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
test('默认删除预检通过的记录，清理失败时提示在已归档中重试', async () => {
    const targets = [{ id: 'a' }];
    main.mockResolvedValueOnce({ targets }).mockResolvedValueOnce({ cleanupFailed: true });
    await click('.drop-task');
    expect(main).toHaveBeenCalledWith('deleteScheduledAutomation', 'daily', targets);
    expect(sendNotification).toHaveBeenCalledWith(
        'warning',
        'Automations',
        expect.stringContaining('Retry deleting the remaining runs under Archived'),
        ''
    );
});
test.each([false, true])('没有可删记录时仅删除配置，预检失败=%s', async (failed) => {
    if (failed) main.mockRejectedValueOnce(new Error('offline'));
    else main.mockResolvedValueOnce({ targets: [], running: 1 });
    await click('.drop-task');
    expect(confirmCascade).not.toHaveBeenCalled();
    expect(main).toHaveBeenCalledWith('deleteScheduledAutomation', 'daily', failed ? null : []);
});
test('默认值可同值固定，跟随全局设置的任务显示最新路径且不保存覆盖值', async () => {
    const path = '/projects/report';
    const workspace = { type: 'path', path };
    const effective = jest.fn(async () => path);
    Object.assign(window, { workspaceAPI: { getEffectiveWorkspace: effective, getRecentWorkspaces: async () => [] } });
    const catalog = { default_model: 'daily', models: [{ alias: 'daily' }] };
    main.mockResolvedValue(catalog);
    const chooseModel = async (alias: string) => {
        await click('#tm-edit-model-trigger');
        await click(`[data-model-alias="${alias}"]`);
        await click('[data-effort-value=""]');
    };
    await click('[data-action=edit]');
    expect(find('#tm-edit-workspace .od-dropdown-value').textContent).toBe(path);
    await click('#tm-edit-workspace');
    await click(`#tm-edit-workspace-options [value="path:${path}"]`);
    await chooseModel('daily');
    await click('#tm-edit-save');
    expect(call).toHaveBeenCalledWith(
        'updateGlobalTodo',
        plan.id,
        expect.objectContaining({ workspace, model: 'daily' })
    );

    events.get('globalTodosUpdated')!([plan]);
    effective.mockResolvedValue('/new');
    await click('[data-action=edit]');
    expect(find('#tm-edit-workspace .od-dropdown-value').textContent).toBe('/new');
    await click('#tm-edit-save');
    expect(call).toHaveBeenLastCalledWith(
        'updateGlobalTodo',
        plan.id,
        expect.objectContaining({ workspace: null, removeModel: true })
    );
    delete (window as any).workspaceAPI;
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
    await settle();
    expect(find('#tm-right').hidden).toBe(true);
    expect(find('#detailtitle').textContent).toBe('Renamed');
    expect(sendNotification).toHaveBeenCalledWith('info', 'Automations', 'Saved', '');
});

test('创建入口逐层返回，手动创建沿用空表单，取消不影响所选计划', async () => {
    await click('#tm-create-btn');
    await click('[data-create=manual]');
    expect(find('#tm-edit-title').value).toBe('');
    await click('#tm-back');
    expect(find('[data-create=manual]')).toBeTruthy();
    window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
    await settle();
    expect(find('#tm-right').hidden).toBe(true);
    expect(find('#detailtitle').textContent).toBe(plan.title);
    expect(call).not.toHaveBeenCalled();
});

test('子界面标题栏换成入口标题并把图标换成返回按钮，内容区仍在同一条滑轨里切换', async () => {
    const trackClass = () => find('.tm-slide-track').getAttribute('class');
    const title = () => find('#tm-panel-title').textContent;
    await click('#tm-create-btn');
    // 选择界面：标题栏是应用图标（时钟）+ 新建自动化任务，没有返回按钮
    const badge = find('#tm-panel-lead .tm-editor-badge');
    expect(badge.querySelector('svg').innerHTML).toContain('cx="12" cy="12" r="8.5"');
    expect(badge.innerHTML).not.toContain('fa-plus');
    expect(find('#tm-panel-lead #tm-back')).toBeNull();
    expect(find('#tm-pane-home [data-create=quick]')).toBeTruthy();
    expect(trackClass()).not.toContain('is-detail');
    expect(find('#tm-right').getAttribute('aria-labelledby')).toBe('tm-panel-title');
    const home = title();
    const homeHint = find('#tm-panel-hint').textContent;
    expect(home).toBeTruthy();
    expect(homeHint).toBeTruthy();

    for (const [choice, screen] of [
        ['quick', '#tm-quick agent-input'],
        ['templates', '.tm-templates'],
        ['manual', '#tm-edit-title']
    ]) {
        await click(`[data-create=${choice}]`);
        expect(trackClass()).toContain('is-detail');
        expect(find(screen)).toBeTruthy();
        // 标题栏跟随入口换成自己的标题，左上角变返回按钮，且不再多一层标题栏
        expect(title()).not.toBe(home);
        expect(title()).toBeTruthy();
        expect(homeHint).not.toBe(find('#tm-panel-hint').textContent);
        expect(find('#tm-panel-lead #tm-back')).toBeTruthy();
        expect(find('#tm-panel-lead .tm-editor-badge')).toBeNull();
        expect(find('.tm-editor-header #tm-back')).toBeTruthy();
        expect(find('#tm-detail-bar')).toBeNull();
        await click('#tm-back');
        expect(trackClass()).not.toContain('is-detail');
        expect(title()).toBe(home);
        expect(find('#tm-panel-hint').textContent).toBe(homeHint);
        expect(find('#tm-panel-lead #tm-back')).toBeNull();
        expect(find(`#tm-pane-home [data-create=${choice}]`)).toBeTruthy();
    }
});

test('切换子界面时按像素高度过渡弹窗，测量高度只临时解除面板约束', async () => {
    await click('#tm-create-btn');
    const home = find('#tm-pane-home');
    const detail = find('#tm-pane-detail');
    // linkedom 不做布局，直接给出面板的自然高度
    Object.defineProperty(home, 'offsetHeight', { configurable: true, get: () => 232 });
    Object.defineProperty(detail, 'offsetHeight', { configurable: true, get: () => 539 });
    await click('[data-create=templates]');
    // 高度必须始终是像素值：auto↔px 不可插值，写 auto 会让过渡被跳过、弹窗高度瞬跳
    expect(find('.tm-slide-viewport').style.height).toBe('539px');
    expect(detail.style.maxHeight).toBe('');
    await click('#tm-back');
    expect(find('.tm-slide-viewport').style.height).toBe('232px');
    expect(home.style.maxHeight).toBe('');
});

test('关闭创建弹窗后滑轨复位，再次打开直接落在选择界面', async () => {
    await click('#tm-create-btn');
    await click('[data-create=quick]');
    expect(find('.tm-slide-track').getAttribute('class')).toContain('is-detail');
    await click('#tm-edit-cancel-top');
    // 关闭先播淡出动画，动画结束才隐藏弹窗
    expect(find('#tm-right').classList.contains('is-visible')).toBe(false);
    await settle();
    expect(find('#tm-right').hidden).toBe(true);
    expect(find('.tm-slide-track').getAttribute('class')).not.toContain('is-detail');
    await click('#tm-create-btn');
    expect(find('.tm-slide-track').getAttribute('class')).not.toContain('is-detail');
    expect(find('#tm-pane-home [data-create=quick]')).toBeTruthy();
});

test.each(['templates', 'quick'])('手动创建加载期间切换到 %s，迟到的表单不覆盖新页面', async (target) => {
    await click('#tm-create-btn');
    const catalog = Promise.withResolvers<object>();
    main.mockReturnValueOnce(catalog.promise);
    await click('[data-create=manual]');
    expect(main).toHaveBeenCalledWith('getChatModelsForUI');
    await click(`[data-create=${target}]`);
    catalog.resolve({ models: [] });
    await tick();
    expect(find('#tm-edit-title')).toBeNull();
    expect(find(target === 'quick' ? '#tm-quick agent-input' : '.tm-templates')).toBeTruthy();
});

test('学习分类套用面试准备提醒，预填并保存工作日每两小时的本地时间规则', async () => {
    await click('#tm-create-btn');
    await click('[data-create=templates]');
    await click('[data-category=study]');
    await click('[data-tpl-id=tpl-interview-prep]');
    const cronExpression = '0 */2 * * 1-5';
    expect(find('#tm-frequency-cron-tab').getAttribute('aria-selected')).toBe('true');
    expect(find('#tm-cron-custom-input').value).toBe(cronExpression);
    await click('#tm-edit-save');
    expect(call.mock.calls.find(([method]) => method === 'addGlobalTodo')?.[5]).toEqual({
        type: 'cron',
        cronExpression,
        timezone: getSystemTimezone()
    });
});

test('按分类筛选模板，预填后返回保留分类和位置，保存才创建计划', async () => {
    await click('#tm-create-btn');
    await click('[data-create=templates]');
    const visible = () => document.querySelectorAll('[data-tpl-id]:not([hidden])').length;
    const total = visible();
    await click('[data-category=work]');
    expect(visible()).toBeLessThan(total);
    expect(find('[data-tpl-id=tpl-agenda]').hidden).toBe(false);
    find('.tm-templates').scrollTop = 88;
    await click('[data-tpl-id=tpl-agenda]');
    expect(find('#tm-edit-content').value).toBeTruthy();
    window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
    expect(find('[data-category=work]').getAttribute('aria-pressed')).toBe('true');
    expect(find('.tm-templates').scrollTop).toBe(88);
    await click('[data-tpl-id=tpl-agenda]');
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

test('一句话创建仅提交时注入技能，首次发送才开内部会话，运行中可重开，完成后关闭清理', async () => {
    const createTask = jest.fn(async () => 'compose');
    const submitMessage = jest.fn(async () => {});
    const removeTask = jest.fn(async () => 'compose');
    Object.assign(window, { taskManagerAPI: { createTask, submitMessage, removeTask } });
    const open = async () => {
        await click('#tm-create-btn');
        await click('[data-create=quick]');
    };
    const close = () => click('#tm-edit-cancel-top');
    await open();
    find('#tm-quick agent-input').setText('discard me');
    await close();
    await open();
    const input = find('#tm-quick agent-input');
    expect(input.textContent).toBe('Summarize my daily agenda at 9 AM');
    input.setText('');
    expect(input.textContent).toBe('');
    expect(input.hasAttribute('placeholder-key')).toBe(false);
    expect(createTask).not.toHaveBeenCalled();
    const detail = { message: '收到客户邮件时提醒我', submissionId: 'first' };
    const respondWith = jest.fn();
    input.dispatchEvent(Object.assign(new window.CustomEvent('submit', { detail }), { respondWith }));
    await close();
    await expect(respondWith.mock.calls[0][0]).resolves.toBe(true);
    expect(createTask).toHaveBeenCalledWith(expect.objectContaining({ internal: true, creationId: 'first' }));
    expect(detail.message).toBe('收到客户邮件时提醒我');
    expect(submitMessage).toHaveBeenCalledWith('compose', {
        ...detail,
        message: '/manage-global-todos ' + detail.message
    });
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
    // 快捷面板内容等淡出动画结束才清理（避免闪空壳），完成后才 removeTask
    await settle();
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

// linkedom 不做布局。每个组头和任务占一行，测量值随真实 DOM 顺序和滚动位置变化。
function longList(rowHeight = 40, viewportHeight = 180) {
    const todos = Array.from({ length: 30 }, (_, i) => ({ ...plan, id: 'item' + i }));
    events.get('globalTodosUpdated')!([plan, ...todos]);
    const nav = find('.tasklist .scroll');
    nav.scrollTop = 415;
    jest.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const rows = Array.from(nav.querySelectorAll('[data-group], .taskentry'));
        const top = this === nav ? 0 : rows.indexOf(this) * rowHeight - nav.scrollTop;
        const size = this === nav ? viewportHeight : rowHeight;
        return { top, bottom: top + size, left: 0, width: 200, height: size } as DOMRect;
    });
    // item8 在顶部仅露出一部分，item9 是紧随其后的完整行。
    const rowTop = () => find('[data-id=item9]').getBoundingClientRect().top;
    return { todos, nav, rowTop };
}

test('新建期间列表上方插入超过一屏的任务，取消后保持阅读位置、选中和入口焦点', async () => {
    const { todos, rowTop } = longList();
    await click('[data-id=item12]');
    const before = rowTop();
    await click('#tm-create-btn');
    const added = Array.from({ length: 8 }, (_, i) => ({ ...plan, id: 'added' + i }));
    events.get('globalTodosUpdated')!([...added, plan, ...todos]);
    const focus = jest.spyOn(window.HTMLElement.prototype, 'focus');
    window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
    expect(rowTop()).toBe(before);
    expect(focus.mock.contexts.at(-1)).toBe(find('#tm-create-btn'));
    expect(find('.taskentry[aria-current]').dataset.id).toBe('item12');
    expect(find('#chosen-task').getAttribute('value')).toBe('item12');
});

test('广播将首个可见任务移到另一组时，不跟随它滚动', () => {
    const { todos, rowTop } = longList();
    const before = rowTop();
    todos[8] = { ...todos[8], enabled: false };
    events.get('globalTodosUpdated')!([plan, ...todos]);
    expect(rowTop()).toBe(before);
});

test('滚动容器截断小数时，连续启停不会逐次偏移一像素', () => {
    const { todos, nav } = longList(40.5);
    const before = nav.scrollTop;
    let scroll = before;
    Object.defineProperty(nav, 'scrollTop', {
        get: () => scroll,
        set: (value: number) => {
            scroll = Math.trunc(value);
        }
    });
    for (const enabled of [false, true]) {
        events.get('globalTodosUpdated')!([{ ...plan, enabled }, ...todos]);
    }
    expect(nav.scrollTop).toBe(before);
});

test('停用请求完成后保持请求期间滚动到的位置和所选任务', async () => {
    const { todos, nav, rowTop } = longList();
    const target = nav.scrollTop;
    nav.scrollTop = 0;
    const pending = Promise.withResolvers<void>();
    call.mockReturnValueOnce(pending.promise);
    const updated = [{ ...plan, enabled: false }, ...todos];
    main.mockResolvedValueOnce({ todos: updated, memory: true });
    await click('[role=switch]');
    nav.scrollTop = target;
    const before = rowTop();
    events.get('globalTodosUpdated')!(updated);
    pending.resolve();
    await tick();
    expect(rowTop()).toBe(before);
    expect(find('.taskentry[aria-current]').dataset.id).toBe(plan.id);
});

test.each([false, true])('停用期间切换任务，迟到的广播保留唯一参照行和焦点，目标组折叠=%s', async (collapsed) => {
    const { todos, nav, rowTop } = longList(50, 100);
    todos[29] = { ...todos[29], enabled: false };
    events.get('globalTodosUpdated')!([plan, ...todos]);
    if (collapsed) await click('[data-group=disabled]');
    nav.scrollTop = 500; // 仅 item8 和 item9 可见。
    await click('[data-id=item8]');
    const pending = Promise.withResolvers<void>();
    call.mockReturnValueOnce(pending.promise);
    await click('[role=switch]');
    await click('[data-id=item9]');
    const before = rowTop();
    const focus = jest.spyOn(window.HTMLElement.prototype, 'focus');
    Object.defineProperty(document, 'activeElement', { value: find('[data-id=item9]'), configurable: true });
    try {
        todos[8] = { ...todos[8], enabled: false };
        events.get('globalTodosUpdated')!([plan, ...todos]);
        pending.resolve();
        await tick();
        expect(rowTop()).toBe(before);
        expect(find('.taskentry[aria-current]').dataset.id).toBe('item9');
        expect(find('[data-group=disabled]').getAttribute('aria-expanded')).toBe(String(!collapsed));
        expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
        expect(focus.mock.contexts.at(-1)).toBe(find('[data-id=item9]'));
    } finally {
        Reflect.deleteProperty(document, 'activeElement');
    }
});

test.each([true, false])('删除结果返回后才按勾选状态处理历史，删除关联执行=%s', async (checked) => {
    const records = [runs[2]];
    await history(records);
    const pending = Promise.withResolvers<object>();
    confirmCascade.mockResolvedValueOnce({ confirmed: true, checked });
    main.mockResolvedValueOnce({ targets: records }).mockReturnValueOnce(pending.promise);
    await click('.drop-task');
    expect(main).toHaveBeenCalledWith('deleteScheduledAutomation', plan.id, checked ? records : []);
    events.get('globalTodosUpdated')!([other]);
    await updateRuns(records);
    expect(find('.taskentry[aria-current]').dataset.id).toBe(plan.id);
    expect(find('[data-id=legacy-automations]')).toBeNull();
    pending.resolve({ deleted: checked ? ['r2'] : [] });
    await tick();
    if (checked) expect(find('[data-id=legacy-automations]')).toBeNull();
    else {
        await click('[data-id=legacy-automations]');
        expect(find('[data-run=r2]')).toBeTruthy();
    }
});

test('删除屏外任务后保持长列表的阅读位置并恢复键盘焦点', async () => {
    const { rowTop } = longList();
    const before = rowTop();
    const focus = jest.spyOn(window.HTMLElement.prototype, 'focus');
    main.mockResolvedValueOnce({ targets: [] }).mockResolvedValueOnce({ deleted: [] });
    await click('.drop-task');
    expect(rowTop()).toBe(before);
    expect(focus.mock.contexts.at(-1)).toBe(find('#tm-task-switch'));
});

test('删除取消或失败保留原任务，切换任务后迟到的删除结果不抢回选中', async () => {
    confirmRule.mockResolvedValueOnce(false);
    main.mockResolvedValueOnce({ targets: [] });
    await click('.drop-task');
    expect(find('.taskentry[aria-current]').dataset.id).toBe(plan.id);
    main.mockResolvedValueOnce({ targets: [] }).mockRejectedValueOnce(new Error('offline'));
    await click('.drop-task');
    expect(find('.taskentry[aria-current]').dataset.id).toBe(plan.id);
    const pending = Promise.withResolvers<object>();
    main.mockResolvedValueOnce({ targets: [] }).mockReturnValueOnce(pending.promise);
    await click('.drop-task');
    await click('[data-id=memory-review]');
    pending.resolve({ deleted: [] });
    await tick();
    expect(find('.taskentry[aria-current]').dataset.id).toBe('memory-review');
});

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
        expect(document.querySelectorAll('#chosen-task-options .od-dropdown-option')).toHaveLength(4);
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
    // 筛选下拉是自绘 od-dropdown：原生 select 的展开菜单由系统绘制（Windows 蓝条选中、
    // 行高不受样式控制），各平台观感差异很大
    expect(find('#filter-status').tagName).toBe('BUTTON');
    expect(find('#filter-period').tagName).toBe('BUTTON');
    expect(document.querySelector('.filters select')).toBeNull();
    expect(document.querySelectorAll('#filter-status-options .od-dropdown-option')).toHaveLength(6);
    expect(document.querySelectorAll('#filter-period-options .od-dropdown-option')).toHaveLength(5);
    check('#filter-unread');
    expect(find('.history .empty h2').textContent).toBe('No matching runs');
    await click('.history .empty [data-action=reset]');
    expect(find('#run-r3')).toBeTruthy();
});
test('批量操作工具栏在标题行下方弹出，不替换执行历史标题', async () => {
    await history([runs[0], runs[1], runs[3]]);
    const headBefore = find('.history-head h2').textContent;
    expect(headBefore.trim()).not.toBe('');
    expect(find('.select-mode')).toBeNull();

    await click('#batch-start');
    // 标题与标题行按钮都保留，批量工具栏作为 .tools 的下一行子项（与筛选条同位置）
    expect(find('.history-head h2').textContent).toBe(headBefore);
    expect(find('.select-mode')).not.toBeNull();
    expect(find('.select-mode').parentElement).toBe(find('.tools'));
    expect(find('.select-mode').previousElementSibling).toBe(find('.history-head .histactions'));
    expect(find('#batch-start').getAttribute('aria-expanded')).toBe('true');

    await click('[data-action=done]');
    expect(find('.select-mode')).toBeNull();
    expect(find('#batch-start').getAttribute('aria-expanded')).toBe('false');
    expect(find('.history-head h2').textContent).toBe(headBefore);
});

test('筛选与批量互斥切换，同一按钮再次点击取消当前状态', async () => {
    await history([runs[0], runs[1], runs[3]]);

    // 普通态：筛选开关独立开关
    await click('#filter-toggle');
    expect(document.querySelector('#filter-status')).not.toBeNull();
    await click('#filter-toggle');
    expect(document.querySelector('#filter-status')).toBeNull();

    // 批量态点筛选：退出批量并切到筛选
    await click('#batch-start');
    expect(find('.select-mode')).not.toBeNull();
    await click('#filter-toggle');
    expect(find('.select-mode')).toBeNull();
    expect(document.querySelector('#filter-status')).not.toBeNull();

    // 筛选态点批量：退出筛选并切到批量
    await click('#batch-start');
    expect(document.querySelector('#filter-status')).toBeNull();
    expect(find('.select-mode')).not.toBeNull();

    // 批量态再点批量：取消批量，回到普通态（标题行仍在）
    await click('#batch-start');
    expect(find('.select-mode')).toBeNull();
    expect(document.querySelector('#filter-status')).toBeNull();
    expect(find('.history-head h2')).not.toBeNull();
});

test('组内切换排序保留选中、折叠状态和窄窗选项，事件显示描述', async () => {
    const paused = { ...plan, id: 'paused', enabled: false };
    events.get('globalTodosUpdated')!([plan, paused, { ...other, created_at: '2026-02-01' }]);
    expect(find('.taskentry').dataset.id).toBe('other');
    expect(find('.entry-info').textContent).toBe('Calendar synced');
    const sortTrigger = find('#tm-plan-sort');
    expect(sortTrigger.tagName).toBe('BUTTON');
    expect(sortTrigger.getAttribute('role')).toBe('combobox');
    expect(sortTrigger.getAttribute('value')).toBe('created');
    expect(sortTrigger.getAttribute('aria-label')).toBe('Sort by · Date created');
    await click('[data-group=disabled]');
    await updateRuns([runs[2]]);
    expect(find('.taskentry').dataset.id).toBe('other');
    await click('#tm-plan-sort');
    const panel = find('#tm-plan-sort-options');
    expect(find('#tm-plan-sort').getAttribute('aria-expanded')).toBe('true');
    expect(panel.hidden).toBe(false);
    const optionLabels = Array.from(panel.querySelectorAll('.od-dropdown-option-label')).map(
        (el: Element) => el.textContent
    );
    expect(optionLabels).toEqual(['Date created', 'Last run']);
    await click('#tm-plan-sort-options .od-dropdown-option[value=recent]');
    expect(find('#tm-plan-sort-options').hidden).toBe(true);
    expect(find('#tm-plan-sort').getAttribute('value')).toBe('recent');
    expect(find('#tm-plan-sort').title).toBe('Sort by · Last run');
    expect(find('#tm-plan-sort').getAttribute('aria-label')).toBe('Sort by · Last run');
    expect(find('.taskentry').dataset.id).toBe(plan.id);
    expect(find('.taskentry[aria-current]').dataset.id).toBe(plan.id);
    expect(find('[data-group=disabled]').getAttribute('aria-expanded')).toBe('false');
    expect(find('#chosen-task-options .od-dropdown-option[value=paused]')).toBeTruthy();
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
test('主从布局：左栏栏头承载标题、排序与新建，与详情头共享等高与拖拽避让规则且副标题不再常驻', async () => {
    expect(find('.center > header')).toBeNull();
    expect(document.querySelector('.centersub')).toBeNull();
    expect(document.querySelector('#plan-sort')).toBeNull();
    const listbar = find('.listbar');
    expect(listbar).toBeTruthy();
    expect(listbar.parentElement).toBe(find('.tasklist'));
    expect(listbar.querySelector('select')).toBeNull();
    const heading = find('h1.centerbar');
    expect(heading.textContent).toBe('Automation');
    expect(heading.closest('.listbar')).toBe(listbar);
    expect(heading.title).toBe('Run tasks on a schedule, and keep every run here for review.');
    const button = find('#tm-create-btn');
    expect(button.parentElement).toBe(find('.listbar-actions'));
    expect(button.previousElementSibling).toBe(find('.plan-sort-slot'));
    expect(button.closest('.planbar')).toBeNull();
    expect(button.querySelector('svg')).toBeTruthy();
    expect(button.querySelector('span').textContent).toBe('New');
    expect(button.title).toBe('New Task');
    expect(button.getAttribute('aria-label')).toBe('New Task');
    // 左栏栏头标题与右侧任务详情标题共用同一字号规则，不允许左栏小于右栏
    const titleFontRule = CENTER_CSS.match(/\.centerbar,\s*\.detailhead h2\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(titleFontRule).toMatch(/font-size:\s*var\(--fs-xl\)/);
    // 列表项内部保留上下留白，相邻条目浮层之间保留垂直间距，避免选中/hover 色块贴边
    const pyClass = find('.taskentry').className.match(/\bpy-(\S+)/)?.[1] ?? '';
    expect(pyClass).not.toBe('1');
    expect(pyClass).toBeTruthy();
    // 左栏列表项主标题与右侧执行记录标题（.recordbtn 默认 --fs-base）使用同一字号阶梯 --fs-base
    expect(find('.taskentry strong').classList.contains('fs-base')).toBe(true);
    expect(CENTER_CSS).toMatch(/\.taskentry\s*\+\s*\.taskentry\s*\{[^}]*margin-top:/);
    // 左右栏头共用同一组顶部拖拽避让与等高规则（避免只改一边导致错位或与窗口按钮重叠），数值取自源码规则
    const sharedRule = CENTER_CSS.match(/\.listbar,\s*\.detailhead\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(sharedRule).toContain('var(--od-titlebar-height');
    expect(sharedRule).toMatch(/padding-top:\s*(?:calc\(\s*)?var\(--od-titlebar-height/);
    expect(sharedRule).toMatch(/min-height:\s*calc\(/);
    // 窄屏下详情头不贴窗口顶才重置拖拽留白：断点必须查询 .tm-center（与横向/纵向堆叠同源），
    // 不能查询更窄的 .mainpane，否则左右分栏未堆叠时右侧栏头提前去掉顶部避让撞进拖拽层。
    // container-type 与 container-name 必须成对：只写 name 时该元素不是容器，命名查询静默失效。
    // 规则写在 @scope (.tm-center) 内：普通选择器不匹配作用域根，必须用 :scope 指向 .tm-center 自身。
    expect(CENTER_CSS).toMatch(/:scope\s*\{[^}]*container-type:\s*inline-size;[^}]*container-name:\s*tm-center/);
    const narrowDetailRule =
        CENTER_CSS.match(/@container tm-center \(max-width: 691px\)\s*\{\s*\.detailhead\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(narrowDetailRule).toMatch(/padding-top:/);
    expect(CENTER_CSS).not.toMatch(
        /\.planbar:not\(\[data-empty\]\)\s*\{\s*display:\s*flex;\s*\}\s*\/\*[^}]*\.detailhead/
    );
    // 排序下拉只在触发器显示图标，弹层选项不重复渲染相同图标
    expect(CENTER_CSS).toMatch(/\.plan-sort-select \.od-dropdown-panel \.od-dropdown-leading\s*\{[^}]*display:\s*none/);
    // 紧凑输入框：只压缩 visibility:hidden 的空态队列占位；运行中可见提示不压高度
    expect(CENTER_CSS).toMatch(
        /\.automation-conversation agent-input\[compact\] #agent-input-queue-hint\[style\*='visibility: hidden'\]\s*\{[^}]*margin:\s*0\s*!important/
    );
    expect(CENTER_CSS).not.toMatch(/agent-input\[compact\] #agent-input-queue-hint\s*\{/);
    expect(CENTER_CSS).toMatch(
        /\.automation-conversation agent-input\[compact\] #agent-input-textarea::placeholder\s*\{\s*font-size:\s*0;/
    );
    // 进入/返回动画需提供减少动态效果降级
    const reducedMotion = CENTER_CSS.slice(CENTER_CSS.lastIndexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reducedMotion).toContain('tm-enter-reader');
    expect(reducedMotion).toContain('tm-back-history');
});

test('栏头宽度不足时优先收起排序入口，标题放得下时排序保持可见', async () => {
    // jsdom 没有布局：直接给标题写入实测结果（scrollWidth 为完整文本宽，clientWidth 为可用宽）
    const bar = find('.listbar');
    const heading = find('h1.centerbar');
    const measure = (scrollWidth: number, clientWidth: number) => {
        Object.defineProperty(heading, 'scrollWidth', { value: scrollWidth, configurable: true });
        Object.defineProperty(heading, 'clientWidth', { value: clientWidth, configurable: true });
    };
    const rerender = async () => {
        events.get('globalTodosUpdated')!([plan, other]);
        await tick();
    };
    // 标题完整显示时不收起排序（反例对照）
    expect(bar.classList.contains('listbar-compact')).toBe(false);
    measure(120, 80);
    await rerender();
    expect(bar.classList.contains('listbar-compact')).toBe(true);
    // 栏头变宽后重新实测，标题完整显示时排序入口回到栏头
    measure(120, 160);
    await rerender();
    expect(bar.classList.contains('listbar-compact')).toBe(false);
    // 判定不残留：宽度再次不足时仍然收起
    measure(120, 80);
    await rerender();
    expect(bar.classList.contains('listbar-compact')).toBe(true);
});

test('进入执行详情与返回列表播放过渡动画，结束后清理且普通刷新不重播', async () => {
    // 传入副本避免标读时修改模块级共享 runs 的 unread 字段、污染后续用例计数
    await history(runs.map((r) => ({ ...r })));
    await click('.recordbtn');
    const reader = find('.reader');
    expect(reader.classList.contains('tm-enter-reader')).toBe(true);
    // 底部留白类存在，输入框不会贴死窗口底边
    expect(reader.classList.contains('pb-4')).toBe(true);
    // 动画结束移除 class，避免 transform 残留影响内部弹层
    reader.dispatchEvent(new window.Event('animationend'));
    expect(reader.classList.contains('tm-enter-reader')).toBe(false);

    // 普通任务广播刷新不重播动画，也不重建对话
    events.get('globalTodosUpdated')!([plan, other]);
    await tick();
    expect(find('.reader')).toBe(reader);
    expect(reader.classList.contains('tm-enter-reader')).toBe(false);

    // 翻到下一条也播进入过渡
    await click('[data-action=next]');
    expect(find('.reader').classList.contains('tm-enter-reader')).toBe(true);

    // 返回执行历史列表播返回过渡
    await click('#return-to-results');
    const historySection = find('.history-region .history');
    expect(historySection).toBeTruthy();
    expect(historySection.classList.contains('tm-back-history')).toBe(true);
    expect(document.querySelectorAll('.tasklist .tm-enter-reader, .listbar.tm-back-history').length).toBe(0);
});

test('排序下拉使用设置界面同款自定义组件，任务广播刷新不重建栏头按钮或打断展开面板', async () => {
    const createBefore = find('#tm-create-btn');
    const sortBefore = find('#tm-plan-sort');
    const panelBefore = find('#tm-plan-sort-options');
    expect(sortBefore.closest('.plan-sort-select')).toBeTruthy();
    expect(sortBefore.querySelector('.od-dropdown-value')).toBeTruthy();
    expect(find('.listbar-count').textContent).toBe('3');
    await click('#tm-plan-sort');
    expect(find('#tm-plan-sort').getAttribute('aria-expanded')).toBe('true');
    events.get('globalTodosUpdated')!([plan, { ...other, title: 'Other renamed' }]);
    await tick();
    expect(find('#tm-create-btn')).toBe(createBefore);
    expect(find('#tm-plan-sort')).toBe(sortBefore);
    expect(find('#tm-plan-sort-options')).toBe(panelBefore);
    expect(find('#tm-plan-sort').getAttribute('aria-expanded')).toBe('true');
    expect(find('#tm-plan-sort-options').hidden).toBe(false);
    // 未选中态任务仍保留在窄窗切换下拉中
    expect(find('#chosen-task-options .od-dropdown-option[value=other]')).toBeTruthy();
});

test('新建按钮文案跟随语言', async () => {
    document.body.replaceChildren();
    window.settingAPI.loadSettingObject = async () => ({ locale: 'zh-CN' });
    document.body.append(document.createElement('todomgr-entry-widget'));
    await tick();
    const button = find('#tm-create-btn');
    expect(button.querySelector('span').textContent).toBe('新建');
    expect(button.title).toBe('新建自动化任务');
    expect(button.getAttribute('aria-label')).toBe('新建自动化任务');
});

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
    find('.history-scroll').scrollTop = 132;
    await click('.recordbtn');
    // 打开执行记录只在下方「执行历史」区域内展示详情，上方栏头与任务配置保持原位
    expect(find('.detailhead')).toBeTruthy();
    expect(find('.configarea')).toBeTruthy();
    expect(!!find('.config')).toBe(!folded);
    const region = find('.history-region');
    expect(region).toBeTruthy();
    expect(find('.reader').parentElement).toBe(region);
    expect(region.contains(find('.detailhead'))).toBe(false);
    expect(region.contains(find('.configarea'))).toBe(false);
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
    expect(find('.history-scroll').scrollTop).toBe(132);
});

test('按筛选后的列表顺序翻页，显示本条触发时间，返回时保留筛选', async () => {
    const first = new Date(2026, 11, 17, 8, 15);
    const second = new Date(2026, 11, 17, 9, 30);
    await history([
        { ...runs[2], unread: true, triggeredAt: +first, finishedAt: +first + 2 * 3600000 },
        { ...runs[3], unread: false, triggeredAt: +second, finishedAt: +second + 60000 },
        { ...runs[4], unread: true, triggeredAt: +second, finishedAt: +second + 30000 }
    ]);
    await click('#filter-toggle');
    check('#filter-unread');
    const title = find('.tools h2').firstChild.textContent.trim();
    await click('.recordbtn');
    expect(find('#return-to-results').textContent).toBe(title);
    expect(find('.turnbar time').getAttribute('datetime')).toBe(first.toISOString());
    await click('[data-action=next]');
    expect(find('.reader').dataset.currentRun).toBe('r4');
    expect(find('.turnbar time').getAttribute('datetime')).toBe(second.toISOString());
    expect(find('[data-action=next]').disabled).toBe(true);
    await click('#return-to-results');
    expect(find('#filter-unread').hasAttribute('checked')).toBe(true);
    expect(find('.recordbtn')).toBeNull();
});

test.each(['删除计划', '移除触发器'])('阅读时%s，选中未分类任务并按原筛选翻页、返回', async (action) => {
    await history([{ ...runs[2], taskId: 'chat' }, runs[1], { ...runs[4] }, runs[0]]);
    await click('#filter-toggle');
    await click('#filter-status');
    await click('#filter-status-options .od-dropdown-option[value=succeeded]');
    find('.history-scroll').scrollTop = 132;
    await click('#run-r2');
    const view = find('task-view');
    const todos = action === '删除计划' ? [other] : [other, { ...plan, trigger: undefined }];
    events.get('globalTodosUpdated')!(todos);
    expect(find('.taskentry[aria-current]').dataset.id).toBe('legacy-automations');
    expect(find('#chosen-task').getAttribute('value')).toBe('legacy-automations');
    expect(view.isConnected).toBe(true);
    await click('[data-action=next]');
    expect(find('.reader').dataset.currentRun).toBe('r4');
    expect(find('[data-action=next]').disabled).toBe(true);
    expect(main).toHaveBeenCalledWith('setScheduledRead', [{ id: 'r4', automationId: plan.id }], true);
    await click('#return-to-results');
    expect(find('.record.anchored .recordbtn').dataset.run).toBe('r4');
    expect(find('#run-r1')).toBeNull();
    expect(find('.history-scroll').scrollTop).not.toBe(132);
});

test('已归档只有一个入口，同名归档、早期执行和已移除触发器的记录按列表顺序汇总', async () => {
    const early = { ...runs[0], automationId: 'legacy-automations', id: 'old' };
    const former = { ...runs[3], automationId: other.id };
    await history([{ ...runs[0] }, runs[1], early, former]);
    events.get('globalTodosUpdated')!([plan, { id: other.id, title: 'Former' }]);
    expect(find('.result-count').textContent).toBe('(1)');
    expect(
        find('[data-id=deleted], [data-id=other], #chosen-task-options .od-dropdown-option[value=deleted]')
    ).toBeNull();
    expect(find('#group-archive').textContent.trim()).toMatch(/^Archived\s*1$/);
    expect(find('[data-id=legacy-automations] strong').textContent).toBe('Uncategorized tasks');
    expect(find('[data-id=legacy-automations] .entry-info').textContent).toBe('No longer runs automatically');
    await click('[data-id=legacy-automations]');
    expect(find('#chosen-task').getAttribute('value')).toBe('legacy-automations');
    expect(find('.taskentry[aria-current] .unread-num').textContent).toMatch(/\b2\b/);
    expect(find('.configarea, .task-actions, [data-action=start]')).toBeNull();
    expect(Array.from(document.querySelectorAll<HTMLElement>('.recordbtn'), (el) => el.dataset.run)).toEqual([
        'r0',
        'old',
        'r3'
    ]);
    await click('.recordbtn');
    expect(main).toHaveBeenCalledWith('setScheduledRead', [{ id: 'r0', automationId: 'deleted' }], true);
    await click('[data-action=next]');
    expect(find('.reader').dataset.currentRun).toBe('old');
    await click('[data-action=back]');
    expect(find('.record.anchored .recordbtn').dataset.run).toBe('old');
    await click('#batch-start');
    check('#batch-select');
    const targets = [runs[0], early, former].map(({ id, automationId }) => ({ id, automationId }));
    main.mockResolvedValueOnce({ targets });
    confirmRule.mockResolvedValueOnce(false);
    await click('[data-action=remove]');
    expect(main).toHaveBeenCalledWith('prepareScheduledRunDeletion', targets);
    await updateRuns([runs[1]]);
    expect(find('.select-mode, #group-archive, [data-id=legacy-automations]')).toBeNull();
    expect(find('.taskentry[aria-current]').dataset.id).toBe('daily');
});

test('缺少计划名称的旧记录集中到未分类任务，通知定位后仍按原始归属标读', async () => {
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
    await click('.recordbtn');
    expect(find('[data-action=prev], [data-action=next]')).toBeNull();
    await click('[data-action=back]');
    await updateRuns([]);
    expect(find('.empty')).toBeTruthy();
    expect(find('.recordbtn')).toBeNull();
    await click('#tm-create-btn');
    expect(find('[data-create=manual]')).toBeTruthy();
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
    expect(find('.taskentry[aria-current]').dataset.id).toBe('legacy-automations');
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

test('阅读执行记录时上方配置折叠、全文、启停与外部更新都能生效，且不重建对话区', async () => {
    await history(runs.map((r) => ({ ...r })));
    await click('.recordbtn');
    const reader = find('.reader');
    expect(reader).toBeTruthy();
    expect(find('.config')).toBeTruthy();

    // 配置折叠在阅读态立即生效
    await click('.configtoggle');
    expect(find('.config')).toBeNull();
    expect(find('.configtoggle').getAttribute('aria-expanded')).toBe('false');
    expect(find('.reader')).toBe(reader);

    await click('.configtoggle');
    expect(find('.config')).toBeTruthy();
    expect(find('.configtoggle').getAttribute('aria-expanded')).toBe('true');
    expect(find('.reader')).toBe(reader);

    // 触发「全文」预览测量（linkedom 下 scrollHeight 为 undefined，updatePreview 会解除 hidden）
    events.get('globalTodosUpdated')!([{ ...plan }, other]);
    await tick();
    expect(find('[data-action=more]').hidden).toBe(false);
    const fullLabel = find('[data-action=more]').textContent;
    await click('[data-action=more]');
    expect(find('[data-action=more]').textContent).not.toBe(fullLabel);
    expect(find('.reader')).toBe(reader);

    // 启停开关在广播更新 globalTodos 后同步刷新 aria-checked 与文案
    call.mockImplementationOnce(() => {
        events.get('globalTodosUpdated')!([{ ...plan, enabled: false }, other]);
        return Promise.resolve();
    });
    await click('#tm-task-switch');
    expect(call).toHaveBeenCalledWith('updateGlobalTodo', plan.id, { enabled: false });
    expect(find('#tm-task-switch').getAttribute('aria-checked')).toBe('false');
    expect(find('#tm-task-switch').textContent).toContain('Disabled');
    expect(find('.reader')).toBe(reader);

    // 外部标题更新与语言变化也应刷新上方保留区
    events.get('globalTodosUpdated')!([{ ...plan, enabled: false, title: 'Renamed during reading' }, other]);
    await tick();
    expect(find('#detailtitle').textContent).toBe('Renamed during reading');
    expect(find('.reader')).toBe(reader);
});

test('手动创建/编辑弹窗 viewport 允许在模态高度内收缩，给内部滚动区让位', async () => {
    await click('#tm-create-btn');
    const injectedCss = document.getElementById('tm-custom-css')?.textContent ?? '';
    const viewportRule = injectedCss.match(/\.tm-slide-viewport\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(viewportRule).toContain('min-height: 0');
    expect(viewportRule).toMatch(/flex-shrink:\s*1|flex:\s*0\s+1/);
    const header = find('.tm-editor-header');
    expect(header.className.split(/\s+/)).toContain('shrink-0');
});

test('一句话创建关闭淡出期间保留内容不闪空壳，淡出结束后才清理并隐藏 quick 面板', async () => {
    await click('#tm-create-btn');
    await click('[data-create=quick]');
    const quick = find('#tm-quick');
    expect(quick.hidden).toBe(false);

    await click('#tm-edit-cancel-top');
    // 淡出尚未结束（settle 为 200ms）：quick 内容不能提前被隐藏清空
    expect(find('#tm-right').classList.contains('is-visible')).toBe(false);
    expect(quick.hidden).toBe(false);

    await settle();
    expect(find('#tm-right').hidden).toBe(true);
    expect(quick.hidden).toBe(true);
});

test('从一句话创建直接返回选择页后进入手动表单，quick 面板不残留叠在表单上方', async () => {
    await click('#tm-create-btn');
    await click('[data-create=quick]');
    expect(find('#tm-quick').hidden).toBe(false);

    await click('#tm-back');
    await click('[data-create=manual]');
    expect(find('#tm-quick').hidden).toBe(true);
    expect(find('#tm-edit-title')).toBeTruthy();
});

test('阅读未分类执行期间出现可用计划时栏头切到该计划并保留执行记录', async () => {
    const run = { ...runs[2], taskId: 'task-r2' };
    main.mockResolvedValueOnce({ todos: [], runs: [run], archivedTitles: initial.archivedTitles });
    await show(undefined, 'task-r2');
    // 无任何计划时 runs 汇总到「未分类任务」兜底源
    expect(find('#detailtitle').textContent).toBe('Uncategorized tasks');
    expect(find('.reader').dataset.currentRun).toBe('r2');
    const view = find('task-view');

    events.get('globalTodosUpdated')!([plan]);
    await tick();
    expect(find('#detailtitle').textContent).toBe(plan.title);
    expect(find('.reader').dataset.currentRun).toBe('r2');
    expect(find('task-view')).toBe(view);
});

test('阅读计划执行期间删光所有计划时栏头切回未分类任务并保留执行记录', async () => {
    await history([{ ...runs[2], taskId: 'task-r2' }]);
    await click('.recordbtn');
    expect(find('#detailtitle').textContent).toBe(plan.title);
    expect(find('task-view')).toBeTruthy();

    events.get('globalTodosUpdated')!([]);
    await tick();
    expect(find('#detailtitle').textContent).toBe('Uncategorized tasks');
    expect(find('.reader').dataset.currentRun).toBe('r2');
    expect(find('task-view')).toBeTruthy();
});
