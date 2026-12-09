// 回归：变更面板与 goal 评估进度两处「本应幂等但会反复重建」的缺陷。
//
// 1. 变更面板每个文件的折叠态原本只存在于 DOM 的 style.display 上，且 collapseId 用
//    Math.random() 生成。面板在每次数据刷新时整段 innerHTML 重建，用户折叠过的文件
//    会被全部弹回展开。修复后用路径派生的稳定 id，并按 filePath 记录折叠态。
// 2. 变更面板不在前台时宿主仍会调用 refreshChanges()（每次任务 reload、以及消息流里
//    出现文件类工具时），这些 IPC 与渲染全是白跑。
// 3. setGoalEvalProgress 之前缺少内容签名短路，同一份进度被重复下发时会整轮重建面板，
//    并把用户手动折叠的评估堆栈重新打开。
import { afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

jest.unstable_mockModule('../../../renderer/components/confirmModal.js', () => ({
    showConfirmModal: jest.fn(async () => true),
    showInfoModal: jest.fn(async () => undefined),
    showCloseDialog: jest.fn(),
    bindOverlayDismiss: jest.fn(),
    detectDarkMode: jest.fn(() => false),
    MODAL_CSS: '',
    renderIcon: jest.fn(() => ''),
    shouldConfirmOnEnter: jest.fn(() => false),
    MODAL_ANIM_DURATION_IN: 250,
    MODAL_ANIM_DURATION_OUT: 180,
    escapeModalText: (text: string) => text
}));

describe('task artifacts changes panel and goal eval progress idempotency', () => {
    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            Element: window.Element,
            HTMLTextAreaElement: window.HTMLTextAreaElement,
            HTMLButtonElement: window.HTMLButtonElement,
            CustomEvent: window.CustomEvent,
            customElements: window.customElements,
            ResizeObserver: class {
                observe() {}
                disconnect() {}
            },
            requestAnimationFrame: (callback: FrameRequestCallback) => {
                callback(0);
                return 0;
            },
            cancelAnimationFrame: () => undefined
        });
        Object.defineProperty(globalThis, 'navigator', {
            value: { languages: ['zh-CN'], language: 'zh-CN' },
            configurable: true
        });

        await jest.unstable_mockModule('../../../renderer/components/fileExplorer.ts', () => ({
            FileExplorer: class {
                onOpenInBrowser: unknown = null;
                onWorkspaceFocusLayoutChange: unknown = null;
                mount() {}
                refresh() {}
                setDirectoryBrowserVisible() {}
                stopWatchingFile() {}
                selectFile() {}
                closeEditor() {}
                openEditor() {}
                setTaskId() {}
                isEditorOpen() {
                    return false;
                }
            },
            getFileExplorerCSS: () => '',
            isHtmlFile: () => false
        }));
        await jest.unstable_mockModule('../../../renderer/browser.ts', () => ({
            EmbeddedBrowser: class {
                onTabsChanged: unknown = null;
                register() {}
                unregister() {}
                destroy() {}
                setPreviewMode() {}
                hasActiveContent() {
                    return false;
                }
            }
        }));
        await jest.unstable_mockModule('../../../renderer/theme/theme-shadow-overrides.ts', () => ({
            syncShadowHostTheme: jest.fn()
        }));

        (window as any).settingAPI = {
            loadSettingObject: async () => ({}),
            onSettingChanged: () => undefined
        };
        (window as any).taskManagerAPI = {};

        await import('../../../renderer/components/taskartifacts.ts');
    });

    afterEach(() => {
        // 移除组件让 disconnectedCallback 收掉定时器，否则 jest 无法正常退出
        for (const artifacts of document.querySelectorAll('task-artifacts')) {
            artifacts.remove();
        }
        document.body.replaceChildren();
    });

    function createArtifacts(taskId = 'task-1'): any {
        const artifacts = document.createElement('task-artifacts') as any;
        artifacts.setAttribute('task-id', taskId);
        document.body.appendChild(artifacts);
        // 直接写字段而不是走 setTaskId()：后者会启动 session memory 的 15s 轮询，
        // 测试里不需要，留着只会让进程无法退出
        artifacts._taskId = taskId;
        return artifacts;
    }

    const changesPayload = {
        totalFiles: 2,
        totalAdded: 4,
        totalRemoved: 1,
        files: [
            {
                filePath: '/workspace/a.ts',
                totalAdded: 2,
                totalRemoved: 0,
                changes: [{ toolName: 'editFile', addedLines: 2, removedLines: 0, hunks: [] }]
            },
            {
                filePath: '/workspace/b.ts',
                totalAdded: 2,
                totalRemoved: 1,
                changes: [{ toolName: 'editFile', addedLines: 2, removedLines: 1, hunks: [] }]
            }
        ]
    };

    test('变更文件折叠态在面板重建后保持', async () => {
        const artifacts = createArtifacts();
        const getTaskChanges = jest.fn(async () => changesPayload);
        (window as any).taskManagerAPI = { getTaskChanges };

        artifacts.switchToTab('changes');
        await artifacts.refreshChanges({ force: true });
        await new Promise((resolve) => setTimeout(resolve, 0));

        const panel = () => artifacts.shadowRoot.querySelector('.tab-content[data-tab="changes"]');
        const headerFor = (path: string) => panel().querySelector(`.changes-file-header[data-file-path="${path}"]`);
        const bodyFor = (path: string) => {
            const id = headerFor(path)?.dataset.collapseId;
            return id ? panel().querySelector(`#${id}`) : null;
        };

        expect(bodyFor('/workspace/a.ts').style.display).not.toBe('none');

        // 用户折叠第一个文件
        headerFor('/workspace/a.ts').dispatchEvent(new window.Event('click', { bubbles: true }));
        expect(bodyFor('/workspace/a.ts').style.display).toBe('none');

        // 数据刷新触发整段重建
        await artifacts.refreshChanges({ force: true });
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(bodyFor('/workspace/a.ts')).not.toBeNull();
        expect(bodyFor('/workspace/a.ts').style.display).toBe('none');
        // 未操作过的文件仍然展开
        expect(bodyFor('/workspace/b.ts').style.display).not.toBe('none');
    });

    test('不在 changes tab 时不拉取也不渲染变更数据', async () => {
        const artifacts = createArtifacts();
        const getTaskChanges = jest.fn(async () => changesPayload);
        (window as any).taskManagerAPI = { getTaskChanges };

        // 默认停在 task-plan / workspace，不主动切到 changes
        await artifacts.refreshChanges();
        expect(getTaskChanges).not.toHaveBeenCalled();
        // 记录为过期，切回 changes tab 时补拉
        expect(artifacts._changesStale).toBe(true);
    });

    test('同一份评估进度重复下发时不再重建面板', () => {
        const artifacts = createArtifacts();
        artifacts.setGoalState({
            id: 'goal-1',
            status: 'active',
            revision: 1,
            objective: '目标'
        });
        const controller = artifacts._goalController;
        const render = jest.spyOn(artifacts, '_renderTaskPlanPanel');
        const progress = { phase: 'running', goalId: 'goal-1', goalRevision: 1, message: '评估中' };

        controller.setGoalEvalProgress(progress);
        const firstCount = render.mock.calls.length;
        expect(firstCount).toBeGreaterThan(0);

        // 完全相同的内容再下发一次：签名未变，跳过后不应新增重建
        controller.setGoalEvalProgress({ ...progress });
        expect(render.mock.calls.length).toBe(firstCount);

        // 内容真的变化时仍然重建
        controller.setGoalEvalProgress({ ...progress, message: '评估中（第 2 步）' });
        expect(render.mock.calls.length).toBeGreaterThan(firstCount);
    });

    test('refreshWorkspace 被 Office 关闭弹窗推迟时不记录已刷新标记', () => {
        const artifacts = createArtifacts();
        const refresh = jest.spyOn(artifacts._fileExplorer, 'refresh').mockReturnValue(false);

        artifacts.refreshWorkspace('/workspace');

        expect(refresh).toHaveBeenCalledWith('/workspace');
        // 刷新被推迟（未真正执行）：不能记标记，否则用户取消关闭后同名 workspace
        // 的后续刷新会被永久跳过，目录树停在旧状态
        expect(artifacts._workspaceRefreshedFor).toBeNull();

        // 下一次同名请求仍必须真正走 refresh
        artifacts.refreshWorkspace('/workspace');
        expect(refresh).toHaveBeenCalledTimes(2);
        refresh.mockRestore();
    });

    test('refreshWorkspace 真正落地后才记录标记，同名重复调用被跳过', () => {
        const artifacts = createArtifacts();
        const refresh = jest.spyOn(artifacts._fileExplorer, 'refresh').mockReturnValue(true);

        artifacts.refreshWorkspace('/workspace');
        expect(artifacts._workspaceRefreshedFor).toBe('/workspace');

        artifacts.refreshWorkspace('/workspace');
        expect(refresh).toHaveBeenCalledTimes(1);

        // 换 workspace 时必须重新刷新
        artifacts.refreshWorkspace('/other');
        expect(refresh).toHaveBeenCalledTimes(2);
        expect(artifacts._workspaceRefreshedFor).toBe('/other');
        refresh.mockRestore();
    });

    test('无 workspace 的刷新不能冒充成「已按任务 workspace 刷过」', () => {
        const artifacts = createArtifacts();
        const refresh = jest.spyOn(artifacts._fileExplorer, 'refresh').mockReturnValue(true);

        // 先按任务工作空间刷新
        artifacts.refreshWorkspace('/wsA');
        expect(refresh).toHaveBeenCalledTimes(1);

        // 宿主尚未拿到任务工作空间，传了 undefined：实际刷新的是全局工作空间，
        // 与 /wsA 不是同一个目录，标记不能记成 /wsA
        artifacts.refreshWorkspace(undefined);
        expect(refresh).toHaveBeenCalledTimes(2);
        expect(artifacts._workspaceRefreshedFor).toBeNull();

        // 此后真正请求 /wsA 时必须真正重刷，不能被上面的 undefined 刷新短路掉
        artifacts.refreshWorkspace('/wsA');
        expect(refresh).toHaveBeenCalledTimes(3);
        refresh.mockRestore();
    });

    test('同名 workspace 被短路跳过刷新时，终端上下文仍然每次都同步', () => {
        const artifacts = createArtifacts();
        const refresh = jest.spyOn(artifacts._fileExplorer, 'refresh').mockReturnValue(true);
        const syncTerminal = jest.spyOn(artifacts, '_syncTaskTerminal');

        artifacts.refreshWorkspace('/workspace');
        expect(syncTerminal).toHaveBeenCalledTimes(1);

        // 第二次调用会被重复刷新短路，但终端上下文同步不能跟着被跳过：
        // 面板可能刚被重建过，终端还停在旧上下文上，只有这条路径能把它补回来
        artifacts.refreshWorkspace('/workspace');
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(syncTerminal).toHaveBeenCalledTimes(2);

        // 换 workspace 时同样先同步终端
        artifacts.refreshWorkspace('/other');
        expect(syncTerminal).toHaveBeenCalledTimes(3);
        refresh.mockRestore();
    });

    test('折叠态回填后「全部折叠/展开」按钮文案与实际动作一致', async () => {
        const artifacts = createArtifacts();
        const getTaskChanges = jest.fn(async () => changesPayload);
        (window as any).taskManagerAPI = { getTaskChanges };

        artifacts.switchToTab('changes');
        await artifacts.refreshChanges({ force: true });
        await new Promise((resolve) => setTimeout(resolve, 0));

        const panel = () => artifacts.shadowRoot.querySelector('.tab-content[data-tab="changes"]');
        const toggleBtn = () => panel().querySelector('.changes-toggle-all-btn');
        const headerFor = (path: string) => panel().querySelector(`.changes-file-header[data-file-path="${path}"]`);
        const bodyFor = (path: string) => {
            const id = headerFor(path)?.dataset.collapseId;
            return id ? panel().querySelector(`#${id}`) : null;
        };

        // 初始全部展开：按钮应提示「全部折叠」
        const collapseAllText = toggleBtn().textContent;
        expect(collapseAllText).toBeTruthy();

        // 用户折叠一个文件后重建：折叠态被回填，按钮文案必须翻成「全部展开」
        headerFor('/workspace/a.ts').dispatchEvent(new window.Event('click', { bubbles: true }));
        await artifacts.refreshChanges({ force: true });
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(bodyFor('/workspace/a.ts').style.display).toBe('none');
        const expandAllText = toggleBtn().textContent;
        expect(expandAllText).not.toBe(collapseAllText);

        // 关键：此时点按钮执行的是「全部展开」，文案必须与之一致
        toggleBtn().dispatchEvent(new window.Event('click', { bubbles: true }));
        expect(bodyFor('/workspace/a.ts').style.display).not.toBe('none');
        expect(bodyFor('/workspace/b.ts').style.display).not.toBe('none');
        expect(toggleBtn().textContent).toBe(collapseAllText);
    });

    test('changes 拉取失败时保留过期标记，切回后仍会重试', async () => {
        const artifacts = createArtifacts();
        const getTaskChanges = jest.fn(async () => {
            throw new Error('ipc failed');
        });
        (window as any).taskManagerAPI = { getTaskChanges };

        // 非前台时被跳过，标记为过期
        await artifacts.refreshChanges();
        expect(artifacts._changesStale).toBe(true);

        // 切到 changes tab 触发补拉，但这次 IPC 失败
        artifacts.switchToTab('changes');
        await new Promise((resolve) => setTimeout(resolve, 0));

        // 失败不能把过期标记清掉，否则面板永远停在旧数据上不再重试
        expect(artifacts._changesStale).toBe(true);
        const callsAfterFailure = getTaskChanges.mock.calls.length;

        // 再次切到 changes：仍应重试
        artifacts.switchToTab('workspace');
        artifacts.switchToTab('changes');
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(getTaskChanges.mock.calls.length).toBeGreaterThan(callsAfterFailure);
    });

    test('乱序返回的旧请求不会覆盖新数据，也不会清掉过期标记', async () => {
        const artifacts = createArtifacts();

        // 两次 IPC 由「先发出的先挂起」控制：reload 与文件工具完成各触发一次刷新，
        // 主进程回包顺序并不保证与请求顺序一致。
        let releaseFirst: (value: unknown) => void = () => undefined;
        const firstPending = new Promise((resolve) => {
            releaseFirst = resolve;
        });
        const newerPayload = {
            totalFiles: 1,
            totalAdded: 9,
            totalRemoved: 0,
            files: [
                {
                    filePath: '/workspace/newer.ts',
                    totalAdded: 9,
                    totalRemoved: 0,
                    changes: [{ toolName: 'editFile', addedLines: 9, removedLines: 0, hunks: [] }]
                }
            ]
        };
        const getTaskChanges = jest
            .fn()
            .mockImplementationOnce(() => firstPending)
            .mockResolvedValueOnce(newerPayload);
        (window as any).taskManagerAPI = { getTaskChanges };

        // 直接停在 changes tab：走 switchToTab 会先自动补拉一次，把那两个 mock 提前耗掉
        artifacts._activeTab = 'changes';
        // 第一次请求挂起，第二次（更新的请求）先返回并落地
        const firstCall = artifacts.refreshChanges({ force: true });
        const secondCall = artifacts.refreshChanges({ force: true });
        await secondCall;
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(artifacts._changesData.files[0].filePath).toBe('/workspace/newer.ts');

        // 迟到的旧结果必须被丢弃，不能把面板倒回旧数据
        releaseFirst(changesPayload);
        await firstCall;
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(artifacts._changesData.files[0].filePath).toBe('/workspace/newer.ts');
        expect(artifacts._changesStale).toBe(false);
    });

    test('一次成功拉取后再失败，过期标记必须重新置位', async () => {
        const artifacts = createArtifacts();
        // 首次成功 → 标记清除；随后失败 → 标记必须重新置位
        const getTaskChanges = jest
            .fn()
            .mockResolvedValueOnce(changesPayload)
            .mockRejectedValue(new Error('ipc failed'));
        (window as any).taskManagerAPI = { getTaskChanges };

        artifacts.switchToTab('changes');
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(artifacts._changesStale).toBe(false);

        // 某个文件工具完成后再刷新：这次失败
        await artifacts.refreshChanges({ force: true });
        // 若失败时不清回 true，后续切 tab 会认为数据是新的，永远不再补拉
        expect(artifacts._changesStale).toBe(true);

        const callsBeforeSwitch = getTaskChanges.mock.calls.length;
        artifacts.switchToTab('workspace');
        artifacts.switchToTab('changes');
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(getTaskChanges.mock.calls.length).toBeGreaterThan(callsBeforeSwitch);
    });

    test('评估进度被内部清空后，同内容再次下发仍会生效', () => {
        const artifacts = createArtifacts();
        artifacts.setGoalState({
            id: 'goal-3',
            status: 'active',
            revision: 1,
            objective: '目标'
        });
        const controller = artifacts._goalController;
        const progress = { phase: 'start', goalId: 'goal-3', goalRevision: 1 };

        controller.setGoalEvalProgress(progress);
        expect(controller._goalEvalProgress).not.toBeNull();

        // 评估结果已落库：setGoalState 内部会把内存进度清空
        artifacts.setGoalState({
            id: 'goal-3',
            status: 'active',
            revision: 1,
            objective: '目标',
            lastEvaluation: { phase: 'end', status: 'passed' } as any
        });
        expect(controller._goalEvalProgress).toBeNull();

        // 此时内容完全相同的进度再次下发（流式回调与轮询都会重复下发）：
        // 签名缓存若不随内部清空一起失效，这次就会被短路吞掉，面板永远没有进度。
        controller.setGoalEvalProgress({ ...progress });
        expect(controller._goalEvalProgress).not.toBeNull();
    });

    test('用户手动折叠的评估堆栈不会被后续进度重新展开（走真实渲染路径）', () => {
        const artifacts = createArtifacts();
        artifacts.setGoalState({
            id: 'goal-2',
            status: 'active',
            revision: 1,
            objective: '目标'
        });
        const controller = artifacts._goalController;

        controller.setGoalEvalProgress({ phase: 'start', goalId: 'goal-2', goalRevision: 1 });
        const panel = () => artifacts.shadowRoot.querySelector('.tab-content[data-tab="task-plan"]');
        const stack = () => panel().querySelector('details.goal-eval-stack');
        expect(stack()).not.toBeNull();
        expect(stack().hasAttribute('open')).toBe(true);

        // 用户在 DOM 上收起评估堆栈
        stack().removeAttribute('open');

        // 新的一步评估到来：渲染前会从 DOM 记回折叠态，因此必须保持收起
        controller.setGoalEvalProgress({ phase: 'start', goalId: 'goal-2', goalRevision: 1, message: '下一步' });

        expect(stack().hasAttribute('open')).toBe(false);
    });
});
