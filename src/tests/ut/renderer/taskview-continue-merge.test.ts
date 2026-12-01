import { beforeAll, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { confirmModalMockShim } from '../../confirmModalMock.js';

/**
 * "从这里继续对话"注入的 internal 用户消息在历史渲染里的两个约束：
 * 1. 它自己不能变成用户可见气泡（否则界面上凭空多出一条"继续对话"）；
 * 2. 它两侧的 assistant 消息要合并成一条（链尾是唯一结果，链首过程进折叠条），
 *    看起来就是同一条回复接着往下说。
 */
describe('task-view 内部继续消息的历史渲染', () => {
    let TaskViewClass: any;
    let windowRef: any;

    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        windowRef = window;
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            CustomEvent: window.CustomEvent,
            customElements: window.customElements,
            MutationObserver: window.MutationObserver,
            Node: window.Node,
            CSS: { escape: (value: string) => value },
            sessionStorage: { getItem: () => null, removeItem: () => undefined },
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
        (window.HTMLTextAreaElement.prototype as any).setSelectionRange = () => undefined;

        await jest.unstable_mockModule('../../../renderer/components/confirmModal.ts', () =>
            confirmModalMockShim({ showConfirmModal: jest.fn(async () => true) })
        );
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

        window.settingAPI = {
            loadSettingObject: async () => ({}),
            onSettingChanged: () => undefined
        };

        customElements.define('agent-input', class extends HTMLElement {});
        customElements.define('message-queue-panel', class extends HTMLElement {});

        await import('../../../renderer/components/taskview.js');
        TaskViewClass = customElements.get('task-view');
    });

    const textMessage = (id: string, role: 'user' | 'assistant', text: string, extra: object = {}) => ({
        role,
        message_id: id,
        timestamp: 1700000000000,
        content: [{ type: 'text', text, rendered: `<p>${text}</p>` }],
        ...extra
    });

    function renderHistory(messages: object[]) {
        // 不挂到 document 上：避免触发 connectedCallback 的完整初始化（需要一堆 IPC 桥）
        const taskView: any = new TaskViewClass();
        taskView.task_id = 'task-continue-merge';
        taskView._historyMessages = messages;
        taskView._historyGoalEvaluationRecords = [];
        return taskView._renderHistoryRangeToHtml(0, messages.length) as string;
    }

    test('internal 继续消息不渲染成用户气泡', () => {
        const html = renderHistory([
            textMessage('u1', 'user', '帮我看下这个报错'),
            textMessage('a1', 'assistant', '第一段结论'),
            textMessage('u2', 'user', '继续对话', { internal: true }),
            textMessage('a2', 'assistant', '补充结论')
        ]);

        // 只断言消息正文：hover 菜单里也有「从这里继续对话」的按钮标签
        expect(html).not.toContain('>继续对话<');
        expect(html).not.toContain('继续对话</p>');
        // 只有一条用户气泡（原本那条）
        expect(html.split('od-user-msg-container').length - 1).toBe(1);
    });

    test('internal 继续消息两侧的 assistant 消息合并成一条', () => {
        const html = renderHistory([
            textMessage('u1', 'user', '帮我看下这个报错'),
            textMessage('a1', 'assistant', '第一段结论'),
            textMessage('u2', 'user', '继续对话', { internal: true }),
            textMessage('a2', 'assistant', '补充结论')
        ]);

        // 合并链：只有一个 assistant 容器，且被标记为合并链
        expect(html.split('od-assistant-msg-container').length - 1).toBe(1);
        expect(html).toContain('data-merged-chain="true"');
        // 链尾正文是唯一最终结果，链首内容进"查看过程"
        expect(html).toContain('补充结论');
    });

    test('没有 internal 消息时两条 assistant 消息各自独立渲染', () => {
        const html = renderHistory([
            textMessage('u1', 'user', '第一问'),
            textMessage('a1', 'assistant', '第一答'),
            textMessage('u2', 'user', '第二问'),
            textMessage('a2', 'assistant', '第二答')
        ]);

        expect(html.split('od-assistant-msg-container').length - 1).toBe(2);
        expect(html).not.toContain('data-merged-chain="true"');
    });
});
