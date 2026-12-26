import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { enUs as rendererEnUs } from '../../../locale/en-us.js';
import { zhCn as rendererZhCn } from '../../../locale/zh-cn.js';

/**
 * 插件通过 ctx.features.disableFeature 禁用 memory / filesystem 特性后，
 * 侧边栏底部工具栏的记忆与文件系统入口必须隐藏；禁用解除后恢复。
 *
 * 状态统一走 features:changed 推送路径驱动（与生产一致：features.js 只在首次
 * 初始化时拉取一次 getState，之后的变更全部依赖主进程推送）。
 */
describe('侧边栏底部工具栏特性门控', () => {
    let sidebar: HTMLElement & { reloadApplicationList(): Promise<void> };
    let apps: Array<{ bundleName: string; name: string; showIcon?: boolean }>;

    interface FeatureStateFixture {
        disabledFeatures: string[];
        disabledApplications: string[];
    }

    let featuresState: FeatureStateFixture;
    let featuresPushListeners: Set<(state: FeatureStateFixture) => void>;

    const findToolbarButton = (id: string) => sidebar.querySelector<HTMLElement>(`[id^="${id}-"]`);

    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            CustomEvent: window.CustomEvent,
            Event: window.Event,
            customElements: window.customElements,
            requestAnimationFrame: () => 0,
            MutationObserver: class {
                observe() {}
                disconnect() {}
            },
            ResizeObserver: class {
                observe() {}
                unobserve() {}
                disconnect() {}
            },
            localStorage: {
                getItem: () => null,
                setItem: () => undefined,
                removeItem: () => undefined
            }
        });
        featuresPushListeners = new Set();
        featuresState = { disabledFeatures: [], disabledApplications: [] };
        window.featuresAPI = {
            getState: async () => featuresState,
            onChanged: (listener: (state: FeatureStateFixture) => void) => {
                featuresPushListeners.add(listener);
                return () => featuresPushListeners.delete(listener);
            }
        } as never;
        window.taskManagerAPI = {
            getTaskList: async () => [],
            subscribeTaskListUpdate: async () => () => undefined,
            log: () => undefined
        } as never;
        window.applicationRegistryAPI = {
            getApplicationList: async () => apps,
            call: async () => undefined,
            callMainWorld: async () => undefined,
            subscribeEvent: async () => () => undefined,
            onApplicationListChanged: () => () => undefined
        } as never;
        window.settingAPI = {
            loadSettingObject: async () => ({}),
            onSettingChanged: () => () => undefined
        } as never;
        window.globalControlAPI = {
            openMemory: () => undefined,
            openApplication: () => undefined,
            openSettingEditor: () => undefined
        } as never;
        await import('../../../renderer/components/sidebar.js');
        await import('../../../renderer/components/notification.js');
    });

    beforeEach(() => {
        document.body.innerHTML = '';
        featuresState = { disabledFeatures: [], disabledApplications: [] };
        apps = [];
        sidebar = document.createElement('main-sidebar') as typeof sidebar;
        document.body.appendChild(sidebar);
    });

    it('接收列表时排除自动化子树，最近任务和分组不重复检查来源', () => {
        const view = sidebar as any;
        const readOrigin = jest.fn();
        const chat = Object.defineProperty({ task_id: 'chat', task_name: 'Report' }, 'origin', { get: readOrigin });
        view._acceptTasks([
            { task_id: 'run', task_name: 'Report', origin: { type: 'automation' } },
            { task_id: 'child', task_name: 'Child', parent_id: 'run' },
            chat
        ]);
        expect(view._getRecentTasks(10)).toEqual([chat]);
        view._getTaskHistoryGroups();
        expect(readOrigin).toHaveBeenCalledTimes(1);
    });

    it('自动化权限优先于未读，重播不跳转，点击直达，处理后恢复未读', async () => {
        await Promise.resolve();
        const view = sidebar as any;
        const open = jest.spyOn(window.globalControlAPI, 'openApplication');
        const badge = sidebar.querySelector('.sb-automation-count')!;
        view._unreadRuns = [{ id: 'other' }];
        view._onPermissionRequest('normal', { taskId: 'chat' });
        view._onPermissionRequest('request', { taskId: 'job' });
        expect(badge.textContent).toContain('1');
        view._acceptTasks([{ task_id: 'job', origin: { type: 'automation' } }]);
        view._onPermissionRequest('request', { taskId: 'job' });
        expect(badge.textContent).toBe(view._t('renderer.sidebar.automationPending'));
        expect(sidebar.querySelector('#sb-collapsed-automation .sb-automation-count')!.textContent).toBe('!');
        expect(open).not.toHaveBeenCalled();
        (badge as HTMLElement).click();
        expect(open).toHaveBeenCalledWith('todomgr', { automationTaskId: 'job' });
        view._onPermissionDismiss('request');
        expect(badge.textContent).toContain('1');
        open.mockRestore();
    });

    it('自动化入口仅撤销实际标读的记录，跳过已读和新到的记录', async () => {
        const panel = document.body.appendChild(document.createElement('notification-panel'));
        Object.assign(HTMLElement.prototype, { animate: () => ({ finished: Promise.resolve() }) });
        const first = ['first', 'alreadyRead'].map((id) => ({ automationId: 'one', id }));
        const main = jest.spyOn(window.applicationRegistryAPI, 'callMainWorld');
        main.mockImplementation(async (_, method) => (method === 'getUnreadRuns' ? first.slice() : [first[0]]));
        await (sidebar as any).subscribeToAutomation();
        const mark = sidebar.querySelector<HTMLButtonElement>('.sb-automation-read')!;
        expect(mark.hidden).toBe(false);
        // 胶囊文字与提示统一用动作式文案，且必须解析成真实词条而非裸 key 或空串
        const labelText = mark.querySelector('.sb-automation-read-label')!.textContent;
        expect([rendererEnUs['renderer.sidebar.markRead'], rendererZhCn['renderer.sidebar.markRead']]).toContain(
            labelText
        );
        expect(mark.title).toBe(labelText);
        expect(mark.getAttribute('aria-label')).toBe(labelText);
        expect(sidebar.querySelector('.sb-collapsed-top .sb-automation-read')).toBeNull();
        expect(sidebar.querySelector('#sb-collapsed-automation .sb-automation-count')!.textContent).toBe('2');
        mark.click();
        await new Promise((resolve) => setTimeout(resolve, 10));
        first.push({ automationId: 'one', id: 'late' });
        panel.querySelector<HTMLButtonElement>('.notification-toast .notification-action')!.click();
        expect(main).toHaveBeenCalledWith('todomgr', 'setScheduledRead', first.slice(0, 2), true);
        expect(main).toHaveBeenLastCalledWith('todomgr', 'setScheduledRead', [first[0]], false);
        main.mockRestore();
    });
    /** 模拟主进程 features:changed 推送 */
    function pushFeaturesState(state: FeatureStateFixture) {
        featuresState = state;
        for (const listener of [...featuresPushListeners]) {
            listener(state);
        }
    }

    it('特性禁用时隐藏记忆与文件系统入口，保留设置入口', async () => {
        // 先让初始 getState（空状态）落地，再模拟推送禁用状态
        await Promise.resolve();
        pushFeaturesState({ disabledFeatures: ['memory', 'filesystem'], disabledApplications: [] });

        expect(findToolbarButton('open-memory-btn')).toBeNull();
        expect(findToolbarButton('open-file-system-btn')).toBeNull();
        expect(findToolbarButton('open-setting-editor-btn')).not.toBeNull();
    });

    it('特性恢复后入口重新出现', async () => {
        await Promise.resolve();
        pushFeaturesState({ disabledFeatures: ['memory', 'filesystem'], disabledApplications: [] });
        expect(findToolbarButton('open-memory-btn')).toBeNull();

        // 主进程推送 features:changed（禁用解除）
        pushFeaturesState({ disabledFeatures: [], disabledApplications: [] });

        expect(findToolbarButton('open-memory-btn')).not.toBeNull();
        expect(findToolbarButton('open-file-system-btn')).not.toBeNull();
    });

    it('filesystem 特性未禁用但 filemgr 应用被禁用时隐藏文件系统入口', async () => {
        await Promise.resolve();
        pushFeaturesState({ disabledFeatures: [], disabledApplications: ['filemgr'] });

        expect(findToolbarButton('open-memory-btn')).not.toBeNull();
        expect(findToolbarButton('open-file-system-btn')).toBeNull();
        expect(findToolbarButton('open-setting-editor-btn')).not.toBeNull();
    });

    it('顶部按顺序呈现新任务、搜索、自动化任务和更多，更多菜单复用应用入口并包含技能', async () => {
        apps = [
            { bundleName: 'skillmgr', name: '技能' },
            { bundleName: 'pluginmgr', name: '插件' },
            { bundleName: 'todomgr', name: 'Automation' },
            { bundleName: 'mailbox', name: 'Mailbox' },
            { bundleName: 'agentgate', name: 'Security' }
        ];
        await sidebar.reloadApplicationList();
        const openApplication = jest.spyOn(window.globalControlAPI, 'openApplication');
        const top = [...sidebar.querySelectorAll<HTMLButtonElement>('.sb-nav-row .sb-nav-btn')];
        expect(top.map((button) => button.id)).toEqual([
            'create-task-btn',
            'open-task-search-btn',
            'open-automation-btn',
            'open-apps-btn'
        ]);
        expect(sidebar.querySelector('#task-search-input')).toBeNull();
        expect(top[1].getAttribute('aria-haspopup')).toBe('dialog');
        expect(sidebar.querySelector('#sb-collapsed-skills')).toBeNull();
        top[2].click();
        expect(openApplication).toHaveBeenCalledWith('todomgr');

        const more = top[3];
        expect(more.querySelectorAll('svg rect')).toHaveLength(4);
        expect(sidebar.querySelectorAll('#sb-collapsed-apps svg rect')).toHaveLength(4);
        more.click();
        const menu = sidebar.querySelector('#app-popover')!;
        expect(more.getAttribute('aria-expanded')).toBe('true');
        expect(menu.classList.contains('sb-app-popover-visible')).toBe(true);
        // todomgr 已有顶部独立入口，不再在「更多」里重复出现
        expect(
            [...menu.querySelectorAll('[data-app-source]')].map((item) => item.getAttribute('data-bundle-name'))
        ).toEqual(['skillmgr', 'pluginmgr', 'mailbox']);
        expect(menu.querySelector('[data-bundle-name="skillmgr"] .sb-app-popover-label')?.textContent).toBe('技能');
        menu.querySelector<HTMLButtonElement>('button[data-bundle-name="skillmgr"]')!.click();
        expect(openApplication).toHaveBeenCalledWith('skillmgr');
        expect(more.getAttribute('aria-expanded')).toBe('false');
        openApplication.mockRestore();
    });

    it('任何标注了 data-sidebar-app 的一级入口都从「更多」弹层里排除', async () => {
        // 新增独立入口只需在按钮上标 data-sidebar-app，弹层自动去重，不用再改 reloadApplicationList
        const extra = document.createElement('button');
        extra.id = 'open-mailbox-btn';
        extra.dataset.sidebarApp = 'mailbox';
        sidebar.querySelector('.sb-nav-row')!.appendChild(extra);
        apps = [
            { bundleName: 'todomgr', name: 'Automation' },
            { bundleName: 'mailbox', name: 'Mailbox' },
            { bundleName: 'pluginmgr', name: '插件' }
        ];
        await sidebar.reloadApplicationList();
        // 弹层里的常驻灵感入口不带 data-bundle-name，按 data-bundle-name 过滤出应用项
        const bundled = [...sidebar.querySelectorAll('.sb-app-popover-item[data-bundle-name]')].map((item) =>
            item.getAttribute('data-bundle-name')
        );
        expect(bundled).toEqual(['pluginmgr']);
        expect(sidebar.querySelector('#open-mailbox-btn')?.hasAttribute('hidden')).toBe(false);
    });

    it('一级入口对应应用不在可见列表时，该入口自身隐藏', async () => {
        // 应用未注册（如被卸载）或被隐藏时，NavBar 上的独立入口不能留在原地变成死按钮
        apps = [{ bundleName: 'pluginmgr', name: '插件' }];
        await sidebar.reloadApplicationList();
        expect(sidebar.querySelector('#open-automation-btn')?.hasAttribute('hidden')).toBe(true);
        expect(sidebar.querySelector('#sb-collapsed-automation')?.hasAttribute('hidden')).toBe(true);
    });

    it('没有额外应用时更多入口保留（弹层只剩常驻灵感入口），有应用时恢复列表', async () => {
        apps = [{ bundleName: 'todomgr', name: 'Automation' }];
        await sidebar.reloadApplicationList();
        const buttons = [...sidebar.querySelectorAll('#open-apps-btn, #sb-collapsed-apps')];
        // 灵感入口常驻「更多」弹层：没有菜单应用时按钮仍可见，弹层不清空
        expect(buttons.map((button) => button.hasAttribute('hidden'))).toEqual([false, false]);
        expect(sidebar.querySelector('#app-popover [data-bundle-name]')).toBeNull();
        expect(sidebar.querySelector('#app-popover [data-inspiration-app-entry]')).not.toBeNull();

        apps.push({ bundleName: 'pluginmgr', name: '插件' });
        await sidebar.reloadApplicationList();
        expect(buttons.map((button) => button.hasAttribute('hidden'))).toEqual([false, false]);
        expect(sidebar.querySelector('#app-popover [data-bundle-name="pluginmgr"]')).not.toBeNull();
    });

    it('应用列表刷新乱序完成时保留最新入口状态', async () => {
        await sidebar.reloadApplicationList();
        let finishOlderRequest!: (value: typeof apps) => void;
        const olderResponse = new Promise<typeof apps>((resolve) => {
            finishOlderRequest = resolve;
        });
        const getApplications = jest
            .spyOn(window.applicationRegistryAPI, 'getApplicationList')
            .mockReturnValueOnce(olderResponse as ReturnType<typeof window.applicationRegistryAPI.getApplicationList>);
        try {
            const olderRefresh = sidebar.reloadApplicationList();
            apps = [{ bundleName: 'pluginmgr', name: '插件' }];
            await sidebar.reloadApplicationList();

            finishOlderRequest([{ bundleName: 'todomgr', name: 'Automation' }]);
            await olderRefresh;
            expect(sidebar.querySelector('#open-automation-btn')?.hasAttribute('hidden')).toBe(true);
            expect(sidebar.querySelector('#open-apps-btn')?.hasAttribute('hidden')).toBe(false);
            expect(sidebar.querySelector('#app-popover [data-bundle-name="pluginmgr"]')).not.toBeNull();
        } finally {
            getApplications.mockRestore();
        }
    });

    it('隐藏由插件关闭的自动化和技能入口', async () => {
        apps = [
            { bundleName: 'todomgr', name: 'Automation', showIcon: false },
            { bundleName: 'skillmgr', name: 'Skills', showIcon: false }
        ];
        await sidebar.reloadApplicationList();
        expect(sidebar.querySelector('#open-automation-btn')?.hasAttribute('hidden')).toBe(true);
        expect(sidebar.querySelector('#sb-collapsed-automation')?.hasAttribute('hidden')).toBe(true);
        expect(sidebar.querySelector('#app-popover button[data-bundle-name="skillmgr"]')).toBeNull();
    });
});
