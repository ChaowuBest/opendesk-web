import { beforeAll, describe, expect, test } from '@jest/globals';
import fs from 'fs';
import { parseHTML } from 'linkedom';
import { buildSidebarTaskGroups } from '../../../renderer/sidebarTaskGroups.js';
import { declaration, ruleBody } from './cssRules.js';

const css = fs.readFileSync(new URL('../../../renderer/styles/custom.css', import.meta.url), 'utf8');

/**
 * 侧边栏工作空间分组路径显示回归测试。
 *
 * 缺陷现象：Windows 路径 D:/Projects/OpenDesk 在分组标题里显示成 /D:/ProjectsOpenDesk
 * （开头多一个 "/"，分隔符丢失）。
 *
 * 根因：路径被拆成 prefix/tail 两段渲染，prefix 用 `direction: rtl` 实现"从左侧截断"。
 * 该容器缺少方向隔离，按 UAX#9 的 bidi 规则，prefix 末尾的中性字符 "/" 被重排到视觉行首，
 * 于是 prefix 视觉上变成 "/D:/Projects"，与 tail 的 "OpenDesk" 拼成 "/D:/ProjectsOpenDesk"。
 *
 * 修复：prefix 文本包进 <bdi dir="ltr"> 建立独立方向上下文，rtl 只保留"省略号在左侧"的作用。
 * dir="ltr" 不可省略：路径语义恒为 LTR，只写 <bdi> 会让 RTL 目录名把整段前缀反转。
 */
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
        const parsed = parseHTML(`<!doctype html><html><body>${sidebar._buildTaskGroup(group, 0)}</body></html>`);
        return parsed.document.querySelector('.sb-workspace-path') as HTMLElement;
    }

    test('Windows 路径的父目录前缀包在 bdi 中，避免 bidi 把末尾 "/" 重排到行首', () => {
        const pathEl = renderSummary('D:/Projects/OpenDesk');

        const prefix = pathEl.querySelector('.sb-workspace-path-prefix');
        const tail = pathEl.querySelector('.sb-workspace-path-tail');

        expect(prefix).not.toBeNull();
        expect(tail).not.toBeNull();
        // 父目录路径必须落在 <bdi> 内：没有它，rtl 容器会让 "/" 跑到视觉行首
        expect(prefix!.querySelector('bdi')).not.toBeNull();
        expect(prefix!.querySelector('bdi')!.textContent).toBe('D:/Projects/');
        // 末级目录名保持独立且完整，不被卷入 bidi 重排
        expect(tail!.textContent).toBe('OpenDesk');
    });

    test('前缀的 bdi 显式声明 LTR，RTL 目录名也不能反转路径', () => {
        // RTL 目录名必须落在 prefix 内：tail 不参与方向隔离，放进去测不到本用例
        const pathEl = renderSummary('مشروع/مجلد/OpenDesk');

        // 只写 <bdi> 会按首强字符推断方向，前缀会被反转成 /دلجم/عورشم；
        // 路径语义恒为 LTR，必须显式 dir
        const prefixBdi = pathEl.querySelector('.sb-workspace-path-prefix bdi')!;
        expect(prefixBdi.getAttribute('dir')).toBe('ltr');
        expect(prefixBdi.textContent).toBe('مشروع/مجلد/');
    });

    test('反斜杠路径归一化后同样按 bdi 隔离渲染', () => {
        const pathEl = renderSummary('D:\\Projects\\OpenDesk');

        expect(pathEl.querySelector('.sb-workspace-path-prefix bdi')!.textContent).toBe('D:/Projects/');
        expect(pathEl.querySelector('.sb-workspace-path-tail')!.textContent).toBe('OpenDesk');
    });

    test('无分隔符的工作空间只渲染一次，不再重复末级名', () => {
        // 相对工作空间（如 sandbox、OpenDesk）没有 "/"，此前 prefix 与 tail 会各渲染一遍整段路径
        const pathEl = renderSummary('sandbox');

        expect(pathEl.querySelector('.sb-workspace-path-prefix bdi')!.textContent).toBe('');
        expect(pathEl.querySelector('.sb-workspace-path-tail')!.textContent).toBe('sandbox');
        expect(pathEl.textContent!.replace(/\s+/g, '')).toBe('sandbox');
    });

    test('分组标题的整段文本与原始路径一致（不含多余分隔符）', () => {
        const pathEl = renderSummary('D:/Projects/OpenDesk');

        expect(pathEl.textContent!.replace(/\s+/g, '')).toBe('D:/Projects/OpenDesk');
    });
});

/**
 * 末级目录名超长时不能撑破容器：prefix 会被 flex 收缩到 0，tail 若仍是
 * flex:0 0 auto 且不截断，就会溢出分组标题的右边界。
 */
describe('工作空间路径末级名的超长截断', () => {
    test('.sb-workspace-path-tail 自行截断而不是溢出容器', () => {
        const body = ruleBody(css, '.sb-workspace-path-tail');

        expect(declaration(body, 'overflow')).toBe('hidden');
        expect(declaration(body, 'text-overflow')).toBe('ellipsis');
        expect(declaration(body, 'max-width')).toBe('100%');
    });
});
