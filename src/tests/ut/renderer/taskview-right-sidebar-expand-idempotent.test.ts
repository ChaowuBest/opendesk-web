// 回归：右侧面板已展开时重复调用 _expandRightSidebar 不能重播展开动画。
//
// agentinput 的「创建目标」按钮每次点击都会走 openGoalCreation → _expandRightSidebar，
// goal 运行期每秒的状态同步也会再次调用。展开实现是「先把宽度归零再过渡到目标宽度」，
// 没有幂等保护时面板会反复从 0 长出来，用户看到的就是反复重开的动画。
import { beforeAll, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

const CONTAINER_WIDTH = 1600;

describe('task-view right sidebar expands idempotently', () => {
    let pendingAnimationFrames: FrameRequestCallback[] = [];

    function flushAnimationFrames(): void {
        const pending = pendingAnimationFrames;
        pendingAnimationFrames = [];
        for (const callback of pending) callback(0);
    }

    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            CustomEvent: window.CustomEvent,
            customElements: window.customElements,
            MutationObserver: window.MutationObserver,
            Node: window.Node,
            sessionStorage: {
                getItem: () => null,
                removeItem: () => undefined
            },
            requestAnimationFrame: (callback: FrameRequestCallback) => {
                pendingAnimationFrames.push(callback);
                return pendingAnimationFrames.length;
            },
            cancelAnimationFrame: () => undefined
        });
        Object.defineProperty(globalThis, 'navigator', {
            value: { languages: ['zh-CN'], language: 'zh-CN' },
            configurable: true
        });

        await jest.unstable_mockModule('../../../renderer/components/toolbar.ts', () => ({
            ElasticToolbarWidget: class extends HTMLElement {
                setToolbarTitle() {}
                setToolbarSubtitle() {}
            }
        }));
        await jest.unstable_mockModule('../../../renderer/components/taskartifacts.ts', () => ({}));
        await jest.unstable_mockModule('../../../renderer/components/imageLightbox.js', () => ({
            showImageLightbox: jest.fn()
        }));
        await jest.unstable_mockModule('../../../renderer/components/previewer.ts', () => ({
            enhanceCodeBlocks: jest.fn(),
            enhanceToolPreviewCards: jest.fn(),
            renderMermaidBlocks: jest.fn(),
            untrackPreviewerContainers: jest.fn(),
            prepareSearchPreviews: async () => {},
            revealSearchPreview: jest.fn()
        }));

        window.settingAPI = {
            loadSettingObject: async () => ({}),
            onSettingChanged: () => undefined
        };

        customElements.define(
            'agent-input',
            class extends HTMLElement {
                availableModels: unknown[] = [];
                setDisabled() {}
                setModel() {}
                setReasoningEffort() {}
                setStopMode() {}
                setSlashCommandContext() {}
            }
        );
        customElements.define(
            'message-queue-panel',
            class extends HTMLElement {
                setCallbacks() {}
                setQueue() {}
            }
        );

        await import('../../../renderer/components/taskview.js');
    });

    function renderCollapsedTaskView(containerWidth = CONTAINER_WIDTH) {
        const taskView = document.createElement('task-view') as any;
        taskView.task_id = 'task-1';
        taskView.render();

        const container = taskView.querySelector<HTMLElement>('#task-task-1-content-row')!;
        Object.defineProperty(container, 'clientWidth', {
            configurable: true,
            writable: true,
            value: containerWidth
        });

        return {
            taskView,
            artifacts: taskView.querySelector<HTMLElement>('#task-task-1-artifacts')!,
            resizer: taskView.querySelector<HTMLElement>('#task-task-1-resizer')!
        };
    }

    test('already expanded: a repeat expand call neither rewinds the width nor replays the transition', () => {
        const { taskView, artifacts, resizer } = renderCollapsedTaskView();
        taskView._rightSidebarWidth = 380;
        // 展开动画的两个关键副作用：冻结两侧内容宽度（避免逐帧重排）与挂过渡收尾监听
        const freeze = jest.spyOn(taskView, '_freezeLayoutForSidebarTransition');
        const watch = jest.spyOn(taskView, '_watchSidebarTransition');

        taskView._expandRightSidebar(artifacts, resizer);
        flushAnimationFrames();
        expect(artifacts.style.width).toBe('380px');
        expect(taskView._rightSidebarExpanded).toBe(true);
        expect(freeze).toHaveBeenCalledTimes(1);
        expect(watch).toHaveBeenCalledTimes(1);

        // 第二次调用（模拟再次点「创建目标」）：不能再建立一次过渡，否则面板会从 0 重播展开
        taskView._expandRightSidebar(artifacts, resizer);

        expect(freeze).toHaveBeenCalledTimes(1);
        expect(watch).toHaveBeenCalledTimes(1);
        expect(artifacts.style.width).toBe('380px');
        expect(artifacts.style.opacity).not.toBe('0');

        flushAnimationFrames();
        expect(artifacts.style.width).toBe('380px');
    });

    test('already expanded: repeat expand keeps a width the user dragged out', () => {
        const { taskView, artifacts, resizer } = renderCollapsedTaskView();
        taskView._rightSidebarWidth = 380;

        taskView._expandRightSidebar(artifacts, resizer);
        flushAnimationFrames();
        // 用户把面板拖到 520px
        artifacts.style.width = '520px';

        taskView._expandRightSidebar(artifacts, resizer);

        expect(artifacts.style.width).toBe('520px');
    });

    test('already expanded: repeat expand still clamps an oversized width on a narrow container', () => {
        const { taskView, artifacts, resizer } = renderCollapsedTaskView(700);
        taskView._rightSidebarWidth = 380;

        taskView._expandRightSidebar(artifacts, resizer);
        flushAnimationFrames();
        // 窗口被收窄后残留的超宽值（如 70% 聚焦布局退出瞬间）必须收敛，别把聊天区压没
        artifacts.style.width = '1000px';

        taskView._expandRightSidebar(artifacts, resizer);

        expect(artifacts.style.width).toBe('346px');
    });

    test('syncRightSidebarState landing expanded state clears the transition styles its cancelled finish skipped', () => {
        const { taskView, artifacts, resizer } = renderCollapsedTaskView();
        taskView._rightSidebarWidth = 380;

        // 展开动画刚发出、还没收尾
        taskView._expandRightSidebar(artifacts, resizer);
        expect(artifacts.style.overflow).toBe('hidden');
        expect(artifacts.style.transition).toContain('280ms');

        // 动画途中切回任务：syncRightSidebarState 把面板直接落到终态，
        // 它摘掉了过渡收尾，因此它自己也必须把收尾本该清掉的样式一并清掉。
        // 否则之后任何改宽度（含用户拖 resizer）都会带上 280ms 黏滞动画。
        taskView.syncRightSidebarState();

        expect(artifacts.style.overflow).toBe('');
        expect(artifacts.style.transition).toBe('');
        expect(resizer.style.transition).toBe('');
        expect(resizer.style.display).not.toBe('none');
        // 落终态不能把宽度/可见性改坏
        expect(artifacts.style.width).toBe('380px');
        expect(taskView._rightSidebarExpanded).toBe(true);
    });

    test('already expanded: repeat expand during the running transition does not cut the animation', () => {
        const { taskView, artifacts, resizer } = renderCollapsedTaskView();
        taskView._rightSidebarWidth = 380;

        // 刚发出展开动画、还没收尾：此时收尾监听与兜底定时器都在
        taskView._expandRightSidebar(artifacts, resizer);
        expect(taskView._sidebarTransitionHandler).not.toBeNull();
        expect(taskView._sidebarTransitionFallback).not.toBeNull();
        const runningTransition = artifacts.style.transition;
        expect(runningTransition).toContain('280ms');

        // 动画途中又来一次重复展开（goal 轮询每秒一次，很容易撞上这 280ms 窗口）：
        // 不能把还在跑的 transition 清掉，否则本次展开会瞬间跳到终态（用户看到跳变）
        taskView._expandRightSidebar(artifacts, resizer);

        expect(artifacts.style.transition).toBe(runningTransition);
        expect(artifacts.style.overflow).toBe('hidden');
    });
});
