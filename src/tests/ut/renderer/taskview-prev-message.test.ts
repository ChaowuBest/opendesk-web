import { beforeAll, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

describe('task-view _scrollToUserMessage with lazy-loaded history', () => {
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

    function createUserMessage(messageId: string, text: string) {
        return {
            role: 'user',
            message_id: messageId,
            content: [{ type: 'text', text, rendered: text }],
            timestamp: new Date().toISOString()
        };
    }

    test('compact progress is temporary and success is anchored once in history', () => {
        const taskView = document.createElement('task-view') as any;
        const history = document.createElement('div');
        history.innerHTML = '<div id="user-msg-kept" class="od-user-msg-container">kept</div>';
        taskView.appendChild(history);
        taskView.getHistoryContainer = () => history;
        taskView.tryScrollToEnd = jest.fn();
        taskView._historyMessages = [createUserMessage('kept', 'kept')];
        taskView._historyRenderStartIndex = 0;
        taskView.handleCompactProgress({ phase: 'start' });
        taskView.handleCompactProgress({ phase: 'start' });
        expect(history.querySelectorAll('.od-compact-progress')).toHaveLength(1);
        expect(history.querySelector('[role="progressbar"]')).toBeNull();
        const completed = {
            phase: 'end',
            compacted: true,
            before_message_id: 'kept',
            boundary: { role: 'compact_separator', message_id: 'boundary', trigger: 'auto' }
        };
        taskView.handleCompactProgress(completed);
        taskView.handleCompactProgress(completed);
        expect(history.querySelector('.od-compact-progress')).toBeNull();
        expect(history.querySelectorAll('.od-compact-boundary')).toHaveLength(1);
        expect(history.firstElementChild?.classList.contains('od-compact-boundary')).toBe(true);
        expect(taskView._historyMessages.map((message: any) => message.message_id)).toEqual(['boundary', 'kept']);
        taskView.handleCompactProgress({ phase: 'start' });
        taskView.handleCompactProgress({ phase: 'end', compacted: false });
        expect(history.querySelector('.od-compact-progress')).toBeNull();
        expect(history.querySelectorAll('.od-compact-boundary')).toHaveLength(1);
    });

    test.each(['text', 'reasoning', 'tool_call'])(
        'compact boundary targets a %s part and survives replacement and streaming updates',
        (type) => {
            const taskView = document.createElement('task-view') as any;
            const history = document.createElement('div');
            taskView.appendChild(history);
            taskView.getHistoryContainer = () => history;
            const boundary = {
                role: 'compact_separator',
                message_id: 'boundary',
                trigger: 'auto',
                kept_anchor_message_id: 'assistant',
                kept_anchor_start_part_index: 1
            };
            const assistant = {
                role: 'assistant',
                message_id: 'assistant',
                content: [
                    { type: 'text', rendered: 'before' },
                    { type, rendered: 'after', toolcalls: [] }
                ]
            };
            taskView._historyMessages = [boundary, createUserMessage('user', 'request'), assistant];
            history.innerHTML = taskView._renderHistoryRangeToHtml(0, 3);
            const content = history.querySelector('#message-content-assistant')!;
            expect(history.querySelectorAll('.od-compact-boundary')).toHaveLength(1);
            expect(
                content
                    .querySelector('.od-compact-boundary')
                    ?.nextElementSibling?.getAttribute('data-output-part-index')
            ).toBe('1');
            expect(content.querySelector('[data-output-part-index="1"]')?.textContent).toContain('after');
            // Same placement path used after message replacement / new streaming parts.
            content.innerHTML = taskView._renderAssistantOutputHtml(assistant.content, { messageId: 'assistant' });
            taskView._placeAssistantCompactBoundary('assistant', content);
            taskView._placeAssistantCompactBoundary('assistant', content);
            expect(content.querySelectorAll('.od-compact-boundary')).toHaveLength(1);
            expect(
                content
                    .querySelector('.od-compact-boundary')
                    ?.nextElementSibling?.getAttribute('data-output-part-index')
            ).toBe('1');
        }
    );

    function createUserMessageHtml(messageId: string, text: string): string {
        const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
        return `<div id="user-msg-${messageId}" class="od-user-msg-container" data-message-id="${messageId}">
            <div class="od-user-msg">${escaped}</div>
        </div>`;
    }

    function mockRects(
        container: HTMLElement,
        containerTop: number,
        containerBottom: number,
        userMessageTops: number[]
    ) {
        jest.spyOn(container, 'getBoundingClientRect').mockReturnValue({
            top: containerTop,
            bottom: containerBottom,
            left: 0,
            right: 100,
            width: 100,
            height: containerBottom - containerTop,
            x: 0,
            y: containerTop,
            toJSON: () => ({})
        } as DOMRect);

        const userMessages = Array.from(container.querySelectorAll('.od-user-msg-container'));
        for (let i = 0; i < userMessages.length && i < userMessageTops.length; i++) {
            const top = userMessageTops[i];
            jest.spyOn(userMessages[i] as HTMLElement, 'getBoundingClientRect').mockReturnValue({
                top,
                bottom: top + 50,
                left: 0,
                right: 100,
                width: 100,
                height: 50,
                x: 0,
                y: top,
                toJSON: () => ({})
            } as DOMRect);
        }
    }

    test('快速定位可跳转到尚未渲染的最早消息，并解除底部跟随', () => {
        const taskView = document.createElement('task-view') as any;
        taskView.task_id = 'navigation-history';
        taskView.render();
        taskView.setUpEventListeners();
        const messages = Array.from({ length: 60 }, (_, i) => createUserMessage(`u${i}`, `Question ${i}`));
        taskView._renderInitialHistoryWindow(messages);
        const history = taskView.getHistoryContainer();
        history.scrollTop = 800;
        history.scrollTo = jest.fn();
        const readScrollHeight = jest.fn(() => 60000);
        Object.defineProperty(history, 'scrollHeight', { get: readScrollHeight, configurable: true });
        Object.defineProperty(history, 'clientHeight', { value: 500, configurable: true });
        expect(history.querySelector('#user-msg-u0')).toBeNull();
        expect(taskView._getConversationStops()).toHaveLength(60);
        taskView.setAutoScrollingToBottom(true);
        taskView._navigateConversation('u0');
        expect(history.querySelector('#user-msg-u0')).not.toBeNull();
        expect(history.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'instant' }));
        expect(readScrollHeight).toHaveBeenCalledTimes(1);
        expect(taskView.auto_scrolling_to_bottom).toBe(false);
        Object.defineProperty(history, 'scrollHeight', { value: 1000, configurable: true });
        Object.defineProperty(history, 'clientHeight', { value: 500, configurable: true });
        history.scrollTop = 490;
        history.dispatchEvent(new window.Event('scroll'));
        expect(taskView.auto_scrolling_to_bottom).toBe(false);
        history.dispatchEvent(new window.Event('scrollend'));
        history.dispatchEvent(new window.Event('scroll'));
        expect(taskView.auto_scrolling_to_bottom).toBe(true);
        taskView._chatNavigation.destroy();
    });

    test('conversation find loads old history, holds scrolling detached, and closes in place on task switch', () => {
        Object.assign(globalThis, { CSS: { escape: (value: string) => value } });
        const taskView = document.createElement('task-view') as any;
        try {
            taskView.task_id = 'find-history';
            taskView.render();
            taskView.setUpEventListeners();
            const messages = Array.from({ length: 60 }, (_, i) => createUserMessage(`u${i}`, `Question ${i}`));
            taskView._renderInitialHistoryWindow(messages);
            const history = taskView.getHistoryContainer();
            expect(history.querySelector('#user-msg-u0')).toBeNull();
            taskView.setAutoScrollingToBottom(true);
            taskView.openChatFind();
            const search = taskView.querySelector('.od-chat-find input');
            search.value = 'Question 0';
            search.dispatchEvent(new window.Event('input'));
            search.dispatchEvent(Object.assign(new window.Event('keydown', { bubbles: true }), { key: 'Enter' }));
            expect(history.querySelector('#user-msg-u0')).not.toBeNull();
            expect(taskView.auto_scrolling_to_bottom).toBe(false);
            Object.defineProperty(history, 'scrollHeight', { value: 1000, configurable: true });
            Object.defineProperty(history, 'clientHeight', { value: 500, configurable: true });
            history.scrollTop = 499;
            history.dispatchEvent(new window.Event('scroll'));
            expect(taskView.auto_scrolling_to_bottom).toBe(false);
            history.scrollTop = 321;
            taskView.markViewHidden();
            expect(taskView._chatFind.visible).toBe(false);
            expect(history.scrollTop).toBe(321);
            taskView.markViewShown();
            expect(taskView._chatFind.visible).toBe(false);
            taskView.openChatFind();
            taskView.tryScrollToEnd = jest.fn();
            taskView.querySelector('#taskview-scroll-to-bottom-button').click();
            expect(taskView._chatFind.visible).toBe(false);
            expect(taskView.auto_scrolling_to_bottom).toBe(true);
        } finally {
            taskView._chatFind?.destroy();
            taskView._chatNavigation?.destroy();
            taskView._poolSegObserver?.disconnect();
            taskView._domSanitizer?.disconnect();
            document.removeEventListener('keydown', taskView._historyScrollKeydownHandler);
        }
    });

    test('重复点击已到达的位置不等待不会发生的 scrollend；无效目标不改变跟随状态', () => {
        const taskView = document.createElement('task-view') as any;
        taskView.task_id = 'navigation-noop';
        taskView.render();
        taskView._renderInitialHistoryWindow([createUserMessage('u1', 'Question')]);
        const history = taskView.getHistoryContainer();
        history.scrollTop = 500;
        history.scrollTo = jest.fn();
        Object.defineProperty(history, 'scrollHeight', { value: 1000, configurable: true });
        Object.defineProperty(history, 'clientHeight', { value: 500, configurable: true });
        history.getBoundingClientRect = () => ({ top: 0 });
        history.querySelector('#user-msg-u1').getBoundingClientRect = () => ({ top: 80 });
        taskView._navigateConversation('u1');
        expect(history.scrollTo).not.toHaveBeenCalled();
        expect(taskView._conversationJumpInProgress).toBe(false);
        taskView.setAutoScrollingToBottom(true);
        taskView._navigateConversation('missing');
        expect(taskView.auto_scrolling_to_bottom).toBe(true);
    });

    test('topmostVisibleIdx === 0 且 _hasOlderHistory 为 true 时，应触发 _loadOlderHistoryBatch', () => {
        const taskView = document.createElement('task-view') as any;
        taskView.setAttribute('task_id', 'task-test-1');
        taskView.task_id = 'task-test-1';
        taskView.task_status = 'stopped';

        const allMessages = Array.from({ length: 30 }, (_, i) =>
            createUserMessage(`msg-${String(i).padStart(3, '0')}`, `消息 ${i} 的内容`)
        );

        taskView._historyMessages = allMessages;
        taskView._historyRenderStartIndex = 10;
        taskView._renderedUserParts = new Map();

        taskView.render();

        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;
        historyContainer.innerHTML = allMessages
            .slice(10)
            .map((m: any) => createUserMessageHtml(m.message_id, m.content[0].text))
            .join('');

        const tops = [50, ...Array.from({ length: 19 }, (_, i) => 600 + i * 50)];
        mockRects(historyContainer, 0, 500, tops);

        // linkedom 缺少 scrollTo / scrollTop / scrollHeight，需要 mock
        (historyContainer as any).scrollTo = () => {};
        (historyContainer as any).scrollTop = 0;
        (historyContainer as any).scrollHeight = 1000;

        expect(taskView._hasOlderHistory()).toBe(true);

        const loadOlderSpy = jest.spyOn(taskView, '_loadOlderHistoryBatch');

        taskView._scrollToUserMessage('prev');

        expect(loadOlderSpy).toHaveBeenCalled();

        loadOlderSpy.mockRestore();
    });

    test('无可见用户消息且所有已渲染消息在下方时，应触发 _loadOlderHistoryBatch', () => {
        const taskView = document.createElement('task-view') as any;
        taskView.setAttribute('task_id', 'task-test-2');
        taskView.task_id = 'task-test-2';
        taskView.task_status = 'stopped';

        const allMessages = Array.from({ length: 30 }, (_, i) =>
            createUserMessage(`msg-${String(i).padStart(3, '0')}`, `消息 ${i} 的内容`)
        );

        taskView._historyMessages = allMessages;
        taskView._historyRenderStartIndex = 10;
        taskView._renderedUserParts = new Map();

        taskView.render();

        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;
        historyContainer.innerHTML = allMessages
            .slice(10)
            .map((m: any) => createUserMessageHtml(m.message_id, m.content[0].text))
            .join('');

        const tops = Array.from({ length: 20 }, (_, i) => 600 + i * 50);
        mockRects(historyContainer, 0, 500, tops);

        (historyContainer as any).scrollTo = () => {};
        (historyContainer as any).scrollTop = 0;
        (historyContainer as any).scrollHeight = 1000;

        expect(taskView._hasOlderHistory()).toBe(true);

        const loadOlderSpy = jest.spyOn(taskView, '_loadOlderHistoryBatch');

        taskView._scrollToUserMessage('prev');

        expect(loadOlderSpy).toHaveBeenCalled();

        loadOlderSpy.mockRestore();
    });

    test('target 是第一条已渲染用户消息且有未加载历史时，应触发 _loadOlderHistoryBatch', () => {
        const taskView = document.createElement('task-view') as any;
        taskView.setAttribute('task_id', 'task-test-3');
        taskView.task_id = 'task-test-3';
        taskView.task_status = 'stopped';

        const allMessages = Array.from({ length: 30 }, (_, i) =>
            createUserMessage(`msg-${String(i).padStart(3, '0')}`, `消息 ${i} 的内容`)
        );

        taskView._historyMessages = allMessages;
        taskView._historyRenderStartIndex = 10;
        taskView._renderedUserParts = new Map();

        taskView.render();

        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;
        historyContainer.innerHTML = allMessages
            .slice(10)
            .map((m: any) => createUserMessageHtml(m.message_id, m.content[0].text))
            .join('');

        // 模拟：第二条用户消息 (userMessages[1]) 在容器上方不可见，
        // 第一条用户消息 (userMessages[0]) 在容器下方不可见，
        // 全部消息都不在可见区域内 → topmostVisibleIdx === -1
        // for 循环从后往前找，userMessages[1] 的 bottom(50) <= containerTop(100) → target = userMessages[1]
        // 但 userMessages[1] !== userMessages[0]，不会触发加载
        //
        // 我们需要模拟：target === userMessages[0]
        // 即：只有 userMessages[0] 在容器上方
        // userMessages[0].top=50, bottom=100, container.top=200
        const tops = [50, 600, 650];
        mockRects(historyContainer, 200, 700, tops);

        (historyContainer as any).scrollTo = () => {};
        (historyContainer as any).scrollTop = 0;
        (historyContainer as any).scrollHeight = 1000;

        expect(taskView._hasOlderHistory()).toBe(true);

        const loadOlderSpy = jest.spyOn(taskView, '_loadOlderHistoryBatch');

        taskView._scrollToUserMessage('prev');

        // for 循环找到 userMessages[0]（只有它在容器上方）
        // target === userMessages[0] && _hasOlderHistory() → 应触发加载
        expect(loadOlderSpy).toHaveBeenCalled();

        loadOlderSpy.mockRestore();
    });

    function createNextTaskView(
        taskId: string,
        html: string,
        containerTop: number,
        containerBottom: number,
        tops: number[]
    ) {
        const taskView = document.createElement('task-view') as any;
        taskView.setAttribute('task_id', taskId);
        taskView.task_id = taskId;
        taskView.task_status = 'stopped';
        taskView._historyMessages = [];
        taskView._historyRenderStartIndex = 0;
        taskView._renderedUserParts = new Map();
        taskView.render();

        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;
        historyContainer.innerHTML = html;
        mockRects(historyContainer, containerTop, containerBottom, tops);
        (historyContainer as any).scrollTo = jest.fn();
        (historyContainer as any).scrollTop = 0;
        (historyContainer as any).scrollHeight = 1000;
        return { taskView, historyContainer };
    }

    test('next 已到最后一条用户消息时以动画滚动到底部', () => {
        const html = [createUserMessageHtml('msg-0', '消息 0'), createUserMessageHtml('msg-1', '消息 1')].join('');
        // 两条用户消息都在视口内，最后一条已可见 → 再往下没有用户消息可跳
        const { taskView, historyContainer } = createNextTaskView('task-next-end', html, 0, 500, [50, 200]);
        // 当前位置离底部还有距离，才谈得上「有动画地滚过去」
        (historyContainer as any).clientHeight = 500;
        (historyContainer as any).scrollTop = 100;

        const smoothScrollToEnd = jest.spyOn(taskView, 'smoothScrollToEnd');

        taskView._scrollToUserMessage('next');

        expect(smoothScrollToEnd).toHaveBeenCalledTimes(1);
        // 走的是「滚到底部」的平滑滚动（1000-500=500），而不是消息级跳转的位置
        expect(historyContainer.scrollTo).toHaveBeenCalledTimes(1);
        expect(historyContainer.scrollTo).toHaveBeenCalledWith({ top: 500, behavior: 'smooth' });

        smoothScrollToEnd.mockRestore();
    });

    test('next 仍有下一条用户消息时跳转而不触发滚动到底部', () => {
        const html = [createUserMessageHtml('msg-0', '消息 0'), createUserMessageHtml('msg-1', '消息 1')].join('');
        // 只有第一条可见，第二条在视口下方 → 应跳到第二条
        const { taskView, historyContainer } = createNextTaskView('task-next-more', html, 0, 500, [50, 800]);

        const smoothScrollToEnd = jest.spyOn(taskView, 'smoothScrollToEnd');

        taskView._scrollToUserMessage('next');

        expect(smoothScrollToEnd).not.toHaveBeenCalled();
        expect(historyContainer.scrollTo).toHaveBeenCalledWith({ top: 780, behavior: 'smooth' });
        expect(taskView.auto_scrolling_to_bottom).toBe(false);

        smoothScrollToEnd.mockRestore();
    });

    describe('smoothScrollToEnd', () => {
        function setupScrollableTaskView(taskId: string) {
            const taskView = document.createElement('task-view') as any;
            taskView.setAttribute('task_id', taskId);
            taskView.task_id = taskId;
            taskView.task_status = 'stopped';
            taskView._historyMessages = [];
            taskView._historyRenderStartIndex = 0;
            taskView._renderedUserParts = new Map();
            taskView.render();
            const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;
            (historyContainer as any).scrollTo = jest.fn();
            Object.defineProperty(historyContainer, 'scrollHeight', { value: 1000, configurable: true });
            Object.defineProperty(historyContainer, 'clientHeight', { value: 500, configurable: true });
            return { taskView, historyContainer };
        }

        test('离底部有距离时使用平滑滚动并重新锁定跟随', () => {
            const { taskView, historyContainer } = setupScrollableTaskView('task-smooth-bottom');
            (historyContainer as any).scrollTop = 100;
            taskView.setAutoScrollingToBottom(false);

            taskView.smoothScrollToEnd();

            expect(historyContainer.scrollTo).toHaveBeenCalledWith({ top: 500, behavior: 'smooth' });
            expect(taskView.auto_scrolling_to_bottom).toBe(true);
            taskView._endSmoothScrollFollowSuspension();
        });

        test('已经在底部时不产生多余的平滑滚动', () => {
            const { taskView, historyContainer } = setupScrollableTaskView('task-smooth-bottom-noop');
            (historyContainer as any).scrollTop = 500;
            taskView.setAutoScrollingToBottom(false);
            const tryScrollToEnd = jest.spyOn(taskView, 'tryScrollToEnd');

            taskView.smoothScrollToEnd();

            expect(historyContainer.scrollTo).not.toHaveBeenCalled();
            expect(tryScrollToEnd).toHaveBeenCalled();
            expect(taskView.auto_scrolling_to_bottom).toBe(true);

            tryScrollToEnd.mockRestore();
        });

        test('动画期间挂起瞬间跟随，否则流式输出会打断并退化成瞬移', () => {
            const { taskView, historyContainer } = setupScrollableTaskView('task-smooth-suspend');
            (historyContainer as any).scrollTop = 100;

            taskView.smoothScrollToEnd();
            // 模拟流式 token / ResizeObserver 在动画期间触发的跟随请求
            taskView.tryScrollToEnd();

            // tryScrollToEnd 通过 rAF 写 scrollTop；挂起期间不应排队
            expect(taskView._scrollRafId).toBeNull();
            expect(taskView._smoothScroll).not.toBeNull();

            taskView._endSmoothScrollFollowSuspension();
        });

        test('scrollend 到来后恢复跟随并补位动画期间新增的内容', () => {
            const { taskView, historyContainer } = setupScrollableTaskView('task-smooth-scrollend');
            (historyContainer as any).scrollTop = 100;
            taskView.smoothScrollToEnd();
            const tryScrollToEnd = jest.spyOn(taskView, 'tryScrollToEnd');

            historyContainer.dispatchEvent(new window.Event('scrollend'));

            expect(tryScrollToEnd).toHaveBeenCalled();
            // 恢复后不再挂起
            expect(taskView._smoothScroll).toBeNull();
        });

        test('浏览器不派发 scrollend 时由兜底定时器恢复跟随，不会永久停摆', () => {
            jest.useFakeTimers();
            try {
                const { taskView, historyContainer } = setupScrollableTaskView('task-smooth-fallback');
                (historyContainer as any).scrollTop = 100;
                taskView.smoothScrollToEnd();
                expect(taskView._smoothScroll).not.toBeNull();

                jest.advanceTimersByTime(800);

                expect(taskView._smoothScroll).toBeNull();
            } finally {
                jest.useRealTimers();
            }
        });

        test('用户主动滚动时放弃在途动画，不与用户操作拉扯', () => {
            const { taskView, historyContainer } = setupScrollableTaskView('task-smooth-user-intent');
            (historyContainer as any).scrollTop = 100;
            taskView.smoothScrollToEnd();
            (historyContainer.scrollTo as jest.Mock).mockClear();

            // 用户上滚：应先打断动画（instant 归位到当前偏移），再按正常流程解锁
            taskView._markUserScrollIntent(-1);

            expect(historyContainer.scrollTo).toHaveBeenCalledWith({ top: 100, behavior: 'instant' });
            expect(taskView._smoothScroll).toBeNull();
        });

        test('动画在途时调用 forceScrollToEnd 会结束挂起，保证瞬间跟随即时生效', () => {
            const { taskView, historyContainer } = setupScrollableTaskView('task-smooth-force');
            (historyContainer as any).scrollTop = 100;
            taskView.smoothScrollToEnd();

            taskView.forceScrollToEnd();

            expect(taskView._smoothScroll).toBeNull();
            expect(taskView.auto_scrolling_to_bottom).toBe(true);
        });

        test('动画自身产生的 scroll 不会解除刚锁定的底部跟随', () => {
            const taskView = document.createElement('task-view') as any;
            taskView.task_id = 'task-smooth-scroll-lock';
            taskView.render();
            taskView.setUpEventListeners();
            const historyContainer = taskView.getHistoryContainer();
            (historyContainer as any).scrollTo = jest.fn();
            Object.defineProperty(historyContainer, 'scrollHeight', { value: 5000, configurable: true });
            Object.defineProperty(historyContainer, 'clientHeight', { value: 500, configurable: true });
            historyContainer.scrollTop = 100;

            taskView.smoothScrollToEnd();
            expect(taskView.auto_scrolling_to_bottom).toBe(true);

            // 动画途中的一帧：视图仍远离底部，且用户滚动意图窗口是热的
            // （只用时间戳模拟窗口，避免走 _markUserScrollIntent 打断动画）
            historyContainer.scrollTop = 1000;
            taskView._lastUserScrollTs = Date.now();
            historyContainer.dispatchEvent(new window.Event('scroll'));

            expect(taskView.auto_scrolling_to_bottom).toBe(true);

            taskView._endSmoothScrollFollowSuspension();
            taskView._chatFind?.destroy();
            taskView._chatNavigation?.destroy();
            taskView._poolSegObserver?.disconnect();
            taskView._domSanitizer?.disconnect();
            document.removeEventListener('keydown', taskView._historyScrollKeydownHandler);
        });

        test('滚到底部动画在途时点「下一条」消息跳转会接管滚动，不让两条动画互抢', () => {
            const html = [createUserMessageHtml('msg-0', '消息 0'), createUserMessageHtml('msg-1', '消息 1')].join('');
            // 只有第一条可见，第二条在视口下方 → 点 next 是真正的消息级跳转
            const { taskView, historyContainer } = createNextTaskView('task-smooth-takeover', html, 0, 500, [50, 800]);
            (historyContainer as any).clientHeight = 500;
            (historyContainer as any).scrollHeight = 5000;
            (historyContainer as any).scrollTop = 100;

            // 先点「滚动到底部」，动画在途（跟随被挂起）
            taskView.smoothScrollToEnd();
            expect(taskView._smoothScroll).not.toBeNull();
            (historyContainer.scrollTo as jest.Mock).mockClear();

            // 再点「下一条」：应以消息跳转为准，并且挂起态被解除
            taskView._scrollToUserMessage('next');

            expect(taskView._smoothScroll).toBeNull();
            // 当前 scrollTop=100，目标消息在视口下方 780px 处
            expect(historyContainer.scrollTo).toHaveBeenCalledWith({ top: 880, behavior: 'smooth' });
            expect(taskView.auto_scrolling_to_bottom).toBe(false);

            taskView._endSmoothScrollFollowSuspension();
        });
    });
});
