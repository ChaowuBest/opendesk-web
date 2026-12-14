import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

/**
 * 首页工作空间条的路径展示：家目录之下的路径显示成 `~/...`，
 * 但 `window.workspaceAPI` 收到的仍是原始绝对路径（数据层不动）。
 */
describe('首页工作空间条的家目录简化', () => {
    const home = '/home/tester';
    let homePageClass:
        | (new () => HTMLElement & {
              _renderWorkspacePath: (path: string) => void;
              _initWorkspaceBar: () => Promise<void>;
          })
        | undefined;

    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            customElements: window.customElements
        });
        window.systemInfo = { homePath: home } as never;
        await import('../../../renderer/components/homepage.js');
        homePageClass = window.customElements.get('home-page') as typeof homePageClass;
    });

    afterAll(() => {
        delete (window as { systemInfo?: unknown }).systemInfo;
    });

    function mountWorkspaceBar(workspacePath: string) {
        expect(homePageClass).toBeDefined();
        // 不挂进 document：只验证路径渲染，不触发 connectedCallback 的整页初始化
        const page = new homePageClass!();
        page.innerHTML = '<button id="hp-workspace-bar"><span id="hp-workspace-path"></span></button>';
        page._renderWorkspacePath(workspacePath);
        return page.querySelector('#hp-workspace-path') as HTMLElement;
    }

    test.each([
        [`${home}/Projects/OpenDesk`, '~/Projects/OpenDesk'],
        [home, '~'],
        ['/opt/work', '/opt/work']
    ])('renders %s as %s', (workspace, expected) => {
        const label = mountWorkspaceBar(workspace);
        expect(label.textContent).toBe(expected);
        // 悬停提示保留完整路径，用户可以确认到底是哪个目录
        expect(label.getAttribute('title')).toBe(workspace);
    });

    test('没有工作空间时清掉旧文本，不留上一次的路径', () => {
        const page = new homePageClass!();
        page.innerHTML = '<button id="hp-workspace-bar"><span id="hp-workspace-path">…</span></button>';
        page._renderWorkspacePath(null as never);
        const label = page.querySelector('#hp-workspace-path') as HTMLElement;
        expect(label.textContent).toBe('');
        expect(label.getAttribute('title')).toBe('');
    });

    // 上面几例直接调渲染方法；这里补一条走 _initWorkspaceBar 的链路，
    // 避免以后把「读取有效工作空间 → 渲染」这一步接错或漏掉也能绿
    test('_initWorkspaceBar 读取有效工作空间后渲染简化路径', async () => {
        window.workspaceAPI = {
            getEffectiveWorkspace: async () => `${home}/Projects/OpenDesk`
        } as never;
        try {
            const page = new homePageClass!();
            page.innerHTML = '<button id="hp-workspace-bar"><span id="hp-workspace-path">…</span></button>';
            await page._initWorkspaceBar();
            const label = page.querySelector('#hp-workspace-path') as HTMLElement;
            expect(label.textContent).toBe('~/Projects/OpenDesk');
            expect(label.getAttribute('title')).toBe(`${home}/Projects/OpenDesk`);
        } finally {
            delete (window as { workspaceAPI?: unknown }).workspaceAPI;
        }
    });
});
