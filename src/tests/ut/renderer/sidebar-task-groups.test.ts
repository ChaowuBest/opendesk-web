import {
    buildSidebarTaskGroups,
    countGroupRunningTasks,
    countGroupUnreadTasks,
    countSidebarVisibleRootTasks,
    getSidebarRecentRootTasks,
    getSidebarRunningTasks,
    isRootTask,
    getSidebarTaskStatus,
    isSidebarTaskVisible,
    type SidebarTask,
    type SidebarTaskGroup
} from '../../../renderer/sidebarTaskGroups.js';

const now = new Date('2026-07-29T12:00:00');

function task(task_id: string, created_at: string, overrides: Partial<SidebarTask> = {}): SidebarTask {
    return {
        task_id,
        task_name: task_id,
        task_status: 'stopped',
        created_at,
        workspace: '/work/OpenDesk',
        ...overrides
    };
}

describe('sidebar task grouping', () => {
    test('shows pinned roots once above today and earlier, excluding automatic tasks even when pinned', () => {
        const tasks = [
            task('today-task', '2026-07-29T09:00:00'),
            task('older-task', '2026-07-28T09:00:00'),
            task('pinned-task', '2026-07-27T09:00:00'),
            task('auto', '2026-07-29T10:00:00', { internal: true }),
            task('child', '2026-07-29T10:01:00', { parent_id: 'pinned-task' })
        ];
        const groups = buildSidebarTaskGroups(tasks, 'time', now, new Set(['pinned-task', 'auto', 'child']));
        expect(groups.map(({ id, items }) => [id, items.map(({ task }) => task.task_id)])).toEqual([
            ['pinned', ['pinned-task']],
            ['today', ['today-task']],
            ['earlier', ['older-task']]
        ]);
        expect(groups[0].items[0].children.map(({ task_id }) => task_id)).toEqual(['child']);
    });

    test('moves pinned roots and their children out of workspace groups into the leading pinned group', () => {
        const groups = buildSidebarTaskGroups(
            [
                task('pinned', '2026-07-29T09:00:00'),
                task('child', '2026-07-29T09:01:00', { parent_id: 'pinned' }),
                task('other', '2026-07-29T08:00:00', { workspace: '/work/Other' })
            ],
            'workspace',
            now,
            new Set(['pinned'])
        );
        expect(groups.map(({ id, items }) => [id, items.map(({ task }) => task.task_id)])).toEqual([
            ['pinned', ['pinned']],
            ['workspace:/work/Other', ['other']]
        ]);
        expect(groups[0].items[0].children.map(({ task_id }) => task_id)).toEqual(['child']);
    });

    describe('isRootTask', () => {
        test('无 parent_id 视为根任务', () => {
            expect(isRootTask(task('root', '2026-07-29T10:00:00'), [])).toBe(true);
            expect(isRootTask(task('root', '2026-07-29T10:00:00', { parent_id: null }), [])).toBe(true);
        });

        test('parent_id 指向列表中存在任务时视为子任务', () => {
            const all = [
                task('root', '2026-07-29T10:00:00'),
                task('child', '2026-07-29T10:01:00', { parent_id: 'root' })
            ];
            expect(isRootTask(all[1], all)).toBe(false);
        });

        test('parent_id 指向列表外任务时视为根任务（孤儿子任务）', () => {
            const all = [task('child', '2026-07-29T10:01:00', { parent_id: 'gone' })];
            expect(isRootTask(all[0], all)).toBe(true);
        });

        test('空值返回 false', () => {
            expect(isRootTask(null, [])).toBe(false);
            expect(isRootTask(undefined, [])).toBe(false);
        });
    });
    test('hides titleless placeholder tasks but keeps named tasks', () => {
        expect(isSidebarTaskVisible(null)).toBe(false);
        expect(isSidebarTaskVisible(task('missing-title', '2026-07-29T10:00:00', { task_name: undefined }))).toBe(
            false
        );
        expect(isSidebarTaskVisible(task('blank-title', '2026-07-29T10:00:00', { task_name: '   ' }))).toBe(false);
        expect(isSidebarTaskVisible(task('temporary-title', '2026-07-29T10:00:00', { task_name: '未命名任务' }))).toBe(
            true
        );
    });

    test('shows newly created tasks with name_pending even when task_name is null', () => {
        expect(
            isSidebarTaskVisible(task('new-task', '2026-07-29T10:00:00', { task_name: null, name_pending: true }))
        ).toBe(true);
    });

    test('hides restored tasks without name_pending when task_name is null', () => {
        expect(isSidebarTaskVisible(task('old-empty', '2026-07-29T10:00:00', { task_name: null }))).toBe(false);
    });

    test('keeps running root tasks in their own section with their children', () => {
        const tasks = [
            task('running-root', '2026-07-29T10:00:00', { task_status: 'running' }),
            task('running-child', '2026-07-29T10:01:00', {
                task_status: 'running',
                parent_id: 'running-root'
            }),
            task('running-child-later', '2026-07-29T10:02:00', {
                task_status: 'waiting',
                parent_id: 'running-root'
            }),
            task('finished-root', '2026-07-29T09:00:00')
        ];

        const running = getSidebarRunningTasks(tasks);

        expect(running).toHaveLength(1);
        expect(running[0].task.task_id).toBe('running-root');
        expect(running[0].children.map((child) => child.task_id)).toEqual(['running-child', 'running-child-later']);
    });

    test('adds at most two recently completed tasks and excludes automatic tasks from the running section', () => {
        const tasks = [
            task('running-root', '2026-07-29T11:00:00', { task_status: 'running' }),
            task('automatic-running', '2026-07-29T11:10:00', {
                task_status: 'running',
                internal: true
            }),
            task('completed-latest', '2026-07-29T10:00:00', {
                finished_successfully: true,
                finished_at: '2026-07-29T11:58:00'
            }),
            task('completed-second', '2026-07-29T10:00:00', {
                finished_successfully: true,
                finished_at: '2026-07-29T11:56:00'
            }),
            task('completed-third', '2026-07-29T10:00:00', {
                finished_successfully: true,
                finished_at: '2026-07-29T11:54:00'
            }),
            task('completed-too-old', '2026-07-29T10:00:00', {
                finished_successfully: true,
                finished_at: '2026-07-29T11:49:00'
            }),
            task('automatic-completed', '2026-07-29T10:00:00', {
                finished_successfully: true,
                finished_at: '2026-07-29T11:59:00',
                internal: true
            }),
            task('stopped-recently', '2026-07-29T10:00:00', {
                task_status: 'stopped',
                finished_at: '2026-07-29T11:59:00'
            })
        ];

        const running = getSidebarRunningTasks(tasks, now);

        expect(running.map((item) => item.task.task_id)).toEqual([
            'running-root',
            'completed-latest',
            'completed-second'
        ]);
        expect(running.map((item) => item.recentlyCompleted)).toEqual([false, true, true]);
    });

    test('groups regular history into pinned, today and earlier', () => {
        const tasks = [
            task('today', '2026-07-29T09:00:00'),
            task('this-week', '2026-07-27T09:00:00'),
            task('earlier', '2026-07-19T09:00:00'),
            task('automatic', '2026-07-29T08:00:00', { internal: true }),
            task('running', '2026-07-29T11:00:00', { task_status: 'running' })
        ];

        const groups = buildSidebarTaskGroups(tasks, 'time', now);

        expect(groups.map((group) => group.id)).toEqual(['pinned', 'today', 'earlier']);
        expect(groups.map((group) => group.items.map((item) => item.task.task_id))).toEqual([
            [],
            ['running', 'today'],
            ['this-week', 'earlier']
        ]);
    });

    test('includes running tasks in task list groups alongside stopped tasks', () => {
        const tasks = [
            task('stopped-today', '2026-07-29T09:00:00'),
            task('running-today', '2026-07-29T11:00:00', { task_status: 'running' }),
            task('running-this-week', '2026-07-27T10:00:00', { task_status: 'running' })
        ];

        const groups = buildSidebarTaskGroups(tasks, 'time', now);

        const todayIds = groups.find((g) => g.id === 'today')!.items.map((i) => i.task.task_id);
        const earlierIds = groups.find((g) => g.id === 'earlier')!.items.map((i) => i.task.task_id);
        expect(todayIds).toContain('running-today');
        expect(todayIds).toContain('stopped-today');
        expect(earlierIds).toContain('running-this-week');
    });

    test('groups regular history by normalized workspace', () => {
        const tasks = [
            task('open-desk-a', '2026-07-29T09:00:00'),
            task('open-desk-b', '2026-07-28T09:00:00', { workspace: '/work/OpenDesk/' }),
            task('notes', '2026-07-27T09:00:00', { workspace: '/work/notes' }),
            task('no-workspace', '2026-07-26T09:00:00', { workspace: '' }),
            task('automatic', '2026-07-29T08:00:00', { internal: true })
        ];

        const groups = buildSidebarTaskGroups(tasks, 'workspace', now);

        expect(groups.map((group) => group.id)).toEqual([
            'workspace:/work/OpenDesk',
            'workspace:/work/notes',
            'workspace:'
        ]);
        expect(groups[0]).toMatchObject({
            label: 'OpenDesk',
            workspace: '/work/OpenDesk'
        });
        expect(groups[0].items.map((item) => item.task.task_id)).toEqual(['open-desk-a', 'open-desk-b']);
    });

    test('keeps each workspace as a folder and sorts by latest activity', () => {
        const groups = buildSidebarTaskGroups(
            [
                task('alpha-older', '2026-07-20T09:00:00', {
                    workspace: '/work/alpha',
                    updated_at: '2026-07-29T10:30:00'
                }),
                task('alpha-latest', '2026-07-20T09:00:00', {
                    workspace: '/work/alpha',
                    updated_at: '2026-07-29T11:30:00'
                }),
                task('bravo', '2026-07-20T09:00:00', {
                    workspace: '/work/bravo',
                    updated_at: '2026-07-29T11:00:00'
                }),
                task('charlie', '2026-07-20T09:00:00', {
                    workspace: '/work/charlie',
                    updated_at: '2026-07-29T10:00:00'
                }),
                task('delta', '2026-07-20T09:00:00', {
                    workspace: '/work/delta',
                    updated_at: '2026-07-29T09:00:00'
                }),
                task('echo', '2026-07-20T09:00:00', {
                    workspace: '/work/echo',
                    updated_at: '2026-07-29T08:00:00'
                }),
                task('foxtrot', '2026-07-20T09:00:00', {
                    workspace: '/work/foxtrot',
                    updated_at: '2026-07-29T07:00:00'
                }),
                task('automatic-running', '2026-07-29T12:00:00', {
                    task_status: 'running',
                    internal: true
                })
            ],
            'workspace',
            now
        );

        expect(groups.map((group) => group.id)).toEqual([
            'workspace:/work/alpha',
            'workspace:/work/bravo',
            'workspace:/work/charlie',
            'workspace:/work/delta',
            'workspace:/work/echo',
            'workspace:/work/foxtrot'
        ]);
        expect(groups[0].items.map((item) => item.task.task_id)).toEqual(['alpha-latest', 'alpha-older']);
        expect(groups.slice(3).map(({ items }) => items[0].task.task_id)).toEqual(['delta', 'echo', 'foxtrot']);
    });

    test('orders tasks by their latest available activity timestamp', () => {
        const groups = buildSidebarTaskGroups(
            [
                task('older-created-but-updated', '2026-07-29T07:00:00', {
                    updated_at: '2026-07-29T11:00:00'
                }),
                task('newer-created', '2026-07-29T10:00:00')
            ],
            'time',
            now
        );

        expect(groups.find(({ id }) => id === 'today')!.items.map((item) => item.task.task_id)).toEqual([
            'older-created-but-updated',
            'newer-created'
        ]);
    });

    test('moves earlier task to today group when updated_at is today', () => {
        const tasks = [
            task('old-task', '2026-07-19T09:00:00', {
                updated_at: '2026-07-29T10:00:00'
            }),
            task('this-week-task', '2026-07-27T09:00:00')
        ];

        const groups = buildSidebarTaskGroups(tasks, 'time', now);

        const todayIds = groups.find((g) => g.id === 'today')!.items.map((i) => i.task.task_id);
        const earlierIds = groups.find((g) => g.id === 'earlier')!.items.map((i) => i.task.task_id);
        expect(todayIds).toContain('old-task');
        expect(earlierIds).not.toContain('old-task');
    });
});

describe('sidebar recent root tasks (chat quick menu)', () => {
    test('returns visible root tasks sorted by activity timestamp and caps the count', () => {
        const tasks = [
            task('old', '2026-07-28T10:00:00', { updated_at: '2026-07-28T10:00:00' }),
            task('newest', '2026-07-29T10:00:00', { updated_at: '2026-07-29T10:00:00' }),
            task('middle', '2026-07-29T09:00:00', { updated_at: '2026-07-29T09:30:00' }),
            task('hidden', '2026-07-29T11:00:00', { task_name: null })
        ];

        const recent = getSidebarRecentRootTasks(tasks, 2);

        expect(recent.map((t) => t.task_id)).toEqual(['newest', 'middle']);
    });

    test('falls back to finished_at / created_at when updated_at is absent', () => {
        const tasks = [
            task('created', '2026-07-29T08:00:00'),
            task('finished', '2026-07-29T07:00:00', { finished_at: '2026-07-29T09:00:00' }),
            task('updated', '2026-07-29T06:00:00', { updated_at: '2026-07-29T05:00:00' })
        ];

        const recent = getSidebarRecentRootTasks(tasks, 10);

        expect(recent.map((t) => t.task_id)).toEqual(['finished', 'created', 'updated']);
    });

    test('returns empty array when no visible tasks exist', () => {
        const tasks = [task('hidden-1', '2026-07-29T10:00:00', { task_name: null })];

        expect(getSidebarRecentRootTasks(tasks, 10)).toEqual([]);
    });

    test('excludes automatic (internal) tasks', () => {
        const tasks = [
            task('automatic', '2026-07-29T12:00:00', { internal: true }),
            task('regular', '2026-07-29T10:00:00')
        ];

        const recent = getSidebarRecentRootTasks(tasks, 10);

        expect(recent.map((t) => t.task_id)).toEqual(['regular']);
    });

    test('子任务不单独出现在最近任务里', () => {
        const tasks = [
            task('parent', '2026-07-29T10:00:00'),
            task('child-1', '2026-07-29T11:00:00', { parent_id: 'parent' }),
            task('child-2', '2026-07-29T12:00:00', { parent_id: 'parent' })
        ];

        expect(getSidebarRecentRootTasks(tasks, 10).map((t) => t.task_id)).toEqual(['parent']);
    });

    test('结果与时间视图分组展开后的顺序一致', () => {
        const tasks = [
            task('today-a', '2026-07-29T11:00:00'),
            task('today-b', '2026-07-29T09:00:00'),
            task('week-a', '2026-07-26T09:00:00'),
            task('earlier-a', '2026-06-01T09:00:00'),
            task('automatic', '2026-07-29T11:50:00', { internal: true })
        ];

        const groups = buildSidebarTaskGroups(tasks, 'time', now);
        const flattened = groups
            .filter((group) => group.id !== 'automatic')
            .flatMap((group) => group.items.map((item) => item.task.task_id));

        expect(getSidebarRecentRootTasks(tasks, 10).map((t) => t.task_id)).toEqual(flattened);
    });
});

describe('getSidebarTaskStatus', () => {
    test.each([
        [{ task_status: 'failed' }, 'fail'],
        [{ task_status: 'running', completion_status: 'fail' }, 'running'],
        [{ completion_status: 'fail' }, 'fail'],
        [{ completion_status: 'ask' }, 'ask'],
        [{ completion_status: 'success' }, 'success'],
        [{ completion_status: 'success', finished_successfully: false, task_status: 'stopped' }, 'stopped'],
        [{ completion_status: 'fail', finished_successfully: true }, 'success'],
        [{ completion_status: 'success', stop_requested_by_user: true }, 'stopped'],
        [{ completion_status: 'fail', waiting_for_reply: true }, 'ask'],
        [{ goal: { status: 'blocked' }, finished_successfully: true }, 'blocked']
    ])('classifies the task snapshot %j as %s', (snapshot, status) => {
        expect(getSidebarTaskStatus(task('t', '2026-07-29T10:00:00', snapshot))).toBe(status);
    });
});

describe('countGroupRunningTasks', () => {
    const groupOf = (ids: string[]) => {
        const tasks = [
            task('running-root', '2026-07-29T11:00:00', { task_status: 'running' }),
            task('running-child', '2026-07-29T11:01:00', { task_status: 'running', parent_id: 'running-root' }),
            task('waiting-child', '2026-07-29T11:02:00', { task_status: 'waiting', parent_id: 'running-root' }),
            task('stopped-root', '2026-07-29T09:00:00'),
            task('done-child', '2026-07-29T09:01:00', { task_status: 'completed', parent_id: 'stopped-root' })
        ];
        const roots = tasks.filter((candidate) => !candidate.parent_id && ids.includes(candidate.task_id));
        const childrenOf = (id: string) => tasks.filter((candidate) => candidate.parent_id === id);
        return {
            id: 'today',
            label: 'today',
            items: roots.map((root) => ({ task: root, children: childrenOf(root.task_id) }))
        };
    };

    test('统计运行中的根任务与子任务', () => {
        expect(countGroupRunningTasks(groupOf(['running-root', 'stopped-root']))).toBe(2);
    });

    test('waiting 不算运行中：它的视觉语言是问号而非转圈', () => {
        // 父任务已结束，两个子任务一个 running 一个 waiting：只计入 running 那个
        const group: SidebarTaskGroup = {
            id: 'today',
            label: 'today',
            items: [
                {
                    task: task('done-parent', '2026-07-29T09:00:00'),
                    children: [
                        task('running-child', '2026-07-29T09:01:00', {
                            task_status: 'running',
                            parent_id: 'done-parent'
                        }),
                        task('waiting-child', '2026-07-29T09:02:00', {
                            task_status: 'waiting',
                            parent_id: 'done-parent'
                        })
                    ]
                }
            ]
        };
        expect(countGroupRunningTasks(group)).toBe(1);
    });

    test('已结束的分组返回 0，标题不显示标记', () => {
        expect(countGroupRunningTasks(groupOf(['stopped-root']))).toBe(0);
    });

    test('空分组返回 0', () => {
        expect(countGroupRunningTasks({ id: 'pinned', label: 'pinned', items: [] })).toBe(0);
    });
});

describe('countGroupUnreadTasks', () => {
    const unreadIds = new Set(['unread-root']);

    const group: SidebarTaskGroup = {
        id: 'today',
        label: 'today',
        items: [
            {
                task: task('unread-root', '2026-07-29T11:00:00'),
                children: [task('unread-child', '2026-07-29T11:01:00', { parent_id: 'unread-root' })]
            },
            { task: task('read-root', '2026-07-29T10:00:00'), children: [] }
        ]
    };

    test('按传入的未读判定统计根任务', () => {
        expect(countGroupUnreadTasks(group, (candidate) => unreadIds.has(candidate.task_id))).toBe(1);
    });

    test('未读判定全部为假时返回 0，标题不显示标记', () => {
        expect(countGroupUnreadTasks(group, () => false)).toBe(0);
    });

    test('只数根任务：子任务行不画未读标记，计入会得到列表里找不到的数字', () => {
        const onlyChildrenUnread = (candidate: SidebarTask) => candidate.task_id === 'unread-child';
        expect(countGroupUnreadTasks(group, onlyChildrenUnread)).toBe(0);
    });

    test('空分组返回 0', () => {
        expect(countGroupUnreadTasks({ id: 'pinned', label: 'pinned', items: [] }, () => true)).toBe(0);
    });
});

describe('countSidebarVisibleRootTasks', () => {
    test('只统计可见根任务：子任务与自动化任务不计入', () => {
        const tasks = [
            task('parent', '2026-07-29T10:00:00'),
            task('child-1', '2026-07-29T11:00:00', { parent_id: 'parent' }),
            task('child-2', '2026-07-29T11:30:00', { parent_id: 'parent' }),
            task('hidden', '2026-07-29T11:00:00', { task_name: null }),
            task('automatic', '2026-07-29T12:00:00', { internal: true })
        ];

        expect(countSidebarVisibleRootTasks(tasks)).toBe(1);
    });

    test('父任务不在列表中的孤儿子任务按根任务计入', () => {
        const tasks = [task('orphan', '2026-07-29T10:00:00', { parent_id: 'gone' })];

        expect(countSidebarVisibleRootTasks(tasks)).toBe(1);
    });
});

describe('归档任务分组', () => {
    test('归档根任务从今天/更早抽出，汇入末尾的 archived 分组', () => {
        const groups = buildSidebarTaskGroups(
            [
                task('today-task', '2026-07-29T09:00:00'),
                task('old-archived', '2026-07-20T09:00:00'),
                task('old-task', '2026-07-21T09:00:00')
            ],
            'time',
            now,
            new Set(),
            new Set(['old-archived'])
        );

        expect(groups.map(({ id, items }) => [id, items.map(({ task }) => task.task_id)])).toEqual([
            ['pinned', []],
            ['today', ['today-task']],
            ['earlier', ['old-task']],
            ['archived', ['old-archived']]
        ]);
    });

    test('归档任务带着子任务一起搬走，且不再出现在工作空间分组里', () => {
        const groups = buildSidebarTaskGroups(
            [
                task('archived', '2026-07-29T09:00:00'),
                task('child', '2026-07-29T09:05:00', { parent_id: 'archived' }),
                task('other', '2026-07-29T08:00:00', { workspace: '/work/Other' })
            ],
            'workspace',
            now,
            new Set(),
            new Set(['archived'])
        );

        // 归档任务原来所属的工作空间没有剩余普通任务，因此整个分组消失，只剩 other + archived
        expect(groups.map(({ id, items }) => [id, items.map(({ task }) => task.task_id)])).toEqual([
            ['workspace:/work/Other', ['other']],
            ['archived', ['archived']]
        ]);
        const archivedGroup = groups.find(({ id }) => id === 'archived')!;
        expect(archivedGroup.items[0].children.map(({ task_id }) => task_id)).toEqual(['child']);
    });

    test('没有归档任务时不产生空的 archived 分组', () => {
        const groups = buildSidebarTaskGroups([task('only', '2026-07-29T09:00:00')], 'time', now);

        expect(groups.map(({ id }) => id)).toEqual(['pinned', 'today', 'earlier']);
    });

    test('同一任务同时在置顶与归档集合时留在置顶分组：置顶意图更强', () => {
        const groups = buildSidebarTaskGroups(
            [task('both', '2026-07-29T09:00:00')],
            'time',
            now,
            new Set(['both']),
            new Set(['both'])
        );

        expect(groups.map(({ id, items }) => [id, items.map(({ task }) => task.task_id)])).toEqual([
            ['pinned', ['both']],
            ['today', []],
            ['earlier', []]
        ]);
        expect(groups.some(({ id }) => id === 'archived')).toBe(false);
    });

    test('归档任务不出现在最近任务快捷入口与可见计数里', () => {
        const tasks = [task('recent', '2026-07-29T11:00:00'), task('archived', '2026-07-29T11:30:00')];
        const archived = new Set(['archived']);

        expect(getSidebarRecentRootTasks(tasks, 10, archived).map(({ task_id }) => task_id)).toEqual(['recent']);
        expect(countSidebarVisibleRootTasks(tasks, archived)).toBe(1);
    });

    test('归档任务不计入收起态「有任务在跑」的角标', () => {
        const tasks = [
            task('running-archived', '2026-07-29T09:00:00', { task_status: 'running' }),
            task('running-visible', '2026-07-29T09:00:00', { task_status: 'running' })
        ];

        const running = getSidebarRunningTasks(tasks, now, new Set(['running-archived']));

        expect(running.map(({ task }) => task.task_id)).toEqual(['running-visible']);
    });
});

test('不可见父任务的归档和置顶状态覆盖可见子任务及快捷入口', () => {
    const tasks = [
        task('parent', now.toISOString(), { task_name: null }),
        task('child', now.toISOString(), { parent_id: 'parent', task_status: 'running' })
    ];
    const roots = new Set(['parent']);
    for (const view of ['time', 'workspace'] as const) {
        const groups = buildSidebarTaskGroups(tasks, view, now, new Set(), roots);
        expect(groups.filter((group) => group.items.length).map((group) => group.id)).toEqual(['archived']);
        expect(groups.at(-1)?.items.map((item) => item.task.task_id)).toEqual(['child']);
        expect(buildSidebarTaskGroups(tasks, view, now, roots)[0].items[0].task.task_id).toBe('child');
    }
    expect(getSidebarRecentRootTasks(tasks, 10, roots)).toEqual([]);
    expect(countSidebarVisibleRootTasks(tasks, roots)).toBe(0);
    expect(getSidebarRunningTasks(tasks, now, roots)).toEqual([]);
});

test('最近、反馈与侧栏计数按执行归属排除追问和子树，同名普通会话不受影响', () => {
    const ordinary = task('ordinary', '2026-01-02', { task_name: 'Report' });
    const run = task('run', '2026-01-03', { task_name: 'Report', origin: { type: 'automation' } });
    const child = task('child', '2026-01-04', { parent_id: 'run' });
    expect(getSidebarRecentRootTasks([run, child, ordinary], 10)).toEqual([ordinary]);
    expect(countSidebarVisibleRootTasks([run, child, ordinary])).toBe(1);
});
