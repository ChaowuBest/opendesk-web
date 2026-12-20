import { conversationOptions } from '../../../main/applications/todomgr/renderer/conversation.js';
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

/**
 * 组件内部会为流式渲染、目标刷新防抖、面板动画等调度真实定时器；linkedom
 * 环境下被测视图常常不经过完整销毁生命周期就被丢弃，这些定时器会悬空并
 * 撑住 jest worker 的事件循环，导致 `npm run test` 结束时出现
 * "A worker process has failed to exit gracefully" 警告。这里跟踪本文件
 * 运行期间创建的真实定时器并在每个用例结束后统一清理（fake timers 期间
 * 创建的定时器活在 fake clock 里，不经过包装，无需处理）。
 */
const trackedRealTimers = new Set<ReturnType<typeof setTimeout>>();
const rawSetTimeout = globalThis.setTimeout.bind(globalThis);
const rawClearTimeout = globalThis.clearTimeout.bind(globalThis);
const rawSetInterval = globalThis.setInterval.bind(globalThis);
const rawClearInterval = globalThis.clearInterval.bind(globalThis);
globalThis.setTimeout = ((handler: TimerHandler, timeout?: number, ...rest: unknown[]) => {
    const id = rawSetTimeout(handler, timeout, ...(rest as []));
    trackedRealTimers.add(id);
    return id;
}) as typeof setTimeout;
globalThis.setInterval = ((handler: TimerHandler, timeout?: number, ...rest: unknown[]) => {
    const id = rawSetInterval(handler, timeout, ...(rest as []));
    trackedRealTimers.add(id);
    return id;
}) as typeof setInterval;

afterEach(() => {
    for (const id of trackedRealTimers) {
        rawClearTimeout(id);
        rawClearInterval(id);
    }
    trackedRealTimers.clear();
});

/**
 * 与 goal.test.ts 保持一致的处理：
 * 部分 Node + Jest ESM 组合下，jest.useRealTimers() 恢复后会把计时器全局变量
 * 置为 undefined（表现为后续用例 ReferenceError: setInterval is not defined），
 * 因此在模块加载时保存真实计时器引用，恢复时显式写回 globalThis。
 * 注意必须在定时器包装安装之后再捕获，恢复时才能保住包装。
 */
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

describe('task-view message queue', () => {
    let submitMessage: jest.Mock;

    test('refreshes the actual waiting state after a first submission fails', async () => {
        const view = document.createElement('task-view') as any;
        view.task_id = 'waiting-task';
        view.task_status = 'waiting';
        view.reload = jest.fn(async () => {
            view.task_status = 'waiting';
        });
        view._showWaitingAssistantPlaceholder = jest.fn();
        view.forceScrollToEnd = jest.fn();
        submitMessage.mockRejectedValue(new Error('task unavailable'));

        await expect(view._submitInputMessage({ message: 'first input' })).resolves.toBe(false);

        expect(submitMessage).toHaveBeenCalledTimes(4);
        expect(view.reload).toHaveBeenCalledTimes(1);
        expect(view.task_status).toBe('waiting');
    });

    test('retries a first submission with the same ID until it is confirmed', async () => {
        const view = document.createElement('task-view') as any;
        view.task_id = 'waiting-task';
        view.task_status = 'waiting';
        view._showWaitingAssistantPlaceholder = jest.fn();
        view.forceScrollToEnd = jest.fn();
        submitMessage.mockRejectedValueOnce(new Error('task unavailable'));

        await expect(view._submitInputMessage({ message: 'first input' })).resolves.toBe(true);
        expect(submitMessage).toHaveBeenCalledTimes(2);
        expect(submitMessage.mock.calls[0][1]).toEqual(submitMessage.mock.calls[1][1]);
        expect(submitMessage.mock.calls[0][1]).toMatchObject({ submissionId: expect.any(String) });
    });

    test('does not retry a confirmed validation error through the task manager bridge', async () => {
        const { submitTaskInput } = await import('../../../renderer/utils/submit-task-input.js');
        const submitMessageResult = jest.fn(async () => ({
            status: 'error' as const,
            message: 'unsupported attachment'
        }));
        window.taskManagerAPI.submitMessageResult = submitMessageResult;

        await expect(submitTaskInput('task-1', { message: 'hello' })).rejects.toThrow('unsupported attachment');
        expect(submitMessageResult).toHaveBeenCalledTimes(1);
        expect(submitMessage).not.toHaveBeenCalled();
    });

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
        // 组件里 window.setTimeout 与裸 setTimeout 两种调用路径都要进定时器跟踪
        window.setTimeout = globalThis.setTimeout;
        window.setInterval = globalThis.setInterval;
        window.clearTimeout = globalThis.clearTimeout;
        window.clearInterval = globalThis.clearInterval;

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
                setQueue = jest.fn();
            }
        );

        await import('../../../renderer/components/taskview.js');
    });

    beforeEach(() => {
        submitMessage = jest.fn(async () => undefined);
        window.taskManagerAPI = {
            submitMessage
        };
    });

    test('refreshes the visible snapshot when the main process has swapped the task out', async () => {
        const view = document.createElement('task-view') as any;
        Object.defineProperty(view, 'isConnected', { value: true });
        view.task_id = 'cached';
        view.subscription_id = 'view-id';
        view._taskUpdateHandler = jest.fn();
        view.reload = jest.fn(async () => undefined);
        window.taskManagerAPI.renewTaskViewMemory = jest.fn(async () => false);
        window.taskManagerAPI.unsubscribeTaskUpdate = jest.fn(async () => undefined);
        window.taskManagerAPI.subscribeTaskUpdate = jest.fn(async () => 'restored');

        await Promise.all([view.refreshTaskMemoryIfNeeded(), view.refreshTaskMemoryIfNeeded()]);
        expect(window.taskManagerAPI.renewTaskViewMemory).toHaveBeenCalledWith('cached', 'view-id');
        expect(window.taskManagerAPI.unsubscribeTaskUpdate).toHaveBeenCalledWith('cached', 'view-id');
        expect(window.taskManagerAPI.subscribeTaskUpdate).toHaveBeenCalledTimes(1);
        expect(window.taskManagerAPI.subscribeTaskUpdate).toHaveBeenCalledWith('cached', view._taskUpdateHandler, true);
        expect(view.subscription_id).toBe('restored');
        expect(view.reload).toHaveBeenCalledTimes(1);
    });

    test('opening a view whose initial subscription failed restores its live updates as well as the snapshot', async () => {
        const view = document.createElement('task-view') as any;
        Object.defineProperty(view, 'isConnected', { value: true });
        view.task_id = 'cached';
        view._taskUpdateHandler = jest.fn();
        view.reload = jest.fn(async () => undefined);
        window.taskManagerAPI.renewTaskViewMemory = jest.fn(async () => true);
        window.taskManagerAPI.subscribeTaskUpdate = jest.fn(async () => 'renewed');

        await Promise.all([view.refreshTaskMemoryIfNeeded(), view.refreshTaskMemoryIfNeeded()]);

        expect(window.taskManagerAPI.subscribeTaskUpdate).toHaveBeenCalledTimes(1);
        expect(window.taskManagerAPI.subscribeTaskUpdate).toHaveBeenCalledWith('cached', view._taskUpdateHandler, true);
        expect(view.subscription_id).toBe('renewed');
        expect(view.reload).toHaveBeenCalledTimes(1);
    });

    test('restores an expired subscription before catching up on updates skipped by a hidden window', async () => {
        const view = document.createElement('task-view') as any;
        Object.defineProperty(view, 'isConnected', { value: true });
        view.task_id = 'cached';
        view.subscription_id = 'expired';
        view._taskUpdateHandler = jest.fn();
        let subscriptionAtReload: string | undefined;
        view.reload = jest.fn(async () => {
            subscriptionAtReload = view.subscription_id;
        });
        window.taskManagerAPI.renewTaskViewMemory = jest.fn(async () => false);
        window.taskManagerAPI.unsubscribeTaskUpdate = jest.fn(async () => undefined);
        window.taskManagerAPI.subscribeTaskUpdate = jest.fn(async () => 'restored');

        view._backgroundUpdateGate.markPendingReload();
        view._backgroundUpdateGate.onWindowBecameVisible();
        await new Promise<void>((resolve) => setImmediate(resolve));

        expect(window.taskManagerAPI.renewTaskViewMemory).toHaveBeenCalledWith('cached', 'expired');
        expect(window.taskManagerAPI.subscribeTaskUpdate).toHaveBeenCalledTimes(1);
        expect(view.reload).toHaveBeenCalledTimes(1);
        expect(subscriptionAtReload).toBe('restored');
    });

    test('switching back to a cached view with a live subscription refreshes history without resubscribing', async () => {
        const view = document.createElement('task-view') as any;
        Object.defineProperty(view, 'isConnected', { value: true });
        view.task_id = 'cached';
        view.subscription_id = 'active';
        view._taskUpdateHandler = jest.fn();
        view.reload = jest.fn(async () => undefined);
        window.taskManagerAPI.renewTaskViewMemory = jest.fn(async () => true);
        window.taskManagerAPI.subscribeTaskUpdate = jest.fn();

        await view.refreshTaskMemoryIfNeeded();
        expect(view.reload).not.toHaveBeenCalled();
        await view.refreshTaskMemoryIfNeeded(undefined, true);
        expect(view.reload).toHaveBeenCalledTimes(1);
        expect(window.taskManagerAPI.subscribeTaskUpdate).not.toHaveBeenCalled();
    });

    test('disconnecting the owner removes the user-message menu from the document', () => {
        const view = document.createElement('task-view') as any;
        view.innerHTML = '<div data-message-id="test"><div class="bubble">hello</div></div>';
        const bubble = view.querySelector('.bubble');
        view.constructor._showUserMsgContextMenu(0, 0, bubble, bubble.parentElement);
        expect(document.getElementById('od-user-msg-ctx')).not.toBeNull();

        try {
            view.disconnectedCallback();
            expect(document.getElementById('od-user-msg-ctx')).toBeNull();
        } finally {
            view.constructor._dismissUserMsgContextMenu();
        }
    });

    test('disconnecting during a sidebar drag releases the window-level drag handlers', () => {
        const view = document.createElement('task-view') as any;
        view.task_id = 'drag';
        view.innerHTML =
            '<div id="task-drag-content-row"><div id="task-drag-resizer"></div><div id="task-drag-artifacts"></div></div>';
        view.querySelector('#task-drag-content-row').getBoundingClientRect = () => ({ right: 900, width: 900 });
        view._initRightSidebarResize();
        const down = new window.Event('pointerdown');
        Object.defineProperties(down, { button: { value: 0 }, pointerId: { value: 1 } });
        view.querySelector('#task-drag-resizer').dispatchEvent(down);
        expect(document.body.style.cursor).toBe('col-resize');
        view.disconnectedCallback();
        expect(document.body.style.cursor).toBe('');
        expect(view.querySelector('#task-drag-artifacts').style.pointerEvents).toBe('');
    });

    test('steering sends input without stopping or submitting a replacement turn', async () => {
        const steerMessage = jest.fn(async () => ({ status: 'ok' }));
        const interruptForNewMessage = jest.fn();
        window.taskManagerAPI = { steerMessage, interruptForNewMessage, submitMessage };
        const view = document.createElement('task-view') as any;
        view.task_id = 'steer-task';
        view._steeringTurnId = 'turn-a';
        view.task_status = 'running';
        view._handleRunningGoalInput = jest.fn(async () => 'not-goal');
        await view._submitSteeringInput({ message: 'new requirement' });
        expect(steerMessage).toHaveBeenCalledWith('steer-task', {
            message: 'new requirement',
            expectedTurnId: 'turn-a',
            inputId: expect.any(String),
            attachedImages: [],
            attachedFilePaths: []
        });
        expect(interruptForNewMessage).not.toHaveBeenCalled();
        expect(submitMessage).not.toHaveBeenCalled();
        expect(view.task_status).toBe('running');
    });

    test('rejected steering retains the message in the queue', async () => {
        window.taskManagerAPI = { steerMessage: jest.fn(async () => ({ status: 'error', code: 'settling' })) };
        const view = document.createElement('task-view') as any;
        view.task_id = 'steer-task';
        view._steeringTurnId = 'turn-a';
        view.task_status = 'running';
        view._handleRunningGoalInput = jest.fn(async () => 'not-goal');
        await view._submitSteeringInput({ message: 'keep this input' });
        expect(view.messageQueue).toEqual([expect.objectContaining({ message: 'keep this input' })]);
    });

    test('a steer keeps the turn observed at submission even when asynchronous routing sees a newer turn', async () => {
        const steerMessage = jest.fn(async () => ({ status: 'error', code: 'turn_mismatch' }));
        window.taskManagerAPI = { steerMessage, submitMessage };
        const view = document.createElement('task-view') as any;
        view.task_id = 'steer-task';
        view.task_status = 'running';
        view._steeringTurnId = 'turn-a';
        view._handleRunningGoalInput = jest.fn(async () => {
            view._steeringTurnId = 'turn-b';
            return 'not-goal';
        });
        await view._submitSteeringInput({ message: 'for turn a' });
        expect(steerMessage).toHaveBeenCalledWith('steer-task', expect.objectContaining({ expectedTurnId: 'turn-a' }));
        expect(view.messageQueue).toEqual([expect.objectContaining({ message: 'for turn a' })]);
        expect(submitMessage).not.toHaveBeenCalled();
    });

    test.each(['turn_mismatch', 'settling'])(
        'a rejected steer never auto-starts over a backend turn when the view is stale (%s)',
        async (code) => {
            window.taskManagerAPI = { steerMessage: jest.fn(async () => ({ status: 'error', code })) };
            const view = document.createElement('task-view') as any;
            view.task_id = 'steer-task';
            view.task_status = 'running';
            view._steeringTurnId = 'turn-a';
            view._handleRunningGoalInput = jest.fn(async () => {
                view.task_status = 'stopped';
                return 'not-goal';
            });
            view._autoSendQueueMessages = jest.fn();
            await view._submitSteeringInput({ message: 'preserve without replacing turn b' });
            expect(view.messageQueue).toEqual([
                expect.objectContaining({ message: 'preserve without replacing turn b' })
            ]);
            expect(view._autoSendQueueMessages).not.toHaveBeenCalled();
        }
    );

    test('steered images are forwarded to the backend without queueing', async () => {
        const steerMessage = jest.fn(async () => ({ status: 'ok' }));
        window.taskManagerAPI = { steerMessage };
        const view = document.createElement('task-view') as any;
        view.task_id = 'steer-task';
        view.task_status = 'running';
        view._steeringTurnId = 'turn-a';
        view._handleRunningGoalInput = jest.fn(async () => 'not-goal');
        await view._submitSteeringInput({
            message: 'with image',
            attachedImages: ['data:image/png;base64,AA==']
        });
        expect(steerMessage).toHaveBeenCalledWith('steer-task', {
            message: 'with image',
            inputId: expect.any(String),
            expectedTurnId: 'turn-a',
            attachedImages: ['data:image/png;base64,AA=='],
            attachedFilePaths: []
        });
        expect(view.messageQueue).toEqual([]);
    });

    test('steered files are forwarded to the backend and unsupported types fall back to the queue', async () => {
        const steerMessage = jest.fn(async (_taskId, request) => {
            if (request.attachedFilePaths?.some((filePath) => filePath.endsWith('.html')))
                return {
                    status: 'error',
                    code: 'unsupported_file',
                    messageKey: 'renderer.agentInput.unsupportedFile.message',
                    messageArgs: { extensions: '.html', supportedExtensions: '.txt' }
                };
            return { status: 'ok' };
        });
        window.taskManagerAPI = { steerMessage };
        const view = document.createElement('task-view') as any;
        view.task_id = 'steer-task';
        view.task_status = 'running';
        view._steeringTurnId = 'turn-a';
        view._handleRunningGoalInput = jest.fn(async () => 'not-goal');
        view._autoSendQueueMessages = jest.fn();
        await view._submitSteeringInput({ message: 'supported file', attachedFilePaths: ['/tmp/notes.txt'] });
        expect(steerMessage).toHaveBeenCalledWith(
            'steer-task',
            expect.objectContaining({ message: 'supported file', attachedFilePaths: ['/tmp/notes.txt'] })
        );
        expect(view.messageQueue).toEqual([]);
        await view._submitSteeringInput({ message: 'bad file', attachedFilePaths: ['/tmp/notes.html'] });
        // 不支持的类型保留在排队列表，等待用户编辑后重试
        expect(view.messageQueue).toEqual([
            expect.objectContaining({
                message: 'bad file',
                attachedFilePaths: ['/tmp/notes.html'],
                attachedImages: []
            })
        ]);
    });

    test('steered images keep the queue fallback when no turn is known yet', async () => {
        const steerMessage = jest.fn();
        window.taskManagerAPI = { steerMessage };
        const view = document.createElement('task-view') as any;
        view.task_id = 'steer-task';
        view.task_status = 'running';
        view._handleRunningGoalInput = jest.fn(async () => 'not-goal');
        await view._submitSteeringInput({ message: 'no target yet', attachedImages: ['data:image/png;base64,AA=='] });
        expect(steerMessage).not.toHaveBeenCalled();
        expect(view.messageQueue).toEqual([
            expect.objectContaining({ message: 'no target yet', attachedImages: ['data:image/png;base64,AA=='] })
        ]);
    });

    test('pending steering renders in the shared queue panel with a pending marker', () => {
        const view = document.createElement('task-view') as any;
        view.innerHTML = '<message-queue-panel id="message-queue-panel"></message-queue-panel>';
        view.task_status = 'running';
        view.messageQueue = [];
        view.pendingUserInputs = [{ id: 'one', text: '<img src=x onerror=alert(1)>' }];
        view._updateMessageQueuePanel();
        const panel = view.querySelector('#message-queue-panel');
        // 引导消息与排队消息合并到同一面板，带 pendingInputId 标记供操作路由
        expect(panel.setQueue).toHaveBeenLastCalledWith(
            [
                {
                    id: 'one',
                    message: '<img src=x onerror=alert(1)>',
                    attachedFilePaths: [],
                    attachedImages: [],
                    pendingInputId: 'one',
                    groupIndex: 0
                }
            ],
            { activeGoalRunning: false, running: true }
        );
        // 不再创建独立的只读 pending 面板
        expect(view.querySelector('#pending-user-inputs')).toBeNull();
    });

    test('queue panel lists pending inputs ahead of queued messages', () => {
        const view = document.createElement('task-view') as any;
        view.innerHTML = '<message-queue-panel id="message-queue-panel"></message-queue-panel>';
        view.task_status = 'running';
        view.messageQueue = [{ id: 'q1', message: 'queued', attachedFilePaths: [], attachedImages: [] }];
        view.pendingUserInputs = [{ id: 'p1', text: 'steer' }];
        view._updateMessageQueuePanel();
        const panel = view.querySelector('#message-queue-panel');
        // pending 在下一次模型调用注入，先于排队消息发送，面板顺序应与执行顺序一致
        expect(panel.setQueue).toHaveBeenLastCalledWith(
            [
                expect.objectContaining({ id: 'p1', pendingInputId: 'p1', groupIndex: 0 }),
                expect.objectContaining({ id: 'q1', groupIndex: 0 })
            ],
            { activeGoalRunning: false, running: true }
        );
    });

    test('pending steering item can be deleted from the shared queue panel', async () => {
        const view = queuedSteeringView();
        view.innerHTML = '<message-queue-panel id="message-queue-panel"></message-queue-panel>';
        const removePendingUserInput = jest.fn(async () => undefined);
        window.taskManagerAPI = {
            submitMessage,
            removePendingUserInput,
            removeReturnedInput: jest.fn(async () => undefined)
        };
        view.messageQueue = [];
        view.pendingUserInputs = [{ id: 'pending-1', text: 'steer text' }];
        expect(await view.removeFromMessageQueue('pending-1')).toBe('pending');
        expect(removePendingUserInput).toHaveBeenCalledWith('queue-steer', 'pending-1');
        expect(view.pendingUserInputs).toEqual([]);
    });

    test('pending steering with images lists them in the shared queue panel', () => {
        const view = document.createElement('task-view') as any;
        view.innerHTML = '<message-queue-panel id="message-queue-panel"></message-queue-panel>';
        view.task_status = 'running';
        view.messageQueue = [];
        view.pendingUserInputs = [{ id: 'img', text: 'see this', imageDataUris: ['data:image/png;base64,AA=='] }];
        view._updateMessageQueuePanel();
        expect(view.querySelector('#message-queue-panel').setQueue).toHaveBeenLastCalledWith(
            [
                expect.objectContaining({
                    id: 'img',
                    message: 'see this',
                    attachedImages: ['data:image/png;base64,AA=='],
                    pendingInputId: 'img'
                })
            ],
            { activeGoalRunning: false, running: true }
        );
    });

    test('returned inputs mirror steered attachments into the editable queue', () => {
        const view = document.createElement('task-view') as any;
        view.innerHTML = '<message-queue-panel id="message-queue-panel"></message-queue-panel>';
        view.task_status = 'stopped';
        view.messageQueue = [];
        view._applyInputQueueState({
            stop_requested_by_user: true,
            steering_turn_id: null,
            returned_user_inputs: [
                {
                    id: 'r1',
                    text: 'kept attachments',
                    imageDataUris: ['data:image/png;base64,AA=='],
                    attachedFilePaths: ['/tmp/notes.txt']
                }
            ],
            pending_user_inputs: []
        });
        expect(view.messageQueue).toEqual([
            expect.objectContaining({
                id: 'r1',
                message: 'kept attachments',
                attachedImages: ['data:image/png;base64,AA=='],
                attachedFilePaths: ['/tmp/notes.txt'],
                returnedInputId: 'r1'
            })
        ]);
    });

    test('durable returned inputs allow eviction, while local messages keep the view alive', () => {
        const view = document.createElement('task-view') as any;
        view.style.display = 'none';
        view._viewHiddenAt = 1;
        view.task_status = 'stopped';
        view._applyInputQueueState({ returned_user_inputs: [{ id: 'r1', text: 'saved on disk' }] });

        expect(view.hasQueuedMessages()).toBe(false);
        expect(view.shouldReleaseInBackground(1_000, 500)).toBe(true);
        view.messageQueue.push({ id: 'local', message: 'only kept in the renderer' });
        expect(view.hasQueuedMessages()).toBe(true);
        expect(view.shouldReleaseInBackground(1_000, 500)).toBe(false);
    });

    test('text in the agent input remains a draft and does not block hidden view eviction', () => {
        const view = queuedSteeringView();
        view.messageQueue = [];
        view.task_status = 'stopped';
        view.style.display = 'none';
        view._viewHiddenAt = 1;
        view.innerHTML =
            '<agent-input id="task-queue-steer-input"><textarea>Unsubmitted draft</textarea></agent-input>';

        expect(view.querySelector('textarea').value).toBe('Unsubmitted draft');
        expect(view.hasQueuedMessages()).toBe(false);
        expect(view.shouldReleaseInBackground(1_000, 500)).toBe(true);
    });

    test('a local reorder of returned inputs keeps the view alive until the order is restored', () => {
        const view = document.createElement('task-view') as any;
        view._applyInputQueueState({
            returned_user_inputs: [
                { id: 'r1', text: 'first' },
                { id: 'r2', text: 'second' }
            ]
        });
        view.reorderMessageQueue('r2', 0);
        expect(view.hasQueuedMessages()).toBe(true);
        view.reorderMessageQueue('r2', 1);
        expect(view.hasQueuedMessages()).toBe(false);
    });

    test('sending a pending steering item immediately withdraws and submits it as an ordinary message', async () => {
        const view = queuedSteeringView();
        view.innerHTML = '<message-queue-panel id="message-queue-panel"></message-queue-panel>';
        const removePendingUserInput = jest.fn(async () => undefined);
        const interruptForNewMessage = jest.fn(async () => undefined);
        window.taskManagerAPI = { submitMessage, removePendingUserInput, interruptForNewMessage };
        view.messageQueue = [];
        view.pendingUserInputs = [{ id: 'pending-1', text: 'steer text' }];
        await view.sendQueueMessageImmediately('pending-1');
        expect(removePendingUserInput).toHaveBeenCalledWith('queue-steer', 'pending-1');
        expect(submitMessage).toHaveBeenCalledWith('queue-steer', expect.objectContaining({ message: 'steer text' }));
        expect(view.messageQueue).toEqual([]);
    });

    test('retains a hidden stopped view while it takes ownership of a pending steering input', async () => {
        const view = queuedSteeringView();
        view.setAttribute('data-background', '1');
        view._viewHiddenAt = 10;
        view.messageQueue = [];
        view.pendingUserInputs = [{ id: 'pending-1', text: 'steer text' }];
        let acknowledge!: () => void;
        const removePendingUserInput = jest.fn(
            () =>
                new Promise<void>((resolve) => {
                    acknowledge = resolve;
                })
        );
        window.taskManagerAPI = { submitMessage, removePendingUserInput };

        const sending = view.sendQueueMessageImmediately('pending-1');
        view._applyInputQueueState({ pending_user_inputs: [] });
        view.task_status = 'stopped';
        const shouldRelease = view.shouldReleaseInBackground(1_000, 500);
        acknowledge();
        await sending;

        expect(shouldRelease).toBe(false);
        expect(submitMessage).toHaveBeenCalledWith('queue-steer', expect.objectContaining({ message: 'steer text' }));
        expect(view.shouldReleaseInBackground(1_000, 500)).toBe(true);
    });

    test('sending a pending steering item with images submits the images along', async () => {
        const view = queuedSteeringView();
        view.innerHTML = '<message-queue-panel id="message-queue-panel"></message-queue-panel>';
        const removePendingUserInput = jest.fn(async () => undefined);
        const interruptForNewMessage = jest.fn(async () => undefined);
        window.taskManagerAPI = { submitMessage, removePendingUserInput, interruptForNewMessage };
        view.messageQueue = [];
        view.pendingUserInputs = [
            { id: 'pending-img', text: 'steer image', imageDataUris: ['data:image/png;base64,AA=='] }
        ];
        await view.sendQueueMessageImmediately('pending-img');
        expect(submitMessage).toHaveBeenCalledWith(
            'queue-steer',
            expect.objectContaining({ message: 'steer image', attachedImages: ['data:image/png;base64,AA=='] })
        );
        expect(view.messageQueue).toEqual([]);
    });

    test('editing a pending steering input withdraws it and fills the composer', async () => {
        const view = queuedSteeringView();
        view.messageQueue = [];
        view.innerHTML = '<agent-input id="task-queue-steer-input"></agent-input>';
        const input = view.querySelector('agent-input');
        input.getCurrentText = () => '';
        input.setText = jest.fn();
        input.render = jest.fn();
        input.addImage = jest.fn();
        input.flushDraft = jest.fn();
        input.focus = jest.fn();
        const removePendingUserInput = jest.fn(async () => undefined);
        window.taskManagerAPI = { submitMessage, removePendingUserInput };
        view.pendingUserInputs = [
            {
                id: 'pending-1',
                text: 'steer text',
                attachedFilePaths: ['/tmp/a.txt'],
                imageDataUris: ['data:image/png;base64,AA==']
            }
        ];

        // 面板里“即将发送”条目的点击回调传的是 pending 镜像对象
        await view.editQueueMessage({
            id: 'pending-1',
            message: 'steer text',
            attachedFilePaths: ['/tmp/a.txt'],
            attachedImages: ['data:image/png;base64,AA=='],
            pendingInputId: 'pending-1',
            groupIndex: 0
        });

        expect(removePendingUserInput).toHaveBeenCalledWith('queue-steer', 'pending-1');
        expect(input.setText).toHaveBeenCalledWith('steer text');
        expect(input.addImage).toHaveBeenCalledTimes(1);
        expect(view.pendingUserInputs).toEqual([]);
        expect(view.messageQueue).toEqual([]);
        expect(submitMessage).not.toHaveBeenCalled();
        expect(view._queueEditInFlight).toBe(false);
    });

    test('editing a pending steering input preserves a draft typed while the withdrawal is pending', async () => {
        const view = queuedSteeringView();
        view.messageQueue = [];
        view.innerHTML = '<agent-input id="task-queue-steer-input"></agent-input>';
        const input = view.querySelector('agent-input');
        let text = '';
        input.getCurrentText = () => text;
        input.setText = jest.fn((value: string) => {
            text = value;
        });
        const removal = Promise.withResolvers<void>();
        window.taskManagerAPI = { submitMessage, removePendingUserInput: jest.fn(() => removal.promise) };
        view.pendingUserInputs = [{ id: 'pending-1', text: 'steer text' }];

        const edit = view.editQueueMessage({ id: 'pending-1', message: 'steer text', pendingInputId: 'pending-1' });
        text = 'new draft';
        removal.resolve();
        await edit;

        // 新草稿不被覆盖，撤回的消息退回本地队列继续排队
        expect(text).toBe('new draft');
        expect(input.setText).not.toHaveBeenCalled();
        expect(view.pendingUserInputs).toEqual([]);
        expect(view.messageQueue).toEqual([expect.objectContaining({ id: 'pending-1', message: 'steer text' })]);
        expect(view.messageQueue[0].pendingInputId).toBeUndefined();
    });

    test('pinning a queued message moves it to the front of the local queue', () => {
        const view = queuedSteeringView();
        view.pinTopQueueMessage('second');
        expect(view.messageQueue.map((item: any) => item.id)).toEqual(['second', 'first', 'third']);
    });

    test('pinning a pending steering input reorders it locally and in the backend queue', async () => {
        const view = queuedSteeringView();
        view.messageQueue = [];
        const movePendingUserInputToFront = jest.fn(async () => undefined);
        window.taskManagerAPI = { submitMessage, movePendingUserInputToFront };
        view.pendingUserInputs = [
            { id: 'p1', text: 'one' },
            { id: 'p2', text: 'two' }
        ];
        view.pinTopQueueMessage('p2');
        expect(view.pendingUserInputs.map((input: any) => input.id)).toEqual(['p2', 'p1']);
        expect(movePendingUserInputToFront).toHaveBeenCalledWith('queue-steer', 'p2');
        await Promise.resolve();
    });

    function queuedSteeringView() {
        const view = document.createElement('task-view') as any;
        view.task_id = 'queue-steer';
        view.task_status = 'running';
        view._steeringTurnId = 'turn-a';
        view._handleRunningGoalInput = jest.fn(async () => 'not-goal');
        view.messageQueue = ['first', 'second', 'third'].map((id) => ({
            id,
            message: id,
            attachedImages: [],
            attachedFilePaths: []
        }));
        return view;
    }

    test('returned input snapshots deduplicate and only explicit sending can consume them', async () => {
        const view = queuedSteeringView();
        view.messageQueue = [];
        view.task_status = 'stopped';
        const state = {
            returned_user_inputs: [
                { id: 'candidate', text: 'candidate' },
                { id: 'other', text: 'other' }
            ],
            stop_requested_by_user: true
        };
        view._applyInputQueueState(state);
        view._applyInputQueueState(state);
        view._autoSendQueueMessages();
        expect(view.messageQueue).toHaveLength(2);
        expect(submitMessage).not.toHaveBeenCalled();
        await view.sendQueueMessageImmediately('candidate');
        expect(submitMessage).toHaveBeenCalledWith(
            'queue-steer',
            expect.objectContaining({ message: 'candidate', returnedInputId: 'candidate' })
        );
        expect(view.messageQueue.map((item) => item.id)).toEqual(['other']);
        view._queueAutoSendPaused = false;
        view._autoSendQueueMessages();
        expect(submitMessage).toHaveBeenCalledTimes(1);
    });

    test('failed explicit sending keeps the returned queue item available', async () => {
        const view = queuedSteeringView();
        view.messageQueue = [];
        view.task_status = 'stopped';
        view._applyInputQueueState({
            returned_user_inputs: [{ id: 'candidate', text: 'candidate' }],
            stop_requested_by_user: true
        });
        submitMessage.mockRejectedValueOnce(new Error('unavailable'));
        await view.sendQueueMessageImmediately('candidate');
        expect(view.messageQueue.map((item) => item.id)).toEqual(['candidate']);
        expect(view._queueAutoSendPaused).toBe(true);
    });

    test.each(['edit', 'delete'])(
        'returned input can be %s without leaving backend ownership behind',
        async (action) => {
            const view = queuedSteeringView();
            view.messageQueue = [];
            view.innerHTML = '<agent-input id="task-queue-steer-input"></agent-input>';
            const input = view.querySelector('agent-input');
            input.getCurrentText = () => '';
            input.setText = jest.fn();
            input.focus = jest.fn();
            const removeReturnedInput = jest.fn(async () => undefined);
            window.taskManagerAPI.removeReturnedInput = removeReturnedInput;
            view._applyInputQueueState({
                returned_user_inputs: [{ id: 'candidate', text: 'candidate' }],
                stop_requested_by_user: true
            });
            if (action === 'edit') await view.editQueueMessage(view.messageQueue[0]);
            else await view.removeFromMessageQueue('candidate');
            expect(removeReturnedInput).toHaveBeenCalledWith('queue-steer', 'candidate');
            expect(view.messageQueue).toEqual([]);
            expect(submitMessage).not.toHaveBeenCalled();
            if (action === 'edit') expect(input.setText).toHaveBeenCalledWith('candidate');
        }
    );

    test('editing a returned input keeps the view alive until backend ownership is transferred', async () => {
        const view = queuedSteeringView();
        view.messageQueue = [];
        view.innerHTML = '<agent-input id="task-queue-steer-input"></agent-input>';
        const input = view.querySelector('agent-input');
        input.getCurrentText = () => '';
        input.setText = jest.fn();
        input.flushDraft = jest.fn();
        input.focus = jest.fn();
        let finishRemoval!: () => void;
        window.taskManagerAPI.removeReturnedInput = () =>
            new Promise<void>((resolve) => {
                finishRemoval = resolve;
            });
        view._applyInputQueueState({ returned_user_inputs: [{ id: 'candidate', text: 'candidate' }] });

        const edit = view.editQueueMessage(view.messageQueue[0]);
        expect(view.hasQueuedMessages()).toBe(true);
        finishRemoval();
        await edit;
        expect(input.setText).toHaveBeenCalledWith('candidate');
        expect(input.flushDraft).toHaveBeenCalledTimes(1);
        expect(view.hasQueuedMessages()).toBe(false);
    });

    test('a failed backend removal keeps the returned item editable', async () => {
        const view = queuedSteeringView();
        view.messageQueue = [];
        window.taskManagerAPI.removeReturnedInput = jest.fn(async () => {
            throw new Error('unavailable');
        });
        view._applyInputQueueState({
            returned_user_inputs: [{ id: 'candidate', text: 'candidate' }],
            stop_requested_by_user: true
        });
        expect(await view.removeFromMessageQueue('candidate')).toBe(false);
        expect(view.messageQueue).toHaveLength(1);
    });

    test('editing a returned input preserves text typed while backend removal is pending', async () => {
        const view = queuedSteeringView();
        view.messageQueue = [];
        view.innerHTML = '<agent-input id="task-queue-steer-input"></agent-input>';
        const input = view.querySelector('agent-input');
        let text = '';
        input.getCurrentText = () => text;
        input.setText = jest.fn((value) => {
            text = value;
        });
        const removal = Promise.withResolvers<void>();
        window.taskManagerAPI.removeReturnedInput = jest.fn(() => removal.promise);
        view._applyInputQueueState({ returned_user_inputs: [{ id: 'candidate', text: 'candidate' }] });

        const edit = view.editQueueMessage(view.messageQueue[0]);
        text = 'new draft';
        // 撤回进行中，视图必须被保留：此时消息既不在 pending 也不在本地队列，只存在于内存
        expect(view.hasQueuedMessages()).toBe(true);
        removal.resolve();
        await edit;
        expect(text).toBe('new draft');
        expect(view.messageQueue).toEqual([expect.objectContaining({ id: 'candidate', message: 'candidate' })]);
        expect(view.messageQueue[0].returnedInputId).toBeUndefined();
    });

    test('concurrent edits of a returned input transfer its attachments only once', async () => {
        const view = queuedSteeringView();
        view.messageQueue = [];
        view.innerHTML = '<agent-input id="task-queue-steer-input"></agent-input>';
        const input = view.querySelector('agent-input');
        input.getCurrentText = () => '';
        input.setText = jest.fn();
        input.addImage = jest.fn();
        input.focus = jest.fn();
        let finishRemoval!: () => void;
        const removal = new Promise<void>((resolve) => {
            finishRemoval = resolve;
        });
        window.taskManagerAPI.removeReturnedInput = jest.fn(() => removal);
        view._applyInputQueueState({
            returned_user_inputs: [{ id: 'candidate', text: 'candidate', imageDataUris: ['image-data'] }]
        });
        const [item] = view.messageQueue;

        const edits = [view.editQueueMessage(item), view.editQueueMessage(item)];
        finishRemoval();
        await Promise.all(edits);

        expect(window.taskManagerAPI.removeReturnedInput).toHaveBeenCalledTimes(1);
        expect(input.setText).toHaveBeenCalledTimes(1);
        expect(input.addImage).toHaveBeenCalledTimes(1);
        expect(view.messageQueue).toEqual([]);
    });

    test('editing a pending steering item withdraws backend ownership and fills the composer', async () => {
        const view = queuedSteeringView();
        view.messageQueue = [];
        view.innerHTML = '<agent-input id="task-queue-steer-input"></agent-input>';
        const input = view.querySelector('agent-input');
        input.getCurrentText = () => '';
        input.setText = jest.fn();
        input.addImage = jest.fn();
        input.flushDraft = jest.fn();
        input.focus = jest.fn();
        const removePendingUserInput = jest.fn(async () => undefined);
        window.taskManagerAPI = { submitMessage, removePendingUserInput };
        view.pendingUserInputs = [
            { id: 'pending-1', text: 'steer text', imageDataUris: ['data:image/png;base64,AA=='] }
        ];
        const pendingItem = {
            id: 'pending-1',
            message: 'steer text',
            attachedFilePaths: [],
            attachedImages: ['data:image/png;base64,AA=='],
            pendingInputId: 'pending-1',
            groupIndex: 0
        };

        await view.editQueueMessage(pendingItem);

        expect(removePendingUserInput).toHaveBeenCalledWith('queue-steer', 'pending-1');
        expect(input.setText).toHaveBeenCalledWith('steer text');
        expect(input.addImage).toHaveBeenCalledWith('data:image/png;base64,AA==', expect.any(String));
        expect(view.pendingUserInputs).toEqual([]);
        expect(view.messageQueue).toEqual([]);
        expect(submitMessage).not.toHaveBeenCalled();
    });

    test('a rejected pending withdrawal leaves the composer and the queue untouched', async () => {
        const view = queuedSteeringView();
        view.messageQueue = [];
        view.innerHTML = '<agent-input id="task-queue-steer-input"></agent-input>';
        const input = view.querySelector('agent-input');
        let text = 'my draft';
        input.getCurrentText = () => text;
        input.setText = jest.fn((value) => {
            text = value;
        });
        // 主进程在输入已被注入消费时返回 error（preload 转成异常）：此时绝不能把正文
        // 再塞回输入框，否则用户会重复发送一条模型已经收到过的消息。
        window.taskManagerAPI = {
            submitMessage,
            removePendingUserInput: jest.fn(async () => {
                throw new Error('invalid supplemental input');
            })
        };
        view.pendingUserInputs = [{ id: 'pending-1', text: 'steer text' }];

        await view.editQueueMessage({
            id: 'pending-1',
            message: 'steer text',
            attachedFilePaths: [],
            attachedImages: [],
            pendingInputId: 'pending-1',
            groupIndex: 0
        });

        expect(text).toBe('my draft');
        expect(input.setText).not.toHaveBeenCalled();
        expect(view.pendingUserInputs).toEqual([{ id: 'pending-1', text: 'steer text' }]);
        expect(view.messageQueue).toEqual([]);
    });

    test('editing a pending steering item keeps the message when a new draft appears meanwhile', async () => {
        const view = queuedSteeringView();
        const queuedItem = { id: 'queued', message: 'queued', attachedImages: [], attachedFilePaths: [] };
        view.messageQueue = [queuedItem];
        view.innerHTML = '<agent-input id="task-queue-steer-input"></agent-input>';
        const input = view.querySelector('agent-input');
        let text = '';
        input.getCurrentText = () => text;
        input.setText = jest.fn((value) => {
            text = value;
        });
        const removal = Promise.withResolvers<void>();
        window.taskManagerAPI = { submitMessage, removePendingUserInput: jest.fn(() => removal.promise) };
        view.pendingUserInputs = [{ id: 'pending-1', text: 'steer text' }];

        const edit = view.editQueueMessage({
            id: 'pending-1',
            message: 'steer text',
            attachedFilePaths: [],
            attachedImages: [],
            pendingInputId: 'pending-1',
            groupIndex: 0
        });
        text = 'new draft';
        removal.resolve();
        await edit;

        expect(text).toBe('new draft');
        expect(view.messageQueue).toEqual([
            expect.objectContaining({ id: 'pending-1', message: 'steer text' }),
            queuedItem
        ]);
        expect(view.messageQueue[0].pendingInputId).toBeUndefined();
        expect(view.pendingUserInputs).toEqual([]);
    });

    test('the queue keeps flowing when the turn ends during a pending edit', async () => {
        const view = queuedSteeringView();
        view.messageQueue = [{ id: 'queued', message: 'queued', attachedImages: [], attachedFilePaths: [] }];
        view.innerHTML = '<agent-input id="task-queue-steer-input"></agent-input>';
        const input = view.querySelector('agent-input');
        input.getCurrentText = () => '';
        input.setText = jest.fn();
        input.flushDraft = jest.fn();
        input.focus = jest.fn();
        view.forceScrollToEnd = jest.fn();
        const removal = Promise.withResolvers<void>();
        window.taskManagerAPI = { submitMessage, removePendingUserInput: jest.fn(() => removal.promise) };
        view.pendingUserInputs = [{ id: 'pending-1', text: 'steer text' }];

        const edit = view.editQueueMessage({
            id: 'pending-1',
            message: 'steer text',
            attachedFilePaths: [],
            attachedImages: [],
            pendingInputId: 'pending-1',
            groupIndex: 0
        });
        // 撤回往返期间回合结束：状态迁移路径会因 _queueEditInFlight 跳过自动发送
        view._handleTaskStatusUpdate('stopped');
        expect(submitMessage).not.toHaveBeenCalled();
        removal.resolve();
        await edit;

        expect(input.setText).toHaveBeenCalledWith('steer text');
        // 编辑结束后必须补发一次，否则剩下的排队消息要等下一次状态迁移才发出
        expect(submitMessage).toHaveBeenCalledWith('queue-steer', expect.objectContaining({ message: 'queued' }));
    });

    test('a pending item dropped back into the queue does not send a null execution node', async () => {
        const view = queuedSteeringView();
        view.messageQueue = [];
        view.innerHTML = '<agent-input id="task-queue-steer-input"></agent-input>';
        const input = view.querySelector('agent-input');
        let text = '';
        input.getCurrentText = () => text;
        input.setText = jest.fn((value) => {
            text = value;
        });
        input.flushDraft = jest.fn();
        input.focus = jest.fn();
        view.forceScrollToEnd = jest.fn();
        const removal = Promise.withResolvers<void>();
        window.taskManagerAPI = { submitMessage, removePendingUserInput: jest.fn(() => removal.promise) };
        view.pendingUserInputs = [{ id: 'pending-1', text: 'steer text' }];

        const edit = view.editQueueMessage({
            id: 'pending-1',
            message: 'steer text',
            attachedFilePaths: [],
            attachedImages: [],
            pendingInputId: 'pending-1',
            groupIndex: 0
        });
        text = 'new draft';
        removal.resolve();
        await edit;

        expect(view.messageQueue).toHaveLength(1);
        expect(view.messageQueue[0]).not.toHaveProperty('selectedExecutionNodeId');

        view.task_status = 'stopped';
        await view._autoSendQueueMessages();
        // 执行节点是任务级设置，队列发送不携带节点快照，避免把当前节点改回旧值
        expect(submitMessage.mock.calls[0][1]).not.toHaveProperty('selectedExecutionNodeId');
    });

    test('clearing the queue also withdraws pending steering inputs', async () => {
        const view = queuedSteeringView();
        view.task_status = 'stopped';
        const removePendingUserInput = jest.fn(async () => undefined);
        window.taskManagerAPI = {
            submitMessage,
            removePendingUserInput,
            removeReturnedInput: jest.fn(async () => undefined)
        };
        view.pendingUserInputs = [{ id: 'pending-1', text: 'steer text' }];
        view.messageQueue = [{ id: 'local', message: 'local', attachedImages: [], attachedFilePaths: [] }];

        view._clearMessageQueue();
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(removePendingUserInput).toHaveBeenCalledWith('queue-steer', 'pending-1');
        expect(view.pendingUserInputs).toEqual([]);
        expect(view.messageQueue).toEqual([]);
        expect(submitMessage).not.toHaveBeenCalled();
    });

    test('queue removal reports where the item came from', async () => {
        const view = queuedSteeringView();
        window.taskManagerAPI = {
            submitMessage,
            removePendingUserInput: jest.fn(async () => undefined)
        };
        view.pendingUserInputs = [{ id: 'pending-1', text: 'steer text' }];

        expect(await view.removeFromMessageQueue('first')).toBe('queue');
        expect(await view.removeFromMessageQueue('pending-1')).toBe('pending');
        // 已经不存在的条目不能再报成功，否则编辑路径会把已注入的消息重复塞回输入框
        expect(await view.removeFromMessageQueue('pending-1')).toBe(false);
    });

    test('a message dropped back into the queue keeps its original neighbour', async () => {
        const view = queuedSteeringView();
        view.innerHTML = '<agent-input id="task-queue-steer-input"></agent-input>';
        const input = view.querySelector('agent-input');
        let text = '';
        input.getCurrentText = () => text;
        input.setText = jest.fn((value) => {
            text = value;
        });
        input.flushDraft = jest.fn();
        input.focus = jest.fn();
        const removal = Promise.withResolvers<void>();
        window.taskManagerAPI = { submitMessage, removeReturnedInput: jest.fn(() => removal.promise) };
        view.messageQueue = [
            { id: 'first', message: 'first', attachedImages: [], attachedFilePaths: [] },
            { id: 'second', message: 'second', attachedImages: [], attachedFilePaths: [], returnedInputId: 'second' },
            { id: 'third', message: 'third', attachedImages: [], attachedFilePaths: [] }
        ];

        const edit = view.editQueueMessage(view.messageQueue[1]);
        // 撤回往返期间队首插入了新条目：提前算好的下标会把它挤到原位置之前
        view.messageQueue.unshift({ id: 'fresh', message: 'fresh', attachedImages: [], attachedFilePaths: [] });
        text = 'new draft';
        removal.resolve();
        await edit;

        expect(view.messageQueue.map((entry) => entry.id)).toEqual(['fresh', 'first', 'second', 'third']);
    });

    test('reload restores stopped candidates and pauses ordinary queued messages', async () => {
        const view = queuedSteeringView();
        view.innerHTML = '<div id="taskview-chat-history"></div>';
        window.taskManagerAPI = {
            submitMessage,
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                stop_requested_by_user: true,
                pending_user_inputs: [],
                returned_user_inputs: [{ id: 'candidate', text: 'candidate' }],
                chat_context: { messages: [] }
            })),
            getModelContextSize: jest.fn(async () => 0),
            getTaskTodos: jest.fn(async () => [])
        };
        await view.reload();
        await view.reload();
        expect(view.messageQueue.map((item) => item.id)).toEqual(['first', 'second', 'third', 'candidate']);
        expect(view.pendingUserInputs).toEqual([]);
        expect(submitMessage).not.toHaveBeenCalled();
    });

    test.each(['hidden', 'reloading'])('a remote stop pauses the queue while the view is %s', async (mode) => {
        const { view, receive } = await createStreamingSubscription();
        try {
            view.messageQueue = [{ id: 'ordinary', message: 'ordinary' }];
            if (mode === 'hidden') view.style.display = 'none';
            else view._reloading = true;
            receive({
                type: 'input_queue',
                task_status: 'stopped',
                stop_requested_by_user: true,
                inputs: [],
                returned_user_inputs: [{ id: 'candidate', text: 'candidate' }],
                steering_turn_id: null
            });
            receive({ ...streamedText('stopped'), task_status: 'stopped' });
            expect(view.messageQueue.map((item) => item.id)).toEqual(['ordinary', 'candidate']);
            expect(view._queueAutoSendPaused).toBe(true);
            expect(submitMessage).not.toHaveBeenCalled();
        } finally {
            view.remove();
        }
    });

    test('a stale reload snapshot cannot overwrite a stop event received in a hidden view', async () => {
        const { view, receive } = await createStreamingSubscription();
        try {
            view.messageQueue = [{ id: 'ordinary', message: 'ordinary' }];
            view.style.display = 'none';
            let resolveSnapshot!: (value: object) => void;
            window.taskManagerAPI.getFullTask = jest.fn(
                () =>
                    new Promise((resolve) => {
                        resolveSnapshot = resolve;
                    })
            );
            const reloading = view.reload();
            receive({
                type: 'input_queue',
                task_status: 'stopped',
                stop_requested_by_user: true,
                inputs: [],
                returned_user_inputs: [{ id: 'candidate', text: 'candidate' }],
                steering_turn_id: null
            });
            resolveSnapshot({
                task_status: 'stopped',
                stop_requested_by_user: false,
                pending_user_inputs: [],
                returned_user_inputs: [],
                chat_context: { messages: [] }
            });
            await reloading;
            expect(view.messageQueue.map((item) => item.id)).toEqual(['ordinary', 'candidate']);
            expect(view._queueAutoSendPaused).toBe(true);
            expect(submitMessage).not.toHaveBeenCalled();
        } finally {
            view.remove();
        }
    });

    test('a late explicit-send acknowledgement cannot undo a subsequent manual stop', async () => {
        const view = queuedSteeringView();
        view.task_status = 'stopped';
        let acknowledge!: () => void;
        submitMessage.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    acknowledge = resolve;
                })
        );
        const sending = view.sendQueueMessageImmediately('first');
        await Promise.resolve();
        await Promise.resolve();
        view._applyInputQueueState({ stop_requested_by_user: true, task_status: 'stopped' });
        acknowledge();
        await sending;
        view._autoSendQueueMessages();
        expect(submitMessage).toHaveBeenCalledTimes(1);
        expect(view._queueAutoSendPaused).toBe(true);
    });

    test('reordered queued messages are auto-sent in the new order', () => {
        const taskView = document.createElement('task-view') as any;
        taskView.task_id = 'task-reorder';
        taskView.task_status = 'running';
        taskView.messageQueue = ['a', 'b', 'c'].map((id) => ({
            id,
            message: id,
            attachedFilePaths: [],
            attachedImages: []
        }));
        taskView._updateMessageQueuePanel = jest.fn();

        taskView.reorderMessageQueue('c', 0);
        expect(taskView.messageQueue.map((item: { id: string }) => item.id)).toEqual(['c', 'a', 'b']);
        expect(taskView._updateMessageQueuePanel).toHaveBeenCalledTimes(1);

        taskView.task_status = 'stopped';
        taskView._autoSendQueueMessages();
        expect(submitMessage).toHaveBeenCalledWith('task-reorder', expect.objectContaining({ message: 'c' }));
    });

    test('keeps the view and the queued input when automatic sending is rejected', async () => {
        const view = queuedSteeringView();
        view.task_status = 'stopped';
        view.messageQueue = [{ id: 'queued', message: 'retain me', attachedFilePaths: ['/tmp/attachment'] }];
        const response = Promise.withResolvers<void>();
        submitMessage.mockImplementationOnce(() => response.promise).mockRejectedValue(new Error('unavailable'));

        const sending = view._autoSendQueueMessages();
        const viewProtected = view.hasQueuedMessages();
        response.reject(new Error('unavailable'));
        await sending;

        expect(viewProtected).toBe(true);
        expect(view.messageQueue).toEqual([
            { id: 'queued', message: 'retain me', attachedFilePaths: ['/tmp/attachment'] }
        ]);
        expect(view._queueAutoSendPaused).toBe(true);
    });

    test.each(['high', 'none', ''])('切换模型档位 %s 时立即传给任务 API，重新加载恢复所选档位', async (effort) => {
        const taskState = {
            model: 'model-a',
            reasoningEffort: 'low',
            task_status: 'stopped',
            chat_context: { messages: [] }
        };
        const setTaskModel = jest.fn(async (_taskId: string, model: string, reasoningEffort?: string) => {
            taskState.model = model;
            if (reasoningEffort !== undefined) taskState.reasoningEffort = reasoningEffort;
        });
        window.taskManagerAPI = {
            submitMessage,
            setTaskModel,
            getFullTask: jest.fn(async () => ({ ...taskState })),
            getModelContextSize: jest.fn(async () => 0),
            getTaskTodos: jest.fn(async () => [])
        };
        const taskView = document.createElement('task-view') as any;
        taskView.task_id = 'task-effort';
        taskView.render();
        taskView.setUpEventListeners();
        const input = taskView.querySelector('#task-task-effort-input');
        input.setReasoningEffort = jest.fn();
        try {
            input.dispatchEvent(
                new CustomEvent('model-changed', {
                    detail: { model: 'model-a', reasoningEffort: effort }
                })
            );
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(setTaskModel).toHaveBeenCalledWith('task-effort', 'model-a', effort);

            await taskView.reload();
            expect(input.setReasoningEffort).toHaveBeenLastCalledWith(effort);
            expect(submitMessage).not.toHaveBeenCalled();
        } finally {
            taskView.disconnectedCallback();
        }
    });

    test('interrupts the current turn without stopping child tasks before sending a queued message immediately', async () => {
        const interruptForNewMessage = jest.fn(async () => undefined);
        window.taskManagerAPI = {
            submitMessage,
            interruptForNewMessage
        };
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            task_status: string;
            messageQueue: Array<{
                id: string;
                message: string;
                attachedFilePaths: string[];
                attachedImages: string[];
            }>;
            _handleRunningGoalInput: jest.Mock;
            _updateMessageQueuePanel: jest.Mock;
            sendQueueMessageImmediately: (id: string) => Promise<void>;
        };
        taskView.task_id = 'task-1';
        taskView.task_status = 'running';
        taskView.messageQueue = [
            {
                id: 'queue-1',
                message: 'send now',
                attachedFilePaths: [],
                attachedImages: []
            }
        ];
        taskView._handleRunningGoalInput = jest.fn(async () => 'not-goal');
        taskView._updateMessageQueuePanel = jest.fn();

        await taskView.sendQueueMessageImmediately('queue-1');

        expect(interruptForNewMessage).toHaveBeenCalledWith('task-1');
        expect(submitMessage).toHaveBeenCalledWith('task-1', {
            message: 'send now',
            attachedFilePaths: [],
            attachedImages: []
        });
        expect(interruptForNewMessage.mock.invocationCallOrder[0]).toBeLessThan(
            submitMessage.mock.invocationCallOrder[0]
        );
        expect(taskView.messageQueue).toHaveLength(0);
    });

    test('auto-sends queued messages when a hidden running task stops', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            task_status: string;
            messageQueue: Array<{
                id: string;
                message: string;
                attachedFilePaths: string[];
                attachedImages: string[];
            }>;
            _immediateQueueSending: boolean;
            _handleTaskStatusUpdate: (status: string) => boolean;
            updateStopButtonVisibility: jest.Mock;
            _cancelBrowserIdleTimer: jest.Mock;
            _startBrowserIdleTimer: jest.Mock;
        };

        taskView.setAttribute('task_id', 'task-1');
        taskView.task_id = 'task-1';
        taskView.task_status = 'running';
        taskView.style.display = 'none';
        taskView.messageQueue = [
            {
                id: 'queue-1',
                message: 'next message',
                attachedFilePaths: ['/tmp/a.txt'],
                attachedImages: ['data:image/png;base64,AAAA']
            }
        ];
        taskView._immediateQueueSending = false;
        taskView.updateStopButtonVisibility = jest.fn();
        taskView._cancelBrowserIdleTimer = jest.fn();
        taskView._startBrowserIdleTimer = jest.fn();

        expect(taskView._handleTaskStatusUpdate('stopped')).toBe(true);

        expect(submitMessage).toHaveBeenCalledWith('task-1', {
            message: 'next message',
            attachedFilePaths: ['/tmp/a.txt'],
            attachedImages: ['data:image/png;base64,AAAA'],
            submissionId: expect.any(String)
        });
        expect(taskView.messageQueue).toHaveLength(0);
        expect(taskView.task_status).toBe('running');
    });

    function setupQueueWithTaskSettings(initialExecutionNodeId: string | null) {
        const taskState = {
            model: 'model-a',
            reasoningEffort: 'high',
            executionNodeId: initialExecutionNodeId as string | null,
            submittedWith: [] as Array<{
                model: string;
                reasoningEffort: string;
                executionNodeId: string | null;
            }>
        };
        // 模拟主进程 submitGuiTaskMessage：只有 payload 显式携带对应字段时才改写任务当前设置
        const submitBridge = jest.fn(async (_taskId: string, details: Record<string, any>) => {
            if (details.selectedModel) taskState.model = details.selectedModel;
            if (details.reasoningEffort !== undefined) taskState.reasoningEffort = details.reasoningEffort;
            if (Object.prototype.hasOwnProperty.call(details, 'selectedExecutionNodeId')) {
                taskState.executionNodeId = details.selectedExecutionNodeId ?? null;
            }
            taskState.submittedWith.push({
                model: taskState.model,
                reasoningEffort: taskState.reasoningEffort,
                executionNodeId: taskState.executionNodeId
            });
            return { status: 'ok' };
        });
        const setTaskModel = jest.fn(async (_taskId: string, model: string, reasoningEffort?: string) => {
            taskState.model = model;
            if (reasoningEffort !== undefined) taskState.reasoningEffort = reasoningEffort;
            return { status: 'ok' };
        });
        const interruptForNewMessage = jest.fn(async () => undefined);
        window.taskManagerAPI = {
            submitMessage: submitBridge,
            setTaskModel,
            interruptForNewMessage,
            getModelContextSize: jest.fn(async () => 0)
        };

        const taskView = document.createElement('task-view') as any;
        taskView.setAttribute('task_id', 'task-1');
        taskView.task_id = 'task-1';
        taskView.task_status = 'running';
        taskView.render();
        taskView.setUpEventListeners();
        taskView.updateStopButtonVisibility = jest.fn();
        taskView._cancelBrowserIdleTimer = jest.fn();
        taskView._startBrowserIdleTimer = jest.fn();
        const input = taskView.querySelector('#task-task-1-input') as HTMLElement;
        input.setReasoningEffort = jest.fn();

        const switchModelAndEffort = async (model: string, reasoningEffort: string) => {
            input.dispatchEvent(new CustomEvent('model-changed', { detail: { model, reasoningEffort } }));
            await new Promise((resolve) => setTimeout(resolve, 0));
        };
        // 对应 AgentInput.setExecutionNode 已通过 node:setTaskExecutionNode 落到任务后的状态
        const switchExecutionNode = (executionNodeId: string | null) => {
            taskState.executionNodeId = executionNodeId;
            (input as any).selectedExecutionNodeId = executionNodeId || '';
        };
        const queueCurrentInput = (message: string) => {
            input.dispatchEvent(
                new CustomEvent('queue', {
                    detail: {
                        message,
                        attachedFilePaths: [],
                        attachedImages: [],
                        selectedModel: taskState.model,
                        reasoningEffort: taskState.reasoningEffort,
                        selectedExecutionNodeId: taskState.executionNodeId
                    }
                })
            );
        };

        return {
            taskView,
            taskState,
            setTaskModel,
            interruptForNewMessage,
            switchModelAndEffort,
            switchExecutionNode,
            queueCurrentInput
        };
    }

    test.each([
        { initialNodeId: null, switchedNodeId: 'node-b' },
        { initialNodeId: 'node-a', switchedNodeId: null }
    ])(
        '排队消息自动发送沿用 turn 中途切换后的模型、档位和执行节点（节点 $initialNodeId → $switchedNodeId）',
        async ({ initialNodeId, switchedNodeId }) => {
            const { taskView, taskState, setTaskModel, switchModelAndEffort, switchExecutionNode, queueCurrentInput } =
                setupQueueWithTaskSettings(initialNodeId);
            try {
                queueCurrentInput('next message');
                expect(taskView.messageQueue).toHaveLength(1);
                expect(taskView.messageQueue[0]).toMatchObject({ message: 'next message' });

                await switchModelAndEffort('model-b', 'low');
                switchExecutionNode(switchedNodeId);
                expect(setTaskModel).toHaveBeenCalledWith('task-1', 'model-b', 'low');

                expect(taskView._handleTaskStatusUpdate('stopped')).toBe(true);
                await new Promise((resolve) => setImmediate(resolve));

                expect(taskState.submittedWith).toEqual([
                    { model: 'model-b', reasoningEffort: 'low', executionNodeId: switchedNodeId }
                ]);
                expect(taskView.messageQueue).toHaveLength(0);
            } finally {
                taskView.disconnectedCallback();
            }
        }
    );

    test('插队立即发送沿用 turn 中途切换后的模型、档位和执行节点，不回放入队快照', async () => {
        const {
            taskView,
            taskState,
            interruptForNewMessage,
            switchModelAndEffort,
            switchExecutionNode,
            queueCurrentInput
        } = setupQueueWithTaskSettings('node-a');
        taskView._handleRunningGoalInput = jest.fn(async () => 'not-goal');
        try {
            queueCurrentInput('send now');

            await switchModelAndEffort('model-b', '');
            switchExecutionNode(null);

            const id = taskView.messageQueue[0].id;
            await taskView.sendQueueMessageImmediately(id);

            expect(interruptForNewMessage).toHaveBeenCalledWith('task-1');
            expect(taskState.submittedWith).toEqual([{ model: 'model-b', reasoningEffort: '', executionNodeId: null }]);
            expect(taskView.messageQueue).toHaveLength(0);
        } finally {
            taskView.disconnectedCallback();
        }
    });

    test('cancels an idle browser recycle timer when reload observes a running task', async () => {
        const cancelBrowserIdleTimer = jest.fn();
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'running',
                chat_context: { messages: [] }
            })),
            getModelContextSize: jest.fn(async () => 0),
            getTaskTodos: jest.fn(async () => [])
        };
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            task_status: string;
            reload: () => Promise<void>;
            _cancelBrowserIdleTimer: jest.Mock;
        };
        taskView.task_id = 'task-running-after-reload';
        taskView.task_status = 'stopped';
        taskView._cancelBrowserIdleTimer = cancelBrowserIdleTimer;
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        await taskView.reload();

        expect(taskView.task_status).toBe('running');
        expect(cancelBrowserIdleTimer).toHaveBeenCalledTimes(1);
    });

    test('signals first-screen readiness when reload completes', async () => {
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'running',
                chat_context: { messages: [] }
            })),
            getModelContextSize: jest.fn(async () => 0),
            getTaskTodos: jest.fn(async () => [])
        };
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
        };
        taskView.task_id = 'task-ready-success';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const readyListener = jest.fn();
        taskView.addEventListener('task-view-content-ready', readyListener);

        await taskView.reload();

        // openTask 的加载占位依赖该信号淡出，正常加载完成必须派发
        expect(readyListener).toHaveBeenCalledTimes(1);
    });

    test('signals first-screen readiness even when reload fails', async () => {
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => {
                throw new Error('task load failed');
            })
        };
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
        };
        taskView.task_id = 'task-ready-failure';
        const readyListener = jest.fn();
        taskView.addEventListener('task-view-content-ready', readyListener);

        // 加载异常时也必须派发，否则 openTask 的加载占位要等到超时兜底才消失
        await expect(taskView.reload()).rejects.toThrow('task load failed');
        expect(readyListener).toHaveBeenCalledTimes(1);
    });

    test('a stale idle timer rechecks task status before recycling the browser', () => {
        jest.useFakeTimers();
        try {
            const recycleBrowser = jest.fn();
            const destroyBrowser = jest.fn();
            const taskView = document.createElement('task-view') as HTMLElement & {
                task_id: string;
                task_status: string;
                _getRightSidebarEl: () => {
                    isBrowserVisible: () => boolean;
                    recycleBrowser: jest.Mock;
                    destroyBrowser: jest.Mock;
                };
                _startBrowserIdleTimer: () => void;
            };
            taskView.task_id = 'task-stale-idle-timer';
            taskView.task_status = 'stopped';
            taskView._getRightSidebarEl = () => ({
                isBrowserVisible: () => true,
                recycleBrowser,
                destroyBrowser
            });

            taskView._startBrowserIdleTimer();
            taskView.task_status = 'running';
            jest.advanceTimersByTime(5 * 60 * 1000);

            expect(recycleBrowser).not.toHaveBeenCalled();
            expect(destroyBrowser).not.toHaveBeenCalled();
        } finally {
            restoreRealTimerGlobals();
        }
    });

    test('idle recycling waits while the user is currently viewing the Browser tab', () => {
        jest.useFakeTimers();
        try {
            const recycleBrowser = jest.fn();
            const taskView = document.createElement('task-view') as HTMLElement & {
                task_id: string;
                task_status: string;
                _getRightSidebarEl: () => {
                    isBrowserVisible: () => boolean;
                    isBrowserPresentedToUser: () => boolean;
                    recycleBrowser: jest.Mock;
                };
                _startBrowserIdleTimer: () => void;
            };
            taskView.task_id = 'task-visible-browser';
            taskView.task_status = 'stopped';
            taskView._getRightSidebarEl = () => ({
                isBrowserVisible: () => true,
                isBrowserPresentedToUser: () => true,
                recycleBrowser
            });

            taskView._startBrowserIdleTimer();
            jest.advanceTimersByTime(5 * 60 * 1000);

            expect(recycleBrowser).not.toHaveBeenCalled();
            expect(jest.getTimerCount()).toBe(1);
        } finally {
            restoreRealTimerGlobals();
        }
    });

    test('uses the shared task view with an input in embedded mode', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            render: () => void;
        };
        taskView.setAttribute('task_id', 'embedded-task');
        taskView.setAttribute('embedded', '');
        taskView.task_id = 'embedded-task';

        taskView.render();

        expect(taskView.querySelector('#task-embedded-task-input')).not.toBeNull();
        expect(taskView.querySelector('#taskview-chat-history')).not.toBeNull();
        expect(taskView.querySelector('#taskview-toolbar')).toBeNull();
        expect(taskView.querySelector('task-artifacts')).toBeNull();
    });

    test('animates the task and focused workspace columns to a one-to-three ratio', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _rightSidebarExpanded: boolean;
            render: () => void;
        };
        taskView.task_id = 'task-1';
        taskView._rightSidebarExpanded = true;
        taskView.render();
        const artifacts = taskView.querySelector<HTMLElement>('#task-task-1-artifacts')!;
        const collapseRequests: Array<{ collapsed?: boolean; persist?: boolean }> = [];
        const onCollapseRequest = (event: Event) => {
            collapseRequests.push((event as CustomEvent<{ collapsed?: boolean; persist?: boolean }>).detail);
        };
        document.addEventListener('sidebar-collapse-request', onCollapseRequest);

        taskView.dispatchEvent(
            new CustomEvent('workspace-focus-layout-change', { detail: { active: true, fullscreen: true } })
        );

        expect(artifacts.style.width).toBe('70%');
        expect(artifacts.style.transition).toContain('width');
        expect(collapseRequests).toEqual([{ collapsed: true, persist: false }]);

        taskView.dispatchEvent(
            new CustomEvent('workspace-focus-layout-change', { detail: { active: false, fullscreen: false } })
        );

        expect(artifacts.style.width).toBe('380px');
        document.removeEventListener('sidebar-collapse-request', onCollapseRequest);
    });

    test('splitting Office restores the right column width without changing the left sidebar', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            render: () => void;
        };
        taskView.task_id = 'task-split';
        taskView.render();
        const artifacts = taskView.querySelector<HTMLElement>('task-artifacts')!;
        artifacts.style.width = '412px';
        const request = jest.fn();
        document.addEventListener('sidebar-collapse-request', request);
        const focus = (active: boolean, officeSplit?: 'top' | 'bottom') =>
            taskView.dispatchEvent(
                new CustomEvent('workspace-focus-layout-change', {
                    detail: { active, fullscreen: active, officeSplit }
                })
            );
        try {
            focus(true);
            request.mockClear();
            focus(false, 'top');
            focus(false, 'bottom');
            expect(artifacts.style.width).toBe('412px');
            expect(request).not.toHaveBeenCalled();
            focus(true);
            expect(artifacts.style.width).toBe('70%');
            expect(request).not.toHaveBeenCalled();
            focus(false);
            expect(request).toHaveBeenCalledTimes(1);
        } finally {
            document.removeEventListener('sidebar-collapse-request', request);
        }
    });

    test.each([false, true])('fullscreen collapses navigation and restores its previous state (%s)', (wasCollapsed) => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            render: () => void;
        };
        taskView.task_id = 'task-fullscreen';
        taskView.render();
        const artifacts = taskView.querySelector('task-artifacts')!;
        const splitter = document.createElement('splitter-widget');
        document.body.append(splitter);
        const collapseRequests: Array<{ collapsed: boolean; persist: boolean }> = [];
        const onCollapseRequest = (event: Event) => {
            const detail = (event as CustomEvent<{ collapsed: boolean; persist: boolean }>).detail;
            collapseRequests.push(detail);
            splitter.toggleAttribute('collapsed', detail.collapsed);
        };
        document.addEventListener('sidebar-collapse-request', onCollapseRequest);

        try {
            taskView.dispatchEvent(
                new CustomEvent('workspace-focus-layout-change', { detail: { active: true, fullscreen: true } })
            );
            splitter.toggleAttribute('collapsed', wasCollapsed);
            collapseRequests.length = 0;

            artifacts.dispatchEvent(new CustomEvent('panel-fullscreen-change', { detail: true, bubbles: true }));

            expect(splitter.hasAttribute('collapsed')).toBe(true);

            artifacts.dispatchEvent(new CustomEvent('panel-fullscreen-change', { detail: false, bubbles: true }));

            expect(splitter.hasAttribute('collapsed')).toBe(wasCollapsed);
            expect(collapseRequests).toEqual(
                wasCollapsed
                    ? []
                    : [
                          { collapsed: true, persist: false },
                          { collapsed: false, persist: false }
                      ]
            );
        } finally {
            document.removeEventListener('sidebar-collapse-request', onCollapseRequest);
            splitter.remove();
        }
    });

    test('suspends preview layout without changing the selected tab when the right sidebar is collapsed', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _rightSidebarExpanded: boolean;
            _rightSidebarWidth: number;
            render: () => void;
            _collapseRightSidebar: (rightSidebar: HTMLElement, resizer: HTMLElement | null) => void;
            _expandRightSidebar: (rightSidebar: HTMLElement, resizer: HTMLElement | null) => void;
        };
        taskView.task_id = 'task-1';
        taskView._rightSidebarExpanded = true;
        taskView.render();
        const artifacts = taskView.querySelector<HTMLElement>('#task-task-1-artifacts')! as HTMLElement & {
            suspendPreviewLayout: jest.Mock;
        };
        const resizer = taskView.querySelector<HTMLElement>('#task-task-1-resizer');
        artifacts.suspendPreviewLayout = jest.fn();

        taskView.dispatchEvent(
            new CustomEvent('workspace-focus-layout-change', { detail: { active: true, fullscreen: true } })
        );
        taskView._collapseRightSidebar(artifacts, resizer);

        // 退出预览布局要等收起动画结束：动画期间内容保持原样，避免收起刚开头就整块换掉
        expect(artifacts.suspendPreviewLayout).not.toHaveBeenCalled();
        const widthTransitionEnd = new window.CustomEvent('transitionend', { bubbles: true });
        Object.defineProperty(widthTransitionEnd, 'propertyName', { value: 'width' });
        artifacts.dispatchEvent(widthTransitionEnd);

        expect(artifacts.suspendPreviewLayout).toHaveBeenCalled();
        expect(taskView._rightSidebarWidth).toBe(380);

        taskView._expandRightSidebar(artifacts, resizer);

        expect(artifacts.style.width).toBe('70%');
    });

    test('opens a slash skill pill in the shared skill detail modal', async () => {
        const callMainWorld = jest.fn(async () => ({
            id: 'calendar/calendar',
            name: 'calendar',
            description: 'Calendar skill',
            body: '# Calendar',
            directory: '/skills/calendar'
        }));
        Object.defineProperty(window, 'applicationRegistryAPI', {
            configurable: true,
            writable: true,
            value: { callMainWorld }
        });
        const taskView = document.createElement('task-view') as HTMLElement & {
            _handleSkillPillClick: (event: unknown) => Promise<void>;
        };
        const pill = document.createElement('a');
        pill.className = 'od-skill-pill';
        pill.dataset.skillBundle = 'calendar';
        pill.dataset.skillName = 'calendar';
        taskView.appendChild(pill);

        await taskView._handleSkillPillClick({
            target: pill,
            preventDefault: jest.fn(),
            stopPropagation: jest.fn()
        });

        expect(callMainWorld).toHaveBeenCalledWith('skillmgr', 'getSkillDetailForReference', 'calendar', 'calendar');
        const card = taskView.querySelector('#taskview-skill-detail') as HTMLElement & { shadowRoot: ShadowRoot };
        expect(card).not.toBeNull();
        expect(card.shadowRoot.querySelector('.detail-dialog')).not.toBeNull();
        expect(card.shadowRoot.querySelector('.detail-name')?.textContent).toBe('calendar');
        taskView.remove();
        Object.defineProperty(window, 'applicationRegistryAPI', {
            configurable: true,
            writable: true,
            value: undefined
        });
    });

    test('reveals a Windows file pill through the filesystem API', () => {
        const showItemInFolder = jest.fn(async () => undefined);
        window.fsAPI = { showItemInFolder };
        const taskView = document.createElement('task-view') as HTMLElement & {
            _handleFilePillContextMenu: (event: unknown) => void;
        };
        const pill = document.createElement('a');
        pill.className = 'od-file-pill';
        pill.dataset.openPreview = 'C:\\Users\\Alice\\report.html';
        taskView.appendChild(pill);

        taskView._handleFilePillContextMenu({
            target: pill,
            preventDefault: jest.fn(),
            stopPropagation: jest.fn(),
            clientX: 0,
            clientY: 0
        });
        (document.querySelector('[data-action="reveal"]') as HTMLButtonElement).click();

        expect(showItemInFolder).toHaveBeenCalledWith('C:\\Users\\Alice\\report.html');
        taskView.remove();
        delete window.fsAPI;
    });

    test('restores the configured width when switching back to a cached task with an expanded sidebar', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _rightSidebarExpanded: boolean;
            _rightSidebarWidth: number;
            render: () => void;
            syncRightSidebarState: () => void;
        };
        taskView.task_id = 'task-1';
        taskView._rightSidebarExpanded = true;
        taskView._rightSidebarWidth = 512;
        taskView.render();
        const artifacts = taskView.querySelector<HTMLElement>('#task-task-1-artifacts')!;
        artifacts.style.width = '0px';

        expect(() => taskView.syncRightSidebarState()).not.toThrow();
        expect(artifacts.style.width).toBe('512px');
    });

    test('emits task status changes for embedded hosts', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            task_status: string;
            messageQueue: unknown[];
            _handleTaskStatusUpdate: (status: string) => boolean;
            updateStopButtonVisibility: jest.Mock;
            _startBrowserIdleTimer: jest.Mock;
        };
        taskView.task_id = 'embedded-task';
        taskView.task_status = 'running';
        taskView.messageQueue = [];
        taskView.updateStopButtonVisibility = jest.fn();
        taskView._startBrowserIdleTimer = jest.fn();
        const statuses: string[] = [];
        taskView.addEventListener('task-status-changed', (event) => {
            statuses.push((event as CustomEvent<{ status: string }>).detail.status);
        });

        expect(taskView._handleTaskStatusUpdate('stopped')).toBe(true);
        expect(statuses).toEqual(['stopped']);
    });

    test('unsubscribes when an embedded view is removed during its first reload', async () => {
        let resolveTask!: (task: Record<string, unknown>) => void;
        const taskState = new Promise<Record<string, unknown>>((resolve) => {
            resolveTask = resolve;
        });
        const subscribeTaskUpdate = jest.fn(async () => 'subscription-1');
        const unsubscribeTaskUpdate = jest.fn(async () => undefined);
        window.taskManagerAPI = {
            getFullTask: jest.fn(() => taskState),
            getModelContextSize: jest.fn(async () => 0),
            getTaskTodos: jest.fn(async () => []),
            subscribeTaskUpdate,
            unsubscribeTaskUpdate
        };
        const taskView = document.createElement('task-view');
        taskView.setAttribute('task_id', 'embedded-task');
        taskView.setAttribute('embedded', '');
        document.body.appendChild(taskView);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(window.taskManagerAPI.getFullTask).toHaveBeenCalledWith('embedded-task', 'subscription-1');

        taskView.remove();
        resolveTask({
            task_status: 'waiting',
            chat_context: { messages: [] }
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(subscribeTaskUpdate).toHaveBeenCalledTimes(1);
        expect(unsubscribeTaskUpdate).toHaveBeenCalledWith('embedded-task', 'subscription-1');
    });

    test('unsubscribes when removal races with subscription setup', async () => {
        let resolveSubscription!: (subscriptionId: string) => void;
        const subscription = new Promise<string>((resolve) => {
            resolveSubscription = resolve;
        });
        const subscribeTaskUpdate = jest.fn(() => subscription);
        const unsubscribeTaskUpdate = jest.fn(async () => undefined);
        window.taskManagerAPI = {
            getFullTask: jest.fn(async () => ({
                task_status: 'waiting',
                chat_context: { messages: [] }
            })),
            getModelContextSize: jest.fn(async () => 0),
            getTaskTodos: jest.fn(async () => []),
            subscribeTaskUpdate,
            unsubscribeTaskUpdate
        };
        const taskView = document.createElement('task-view');
        taskView.setAttribute('task_id', 'embedded-task');
        taskView.setAttribute('embedded', '');
        document.body.appendChild(taskView);
        for (let index = 0; index < 6 && subscribeTaskUpdate.mock.calls.length === 0; index += 1) {
            await Promise.resolve();
        }

        expect(subscribeTaskUpdate).toHaveBeenCalledTimes(1);
        taskView.remove();
        resolveSubscription('subscription-late');
        await Promise.resolve();
        await Promise.resolve();

        expect(unsubscribeTaskUpdate).toHaveBeenCalledWith('embedded-task', 'subscription-late');
    });

    test.each(['queue', 'steer'])('离页后按原期次排队，失败重开沿用提交 ID (%s)', async (mode) => {
        const { view, receive } = await createStreamingSubscription('run-a');
        view._snapshotTaskUpdateSequence = 12;
        const result = jest.fn<NonNullable<typeof window.taskManagerAPI.submitMessageResult>>();
        result.mockResolvedValue({ status: 'error', message: 'failed' });
        window.taskManagerAPI.submitMessageResult = result;
        view._steeringTurnId = 'turn';
        window.taskManagerAPI.steerMessage = async () => ({ status: 'error', code: 'settling' });
        const detail = { message: '追问' };
        const pending = mode === 'steer' ? view._submitSteeringInput(detail) : view.addToMessageQueue(detail);
        view.remove();
        await pending;
        receive({ ...streamedText('old', 'stopped'), task_update_sequence: 11 });
        expect(result).not.toHaveBeenCalled();
        receive({ ...streamedText('done', 'stopped'), task_update_sequence: 13 });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(result).toHaveBeenCalledTimes(1);
        expect(result.mock.calls[0][1]).toMatchObject({ automationRunId: 'run-a' });
        const { view: next } = await createStreamingSubscription('run-b');
        window.taskManagerAPI.submitMessage = submitMessage;
        expect(next.messageQueue[0].submissionContext.automationRunId).toBe('run-a');
        next._handleTaskStatusUpdate('stopped');
        expect(submitMessage).not.toHaveBeenCalled();
        await next.sendQueueMessageImmediately(next.messageQueue[0].id);
        expect(submitMessage.mock.calls[0][1]).toMatchObject(result.mock.calls[0][1]);
        expect(next.messageQueue).toHaveLength(0);
        next._applyInputQueueState({ returned_user_inputs: [{ id: 'input', text: '补充' }] });
        await next.sendQueueMessageImmediately('input');
        expect(submitMessage.mock.calls[1][1]).toMatchObject({ automationRunId: 'run-b', returnedInputId: 'input' });
        next.remove();
    });

    async function createStreamingSubscription(runId?: string) {
        let receive!: (progress: Record<string, unknown>) => void;
        window.taskManagerAPI = {
            getFullTask: jest.fn(async () => ({ task_status: 'running', chat_context: { messages: [] } })),
            getModelContextSize: jest.fn(async () => 0),
            getTaskTodos: jest.fn(async () => []),
            subscribeTaskUpdate: jest.fn(async (_id, callback) => {
                receive = callback;
                return 'stream-sub';
            }),
            unsubscribeTaskUpdate: jest.fn(async () => undefined)
        };
        const view = document.createElement('task-view') as any;
        if (runId) Object.assign(view, conversationOptions({ id: runId, automationId: 'daily' }));
        view.setAttribute('task_id', 'stream-task');
        view.setAttribute('embedded', '');
        const ready = new Promise<void>((resolve) => {
            view.addEventListener('task-view-content-ready', () => resolve(), { once: true });
        });
        document.body.appendChild(view);
        await ready;
        expect(receive).toBeDefined();
        return { view, receive };
    }

    function streamedText(text: string, status = 'running') {
        return {
            type: 'assistant',
            task_id: 'stream-task',
            task_status: status,
            message_id: 'stream-message',
            last_part_index: 0,
            last_part: { type: 'text', text, rendered: `<p>${text}</p>` }
        };
    }

    test('coalesces subscribed text bursts and flushes final content before completion cleanup', async () => {
        const { view, receive } = await createStreamingSubscription();
        const render = jest.spyOn(view, '_renderAssistantProgress');
        jest.useFakeTimers();
        try {
            for (let i = 0; i < 100; i++) receive(streamedText(`answer ${i}`));
            expect(render).not.toHaveBeenCalled();
            jest.advanceTimersByTime(50);
            expect(render).toHaveBeenCalledTimes(1);
            expect(view.querySelector('.markdown-body').textContent).toBe('answer 99');
            receive(streamedText('pending tail'));
            receive(streamedText('complete answer', 'stopped'));
            expect(view.querySelector('.markdown-body').textContent).toBe('complete answer');
            expect(view.task_status).toBe('stopped');
            expect(view.querySelectorAll('.stream-cursor')).toHaveLength(0);
            jest.advanceTimersByTime(100);
            expect(view.querySelector('.markdown-body').textContent).toBe('complete answer');
        } finally {
            view.remove();
            restoreRealTimerGlobals();
        }
    });

    test('manual stop flushes pending text without resurrecting running status or the cursor', async () => {
        const { view, receive } = await createStreamingSubscription();
        jest.useFakeTimers();
        try {
            receive(streamedText('last received text'));
            view.task_status = 'stopped';
            view._cleanupStreamingState();
            expect(view.querySelector('.markdown-body').textContent).toBe('last received text');
            expect(view.task_status).toBe('stopped');
            expect(view.querySelectorAll('.stream-cursor')).toHaveLength(0);
            jest.advanceTimersByTime(100);
            expect(view.querySelectorAll('.stream-cursor')).toHaveLength(0);
        } finally {
            view.remove();
            restoreRealTimerGlobals();
        }
    });

    test('replacement and tool boundaries cannot be overwritten by buffered text', async () => {
        const { view, receive } = await createStreamingSubscription();
        jest.useFakeTimers();
        try {
            receive(streamedText('pending text'));
            receive({
                ...streamedText(''),
                last_part_index: 1,
                last_part: { type: 'tool_call', rendered: '<div>tool result</div>' }
            });
            expect(view.textContent).toContain('pending text');
            expect(view.textContent).toContain('tool result');
            receive(streamedText('queued correction'));
            receive({
                type: 'assistant_replace',
                task_status: 'running',
                message_id: 'stream-message',
                parts: [{ type: 'text', rendered: '<p>authoritative replacement</p>' }]
            });
            jest.advanceTimersByTime(100);
            expect(view.querySelector('.markdown-body').textContent).toBe('authoritative replacement');
            expect(view.textContent).not.toContain('queued correction');
        } finally {
            view.remove();
            restoreRealTimerGlobals();
        }
    });

    test.each(['reload', 'remove', 'background'] as const)('discards buffered text on %s', async (action) => {
        const { view, receive } = await createStreamingSubscription();
        const render = jest.spyOn(view, '_renderAssistantProgress');
        jest.useFakeTimers();
        try {
            receive(streamedText('stale text'));
            if (action === 'reload') await view.reload();
            if (action === 'remove') view.remove();
            if (action === 'background') {
                view.style.display = 'none';
                receive(streamedText('hidden text'));
                view.style.display = '';
            }
            jest.advanceTimersByTime(100);
            expect(render).not.toHaveBeenCalled();
            expect(view.textContent).not.toContain('stale text');
        } finally {
            view.remove();
            restoreRealTimerGlobals();
        }
    });

    test('shows a thinking placeholder while waiting for the first assistant part', async () => {
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'running',
                chat_context: {
                    messages: [
                        {
                            role: 'user',
                            message_id: 'user-1',
                            content: [{ type: 'text', rendered: '你好' }]
                        },
                        {
                            role: 'assistant',
                            message_id: 'assistant-1',
                            content: []
                        }
                    ]
                },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0),
            unsubscribeTaskUpdate: jest.fn()
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
        };
        taskView.setAttribute('task_id', 'task-1');
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        await taskView.reload();

        const placeholder = taskView.querySelector('.waiting-usage-placeholder');
        expect(placeholder?.textContent).toContain('正在等待模型响应');
        // 首轮无 usage 基线：占位附带「已输出 0 词」胶囊（无总计/占比），统计持续在位
        const waitingCapsule = placeholder?.querySelector('.message-usage');
        expect(waitingCapsule?.querySelector('.usage-text')?.textContent?.trim()).toBe('已输出 0 词');
    });

    test('does not show thinking placeholder after a running goal becomes blocked', async () => {
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'running',
                chat_context: {
                    messages: [
                        {
                            role: 'user',
                            message_id: 'user-1',
                            content: [{ type: 'text', rendered: '继续' }]
                        },
                        {
                            role: 'assistant',
                            message_id: 'assistant-1',
                            content: []
                        }
                    ]
                },
                goal: {
                    id: 'goal-1',
                    status: 'blocked',
                    revision: 2,
                    objective: 'Ship the CLI export fix',
                    pendingContinuation: false,
                    updatedAt: '2026-07-09T10:00:00.000Z'
                },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0),
            unsubscribeTaskUpdate: jest.fn()
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
        };
        taskView.setAttribute('task_id', 'task-1');
        taskView.task_id = 'task-1';
        taskView.innerHTML = `
            <div id="taskview-chat-history"></div>
            <task-artifacts id="task-task-1-artifacts"></task-artifacts>
        `;
        const artifacts = taskView.querySelector('#task-task-1-artifacts') as HTMLElement & {
            setGoalState: jest.Mock;
            setTaskRunning: jest.Mock;
        };
        artifacts.setGoalState = jest.fn();
        artifacts.setTaskRunning = jest.fn();

        await taskView.reload();

        expect(taskView.querySelector('.waiting-usage-placeholder')).toBeNull();
        expect(artifacts.setGoalState).toHaveBeenCalledWith(
            expect.objectContaining({
                status: 'blocked'
            })
        );
    });

    test('removes an existing thinking placeholder when goal state becomes blocked', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _syncArtifactsGoalState: (goal: Record<string, unknown>) => boolean;
        };
        const setGoalState = jest.fn();
        taskView.task_id = 'task-1';
        taskView.innerHTML = `
            <div id="taskview-chat-history">
                <div class="waiting-usage-placeholder od-assistant-msg-container">OpenDesk思考中……</div>
            </div>
            <task-artifacts id="task-task-1-artifacts"></task-artifacts>
        `;
        const artifacts = taskView.querySelector('#task-task-1-artifacts') as HTMLElement & {
            setGoalState: jest.Mock;
        };
        artifacts.setGoalState = setGoalState;

        taskView._syncArtifactsGoalState({
            id: 'goal-1',
            status: 'blocked',
            revision: 2,
            objective: 'Ship the CLI export fix',
            pendingContinuation: false,
            updatedAt: '2026-07-09T10:00:00.000Z'
        });

        expect(taskView.querySelector('.waiting-usage-placeholder')).toBeNull();
        expect(setGoalState).toHaveBeenCalledWith(
            expect.objectContaining({
                status: 'blocked'
            })
        );
    });

    test('renders final snapshot evaluation after a new goal replaces the completed goal', async () => {
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                chat_context: {
                    messages: [
                        {
                            role: 'assistant',
                            message_id: 'assistant-old-goal',
                            content: [{ type: 'text', rendered: '旧目标已完成' }]
                        },
                        {
                            role: 'user',
                            message_id: 'user-new-goal',
                            rawText: '/goal new objective',
                            content: [{ type: 'text', rendered: '<p>/goal new objective</p>' }]
                        }
                    ]
                },
                goal: {
                    id: 'goal-new',
                    status: 'active',
                    revision: 1,
                    objective: 'new objective',
                    pendingContinuation: false,
                    updatedAt: '2026-07-09T10:05:00.000Z'
                },
                goal_final_snapshots: [
                    {
                        id: 'goal-final:goal-old',
                        taskId: 'task-1',
                        goalId: 'goal-old',
                        goalRevision: 1,
                        objective: 'old objective',
                        status: 'complete',
                        lastEvaluation: {
                            evaluationId: 'eval-old',
                            goalId: 'goal-old',
                            goalRevision: 1,
                            status: 'met',
                            reason: '旧目标已经验收通过',
                            evidence: ['旧目标证据'],
                            evaluatedAt: '2026-07-09T10:00:00.000Z'
                        },
                        totalTokens: 1200,
                        elapsedMs: 60000,
                        createdAt: '2026-07-09T09:59:00.000Z',
                        finalizedAt: '2026-07-09T10:00:00.000Z',
                        completedAt: '2026-07-09T10:00:00.000Z',
                        anchorMessageId: 'assistant-old-goal',
                        anchorMessageIndex: 0
                    }
                ],
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0),
            unsubscribeTaskUpdate: jest.fn()
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
            disconnectedCallback?: () => void;
        };
        taskView.setAttribute('task_id', 'task-1');
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        try {
            await taskView.reload();

            const evaluation = taskView.querySelector('.od-goal-eval-container[data-goal-id="goal-old"]');
            expect(evaluation?.textContent).toContain('旧目标已经验收通过');
            expect(evaluation?.textContent).toContain('旧目标证据');
            expect(taskView.querySelector('.od-goal-eval-container[data-goal-id="goal-new"]')).toBeNull();
        } finally {
            taskView.disconnectedCallback?.();
        }
    });

    test('does not re-show the thinking placeholder after assistant output starts', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _showWaitingAssistantPlaceholder: (options?: { force?: boolean }) => void;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = `
            <div id="taskview-chat-history">
                <div id="user-msg-user-1" class="od-user-msg-container"></div>
                <div class="waiting-usage-placeholder od-assistant-msg-container"></div>
                <div class="od-assistant-msg-container">
                    <div id="message-container-assistant-1">
                        <div id="message-content-assistant-1">
                            <div class="markdown-body">模型已经开始输出</div>
                        </div>
                    </div>
                </div>
            </div>
        `;

        taskView._showWaitingAssistantPlaceholder();

        expect(taskView.querySelector('.waiting-usage-placeholder')).toBeNull();
        expect(taskView.textContent).toContain('模型已经开始输出');
    });

    test('can force-show the thinking placeholder immediately for a newly submitted turn', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _showWaitingAssistantPlaceholder: (options?: { force?: boolean }) => void;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = `
            <div id="taskview-chat-history">
                <div id="user-msg-user-1" class="od-user-msg-container"></div>
                <div class="od-assistant-msg-container">
                    <div id="message-container-assistant-1">
                        <div id="message-content-assistant-1">
                            <div class="markdown-body">上一轮回复</div>
                        </div>
                    </div>
                </div>
            </div>
        `;

        taskView._showWaitingAssistantPlaceholder({ force: true });

        const placeholder = taskView.querySelector('.waiting-usage-placeholder');
        expect(placeholder?.textContent).toContain('正在等待模型响应');
        expect(placeholder).toBe(taskView.querySelector('#taskview-chat-history')?.lastElementChild);
    });

    test('shows goal supplement pending input as a user echo with the shared thinking placeholder', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            showPendingGoalSupplement: (content: string, supplementId?: string) => void;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        taskView.showPendingGoalSupplement('Use packages/appsdk as the target.');

        const echo = taskView.querySelector('.od-pending-context-entry');
        const placeholder = taskView.querySelector('.waiting-usage-placeholder');
        expect(echo?.textContent).toContain('Use packages/appsdk as the target.');
        expect(echo?.classList.contains('od-user-msg-container')).toBe(true);
        expect(echo?.getAttribute('data-pending-context-type')).toBe('goal_supplement');
        expect(taskView.querySelector('.goal-supplement-pending')).toBeNull();
        expect(placeholder?.textContent).toContain('正在等待模型响应');
        expect(placeholder).toBe(taskView.querySelector('#taskview-chat-history')?.lastElementChild);
    });

    test('replaces a pending goal supplement echo when the internal user message arrives', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            showPendingGoalSupplement: (content: string, supplementId?: string) => void;
            _renderUserProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        taskView.showPendingGoalSupplement('Use packages/appsdk as the target.', 'supp-1');
        expect(taskView.querySelector('.od-pending-context-entry')).not.toBeNull();

        expect(
            taskView._renderUserProgress(
                {
                    type: 'user',
                    task_status: 'running',
                    message_id: 'goal-supplement-user-1',
                    rawText: 'Use packages/appsdk as the target.',
                    internal: true,
                    metadata: {
                        origin: { source: 'internal', reason: 'goal_supplement' },
                        execution: { controller: 'goal', supplementIds: ['supp-1'] }
                    },
                    last_part: { type: 'text', rendered: '<p>hidden prompt</p>' },
                    last_part_index: 0,
                    isLastPart: true
                },
                historyContainer
            )
        ).toBe(true);

        expect(taskView.querySelector('.od-pending-context-entry')).toBeNull();
        expect(taskView.querySelector('#user-msg-goal-supplement-user-1')?.textContent).toContain(
            'Use packages/appsdk as the target.'
        );
        expect(taskView.textContent).not.toContain('hidden prompt');
        expect(taskView.querySelector('.waiting-usage-placeholder')?.textContent).toContain('正在等待模型响应');
    });

    test('removes pending goal supplement echoes by id instead of text containment', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            showPendingGoalSupplement: (content: string, supplementId?: string) => void;
            _renderUserProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        taskView.showPendingGoalSupplement('first', 'supp-1');
        taskView.showPendingGoalSupplement('first\n\nsecond', 'supp-2');

        expect(
            taskView._renderUserProgress(
                {
                    type: 'user',
                    task_status: 'running',
                    message_id: 'goal-supplement-user-2',
                    rawText: 'first\n\nsecond',
                    internal: true,
                    metadata: {
                        origin: { source: 'internal', reason: 'goal_supplement' },
                        execution: { controller: 'goal', supplementIds: ['supp-2'] }
                    },
                    last_part: { type: 'text', rendered: '<p>hidden prompt</p>' },
                    last_part_index: 0,
                    isLastPart: true
                },
                historyContainer
            )
        ).toBe(true);

        const pending = Array.from(taskView.querySelectorAll('.od-pending-context-entry')).map((el) => el.textContent);
        expect(pending).toHaveLength(1);
        expect(pending[0]).toContain('first');
        expect(pending[0]).not.toContain('second');
    });

    test('shows pending goal edits as user echoes with the shared thinking placeholder', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            task_status: string;
            showPendingGoalEdit: (
                type: 'create' | 'edit',
                objective: string,
                goalId: string,
                taskId?: string,
                goalRevision?: number
            ) => void;
        };
        taskView.task_id = 'task-1';
        taskView.task_status = 'running';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        taskView.showPendingGoalEdit('edit', 'Ship the CLI export fix', 'goal-1', 'task-1', 2);

        const echo = taskView.querySelector('.od-pending-context-entry');
        const placeholder = taskView.querySelector('.waiting-usage-placeholder');
        expect(echo?.textContent).toContain('Ship the CLI export fix');
        expect(echo?.getAttribute('data-pending-context-type')).toBe('goal_edit');
        expect(taskView.querySelector('.goal-edit-pending')).toBeNull();
        expect(placeholder?.textContent).toContain('正在等待模型响应');
        expect(placeholder).toBe(taskView.querySelector('#taskview-chat-history')?.lastElementChild);
    });

    test('does not echo pending goal creation when the slash command is already visible', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            showPendingGoalEdit: (
                type: 'create' | 'edit',
                objective: string,
                goalId: string,
                taskId?: string,
                goalRevision?: number
            ) => void;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = `
            <div id="taskview-chat-history">
                <div id="user-msg-goal-command-1" class="od-user-msg-container">
                    <div class="od-user-msg">/goal Ship the CLI export fix</div>
                </div>
            </div>
        `;

        taskView.showPendingGoalEdit('create', 'Ship the CLI export fix', 'goal-1', 'task-1', 1);

        const historyContainer = taskView.querySelector('#taskview-chat-history');
        expect(taskView.querySelector('.od-pending-context-entry')).toBeNull();
        expect(taskView.textContent?.match(/Ship the CLI export fix/g)).toHaveLength(1);
        expect(taskView.querySelector('.waiting-usage-placeholder')?.textContent).toContain('正在等待模型响应');
        expect(taskView.querySelector('.waiting-usage-placeholder')).toBe(historyContainer?.lastElementChild);
    });

    test('does not echo slash-command goal edits when the slash command is already visible', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            showPendingSlashGoalCommand: () => void;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = `
            <div id="taskview-chat-history">
                <div id="user-msg-goal-command-1" class="od-user-msg-container">
                    <div class="od-user-msg">/goal Ship the CLI export fix</div>
                </div>
            </div>
        `;
        taskView.showPendingSlashGoalCommand();

        const historyContainer = taskView.querySelector('#taskview-chat-history');
        expect(taskView.querySelector('.od-pending-context-entry')).toBeNull();
        expect(taskView.textContent?.match(/Ship the CLI export fix/g)).toHaveLength(1);
        expect(taskView.querySelector('.waiting-usage-placeholder')?.textContent).toContain('正在等待模型响应');
        expect(taskView.querySelector('.waiting-usage-placeholder')).toBe(historyContainer?.lastElementChild);
    });

    test('does not echo goal editor pending objective when the display message is already visible', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            showPendingGoalEdit: (
                type: 'create' | 'edit',
                objective: string,
                goalId: string,
                taskId?: string,
                goalRevision?: number,
                options?: { suppressEcho?: boolean }
            ) => void;
            _pendingGoalEditMessage: unknown;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = `
            <div id="taskview-chat-history">
                <div id="user-msg-goal-command-1" class="od-user-msg-container">
                    <div class="od-user-msg">/goal Ship the CLI export fix</div>
                </div>
            </div>
        `;

        taskView.showPendingGoalEdit('edit', 'Ship the CLI export fix', 'goal-1', 'task-1', 2, {
            suppressEcho: true
        });

        const historyContainer = taskView.querySelector('#taskview-chat-history');
        expect(taskView.querySelector('.od-pending-context-entry')).toBeNull();
        expect(taskView.textContent?.match(/Ship the CLI export fix/g)).toHaveLength(1);
        expect(taskView.querySelector('.waiting-usage-placeholder')?.textContent).toContain('正在等待模型响应');
        expect(taskView.querySelector('.waiting-usage-placeholder')).toBe(historyContainer?.lastElementChild);
        expect(taskView._pendingGoalEditMessage).not.toBeNull();
    });

    test('restores thinking placeholder after reload with a suppressed pending goal edit', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            task_status: string;
            showPendingGoalEdit: (
                type: 'create' | 'edit',
                objective: string,
                goalId: string,
                taskId?: string,
                goalRevision?: number,
                options?: { suppressEcho?: boolean }
            ) => void;
            _renderInitialHistoryWindow: (
                messages: Array<Record<string, unknown>>,
                options?: Record<string, unknown>
            ) => void;
        };
        taskView.task_id = 'task-1';
        taskView.task_status = 'running';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        taskView.showPendingGoalEdit('edit', 'Ship the CLI export fix', 'goal-1', 'task-1', 2, {
            suppressEcho: true
        });
        taskView._renderInitialHistoryWindow([
            {
                role: 'user',
                message_id: 'goal-edit-display-1',
                rawText: '/goal Ship the CLI export fix',
                content: [{ type: 'text', rendered: '<p>/goal Ship the CLI export fix</p>' }],
                metadata: {
                    scope: 'goal',
                    origin: { source: 'internal', reason: 'goal_edit_display' }
                }
            }
        ]);

        const historyContainer = taskView.querySelector('#taskview-chat-history');
        expect(taskView.querySelector('.od-pending-context-entry')).toBeNull();
        expect(taskView.textContent?.match(/Ship the CLI export fix/g)).toHaveLength(1);
        expect(taskView.querySelector('.waiting-usage-placeholder')?.textContent).toContain('正在等待模型响应');
        expect(taskView.querySelector('.waiting-usage-placeholder')).toBe(historyContainer?.lastElementChild);
    });

    test('keeps a pending goal edit until the internal context reminder enters context', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            showPendingGoalEdit: (
                type: 'create' | 'edit',
                objective: string,
                goalId: string,
                taskId?: string,
                goalRevision?: number
            ) => void;
            _renderUserProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
            _pendingGoalEditMessage: unknown;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        taskView.showPendingGoalEdit('edit', 'Ship the CLI export fix', 'goal-1', 'task-1', 2);
        expect(taskView.querySelector('.od-pending-context-entry')).not.toBeNull();

        expect(
            taskView._renderUserProgress(
                {
                    type: 'user',
                    task_status: 'running',
                    message_id: 'goal-edit-display-1',
                    rawText: '/goal Ship the CLI export fix',
                    metadata: {
                        origin: { source: 'internal', reason: 'goal_edit_display' },
                        execution: { controllerId: 'goal-1' }
                    },
                    last_part: { type: 'text', rendered: '<p>/goal Ship the CLI export fix</p>' },
                    last_part_index: 0,
                    isLastPart: true
                },
                historyContainer
            )
        ).toBe(true);

        expect(taskView._pendingGoalEditMessage).not.toBeNull();
        expect(taskView.querySelector('.od-pending-context-entry')).not.toBeNull();
        expect(taskView.textContent).toContain('/goal Ship the CLI export fix');
        expect(taskView.querySelector('.waiting-usage-placeholder')?.textContent).toContain('正在等待模型响应');
    });

    test('syncs pending goal edit state to the artifacts panel', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            showPendingGoalEdit: (
                type: 'create' | 'edit',
                objective: string,
                goalId: string,
                taskId?: string,
                goalRevision?: number
            ) => void;
            removePendingGoalEditByGoalId: (goalId: string) => void;
        };
        const setGoalEditPending = jest.fn();
        taskView.task_id = 'task-1';
        taskView.innerHTML = `
            <div id="taskview-chat-history"></div>
            <task-artifacts id="task-task-1-artifacts"></task-artifacts>
        `;
        const artifacts = taskView.querySelector('#task-task-1-artifacts') as HTMLElement & {
            setGoalEditPending: jest.Mock;
        };
        artifacts.setGoalEditPending = setGoalEditPending;

        taskView.showPendingGoalEdit('edit', 'Ship the CLI export fix', 'goal-1', 'task-1', 2);
        taskView.removePendingGoalEditByGoalId('goal-1');

        expect(setGoalEditPending).toHaveBeenNthCalledWith(1, true);
        expect(setGoalEditPending).toHaveBeenNthCalledWith(2, false);
    });

    test('keeps goal editing locked when refreshed goal summary reaches the pending revision', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            showPendingGoalEdit: (
                type: 'create' | 'edit',
                objective: string,
                goalId: string,
                taskId?: string,
                goalRevision?: number
            ) => void;
            _syncArtifactsGoalState: (goal: Record<string, unknown>) => boolean;
            _pendingGoalEditMessage: { contextAccepted?: boolean } | null;
        };
        const setGoalEditPending = jest.fn();
        const setGoalState = jest.fn();
        taskView.task_id = 'task-1';
        taskView.task_status = 'running';
        taskView.innerHTML = `
            <div id="taskview-chat-history"></div>
            <task-artifacts id="task-task-1-artifacts"></task-artifacts>
        `;
        const artifacts = taskView.querySelector('#task-task-1-artifacts') as HTMLElement & {
            setGoalEditPending: jest.Mock;
            setGoalState: jest.Mock;
        };
        artifacts.setGoalEditPending = setGoalEditPending;
        artifacts.setGoalState = setGoalState;

        taskView.showPendingGoalEdit('edit', 'Ship the CLI export fix', 'goal-1', 'task-1', 2);
        expect(taskView._pendingGoalEditMessage).not.toBeNull();

        taskView._syncArtifactsGoalState({
            id: 'goal-1',
            status: 'active',
            revision: 2,
            objective: 'Ship the CLI export fix',
            pendingContinuation: false,
            updatedAt: '2026-07-09T10:00:00.000Z'
        });

        expect(taskView._pendingGoalEditMessage).not.toBeNull();
        expect(taskView._pendingGoalEditMessage?.contextAccepted).toBe(true);
        expect(setGoalEditPending).toHaveBeenNthCalledWith(1, true);
        expect(setGoalEditPending).toHaveBeenNthCalledWith(2, true);
        expect(setGoalState).toHaveBeenCalledWith(
            expect.objectContaining({
                id: 'goal-1',
                revision: 2
            })
        );
    });

    test('keeps thinking placeholder after reload once a sidebar goal edit summary is refreshed', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            task_status: string;
            showPendingGoalEdit: (
                type: 'create' | 'edit',
                objective: string,
                goalId: string,
                taskId?: string,
                goalRevision?: number,
                options?: { suppressEcho?: boolean }
            ) => void;
            _syncArtifactsGoalState: (goal: Record<string, unknown>) => boolean;
            _renderInitialHistoryWindow: (
                messages: Array<Record<string, unknown>>,
                options?: Record<string, unknown>
            ) => void;
            _pendingGoalEditMessage: { contextAccepted?: boolean } | null;
        };
        const setGoalEditPending = jest.fn();
        const setGoalState = jest.fn();
        taskView.task_id = 'task-1';
        taskView.task_status = 'running';
        taskView.innerHTML = `
            <div id="taskview-chat-history"></div>
            <task-artifacts id="task-task-1-artifacts"></task-artifacts>
        `;
        const artifacts = taskView.querySelector('#task-task-1-artifacts') as HTMLElement & {
            setGoalEditPending: jest.Mock;
            setGoalState: jest.Mock;
        };
        artifacts.setGoalEditPending = setGoalEditPending;
        artifacts.setGoalState = setGoalState;

        taskView.showPendingGoalEdit('edit', 'Ship the CLI export fix', 'goal-1', 'task-1', 2, {
            suppressEcho: true
        });
        taskView._syncArtifactsGoalState({
            id: 'goal-1',
            status: 'active',
            revision: 2,
            objective: 'Ship the CLI export fix',
            pendingContinuation: false,
            updatedAt: '2026-07-09T10:00:00.000Z'
        });
        expect(taskView._pendingGoalEditMessage?.contextAccepted).toBe(true);

        taskView._renderInitialHistoryWindow([
            {
                role: 'user',
                message_id: 'goal-edit-display-1',
                rawText: '/goal Ship the CLI export fix',
                content: [{ type: 'text', rendered: '<p>/goal Ship the CLI export fix</p>' }],
                metadata: {
                    scope: 'goal',
                    origin: { source: 'internal', reason: 'goal_edit_display' }
                }
            }
        ]);

        const historyContainer = taskView.querySelector('#taskview-chat-history');
        expect(taskView._pendingGoalEditMessage).not.toBeNull();
        expect(taskView.querySelector('.od-pending-context-entry')).toBeNull();
        expect(taskView.textContent?.match(/Ship the CLI export fix/g)).toHaveLength(1);
        expect(taskView.querySelector('.waiting-usage-placeholder')?.textContent).toContain('正在等待模型响应');
        expect(taskView.querySelector('.waiting-usage-placeholder')).toBe(historyContainer?.lastElementChild);
        expect(setGoalEditPending).toHaveBeenNthCalledWith(1, true);
        expect(setGoalEditPending).toHaveBeenNthCalledWith(2, true);
        expect(setGoalEditPending).toHaveBeenNthCalledWith(3, true);
        expect(setGoalState).toHaveBeenCalledWith(expect.objectContaining({ id: 'goal-1' }));
    });

    test('does not restore thinking placeholder for an accepted sidebar goal edit after the task stops', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            task_status: string;
            showPendingGoalEdit: (
                type: 'create' | 'edit',
                objective: string,
                goalId: string,
                taskId?: string,
                goalRevision?: number,
                options?: { suppressEcho?: boolean }
            ) => void;
            _syncArtifactsGoalState: (goal: Record<string, unknown>) => boolean;
            _renderInitialHistoryWindow: (
                messages: Array<Record<string, unknown>>,
                options?: Record<string, unknown>
            ) => void;
            _pendingGoalEditMessage: { contextAccepted?: boolean } | null;
        };
        const setGoalEditPending = jest.fn();
        const setGoalState = jest.fn();
        taskView.task_id = 'task-1';
        taskView.task_status = 'running';
        taskView.innerHTML = `
            <div id="taskview-chat-history"></div>
            <task-artifacts id="task-task-1-artifacts"></task-artifacts>
        `;
        const artifacts = taskView.querySelector('#task-task-1-artifacts') as HTMLElement & {
            setGoalEditPending: jest.Mock;
            setGoalState: jest.Mock;
        };
        artifacts.setGoalEditPending = setGoalEditPending;
        artifacts.setGoalState = setGoalState;

        taskView.showPendingGoalEdit('edit', 'Ship the CLI export fix', 'goal-1', 'task-1', 2, {
            suppressEcho: true
        });
        const goal = {
            id: 'goal-1',
            status: 'active',
            revision: 2,
            objective: 'Ship the CLI export fix',
            pendingContinuation: false,
            updatedAt: '2026-07-09T10:00:00.000Z'
        };
        taskView._syncArtifactsGoalState(goal);
        taskView.task_status = 'stopped';

        taskView._renderInitialHistoryWindow(
            [
                {
                    role: 'user',
                    message_id: 'goal-edit-display-1',
                    rawText: '/goal Ship the CLI export fix',
                    content: [{ type: 'text', rendered: '<p>/goal Ship the CLI export fix</p>' }],
                    metadata: {
                        scope: 'goal',
                        origin: { source: 'internal', reason: 'goal_edit_display' }
                    }
                }
            ],
            { goal }
        );

        expect(taskView._pendingGoalEditMessage).not.toBeNull();
        expect(taskView.querySelector('.waiting-usage-placeholder')).toBeNull();
        expect(taskView.querySelector('.od-pending-context-entry')).toBeNull();
        expect(setGoalEditPending).toHaveBeenNthCalledWith(1, true);
        expect(setGoalEditPending).toHaveBeenNthCalledWith(2, true);
        expect(setGoalEditPending).toHaveBeenNthCalledWith(3, true);
    });

    test('clears pending goal edit when the task leaves running state before the reminder arrives', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            task_status: string;
            showPendingGoalEdit: (
                type: 'create' | 'edit',
                objective: string,
                goalId: string,
                taskId?: string,
                goalRevision?: number
            ) => void;
            _handleTaskStatusUpdate: (nextStatus?: string) => boolean;
            _pendingGoalEditMessage: unknown;
        };
        const setGoalEditPending = jest.fn();
        taskView.task_id = 'task-1';
        taskView.task_status = 'running';
        taskView.innerHTML = `
            <div id="taskview-chat-history"></div>
            <task-artifacts id="task-task-1-artifacts"></task-artifacts>
        `;
        const artifacts = taskView.querySelector('#task-task-1-artifacts') as HTMLElement & {
            setGoalEditPending: jest.Mock;
            setTaskRunning: jest.Mock;
        };
        artifacts.setGoalEditPending = setGoalEditPending;
        artifacts.setTaskRunning = jest.fn();

        taskView.showPendingGoalEdit('edit', 'Ship the CLI export fix', 'goal-1', 'task-1', 2);
        expect(taskView._pendingGoalEditMessage).not.toBeNull();

        expect(taskView._handleTaskStatusUpdate('stopped')).toBe(true);

        expect(taskView._pendingGoalEditMessage).toBeNull();
        expect(taskView.querySelector('.od-pending-context-entry')).toBeNull();
        expect(setGoalEditPending).toHaveBeenNthCalledWith(1, true);
        expect(setGoalEditPending).toHaveBeenNthCalledWith(2, false);
    });

    test('clears pending goal edit when the current goal changes before the reminder arrives', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            showPendingGoalEdit: (
                type: 'create' | 'edit',
                objective: string,
                goalId: string,
                taskId?: string,
                goalRevision?: number
            ) => void;
            _syncArtifactsGoalState: (goal: Record<string, unknown>) => boolean;
            _pendingGoalEditMessage: unknown;
        };
        const setGoalEditPending = jest.fn();
        const setGoalState = jest.fn();
        taskView.task_id = 'task-1';
        taskView.innerHTML = `
            <div id="taskview-chat-history"></div>
            <task-artifacts id="task-task-1-artifacts"></task-artifacts>
        `;
        const artifacts = taskView.querySelector('#task-task-1-artifacts') as HTMLElement & {
            setGoalEditPending: jest.Mock;
            setGoalState: jest.Mock;
        };
        artifacts.setGoalEditPending = setGoalEditPending;
        artifacts.setGoalState = setGoalState;

        taskView.showPendingGoalEdit('edit', 'Ship the CLI export fix', 'goal-1', 'task-1', 2);
        taskView._syncArtifactsGoalState({
            id: 'goal-2',
            status: 'active',
            revision: 1,
            objective: 'New goal',
            pendingContinuation: false,
            updatedAt: '2026-07-09T10:05:00.000Z'
        });

        expect(taskView._pendingGoalEditMessage).toBeNull();
        expect(setGoalEditPending).toHaveBeenNthCalledWith(1, true);
        expect(setGoalEditPending).toHaveBeenNthCalledWith(2, false);
        expect(setGoalState).toHaveBeenCalledWith(
            expect.objectContaining({
                id: 'goal-2'
            })
        );
    });

    test('replaces an active goal evaluation card when editing supersedes the evaluation', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _handleGoalEvalProgress: (progress: Record<string, unknown>) => void;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        taskView._handleGoalEvalProgress({
            type: 'goal_eval',
            task_id: 'task-1',
            phase: 'start',
            status: 'running',
            goalId: 'goal-1',
            goalRevision: 2,
            startedAt: '2026-07-09T10:00:00.000Z',
            message: ''
        });
        expect(taskView.querySelector('.od-goal-eval-start')?.textContent).toContain('正在评估目标达成情况');

        taskView._handleGoalEvalProgress({
            type: 'goal_eval',
            task_id: 'task-1',
            phase: 'end',
            status: 'superseded',
            goalId: 'goal-1',
            goalRevision: 2,
            updatedAt: '2026-07-09T10:01:00.000Z',
            message: '当前 goal objective 已在评估过程中被用户修改，请按新的 objective 继续推进。'
        });

        expect(taskView.querySelector('.od-goal-eval-start')).toBeNull();
        expect(taskView.querySelectorAll('.od-goal-eval-container')).toHaveLength(1);
        expect(taskView.querySelector('.od-goal-eval-end.od-goal-eval-status-superseded')?.textContent).toContain(
            '已被取代'
        );
        expect(taskView.textContent).not.toContain('正在评估目标达成情况');
        expect(taskView.querySelector('.waiting-usage-placeholder')?.textContent).toContain('正在等待模型响应');
    });

    test('moves a superseded evaluation below a goal edit when the edit message renders late', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _handleGoalEvalProgress: (progress: Record<string, unknown>) => void;
            _renderUserProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = `
            <div id="taskview-chat-history">
                <div class="od-assistant-msg-container">
                    <div id="message-container-assistant-1">
                        <div id="message-content-assistant-1">Previous goal output</div>
                    </div>
                </div>
            </div>
        `;
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        taskView._handleGoalEvalProgress({
            type: 'goal_eval',
            task_id: 'task-1',
            phase: 'start',
            goalId: 'goal-1',
            goalRevision: 1,
            evaluationId: 'eval-1',
            anchorMessageId: 'assistant-1',
            startedAt: '2026-07-09T10:00:00.000Z'
        });
        taskView._handleGoalEvalProgress({
            type: 'goal_eval',
            task_id: 'task-1',
            phase: 'end',
            status: 'superseded',
            goalId: 'goal-1',
            goalRevision: 1,
            evaluationId: 'eval-1',
            anchorMessageId: 'goal-edit-display-1',
            evaluatedAt: '2026-07-09T10:01:00.000Z',
            message: 'The goal changed during evaluation.'
        });

        expect(
            taskView._renderUserProgress(
                {
                    type: 'user',
                    task_status: 'running',
                    message_id: 'goal-edit-display-1',
                    rawText: '/goal Updated goal',
                    metadata: {
                        origin: { source: 'internal', reason: 'goal_edit_display' },
                        execution: { controllerId: 'goal-1', controllerRevision: 2 }
                    },
                    last_part: { type: 'text', rendered: '<p>/goal Updated goal</p>' },
                    last_part_index: 0,
                    isLastPart: true
                },
                historyContainer
            )
        ).toBe(true);

        const children = Array.from(historyContainer.children);
        const editMessage = taskView.querySelector('#user-msg-goal-edit-display-1');
        const evaluation = taskView.querySelector('.od-goal-eval-end.od-goal-eval-status-superseded');
        const placeholder = taskView.querySelector('.waiting-usage-placeholder');
        expect(children.indexOf(editMessage as Element)).toBeLessThan(children.indexOf(evaluation as Element));
        expect(children.indexOf(evaluation as Element)).toBeLessThan(children.indexOf(placeholder as Element));
    });

    test('does not replace an arbitrary active evaluation when fallback identity is ambiguous', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _handleGoalEvalProgress: (progress: Record<string, unknown>) => void;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        taskView._handleGoalEvalProgress({
            type: 'goal_eval',
            task_id: 'task-1',
            phase: 'start',
            status: 'running',
            goalId: 'goal-1',
            goalRevision: 2,
            startedAt: '2026-07-09T10:00:00.000Z'
        });
        taskView._handleGoalEvalProgress({
            type: 'goal_eval',
            task_id: 'task-1',
            phase: 'start',
            status: 'running',
            goalId: 'goal-1',
            goalRevision: 2,
            startedAt: '2026-07-09T10:00:01.000Z'
        });

        taskView._handleGoalEvalProgress({
            type: 'goal_eval',
            task_id: 'task-1',
            phase: 'end',
            status: 'superseded',
            goalId: 'goal-1',
            goalRevision: 2,
            updatedAt: '2026-07-09T10:01:00.000Z'
        });

        expect(taskView.querySelectorAll('.od-goal-eval-start')).toHaveLength(2);
        expect(taskView.querySelectorAll('.od-goal-eval-end.od-goal-eval-status-superseded')).toHaveLength(1);
    });

    test('assistant replace swaps provisional content for the minimal interleaved running stream', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            handleAssistantReplace: (progress: unknown) => void;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = `
            <div id="taskview-chat-history">
                <div class="od-assistant-msg-container">
                    <div id="message-container-assistant-1">
                        <div id="message-content-assistant-1">
                            <div class="markdown-body">old provisional text</div>
                        </div>
                    </div>
                </div>
            </div>
        `;

        taskView.handleAssistantReplace({
            type: 'assistant_replace',
            task_id: 'task-1',
            task_status: 'running',
            message_id: 'assistant-1',
            parts: [
                { type: 'reasoning', rendered: 'hidden reasoning', contentLength: 16 },
                { type: 'text', rendered: 'visible answer' }
            ]
        });

        expect(taskView.textContent).not.toContain('old provisional text');
        expect(taskView.textContent).toContain('visible answer');
        expect(taskView.querySelector('.od-process-segment')).not.toBeNull();
        expect(taskView.querySelector('[data-process-toggle]')?.getAttribute('aria-expanded')).toBe('false');
        expect(taskView.querySelector('[data-running-output-toggle]')).toBeNull();
        expect(taskView.querySelectorAll('.od-running-status')).toHaveLength(0);
        expect(
            taskView
                .querySelector('#message-content-assistant-1 .od-assistant-output-flow')
                ?.lastElementChild?.classList.contains('od-stage-body')
        ).toBe(true);
        expect((taskView as any)._assistantPartsByMessage.get('assistant-1')).toHaveLength(2);
    });

    test('late non-finalized retry replace after the task stopped freezes the DOM and syncs history only', () => {
        // LLM 重试快照（chunk task_status=running）可能晚于 stopped 反馈到达订阅
        // 回调。消息已处于流式渲染态 + 本地任务已终态时，这是乱序滞后的重试残影：
        // 不重建 DOM（error part 不写进气泡，旧实现会把错误段残留到下次 reload），
        // 但内容仍同步到 _historyMessages，导出/复制拿到最新数据
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            task_status: string;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
            handleAssistantReplace: (progress: unknown) => void;
            _historyMessages: Array<Record<string, unknown>>;
        };
        taskView.task_id = 'task-1';
        taskView.task_status = 'running';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        // 流式渲染建立运行态
        taskView._renderAssistantProgress(
            {
                task_status: 'running',
                message_id: 'assistant-1',
                last_part: { type: 'text', text: '流式原始文本', rendered: '<p>流式原始文本</p>' },
                last_part_index: 0
            },
            historyContainer
        );
        taskView.task_status = 'stopped';

        taskView.handleAssistantReplace({
            type: 'assistant_replace',
            task_id: 'task-1',
            task_status: 'running',
            message_id: 'assistant-1',
            parts: [{ type: 'error', rendered: '<p>LLM request failed</p>' }]
        });

        expect(taskView.textContent).toContain('流式原始文本');
        expect(taskView.textContent).not.toContain('LLM request failed');
        expect(taskView._historyMessages).toHaveLength(1);
        expect(taskView._historyMessages[0]).toMatchObject({
            role: 'assistant',
            message_id: 'assistant-1',
            content: [{ type: 'error', rendered: '<p>LLM request failed</p>' }]
        });
    });

    test('finalized replace still renders after the task stopped', () => {
        // 定型快照（finalized=true）不受冻结守卫拦截：终态渲染可以正常重建
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            task_status: string;
            handleAssistantReplace: (progress: unknown) => void;
        };
        taskView.task_id = 'task-1';
        taskView.task_status = 'stopped';
        taskView.innerHTML = `
            <div id="taskview-chat-history">
                <div class="od-assistant-msg-container">
                    <div id="message-container-assistant-1">
                        <div id="message-content-assistant-1">
                            <div class="markdown-body">old provisional text</div>
                        </div>
                    </div>
                </div>
            </div>
        `;

        taskView.handleAssistantReplace({
            type: 'assistant_replace',
            task_id: 'task-1',
            task_status: 'stopped',
            finalized: true,
            message_id: 'assistant-1',
            parts: [{ type: 'text', rendered: '<p>最终答案</p>' }]
        });

        expect(taskView.textContent).not.toContain('old provisional text');
        expect(taskView.textContent).toContain('最终答案');
    });

    test('streaming text keeps completed blocks and their controls while updating the tail', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-streaming-text';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const history = taskView.querySelector('#taskview-chat-history') as HTMLElement;
        const update = (rendered: string) =>
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'streaming-text',
                    last_part_index: 0,
                    // 真实链路中运行中的增量快照始终携带 streaming 标志（tasks.ts sendSubscriptionFeedback）
                    streaming: true,
                    last_part: { type: 'text', rendered }
                },
                history
            );
        const prefix = '<h2>Completed section</h2><div class="code-block-wrapper"><pre>const n = 1;</pre></div>';
        update(prefix + '<p>Partial</p>');
        const heading = taskView.querySelector('h2');
        const block = taskView.querySelector('.code-block-wrapper')!;
        const button = document.createElement('button');
        const copy = jest.fn();
        button.addEventListener('click', copy);
        block.appendChild(button);

        update(prefix + '<p>Partial answer</p>');
        expect(taskView.querySelector('h2')).toBe(heading);
        expect(taskView.querySelector('.code-block-wrapper')).toBe(block);
        expect(taskView.contains(button)).toBe(true);
        button.click();
        expect(copy).toHaveBeenCalledTimes(1);
        expect(taskView.querySelector('.markdown-body')?.textContent).toContain('Partial answer');
        expect(taskView.querySelectorAll('.stream-cursor')).toHaveLength(1);
    });

    test('assistant progress without an explicit part index renders safely', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-missing-index',
                    last_part: { type: 'text', rendered: 'safe output' }
                },
                historyContainer
            )
        ).toBe(true);

        expect(taskView.querySelector('#message-content-assistant-missing-index .od-running-status')).toBeNull();
        expect(taskView.querySelector('#message-content-assistant-missing-index')?.textContent).toContain(
            'safe output'
        );
    });

    test('shows estimated usage during streaming and corrects it when real usage arrives', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = `
            <div id="taskview-chat-history">
                <div class="od-assistant-msg-container">
                    <div id="message-container-assistant-1">
                        <div id="message-content-assistant-1">
                            <div class="markdown-body">previous answer</div>
                        </div>
                        <span class="message-usage" data-prompt-tokens="12" data-completion-tokens="34" data-total-tokens="46" data-streaming="false">
                            <span class="usage-spinner" style="display:none;"></span>
                            <span class="usage-text">已输出 34 词, 总计 46 词</span>
                        </span>
                    </div>
                </div>
            </div>
        `;
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-2',
                    last_part: { type: 'text', rendered: 'new output', text: 'new output' },
                    last_part_index: 0,
                    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
                },
                historyContainer
            )
        ).toBe(true);

        expect(taskView.querySelector('#message-content-assistant-2 .od-running-status')).toBeNull();
        expect(taskView.querySelector('#message-content-assistant-2')?.textContent).toContain('new output');
        // 新消息流式期间立即出现按 chars/4 估算的胶囊（'new output' 11 chars → 3 词），
        // 同时按「仅保留最新一条胶囊」的既有规则移除旧消息上的 usage
        expect(taskView.querySelector('#message-container-assistant-1 .message-usage')).toBeNull();
        expect(taskView.querySelector('#message-container-assistant-2 .usage-text')?.textContent?.trim()).toBe(
            '已输出 3 词, 总计 3 词'
        );

        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'stopped',
                    message_id: 'assistant-2',
                    last_part: { type: 'text', rendered: 'new output done', text: 'new output done' },
                    last_part_index: 0,
                    usage: { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 }
                },
                historyContainer
            )
        ).toBe(true);

        // 真实 usage 到达后校正，旧消息上的胶囊随之移除
        expect(taskView.querySelectorAll('.message-usage')).toHaveLength(1);
        expect(taskView.querySelector('#message-container-assistant-1 .message-usage')).toBeNull();
        expect(taskView.querySelector('#message-container-assistant-2 .usage-text')?.textContent?.trim()).toBe(
            '已输出 5 词, 总计 16 词'
        );
    });

    test('keeps the context ratio meaningful while streaming before the first real usage arrives', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _modelContextSize: number;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView._modelContextSize = 100000;
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        // 上一条消息的真实 usage 先落为基线（任务内最近一次请求的输入+输出）
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'stopped',
                    message_id: 'assistant-1',
                    last_part: { type: 'text', rendered: 'previous answer', text: 'previous answer' },
                    last_part_index: 0,
                    usage: { prompt_tokens: 11800, completion_tokens: 120, total_tokens: 11920 }
                },
                historyContainer
            )
        ).toBe(true);

        // 新回合流式期间真实 usage 尚未到达：忽略输入侧基线会让「总计」只剩
        // 本消息输出字数，上下文占比从 11.9% 跌回 0.0%
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-2',
                    last_part: { type: 'text', text: 'a'.repeat(400) },
                    last_part_index: 0
                },
                historyContainer
            )
        ).toBe(true);

        expect(taskView.querySelector('#message-container-assistant-2 .usage-text')?.textContent?.trim()).toBe(
            '已输出 100 词, 总计 12020 词, 上下文占比 12.0%'
        );

        // 真实 usage 到达后校正为真实值
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-2',
                    last_part: { type: 'text', text: 'a'.repeat(400) },
                    last_part_index: 0,
                    usage: { prompt_tokens: 12000, completion_tokens: 130, total_tokens: 12130 }
                },
                historyContainer
            )
        ).toBe(true);

        expect(taskView.querySelector('#message-container-assistant-2 .usage-text')?.textContent?.trim()).toBe(
            '已输出 130 词, 总计 12130 词, 上下文占比 12.1%'
        );
    });

    test('falls back to the output-only estimate when the task has no prior usage', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _modelContextSize: number;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView._modelContextSize = 100000;
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-1',
                    last_part: { type: 'text', text: 'a'.repeat(400) },
                    last_part_index: 0
                },
                historyContainer
            )
        ).toBe(true);

        expect(taskView.querySelector('#message-container-assistant-1 .usage-text')?.textContent?.trim()).toBe(
            '已输出 100 词, 总计 100 词, 上下文占比 0.1%'
        );
    });

    test('renders estimated usage with a rolling-window decode speed that survives part switches and stalls', async () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
            _speedPartState: { key: string; partTokens: number; baseMessageTokens: number } | null;
            _speedMessageState: {
                messageId: string;
                messageTokens: number;
                messageUsage: { p: number; c: number; t: number } | null;
            } | null;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        // 无 usage 时：「已输出/总计」立即按消息 chars/4 估算显示；窗口跨度 < 500ms 时不显示速度
        const baseTime = Date.now();
        const dateNow = jest.spyOn(Date, 'now');
        let now = baseTime;
        dateNow.mockImplementation(() => now);

        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-speed',
                    last_part: { type: 'text', text: 'a'.repeat(40) },
                    last_part_index: 0
                },
                historyContainer
            )
        ).toBe(true);
        expect(taskView.querySelector('#message-container-assistant-speed .usage-text')?.textContent?.trim()).toBe(
            '已输出 10 词, 总计 10 词'
        );

        now = baseTime + 1000;
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-speed',
                    last_part: { type: 'text', text: 'a'.repeat(400) },
                    last_part_index: 0
                },
                historyContainer
            )
        ).toBe(true);
        // 滑动窗口速度：序列 10 → 100，跨度 1s → (100-10)/1 = 90 token/s（加权估算口径带 ≈）
        expect(taskView.querySelector('#message-container-assistant-speed .usage-text')?.textContent?.trim()).toBe(
            '已输出 100 词 (≈90 词/秒), 总计 100 词'
        );

        // 工具 part 插入：不产生样本，胶囊上已显示的内容保持原状
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-speed',
                    last_part: { type: 'tool_call', rendered: '<div>tool</div>' },
                    last_part_index: 1
                },
                historyContainer
            )
        ).toBe(true);
        expect(taskView._speedPartState).toBeNull();
        expect(taskView._speedMessageState?.messageTokens).toBe(100);
        expect(taskView.querySelector('#message-container-assistant-speed .usage-text')?.textContent?.trim()).toBe(
            '已输出 100 词 (≈90 词/秒), 总计 100 词'
        );

        // 下一个生成 part：与 part 锚点解耦，样本连续，速度立即反映含新 part 的最新窗口
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-speed',
                    last_part: { type: 'text', text: 'b'.repeat(200) },
                    last_part_index: 2
                },
                historyContainer
            )
        ).toBe(true);
        expect(taskView._speedPartState?.key).toBe('assistant-speed:2:text');
        // messageChars = 400 + 200 = 600 → 序列 150；窗口 10 → 150 / 1s = 140 token/s
        expect(taskView.querySelector('#message-container-assistant-speed .usage-text')?.textContent?.trim()).toBe(
            '已输出 150 词 (≈140 词/秒), 总计 150 词'
        );

        // usage 到达后校正为真实值；校准偏移使 token 序列平滑切换（est 150 → usage 90 + offset 60），
        // 速度继续按窗口增量计算：(150-10)/2s = 70 token/s（窗口含早期估算样本仍带 ≈）
        now = baseTime + 2000;
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-speed',
                    last_part: { type: 'text', text: 'b'.repeat(200) },
                    last_part_index: 2,
                    usage: { prompt_tokens: 10, completion_tokens: 90, total_tokens: 100 }
                },
                historyContainer
            )
        ).toBe(true);
        const usageEl = taskView.querySelector('#message-container-assistant-speed .usage-text');
        expect(usageEl?.textContent?.trim()).toBe('已输出 90 词 (≈70 词/秒), 总计 100 词');
        expect(usageEl?.closest('.message-usage')?.getAttribute('data-speed-value')).toBe('70');

        // 长停顿（间隔 > 窗口 GAP）后恢复输出：速度窗口从断点重算（GAP 重置），
        // 重算首帧跨度不足无新速度——过渡期保留最近速度，词数按 usage 基线 + 加权增量继续估算
        now = baseTime + 6000;
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-speed',
                    last_part: { type: 'text', text: 'b'.repeat(200) },
                    last_part_index: 2,
                    usage: { prompt_tokens: 10, completion_tokens: 90, total_tokens: 100 }
                },
                historyContainer
            )
        ).toBe(true);
        expect(taskView.querySelector('#message-container-assistant-speed .usage-text')?.textContent?.trim()).toBe(
            '已输出 90 词 (≈70 词/秒), 总计 100 词'
        );

        now = baseTime + 7000;
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-speed',
                    last_part: { type: 'text', text: 'b'.repeat(400) },
                    last_part_index: 2
                },
                historyContainer
            )
        ).toBe(true);
        // 窗口重置后从断点起算：序列 150 → 200 / 1s = 50 token/s；delta = (800-600)/4 = 50
        expect(taskView.querySelector('#message-container-assistant-speed .usage-text')?.textContent?.trim()).toBe(
            '已输出 140 词 (≈50 词/秒), 总计 150 词'
        );

        dateNow.mockRestore();
    });

    test('keeps the decode speed alive when last_part_index flickers on the same growing part', async () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        const baseTime = Date.now();
        const dateNow = jest.spyOn(Date, 'now');
        let now = baseTime;
        dateNow.mockImplementation(() => now);

        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-flicker',
                    last_part: { type: 'text', text: 'a'.repeat(40) },
                    last_part_index: 3
                },
                historyContainer
            )
        ).toBe(true);

        // 同一 part 快照在 last_part_index 缺失（回退 0）时重复锚定：不应重建 token 基线、
        // 不应重置测速，速度按窗口继续产出
        now = baseTime + 1000;
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-flicker',
                    last_part: { type: 'text', text: 'a'.repeat(400) }
                },
                historyContainer
            )
        ).toBe(true);
        expect(taskView.querySelector('#message-container-assistant-flicker .usage-text')?.textContent?.trim()).toBe(
            '已输出 100 词 (≈90 词/秒), 总计 100 词'
        );
        expect(taskView._speedMessageState?.messageTokens).toBe(100);

        dateNow.mockRestore();
    });

    test('estimates CJK text with weighted tokens and keeps incremental counting consistent', async () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        const baseTime = Date.now();
        const dateNow = jest.spyOn(Date, 'now');
        let now = baseTime;
        dateNow.mockImplementation(() => now);

        // 首帧：40 个汉字 + 40 个 ASCII → 40*0.7 + 40*0.25 = 38 token
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-cjk',
                    last_part: { type: 'text', text: `${'中'.repeat(40)}${'a'.repeat(40)}` },
                    last_part_index: 0
                },
                historyContainer
            )
        ).toBe(true);
        expect(taskView.querySelector('#message-container-assistant-cjk .usage-text')?.textContent?.trim()).toBe(
            '已输出 38 词, 总计 38 词'
        );

        // 增长帧（前缀追加）：累计 100 个汉字 + 400 个 ASCII → 70 + 100 = 170 token
        now = baseTime + 1000;
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-cjk',
                    last_part: {
                        type: 'text',
                        text: `${'中'.repeat(40)}${'a'.repeat(40)}${'中'.repeat(60)}${'a'.repeat(360)}`
                    },
                    last_part_index: 0
                },
                historyContainer
            )
        ).toBe(true);
        // 窗口速度：(170-38)/1s = 132 token/s（估算口径带 ≈）
        expect(taskView.querySelector('#message-container-assistant-cjk .usage-text')?.textContent?.trim()).toBe(
            '已输出 170 词 (≈132 词/秒), 总计 170 词'
        );

        // 增量扫描结果与一次性全量加权口径完全一致
        const taskViewClass = taskView.constructor as unknown as {
            estimateTextTokensWeighted: (text: string) => number;
        };
        expect(Math.round(taskView._speedMessageState?.messageTokens ?? 0)).toBe(
            taskViewClass.estimateTextTokensWeighted(
                `${'中'.repeat(40)}${'a'.repeat(40)}${'中'.repeat(60)}${'a'.repeat(360)}`
            )
        );

        dateNow.mockRestore();
    });

    test('excludes time-to-first-token from the decode speed window', async () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        const baseTime = Date.now();
        const dateNow = jest.spyOn(Date, 'now');
        let now = baseTime;
        dateNow.mockImplementation(() => now);

        // 首帧空占位快照（part 已创建但还没有任何输出）：不应成为测速窗口基线
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-ttft',
                    last_part: { type: 'reasoning', content: '' },
                    last_part_index: 0
                },
                historyContainer
            )
        ).toBe(true);

        // TTFT 期间无 progress；t=1000 才出现首个非空输出（132 ASCII = 33 token，模拟 decode 0.2s 后开始）
        now = baseTime + 1000;
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-ttft',
                    last_part: { type: 'reasoning', content: 'a'.repeat(132) },
                    last_part_index: 0
                },
                historyContainer
            )
        ).toBe(true);

        // t=2000：累计 800 ASCII = 200 token；真实 decode 速率 (200-33)/1s = 167 token/s，
        // 若空样本成为基线则会得到 200/2s = 100 token/s（把首 token 等待摊进了速度）
        now = baseTime + 2000;
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-ttft',
                    last_part: { type: 'reasoning', content: 'a'.repeat(800) },
                    last_part_index: 0
                },
                historyContainer
            )
        ).toBe(true);
        expect(taskView.querySelector('#message-container-assistant-ttft .usage-text')?.textContent?.trim()).toBe(
            '已输出 200 词 (≈167 词/秒), 总计 200 词'
        );

        dateNow.mockRestore();
    });

    test('reasoning streaming shows the usage capsule with estimated words and speed', async () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        const baseTime = Date.now();
        const dateNow = jest.spyOn(Date, 'now');
        let now = baseTime;
        dateNow.mockImplementation(() => now);

        // 深度思考首帧：40 个汉字 → 40*0.7 = 28 token，窗口不足 500ms 暂无速度但胶囊可见
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-reasoning',
                    last_part: { type: 'reasoning', content: '思'.repeat(40) },
                    last_part_index: 0
                },
                historyContainer
            )
        ).toBe(true);
        expect(taskView.querySelector('#message-container-assistant-reasoning .usage-text')?.textContent?.trim()).toBe(
            '已输出 28 词, 总计 28 词'
        );

        // 思考持续输出：速度出现（(140-28)/1s = 112 词/秒）
        now = baseTime + 1000;
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-reasoning',
                    last_part: { type: 'reasoning', content: '思'.repeat(200) },
                    last_part_index: 0
                },
                historyContainer
            )
        ).toBe(true);
        expect(taskView.querySelector('#message-container-assistant-reasoning .usage-text')?.textContent?.trim()).toBe(
            '已输出 140 词 (≈112 词/秒), 总计 140 词'
        );

        dateNow.mockRestore();
    });

    test('capsule creation path with context baseline shows decode speed on later frames', async () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _contextUsageBaseline: { p: number; t: number } | null;
            _modelContextSize: number;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;
        // 已有上下文基线的会话中段回合：流式首帧 usageEl 为 null，走胶囊创建分支
        taskView._contextUsageBaseline = { p: 230000, t: 237000 };
        taskView._modelContextSize = 1000000;

        const baseTime = Date.now();
        const dateNow = jest.spyOn(Date, 'now');
        let now = baseTime;
        dateNow.mockImplementation(() => now);

        // 首帧：40 个汉字 → 28 token，胶囊创建，无基线外速度（窗口不足 500ms 正常）
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-baseline',
                    last_part: { type: 'reasoning', content: '思'.repeat(40) },
                    last_part_index: 0
                },
                historyContainer
            )
        ).toBe(true);
        expect(taskView.querySelector('#message-container-assistant-baseline .usage-text')?.textContent?.trim()).toBe(
            '已输出 28 词, 总计 237028 词, 上下文占比 23.7%'
        );

        // 1 秒后帧：速度出现（(140-28)/1s = 112 词/秒），总计随输出推进
        now = baseTime + 1000;
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-baseline',
                    last_part: { type: 'reasoning', content: '思'.repeat(200) },
                    last_part_index: 0
                },
                historyContainer
            )
        ).toBe(true);
        expect(taskView.querySelector('#message-container-assistant-baseline .usage-text')?.textContent?.trim()).toBe(
            '已输出 140 词 (≈112 词/秒), 总计 237140 词, 上下文占比 23.7%'
        );

        // 流式中 DOM 重建（reload / 视图切回）：胶囊消失但测速样本保留。
        // 下一帧带着新鲜速度走进「胶囊创建」分支，此前该分支引用了只在
        // if (usageEl) 分支声明的 nowMs，必然抛 ReferenceError 导致胶囊
        // 永远建不出来且每帧渲染中断
        taskView.querySelector('#message-container-assistant-baseline .message-usage')?.remove();
        now = baseTime + 1500;
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-baseline',
                    last_part: { type: 'reasoning', content: '思'.repeat(300) },
                    last_part_index: 0
                },
                historyContainer
            )
        ).toBe(true);
        // 滑动窗口回溯到首帧（间隔均在阈值内）：(210-28)/1.5s = 121 词/秒
        expect(taskView.querySelector('#message-container-assistant-baseline .usage-text')?.textContent?.trim()).toBe(
            '已输出 210 词 (≈121 词/秒), 总计 237210 词, 上下文占比 23.7%'
        );

        dateNow.mockRestore();
    });

    test('reasoning streaming from real DTO shape keeps speed and word count alive with text-only usage', async () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _modelContextSize: number;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        taskView._modelContextSize = 1000000;
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        const baseTime = Date.now();
        const dateNow = jest.spyOn(Date, 'now');
        let now = baseTime;
        dateNow.mockImplementation(() => now);

        // 真实流式 DTO：serializeStreamingAssistantPart 删除 rendered，思考文本在 text 字段
        //（ReasoningMessagePart.toRenderJSON 不含 content）；GLM 系 usage 的 completion_tokens
        // 只统计可见文本、不含 reasoning，且流中每帧携带
        const glmUsage = { prompt_tokens: 102995, completion_tokens: 30, total_tokens: 103025 };

        // 首帧：40 个汉字思考 → 加权 28 token；usage 检查点 completion=30（仅 text 口径）
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    streaming: true,
                    message_id: 'assistant-glm',
                    last_part_index: 0,
                    last_part: { type: 'reasoning', contentLength: 40, elapsedSeconds: 0, text: '思'.repeat(40) },
                    usage: { ...glmUsage }
                },
                historyContainer
            )
        ).toBe(true);

        // 1 秒后：思考增长到 200 字（140 token），usage 数值不变（completion 仍只含 text=30）
        now = baseTime + 1000;
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    streaming: true,
                    message_id: 'assistant-glm',
                    last_part_index: 0,
                    last_part: { type: 'reasoning', contentLength: 200, elapsedSeconds: 1, text: '思'.repeat(200) },
                    usage: { ...glmUsage }
                },
                historyContainer
            )
        ).toBe(true);

        // 速度来自估算序列增量：(140-28)/1s = 112 词/秒（≈ 估算口径）；
        // 词数 = usage 检查点 30 + 思考增量 112 = 142（而非冻结在 30）
        expect(taskView.querySelector('#message-container-assistant-glm .usage-text')?.textContent?.trim()).toBe(
            '已输出 142 词 (≈112 词/秒), 总计 103137 词, 上下文占比 10.3%'
        );

        dateNow.mockRestore();
    });

    test('finished turn keeps the last decode speed after the final assistant replace', async () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
            handleAssistantReplace: (progress: Record<string, unknown>) => void;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        const baseTime = Date.now();
        const dateNow = jest.spyOn(Date, 'now');
        let now = baseTime;
        dateNow.mockImplementation(() => now);

        // 流式阶段：text part 产生速度 90 词/秒（序列 10 → 100 / 1s）
        taskView._renderAssistantProgress(
            {
                task_status: 'running',
                message_id: 'assistant-final',
                last_part: { type: 'text', text: 'a'.repeat(40) },
                last_part_index: 0
            },
            historyContainer
        );
        now = baseTime + 1000;
        taskView._renderAssistantProgress(
            {
                task_status: 'running',
                message_id: 'assistant-final',
                last_part: { type: 'text', text: 'a'.repeat(400) },
                last_part_index: 0
            },
            historyContainer
        );

        // 回合结束：assistant_replace 终态快照重建胶囊，速度必须保留
        taskView.handleAssistantReplace({
            task_status: 'completed',
            message_id: 'assistant-final',
            parts: [{ type: 'text', text: 'a'.repeat(400), rendered: '<p>answer</p>' }],
            usage: { prompt_tokens: 10, completion_tokens: 100, total_tokens: 110 }
        });
        const capsule = taskView.querySelector('#message-container-assistant-final .usage-text');
        expect(capsule?.textContent?.trim()).toBe('已输出 100 词 (≈90 词/秒), 总计 110 词');

        dateNow.mockRestore();
    });

    test('waiting placeholder shows a context capsule before the first token arrives', async () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _contextUsageBaseline: { p: number; t: number } | null;
            _modelContextSize: number;
            _showWaitingAssistantPlaceholder: (options?: { force?: boolean }) => void;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        taskView._contextUsageBaseline = { p: 100, t: 500 };
        taskView._modelContextSize = 10000;

        taskView._showWaitingAssistantPlaceholder({ force: true });

        const capsule = taskView.querySelector('.waiting-usage-placeholder .message-usage');
        expect(capsule).not.toBeNull();
        expect(capsule?.querySelector('.usage-text')?.textContent?.trim()).toBe(
            '已输出 0 词, 总计 500 词, 上下文占比 5.0%'
        );
        expect(capsule?.getAttribute('data-streaming')).toBe('true');

        // 无基线（任务首轮）：没有总计/占比可显示，但保留「已输出 0 词」胶囊让统计持续在位
        const taskView2 = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _contextUsageBaseline: { p: number; t: number } | null;
            _modelContextSize: number;
            _showWaitingAssistantPlaceholder: (options?: { force?: boolean }) => void;
        };
        taskView2.task_id = 'task-2';
        taskView2.innerHTML = '<div id="taskview-chat-history"></div>';
        taskView2._contextUsageBaseline = null;
        taskView2._modelContextSize = 10000;
        taskView2._showWaitingAssistantPlaceholder({ force: true });
        const firstTurnCapsule = taskView2.querySelector('.waiting-usage-placeholder .message-usage');
        expect(firstTurnCapsule).not.toBeNull();
        expect(firstTurnCapsule?.querySelector('.usage-text')?.textContent?.trim()).toBe('已输出 0 词');
        expect(firstTurnCapsule?.getAttribute('data-streaming')).toBe('true');
    });

    test('showing the waiting placeholder removes the stale capsule on previous messages', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _contextUsageBaseline: { p: number; t: number } | null;
            _modelContextSize: number;
            _showWaitingAssistantPlaceholder: (options?: { force?: boolean }) => void;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = `
            <div id="taskview-chat-history">
                <div class="od-assistant-msg-container" id="message-container-assistant-prev">
                    <span class="message-usage" data-streaming="false">
                        <span class="usage-spinner" style="display:none;"></span>
                        <span class="usage-text">已输出 100 词, 总计 500 词</span>
                    </span>
                </div>
            </div>
        `;
        taskView._contextUsageBaseline = { p: 100, t: 500 };
        taskView._modelContextSize = 10000;

        // 追加对话：submitMessage 先显示占位胶囊，用户消息 progress 到达前的
        // 窗口内上一回合的旧胶囊仍挂在消息上，必须立即移除避免双胶囊并存
        taskView._showWaitingAssistantPlaceholder({ force: true });

        expect(taskView.querySelector('#message-container-assistant-prev .message-usage')).toBeNull();
        expect(taskView.querySelectorAll('.message-usage')).toHaveLength(1);
        expect(taskView.querySelector('.waiting-usage-placeholder .message-usage')).not.toBeNull();
    });

    test('decode speed keeps updating across a tool roundtrip with per-request usage', async () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        const baseTime = Date.now();
        const dateNow = jest.spyOn(Date, 'now');
        let now = baseTime;
        dateNow.mockImplementation(() => now);

        const send = (part: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
            taskView._renderAssistantProgress(
                {
                    type: 'assistant',
                    task_status: 'running',
                    message_id: 'assistant-loop',
                    last_part_index: extra.last_part_index ?? 0,
                    streaming: true,
                    ...extra,
                    last_part: part
                },
                historyContainer
            );
        };
        const speedAt = () =>
            taskView
                .querySelector('#message-container-assistant-loop .message-usage')
                ?.getAttribute('data-speed-value') ?? '';

        // 思考 1：reasoning 流式（中文，0.7 token/字）
        send({ type: 'reasoning', content: '思'.repeat(20) });
        now = baseTime + 500;
        send({ type: 'reasoning', content: '思'.repeat(60) });
        // 正文 text + 请求 1 结束带 usage（completion 为请求级输出）
        now = baseTime + 1000;
        send(
            { type: 'text', text: 'a'.repeat(40), rendered: '<p>a</p>' },
            { usage: { prompt_tokens: 1000, completion_tokens: 52, total_tokens: 1052 } }
        );
        // 工具调用（1.8 秒执行期，无生成样本）
        now = baseTime + 1200;
        send({ type: 'tool_call', rendered: '<div>tool</div>' }, { last_part_index: 2 });
        now = baseTime + 3000;
        // 思考 2：新一轮请求，usage 的 completion 从请求 2 的输出重新计
        send({ type: 'reasoning', content: '考'.repeat(20) }, { last_part_index: 3 });
        now = baseTime + 3500;
        send(
            { type: 'reasoning', content: '考'.repeat(60) },
            { last_part_index: 3, usage: { prompt_tokens: 1100, completion_tokens: 30, total_tokens: 1130 } }
        );
        now = baseTime + 4000;
        send({ type: 'reasoning', content: '考'.repeat(100) }, { last_part_index: 3 });

        // 思考 2 期间胶囊速度必须持续产出
        expect(speedAt()).not.toBe('');

        // 清理渲染管线可能注册的面板动画定时器，避免 jest 因残留句柄不退出
        const layout = (taskView as unknown as { _workspaceFocusLayout?: { _transitionTimer?: unknown } })
            ._workspaceFocusLayout;
        if (layout?._transitionTimer) {
            clearTimeout(layout._transitionTimer as ReturnType<typeof setTimeout>);
            layout._transitionTimer = null;
        }

        dateNow.mockRestore();
    });

    test('keeps the word count growing when the provider streams a stale per-frame usage', async () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        const baseTime = Date.now();
        const dateNow = jest.spyOn(Date, 'now');
        let now = baseTime;
        dateNow.mockImplementation(() => now);

        // volcengine 系 provider 行为：流式期间每帧都携带 usage，且值是上一请求的遗留
        // completion（58），本帧真实输出只能靠 chars 加权估算。词数必须随输出增长，
        // 不能冻结在 usage 遗留值上。
        const sendFrame = (chars: number) => {
            now += 200;
            return taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-stale-usage',
                    last_part: { type: 'text', text: 'a'.repeat(chars), rendered: `<p>${'a'.repeat(chars)}</p>` },
                    last_part_index: 1,
                    streaming: true,
                    usage: { prompt_tokens: 200000, completion_tokens: 58, total_tokens: 200058 }
                },
                historyContainer
            );
        };

        expect(sendFrame(400)).toBe(true);
        // usage 首达（c=58）：检查点基线 = 当前 messageTokens(100)；
        // 之后 c 不变时基线不推进，delta = 增量部分，词数 = 58 + delta
        now += 1000;
        expect(sendFrame(1200)).toBe(true);
        const textAt = () =>
            taskView.querySelector('#message-container-assistant-stale-usage .usage-text')?.textContent?.trim();
        // 窗口含全部样本：500-100 / 2.4s = 167（增量全部为加权估算 → ≈）
        const first = textAt();
        // 1200 chars → 300 tokens；检查点基线 100 → delta = 200 → 词数 = 258
        expect(first).toBe('已输出 258 词 (≈167 词/秒), 总计 200258 词');

        // 继续输出而 usage 仍不变：词数继续增长
        now += 1000;
        expect(sendFrame(2000)).toBe(true);
        expect(textAt()).toBe('已输出 458 词 (≈167 词/秒), 总计 200458 词');

        // usage 推进（新检查点 c=700）：词数直接采用新值，序列校准保持速度连续
        now += 1000;
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-stale-usage',
                    last_part: { type: 'text', text: 'a'.repeat(2400), rendered: '<p>x</p>' },
                    last_part_index: 1,
                    streaming: true,
                    usage: { prompt_tokens: 200000, completion_tokens: 700, total_tokens: 200700 }
                },
                historyContainer
            )
        ).toBe(true);
        expect(textAt()?.startsWith('已输出 700 词')).toBe(true);
        expect(textAt()).toContain('词/秒');

        dateNow.mockRestore();
    });

    test('prompt-checkpoint usage with zero completion does not zero out the word count on replace', async () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _contextUsageBaseline: { p: number; t: number } | null;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
            handleAssistantReplace: (progress: Record<string, unknown>) => void;
        };
        taskView.task_id = 'task-1';
        taskView._contextUsageBaseline = { p: 200000, t: 276904 };
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        const baseTime = Date.now();
        const dateNow = jest.spyOn(Date, 'now');
        let now = baseTime;
        dateNow.mockImplementation(() => now);

        // 请求开始的 prompt 检查点：completion=0、total=prompt（provider 报告输入已计、输出未产出）
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-prompt-ck',
                    last_part: { type: 'text', text: '', rendered: '' },
                    last_part_index: 0,
                    usage: { prompt_tokens: 276904, completion_tokens: 0, total_tokens: 276904 }
                },
                historyContainer
            )
        ).toBe(true);

        // 深度思考流式输出（reasoning part，145"词"= 580 中文字符 × 0.7 ≈ 406 → 显示按 round）
        now = baseTime + 500;
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-prompt-ck',
                    last_part: { type: 'reasoning', content: '思'.repeat(200) },
                    last_part_index: 0
                },
                historyContainer
            )
        ).toBe(true);
        now = baseTime + 1000;
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-prompt-ck',
                    last_part: { type: 'reasoning', content: '思'.repeat(580) },
                    last_part_index: 0
                },
                historyContainer
            )
        ).toBe(true);
        // 思考期间词数 = usage.c(0) + delta(580*0.7=406) = 406
        expect(
            taskView.querySelector('#message-container-assistant-prompt-ck .usage-text')?.textContent?.trim()
        ).toContain('已输出 406 词');

        // 工具调用触发 assistant_replace：胶囊重建时词数不得被 completion=0 的检查点清零
        taskView.handleAssistantReplace({
            task_status: 'running',
            message_id: 'assistant-prompt-ck',
            parts: [
                { type: 'reasoning', content: '思'.repeat(580), rendered: '<div>think</div>' },
                { type: 'tool_call', rendered: '<div>tool</div>' }
            ],
            usage: { prompt_tokens: 276904, completion_tokens: 0, total_tokens: 276904 }
        });
        const capsuleText = taskView
            .querySelector('#message-container-assistant-prompt-ck .usage-text')
            ?.textContent?.trim();
        expect(capsuleText).toContain('已输出 406 词');
        // total = 检查点 usage.t(276904) + 思考增量(406)，随输出动态推进
        expect(capsuleText).toContain('总计 277310 词');

        dateNow.mockRestore();
    });

    test('context usage baseline ignores stale regressions but reload resets it for a new task', async () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _contextUsageBaseline: { p: number; t: number } | null;
            _rememberContextUsage: (usage: Record<string, number>) => void;
            reload: () => Promise<void>;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        taskView._rememberContextUsage({ prompt_tokens: 1000, total_tokens: 2000 });
        expect(taskView._contextUsageBaseline).toEqual({ p: 1000, t: 2000 });

        // provider 流中的遗留小值 usage 不得把基线拖小
        taskView._rememberContextUsage({ prompt_tokens: 900, total_tokens: 1500 });
        expect(taskView._contextUsageBaseline).toEqual({ p: 1000, t: 2000 });

        // 真实推进仍然生效
        taskView._rememberContextUsage({ prompt_tokens: 1200, total_tokens: 3000 });
        expect(taskView._contextUsageBaseline).toEqual({ p: 1200, t: 3000 });

        // reload 重置基线（随后由新任务历史 usage 恢复），避免跨任务单调门误挡
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                chat_context: { messages: [] }
            })),
            getModelContextSize: jest.fn(async () => 0)
        };
        await taskView.reload();
        expect(taskView._contextUsageBaseline).toBeNull();
        expect(taskView._speedMessageState).toBeNull();
        expect(taskView._speedPartState).toBeNull();
    });

    test('a new user turn clears stale usage capsules and force-shows the waiting placeholder', async () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            task_status: string;
            _renderUserProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.task_status = 'running';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        // 上一回合的 assistant 消息带胶囊（残留场景）
        historyContainer.insertAdjacentHTML(
            'beforeend',
            `<div class="od-assistant-msg-container" id="message-container-assistant-old"><span class="message-usage"><span class="usage-text">已输出 99 词, 总计 999 词</span></span></div>`
        );
        expect(historyContainer.querySelectorAll('.message-usage')).toHaveLength(1);

        // 新用户消息上屏（新回合开始）
        taskView._renderUserProgress(
            {
                task_status: 'running',
                message_id: 'user-new-turn',
                last_part: { type: 'text', rendered: '<p>新问题</p>' },
                last_part_index: 0,
                isLastPart: true
            },
            historyContainer
        );

        // 旧胶囊被清掉，等待占位（含胶囊）立即接管
        expect(historyContainer.querySelector('#message-container-assistant-old .message-usage')).toBeNull();
        expect(historyContainer.querySelector('.waiting-usage-placeholder')).not.toBeNull();
        expect(historyContainer.querySelectorAll('.waiting-usage-placeholder .message-usage')).toHaveLength(1);
    });

    test('a tool-call first frame still creates the capsule from the context baseline', async () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _contextUsageBaseline: { p: number; t: number } | null;
            _modelContextSize: number;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView._contextUsageBaseline = { p: 3000, t: 4000 };
        taskView._modelContextSize = 10000;
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        // 模型跳过文本直接调用工具：首帧即 tool_call（无任何生成 part）
        expect(
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-tool-first',
                    last_part: { type: 'tool_call', rendered: '<div>tool</div>' },
                    last_part_index: 0
                },
                historyContainer
            )
        ).toBe(true);

        // 胶囊以 baseline 建立，词数为 0、总计可见、spinner 转动
        const capsule = taskView.querySelector('#message-container-assistant-tool-first .message-usage');
        expect(capsule).not.toBeNull();
        expect(capsule?.querySelector('.usage-text')?.textContent?.trim()).toBe(
            '已输出 0 词, 总计 4000 词, 上下文占比 40.0%'
        );
        expect(capsule?.getAttribute('data-streaming')).toBe('true');
    });

    test('keeps the last speed visible while a tool runs and restores fresh decoding when it resumes', async () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        const baseTime = Date.now();
        const dateNow = jest.spyOn(Date, 'now');
        let now = baseTime;
        dateNow.mockImplementation(() => now);
        const capsuleText = () =>
            taskView.querySelector('#message-container-assistant-stale-speed .usage-text')?.textContent?.trim();

        // 生成帧：测得速度 90（全部增量来自加权估算 → ≈ 标记）
        taskView._renderAssistantProgress(
            {
                task_status: 'running',
                message_id: 'assistant-stale-speed',
                last_part: { type: 'text', text: 'a'.repeat(40) },
                last_part_index: 0
            },
            historyContainer
        );
        now = baseTime + 1000;
        taskView._renderAssistantProgress(
            {
                task_status: 'running',
                message_id: 'assistant-stale-speed',
                last_part: { type: 'text', text: 'a'.repeat(400) },
                last_part_index: 0
            },
            historyContainer
        );
        expect(capsuleText()).toBe('已输出 100 词 (≈90 词/秒), 总计 100 词');

        // 进入工具：300ms 内速度保持（part 间隙不闪烁）
        now = baseTime + 1300;
        taskView._renderAssistantProgress(
            {
                task_status: 'running',
                message_id: 'assistant-stale-speed',
                last_part: { type: 'tool_call', rendered: '<div>tool</div>' },
                last_part_index: 1
            },
            historyContainer
        );
        expect(capsuleText()).toBe('已输出 100 词 (≈90 词/秒), 总计 100 词');

        // 工具长时间执行：速度后缀持续保留（实例存续期内最近 decode 数据不隐藏）
        now = baseTime + 5000;
        taskView._renderAssistantProgress(
            {
                task_status: 'running',
                message_id: 'assistant-stale-speed',
                last_part: { type: 'tool_call', rendered: '<div>tool</div>' },
                last_part_index: 1
            },
            historyContainer
        );
        expect(capsuleText()).toBe('已输出 100 词 (≈90 词/秒), 总计 100 词');

        // 恢复生成：窗口从断点重算，速度立即回来
        now = baseTime + 5500;
        taskView._renderAssistantProgress(
            {
                task_status: 'running',
                message_id: 'assistant-stale-speed',
                last_part: { type: 'text', text: 'a'.repeat(800) },
                last_part_index: 2
            },
            historyContainer
        );
        now = baseTime + 6000;
        taskView._renderAssistantProgress(
            {
                task_status: 'running',
                message_id: 'assistant-stale-speed',
                last_part: { type: 'text', text: 'a'.repeat(1400) },
                last_part_index: 2
            },
            historyContainer
        );
        const resumed = capsuleText();
        expect(resumed).toContain('词/秒');
        // 词数 = part0 的 100 + 恢复帧 part2 的 350 = 450；窗口 [200@5500, 350@6000] 半秒 → 300 词/秒
        expect(resumed).toBe('已输出 450 词 (≈300 词/秒), 总计 450 词');

        dateNow.mockRestore();
    });

    test('reload restores the last decode speed from the instance cache after task switching', async () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
            handleAssistantReplace: (progress: Record<string, unknown>) => void;
            renderAssistantMessage: (message: Record<string, unknown>, isLast?: boolean) => string;
            reload: () => Promise<void>;
        };
        taskView.task_id = 'task-cache';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        const baseTime = Date.now();
        const dateNow = jest.spyOn(Date, 'now');
        let now = baseTime;
        dateNow.mockImplementation(() => now);

        // 速度序列由 CJK 加权估算驱动：60 → 150 token / 1s = 90 词/秒（估算口径带 ≈）
        taskView._renderAssistantProgress(
            {
                task_status: 'running',
                message_id: 'assistant-precise',
                last_part: { type: 'text', text: 'a'.repeat(240) },
                last_part_index: 0,
                usage: { prompt_tokens: 1000, completion_tokens: 60, total_tokens: 1060 }
            },
            historyContainer
        );
        now = baseTime + 1000;
        taskView._renderAssistantProgress(
            {
                task_status: 'running',
                message_id: 'assistant-precise',
                last_part: { type: 'text', text: 'a'.repeat(600) },
                last_part_index: 0,
                usage: { prompt_tokens: 1000, completion_tokens: 150, total_tokens: 1150 }
            },
            historyContainer
        );
        expect(taskView.querySelector('#message-container-assistant-precise .usage-text')?.textContent?.trim()).toBe(
            '已输出 150 词 (≈90 词/秒), 总计 1150 词'
        );

        // 终态 replace 重建：速度从 DOM 回读保留
        taskView.handleAssistantReplace({
            task_status: 'completed',
            message_id: 'assistant-precise',
            parts: [{ type: 'text', text: 'a'.repeat(600), rendered: '<p>answer</p>' }],
            usage: { prompt_tokens: 1000, completion_tokens: 150, total_tokens: 1150 }
        });
        expect(taskView.querySelector('#message-container-assistant-precise .usage-text')?.textContent?.trim()).toBe(
            '已输出 150 词 (≈90 词/秒), 总计 1150 词'
        );

        // 模拟任务切走再切回（reload 历史重建）：实例级缓存回填最近测速
        window.taskManagerAPI = {
            ...(window.taskManagerAPI ?? {}),
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                chat_context: {
                    messages: [
                        {
                            role: 'assistant',
                            message_id: 'assistant-precise',
                            content: [{ type: 'text', rendered: 'answer' }],
                            usage: { prompt_tokens: 1000, completion_tokens: 150, total_tokens: 1150 }
                        }
                    ]
                },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0)
        };
        await taskView.reload();
        expect(taskView.querySelector('#message-container-assistant-precise .usage-text')?.textContent?.trim()).toBe(
            '已输出 150 词 (≈90 词/秒), 总计 1150 词'
        );
        expect(
            taskView
                .querySelector('#message-container-assistant-precise .message-usage')
                ?.getAttribute('data-speed-value')
        ).toBe('90');

        dateNow.mockRestore();
    });

    test('reload renders the latest assistant usage that is not zero-only', async () => {
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                chat_context: {
                    messages: [
                        {
                            role: 'assistant',
                            message_id: 'assistant-1',
                            content: [{ type: 'text', rendered: 'previous answer' }],
                            usage: { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 }
                        },
                        {
                            role: 'user',
                            message_id: 'user-2',
                            rawText: 'next',
                            content: [{ type: 'text', rendered: '<p>next</p>' }]
                        },
                        {
                            role: 'assistant',
                            message_id: 'assistant-2',
                            content: [{ type: 'text', rendered: 'latest answer' }],
                            usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
                        }
                    ]
                },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0)
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        await taskView.reload();

        expect(taskView.querySelectorAll('.message-usage')).toHaveLength(1);
        expect(taskView.querySelector('#message-container-assistant-1 .usage-text')?.textContent?.trim()).toBe(
            '已输出 34 词, 总计 46 词'
        );
        expect(taskView.querySelector('#message-container-assistant-2 .message-usage')).toBeNull();
    });

    test('goal command messages render as normal user messages and consumed supplements render user text', async () => {
        const { shouldRenderUserHistoryMessage } = await import('../../../renderer/components/taskview.js');
        const goalMessage = {
            role: 'user',
            rawText: '/goal 修复导出问题',
            metadata: {
                origin: { source: 'internal', reason: 'goal_create_display' },
                execution: { controller: 'goal' }
            },
            content: [{ type: 'text', rendered: '<p>/goal 修复导出问题</p>' }]
        };
        const ordinaryInternalMessage = {
            role: 'user',
            internal: true,
            rawText: 'hidden internal message',
            metadata: {
                origin: { source: 'internal', reason: 'goal_hook' },
                execution: { controller: 'goal' }
            },
            content: [{ type: 'text', rendered: '<p>hidden internal message</p>' }]
        };
        const consumedSupplementMessage = {
            role: 'user',
            internal: true,
            rawText: 'Use packages/appsdk as the target.',
            metadata: {
                origin: { source: 'internal', reason: 'goal_supplement' },
                execution: { controller: 'goal' }
            },
            content: [{ type: 'text', rendered: '<p>&lt;system-reminder&gt;hidden internal prompt</p>' }]
        };
        const rawlessSupplementMessage = {
            ...consumedSupplementMessage,
            rawText: ''
        };

        expect(shouldRenderUserHistoryMessage(goalMessage)).toBe(true);
        expect(shouldRenderUserHistoryMessage(ordinaryInternalMessage)).toBe(false);
        expect(shouldRenderUserHistoryMessage(consumedSupplementMessage)).toBe(true);
        expect(shouldRenderUserHistoryMessage(rawlessSupplementMessage)).toBe(false);

        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                chat_context: {
                    messages: [
                        {
                            ...goalMessage,
                            message_id: 'goal-user-1',
                            timestamp: Date.now()
                        },
                        {
                            ...ordinaryInternalMessage,
                            message_id: 'internal-user-1',
                            timestamp: Date.now()
                        },
                        {
                            ...consumedSupplementMessage,
                            message_id: 'goal-supplement-user-1',
                            timestamp: Date.now()
                        }
                    ]
                },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0)
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        await taskView.reload();

        expect(taskView.textContent).toContain('/goal 修复导出问题');
        expect(taskView.textContent).toContain('Use packages/appsdk as the target.');
        expect(taskView.textContent).not.toContain('system-reminder');
        expect(taskView.textContent).not.toContain('hidden internal message');
    });

    test('assistant messages separated only by internal user messages merge into one message with a single process fold', async () => {
        // hook 拒绝自动恢复等场景：两条 assistant 中间夹着用户不可见的 internal user
        // 消息。整链按一条消息渲染：链首过程落入「查看过程」折叠条，末段正文是
        // 唯一最终结果，折叠条时长为链首开始到链尾结束的总耗时
        const internalUserMessage = {
            role: 'user',
            internal: true,
            rawText: '内部纠错提示',
            metadata: { origin: { source: 'system', reason: 'hook_reject' } },
            content: [{ type: 'text', rendered: '<p>内部纠错提示</p>' }]
        };
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                chat_context: {
                    messages: [
                        {
                            role: 'assistant',
                            message_id: 'assistant-1',
                            content: [
                                { type: 'reasoning', text: '思考内容', rendered: '<p>思考内容</p>' },
                                { type: 'text', rendered: '<p>第一段回复</p>' }
                            ],
                            metadata: { execution: { startAt: 1000, finishAt: 61000 } }
                        },
                        { ...internalUserMessage, message_id: 'internal-user-1', timestamp: 61000 },
                        {
                            role: 'assistant',
                            message_id: 'assistant-2',
                            content: [{ type: 'text', rendered: '<p>恢复后的回复</p>' }],
                            usage: { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 },
                            metadata: { execution: { startAt: 66000, finishAt: 96000 } }
                        }
                    ]
                },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0)
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        await taskView.reload();

        // 整链只渲染一个容器，挂在链尾消息 id 上
        expect(taskView.querySelectorAll('.od-assistant-msg-container')).toHaveLength(1);
        expect(taskView.querySelector('#message-container-assistant-1')).toBeNull();
        const mergedContent = taskView.querySelector('#message-content-assistant-2');
        expect(mergedContent).toBeDefined();
        // 过程折叠条只有一个，链首正文在折叠条内；最终结果只有一个
        expect(taskView.querySelectorAll('.od-completed-process')).toHaveLength(1);
        expect(taskView.querySelectorAll('.od-final-result')).toHaveLength(1);
        expect(taskView.querySelector('.od-completed-process')?.textContent).toContain('第一段回复');
        expect(taskView.querySelector('.od-final-result')?.textContent).toContain('恢复后的回复');
        // 折叠条时长 = 链首 startAt → 链尾 finishAt（含恢复间隔，95 秒）
        expect(taskView.querySelector('.od-completed-process-summary')?.textContent).toContain('1 分 35 秒');
        // internal 消息不渲染
        expect(taskView.textContent).not.toContain('内部纠错提示');
        // usage 胶囊挂在合并容器上（链尾 usage）
        expect(taskView.querySelectorAll('.message-usage')).toHaveLength(1);
        // 显示模式切换后重渲染仍保持合并视图（merged parts 已入缓存）
        taskView._rerenderAssistantOutputsForModeChange();
        expect(taskView.querySelector('.od-completed-process')?.textContent).toContain('第一段回复');
        expect(taskView.querySelectorAll('.od-assistant-msg-container')).toHaveLength(1);
    });

    test('assistant messages separated by a visible user message are not merged', async () => {
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                chat_context: {
                    messages: [
                        {
                            role: 'assistant',
                            message_id: 'assistant-1',
                            content: [{ type: 'text', rendered: '<p>第一段回复</p>' }]
                        },
                        {
                            role: 'user',
                            message_id: 'user-1',
                            rawText: '普通追问',
                            content: [{ type: 'text', rendered: '<p>普通追问</p>' }]
                        },
                        {
                            role: 'assistant',
                            message_id: 'assistant-2',
                            content: [{ type: 'text', rendered: '<p>第二段回复</p>' }]
                        }
                    ]
                },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0)
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        await taskView.reload();

        expect(taskView.querySelectorAll('.od-assistant-msg-container')).toHaveLength(2);
        expect(taskView.querySelector('#message-container-assistant-1')).toBeDefined();
        expect(taskView.querySelector('#message-container-assistant-2')).toBeDefined();
    });

    test('chained assistant messages with internal user messages merge into a single container on the tail id', async () => {
        const internalUserMessage = {
            role: 'user',
            internal: true,
            rawText: '内部纠错提示',
            metadata: { origin: { source: 'system', reason: 'hook_reject' } },
            content: [{ type: 'text', rendered: '<p>内部纠错提示</p>' }]
        };
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                chat_context: {
                    messages: [
                        {
                            role: 'assistant',
                            message_id: 'assistant-1',
                            content: [{ type: 'text', rendered: '<p>第一段</p>' }]
                        },
                        { ...internalUserMessage, message_id: 'internal-user-1', timestamp: Date.now() },
                        {
                            role: 'assistant',
                            message_id: 'assistant-2',
                            content: [{ type: 'text', rendered: '<p>第二段</p>' }]
                        },
                        { ...internalUserMessage, message_id: 'internal-user-2', timestamp: Date.now() },
                        {
                            role: 'assistant',
                            message_id: 'assistant-3',
                            content: [{ type: 'text', rendered: '<p>第三段</p>' }]
                        }
                    ]
                },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0)
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        await taskView.reload();

        expect(taskView.querySelectorAll('.od-assistant-msg-container')).toHaveLength(1);
        expect(taskView.querySelector('#message-container-assistant-1')).toBeNull();
        expect(taskView.querySelector('#message-container-assistant-2')).toBeNull();
        const mergedContent = taskView.querySelector('#message-content-assistant-3');
        expect(mergedContent?.textContent).toContain('第一段');
        expect(mergedContent?.textContent).toContain('第二段');
        expect(mergedContent?.textContent).toContain('第三段');
    });

    test('empty assistant messages between consecutive assistants do not break the merge chain', async () => {
        // 空 content 的 assistant 消息（如恢复轮次刚创建、尚未产出的消息）在历史渲染中
        // 被跳过，不应打断前后两条可见 assistant 的合并
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                chat_context: {
                    messages: [
                        {
                            role: 'assistant',
                            message_id: 'assistant-1',
                            content: [{ type: 'text', rendered: '<p>第一段</p>' }]
                        },
                        {
                            role: 'assistant',
                            message_id: 'assistant-empty',
                            content: []
                        },
                        {
                            role: 'assistant',
                            message_id: 'assistant-2',
                            content: [{ type: 'text', rendered: '<p>第二段</p>' }]
                        }
                    ]
                },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0)
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        await taskView.reload();

        expect(taskView.querySelectorAll('.od-assistant-msg-container')).toHaveLength(1);
        expect(taskView.querySelector('#message-container-assistant-2')).toBeDefined();
        expect(taskView.querySelector('#message-content-assistant-2')?.textContent).toContain('第一段');
    });

    test('streaming tail assistant keeps separate bubbles and marks the previous one as continuation', async () => {
        // 任务运行中：链尾消息可能仍在流式产出，保持逐条渲染 + data-continuation
        // 标记的兜底模式，等 reload 后再合并
        const internalUserMessage = {
            role: 'user',
            internal: true,
            rawText: '内部纠错提示',
            content: [{ type: 'text', rendered: '<p>内部纠错提示</p>' }]
        };
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'running',
                chat_context: {
                    messages: [
                        {
                            role: 'assistant',
                            message_id: 'assistant-1',
                            content: [{ type: 'text', rendered: '<p>第一段回复</p>' }]
                        },
                        { ...internalUserMessage, message_id: 'internal-user-1', timestamp: Date.now() },
                        {
                            role: 'assistant',
                            message_id: 'assistant-2',
                            content: [{ type: 'text', rendered: '<p>正在输出</p>' }]
                        }
                    ]
                },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0)
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        await taskView.reload();

        expect(taskView.querySelectorAll('.od-assistant-msg-container')).toHaveLength(2);
        const first = taskView.querySelector('#message-container-assistant-1')?.closest('.od-assistant-msg-container');
        const second = taskView.querySelector('#message-container-assistant-2')?.closest('.od-assistant-msg-container');
        expect(first?.getAttribute('data-continuation')).toBe('true');
        expect(second?.getAttribute('data-continuation')).toBeNull();
    });

    test('a compact boundary anchored inside a chain blocks merging', async () => {
        // compact 边界锚定链内消息时不能合并：边界必须渲染在锚定消息内容内部
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                chat_context: {
                    messages: [
                        {
                            role: 'assistant',
                            message_id: 'assistant-1',
                            content: [{ type: 'text', rendered: '<p>第一段回复</p>' }]
                        },
                        {
                            role: 'user',
                            internal: true,
                            content: [{ type: 'text', rendered: '<p>内部提示</p>' }]
                        },
                        {
                            role: 'compact_separator',
                            kept_anchor_message_id: 'assistant-2',
                            kept_anchor_start_part_index: 0
                        },
                        {
                            role: 'assistant',
                            message_id: 'assistant-2',
                            content: [{ type: 'text', rendered: '<p>第二段回复</p>' }]
                        }
                    ]
                },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0)
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        await taskView.reload();

        expect(taskView.querySelectorAll('.od-assistant-msg-container')).toHaveLength(2);
        expect(taskView.querySelectorAll('.od-compact-boundary')).toHaveLength(1);
    });

    test('navigation falls back to the merged tail container for a merged head message id', async () => {
        const internalUserMessage = {
            role: 'user',
            internal: true,
            content: [{ type: 'text', rendered: '<p>内部提示</p>' }]
        };
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                chat_context: {
                    messages: [
                        {
                            role: 'assistant',
                            message_id: 'assistant-1',
                            content: [{ type: 'text', rendered: '<p>第一段回复</p>' }]
                        },
                        { ...internalUserMessage, message_id: 'internal-user-1', timestamp: Date.now() },
                        {
                            role: 'assistant',
                            message_id: 'assistant-2',
                            content: [{ type: 'text', rendered: '<p>第二段回复</p>' }]
                        }
                    ]
                },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0)
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        await taskView.reload();

        // 链首 id 的直接定位回退到合并容器（链尾 id）
        const target = taskView._findGoalMessageTarget('assistant-1');
        expect(target?.id).toBe('message-container-assistant-2');
    });

    test('terminal replace on a merged chain container updates history without rebuilding the DOM', async () => {
        // 合并容器承载整条链内容，终态 replace 只同步历史，不能把容器重建成单条消息
        const internalUserMessage = {
            role: 'user',
            internal: true,
            content: [{ type: 'text', rendered: '<p>内部提示</p>' }]
        };
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                chat_context: {
                    messages: [
                        {
                            role: 'assistant',
                            message_id: 'assistant-1',
                            content: [{ type: 'text', rendered: '<p>第一段回复</p>' }]
                        },
                        { ...internalUserMessage, message_id: 'internal-user-1', timestamp: Date.now() },
                        {
                            role: 'assistant',
                            message_id: 'assistant-2',
                            content: [{ type: 'text', rendered: '<p>第二段回复</p>' }]
                        }
                    ]
                },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0)
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            task_status: string;
            reload: () => Promise<void>;
            handleAssistantReplace: (progress: unknown) => void;
            _historyMessages: Array<Record<string, unknown>>;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        await taskView.reload();

        const mergedContainer = taskView.querySelector('#message-content-assistant-2');
        expect(mergedContainer?.textContent).toContain('第一段回复');

        taskView.handleAssistantReplace({
            type: 'assistant_replace',
            task_id: 'task-1',
            task_status: 'stopped',
            finalized: true,
            message_id: 'assistant-2',
            parts: [
                { type: 'text', rendered: '<p>第一段回复</p>' },
                { type: 'text', rendered: '<p>第二段回复</p>' }
            ]
        });

        // DOM 未被重建，链首内容仍在合并容器中
        expect(taskView.querySelector('#message-content-assistant-2')?.textContent).toContain('第一段回复');
        expect(taskView.querySelectorAll('.od-assistant-msg-container')).toHaveLength(1);
        // 历史已同步为最新快照
        const tailMessage = taskView._historyMessages.find((m) => m.message_id === 'assistant-2');
        expect(tailMessage?.content).toHaveLength(2);
    });

    test('navigation falls back to the merged tail container for any merged chain member id', async () => {
        // 3 条链：链首与中段的 id 都应回退到链尾合并容器，不能停在链中段 id 上
        const internalUserMessage = {
            role: 'user',
            internal: true,
            content: [{ type: 'text', rendered: '<p>内部提示</p>' }]
        };
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                chat_context: {
                    messages: [
                        {
                            role: 'assistant',
                            message_id: 'assistant-1',
                            content: [{ type: 'text', rendered: '<p>第一段</p>' }]
                        },
                        { ...internalUserMessage, message_id: 'internal-user-1', timestamp: Date.now() },
                        {
                            role: 'assistant',
                            message_id: 'assistant-2',
                            content: [{ type: 'text', rendered: '<p>第二段</p>' }]
                        },
                        { ...internalUserMessage, message_id: 'internal-user-2', timestamp: Date.now() },
                        {
                            role: 'assistant',
                            message_id: 'assistant-3',
                            content: [{ type: 'text', rendered: '<p>第三段</p>' }]
                        }
                    ]
                },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0)
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        await taskView.reload();

        expect(taskView.querySelectorAll('.od-assistant-msg-container')).toHaveLength(1);
        expect(taskView._findGoalMessageTarget('assistant-1')?.id).toBe('message-container-assistant-3');
        expect(taskView._findGoalMessageTarget('assistant-2')?.id).toBe('message-container-assistant-3');
        expect(taskView._findGoalMessageTarget('assistant-3')?.id).toBe('message-container-assistant-3');
    });

    test('assistant_replace on a merged chain head syncs history without creating a duplicate bubble', async () => {
        // 合并渲染后链首消息的 id 在 DOM 中没有容器。replace 到达链首时必须重定向到
        // 链尾合并容器、只同步历史，不能按单条消息逻辑新建重复气泡
        const internalUserMessage = {
            role: 'user',
            internal: true,
            content: [{ type: 'text', rendered: '<p>内部提示</p>' }]
        };
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                chat_context: {
                    messages: [
                        {
                            role: 'assistant',
                            message_id: 'assistant-1',
                            content: [{ type: 'text', rendered: '<p>第一段回复</p>' }]
                        },
                        { ...internalUserMessage, message_id: 'internal-user-1', timestamp: Date.now() },
                        {
                            role: 'assistant',
                            message_id: 'assistant-2',
                            content: [{ type: 'text', rendered: '<p>第二段回复</p>' }]
                        }
                    ]
                },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0)
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            task_status: string;
            reload: () => Promise<void>;
            handleAssistantReplace: (progress: unknown) => void;
            _historyMessages: Array<Record<string, unknown>>;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        await taskView.reload();
        expect(taskView.querySelectorAll('.od-assistant-msg-container')).toHaveLength(1);

        // 乱序迟到的订阅反馈补发链首消息的终态快照
        taskView.handleAssistantReplace({
            type: 'assistant_replace',
            task_id: 'task-1',
            task_status: 'stopped',
            finalized: true,
            message_id: 'assistant-1',
            parts: [{ type: 'text', rendered: '<p>第一段回复（终态）</p>' }]
        });

        // 不新增容器、不改变合并视图
        expect(taskView.querySelectorAll('.od-assistant-msg-container')).toHaveLength(1);
        expect(taskView.querySelector('#message-container-assistant-1')).toBeNull();
        expect(taskView.querySelector('#message-content-assistant-2')?.textContent).toContain('第一段回复');
        // 历史已同步为最新快照
        const headMessage = taskView._historyMessages.find((m) => m.message_id === 'assistant-1');
        expect(headMessage?.content).toHaveLength(1);
    });

    test('renders only the latest history batch on reload and prepends older messages on demand', async () => {
        const { TASKVIEW_HISTORY_BATCH_MESSAGE_LIMIT } = await import('../../../renderer/components/taskview.js');
        const messages = Array.from({ length: TASKVIEW_HISTORY_BATCH_MESSAGE_LIMIT + 5 }, (_, index) => ({
            role: 'user',
            message_id: `user-${index}`,
            rawText: `message ${index}`,
            content: [{ type: 'text', rendered: `<p>message ${index}</p>` }]
        }));

        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                chat_context: { messages },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0)
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
            _historyRenderStartIndex: number;
            _loadOlderHistoryFromScroll: () => boolean;
            _loadOlderHistoryBatch: () => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        await taskView.reload();

        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;
        expect(historyContainer.querySelectorAll('.od-user-msg-container')).toHaveLength(
            TASKVIEW_HISTORY_BATCH_MESSAGE_LIMIT
        );
        expect(taskView._historyRenderStartIndex).toBe(5);
        expect(historyContainer.querySelector('#user-msg-user-0')).toBeNull();
        expect(historyContainer.querySelector('#user-msg-user-5')).not.toBeNull();

        historyContainer.scrollTop = 0;
        expect(taskView._loadOlderHistoryFromScroll()).toBe(true);

        expect(taskView._historyRenderStartIndex).toBe(0);
        expect(historyContainer.querySelector('#user-msg-user-0')).not.toBeNull();
        expect(historyContainer.querySelectorAll('.od-user-msg-container')).toHaveLength(
            TASKVIEW_HISTORY_BATCH_MESSAGE_LIMIT + 5
        );
    });

    test('keeps an oversized rendered-html message as its own lazy history batch', async () => {
        const { TASKVIEW_HISTORY_BATCH_HTML_CHAR_LIMIT } = await import('../../../renderer/components/taskview.js');
        const hugeHtml = `<p>${'x'.repeat(TASKVIEW_HISTORY_BATCH_HTML_CHAR_LIMIT + 1)}</p>`;
        const messages = [
            {
                role: 'user',
                message_id: 'user-old',
                rawText: 'old',
                content: [{ type: 'text', rendered: '<p>old</p>' }]
            },
            {
                role: 'assistant',
                message_id: 'assistant-huge',
                content: [{ type: 'text', rendered: hugeHtml }]
            },
            {
                role: 'user',
                message_id: 'user-latest',
                rawText: 'latest',
                content: [{ type: 'text', rendered: '<p>latest</p>' }]
            }
        ];

        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                chat_context: { messages },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0)
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
            _loadOlderHistoryBatch: () => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        await taskView.reload();

        expect(taskView.querySelector('#user-msg-user-latest')).not.toBeNull();
        expect(taskView.querySelector('#message-container-assistant-huge')).toBeNull();
        expect(taskView.querySelector('#user-msg-user-old')).toBeNull();

        expect(taskView._loadOlderHistoryBatch()).toBe(true);

        expect(taskView.querySelector('#message-container-assistant-huge')).not.toBeNull();
        expect(taskView.querySelector('#user-msg-user-old')).toBeNull();

        expect(taskView._loadOlderHistoryBatch()).toBe(true);
        expect(taskView.querySelector('#user-msg-user-old')).not.toBeNull();
    });

    test('loads older history before scrolling to a goal timeline anchor', async () => {
        jest.useFakeTimers();
        const { TASKVIEW_HISTORY_BATCH_MESSAGE_LIMIT } = await import('../../../renderer/components/taskview.js');
        const messages = Array.from({ length: TASKVIEW_HISTORY_BATCH_MESSAGE_LIMIT + 3 }, (_, index) => ({
            role: 'user',
            message_id: `user-${index}`,
            rawText: `message ${index}`,
            content: [{ type: 'text', rendered: `<p>message ${index}</p>` }]
        }));
        const scrollIntoView = jest.fn();
        const originalScrollIntoView = (window.HTMLElement.prototype as any).scrollIntoView;
        (window.HTMLElement.prototype as any).scrollIntoView = scrollIntoView;

        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                chat_context: { messages },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0)
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
            scrollToMessage: (messageId: string) => Promise<boolean>;
            setAutoScrollingToBottom: jest.Mock;
        };
        taskView.task_id = 'task-1';
        taskView.setAutoScrollingToBottom = jest.fn();
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        try {
            await taskView.reload();

            expect(taskView.querySelector('#user-msg-user-0')).toBeNull();
            await expect(taskView.scrollToMessage('user-0')).resolves.toBe(true);

            expect(taskView.querySelector('#user-msg-user-0')).not.toBeNull();
            expect(taskView.setAutoScrollingToBottom).toHaveBeenCalledWith(false);
            expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
            jest.runOnlyPendingTimers();
        } finally {
            (window.HTMLElement.prototype as any).scrollIntoView = originalScrollIntoView;
            restoreRealTimerGlobals();
        }
    });

    test('shows goal supplement as pending until the consumed message enters chat history', async () => {
        const addGoalSupplement = jest.fn(async () => ({ ok: true, supplementId: 'supp-1' }));
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            addGoalSupplement
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _submitGoalSupplement: (detail: {
                message: string;
                attachedImages?: string[];
                attachedFilePaths?: string[];
            }) => Promise<boolean>;
            _renderUserProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
            _pendingGoalSupplementMessages: unknown[];
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const history = taskView.querySelector('#taskview-chat-history') as HTMLElement & { scroll?: jest.Mock };
        history.scroll = jest.fn();

        await expect(
            taskView._submitGoalSupplement({
                message: 'Use packages/appsdk as the target.',
                attachedImages: ['data:image/png;base64,AA=='],
                attachedFilePaths: ['/tmp/notes.txt']
            })
        ).resolves.toBe(true);

        expect(addGoalSupplement).toHaveBeenCalledWith('task-1', {
            content: 'Use packages/appsdk as the target.',
            imageDataUris: ['data:image/png;base64,AA=='],
            attachedFilePaths: ['/tmp/notes.txt']
        });
        expect(taskView._pendingGoalSupplementMessages).toHaveLength(1);
        expect(history.querySelector('.od-pending-context-entry')?.textContent).toContain(
            'Use packages/appsdk as the target.'
        );
        expect(history.querySelector('.od-pending-context-entry')?.classList.contains('od-user-msg-container')).toBe(
            true
        );
        expect(history.querySelector('.goal-supplement-pending')).toBeNull();
        expect(history.querySelector('.waiting-usage-placeholder')?.textContent).toContain('正在等待模型响应');
        // 待消费回显只有渲染进程临时生成的 id，不是 chat_context 里的消息，
        // 不能暴露"编辑/重新执行/重新发送"等消息操作，否则点击会报
        // user message ... not found。
        expect(history.querySelector('.od-pending-context-entry .od-msg-action-btn')).toBeNull();
        expect(history.querySelector('.od-pending-context-entry .od-msg-hover-menu')).toBeNull();
        expect(history.querySelector('.od-pending-context-entry .od-msg-timestamp')).not.toBeNull();

        expect(
            taskView._renderUserProgress(
                {
                    type: 'user',
                    task_status: 'running',
                    message_id: 'goal-supplement-user-1',
                    last_part_index: 0,
                    last_part: {
                        type: 'text',
                        rendered: '<p>&lt;system-reminder&gt;hidden internal prompt</p>'
                    },
                    internal: true,
                    rawText: 'Use packages/appsdk as the target.',
                    metadata: {
                        origin: { source: 'internal', reason: 'goal_supplement' },
                        execution: { controller: 'goal', supplementIds: ['supp-1'] }
                    }
                },
                history
            )
        ).toBe(true);
        expect(taskView._pendingGoalSupplementMessages).toHaveLength(0);
        expect(history.querySelector('.od-pending-context-entry')).toBeNull();
        expect(history.querySelector('.od-user-msg')?.textContent).toContain('Use packages/appsdk as the target.');
        expect(history.textContent).not.toContain('system-reminder');
    });

    test('shows pending goal edit until the matching internal reminder enters chat history', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            showPendingGoalEdit: (type: 'create' | 'edit', objective: string, goalId: string, taskId?: string) => void;
            _renderUserProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
            _pendingGoalEditMessage: unknown;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const history = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        taskView.showPendingGoalEdit('edit', '更新导出目标', 'goal-1', 'task-1');

        expect(taskView.querySelector('.od-pending-context-entry')?.textContent).toContain('更新导出目标');
        expect(taskView.querySelector('.od-pending-context-entry')?.getAttribute('data-pending-context-type')).toBe(
            'goal_edit'
        );
        expect(taskView.querySelector('.goal-edit-pending')).toBeNull();
        expect(taskView.querySelector('.waiting-usage-placeholder')?.textContent).toContain('正在等待模型响应');
        expect(taskView._pendingGoalEditMessage).not.toBeNull();

        expect(
            taskView._renderUserProgress(
                {
                    type: 'user',
                    task_status: 'running',
                    message_id: 'goal-edit-user-1',
                    last_part_index: 0,
                    last_part: {
                        type: 'text',
                        rendered: '<p>&lt;system-reminder&gt;hidden internal prompt</p>'
                    },
                    internal: true,
                    rawText: 'hidden internal prompt',
                    metadata: {
                        origin: { source: 'internal', reason: 'goal_edit' },
                        execution: { controllerId: 'goal-1' }
                    }
                },
                history
            )
        ).toBe(false);
        expect(taskView._pendingGoalEditMessage).toBeNull();
        expect(taskView.querySelector('.od-pending-context-entry')).toBeNull();
    });

    test('consumes internal goal edit reminders even when incremental rendering is skipped', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            showPendingGoalEdit: (type: 'create' | 'edit', objective: string, goalId: string, taskId?: string) => void;
            _consumeGoalEditReminder: (progress: Record<string, unknown>) => void;
            _pendingGoalEditMessage: unknown;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        taskView.showPendingGoalEdit('edit', '更新导出目标', 'goal-1', 'task-1');
        expect(taskView._pendingGoalEditMessage).not.toBeNull();

        taskView._consumeGoalEditReminder({
            type: 'user',
            task_status: 'running',
            message_id: 'goal-edit-user-1',
            internal: true,
            metadata: {
                origin: { source: 'internal', reason: 'goal_edit' },
                execution: { controllerId: 'goal-1' }
            },
            last_part: {
                type: 'text',
                rendered: '<p>&lt;system-reminder&gt;hidden internal prompt</p>'
            },
            last_part_index: 0
        });

        expect(taskView._pendingGoalEditMessage).toBeNull();
        expect(taskView.querySelector('.od-pending-context-entry')).toBeNull();
    });

    test('restores the thinking placeholder when an internal goal edit reminder starts the next turn', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            task_status: string;
            _currentGoal: Record<string, unknown>;
            _renderUserProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.task_status = 'stopped';
        taskView._currentGoal = { id: 'goal-1', status: 'active', revision: 2 };
        taskView.innerHTML = `
            <div id="taskview-chat-history">
                <div class="od-assistant-msg-container">
                    <div id="message-container-assistant-1">
                        <div id="message-content-assistant-1">Previous goal output</div>
                    </div>
                </div>
            </div>
        `;
        const history = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        expect(
            taskView._renderUserProgress(
                {
                    type: 'user',
                    task_status: 'running',
                    message_id: 'goal-edit-user-1',
                    internal: true,
                    metadata: {
                        origin: { source: 'internal', reason: 'goal_edit' },
                        execution: { controllerId: 'goal-1', controllerRevision: 2 }
                    },
                    last_part: { type: 'text', rendered: '<p>hidden internal prompt</p>' },
                    last_part_index: 0
                },
                history
            )
        ).toBe(false);

        expect(history.textContent).not.toContain('hidden internal prompt');
        expect(history.querySelector('.waiting-usage-placeholder')?.textContent).toContain('正在等待模型响应');
        expect(history.querySelector('.waiting-usage-placeholder')).toBe(history.lastElementChild);
    });

    test('forwards live task todo updates to artifacts with live-update source', async () => {
        let taskTodosUpdatedHandler: ((payload: unknown) => void) | null = null;
        const setTaskTodos = jest.fn();
        window.applicationRegistryAPI = {
            subscribeEvent: jest.fn(async (_appId: string, eventName: string, handler: (payload: unknown) => void) => {
                if (eventName === 'taskTodosUpdated') {
                    taskTodosUpdatedHandler = handler;
                }
                return jest.fn();
            })
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _taskTodos: unknown[];
            _subscribeTaskTodos: () => Promise<void>;
            _getRightSidebarEl: () => unknown;
            _ensureRightSidebarOpen: jest.Mock;
        };
        taskView.task_id = 'task-1';
        taskView._taskTodos = [
            {
                id: 'todo-0',
                title: 'Existing todo',
                status: 'pending'
            }
        ];
        taskView._getRightSidebarEl = () => ({
            setTaskTodos,
            hasGoalSuggestion: () => false
        });
        taskView._ensureRightSidebarOpen = jest.fn();

        await taskView._subscribeTaskTodos();
        taskTodosUpdatedHandler?.({
            taskId: 'task-1',
            todos: [
                {
                    id: 'todo-1',
                    title: 'New todo',
                    status: 'pending'
                }
            ]
        });

        expect(setTaskTodos).toHaveBeenCalledWith(
            [
                {
                    id: 'todo-1',
                    title: 'New todo',
                    status: 'pending'
                }
            ],
            { source: 'live-update' }
        );
    });

    test.each([
        { options: undefined, behavior: 'smooth' },
        { options: { behavior: 'instant' }, behavior: 'instant' }
    ])('locates a Goal user message with $behavior scrolling', async ({ options, behavior }) => {
        jest.useFakeTimers();
        const taskView = document.createElement('task-view') as HTMLElement & {
            scrollToMessage: (messageId: string, options?: { behavior: string }) => Promise<boolean>;
            _chatNavigation: { deferRailCentering: () => void };
            setAutoScrollingToBottom: jest.Mock;
        };
        taskView.innerHTML = `
            <div id="taskview-chat-history">
                <div id="user-msg-goal-message-1" class="od-user-msg-container" data-message-id="goal-message-1" data-raw-text="/goal 修复导出问题">
                    <div class="od-user-msg">/goal 修复导出问题</div>
                </div>
            </div>
        `;
        const target = taskView.querySelector('#user-msg-goal-message-1') as HTMLElement & {
            scrollIntoView: jest.Mock;
        };
        const calls: string[] = [];
        taskView._chatNavigation = { deferRailCentering: () => calls.push('defer') };
        target.scrollIntoView = jest.fn(() => calls.push('scroll'));
        taskView.setAutoScrollingToBottom = jest.fn();

        try {
            expect(await taskView.scrollToMessage('goal-message-1', options)).toBe(true);

            expect(calls).toEqual(behavior === 'smooth' ? ['defer', 'scroll'] : ['scroll']);
            expect(taskView.setAutoScrollingToBottom).toHaveBeenCalledWith(false);
            expect(target.scrollIntoView).toHaveBeenCalledWith({ behavior, block: 'center' });
            expect((target.querySelector('.od-user-msg') as HTMLElement).style.outline).toContain('124, 77, 255');
            jest.runOnlyPendingTimers();
        } finally {
            restoreRealTimerGlobals();
        }
    });

    test('scrolls to the assistant output referenced by a goal timeline anchor', () => {
        jest.useFakeTimers();
        const taskView = document.createElement('task-view') as HTMLElement & {
            _scrollToGoalMessage: (messageId: string) => boolean;
            setAutoScrollingToBottom: jest.Mock;
        };
        taskView.innerHTML = `
            <div id="taskview-chat-history">
                <div class="od-assistant-msg-container">
                    <div id="message-container-goal-output-1">
                        <div id="message-content-goal-output-1">
                            <div class="markdown-body">Goal 信息</div>
                        </div>
                    </div>
                </div>
            </div>
        `;
        const target = taskView.querySelector('#message-container-goal-output-1') as HTMLElement & {
            scrollIntoView: jest.Mock;
        };
        const content = taskView.querySelector('#message-content-goal-output-1') as HTMLElement;
        target.scrollIntoView = jest.fn();
        taskView.setAutoScrollingToBottom = jest.fn();

        try {
            expect(taskView._scrollToGoalMessage('goal-output-1')).toBe(true);

            expect(taskView.setAutoScrollingToBottom).toHaveBeenCalledWith(false);
            expect(target.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
            expect(content.style.outline).toContain('124, 77, 255');
            jest.runOnlyPendingTimers();
        } finally {
            restoreRealTimerGlobals();
        }
    });

    test('does not duplicate a goal edit display message after reload and incremental update race', async () => {
        window.taskManagerAPI = {
            ...window.taskManagerAPI,
            getFullTask: jest.fn(async () => ({
                task_status: 'stopped',
                chat_context: {
                    messages: [
                        {
                            role: 'user',
                            message_id: 'goal-edit-1',
                            rawText: '/goal 编辑后的目标',
                            content: [{ type: 'text', rendered: '<p>/goal 编辑后的目标</p>' }],
                            metadata: {
                                scope: 'goal',
                                origin: { source: 'internal', reason: 'goal_edit_display' }
                            }
                        }
                    ]
                },
                model: 'model-a'
            })),
            getModelContextSize: jest.fn(async () => 0)
        };

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            reload: () => Promise<void>;
            _renderUserProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';

        await taskView.reload();

        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;
        const rendered = taskView._renderUserProgress(
            {
                type: 'user',
                message_id: 'goal-edit-1',
                rawText: '/goal 编辑后的目标',
                last_part: { type: 'text', rendered: '<p>/goal 编辑后的目标</p>' },
                last_part_index: 0,
                isLastPart: true,
                task_status: 'stopped'
            },
            historyContainer
        );

        expect(rendered).toBe(false);
        expect(historyContainer.querySelectorAll('#user-msg-goal-edit-1 .od-user-msg')).toHaveLength(1);
        expect(historyContainer.textContent?.match(/编辑后的目标/g)).toHaveLength(1);
    });

    test('minimal mode keeps rapid reasoning updates in one collapsed expandable process segment', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _assistantPartsByMessage: Map<string, Array<{ rendered: string }>>;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        for (let i = 1; i <= 5; i += 1) {
            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-1',
                    last_part_index: 0,
                    last_part: { type: 'reasoning', rendered: `reasoning token ${i} ` }
                },
                historyContainer
            );
        }

        expect(taskView.querySelectorAll('.od-running-status')).toHaveLength(1);
        expect(taskView.querySelectorAll('.od-process-segment')).toHaveLength(0);
        expect(taskView.querySelector('[data-running-output-toggle]')?.getAttribute('aria-expanded')).toBe('false');
        expect(taskView._assistantPartsByMessage.get('assistant-1')?.[0].rendered).toBe('reasoning token 5 ');
    });

    test('minimal reasoning state does not depend on animation frames while backgrounded', () => {
        const originalRaf = globalThis.requestAnimationFrame;
        globalThis.requestAnimationFrame = () => 1;
        try {
            const taskView = document.createElement('task-view') as HTMLElement & {
                task_id: string;
                _assistantPartsByMessage: Map<string, Array<{ rendered: string }>>;
                _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
            };
            taskView.task_id = 'task-1';
            taskView.innerHTML = '<div id="taskview-chat-history"></div>';
            const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

            taskView._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: 'assistant-1',
                    last_part_index: 0,
                    last_part: { type: 'reasoning', rendered: 'reasoning v1 reasoning v2 ' }
                },
                historyContainer
            );

            expect(taskView.querySelectorAll('.od-running-status')).toHaveLength(1);
            expect(taskView.querySelectorAll('.od-process-segment')).toHaveLength(0);
            expect(taskView._assistantPartsByMessage.get('assistant-1')?.[0].rendered).toBe(
                'reasoning v1 reasoning v2 '
            );
        } finally {
            globalThis.requestAnimationFrame = originalRaf;
        }
    });

    test('finalizes active reasoning blocks when interrupting a running turn to send a queued message immediately', async () => {
        // 复现：思考过程中插队发新消息，后端 _turnRunning=true 时不发送 stopped 订阅反馈，
        // 旧回合收尾又因 _turnGeneration 被新回合取代而跳过 feedback，前端状态一直 running，
        // 旧 reasoning 块若不 finalize 会与新一轮思考块同时活跃、同时计时。
        jest.useFakeTimers();
        try {
            const TaskViewClass = customElements.get('task-view') as any;
            const interruptForNewMessage = jest.fn(async () => undefined);
            window.taskManagerAPI = {
                submitMessage,
                interruptForNewMessage
            };

            const taskView = document.createElement('task-view') as HTMLElement & {
                task_id: string;
                task_status: string;
                messageQueue: Array<{
                    id: string;
                    message: string;
                    attachedFilePaths: string[];
                    attachedImages: string[];
                }>;
                _handleRunningGoalInput: jest.Mock;
                _updateMessageQueuePanel: jest.Mock;
                sendQueueMessageImmediately: (id: string) => Promise<void>;
            };
            taskView.task_id = 'task-1';
            taskView.task_status = 'running';
            taskView.innerHTML = '<div id="taskview-chat-history"></div>';
            const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

            // 构造正在流式输出、正在计时的 reasoning 块
            historyContainer.insertAdjacentHTML(
                'beforeend',
                TaskViewClass.createReasoningPartHtml('thinking...', true)
            );
            const reasoningEl = historyContainer.querySelector('.reasoning-block-od') as HTMLElement & {
                _reasoningTimeInterval: ReturnType<typeof setInterval> | null;
            };
            TaskViewClass.updateReasoningPreview(reasoningEl, 'thinking...');
            expect(reasoningEl.classList.contains('reasoning-active')).toBe(true);
            expect(reasoningEl._reasoningTimeInterval).not.toBeNull();

            taskView.messageQueue = [
                {
                    id: 'queue-1',
                    message: 'send now',
                    attachedFilePaths: [],
                    attachedImages: []
                }
            ];
            taskView._handleRunningGoalInput = jest.fn(async () => 'not-goal');
            taskView._updateMessageQueuePanel = jest.fn();

            await taskView.sendQueueMessageImmediately('queue-1');

            // 中断后旧回合的思考块必须立即完成计时，而不是继续运行
            expect(interruptForNewMessage).toHaveBeenCalledWith('task-1');
            // 队列发送不携带模型、档位或执行节点快照，沿用任务当前设置
            expect(submitMessage).toHaveBeenCalledWith('task-1', {
                message: 'send now',
                attachedFilePaths: [],
                attachedImages: []
            });
            expect(reasoningEl.classList.contains('reasoning-completed')).toBe(true);
            expect(reasoningEl._reasoningTimeInterval).toBeNull();
        } finally {
            restoreRealTimerGlobals();
        }
    });

    test('does not restart the timer when stale progress arrives after a reasoning block is finalized', () => {
        // 防御：插队后旧回合晚到的残余 progress 不得让已 finalize 的思考块重启计时器。
        jest.useFakeTimers();
        try {
            const TaskViewClass = customElements.get('task-view') as any;
            const el = document.createElement('div');
            el.innerHTML = TaskViewClass.createReasoningPartHtml('', true);
            const block = el.querySelector('.reasoning-block-od') as HTMLElement & {
                _reasoningTimeInterval: ReturnType<typeof setInterval> | null;
            };
            TaskViewClass.updateReasoningPreview(block, 'thinking...');
            expect(block._reasoningTimeInterval).not.toBeNull();

            TaskViewClass.finalizeReasoningBlock(block);
            expect(block._reasoningTimeInterval).toBeNull();
            const timeEl = block.querySelector('.reasoning-time') as HTMLElement;
            const frozenTime = timeEl.textContent;

            // 模拟旧回合晚到的残余 progress
            TaskViewClass.updateReasoningPreview(block, 'more thinking...');
            expect(block._reasoningTimeInterval).toBeNull();
            expect(timeEl.textContent).toBe(frozenTime);
        } finally {
            restoreRealTimerGlobals();
        }
    });

    test('finalizes active reasoning blocks when a new user message starts the next turn', () => {
        // 覆盖直接提交路径：任何新用户消息（新回合开始信号）都会兜底结束旧回合
        // 活跃 reasoning 块的计时，即使后端未发送 stopped 订阅反馈。
        jest.useFakeTimers();
        try {
            const TaskViewClass = customElements.get('task-view') as any;
            const taskView = document.createElement('task-view') as HTMLElement & {
                task_id: string;
                _renderUserProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
            };
            taskView.task_id = 'task-1';
            taskView.innerHTML = '<div id="taskview-chat-history"></div>';
            const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

            // 旧回合的活跃（计时中）reasoning 块
            historyContainer.insertAdjacentHTML(
                'beforeend',
                TaskViewClass.createReasoningPartHtml('thinking...', true)
            );
            const reasoningEl = historyContainer.querySelector('.reasoning-block-od') as HTMLElement & {
                _reasoningTimeInterval: ReturnType<typeof setInterval> | null;
            };
            TaskViewClass.updateReasoningPreview(reasoningEl, 'thinking...');
            expect(reasoningEl._reasoningTimeInterval).not.toBeNull();

            // 新回合开始：收到用户消息 progress
            taskView._renderUserProgress(
                {
                    type: 'user',
                    task_status: 'running',
                    message_id: 'user-2',
                    rawText: '继续',
                    isLastPart: true,
                    timestamp: Date.now(),
                    last_part: { type: 'text', rendered: '继续' },
                    parts: [{ type: 'text', rendered: '继续' }]
                },
                historyContainer
            );

            expect(reasoningEl.classList.contains('reasoning-completed')).toBe(true);
            expect(reasoningEl._reasoningTimeInterval).toBeNull();
        } finally {
            restoreRealTimerGlobals();
        }
    });

    test('the first visible browser app event may activate the browser layout', () => {
        const TaskViewClass = customElements.get('task-view') as any;
        TaskViewClass.rightSidebarExpanded = true;

        const sidebar = {
            _suppressBrowserAutoSwitch: true,
            consumeInitialBrowserAutoReveal: jest.fn(() => true),
            forceBrowserActive: jest.fn(),
            browserNavigate: jest.fn()
        };
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _browserPip: null;
            _ensureRightSidebarOpen: jest.Mock;
            _getRightSidebarEl: jest.Mock;
            _showBrowserPipIfNeeded: jest.Mock;
            _handleBrowserEvent: (method: string, taskId: string, ...args: unknown[]) => void;
        };

        taskView.task_id = 'task-1';
        taskView._browserPip = null;
        taskView._ensureRightSidebarOpen = jest.fn();
        taskView._getRightSidebarEl = jest.fn(() => sidebar);
        taskView._showBrowserPipIfNeeded = jest.fn();

        taskView._handleBrowserEvent('browserNavigate', 'task-1', 'https://example.com');

        expect(sidebar.consumeInitialBrowserAutoReveal).toHaveBeenCalledTimes(1);
        expect(taskView._ensureRightSidebarOpen).toHaveBeenCalledTimes(1);
        expect(sidebar._suppressBrowserAutoSwitch).toBe(false);
        expect(sidebar.forceBrowserActive).toHaveBeenCalledTimes(1);
        expect(sidebar.browserNavigate).toHaveBeenCalledWith('https://example.com');

        TaskViewClass.rightSidebarExpanded = false;
    });

    test('repeated browser app events preserve the current task layout', () => {
        const sidebar = {
            _suppressBrowserAutoSwitch: false,
            consumeInitialBrowserAutoReveal: jest.fn(() => false),
            ensureBrowserReady: jest.fn(),
            forceBrowserActive: jest.fn(),
            keepBrowserPanelRenderable: jest.fn(),
            browserNavigate: jest.fn()
        };
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _browserPip: null;
            _ensureRightSidebarOpen: jest.Mock;
            _getRightSidebarEl: jest.Mock;
            _showBrowserPipIfNeeded: jest.Mock;
            _handleBrowserEvent: (method: string, taskId: string, ...args: unknown[]) => void;
        };

        taskView.task_id = 'task-1';
        taskView._browserPip = null;
        taskView._ensureRightSidebarOpen = jest.fn();
        taskView._getRightSidebarEl = jest.fn(() => sidebar);
        taskView._showBrowserPipIfNeeded = jest.fn();

        taskView._handleBrowserEvent('browserNavigate', 'task-1', 'https://example.com');

        expect(taskView._ensureRightSidebarOpen).not.toHaveBeenCalled();
        expect(sidebar.forceBrowserActive).not.toHaveBeenCalled();
        expect(sidebar.ensureBrowserReady).toHaveBeenCalledWith(false);
        expect(sidebar.keepBrowserPanelRenderable).toHaveBeenCalledTimes(1);
        expect(sidebar._suppressBrowserAutoSwitch).toBe(true);
        expect(sidebar.browserNavigate).toHaveBeenCalledWith('https://example.com');
    });

    test('opens a workspace file through the existing right sidebar', async () => {
        const sidebar = {
            openFilePreview: jest.fn()
        };
        const taskView = document.createElement('task-view') as HTMLElement & {
            _forceExpandRightSidebar: jest.Mock;
            _getRightSidebarEl: jest.Mock;
            openFileInSidebar: (filePath: string, line?: number, onSwitchBlocked?: () => void) => Promise<void>;
        };
        taskView._forceExpandRightSidebar = jest.fn();
        taskView._getRightSidebarEl = jest.fn(() => sidebar);
        const onSwitchBlocked = jest.fn();

        // openFileInSidebar 现在会先经 fsAPI 校验存在性（测试环境无 fsAPI，跳过校验）
        await taskView.openFileInSidebar('/workspace/deck.pptx', undefined, onSwitchBlocked);
        expect(taskView._forceExpandRightSidebar).toHaveBeenCalledTimes(1);
        expect(sidebar.openFilePreview).toHaveBeenCalledWith('/workspace/deck.pptx', undefined, onSwitchBlocked);
    });

    test('task and Agent file opens leave a collapsed sidebar alone when Office is split', async () => {
        const sidebar = {
            shouldOpenInOfficeSplit: jest.fn((file: string) => file.endsWith('.xlsx')),
            openFilePreview: jest.fn()
        };
        const taskView = document.createElement('task-view') as HTMLElement & {
            _forceExpandRightSidebar: jest.Mock;
            _getRightSidebarEl: jest.Mock;
            openFileInSidebar: (filePath: string, line?: number, onSwitchBlocked?: () => void) => Promise<void>;
        };
        taskView._forceExpandRightSidebar = jest.fn();
        taskView._getRightSidebarEl = jest.fn(() => sidebar);
        const blocked = jest.fn();
        await taskView.openFileInSidebar('/workspace/data.xlsx', undefined, blocked);
        expect(sidebar.openFilePreview).toHaveBeenCalledWith('/workspace/data.xlsx', undefined, blocked);
        expect(taskView._forceExpandRightSidebar).not.toHaveBeenCalled();
        await taskView.openFileInSidebar('/workspace/notes.md');
        expect(taskView._forceExpandRightSidebar).toHaveBeenCalledTimes(1);
    });

    test('opens a user-selected link through an explicit browser activation', () => {
        const sidebar = {
            forceBrowserActive: jest.fn(),
            browserAddTab: jest.fn()
        };
        const taskView = document.createElement('task-view') as HTMLElement & {
            _forceExpandRightSidebar: jest.Mock;
            _getRightSidebarEl: jest.Mock;
            openUrlInSidebar: (url: string) => void;
        };
        taskView._forceExpandRightSidebar = jest.fn();
        taskView._getRightSidebarEl = jest.fn(() => sidebar);

        taskView.openUrlInSidebar('https://example.com');

        expect(taskView._forceExpandRightSidebar).toHaveBeenCalledTimes(1);
        expect(sidebar.forceBrowserActive).toHaveBeenCalledTimes(1);
        expect(sidebar.browserAddTab).toHaveBeenCalledWith('https://example.com');
    });
});
