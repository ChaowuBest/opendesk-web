import { beforeAll, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

/**
 * 工作空间路径的展示简化落在调用侧（taskview），工具栏组件只负责渲染。
 * 这里验证 taskview 交给工具栏的是「简化文本 + 完整路径 tooltip」这一对值，
 * 防止以后新增/改动调用点时漏掉 formatHomePath 而悄悄退回绝对路径展示。
 */
const home = '/home/tester';
const workspace = `${home}/Projects/OpenDesk`;

describe('task-view 工具栏工作空间副标题', () => {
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
                callback(0);
                return 0;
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
        await jest.unstable_mockModule('../../../renderer/components/browserPip.ts', () => ({
            BrowserPip: class {
                destroy() {}
                hide() {}
                isClosed() {
                    return false;
                }
                isVisible() {
                    return false;
                }
                resetClosed() {}
                show() {}
                triggerCapture() {}
            }
        }));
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

        window.systemInfo = { homePath: home } as never;
        window.workspaceAPI = { getEffectiveWorkspace: async () => workspace } as never;
        window.settingAPI = {
            loadSettingObject: async () => ({}),
            onSettingChanged: () => undefined
        } as never;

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

    function createTaskView(taskWorkspace: string | null) {
        // 不插入 document：connectedCallback 的完整初始化在 linkedom 下无法运行
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _toolbar: { setToolbarSubtitle: jest.Mock };
            _taskWorkspace: string | null;
            _initToolbarWorkspace: () => Promise<void>;
        };
        taskView.setAttribute('task_id', 'task-1');
        taskView.task_id = 'task-1';
        const toolbar = { setToolbarSubtitle: jest.fn() };
        taskView._toolbar = toolbar;
        taskView._taskWorkspace = taskWorkspace;
        return { taskView, toolbar };
    }

    test('任务级工作空间：显示成 ~/...，悬停提示保留绝对路径', async () => {
        const { taskView, toolbar } = createTaskView(workspace);

        await taskView._initToolbarWorkspace();

        expect(toolbar.setToolbarSubtitle).toHaveBeenCalledWith(
            '~/Projects/OpenDesk',
            expect.any(Function),
            expect.any(String),
            workspace
        );
    });

    test('没有任务级工作空间时回落到全局工作空间，同样做简化', async () => {
        const { taskView, toolbar } = createTaskView(null);

        await taskView._initToolbarWorkspace();

        expect(toolbar.setToolbarSubtitle).toHaveBeenCalledWith(
            '~/Projects/OpenDesk',
            expect.any(Function),
            expect.any(String),
            workspace
        );
    });
});
