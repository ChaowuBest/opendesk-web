// 回归：openTask 是所有打开任务路径的单一入口（侧边栏/主页/iframe/主进程命令等），
// 入口必须拦截非法 taskId（undefined 序列化成的字符串 "undefined"、空串、非字符串类型），
// 统一回退到主页语义，避免其创建 task_id 非法的 task-view 后 getFullTask 报
// "task undefined not found" 卡白屏（主页首条消息 bug 的同类防御）。
// 测试参照 startup-shell.test.ts：vm 抽取 index.html 内联脚本，注入最小宿主桩。
import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { automationTaskIds } from '../../../common/automation.js';

const rendererHtml = readFileSync(new URL('../../../renderer/index.html', import.meta.url), 'utf8');

function sourceBetween(source: string, start: string, end: string): string {
    const startIndex = source.indexOf(start);
    const endIndex = source.indexOf(end, startIndex);
    expect(startIndex).toBeGreaterThanOrEqual(0);
    expect(endIndex).toBeGreaterThan(startIndex);
    return source.slice(startIndex, endIndex);
}

function makeElementStub(tag: string, createdViews: any[]): any {
    const el: any = {
        tagName: tag,
        style: { cssText: '' },
        attributes: {} as Record<string, string>,
        setAttribute(name: string, value: string) {
            this.attributes[name] = String(value);
        },
        removeAttribute(name: string) {
            delete this.attributes[name];
        },
        getAttribute(name: string) {
            return this.attributes[name] ?? null;
        },
        hasAttribute(name: string) {
            return name in this.attributes;
        },
        listeners: {} as Record<string, (ev?: unknown) => void>,
        addEventListener(name: string, fn: (ev?: unknown) => void) {
            (this.listeners[name] ||= []).push(fn);
            // content-loading-view 等待 task-view 的首屏就绪信号；桩视图直接就绪，
            // 让 openTask 的 await contentReady 立即通过
            if (name === 'task-view-content-ready') fn();
        },
        removeEventListener() {},
        appendChild() {},
        remove() {}
    };
    if (tag === 'task-view') {
        el.isConnected = true;
        el.markViewShown = () => undefined;
        el.reloadCount = 0;
        el.refreshTaskMemoryIfNeeded = jest.fn(async (_signal, reloadSnapshot) => {
            if (reloadSnapshot) el.reloadCount += 1;
        });
        createdViews.push(el);
    }
    return el;
}

/**
 * 记录宿主里仍挂起的定时器。
 *
 * 回归：openTask 的首屏占位用「就绪信号 + 10s 超时兜底」双保险，早期实现
 * 在信号先到时没有 clearTimeout 兜底定时器，每打开一个任务就残留一个 10s
 * 定时器（Node 侧表现为 worker/测试进程迟迟不退出）。
 */
function createTimerTracker() {
    const pending = new Map<ReturnType<typeof setTimeout>, number>();
    return {
        setTimeout: ((fn: (...args: any[]) => void, delay?: number, ...args: any[]) => {
            const timer = setTimeout(
                () => {
                    pending.delete(timer);
                    fn(...args);
                },
                delay,
                ...args
            );
            pending.set(timer, Number(delay ?? 0));
            return timer;
        }) as typeof setTimeout,
        clearTimeout: ((timer: any) => {
            pending.delete(timer);
            clearTimeout(timer);
        }) as typeof clearTimeout,
        pendingDelays: () => [...pending.values()]
    };
}

function makeShell(
    createdViews: any[],
    errors: string[],
    timers = createTimerTracker(),
    createdElements: any[] = []
): vm.Context {
    const document: any = Object.assign(new EventTarget(), {
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: (tag: string) => {
            const el = makeElementStub(tag, createdViews);
            createdElements.push(el);
            return el;
        }
    });
    const shell = vm.createContext({
        document,
        console: { error: (msg: string) => errors.push(msg) },
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        Date,
        Promise,
        AbortController,
        Object,
        CustomEvent,
        window: {
            applicationRegistryAPI: {
                ensureFullyLoaded: async () => undefined,
                call: async () => undefined
            }
        }
    });
    vm.runInContext(
        `
        var nonAppSlot = { appendChild() {}, style: { display: '' }, parentElement: null };
        var appFramesContainer = { style: { display: '' } };
        var taskViewCache = {};
        var taskViewLastAccess = {};
        var currentNonAppContent = '';
        var currentOpenAppBundleName = null;
        // 侧边栏高亮桩：openTask 的每条返回路径都必须同步高亮
        var mainSidebarStub = {
            currentTaskId: null,
            revealOptions: null,
            _updateTaskHighlight(taskId, options) {
                this.currentTaskId = taskId;
                this.revealOptions = options;
            }
        };
        function ensureSlots() {}
        function hideAllNonAppChildren() {}
        function clearNonTaskContent() {}
        function closeAllEditorOverlays() {}
        function finishAppLaunchLoading() {}
        function showNonApp() {}
        function sweepExcessTaskViews() {}
        function openHomePage() {}
        var disabledFeatureIds = {};
        `,
        shell
    );
    vm.runInContext(
        sourceBetween(rendererHtml, 'function isTaskViewVisibleInForeground(', 'async function needsWizard() {'),
        shell
    );
    vm.runInContext(
        sourceBetween(rendererHtml, 'function removeTaskViewCache(', 'function clearAllTaskViewCache('),
        shell
    );
    vm.runInContext(
        sourceBetween(rendererHtml, 'async function ensureTaskViewExists(', 'window.globalControlAPI ='),
        shell
    );
    // 高亮桩必须在脚本执行后才接上，否则会被上面注入的同名变量初始化覆盖
    document.getElementById = (id: string) =>
        id === 'main-sidebar' ? vm.runInContext('mainSidebarStub', shell) : null;
    return shell;
}

describe('index.html openTask entry guard', () => {
    test('非法 taskId（undefined 字符串/空串/非字符串）不创建 task-view，并记录错误', async () => {
        for (const bad of ['undefined', '', 123, undefined]) {
            const createdViews: any[] = [];
            const errors: string[] = [];
            const shell = makeShell(createdViews, errors);

            await (shell as any).openTask(bad);

            expect(createdViews).toHaveLength(0);
            // 非 null 的非法值必须在入口报错，便于调用方定位传参 bug
            expect(errors.length).toBeGreaterThan(0);
        }
    });

    test('null 仍是合法的主页语义，不报错也不创建 task-view', async () => {
        const createdViews: any[] = [];
        const errors: string[] = [];
        const shell = makeShell(createdViews, errors);

        await (shell as any).openTask(null);

        expect(createdViews).toHaveLength(0);
        expect(errors).toHaveLength(0);
    });

    test('合法 taskId 正常创建 task-view 并写入 task_id 与缓存', async () => {
        const createdViews: any[] = [];
        const errors: string[] = [];
        const shell = makeShell(createdViews, errors);

        await (shell as any).openTask('task_real_1');
        await (shell as any).openTask('task_real_2');

        expect(createdViews).toHaveLength(2);
        expect(createdViews[0].attributes['task_id']).toBe('task_real_1');
        expect(createdViews[1].attributes['task_id']).toBe('task_real_2');
        const cacheKeys: string[] = JSON.parse(
            (await vm.runInContext('JSON.stringify(Object.keys(taskViewCache))', shell)) as string
        );
        expect(cacheKeys).toEqual(['task_real_1', 'task_real_2']);
        expect(errors).toHaveLength(0);
    });

    test('首屏就绪后不残留 10s 超时兜底定时器', async () => {
        const timers = createTimerTracker();
        const createdViews: any[] = [];
        const errors: string[] = [];
        const shell = makeShell(createdViews, errors, timers);

        await (shell as any).openTask('task_timer_1');

        // 桩视图在 addEventListener 阶段就派发 task-view-content-ready，
        // 兜底定时器必须被收掉，否则每开一个任务就残留一个 10s 定时器
        expect(timers.pendingDelays()).not.toContain(10000);
    });

    test('重复点击当前已打开的任务：不挂加载占位、不重复 reload', async () => {
        const createdViews: any[] = [];
        const createdElements: any[] = [];
        const errors: string[] = [];
        const shell = makeShell(createdViews, errors, createTimerTracker(), createdElements);

        await (shell as any).openTask('task_same_1');
        const loadingCountAfterFirstOpen = createdElements.filter((el) => el.tagName === 'content-loading-view').length;
        expect(loadingCountAfterFirstOpen).toBe(1);
        expect(createdViews).toHaveLength(1);

        // 视图已在前台：再次点击同一任务行不应产生新的加载占位，也不该重新 reload
        await (shell as any).openTask('task_same_1');

        const loadingCountAfterSecondOpen = createdElements.filter(
            (el) => el.tagName === 'content-loading-view'
        ).length;
        expect(loadingCountAfterSecondOpen).toBe(1);
        expect(createdViews).toHaveLength(1);
        expect(createdViews[0].reloadCount).toBe(0);
        // 高亮仍要同步到位，短路不能把侧边栏活跃态丢掉
        const sidebarStub = vm.runInContext('mainSidebarStub', shell) as any;
        expect(sidebarStub.currentTaskId).toBe('task_same_1');
        expect(sidebarStub.revealOptions).toEqual({ revealCurrentTask: true, openedAt: expect.any(Number) });
        expect(errors).toHaveLength(0);
    });

    test('only supplies a completion read timestamp for a visible foreground task view', async () => {
        const createdViews: any[] = [];
        const shell = makeShell(createdViews, []);
        await shell.openTask('cached');
        await shell.openTask('other');
        createdViews[0].style.display = 'none';
        expect(createdViews[0].isConnected).toBe(true);
        shell.syncSidebarTaskHighlight('cached', Date.now());
        expect(shell.mainSidebarStub.revealOptions.openedAt).toBeUndefined();
        await shell.openTask('cached');
        expect(shell.mainSidebarStub.revealOptions.openedAt).toEqual(expect.any(Number));
    });

    test('reopening the visible task asks its view to check whether the main process still has the conversation', async () => {
        const createdViews: any[] = [];
        const shell = makeShell(createdViews, []);
        await shell.openTask('visible-task');
        const refresh = jest.fn(async () => undefined);
        createdViews[0].refreshTaskMemoryIfNeeded = refresh;

        await shell.openTask('visible-task');
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    test('重复点击当前已打开的任务仍刷新最近访问时间', async () => {
        const createdViews: any[] = [];
        const errors: string[] = [];
        const shell = makeShell(createdViews, errors, createTimerTracker(), []);

        await (shell as any).openTask('task_lru_1');
        const firstAccess = await vm.runInContext('taskViewLastAccess["task_lru_1"]', shell);
        expect(typeof firstAccess).toBe('number');

        // 会话内让时间必定推进，避免同毫秒内无法区分
        await new Promise((resolve) => setTimeout(resolve, 5));

        // 视图已在前台：短路路径同样要记一次访问，否则 LRU 的最近访问时间停在旧值
        await (shell as any).openTask('task_lru_1');
        const secondAccess = await vm.runInContext('taskViewLastAccess["task_lru_1"]', shell);
        expect(secondAccess).toBeGreaterThan(firstAccess);
        expect(errors).toHaveLength(0);
    });

    test('视图已被隐藏（切到别的任务/后台）时仍走完整载入流程补齐更新', async () => {
        const createdViews: any[] = [];
        const createdElements: any[] = [];
        const errors: string[] = [];
        const shell = makeShell(createdViews, errors, createTimerTracker(), createdElements);

        await (shell as any).openTask('task_bg_1');
        await (shell as any).openTask('task_bg_2');
        // 回到第一个任务：它是缓存视图且不在前台，必须 reload 补齐后台期间的更新
        await (shell as any).openTask('task_bg_1');

        expect(createdViews[0].reloadCount).toBe(1);
        expect(createdViews[0].refreshTaskMemoryIfNeeded).toHaveBeenCalledWith(expect.anything(), true);
        const loadingCount = createdElements.filter((el) => el.tagName === 'content-loading-view').length;
        expect(loadingCount).toBe(3);
    });

    test('回首页后，等待应用加载的子任务请求不能重新挂载页面', async () => {
        const createdViews: any[] = [];
        const shell = makeShell(createdViews, []);
        let finishLoading!: () => void;
        shell.window.applicationRegistryAPI.ensureFullyLoaded = () =>
            new Promise<void>((resolve) => {
                finishLoading = resolve;
            });
        const opening = shell.openTask('deleted-child');
        await shell.openTask(null);
        shell.removeTaskViewCache('deleted-child', true);
        finishLoading();
        await opening;

        expect(createdViews).toHaveLength(0);
        expect(shell.currentNonAppContent).toBe('home');
        expect(shell.mainSidebarStub.currentTaskId).toBeNull();
    });

    test.each([
        ['openWizard', 'wizard'],
        ['openSettingEditor', 'setting'],
        ['openAdvancedSettingEditor', 'setting'],
        ['openLogView', 'logview'],
        ['openPersonalCenter', 'personal-center'],
        ['openMemory', 'memory']
    ])('%s cancels a pending task navigation', async (method, destination) => {
        const createdViews: any[] = [];
        const shell = makeShell(createdViews, []);
        const entry = sourceBetween(
            rendererHtml,
            '                openWizard: function',
            '                openTask: openTask'
        );
        vm.runInContext('var returnFromWizard, getWizardReturnLabel; var navigation = {' + entry + '};', shell);
        let finishLoading!: () => void;
        shell.window.applicationRegistryAPI.ensureFullyLoaded = () =>
            new Promise<void>((resolve) => {
                finishLoading = resolve;
            });

        const opening = shell.openTask('pending');
        shell.navigation[method]();
        finishLoading();
        await opening;

        expect(createdViews).toHaveLength(0);
        expect(shell.currentNonAppContent).toBe(destination);
    });

    test('驱逐仍在等待首屏就绪的子任务会回首页并释放等待计时器', async () => {
        const timers = createTimerTracker();
        const shell = makeShell([], [], timers);
        const createElement = shell.document.createElement;
        let ready!: () => void;
        let signalMounted!: () => void;
        const mounted = new Promise<void>((resolve) => {
            signalMounted = resolve;
        });
        shell.document.createElement = (tag: string) => {
            const el = createElement(tag);
            if (tag === 'task-view') {
                el.addEventListener = (name: string, callback: () => void) => {
                    if (name === 'task-view-content-ready') {
                        ready = callback;
                        signalMounted();
                    }
                };
            }
            return el;
        };
        const opening = shell.openTask('deleted-child');
        await mounted;
        shell.removeTaskViewCache('deleted-child', true);
        ready();
        await opening;

        expect(shell.currentNonAppContent).toBe('home');
        expect(shell.mainSidebarStub.currentTaskId).toBeNull();
        expect(shell.taskViewCache['deleted-child']).toBeUndefined();
        expect(timers.pendingDelays()).not.toContain(10000);
    });

    test('a delayed application open cannot replace the more recently opened task', async () => {
        const shell = makeShell([], []);
        const entry = sourceBetween(
            rendererHtml,
            '                openApplication: async function',
            '            // 监听应用列表变更'
        );
        vm.runInContext(
            `
            var appFrameCache = {};
            var appLaunchLoadingEl = null;
            function isAppFrameReady() { return false; }
            function startAppLaunchLoading() {}
            function isExternalApplication() { return false; }
            function resolveAppFrameSrc() { return 'app.html'; }
            function syncThemeToAppFrame() {}
            function showAppFrames() { currentNonAppContent = null; }
            appFramesContainer.appendChild = function () {};
            var navigation = {${entry}
            `,
            shell
        );
        let finishApplication!: () => void;
        shell.ensureApplicationReady = () =>
            new Promise<void>((resolve) => {
                finishApplication = resolve;
            });
        shell.window.applicationRegistryAPI.getApplicationGUIConfig = async () => null;

        const app = shell.navigation.openApplication('skillmgr');
        await shell.openTask('newer-task');
        finishApplication();
        await app;

        expect(shell.currentNonAppContent).toBe('task:newer-task');
        expect(shell.appFrameCache.skillmgr).toBeUndefined();
    });

    test('an application update check does not reopen an app after the user leaves it', async () => {
        const shell = makeShell([], []);
        let onApplicationListChanged!: () => Promise<void>;
        let resolveConfig!: (config: object) => void;
        const reopened: string[] = [];
        const openApplication = (bundleName: string) => reopened.push(bundleName);
        shell.window.globalControlAPI = { openApplication };
        shell.window.applicationRegistryAPI.onApplicationListChanged = (callback: () => Promise<void>) => {
            onApplicationListChanged = callback;
        };
        shell.window.applicationRegistryAPI.getApplicationGUIConfig = () =>
            new Promise<object>((resolve) => {
                resolveConfig = resolve;
            });
        vm.runInContext(
            `
            var appFrameCache = { skillmgr: document.createElement('iframe') };
            currentOpenAppBundleName = 'skillmgr';
            function resolveAppFrameSrc() { return 'app-v2.html'; }
            ` +
                sourceBetween(
                    rendererHtml,
                    '            // 监听应用列表变更',
                    '            function closeDisabledApplicationFrames'
                ),
            shell
        );

        const check = onApplicationListChanged();
        await shell.openTask('newer-task');
        resolveConfig({});
        await check;

        expect(shell.currentNonAppContent).toBe('task:newer-task');
        expect(shell.appFrameCache.skillmgr).toBeDefined();
        expect(reopened).toEqual([]);
    });

    test('an experimental app settings check cannot take the user away from a newer task', async () => {
        const shell = makeShell([], []);
        let onSettingChanged!: (settings: object) => Promise<void>;
        let resolveConfig!: (config: object) => void;
        shell.window.settingAPI = {
            onSettingChanged(callback: (settings: object) => Promise<void>) {
                onSettingChanged = callback;
            }
        };
        shell.window.applicationRegistryAPI.getApplicationGUIConfig = () =>
            new Promise<object>((resolve) => {
                resolveConfig = resolve;
            });
        vm.runInContext(
            `
            var appFrameCache = { agentoffice: document.createElement('iframe') };
            var appLocaleRefresher = { recordLocale() {} };
            currentOpenAppBundleName = 'agentoffice';
            function isExperimentalApplicationEnabled() { return false; }
            openHomePage = function () { currentNonAppContent = 'home'; };
            ` + sourceBetween(rendererHtml, '            // 监听 setting locale', '            // 语言包安装'),
            shell
        );

        const check = onSettingChanged({});
        await shell.openTask('newer-task');
        resolveConfig({ isExperimental: true });
        await check;

        expect(shell.currentNonAppContent).toBe('task:newer-task');
    });

    test('a late startup wizard check does not replace a task opened in the meantime', async () => {
        const shell = makeShell([], []);
        let resolveWizard!: (needs: boolean) => void;
        const opened: string[] = [];
        shell.window.globalControlAPI = { openWizard: () => opened.push('wizard') };
        shell.needsWizard = () =>
            new Promise<boolean>((resolve) => {
                resolveWizard = resolve;
            });
        vm.runInContext(
            sourceBetween(
                rendererHtml,
                '            function checkWizardForCurrentNavigation(',
                '            function openHomePage('
            ),
            shell
        );
        vm.runInContext(sourceBetween(rendererHtml, '            // 初始化时检查是否需要引导', '        })();'), shell);

        await shell.openTask('newer-task');
        resolveWizard(true);
        await Promise.resolve();

        expect(opened).toEqual([]);
    });

    test('删除任务会作废尚未挂载的后台视图请求', async () => {
        const createdViews: any[] = [];
        const shell = makeShell(createdViews, []);
        let finishLoading!: () => void;
        shell.window.applicationRegistryAPI.ensureFullyLoaded = () =>
            new Promise<void>((resolve) => {
                finishLoading = resolve;
            });
        const opening = shell.ensureTaskViewExists('deleted-child');
        const duplicate = shell.ensureTaskViewExists('deleted-child');
        shell.removeTaskViewCache('deleted-child', true);
        finishLoading();
        await Promise.all([opening, duplicate]);

        expect(createdViews).toHaveLength(0);
        expect(shell.taskViewCache['deleted-child']).toBeUndefined();
    });
});

test.each([
    ['侧栏已有快照', undefined],
    ['冷启动', { origin: { type: 'automation' } }],
    ['冷启动的早期记忆任务', { internal: true, task_name: '[记忆更新] 长期记忆' }]
] as const)('%s 的通知只打开对应自动化，不生成普通任务视图', async (_, task) => {
    const views: any[] = [];
    const shell = makeShell(views, []);
    const openApplication = jest.fn();
    shell.window.globalControlAPI = { openApplication };
    shell.mainSidebarStub.isAutomationTask = () => (task ? undefined : true);
    shell.automationTaskIds = automationTaskIds;
    if (task) shell.window.taskManagerAPI = { getTaskList: async () => [{ task_id: 'scheduled', ...task }] };
    await shell.openTask('scheduled');
    expect(openApplication).toHaveBeenCalledWith('todomgr', { automationTaskId: 'scheduled' });
    expect(views).toHaveLength(0);
});

test('清空普通任务缓存保留正在使用的自动化浏览器宿主', async () => {
    const shell = makeShell([], []);
    vm.runInContext(
        sourceBetween(rendererHtml, 'function clearAllTaskViewCache(', 'function sweepStaleTaskViews('),
        shell
    );
    shell.mainSidebarStub.isAutomationTask = (id: string) => id === 'scheduled';
    await shell.ensureTaskViewExists('scheduled');
    const host = shell.taskViewCache.scheduled;
    expect(host).toBeDefined();
    shell.clearAllTaskViewCache();
    expect(shell.taskViewCache.scheduled).toBe(host);
});
