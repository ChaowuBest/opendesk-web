import fs from 'fs';
import os from 'os';
import path from 'path';
import { jest } from '@jest/globals';
import { setCustomOpendeskDirectory } from '../../../main/utils/setting.js';
import { TaskManagerState, TaskState } from '../../../main/aikernel/states/tasks.js';
import { TaskView } from '../../../main/aikernel/task/view.js';

let tempRootDir: string | undefined;

function createTempTaskDirectory(): string {
    tempRootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-task-view-'));
    setCustomOpendeskDirectory(tempRootDir);
    const taskDirectory = path.join(tempRootDir, 'tasks');
    fs.mkdirSync(taskDirectory, { recursive: true });
    return taskDirectory;
}

function cleanupTempTaskDirectory(): void {
    if (tempRootDir && fs.existsSync(tempRootDir)) {
        fs.rmSync(tempRootDir, { recursive: true, force: true });
    }
    tempRootDir = undefined;
    setCustomOpendeskDirectory(undefined);
}

function readViewFile(taskDirectory: string): unknown {
    return JSON.parse(fs.readFileSync(path.join(taskDirectory, '..', 'task_view.json'), 'utf8'));
}

function writeViewFile(taskDirectory: string, content: string): void {
    fs.writeFileSync(path.join(taskDirectory, '..', 'task_view.json'), content, 'utf8');
}

function createTask(manager: TaskManagerState, taskId: string): TaskState {
    const task = new TaskState(manager, null);
    task.task_id = taskId;
    task.task_name = taskId;
    manager.tasks.push(task);
    return task;
}

// ================================================================
// TaskView：置顶任务的持久化载体
// ================================================================
describe('TaskView', () => {
    let taskDirectory: string;

    beforeEach(() => {
        taskDirectory = createTempTaskDirectory();
    });

    afterEach(async () => {
        await TaskView.flushPendingWrites();
        cleanupTempTaskDirectory();
    });

    test('首次加载时没有 task_view.json 也返回空置顶列表', () => {
        const view = new TaskView();
        view.load();
        expect(view.favoritedTasks).toEqual([]);
    });

    test('切换置顶后落盘到 task_view.json，重新加载仍能读回', async () => {
        const view = new TaskView();
        view.load();
        const first = view.toggleFavorite('task-a');
        const second = view.toggleFavorite('task-b');
        await expect(first).resolves.toBe(true);
        await expect(second).resolves.toBe(true);
        await TaskView.flushPendingWrites();

        expect(readViewFile(taskDirectory)).toEqual({ favorited_tasks: ['task-a', 'task-b'] });
        expect(fs.readdirSync(taskDirectory)).toEqual([]);

        const reloaded = new TaskView();
        reloaded.load();
        expect(reloaded.favoritedTasks).toEqual(['task-a', 'task-b']);
        expect(reloaded.isFavorited('task-a')).toBe(true);
        expect(reloaded.isFavorited('task-c')).toBe(false);
    });

    test('再次切换同一任务会取消置顶', async () => {
        const view = new TaskView();
        view.load();
        view.toggleFavorite('task-a');
        view.toggleFavorite('task-a');
        await TaskView.flushPendingWrites();
        expect(view.favoritedTasks).toEqual([]);
        expect(readViewFile(taskDirectory)).toEqual({ favorited_tasks: [], unpinned_legacy_tasks: ['task-a'] });
    });

    test('task_view.json 损坏时保护原文件，并区分损坏数据和空列表', async () => {
        writeViewFile(taskDirectory, '{ this is not json');
        const view = new TaskView();
        expect(() => view.load()).not.toThrow();
        expect(view.favoritedTasks).toEqual([]);
        expect(view.isAvailable).toBe(false);
        await expect(view.toggleFavorite('task-a')).resolves.toBeUndefined();
        await expect(view.migrateLegacyFavorites('file:', ['task-a'])).resolves.toEqual({ migrated: false });
        expect(fs.readFileSync(path.join(taskDirectory, '..', 'task_view.json'), 'utf8')).toBe('{ this is not json');
    });

    test('忽略非字符串与重复的任务 id', () => {
        writeViewFile(
            taskDirectory,
            JSON.stringify({ favorited_tasks: ['task-a', 42, null, { id: 'x' }, 'task-a', 'task-b'] })
        );
        const view = new TaskView();
        view.load();
        expect(view.favoritedTasks).toEqual(['task-a', 'task-b']);
    });

    test('favorited_tasks 不是数组时降级为空', () => {
        writeViewFile(taskDirectory, JSON.stringify({ favorited_tasks: 'task-a' }));
        const view = new TaskView();
        view.load();
        expect(view.favoritedTasks).toEqual([]);
        expect(view.isAvailable).toBe(false);
    });
});

// ================================================================
// TaskManagerState：持有 TaskView 实例并在加载时接入任务列表
// ================================================================
describe('TaskManagerState.taskView', () => {
    let taskDirectory: string;

    beforeEach(() => {
        taskDirectory = createTempTaskDirectory();
    });

    afterEach(async () => {
        await TaskView.flushPendingWrites();
        cleanupTempTaskDirectory();
    });

    test('TaskManagerState 默认带一个可用的 TaskView 实例', () => {
        const manager = new TaskManagerState();
        expect(manager.taskView).toBeInstanceOf(TaskView);
    });

    test('启动加载时读取置顶，并丢弃指向已删除任务的 id', async () => {
        const manager = new TaskManagerState();
        createTask(manager, 'task-keep');
        manager.saveSync();
        await TaskView.flushPendingWrites();

        writeViewFile(taskDirectory, JSON.stringify({ favorited_tasks: ['task-keep', 'task-deleted'] }));

        const loaded = TaskManagerState.load();
        expect(loaded).not.toBeNull();
        expect(loaded!.taskView.favoritedTasks).toEqual(['task-keep']);
    });

    test('任务加载只在内存中校正置顶，不覆盖另一个实例写入的偏好', async () => {
        const manager = new TaskManagerState();
        createTask(manager, 'task-keep');
        manager.saveSync();
        const write = manager.taskView.toggleFavorite('task-stale');
        await write;
        const newerWrite = manager.taskView.toggleFavorite('task-keep');
        const loaded = TaskManagerState.load();
        expect(loaded?.taskView.favoritedTasks).toEqual([]);
        await newerWrite;
        await TaskView.flushPendingWrites();

        expect(readViewFile(taskDirectory)).toEqual({ favorited_tasks: ['task-stale', 'task-keep'] });
    });

    test('task_list.json 重建后置顶仍然保留', async () => {
        const manager = new TaskManagerState();
        createTask(manager, 'task-keep');
        manager.taskView.toggleFavorite('task-keep');
        manager.saveSync();
        await TaskView.flushPendingWrites();

        // 模拟索引丢失，触发从任务文件重建
        fs.rmSync(path.join(taskDirectory, 'task_list.json'));

        const rebuilt = TaskManagerState.load();
        expect(rebuilt).not.toBeNull();
        expect(rebuilt!.taskView.isFavorited('task-keep')).toBe(true);
    });

    test('清空任务后保留迁移标记，并在空任务列表启动时读回', async () => {
        const manager = new TaskManagerState();
        createTask(manager, 'task-a');
        manager.saveSync();
        await manager.taskView.migrateLegacyFavorites('file:', ['task-a']);

        manager.clearAllTasks();
        const loaded = TaskManagerState.load();
        expect(loaded?.taskView.hasMigratedLegacyFavorites('file:')).toBe(true);
        expect(loaded?.taskView.favoritedTasks).toEqual([]);
        await TaskView.flushPendingWrites();
        expect(readViewFile(taskDirectory)).toEqual({
            favorited_tasks: ['task-a'],
            migrated_legacy_origins: ['file:']
        });
    });

    test('置顶数据与任务数据相互独立：删除任务不影响 task_view.json 其余内容', async () => {
        const manager = new TaskManagerState();
        createTask(manager, 'task-a');
        createTask(manager, 'task-b');
        manager.taskView.toggleFavorite('task-a');
        manager.taskView.toggleFavorite('task-b');
        manager.saveSync();
        await TaskView.flushPendingWrites();

        manager.removeTask('task-a');
        await TaskView.flushPendingWrites();

        expect(readViewFile(taskDirectory)).toEqual({ favorited_tasks: ['task-a', 'task-b'] });
    });
});

// ================================================================
// 旧 localStorage 置顶数据的一次性迁移
// ================================================================
describe('TaskView legacy migration', () => {
    let taskDirectory: string;

    beforeEach(() => {
        taskDirectory = createTempTaskDirectory();
    });

    afterEach(async () => {
        await TaskView.flushPendingWrites();
        cleanupTempTaskDirectory();
    });

    test('首次启动把旧 localStorage 置顶并入 task_view.json', async () => {
        const view = new TaskView();
        view.load();
        await expect(view.migrateLegacyFavorites('file:', ['task-a', 'task-b'])).resolves.toEqual({ migrated: true });

        expect(view.favoritedTasks).toEqual(['task-a', 'task-b']);
        expect(readViewFile(taskDirectory)).toEqual({
            favorited_tasks: ['task-a', 'task-b'],
            migrated_legacy_origins: ['file:']
        });
    });

    test('迁移后再次调用直接跳过，不重复并入', async () => {
        const view = new TaskView();
        view.load();
        await view.migrateLegacyFavorites('file:', ['task-a']);

        const reloaded = new TaskView();
        reloaded.load();
        expect(reloaded.hasMigratedLegacyFavorites('file:')).toBe(true);
        // 用户在迁移后又取消了一条置顶，旧的 localStorage 数据不能把它加回来
        reloaded.toggleFavorite('task-a');
        await expect(reloaded.migrateLegacyFavorites('file:', ['task-a', 'task-b'])).resolves.toEqual({
            migrated: false
        });
        await TaskView.flushPendingWrites();
        expect(reloaded.favoritedTasks).toEqual([]);
    });

    test('标记已迁移但用户之后重新置顶，仍不会重复迁移', async () => {
        const view = new TaskView();
        view.load();
        await view.migrateLegacyFavorites('file:', ['task-a']);

        const reloaded = new TaskView();
        reloaded.load();
        // 用户迁移后取消旧置顶、另行置顶新任务
        reloaded.toggleFavorite('task-a');
        reloaded.toggleFavorite('task-c');
        await TaskView.flushPendingWrites();

        const again = new TaskView();
        again.load();
        await expect(again.migrateLegacyFavorites('file:', ['task-a', 'task-b'])).resolves.toEqual({ migrated: false });
        await TaskView.flushPendingWrites();
        // 旧数据里的 task-a / task-b 都不会被加回来
        expect(again.favoritedTasks).toEqual(['task-c']);
    });

    test('旧数据为空时允许其他来源随后迁移', async () => {
        const view = new TaskView();
        view.load();
        await expect(view.migrateLegacyFavorites('file:', [])).resolves.toEqual({ migrated: false });
        expect(view.hasMigratedLegacyFavorites('file:')).toBe(false);
        await expect(view.migrateLegacyFavorites('http://localhost:5173', ['task-a'])).resolves.toEqual({
            migrated: true
        });
    });

    test('分别迁移两个来源，并在重启后拒绝重复合并已迁移的来源', async () => {
        const view = new TaskView();
        await expect(view.migrateLegacyFavorites('file:', ['task-a'])).resolves.toEqual({ migrated: true });
        await expect(view.migrateLegacyFavorites('http://localhost:5173', ['task-b'])).resolves.toEqual({
            migrated: true
        });
        expect(view.favoritedTasks).toEqual(['task-a', 'task-b']);
        await view.toggleFavorite('task-a');

        const reloaded = new TaskView();
        reloaded.load();
        await expect(reloaded.migrateLegacyFavorites('file:', ['task-a'])).resolves.toEqual({
            migrated: false
        });
        expect(reloaded.favoritedTasks).toEqual(['task-b']);
    });

    test('另一个来源的旧记录不能恢复用户已取消的置顶', async () => {
        const view = new TaskView();
        await view.migrateLegacyFavorites('file:', ['root']);
        await view.toggleFavorite('root');

        const reloaded = new TaskView();
        reloaded.load();
        const parentById = new Map([
            ['root', null],
            ['child', 'root'],
            ['other', null]
        ]);
        await reloaded.migrateLegacyFavorites('http://localhost:5173', ['child', 'other'], parentById);

        expect(reloaded.favoritedTasks).toEqual(['other']);
        await expect(reloaded.toggleFavorite('root', parentById)).resolves.toBe(true);
        expect(reloaded.favoritedTasks).toEqual(['other', 'root']);
    });

    test('迁移与置顶切换并发时按请求顺序提交，且迁移只提交一次', async () => {
        const view = new TaskView();
        const migration = view.migrateLegacyFavorites('file:', ['task-a']);
        const toggle = view.toggleFavorite('task-a');
        const duplicate = view.migrateLegacyFavorites('file:', ['task-a']);

        await expect(migration).resolves.toEqual({ migrated: true });
        expect(await toggle).toBe(false);
        await expect(duplicate).resolves.toEqual({ migrated: false });
        await TaskView.flushPendingWrites();
        expect(view.favoritedTasks).toEqual([]);
        expect(readViewFile(taskDirectory)).toEqual({
            favorited_tasks: [],
            migrated_legacy_origins: ['file:'],
            unpinned_legacy_tasks: ['task-a']
        });
    });

    test('切换置顶失败时保留已提交的状态，可以重试', async () => {
        const view = new TaskView();
        const writeSpy = jest.spyOn(fs.promises, 'writeFile').mockRejectedValueOnce(new Error('disk full') as never);
        const failedToggle = await view.toggleFavorite('task-a');
        await TaskView.flushPendingWrites();
        writeSpy.mockRestore();

        expect(failedToggle).toBeUndefined();
        expect(view.favoritedTasks).toEqual([]);
        expect(await view.toggleFavorite('task-a')).toBe(true);
        expect(readViewFile(taskDirectory)).toEqual({ favorited_tasks: ['task-a'] });
    });

    test('迁移时与已有置顶去重合并', async () => {
        writeViewFile(taskDirectory, JSON.stringify({ favorited_tasks: ['task-a'] }));
        const view = new TaskView();
        view.load();
        await view.migrateLegacyFavorites('file:', ['task-a', 'task-b']);
        expect(view.favoritedTasks).toEqual(['task-a', 'task-b']);
    });

    test('写盘失败时不确认迁移，旧数据可以留给下次重试', async () => {
        const view = new TaskView();
        view.load();
        const writeSpy = jest.spyOn(fs.promises, 'writeFile').mockRejectedValue(new Error('disk full') as never);
        await expect(view.migrateLegacyFavorites('file:', ['task-a'])).resolves.toEqual({ migrated: false });
        writeSpy.mockRestore();

        // 内存状态未被改动、闸门未推进：下次启动会重新尝试迁移
        expect(view.favoritedTasks).toEqual([]);
        expect(view.hasMigratedLegacyFavorites('file:')).toBe(false);

        // 恢复写入能力后再次迁移可以成功
        await expect(view.migrateLegacyFavorites('file:', ['task-a'])).resolves.toEqual({ migrated: true });
        expect(view.favoritedTasks).toEqual(['task-a']);
    });

    test('迁移写盘期间用户切换置顶，失败后这些切换不会丢失', async () => {
        const view = new TaskView();
        view.load();
        // 让迁移那次写入失败，但保留用户切换那次写入成功。
        // 按调用顺序：第 1 次（迁移）失败，第 2 次（用户切换）成功。
        const originalWriteFile = fs.promises.writeFile;
        let callCount = 0;
        const writeSpy = jest.spyOn(fs.promises, 'writeFile').mockImplementation((async (
            ...args: Parameters<typeof fs.promises.writeFile>
        ) => {
            callCount += 1;
            if (callCount === 1) throw new Error('disk full');
            return originalWriteFile.apply(fs.promises, args as never);
        }) as never);

        const migrating = view.migrateLegacyFavorites('file:', ['task-a']);
        // 迁移写盘尚未完成时用户置顶了另一个任务
        view.toggleFavorite('task-user');
        await expect(migrating).resolves.toEqual({ migrated: false });
        writeSpy.mockRestore();
        await TaskView.flushPendingWrites();

        // 用户操作必须保留，不能被迁移失败的回滚冲掉
        expect(view.favoritedTasks).toEqual(['task-user']);
        expect(view.hasMigratedLegacyFavorites('file:')).toBe(false);
    });
});

// ================================================================
// reconcile：按任务树校正置顶集合
// ================================================================
describe('TaskView.reconcile', () => {
    let taskDirectory: string;

    beforeEach(() => {
        taskDirectory = createTempTaskDirectory();
    });

    afterEach(async () => {
        await TaskView.flushPendingWrites();
        cleanupTempTaskDirectory();
    });

    const tree = new Map<string, string | null>([
        ['root', null],
        ['child', 'root'],
        ['grandchild', 'child'],
        ['other', null]
    ]);

    test('把子任务 id 收敛为根任务 id，磁盘文件保持原样', async () => {
        writeViewFile(taskDirectory, JSON.stringify({ favorited_tasks: ['grandchild'] }));
        const view = new TaskView();
        view.load();
        view.reconcile(tree);
        expect(view.favoritedTasks).toEqual(['root']);
        await TaskView.flushPendingWrites();
        expect(readViewFile(taskDirectory)).toEqual({ favorited_tasks: ['grandchild'] });
    });

    test('子任务与根任务同时被置顶时只保留一份', async () => {
        writeViewFile(taskDirectory, JSON.stringify({ favorited_tasks: ['child', 'root'] }));
        const view = new TaskView();
        view.load();
        view.reconcile(tree);
        expect(view.favoritedTasks).toEqual(['root']);
    });

    test('无变化时不落盘', async () => {
        writeViewFile(taskDirectory, JSON.stringify({ favorited_tasks: ['root', 'other'] }));
        const view = new TaskView();
        view.load();
        const writeSpy = jest.spyOn(fs.promises, 'writeFile');
        view.reconcile(tree);
        await TaskView.flushPendingWrites();
        expect(writeSpy).not.toHaveBeenCalled();
        writeSpy.mockRestore();
    });

    test('不在任务表中的 id 从内存置顶列表中排除', () => {
        writeViewFile(taskDirectory, JSON.stringify({ favorited_tasks: ['deleted'] }));
        const view = new TaskView();
        view.load();
        view.reconcile(tree);
        expect(view.favoritedTasks).toEqual([]);
    });

    test('parent 链成环时不会死循环', () => {
        writeViewFile(taskDirectory, JSON.stringify({ favorited_tasks: ['a'] }));
        const view = new TaskView();
        view.load();
        const cyclic = new Map<string, string | null>([
            ['a', 'b'],
            ['b', 'a']
        ]);
        expect(() => view.reconcile(cyclic)).not.toThrow();
    });
});

// ================================================================
// TaskView：分组口径（按工作空间 / 按时间）
// ================================================================
describe('TaskView 分组口径', () => {
    let taskDirectory: string;

    beforeEach(() => {
        taskDirectory = createTempTaskDirectory();
    });

    afterEach(async () => {
        await TaskView.flushPendingWrites();
        cleanupTempTaskDirectory();
    });

    test('从未写入过时没有口径记录', () => {
        const view = new TaskView();
        view.load();
        expect(view.defaultView).toBeUndefined();
    });

    test('保存后落盘，重新加载能读回', async () => {
        const view = new TaskView();
        view.load();
        await expect(view.saveDefaultView('workspace')).resolves.toBe(true);
        expect(view.defaultView).toBe('workspace');

        const reloaded = new TaskView();
        reloaded.load();
        expect(reloaded.defaultView).toBe('workspace');
    });

    test('切回按时间视图后覆盖旧值', async () => {
        const view = new TaskView();
        view.load();
        view.saveDefaultView('workspace');
        view.saveDefaultView('time');
        await TaskView.flushPendingWrites();

        const reloaded = new TaskView();
        reloaded.load();
        expect(reloaded.defaultView).toBe('time');
        expect(readViewFile(taskDirectory)).toEqual({ favorited_tasks: [], default_view: 'time' });
    });

    test('与置顶、折叠状态互不覆盖', async () => {
        const view = new TaskView();
        view.load();
        await view.toggleFavorite('task-a');
        await view.saveCollapsedGroups({ collapsedWorkspaceGroups: ['workspace:/a'], collapsedPinned: true });
        await view.saveDefaultView('workspace');
        await view.toggleFavorite('task-b');

        const reloaded = new TaskView();
        reloaded.load();
        expect(reloaded.favoritedTasks).toEqual(['task-a', 'task-b']);
        expect(reloaded.collapsedWorkspaceGroups).toEqual(['workspace:/a']);
        expect(reloaded.collapsedPinned).toBe(true);
        expect(reloaded.defaultView).toBe('workspace');
    });

    test('未知取值视为损坏数据，保护原文件', async () => {
        writeViewFile(taskDirectory, JSON.stringify({ favorited_tasks: [], default_view: 'by-owner' }));
        const view = new TaskView();
        expect(() => view.load()).not.toThrow();
        expect(view.isAvailable).toBe(false);
        expect(view.defaultView).toBeUndefined();
        await expect(view.saveDefaultView('time')).resolves.toBe(false);
        expect(readViewFile(taskDirectory)).toEqual({ favorited_tasks: [], default_view: 'by-owner' });
    });
});

// ================================================================
// TaskView：侧栏工作空间分组的折叠状态
// ================================================================
describe('TaskView 分组折叠状态', () => {
    let taskDirectory: string;

    beforeEach(() => {
        taskDirectory = createTempTaskDirectory();
    });

    afterEach(async () => {
        await TaskView.flushPendingWrites();
        cleanupTempTaskDirectory();
    });

    test('从未写入过时折叠记录是 undefined、置顶分组按展开处理', () => {
        const view = new TaskView();
        view.load();
        expect(view.collapsedWorkspaceGroups).toBeUndefined();
        expect(view.collapsedPinned).toBe(false);
    });

    test('折叠状态落盘后重新加载能读回', async () => {
        const view = new TaskView();
        view.load();
        await expect(
            view.saveCollapsedGroups({
                collapsedWorkspaceGroups: ['workspace:/projects/OpenDesk'],
                collapsedPinned: true
            })
        ).resolves.toBe(true);

        expect(readViewFile(taskDirectory)).toEqual({
            favorited_tasks: [],
            collapsed_workspace_groups: ['workspace:/projects/OpenDesk'],
            collapsed_pinned: true
        });

        const reloaded = new TaskView();
        reloaded.load();
        expect(reloaded.collapsedWorkspaceGroups).toEqual(['workspace:/projects/OpenDesk']);
        expect(reloaded.collapsedPinned).toBe(true);
    });

    test('把全部分组展开后落盘空数组，重新加载仍是空数组而不是没有记录', async () => {
        writeViewFile(
            taskDirectory,
            JSON.stringify({
                favorited_tasks: [],
                collapsed_workspace_groups: ['workspace:/a'],
                collapsed_pinned: true
            })
        );
        const view = new TaskView();
        view.load();
        await view.saveCollapsedGroups({ collapsedWorkspaceGroups: [], collapsedPinned: false });

        const reloaded = new TaskView();
        reloaded.load();
        // 空数组是"用户展开了全部分组"的记录，与 undefined（没有记录）语义不同
        expect(reloaded.collapsedWorkspaceGroups).toEqual([]);
        expect(reloaded.collapsedPinned).toBe(false);
    });

    test('折叠状态与置顶互不覆盖', async () => {
        const view = new TaskView();
        view.load();
        await view.toggleFavorite('task-a');
        await view.saveCollapsedGroups({ collapsedWorkspaceGroups: ['workspace:/a'], collapsedPinned: true });
        await view.toggleFavorite('task-b');

        const reloaded = new TaskView();
        reloaded.load();
        expect(reloaded.favoritedTasks).toEqual(['task-a', 'task-b']);
        expect(reloaded.collapsedWorkspaceGroups).toEqual(['workspace:/a']);
        expect(reloaded.collapsedPinned).toBe(true);
    });

    test('退出等待连续提交的折叠快照和期间的置顶改动落盘', async () => {
        const view = new TaskView();
        view.load();
        const first = view.saveCollapsedGroups({ collapsedWorkspaceGroups: ['workspace:/a'], collapsedPinned: true });
        const pin = view.toggleFavorite('task-a');
        const last = view.saveCollapsedGroups({ collapsedWorkspaceGroups: [], collapsedPinned: false });

        await TaskView.flushPendingWrites();
        expect(readViewFile(taskDirectory)).toEqual({
            favorited_tasks: ['task-a'],
            collapsed_workspace_groups: [],
            collapsed_pinned: false
        });
        await expect(Promise.all([first, pin, last])).resolves.toEqual([true, true, true]);
    });

    test('忽略重复与非法 id，并丢弃空串', async () => {
        const view = new TaskView();
        view.load();
        await view.saveCollapsedGroups({
            collapsedWorkspaceGroups: ['workspace:/a', 'workspace:/a', ''],
            collapsedPinned: false
        });
        expect(view.collapsedWorkspaceGroups).toEqual(['workspace:/a']);
    });

    test('折叠状态字段结构损坏时保护原文件并标记不可用', async () => {
        writeViewFile(taskDirectory, JSON.stringify({ favorited_tasks: [], collapsed_pinned: 'yes' }));
        const view = new TaskView();
        expect(() => view.load()).not.toThrow();
        expect(view.isAvailable).toBe(false);
        await expect(
            view.saveCollapsedGroups({ collapsedWorkspaceGroups: ['workspace:/a'], collapsedPinned: false })
        ).resolves.toBe(false);
        expect(readViewFile(taskDirectory)).toEqual({ favorited_tasks: [], collapsed_pinned: 'yes' });
    });

    test('重新加载时保留已删除目录的工作空间折叠偏好', () => {
        const missing = path.join(tempRootDir!, 'gone');
        expect(fs.existsSync(missing)).toBe(false);
        const stored = {
            favorited_tasks: ['task-a'],
            collapsed_workspace_groups: [`workspace:${missing}`],
            collapsed_pinned: true
        };
        writeViewFile(taskDirectory, JSON.stringify(stored));

        const view = new TaskView();
        expect(view.load()).toBe(true);
        expect(view.collapsedWorkspaceGroups).toEqual(stored.collapsed_workspace_groups);
        expect(view.collapsedPinned).toBe(true);
        expect(readViewFile(taskDirectory)).toEqual(stored);
    });
});
