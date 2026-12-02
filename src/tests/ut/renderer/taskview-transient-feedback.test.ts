// 回归：两处「快照式恢复」在重复触发时会把中间态当成原始值，导致样式永久残留。
//
// 1. _showCopyFeedback()：连点复制按钮时，第二次读到的 innerHTML 已经是「✓ + 文案」，
//    旧定时器把这份中间态写回去，按钮永久停在已复制状态。
// 2. _scrollToGoalMessage()：重复跳转同一条消息时，originalOutline 读到的是上一次
//    留下的高亮值，1400ms 后「恢复」成高亮态，描边永久残留。
import { beforeAll, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

describe('task-view transient feedback restores snapshots correctly', () => {
    let TaskView: any;

    beforeAll(async () => {
        jest.useFakeTimers();
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            CustomEvent: window.CustomEvent,
            customElements: window.customElements,
            MutationObserver: window.MutationObserver,
            Node: window.Node,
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

        const module = await import('../../../renderer/components/taskview.js');
        TaskView = customElements.get('task-view') ?? module.TaskView;
    });

    function makeCopyButton(): any {
        const btn = document.createElement('button');
        btn.innerHTML = '<i class="fa-regular fa-copy"></i><span class="od-msg-action-label">复制</span>';
        return btn;
    }

    test('连续点击复制时按钮最终回到原始文案，不会永久停在已复制态', () => {
        const taskView: any = document.createElement('task-view');
        taskView.task_id = 'task-copy';
        const btn = makeCopyButton();
        const original = btn.innerHTML;

        taskView._showCopyFeedback(btn);
        // 关键时序：必须等第一次已经切到「✓ + 文案」之后再点。
        // 若在 140ms 的淡出阶段内连点，第二次读到的仍是原始 innerHTML，
        // 旧实现也能正确恢复，这条用例就测不到真正的缺陷。
        jest.advanceTimersByTime(200);
        expect(btn.classList.contains('od-msg-action-btn--copied')).toBe(true);

        // 第二次点击：读到的 innerHTML 已是「✓ + 文案」的中间态，
        // 旧实现会把它当成原始内容写回去，按钮永久停在已复制态。
        taskView._showCopyFeedback(btn);

        jest.advanceTimersByTime(10000);

        expect(btn.innerHTML).toBe(original);
        expect(btn.classList.contains('od-msg-action-btn--copied')).toBe(false);
        expect(btn._copyFeedbackState).toBeNull();
    });

    test('单独一次点击在展示时长后也会回到原始文案', () => {
        const taskView: any = document.createElement('task-view');
        taskView.task_id = 'task-copy-single';
        const btn = makeCopyButton();
        const original = btn.innerHTML;

        taskView._showCopyFeedback(btn);
        jest.advanceTimersByTime(200);
        expect(btn.classList.contains('od-msg-action-btn--copied')).toBe(true);

        jest.advanceTimersByTime(2000);
        expect(btn.innerHTML).toBe(original);
        expect(btn.classList.contains('od-msg-action-btn--copied')).toBe(false);
    });

    test('重复跳转同一条消息时高亮不会永久残留', () => {
        const taskView: any = document.createElement('task-view');
        taskView.task_id = 'task-highlight';
        const target = document.createElement('div');
        const highlightTarget = document.createElement('div');
        highlightTarget.className = 'od-user-msg';
        target.appendChild(highlightTarget);
        taskView._findGoalMessageTarget = () => target;

        taskView._scrollToGoalMessage('msg-1');
        expect(highlightTarget.style.outline).toContain('rgba(124, 77, 255');

        // 第一次高亮还没到期就再跳一次
        jest.advanceTimersByTime(400);
        taskView._scrollToGoalMessage('msg-1');

        jest.advanceTimersByTime(5000);

        // 原始样式是空字符串，两次触发后都必须恢复成空。
        // linkedom 0.18.12 的 style getter 对未设置过的属性返回 undefined（0.18.13 起才补
        // ?? ''，与浏览器一致），CI 会装到旧版本；归一后再断言，避免断言耦合补丁版本。
        expect(highlightTarget.style.outline ?? '').toBe('');
        expect(highlightTarget.style.boxShadow ?? '').toBe('');
    });
});
