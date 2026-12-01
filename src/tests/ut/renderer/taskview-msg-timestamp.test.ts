import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

/**
 * 回归测试：assistant 消息时间戳必须反映 turn 的实际结束时间而非开始时间。
 *
 * 用户可见现象：长回合回复完成后，消息下方时间始终停留在回合开始时刻。
 *
 * 故障链：运行中的消息在历史重绘 / waiting 暂停（askUser、权限确认等）时
 * 会被插入带 execution.startAt（回合开始时间）的 meta 行；回合真正结束后
 * 带有 finishAt 的终态快照到达，却被「已存在 meta 行则跳过」的守卫挡住，
 * 时间永远不刷新。
 *
 * 期望语义：运行中消息不显示时间；完成时一次性落到 turn 结束时间；
 * 已有 meta 行的消息收到带 finishAt 的终态快照时刷新时间。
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

describe('assistant 消息时间戳反映 turn 结束时间', () => {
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
                setQueue() {}
            }
        );

        await import('../../../renderer/components/taskview.js');
    });

    beforeEach(() => {
        window.taskManagerAPI = { submitMessage: jest.fn(async () => undefined) };
    });

    afterEach(() => {
        restoreRealTimerGlobals();
        jest.restoreAllMocks();
    });

    test('运行中的消息渲染不携带 meta 行（时间只在里程碑后出现）', () => {
        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            renderAssistantMessage: (
                message: Record<string, unknown>,
                isLast?: boolean,
                options?: Record<string, unknown>
            ) => string;
        };
        taskView.task_id = 'task-1';

        const runningHtml = taskView.renderAssistantMessage(
            {
                role: 'assistant',
                message_id: 'assistant-running',
                content: [{ type: 'text', text: '回答中' }],
                metadata: { execution: { startAt: Date.now() - 300_000 } }
            },
            false,
            { isRunning: true }
        );
        expect(runningHtml).not.toContain('od-msg-meta-row');

        // 完成态渲染（reload / 历史重建路径）仍保留时间行
        const doneHtml = taskView.renderAssistantMessage(
            {
                role: 'assistant',
                message_id: 'assistant-done',
                content: [{ type: 'text', text: '最终回答' }],
                metadata: { execution: { startAt: Date.now() - 300_000, finishAt: Date.now() - 5_000 } }
            },
            false,
            { isRunning: false }
        );
        expect(doneHtml).toContain('od-msg-meta-row');
    });

    test('waiting 暂停先建行后，终态 replace 把时间刷新为 finishAt（核心 bug 场景）', () => {
        const baseTime = Date.now();
        const dateNow = jest.spyOn(Date, 'now');
        let now = baseTime;
        dateNow.mockImplementation(() => now);

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
            handleAssistantReplace: (progress: Record<string, unknown>) => void;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        const startAt = baseTime - 300_000; // 回合开始：5 分钟前
        const finishAt = baseTime - 5_000; // 回合结束：5 秒前

        // 流式阶段
        now = startAt + 60_000;
        taskView._renderAssistantProgress(
            {
                task_status: 'running',
                message_id: 'assistant-long',
                last_part: { type: 'text', text: '回答中' },
                last_part_index: 0
            },
            historyContainer
        );

        // askUser / 权限确认等 waiting 暂停：快照无 finishAt，此时用 startAt 建行
        // （生产时序：replace 处理时组件状态仍是上一帧的 running，状态迁移在
        // _handleTaskStatusUpdate 中于 replace 之后才生效）
        now = baseTime - 10_000;
        taskView.task_status = 'running';
        taskView.handleAssistantReplace({
            task_status: 'waiting',
            message_id: 'assistant-long',
            parts: [{ type: 'text', text: '回答中', rendered: '<p>回答中</p>' }],
            metadata: { execution: { startAt } }
        });
        const metaRow = taskView.querySelector('#message-container-assistant-long .od-msg-meta-row');
        expect(metaRow).not.toBeNull();
        expect(metaRow?.querySelector('.od-msg-timestamp')?.textContent).toContain('分钟前');

        // 回合真正结束：带 finishAt 的终态快照必须把时间刷新为结束时刻
        // （生产时序：终态 replace 先于状态迁移被处理，此刻组件状态仍为 running）
        now = finishAt;
        taskView.task_status = 'running';
        taskView.handleAssistantReplace({
            task_status: 'stopped',
            message_id: 'assistant-long',
            parts: [{ type: 'text', text: '最终回答', rendered: '<p>最终回答</p>' }],
            metadata: { execution: { startAt, finishAt } }
        });
        const refreshedText = taskView.querySelector(
            '#message-container-assistant-long .od-msg-meta-row .od-msg-timestamp'
        )?.textContent;
        expect(refreshedText).toBe('刚刚');

        dateNow.mockRestore();
    });

    test('终态 replace 到达时若尚无 meta 行，直接以 finishAt 建行', () => {
        const baseTime = Date.now();
        const dateNow = jest.spyOn(Date, 'now');
        let now = baseTime;
        dateNow.mockImplementation(() => now);

        const taskView = document.createElement('task-view') as HTMLElement & {
            task_id: string;
            _renderAssistantProgress: (progress: Record<string, unknown>, historyContainer: HTMLElement) => boolean;
            handleAssistantReplace: (progress: Record<string, unknown>) => void;
        };
        taskView.task_id = 'task-1';
        taskView.innerHTML = '<div id="taskview-chat-history"></div>';
        const historyContainer = taskView.querySelector('#taskview-chat-history') as HTMLElement;

        const startAt = baseTime - 300_000;
        const finishAt = baseTime - 5_000;

        // 流式阶段
        taskView.task_status = 'running';
        now = startAt + 60_000;
        taskView._renderAssistantProgress(
            {
                task_status: 'running',
                message_id: 'assistant-normal',
                last_part: { type: 'text', text: '回答中' },
                last_part_index: 0
            },
            historyContainer
        );
        // 运行期间不应有时间行
        expect(taskView.querySelector('#message-container-assistant-normal .od-msg-meta-row')).toBeNull();

        now = finishAt;
        taskView.handleAssistantReplace({
            task_status: 'stopped',
            message_id: 'assistant-normal',
            parts: [{ type: 'text', text: '最终回答', rendered: '<p>最终回答</p>' }],
            metadata: { execution: { startAt, finishAt } }
        });
        const timestampText = taskView.querySelector(
            '#message-container-assistant-normal .od-msg-meta-row .od-msg-timestamp'
        )?.textContent;
        // 回合 5 分钟前开始、5 秒前结束：若误用 startAt 会显示「5 分钟前」
        expect(timestampText).toBe('刚刚');

        dateNow.mockRestore();
    });
});
