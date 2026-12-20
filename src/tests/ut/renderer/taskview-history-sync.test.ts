import { beforeAll, beforeEach, afterEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { conversationOptions } from '../../../main/applications/todomgr/renderer/conversation.js';
import { taskInitialSubmissions } from '../../../renderer/utils/task-initial-submissions.js';

const realTimerGlobals = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    setImmediate: globalThis.setImmediate,
    clearImmediate: globalThis.clearImmediate
};

function restoreRealTimerGlobals(): void {
    jest.useRealTimers();
    Object.assign(globalThis, realTimerGlobals);
}

/**
 * 任务执行完成后立即复制 / 导出，必须能拿到刚结束的消息内容。
 *
 * 回归背景：流式期间通过 progress 到达的新消息只更新 DOM 与
 * _assistantPartsByMessage 缓存，从不并入 _historyMessages；而
 * 复制按钮与 HTML 导出都以 _historyMessages 为数据源，导致
 * 任务一结束就复制不到内容、导出 HTML 缺少整轮对话。
 * 重启后 reload() 从磁盘拉全量才恢复正常。
 */
describe('task-view streaming history sync (copy/export source)', () => {
    let receive: (progress: Record<string, unknown>) => void;
    let view: any;
    let writeText: ReturnType<typeof jest.fn>;

    async function mountView(taskId: string, background = false) {
        view = document.createElement('task-view');
        view.setAttribute('task_id', taskId);
        view.setAttribute('embedded', '');
        if (background) view.setAttribute('data-background', '');
        const ready = new Promise<void>((resolve) => {
            view.addEventListener('task-view-content-ready', () => resolve(), { once: true });
        });
        document.body.appendChild(view);
        await ready;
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
            CSS: {
                escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, '\\$&')
            },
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
                setTaskLoading(loading: boolean) {
                    this.toggleAttribute('data-test-loading', loading);
                }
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

    beforeEach(async () => {
        receive = undefined as unknown as (progress: Record<string, unknown>) => void;
        window.taskManagerAPI = {
            getFullTask: jest.fn(async () => ({ task_status: 'running', chat_context: { messages: [] } })),
            getModelContextSize: jest.fn(async () => 0),
            getTaskTodos: jest.fn(async () => []),
            subscribeTaskUpdate: jest.fn(async (_id: unknown, callback: typeof receive) => {
                receive = callback;
                return 'history-sync-sub';
            }),
            unsubscribeTaskUpdate: jest.fn(async () => undefined)
        };
        await mountView('history-sync-task');

        writeText = jest.fn(async () => undefined);
        Object.defineProperty(globalThis, 'navigator', {
            value: { languages: ['zh-CN'], language: 'zh-CN', clipboard: { writeText } },
            configurable: true
        });
    });

    afterEach(() => {
        view?.remove();
        restoreRealTimerGlobals();
    });

    const textPart = (text: string) => ({
        type: 'text',
        text,
        rendered: `<p>${text}</p>`
    });

    test('loads the first message if it arrives while the live subscription is being registered', async () => {
        view.remove();
        const part = textPart('first message');
        const firstMessage = { role: 'user', message_id: 'first-user', content: [part] };
        const messages: (typeof firstMessage)[] = [];
        window.taskManagerAPI.getFullTask = jest.fn(async () => ({
            task_status: 'running',
            chat_context: { messages: [...messages] }
        }));
        window.taskManagerAPI.subscribeTaskUpdate = jest.fn(async () => {
            messages.push(firstMessage);
            return 'history-sync-first-message';
        });

        await mountView('first-message-task');

        expect(view.querySelector('#user-msg-first-user')?.textContent).toContain(part.text);
    });

    test.each([false, true])(
        'renders a first message received during reload once (in snapshot: %s)',
        async (inSnapshot) => {
            view.remove();
            const part = textPart('first message');
            window.taskManagerAPI.getFullTask = jest.fn(async () => {
                receive?.({
                    type: 'user',
                    task_status: 'running',
                    message_id: 'first-user',
                    last_part: part,
                    task_update_sequence: 1
                });
                return {
                    task_status: inSnapshot ? 'running' : 'waiting',
                    task_update_sequence: inSnapshot ? 1 : 0,
                    chat_context: {
                        messages: inSnapshot ? [{ role: 'user', message_id: 'first-user', content: [part] }] : []
                    }
                };
            });
            receive = undefined as unknown as typeof receive;
            await mountView('first-message-task');

            expect(view.querySelectorAll('#user-msg-first-user')).toHaveLength(1);
            expect(
                view._historyMessages.find((message: any) => message.message_id === 'first-user')?.content
            ).toHaveLength(1);
        }
    );

    test('ignores assistant frames already covered by the first snapshot and replays newer frames', async () => {
        view.remove();
        const frame = (text: string, sequence: number) => ({
            type: 'assistant',
            task_status: 'running',
            message_id: 'first-reply',
            last_part_index: 0,
            last_part: textPart(text),
            streaming: true,
            task_update_sequence: sequence
        });
        window.taskManagerAPI.getFullTask = jest.fn(async () => {
            receive(frame('old reply', 1));
            return {
                task_status: 'running',
                task_update_sequence: 2,
                chat_context: {
                    messages: [{ role: 'assistant', message_id: 'first-reply', content: [textPart('full snapshot')] }]
                }
            };
        });

        await mountView('first-message-task');
        receive(frame('late old reply', 2));
        view._assistantProgressBuffer.flush();
        expect(view.querySelector('#message-container-first-reply')?.textContent).toContain('full snapshot');

        receive(frame('new reply', 3));
        view._assistantProgressBuffer.flush();
        expect(view.querySelector('#message-container-first-reply')?.textContent).toContain('new reply');
    });

    test('does not revive a stopped task when its first user event predates the snapshot', async () => {
        view.remove();
        const part = textPart('first message');
        window.taskManagerAPI.getFullTask = jest.fn(async () => {
            receive({
                type: 'user',
                task_status: 'running',
                message_id: 'first-user',
                last_part: part,
                task_update_sequence: 1
            });
            return {
                task_status: 'stopped',
                task_update_sequence: 1,
                chat_context: { messages: [{ role: 'user', message_id: 'first-user', content: [part] }] }
            };
        });

        await mountView('first-message-task');
        expect(view.task_status).toBe('stopped');
        expect(view.querySelector('#user-msg-first-user')?.textContent).toContain(part.text);
    });

    test('replays the buffered first message if initial history cannot be rendered', async () => {
        view.remove();
        const part = textPart('first message');
        window.taskManagerAPI.getFullTask = jest.fn(async () => {
            jest.spyOn(view, '_renderInitialHistoryWindow').mockImplementationOnce(() => {
                throw new Error('render failed');
            });
            receive({
                type: 'user',
                task_status: 'running',
                message_id: 'first-user',
                last_part: part,
                task_update_sequence: 1
            });
            return { task_status: 'running', task_update_sequence: 1, chat_context: { messages: [] } };
        });

        await mountView('first-message-task');
        expect(view.querySelector('#user-msg-first-user')?.textContent).toContain(part.text);
    });

    test('applies a queue update newer than the snapshot in a background view', async () => {
        view.remove();
        window.taskManagerAPI.getFullTask = jest.fn(async () => {
            receive({
                type: 'input_queue',
                task_status: 'running',
                steering_turn_id: 'live-turn',
                inputs: [],
                returned_user_inputs: [],
                task_update_sequence: 2
            });
            return {
                task_status: 'running',
                steering_turn_id: 'snapshot-turn',
                task_update_sequence: 1,
                chat_context: { messages: [] }
            };
        });

        await mountView('background-task', true);
        expect(view._steeringTurnId).toBe('live-turn');
    });

    test.each([false, true])(
        'waits for the final replayed status before sending queued input (running: %s)',
        async (running) => {
            view.remove();
            const submitMessage = jest.fn(async () => undefined);
            window.taskManagerAPI.submitMessage = submitMessage;
            window.taskManagerAPI.getFullTask = jest.fn(async () => {
                view.messageQueue.push({ id: 'queued', message: 'queued input' });
                receive({ type: 'user', task_status: 'stopped', task_update_sequence: 1 });
                if (running) receive({ type: 'user', task_status: 'running', task_update_sequence: 2 });
                return { task_status: 'running', task_update_sequence: 0, chat_context: { messages: [] } };
            });

            await mountView('replaying-task');
            expect(submitMessage).toHaveBeenCalledTimes(running ? 0 : 1);
        }
    );

    test('keeps the input locked until the initial homepage submission settles', async () => {
        view.remove();
        const taskId = 'pending-homepage-send';
        let finish!: () => void;
        const submission = new Promise<void>((resolve) => {
            finish = resolve;
        }).finally(() => taskInitialSubmissions.delete(taskId));
        taskInitialSubmissions.set(taskId, submission);
        const submitMessage = jest.fn(async () => undefined);
        window.taskManagerAPI.submitMessage = submitMessage;
        window.taskManagerAPI.getFullTask = jest.fn(async () => ({
            task_status: 'waiting',
            chat_context: { messages: [] }
        }));

        try {
            await mountView(taskId);
            const input = view.querySelector('agent-input');
            expect(input.hasAttribute('data-test-loading')).toBe(true);
            input.dispatchEvent(new CustomEvent('submit', { detail: { message: 'second' } }));
            await Promise.resolve();
            expect(submitMessage).not.toHaveBeenCalled();

            finish();
            await submission;
            expect(input.hasAttribute('data-test-loading')).toBe(false);
            input.dispatchEvent(new CustomEvent('submit', { detail: { message: 'second' } }));
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(submitMessage).toHaveBeenCalledWith(taskId, {
                message: 'second',
                submissionId: expect.any(String)
            });
        } finally {
            finish();
            await submission;
        }
    });

    test('assistant streaming frames sync the message into _historyMessages', () => {
        receive({
            type: 'assistant',
            task_status: 'running',
            message_id: 'stream-msg',
            last_part_index: 0,
            last_part: textPart('流式回复'),
            streaming: true
        });
        view._assistantProgressBuffer.flush();

        const message = view._historyMessages.find((m: any) => m.message_id === 'stream-msg');
        expect(message).toBeDefined();
        expect(message.role).toBe('assistant');
        expect(message.content[0].text).toBe('流式回复');
    });

    test('streaming assistant message after internal user progress marks the previous assistant as continuation', () => {
        // hook 拒绝自动恢复的实时序列：assistant 流式输出 → internal user 消息
        // （不可渲染，不入历史）→ 恢复后的新 assistant 流式输出。新气泡上屏时
        // 应给前一条 assistant 气泡补打 data-continuation 标记
        receive({
            type: 'assistant',
            task_status: 'running',
            message_id: 'stream-assistant-1',
            last_part_index: 0,
            last_part: textPart('第一段回复'),
            streaming: true
        });
        receive({
            type: 'user',
            task_status: 'running',
            message_id: 'internal-user-1',
            last_part_index: 0,
            last_part: textPart('内部纠错提示'),
            isLastPart: true,
            rawText: '内部纠错提示',
            internal: true,
            timestamp: 1792408932354
        });
        receive({
            type: 'assistant',
            task_status: 'running',
            message_id: 'stream-assistant-2',
            last_part_index: 0,
            last_part: textPart('恢复后的回复'),
            streaming: true
        });
        view._assistantProgressBuffer.flush();

        expect(view.querySelector('#message-container-stream-assistant-2')).toBeDefined();
        const previousWrapper = view
            .querySelector('#message-container-stream-assistant-1')
            ?.closest('.od-assistant-msg-container');
        expect(previousWrapper?.getAttribute('data-continuation')).toBe('true');
        expect(view.textContent).not.toContain('内部纠错提示');
    });

    test('terminal assistant_replace syncs the final full message into _historyMessages', () => {
        receive({
            type: 'assistant_replace',
            task_status: 'stopped',
            message_id: 'final-msg',
            parts: [textPart('最终回复')],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
        });

        const message = view._historyMessages.find((m: any) => m.message_id === 'final-msg');
        expect(message).toBeDefined();
        expect(message.role).toBe('assistant');
        expect(message.content[0].text).toBe('最终回复');
        expect(message.usage).toEqual({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
    });

    test('user progress syncs the user message into _historyMessages', () => {
        receive({
            type: 'user',
            task_status: 'running',
            message_id: 'user-msg',
            last_part_index: 0,
            last_part: textPart('测试问题'),
            isLastPart: true,
            rawText: '测试问题',
            timestamp: 1792408932354
        });

        const message = view._historyMessages.find((m: any) => m.message_id === 'user-msg');
        expect(message).toBeDefined();
        expect(message.role).toBe('user');
        expect(message.content[0].text).toBe('测试问题');
        expect(message.rawText).toBe('测试问题');
    });

    test('copying an assistant message right after task completion writes the final text', async () => {
        receive({
            type: 'user',
            task_status: 'running',
            message_id: 'copy-user',
            last_part_index: 0,
            last_part: textPart('问题'),
            isLastPart: true,
            rawText: '问题',
            timestamp: 1792408932354
        });
        receive({
            type: 'assistant_replace',
            task_status: 'stopped',
            message_id: 'copy-assistant',
            parts: [textPart('最终回复内容')]
        });

        await view._handleCopyMessage('copy-assistant');
        expect(writeText).toHaveBeenCalledWith('最终回复内容');
    });

    test('同轮引导和内部续答仍隐藏摘要，追问保留原文', async () => {
        Object.assign(view, conversationOptions({ id: 'test', automationId: 'daily' }));
        const tail = '{"opendesk_run_summary":"摘要"}';
        const prompt = { type: 'user', task_status: 'running', last_part: textPart('输入'), isLastPart: true };
        const answer = { type: 'assistant_replace', task_status: 'stopped', parts: [textPart('正文\n' + tail)] };
        receive({ ...prompt, message_id: 'u' });
        receive({ ...answer, message_id: 'a' });
        receive({ ...prompt, message_id: 's', metadata: { origin: { reason: 'steer' } } });
        receive({ ...answer, message_id: 'b', parts: [textPart('  开头'), textPart('正文  '), textPart(tail)] });
        const result = view.querySelector('#message-content-b .od-final-result');
        expect(result.textContent).toMatch(/开头\s*正文/);
        expect(result.textContent).not.toContain(tail);
        await view._handleCopyMessage('b');
        expect(writeText).toHaveBeenLastCalledWith('  开头\n正文  ');
        view._historyMessages.push({ role: 'user', internal: true, content: [] });
        receive({ ...answer, message_id: 'continued' });
        await view._handleCopyMessage('continued');
        expect(writeText).toHaveBeenLastCalledWith('正文');
        receive({ ...prompt, message_id: 'follow' });
        receive({ ...answer, message_id: 'c' });
        await view._handleCopyMessage('c');
        expect(writeText).toHaveBeenLastCalledWith('正文\n' + tail);
    });

    test('exported HTML includes the turn that just finished', () => {
        receive({
            type: 'user',
            task_status: 'running',
            message_id: 'export-user',
            last_part_index: 0,
            last_part: textPart('导出测试问题'),
            isLastPart: true,
            rawText: '导出测试问题',
            timestamp: 1792408932354
        });
        receive({
            type: 'assistant_replace',
            task_status: 'stopped',
            message_id: 'export-assistant',
            parts: [textPart('导出测试回复')]
        });

        const html = view._renderFullHistoryForExport().join('');
        expect(html).toContain('导出测试问题');
        expect(html).toContain('导出测试回复');
    });

    test('copy falls back to the streaming parts cache when history lacks the message', async () => {
        // 消息仅在流式缓存中（历史里没有）也要能复制出原始 markdown
        view._assistantPartsByMessage.set('cache-only', [textPart('缓存中的回复')]);

        await view._handleCopyMessage('cache-only');
        expect(writeText).toHaveBeenCalledWith('缓存中的回复');
    });

    test('copy DOM fallback finds markdown blocks nested in the output flow wrapper', async () => {
        // DOM 兜底：内容包裹在 .od-assistant-output-flow 内（非 message-content 直接子元素）
        view._historyMessages = [];
        view._assistantPartsByMessage.delete('dom-only');
        view.getHistoryContainer().innerHTML =
            '<div id="message-content-dom-only">' +
            '<div class="od-assistant-output-flow"><div class="od-final-result markdown-body">DOM 兜底回复</div></div>' +
            '</div>';

        await view._handleCopyMessage('dom-only');
        expect(writeText).toHaveBeenCalledWith('DOM 兜底回复');
    });
});
