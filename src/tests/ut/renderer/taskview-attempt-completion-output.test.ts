import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import {
    buildAssistantOutputItems,
    moveCompletionItemsBeforeTrailingErrors,
    type GuiAssistantOutputItem
} from '../../../renderer/components/taskview-output.js';

/** 主进程 AttemptCompletionSubTaskTool.renderToolCall 的成功卡片产物（结构等价）。 */
function completionCardHtml(message = '子任务结果正文', type = 'success') {
    return (
        `<div class="subtask-tool subtask-result subtask-result--${type}">` +
        `<div class="subtask-result-header"><span class="subtask-result-title">报告</span></div>` +
        `<div class="subtask-result-message markdown-body"><p>${message}</p></div>` +
        `</div>`
    );
}

function completionToolPart(message = '子任务结果正文', type = 'success') {
    return {
        type: 'tool_call',
        rendered: completionCardHtml(message, type),
        toolcalls: [{ id: 'call-completion', tool_name: 'planning-attemptCompletion', status: 'success' }]
    };
}

function completionItemOf(items: GuiAssistantOutputItem[]) {
    const last = items.at(-1);
    if (last?.type !== 'completion') throw new Error('末项应为 completion');
    return last;
}

describe('attemptCompletion 输出分组', () => {
    test('终态把结束工具摘成独立 completion 项排在最后', () => {
        const items = buildAssistantOutputItems(
            [
                { type: 'reasoning', rendered: '分析需求', contentLength: 4 },
                {
                    type: 'tool_call',
                    rendered: '<div>read</div>',
                    toolcalls: [{ tool_name: 'readFile', status: 'success' }]
                },
                { type: 'text', rendered: '<p>All verification passed.</p>', text: 'All verification passed.' },
                completionToolPart()
            ],
            { isRunning: false }
        );

        expect(items.map((item) => item.type)).toEqual(['process', 'final', 'completion']);
        expect(completionItemOf(items).entry.part.toolcalls?.[0]?.tool_name).toBe('planning-attemptCompletion');
    });

    test('同一过程块内的其它工具留在原块，摘要随之重算', () => {
        const items = buildAssistantOutputItems(
            [
                {
                    type: 'tool_call',
                    rendered: '<div>read</div>',
                    toolcalls: [{ tool_name: 'readFile', status: 'success' }]
                },
                completionToolPart()
            ],
            { isRunning: false }
        );

        expect(items.map((item) => item.type)).toEqual(['process', 'completion']);
        const process = items[0];
        if (process.type !== 'process') throw new Error('首项应为 process');
        expect(process.entries).toHaveLength(1);
        expect(process.entries[0].tools?.map((tool) => tool.tool_name)).toEqual(['readFile']);
    });

    test('只有结束工具时不产生过程项', () => {
        const items = buildAssistantOutputItems([completionToolPart()], { isRunning: false });

        expect(items.map((item) => item.type)).toEqual(['completion']);
    });

    test('短名与 display_name_key 两种形式都能识别', () => {
        const items = buildAssistantOutputItems(
            [
                {
                    type: 'tool_call',
                    rendered: completionCardHtml(),
                    toolcalls: [{ tool_name: 'attemptCompletion', status: 'success' }]
                },
                {
                    type: 'tool_call',
                    rendered: completionCardHtml(),
                    toolcalls: [{ tool_name: 'x', display_name_key: 'tools.attemptCompletion.name', status: 'success' }]
                }
            ],
            { isRunning: false }
        );

        expect(items.map((item) => item.type)).toEqual(['completion', 'completion']);
    });

    test('运行中不做分离（结束卡片仍按过程块处理）', () => {
        const items = buildAssistantOutputItems(
            [{ type: 'text', rendered: '<p>过程中</p>', text: '过程中' }, completionToolPart()],
            { isRunning: true }
        );

        expect(items.map((item) => item.type)).toEqual(['body', 'process']);
    });

    test('摘走结束工具后过程摘要不再统计它', () => {
        const items = buildAssistantOutputItems(
            [
                { type: 'reasoning', rendered: '分析需求', contentLength: 4 },
                {
                    type: 'tool_call',
                    rendered: '<div>read</div>',
                    toolcalls: [{ tool_name: 'readFile', status: 'success' }]
                },
                completionToolPart()
            ],
            { isRunning: false }
        );

        const process = items[0];
        if (process.type !== 'process') throw new Error('首项应为 process');
        expect(process.hasReasoning).toBe(true);
        // 结束工具已不在过程块里，attention 统计随之重算
        expect(process.entries.flatMap((entry) => entry.tools || []).map((tool) => tool.tool_name)).toEqual([
            'readFile'
        ]);
    });
});

describe('结束卡片与结尾 error 的顺序', () => {
    const item = (type: string, extra: Record<string, unknown> = {}) => ({ ...extra, type, key: `${type}-1` }) as any;

    test('结束卡片插到结尾 error 段之前', () => {
        const ordered = moveCompletionItemsBeforeTrailingErrors([item('process'), item('error'), item('completion')]);

        expect(ordered.map((entry) => entry.type)).toEqual(['process', 'completion', 'error']);
    });

    test('中段 error 保持原位，只有结尾 error 段被让到卡片之后', () => {
        const ordered = moveCompletionItemsBeforeTrailingErrors([
            item('error'),
            item('process'),
            item('error'),
            item('error'),
            item('completion')
        ]);

        expect(ordered.map((entry) => entry.type)).toEqual(['error', 'process', 'completion', 'error', 'error']);
    });

    test('没有结束卡片时原样返回', () => {
        const source = [item('process'), item('error')];

        expect(moveCompletionItemsBeforeTrailingErrors(source)).toBe(source);
    });
});

describe('attemptCompletion 终态渲染位置', () => {
    // 生产 preload 的 setting:changed 是共享分发（settingChangedDispatcher 多播），
    // 桩需保存全部订阅者（taskview 与 locale.ts 都会订阅）并保留触发入口
    const settingChangedSubscribers: Array<(setting: Record<string, any>) => void> = [];
    const notifySettingChanged = (setting: Record<string, any>): void => {
        for (const subscriber of [...settingChangedSubscribers]) subscriber(setting);
    };
    let TaskViewClass: any;
    const createdViews: any[] = [];

    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            CustomEvent: window.CustomEvent,
            Event: window.Event,
            MouseEvent: window.MouseEvent,
            customElements: window.customElements,
            MutationObserver: window.MutationObserver,
            Node: window.Node,
            sessionStorage: { getItem: () => null, removeItem: () => undefined },
            requestAnimationFrame: (callback: FrameRequestCallback) => {
                callback(0);
                return 0;
            },
            cancelAnimationFrame: () => undefined
        });
        Object.defineProperty(globalThis, 'navigator', {
            value: { languages: ['zh-CN'], language: 'zh-CN', platform: 'MacIntel' },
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
            loadSettingObject: async () => ({ locale: 'zh-CN', gui_config: { output_mode: 'minimal' } }),
            onSettingChanged: (callback: (setting: Record<string, any>) => void) => {
                settingChangedSubscribers.push(callback);
            }
        };

        customElements.define('agent-input', class extends HTMLElement {});
        customElements.define('message-queue-panel', class extends HTMLElement {});
        await import('../../../renderer/components/taskview.js');
        TaskViewClass = customElements.get('task-view');
        await Promise.resolve();
    });

    beforeEach(() => {
        document.body.innerHTML = '';
        notifySettingChanged({
            locale: 'zh-CN',
            gui_config: { output_mode: 'minimal', gui_reason_display: 'inline' }
        });
        window.taskManagerAPI = {
            getFullTask: jest.fn()
        } as any;
    });

    afterEach(() => {
        for (const view of createdViews.splice(0)) {
            view.querySelectorAll('.reasoning-block-od.reasoning-active').forEach((el: Element) => {
                TaskViewClass.finalizeReasoningBlock(el);
            });
        }
    });

    function createView() {
        const view = new TaskViewClass() as any;
        createdViews.push(view);
        return view;
    }

    function render(content: unknown[]) {
        const view = createView();
        view.innerHTML = view.renderAssistantMessage({
            message_id: 'message-1',
            content,
            timestamp: Date.now()
        });
        return view;
    }

    function subtaskTranscript() {
        return [
            { type: 'reasoning', rendered: '分析仓库结构', contentLength: 6 },
            {
                type: 'tool_call',
                rendered: '<div class="mainline-tool-card">read</div>',
                toolcalls: [{ id: 'call-read', tool_name: 'readFile', status: 'success' }]
            },
            {
                type: 'text',
                text: 'All verification passed. Let me capture the final proof artifacts for the report.',
                rendered: '<p>All verification passed. Let me capture the final proof artifacts for the report.</p>'
            },
            completionToolPart('全部验证通过，改动已包含三个测试文件。')
        ];
    }

    test('结束卡片排在「查看过程」与最终正文之后', () => {
        const view = render(subtaskTranscript());

        const ordered = Array.from(
            view.querySelectorAll('.od-completed-process, .od-final-result, .subtask-result')
        ).map((element: Element) =>
            element.classList.contains('subtask-result')
                ? 'card'
                : element.classList.contains('od-final-result')
                  ? 'final'
                  : 'process'
        );
        expect(ordered).toEqual(['process', 'final', 'card']);
        // 结束卡片及其正文必须可见，且不再被折叠进「查看过程」
        expect(view.querySelector('.subtask-result-message')?.textContent).toContain('全部验证通过');
        expect(view.querySelector('.od-completed-process-detail .subtask-result')).toBeNull();
        // 也不套过程折叠外壳：成对断言折叠容器（segment 外壳与 detail 折叠区）都不在其祖先链上
        const completionCard = view.querySelector('.subtask-result');
        expect(completionCard?.closest('.od-process-segment')).toBeNull();
        expect(completionCard?.closest('.od-process-detail')).toBeNull();
    });

    test('只有结束工具时不再生成「查看过程」折叠条', () => {
        const view = render([completionToolPart('子任务结果正文')]);

        expect(view.querySelector('.od-completed-process')).toBeNull();
        expect(view.querySelectorAll('.subtask-result')).toHaveLength(1);
        expect(view.querySelector('.subtask-result-message')?.textContent).toContain('子任务结果正文');
        // 卡片必须直接可见，而不是被包进（默认收起的）过程折叠区
        expect(view.querySelector('.subtask-result')?.closest('.od-process-detail')).toBeNull();
    });

    test('详细模式同样把结束卡片放在最后', () => {
        notifySettingChanged({ locale: 'zh-CN', gui_config: { output_mode: 'verbose' } });
        const view = render(subtaskTranscript());

        const flow = view.querySelector('.od-assistant-output-flow');
        expect(flow?.lastElementChild?.classList.contains('od-process-entry')).toBe(true);
        expect(flow?.lastElementChild?.querySelector('.subtask-result')).not.toBeNull();
    });

    test('fail 型结束卡片显示在结尾 error 之前（有最终正文）', () => {
        const view = render([
            { type: 'reasoning', rendered: '准备执行', contentLength: 4 },
            {
                type: 'tool_call',
                rendered: '<div class="mainline-tool-card">read</div>',
                toolcalls: [{ id: 'call-read', tool_name: 'readFile', status: 'success' }]
            },
            { type: 'text', text: '执行中断。', rendered: '<p>执行中断。</p>' },
            { type: 'error', text: '模型服务错误', rendered: '<p>模型服务错误</p>' },
            completionToolPart('失败：模型服务错误', 'fail')
        ]);

        const ordered = Array.from(
            view.querySelectorAll('.od-completed-process, .od-final-result, .subtask-result, .od-stage-error')
        ).map((element: Element) =>
            element.classList.contains('subtask-result')
                ? 'card'
                : element.classList.contains('od-final-result')
                  ? 'final'
                  : element.classList.contains('od-stage-error')
                    ? 'error'
                    : 'process'
        );
        expect(ordered).toEqual(['process', 'final', 'card', 'error']);
    });

    test('无最终正文时 fail 型结束卡片同样排在结尾 error 之前', () => {
        const view = render([
            { type: 'reasoning', rendered: '准备执行', contentLength: 4 },
            { type: 'error', text: '模型服务错误', rendered: '<p>模型服务错误</p>' },
            completionToolPart('失败：模型服务错误', 'fail')
        ]);

        const flow = view.querySelector('.od-assistant-output-flow');
        const children = Array.from(flow?.children || []).map((element: Element) =>
            element.querySelector('.subtask-result')
                ? 'card'
                : element.matches('.od-stage-error') || element.querySelector('.od-stage-error')
                  ? 'error'
                  : 'process'
        );
        expect(children).toEqual(['process', 'card', 'error']);
    });
});
