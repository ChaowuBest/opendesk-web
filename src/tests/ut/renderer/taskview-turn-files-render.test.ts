import { beforeAll, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { confirmModalMockShim } from '../../confirmModalMock.js';

/**
 * 逻辑 turn 尾部「本轮涉及的文件」卡片在真实历史渲染链路里的落点：
 * 合并链（internal 继续消息两侧的 assistant 合并成一条）只在链尾渲染一张卡片，
 * 且文件清单跨链内所有消息汇总。
 */
describe('task-view 逻辑 turn 的文件卡片渲染', () => {
    let TaskViewClass: any;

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
        window.systemInfo = { isWindows: false, homePath: '' };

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

    function renderHistory(messages: object[], workspace = '/repo') {
        const taskView: any = new TaskViewClass();
        taskView.task_id = 'task-turn-files';
        taskView._taskWorkspace = workspace;
        taskView._historyMessages = messages;
        taskView._historyGoalEvaluationRecords = [];
        return taskView._renderHistoryRangeToHtml(0, messages.length) as string;
    }

    const toolMessage = (id: string, modifiedFiles: string[]) => ({
        role: 'assistant',
        message_id: id,
        content: [
            {
                type: 'tool_call',
                toolcalls: [
                    { id: `${id}-call`, tool_name: 'writeFile', status: 'success', modified_files: modifiedFiles }
                ],
                rendered: '<div class="od-inline-toolcall-container">tool card</div>'
            }
        ]
    });

    const textMessage = (id: string, role: 'user' | 'assistant', text: string, extra: object = {}) => ({
        role,
        message_id: id,
        content: [{ type: 'text', text, rendered: `<p>${text}</p>` }],
        ...extra
    });

    test('单个 assistant 消息的编辑文件出现在卡片里', () => {
        const html = renderHistory([textMessage('u1', 'user', '改一下'), toolMessage('a1', ['src/a.ts'])]);
        expect(html).toContain('od-turn-files');
        expect(html).toContain('data-open-preview="/repo/src/a.ts"');
    });

    test('批量渲染沿用已知历史索引，避免对每条消息扫描整个会话', () => {
        const taskView: any = new TaskViewClass();
        taskView._historyGoalEvaluationRecords = [];
        taskView._historyMessages = [toolMessage('a1', ['a.ts']), toolMessage('a2', ['b.ts'])];
        const lookup = jest.spyOn(taskView, '_getHistoryMessageIndexById');
        expect(taskView._renderHistoryRangeToHtml(0, 2)).toContain('od-turn-files');
        expect(lookup).not.toHaveBeenCalled();
    });

    test('合并链只在链尾渲染一张卡片，且汇总链内全部文件', () => {
        const html = renderHistory([
            textMessage('u1', 'user', '第一问'),
            toolMessage('a1', ['src/a.ts']),
            textMessage('u2', 'user', '继续对话', { internal: true }),
            toolMessage('a2', ['src/b.ts'])
        ]);
        // 合并链：只有一个 assistant 容器、一张卡片
        expect(html.split('od-assistant-msg-container').length - 1).toBe(1);
        expect(html.split('class="od-turn-files"').length - 1).toBe(1);
        expect(html).toContain('data-open-preview="/repo/src/a.ts"');
        expect(html).toContain('data-open-preview="/repo/src/b.ts"');
    });

    test('两个独立 turn 各自一张卡片，互不串文件', () => {
        const html = renderHistory([
            textMessage('u1', 'user', '第一问'),
            toolMessage('a1', ['src/a.ts']),
            textMessage('u2', 'user', '第二问'),
            toolMessage('a2', ['src/b.ts'])
        ]);
        expect(html.split('class="od-turn-files"').length - 1).toBe(2);
    });

    test('没有文件改动的 turn 不渲染卡片', () => {
        const html = renderHistory([
            textMessage('u1', 'user', '你好'),
            textMessage('a1', 'assistant', '你好，有什么可以帮你？')
        ]);
        expect(html).not.toContain('od-turn-files');
    });

    test('正文里的文件胶囊被算作提及，且与已编辑文件去重', () => {
        const html = renderHistory([
            textMessage('u1', 'user', '看看这两个文件'),
            {
                role: 'assistant',
                message_id: 'a1',
                content: [
                    {
                        type: 'text',
                        text: '已修改 a.ts，另外参考 c.ts',
                        rendered:
                            '<p>已修改 <button class="od-file-pill" data-type="code" data-open-preview="/repo/src/a.ts">a.ts</button>，' +
                            '另外参考 <button class="od-file-pill" data-type="code" data-open-preview="/repo/src/c.ts">c.ts</button></p>'
                    }
                ]
            },
            toolMessage('a2', ['src/a.ts'])
        ]);
        // 两个 assistant 消息相邻（中间无可见 user）→ 合并成一条链，卡片只出现一次
        expect(html.split('class="od-turn-files"').length - 1).toBe(1);
        expect(html).toContain('已编辑');
        expect(html).toContain('提及');
        // a.ts 已编辑，只出现在已编辑分组；c.ts 只在提及分组
        const card = html.slice(html.indexOf('class="od-turn-files"'));
        expect(card).toContain('data-open-preview="/repo/src/a.ts"');
        expect(card).toContain('data-open-preview="/repo/src/c.ts"');
        expect(card.split('data-open-preview="/repo/src/a.ts"').length - 1).toBe(1);
    });
});
