import { afterEach, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import fs from 'fs';
import { parseHTML } from 'linkedom';
import { buildSidebarTaskGroups } from '../../../renderer/sidebarTaskGroups.js';
import { declaration, ruleBody } from './cssRules.js';

const css = fs.readFileSync(new URL('../../../renderer/styles/custom.css', import.meta.url), 'utf8');

describe('侧边栏工作空间分组路径渲染', () => {
    let sidebar: HTMLElement & { _buildTaskGroup: (group: unknown, index: number) => string };

    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            CustomEvent: window.CustomEvent,
            Event: window.Event,
            customElements: window.customElements,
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
        window.featuresAPI = {
            getState: async () => ({ disabledFeatures: [], disabledApplications: [] }),
            onChanged: () => () => undefined
        } as never;
        window.taskManagerAPI = {
            getTaskList: async () => [],
            subscribeTaskListUpdate: async () => () => undefined
        } as never;
        window.applicationRegistryAPI = {
            getApplicationList: async () => [],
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

        document.body.innerHTML = '';
        sidebar = document.createElement('main-sidebar') as typeof sidebar;
        document.body.appendChild(sidebar);
    });

    function renderSummary(workspace: string): HTMLElement {
        // 走真实的 workspace 分组构建，反斜杠归一化等逻辑不在这里复刻
        const [group] = buildSidebarTaskGroups(
            [
                {
                    task_id: 't1',
                    task_name: '任务',
                    task_status: 'stopped',
                    created_at: '2026-07-29T10:00:00',
                    workspace
                }
            ],
            'workspace'
        );
        const parsed = parseHTML(
            `<!doctype html><html><body>${sidebar._buildTaskGroup(group, {
                workspace: new Set(),
                date: new Set()
            })}</body></html>`
        );
        return parsed.document.querySelector('.sb-workspace-path') as HTMLElement;
    }

    test.each([
        ['D:/Projects/OpenDesk', 'D:/Projects/OpenDesk'],
        ['D:\\Projects\\OpenDesk', 'D:/Projects/OpenDesk'],
        ['مشروع/مجلد/OpenDesk', 'مشروع/مجلد/OpenDesk'],
        ['sandbox', 'sandbox']
    ])('renders %s with its full path available and isolated as LTR', (workspace, expected) => {
        const path = renderSummary(workspace);
        expect(path.tagName).toBe('BDI');
        expect(path.getAttribute('dir')).toBe('ltr');
        expect(path.getAttribute('title')).toBe(expected);
        expect(path.textContent).toBe(expected);
    });

    test('truncates the path at the end on one line', () => {
        const body = ruleBody(css, '.sb-workspace-path');
        expect(declaration(body, 'min-width')).toBe('0');
        expect(declaration(body, 'overflow')).toBe('hidden');
        expect(declaration(body, 'text-overflow')).toBe('ellipsis');
        expect(declaration(body, 'white-space')).toBe('nowrap');
    });

    describe('家目录前缀简化', () => {
        const home = '/home/tester';

        beforeEach(() => {
            window.systemInfo = { homePath: home } as never;
        });

        afterEach(() => {
            delete (window as { systemInfo?: unknown }).systemInfo;
        });

        test.each([
            [`${home}/Projects/OpenDesk`, '~/Projects/OpenDesk', `${home}/Projects/OpenDesk`],
            // 尾斜杠由分组构建归一化，展示与提示都不该留着
            [`${home}/Projects/OpenDesk/`, '~/Projects/OpenDesk', `${home}/Projects/OpenDesk`],
            [home, '~', home],
            ['/home/tester2/Projects', '/home/tester2/Projects', '/home/tester2/Projects'],
            ['/opt/work', '/opt/work', '/opt/work']
        ])('renders %s as %s', (workspace, expected, expectedTitle) => {
            const path = renderSummary(workspace);
            // 悬停提示用绝对路径，只有可见文本被简化
            expect(path.getAttribute('title')).toBe(expectedTitle);
            expect(path.textContent).toBe(expected);
        });

        test('分组数据仍保留绝对路径，只有展示被简化', () => {
            const [group] = buildSidebarTaskGroups(
                [
                    {
                        task_id: 't1',
                        task_name: '任务',
                        task_status: 'stopped',
                        created_at: '2026-07-29T10:00:00',
                        workspace: `${home}/Projects/OpenDesk`
                    }
                ],
                'workspace'
            );
            expect(group.workspace).toBe(`${home}/Projects/OpenDesk`);
            expect(group.id).toBe(`workspace:${home}/Projects/OpenDesk`);
        });
    });
});
