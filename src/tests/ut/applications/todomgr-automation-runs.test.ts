import { jest } from '@jest/globals';
import { promises as fs } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AssistantMessage, ToolCall, ToolCallMessagePart, UserMessage } from '../../../main/aikernel/messages.js';
import { GlobalState } from '../../../main/aikernel/states/global.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { deserializeTaskFromIndex } from '../../../main/aikernel/task/serializer.js';
import { TodoMgrApplication } from '../../../main/applications/todomgr/app.js';
import { t } from '../../../main/applications/todomgr/locale/index.js';
import { AutomationRuns, type Run } from '../../../main/applications/todomgr/automation-runs.js';
import { ApplicationRegistry } from '../../../main/applications/registry.js';
import { submitGuiTaskMessage } from '../../../main/applications/task-gui/operations.js';
import { automationAnswerBody, extractRunResult } from '../../../common/automation.js';
import { FileLock } from '../../../main/utils/file-lock.js';
import { getTaskDirectory, setCustomOpendeskDirectory } from '../../../main/utils/setting.js';

let directory: string, file: string, store: AutomationRuns, app: TodoMgrApplication, manager: TaskManagerState;
const readRuns = async () => (await store.readHistory()).runs;
const occurrence = (triggerId: string, triggeredAt = 1) => ({ automationId: 'daily', triggerId, triggeredAt });
function seed(...items: Partial<Run>[]) {
    const runs = items.map((run) => ({ ...occurrence(run.id!), status: 'succeeded', ...run }));
    return writeFile(file, JSON.stringify({ updatedAt: 1, runs }));
}
function task(taskId: string, internal = false) {
    const item = new TaskState(manager);
    item.task_id = taskId;
    item.origin = { type: 'automation' };
    item.internal = internal;
    item.task_status = 'stopped';
    item.finished_at = new Date();
    item.finished_successfully = true;
    manager.tasks.push(item);
    return item;
}
function childOf(parentId: string, id: string) {
    return Object.assign(task(id), { parent_id: parentId, origin: undefined });
}
function legacyMemory(id: string) {
    return Object.assign(task(id, true), { origin: undefined, task_name: '[记忆更新] 长期记忆' });
}
beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'opendesk-runs-'));
    setCustomOpendeskDirectory(directory);
    await mkdir(getTaskDirectory(), { recursive: true });
    file = join(directory, 'automation_runs.json');
    store = new AutomationRuns(file);
    app = new TodoMgrApplication();
    const state = new GlobalState();
    manager = state.taskManagerState;
    jest.spyOn(GlobalState, 'getInstance').mockReturnValue(state);
    jest.spyOn(ApplicationRegistry, 'getApplication').mockImplementation((id) => (id === 'todomgr' ? app : undefined));
    jest.spyOn(app, 'getDataDirectory').mockReturnValue(directory);
    jest.spyOn(app, 'sendEventToSubscribers').mockImplementation(() => {});
    const todo = { id: 'daily', title: 'Digest', displayPolicy: 'changes', trigger: { type: 'event' } };
    jest.spyOn(app, 'callWorker').mockImplementation(async (method) => ({
        status: 'ok',
        data: method === 'deleteGlobalTodo' ? todo : [todo, { id: 'plain', title: 'Plain', content: 'Private' }]
    }));
});
afterEach(async () => {
    await manager.flushAllPendingSaves();
    jest.restoreAllMocks();
    setCustomOpendeskDirectory(undefined);
    await rm(directory, { recursive: true, force: true });
});

test('触发键按计划去重，旧回调不能覆盖重新登记的执行', async () => {
    const reserve = () => store.reserve(occurrence('key'));
    const other = new AutomationRuns(file).reserve({ ...occurrence('key'), automationId: 'other' });
    const [a, b, independent] = await Promise.all([reserve(), reserve(), other]);
    expect(independent?.automationId).toBe('other');
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(await readRuns()).toHaveLength(2);
    const old = (a ?? b)!;
    await seed();
    const fresh = (await reserve())!;
    await expect(store.start(old.id, 'old')).rejects.toThrow();
    await store.start(fresh.id, 'new');
    await store.finish(old.id, { status: 'interrupted', finishedAt: 3 });
    expect(await readRuns()).toMatchObject([{ id: fresh.id, taskId: 'new', status: 'running' }]);
    await store.finish(fresh.id, { status: 'succeeded', finishedAt: 4 });
    await store.finish(fresh.id, { status: 'failed', finishedAt: 5 });
    expect((await readRuns())[0].status).toBe('succeeded');
});

test('退出进程留下的预留可重领，已失败的无对话记录不能被同键覆盖', async () => {
    await seed({ id: 'lost', status: 'reserved' });
    const run = (await store.reserve(occurrence('lost')))!;
    expect((await app.prepareScheduledRunDeletion('daily')).blocked).toBe(1);
    await store.finish(run.id, { status: 'failed', finishedAt: 3 });
    expect(await store.reserve(occurrence('lost'))).toBeUndefined();
    expect((await app.getScheduledDefinitions()).runs[0].status).toBe('failed');
    jest.spyOn(manager.taskView, 'isAvailable', 'get').mockReturnValue(false);
    const { targets } = await app.prepareScheduledRunDeletion('daily');
    expect((await app.deleteScheduledRuns(targets)).deleted).toEqual([run.id]);
});

test('重启后恢复首轮摘要，同轮引导和附件不影响恢复，静默期仍可见', async () => {
    task('a');
    const successful = task('b');
    successful.finished_at = new Date('2026-12-01T10:00:00Z');
    const steer = new UserMessage('补充');
    steer.metadata = { origin: { source: 'user', reason: 'steer' } };
    successful.chat_context.messages.push(new UserMessage('scheduled'), steer);
    await successful.attachFiles([join(directory, 'report.csv')]);
    const answer = new AssistantMessage().appendText('Reply\n{"summary":"Recovered"}');
    successful.chat_context.appendMessage(answer);
    task('broken').finished_at = undefined;
    await seed(
        { id: 'broken', taskId: 'broken', status: 'running', triggeredAt: 0 },
        { id: 'a', taskId: 'a', unread: true },
        { id: 'b', taskId: 'b', status: 'running' },
        { id: 'gone', taskId: 'gone', status: 'running' }
    );
    const center = await app.getScheduledDefinitions();
    expect(center.todos[1]).toEqual({ id: 'plain', title: 'Plain' });
    expect(center.runs).toHaveLength(4);
    const [broken, a, b, gone] = await readRuns();
    expect(broken).toMatchObject({ taskId: 'broken', status: 'interrupted', unread: true });
    expect(gone.taskId).toBe('gone');
    expect(b.summary).toBe('Recovered');
    expect(b).not.toHaveProperty('changed');
    await app.deleteScheduledRuns([gone, broken]);
    const result = await app.getScheduledDefinitions();
    expect(result.runs.map((r) => r.id)).toEqual(['b', 'a']);
    expect(await app.setScheduledRead([a], true)).toEqual([{ id: 'a', automationId: 'daily' }]);
    expect((await readRuns()).filter((run) => run.unread).map((run) => run.id)).toEqual(['b']);
    await app.deleteScheduledAutomation('daily', null);
    const history = JSON.parse(await readFile(file, 'utf8'));
    expect(history.archivedTitles).toEqual({ daily: 'Digest' });
    expect(history.runs[0]).toEqual({ ...a, unread: false });
});

test('压缩失败和已追问的孤立运行都不能恢复为成功', async () => {
    await seed(...['paused', 'later'].map((id) => ({ id, taskId: id, status: 'running' as const })));
    const paused = task('paused');
    paused.finished_successfully = false;
    paused.chat_context.messages.push(new AssistantMessage().appendError('Model unavailable', 'private detail'));
    task('later').chat_context.messages.push(new UserMessage('initial'), new UserMessage('follow'));
    await app.getScheduledDefinitions();
    expect(await readRuns()).toMatchObject([
        { status: 'failed', unread: true, summary: 'Model unavailable' },
        { status: 'interrupted', unread: true }
    ]);
});

test('已有错误绑定不能把普通或渠道对话当作运行删除', async () => {
    const a = task('a');
    a.origin = undefined;
    task('b').origin = { type: 'channel', channel: 'test', recipientId: 'id', accountId: 'default' };
    await seed({ id: 'a', taskId: 'a' }, { id: 'b', taskId: 'b' });
    expect((await app.prepareScheduledRunDeletion('daily')).targets).toEqual([]);
    expect((await app.deleteScheduledRuns(await readRuns())).failed).toEqual(['a', 'b']);
    expect(manager.tasks).toHaveLength(2);
});

test('确认后只删绑定不变的记录，跳过新增收藏、运行中及其他配置', async () => {
    const records = ['a', 'b', 'c', 'd'].map((id) => ({ id, taskId: task(id).task_id }));
    manager.tasks[2].task_status = 'running';
    await seed(...records);
    const { targets } = await app.prepareScheduledRunDeletion('daily');
    jest.spyOn(manager.taskView, 'favoritedTasks', 'get').mockReturnValue(['b']);
    records[0].taskId = task('other').task_id;
    await seed(...records, { id: 'next' });
    expect(await app.deleteScheduledAutomation('daily', targets)).toMatchObject({
        deleted: ['d'],
        cleanupFailed: true,
        taskIds: ['d']
    });
    const { runs, archivedTitles } = await store.readHistory();
    expect(runs.map((run) => run.id)).toEqual(['a', 'b', 'c', 'next']);
    expect(archivedTitles).toEqual({ daily: 'Digest' });
});

test('等待锁时收藏数据变为不可用会中止清理', async () => {
    task('a');
    await seed({ id: 'a', taskId: 'a' });
    const { targets } = await app.prepareScheduledRunDeletion('daily');
    const pending = app.deleteScheduledRuns(targets);
    jest.spyOn(manager.taskView, 'isAvailable', 'get').mockReturnValue(false);
    await expect(pending).rejects.toThrow();
    expect(manager.tasks).toHaveLength(1);
    expect(await readRuns()).toHaveLength(1);
});

async function submitQuestion(chat: TaskState, automationRunId?: string) {
    jest.spyOn(chat, 'buildToolsets').mockResolvedValue([]);
    jest.spyOn(chat, 'processTaskTurn').mockResolvedValue();
    const result = await submitGuiTaskMessage(manager, chat.task_id, { message: 'What changed?', automationRunId });
    expect(result.status).toBe('ok');
    // 等待提交回调发起的异步写入，再检查执行索引。
    return new FileLock(file).runExclusive(readRuns);
}

test('共用对话只标记当前轮追问的来源，且不写入执行历史', async () => {
    const chat = task('a');
    await seed({ id: 'one', taskId: 'a' }, { id: 'two', taskId: 'a' });
    expect(await app.prepareScheduledRunDeletion('daily')).toMatchObject({ blocked: 2, targets: [] });
    const stored = await submitQuestion(chat, 'one');
    expect((await app.getScheduledOutcomes()).runs).toContainEqual(
        expect.objectContaining({ id: 'one', followUp: true })
    );
    jest.spyOn(chat, 'getTurnGeneration').mockReturnValue(chat.getTurnGeneration() + 1);
    expect((await app.getScheduledOutcomes()).runs).toEqual(expect.arrayContaining(stored));
});

test('运行中的对话不能删除', async () => {
    const chat = task('a');
    chat.task_status = 'running';
    await seed({ id: 'first', taskId: 'a' });
    const [first] = await readRuns();
    expect(await app.prepareScheduledRunDeletion('daily')).toMatchObject({ running: 1, targets: [] });
    chat.task_status = 'waiting';
    expect(await app.deleteScheduledRuns([first])).toMatchObject({ deleted: [], failed: ['first'] });
    expect(chat.stop_requested_by_user).toBeFalsy();
});

test.each(['invalid', 'invalid field', 'duplicate run', 'timestamp', 'invalid status'])(
    '%s 不可覆盖或清空，仍能只删除配置',
    async (kind) => {
        task('a');
        if (kind === 'invalid') await writeFile(file, '{"runs":[');
        else if (kind === 'invalid status') await seed({ id: 'a' }, { id: 'b', status: 'broken' as Run['status'] });
        else if (kind === 'timestamp') await seed({ id: 'a', triggeredAt: 1.7e18 });
        else if (kind === 'invalid field') await seed({ id: 'a', taskId: '' });
        else await seed({ id: 'a', taskId: 'a' }, { id: 'a', taskId: 'b' });
        const original = await readFile(file);
        expect(await app.getScheduledDefinitions()).toMatchObject({
            todos: [{ id: 'daily' }, { id: 'plain' }],
            historyError: true,
            runs: []
        });
        await expect(app.prepareScheduledRunDeletion('daily')).rejects.toThrow();
        await expect(store.reserve({ ...occurrence('new'), automationId: 'other' })).rejects.toThrow();
        await expect(app.getUnreadRuns()).rejects.toThrow();

        expect((await app.deleteScheduledAutomation('daily', null)).cleanupFailed).toBe(false);
        expect(await readFile(file)).toEqual(original);
    }
);

test('并发迁移只登记已完成旧执行，未读跳过补算，后续导入按需补录', async () => {
    const active = task('active');
    active.task_status = 'running';
    task('old');
    legacyMemory('memory');
    const ordinary = task('normal');
    ordinary.origin = undefined;
    await seed({ id: 'wrong', taskId: 'normal', unread: true });
    const [center] = await Promise.all([app.getScheduledOutcomes(), app.getUnreadRuns()]);
    expect(center.runs.find((r) => r.taskId === 'active')?.status).toBe('running');
    const saved = JSON.parse(await readFile(file, 'utf8'));
    expect(saved.legacyMigrationVersion).toBe(1);
    expect(saved.runs.map((r: Run) => r.taskId)).toEqual(['normal', 'old', 'memory']);
    active.task_status = 'stopped';
    task('imported');
    const removed = task('removed');
    jest.spyOn(manager, 'isTaskAvailable').mockImplementation((task) => task !== removed);
    expect(await app.getUnreadRuns()).toEqual([]);
    expect(await readRuns()).toHaveLength(3);
    await app.getScheduledOutcomes();
    expect(await readRuns()).toHaveLength(5);
    expect((await app.getScheduledOutcomes()).runs).toHaveLength(4);
});

test('迁移落盘失败时不发布版本，重试保留原记录', async () => {
    task('new');
    await seed({ id: 'old' });
    const before = await readFile(file);
    jest.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('disk full'));
    await expect(app.getScheduledOutcomes()).rejects.toThrow('disk full');
    expect(await readFile(file)).toEqual(before);
    await app.getScheduledOutcomes();
    expect(await readRuns()).toMatchObject([{ id: 'old' }, { taskId: 'new' }]);
});

test.each([
    ['无长期记忆更新', t('run.memoryUnchanged')],
    ['无长期记忆更新。', t('run.memoryUnchanged')],
    ['{"summary":"已更新"}', '已更新'],
    ['{"summary":"无需调整","changed":false}', '{"summary":"无需调整","changed":false}'],
    [String.raw`{"summary":"a  b\nc\t😀😀😀"}`, 'a b c 😀😀😀']
])('记忆完成后登记摘要，保护收藏和未登记的旧记录 %s', async (text, summary) => {
    const a = task('a', true);
    a.memoryMaintenance = true;
    const b = task('b', true);
    legacyMemory('old');
    jest.spyOn(manager.taskView, 'favoritedTasks', 'get').mockReturnValue(['b']);
    const plan = await app.prepareScheduledRunDeletion('memory-review');
    expect(plan.favorites).toBe(1);
    expect((await readRuns()).some((r) => r.taskId === 'a')).toBe(false);
    // 系统内置任务不产生未读，完成回调只登记摘要。
    await app.recordMemoryReviewRun(b);
    expect(await app.getUnreadRuns()).toEqual([]);
    expect(await readRuns()).toContainEqual(expect.objectContaining({ taskId: 'b' }));
    a.chat_context.appendMessage(new AssistantMessage().appendText(text));
    await app.recordMemoryReviewRun(a);
    expect(await readRuns()).toContainEqual(expect.objectContaining({ taskId: 'a', summary }));
    expect((await readRuns()).filter((run) => run.unread)).toEqual([]);
    expect((await app.deleteScheduledRuns(plan.targets)).taskIds).toEqual(['a', 'old']);
});

test('系统内置任务不触发也不累积未读提醒', async () => {
    const review = task('review', true);
    review.memoryMaintenance = true;
    // 历史版本写入的未读标记读取时一并忽略，侧边栏徽标与中心计数都不再显示。
    await seed({ id: 'memory-review:review', automationId: 'memory-review', taskId: 'review', unread: true });
    expect(await app.getUnreadRuns()).toEqual([]);
    const center = await app.getScheduledOutcomes();
    expect(center.runs.find((r) => r.taskId === 'review')?.unread).toBe(false);
    // 崩溃恢复同样不产生未读。
    await seed({
        id: 'memory-review:review',
        automationId: 'memory-review',
        taskId: 'review',
        status: 'running',
        triggeredAt: 0
    });
    await app.getScheduledOutcomes();
    const recovered = (await readRuns()).find((r) => r.taskId === 'review')!;
    expect(recovered.status).not.toBe('running');
    expect(recovered.unread).toBeUndefined();
    expect(await app.getUnreadRuns()).toEqual([]);
    // 普通自动化的终态登记仍照常产生未读。
    const reserved = (await store.reserve(occurrence('key')))!;
    await store.start(reserved.id, 'daily-task');
    await store.finish(reserved.id, { status: 'succeeded', finishedAt: 2 });
    expect((await readRuns()).find((r) => r.id === reserved.id)?.unread).toBe(true);
});

test('清空普通历史保留自动化及其子任务', async () => {
    task('scheduled');
    childOf('scheduled', 'sub');
    task('normal').origin = undefined;
    childOf('normal', 'hidden').internal = true;
    legacyMemory('memory');
    childOf('memory', 'legacy-child');
    expect(manager.clearOrdinaryTasks()).toEqual(['normal', 'hidden']);
    expect(manager.tasks.map((t) => t.task_id)).toEqual(['scheduled', 'sub', 'memory', 'legacy-child']);
});

test('已删计划、缺失会话和后来到达的结果保留独立未读', async () => {
    const first = { id: 'a', automationId: 'deleted', taskId: 'missing', unread: true };
    await seed(first);
    const snapshot = await app.getUnreadRuns();
    expect(snapshot).toEqual([{ id: 'a', automationId: 'deleted' }]);
    const alreadyRead = { id: 'c', automationId: 'daily' };
    await seed(first, { id: 'b', unread: true }, alreadyRead);
    const changed = await app.setScheduledRead([...snapshot, alreadyRead], true);
    expect(changed).toEqual(snapshot);
    expect(await app.setScheduledRead(snapshot, true)).toEqual([]);
    expect(await app.getUnreadRuns()).toEqual([{ id: 'b', automationId: 'daily' }]);
    await app.setScheduledRead(changed, false);
    expect(await app.getUnreadRuns()).toHaveLength(2);
});

test('空白摘要或工具前的文本不能让本期静默', async () => {
    expect(extractRunResult('Report\n{"summary":"  "}')).toStrictEqual({ summary: '' });
    const answer = new AssistantMessage().appendText('{"summary":"temporary"}');
    const tools = new ToolCallMessagePart();
    tools.push(new ToolCall(0, 'file', 'read', '{}'));
    answer.appendToolCallPart(tools);
    task('pending').chat_context.appendMessage(answer);
    await seed({ id: 'r', taskId: 'pending', status: 'running' });
    expect((await app.getScheduledDefinitions()).runs[0].summary).not.toBe('temporary');
});

test.each([
    ['连续内嵌图片', ('![图](data:image/png;base64,' + 'Y'.repeat(2000) + ')').repeat(3) + '**正文**', '正文'],
    ['带空格的图片地址', '![图]( data:image/png;base64,' + 'Y'.repeat(2000) + ' ) **正文**', '正文'],
    ['内嵌 HTML 图片', '<img src="data:image/png;base64,' + 'Y'.repeat(2000) + '"> **正文**', '正文'],
    ['连续注释', ('<!--' + '隐'.repeat(60) + '-->').repeat(16) + '**正文**', '正文'],
    ['长链接', '[报告](https://example.org/(v1)/' + 'x'.repeat(2000) + ') **完成**', '报告 完成'],
    ['代码中的标记', '`<!--示例-->` 和 [1](注 2)', '<!--示例--> 和 [1](注 2)']
])('摘要预览只取可见正文：%s', async (_, text, summary) => {
    task('a').chat_context.appendMessage(new AssistantMessage().appendText(text));
    await seed({ id: 'r', taskId: 'a', status: 'running' });
    expect((await app.getScheduledOutcomes()).runs[0].summary).toBe(summary);
});

test.each(['新执行', '历史补齐'])('%s按顺序提取首轮多段正文，链接地址不占摘要字数', async (source) => {
    const chat = task('a');
    const tools = new ToolCallMessagePart();
    tools.push(new ToolCall(0, 'file', 'read', '{}'));
    const answer = new AssistantMessage().appendText('过程说明').appendToolCallPart(tools);
    const links = ('[资料](https://example.org/' + 'a'.repeat(60) + ') ').repeat(12);
    answer.appendText('第一段').appendReasoningContent('推理');
    answer.appendText(links + '文'.repeat(320));
    chat.chat_context.messages.push(new UserMessage('执行'), answer);
    if (source === '历史补齐') {
        chat.chat_context.messages.push(new UserMessage('追问'), new AssistantMessage().appendText('后续回答'));
        await seed({ id: 'r', taskId: 'a' });
        await app['fillSummaries']([{ task: chat, run: (await readRuns())[0] }]);
    } else {
        jest.spyOn(manager, 'dispatchPromptToAgent').mockImplementation(async (_agent, _mode, _prompt, options) => {
            await options?.beforePublish?.(chat);
            return chat;
        });
        jest.spyOn(chat, 'getTurnGeneration').mockReturnValue(1);
        await app.triggerTodoTask('daily', '摘要', '执行', {}, null, { type: 'path', path: directory });
        const finish = jest.spyOn(AutomationRuns.prototype, 'finish');
        chat.extensions.onTurnSettled();
        await finish.mock.results[0].value;
    }
    expect((await readRuns())[0].summary).toBe('第一段 ' + '资料 '.repeat(12) + '文'.repeat(160));
});

test('摘要预览不对带链接的长文做全文替换', async () => {
    const text = '[报告](https://example.org) ' + '字'.repeat(330) + '\n' + 'x'.repeat(18000);
    task('a').chat_context.appendMessage(new AssistantMessage().appendText(text));
    await seed({ id: 'r', taskId: 'a', status: 'running' });
    const replace = jest.spyOn(String.prototype, 'replace');
    expect((await app.getScheduledOutcomes()).runs[0].summary).toBe('报告 ' + '字'.repeat(197));
    expect(replace.mock.contexts.includes(text)).toBe(false);
});

test('并发恢复只写一次历史，非默认 Agent 的懒加载任务不触发保存', async () => {
    const chat = task('orphan');
    const path = join(getTaskDirectory(), 'orphan.json');
    await writeFile(path, JSON.stringify({ ...chat.toJSON(), agentId: 'secondary' }));
    const lazy = deserializeTaskFromIndex(chat.toIndexJSON(), path, manager);
    manager.tasks = [lazy];
    await seed({ id: 'r', taskId: 'orphan', status: 'running' });
    const save = jest.spyOn(manager, 'save');
    const writes = jest.spyOn(fs, 'rename');
    const [center, unread] = await Promise.all([app.getScheduledOutcomes(), app.getUnreadRuns()]);
    expect(center.runs).toMatchObject([{ id: 'r', status: 'succeeded' }]);
    expect(unread).toEqual([{ automationId: 'daily', id: 'r' }]);
    expect(writes.mock.calls.filter(([, target]) => target === file)).toHaveLength(1);
    expect(save).not.toHaveBeenCalled();
    expect(lazy._fullyLoaded).toBe(false);
});

test('另一进程没有新任务索引时不能将已成功的执行永久记成中断', async () => {
    const chat = task('report');
    chat.chat_context.messages.push(new AssistantMessage().appendText('Done\n{"summary":"Report"}'));
    chat.persistLater();
    await manager.flushAllPendingSaves();
    await seed({ id: 'r', taskId: chat.task_id, status: 'running' });
    manager.tasks.length = 0;
    await app.getScheduledDefinitions();
    expect(await readRuns()).toMatchObject([{ status: 'succeeded', summary: 'Report' }]);
});

test('旧记忆只在实际提交追问后登记原期，回退不改变执行记录', async () => {
    const old = legacyMemory('old');
    old.started_at = new Date(1000);
    old.finished_at = new Date(2000);
    old.chat_context.messages.push(new UserMessage('review'), new AssistantMessage());
    jest.spyOn(old.extensions, 'handleUserMessage').mockResolvedValueOnce({ status: 'ok', supplementId: 'supplement' });
    expect(await submitQuestion(old)).toEqual([]);
    const [run] = await submitQuestion(old);
    expect(run).toMatchObject({ triggeredAt: 1000, finishedAt: 2000 });
    const question = old.chat_context.messages.findLast((message) => message.role === 'user')!;
    expect(await old.rewindToUserMessage(question.message_id, { source: 'gui' })).toMatchObject({
        userMessageText: 'What changed?'
    });
    expect(await submitQuestion(old)).toEqual([run]);
    expect((await app.getScheduledDefinitions()).runs).toEqual([run]);
});

test('首次执行只隐藏最后一行合法的摘要协议，不修改其他 JSON 或空正文', () => {
    const result = 'Report\n{"summary":"saved"}';
    const data = '{"summary":"库存7件","changed":false}';
    expect(extractRunResult(result)).toStrictEqual({ summary: 'saved' });
    expect(extractRunResult(data)).toEqual({});
    expect(automationAnswerBody(result)).toBe('Report');
    expect(automationAnswerBody('{"summary":"saved"}')).toBe('saved');
    for (const text of [
        data,
        'A\n' + data,
        'A\n{"opendesk_run_summary":"旧值"}',
        'A\n{"summary":"x","changed":true}',
        '{"summary":3}',
        'A\n{"summary":"x","total":5}',
        result + '\nend'
    ]) {
        expect(automationAnswerBody(text)).toBe(text);
    }
});

test('确认期间有子任务启动时，提交删除也会保留整个会话', async () => {
    const parent = task('parent');
    const child = childOf(parent.task_id, 'child');
    await seed({ id: 'r', taskId: parent.task_id });
    const { targets } = await app.prepareScheduledRunDeletion('daily');
    expect(targets).toHaveLength(1);
    child.task_status = 'running';
    expect((await app.prepareScheduledRunDeletion('daily')).targets).toHaveLength(0);
    expect((await app.deleteScheduledRuns(targets)).deleted).toHaveLength(0);
    expect(manager.peekTask('child')).toBe(child);
});

test('主线未建执行索引的旧自动化可从早期执行打开、追问和删除，不按同名计划猜归属', async () => {
    const chat = task('legacy');
    chat.task_name = 'Digest';
    chat.chat_context.messages.push(new UserMessage('report'));
    const other = task('normal');
    other.task_name = chat.task_name;
    other.origin = undefined;
    childOf(chat.task_id, 'child');
    const { runs } = await app.getScheduledDefinitions();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ taskId: 'legacy', summary: 'Digest', status: 'succeeded' });
    expect((await app.prepareScheduledRunDeletion('daily')).targets).toHaveLength(0);
    expect(await readRuns()).toMatchObject([{ taskId: 'legacy', status: 'succeeded' }]);
    await submitQuestion(chat);
    const updated = (await app.getScheduledDefinitions()).runs;
    expect(updated).toEqual(runs);
    chat.task_status = 'stopped';
    const { targets } = await app.prepareScheduledRunDeletion(updated);
    expect((await app.deleteScheduledRuns(targets)).deleted).toEqual([runs[0].id]);
    expect((await app.getScheduledDefinitions()).runs).toEqual([]);
    expect(manager.peekTask('normal')).toBe(other);
});

test('迁移后单删仍在写锁内重新检查，保留其他旧执行', async () => {
    task('a');
    task('b');
    const [a, b] = (await app.getScheduledDefinitions()).runs;
    const { targets } = await app.prepareScheduledRunDeletion([a]);
    expect((await app.deleteScheduledRuns(targets)).deleted).toEqual([a.id]);
    expect((await app.getScheduledDefinitions()).runs).toMatchObject([b]);
    expect(await readRuns()).toEqual([b]);
});

test('追问运行期间这一期在历史里显示为运行中，结束与广播都要回到终态', async () => {
    const chat = task('a');
    jest.spyOn(manager, 'dispatchPromptToAgent').mockImplementation(async (_agent, _mode, _prompt, options) => {
        await options?.beforePublish?.(chat);
        return chat;
    });
    jest.spyOn(chat, 'getTurnGeneration').mockReturnValue(1);
    await app.triggerTodoTask('daily', '摘要', '执行', {}, null, { type: 'path', path: directory });
    const finish = jest.spyOn(AutomationRuns.prototype, 'finish');
    chat.extensions.onTurnSettled();
    await finish.mock.results[0].value;
    const [first] = await readRuns();
    expect(first.status).toBe('succeeded');

    const events = jest.mocked(app.sendEventToSubscribers).mock.calls.length;
    await submitQuestion(chat, first.id);
    expect(chat.task_status).toBe('running');
    // 追问沿用首轮的终态记录，运行中只能由读取历史投射，文件本身不变。
    expect((await readRuns())[0]).toEqual(first);
    expect(jest.mocked(app.sendEventToSubscribers).mock.calls.length).toBeGreaterThan(events);
    expect((await app.getScheduledOutcomes()).runs.find((run) => run.id === first.id)).toMatchObject({
        followUp: true,
        followUpRunning: true
    });

    // 生产轮次结束先翻转 task_status（tasks.ts:4728）再触发轮次通知（tasks.ts:4755）。
    // 订阅方在收到广播那一刻拉取历史，拿到的就必须已撤回 followUpRunning，而不是事后手动改状态再拉。
    const published: Array<ReturnType<typeof app.getScheduledOutcomes>> = [];
    jest.mocked(app.sendEventToSubscribers).mockImplementation((name) => {
        if (name === 'scheduledRunsUpdated') published.push(app.getScheduledOutcomes());
    });
    chat.task_status = 'stopped';
    chat.extensions.onTurnSettled();
    await new Promise((resolve) => setImmediate(resolve));
    expect(published.length).toBeGreaterThan(0);
    const snapshots = await Promise.all(published);
    expect(snapshots.at(-1)!.runs.find((run) => run.id === first.id)).not.toHaveProperty('followUpRunning');
});

test.each(['settle', 'stop'] as const)(
    '未挂 trackRun 的任务（重启恢复等）追问在 %s 结束后广播撤回运行中标记，且不留订阅',
    async (mode) => {
        const chat = task('restored-follow-up');
        const reserved = (await store.reserve(occurrence('restored-follow-up-key')))!;
        await store.start(reserved.id, chat.task_id);
        await store.finish(reserved.id, { status: 'succeeded', finishedAt: 2 });
        expect(chat.extensions.get('automation_run')).toBeUndefined();

        const published: Array<ReturnType<typeof app.getScheduledOutcomes>> = [];
        jest.mocked(app.sendEventToSubscribers).mockImplementation((name) => {
            if (name === 'scheduledRunsUpdated') published.push(app.getScheduledOutcomes());
        });

        const subscribersBeforeSubmit = chat.subscribers.length;
        await submitQuestion(chat, reserved.id);
        expect(chat.task_status).toBe('running');
        expect((await app.getScheduledOutcomes()).runs.find((run) => run.id === reserved.id)).toMatchObject({
            followUp: true,
            followUpRunning: true
        });

        const beforeFinishEvents = published.length;
        if (mode === 'settle') {
            // processTaskTurn 被 mock 成空实现，补上真实模型回答 part，否则空 content 不发快照（tasks.ts:3745）
            (chat.chat_context.lastMessage() as AssistantMessage).appendText('follow-up answer');
            chat.task_status = 'stopped';
            await (chat as any).sendSubscriptionFeedback();
        } else {
            chat.stop('user');
        }
        await new Promise((resolve) => setImmediate(resolve));
        await manager.flushAllPendingSaves();

        const snapshots = await Promise.all(published.slice(beforeFinishEvents));
        expect(snapshots.length).toBeGreaterThan(0);
        expect(snapshots.at(-1)!.runs.find((run) => run.id === reserved.id)).not.toHaveProperty('followUpRunning');
        // 追问不修改首轮落盘的终态记录
        expect((await readRuns()).find((run) => run.id === reserved.id)!.status).toBe('succeeded');
        expect(chat.subscribers.length).toBe(subscribersBeforeSubmit);
    }
);
