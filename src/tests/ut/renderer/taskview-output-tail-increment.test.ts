import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

/**
 * 运行中 assistant 输出的“按 item 尾部增量”回归护栏。
 *
 * 背景：新增 part（例如工具卡之后开始一段新思考）时，渲染端此前会对整条消息调用
 * morphDomChildren：先把整条消息的 HTML 重新解析成模板，再逐个节点比较 class/属性。
 * 消息越长，每次 part 切换要遍历的未变化节点越多，流式期间 GUI 会明显卡顿。
 *
 * 现在按 item（过程段/正文/状态行）逐项比较 HTML，只删除并重建尾部 item：
 * 公共前缀的旧节点保持原引用、不被遍历也不被改写。
 */
describe('task-view assistant output tail increment', () => {
    let TaskViewClass: any;
    const settingChangedSubscribers: Array<(setting: Record<string, any>) => void> = [];
    const notifySettingChanged = (setting: Record<string, any>): void => {
        for (const subscriber of [...settingChangedSubscribers]) subscriber(setting);
    };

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
            loadSettingObject: async () => ({
                locale: 'zh-CN',
                gui_config: { output_mode: 'verbose', gui_reason_display: 'inline' }
            }),
            onSettingChanged: (callback: (setting: Record<string, any>) => void) => {
                settingChangedSubscribers.push(callback);
            }
        };

        customElements.define('agent-input', class extends HTMLElement {});
        customElements.define('message-queue-panel', class extends HTMLElement {});

        await import('../../../renderer/components/taskview.js');
        TaskViewClass = customElements.get('task-view');
        // 等待 loadSettingObject 的 promise 链完成，确保输出模式已落定
        await new Promise((resolve) => setTimeout(resolve, 0));
    });

    beforeEach(() => {
        document.body.innerHTML = '';
        notifySettingChanged({
            locale: 'zh-CN',
            gui_config: { output_mode: 'verbose', gui_reason_display: 'inline' }
        });
    });

    function toolCallPart(index: number) {
        return {
            type: 'tool_call',
            rendered:
                `<div data-toolcall-id="call-${index}"><details data-toolcall-id="call-${index}" class="terminal-tool" open>` +
                `<summary class="terminal-tool-summary">cmd ${index}</summary>` +
                `<div class="terminal-tool-scroll"><pre class="terminal-tool-output">${'o'.repeat(400)}</pre></div>` +
                `</details></div>`,
            toolcalls: [{ id: `call-${index}`, tool_name: 'bash', status: 'success' }]
        };
    }

    /** 带非终端卡（子任务卡）的 tool_call part：会走块级卡片开合态归位的解析分支。 */
    function subtaskPart(id: string, status: string, body: string) {
        return {
            type: 'tool_call',
            rendered:
                `<div data-toolcall-id="${id}">` +
                `<details class="subtask-tool" open><summary>子任务</summary>` +
                `<div class="subtask-body">${body}</div></details>` +
                `</div>`,
            toolcalls: [{ id, tool_name: 'createSubTask', status }]
        };
    }

    /** 一段已经“定型”的长过程：思考 + 工具卡 + 正文，重复若干组。 */
    function longParts(): any[] {
        const parts: any[] = [];
        for (let i = 0; i < 30; i += 1) {
            parts.push({ type: 'reasoning', rendered: `第 ${i} 段思考`.repeat(40) });
            parts.push(toolCallPart(i));
            parts.push({ type: 'text', rendered: `<p>第 ${i} 段正文 ${'正文'.repeat(60)}</p>` });
        }
        return parts;
    }

    function createView(_messageId: string): any {
        const view = new TaskViewClass() as any;
        view.task_id = 'tail-increment';
        view.innerHTML = '<div id="taskview-chat-history"></div>';
        return view;
    }

    test('新增 part 时只重建尾部 item，未变化的前缀节点保持原引用且不被 morph', () => {
        const messageId = 'm-tail';
        const view = createView(messageId);
        const history = view.querySelector('#taskview-chat-history');
        const parts = longParts();
        view.handleAssistantReplace({ task_status: 'running', message_id: messageId, parts });

        const flow = view.querySelector('.od-assistant-output-flow');
        const baselineChildren = [...flow.children];
        expect(baselineChildren.length).toBeGreaterThan(10);

        const morphSpy = jest.spyOn(TaskViewClass, 'morphDomChildren');
        let morphCallCount = 0;
        try {
            view._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: messageId,
                    last_part_index: parts.length,
                    streaming: true,
                    last_part: { type: 'reasoning', streaming: true, rendered: '新的思考内容' }
                },
                history
            );
        } finally {
            // mockRestore 会清空调用记录，必须先取值再恢复
            morphCallCount = morphSpy.mock.calls.length;
            morphSpy.mockRestore();
        }

        // 未走整条消息的 morph
        expect(morphCallCount).toBe(0);
        // 公共前缀的 DOM 节点全部保留、仍是同一个父节点下的同一批节点
        const preserved = baselineChildren.filter((el: Element) => el.parentElement === flow);
        expect(preserved).toHaveLength(baselineChildren.length);
        // 新内容已追加到尾部
        expect(flow.textContent).toContain('新的思考内容');
        expect(flow.children.length).toBeGreaterThan(baselineChildren.length);
    });

    test('尾部增量的结果与同一份 parts 的全量渲染一致', () => {
        const messageId = 'm-tail-equal';
        const view = createView(messageId);
        const history = view.querySelector('#taskview-chat-history');
        const parts = longParts();
        view.handleAssistantReplace({ task_status: 'running', message_id: messageId, parts });

        // 连续三次尾部追加（思考 → 工具卡 → 正文），每次都应只重建尾部
        const appended = [
            { type: 'reasoning', streaming: true, rendered: '新的思考内容' },
            toolCallPart(99),
            { type: 'text', rendered: '<p>新的正文</p>' }
        ];
        for (let offset = 0; offset < appended.length; offset += 1) {
            const nextParts = [...parts, ...appended.slice(0, offset + 1)];
            view._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: messageId,
                    last_part_index: nextParts.length - 1,
                    streaming: true,
                    last_part: nextParts[nextParts.length - 1]
                },
                history
            );
        }

        // 用渲染端实际保存的 parts（streaming 标记与快照归一后的形态一致）做全量对照。
        // 流式光标是渲染后追加的瞬时装饰，不属于输出结构，比较前移除。
        view.querySelectorAll('.stream-cursor').forEach((el: Element) => el.remove());
        const storedParts = view._assistantPartsByMessage.get(messageId);
        const fullHtml = view._renderAssistantOutputHtml(storedParts, {
            isRunning: true,
            messageId,
            stampItemKeys: true
        });
        // data-reasoning-start 是渲染时刻的 Date.now()（流式计时起点），两侧必然不同，
        // 不属于输出结构差异；比较前归一化。
        const normalize = (html: string) => html.replace(/data-reasoning-start="\d+"/g, 'data-reasoning-start="0"');
        const actual = normalize(view.querySelector('.od-assistant-output-flow').outerHTML);
        expect(actual).toBe(normalize(fullHtml));
    });

    test('尾部重建会收尾被移除的 streaming 思考块，不留每秒计时器', () => {
        jest.useFakeTimers();
        let view: any = null;
        try {
            const messageId = 'm-reasoning-timer';
            view = createView(messageId);
            const history = view.querySelector('#taskview-chat-history');
            view.handleAssistantReplace({
                task_status: 'running',
                message_id: messageId,
                parts: [
                    { type: 'text', rendered: '<p>正文</p>' },
                    { type: 'reasoning', streaming: true, rendered: '思考中' }
                ]
            });

            const active = view.querySelector('.reasoning-block-od.reasoning-active');
            expect(active).not.toBeNull();
            // 视图未挂载时 _syncReasoningTimers 会跳过，这里手动启动流式计时器
            TaskViewClass.updateReasoningPreview(active, '思考中');
            expect(active._reasoningTimeInterval).toBeTruthy();

            // 思考结束（不带 streaming 的终帧）→ 该过程项在尾部被重建
            view._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: messageId,
                    last_part_index: 1,
                    last_part: { type: 'reasoning', rendered: '思考完成' }
                },
                history
            );

            // 被移除的旧节点必须已收尾：计时器清空、切到完成态
            expect(active._reasoningTimeInterval).toBeNull();
            expect(active.classList.contains('reasoning-completed')).toBe(true);
            expect(view.querySelector('.reasoning-block-od.reasoning-active')).toBeNull();
        } finally {
            view?.querySelectorAll?.('.reasoning-block-od.reasoning-active').forEach((el: Element) => {
                TaskViewClass.finalizeReasoningBlock(el);
            });
            jest.useRealTimers();
        }
    });

    test('渲染计划只保留最近的消息，避免历史消息常驻整条 HTML 副本', () => {
        const view = createView('m-a');
        for (const id of ['m-a', 'm-b', 'm-c']) {
            view.handleAssistantReplace({
                task_status: 'running',
                message_id: id,
                parts: [{ type: 'text', rendered: '<p>内容</p>' }]
            });
        }
        expect(view._assistantOutputPlanByMessage.size).toBeLessThanOrEqual(TaskViewClass.OUTPUT_PLAN_CACHE_LIMIT);
        expect(view._assistantOutputPlanByMessage.has('m-c')).toBe(true);
        expect(view._assistantOutputPlanByMessage.has('m-a')).toBe(false);
    });

    test('渲染计划只保留增量比较需要的字段，不额外持有整条消息 HTML', () => {
        const messageId = 'm-plan-fields';
        const view = createView(messageId);
        view.handleAssistantReplace({ task_status: 'running', message_id: messageId, parts: longParts() });

        const plan = view._assistantOutputPlanByMessage.get(messageId);
        expect(plan).toBeTruthy();
        expect(Object.keys(plan).sort()).toEqual(['anchors', 'items', 'mode', 'reasonDisplay', 'showRunningDetails']);
        // 过程块拆成「外壳 + entries」保存（供 entry 级增量），其余项直接存 HTML：
        // 两者加起来仍只是同一份内容，不会额外持有整条消息副本
        const items = plan.items as any[];
        expect(items.every((item) => typeof item.key === 'string')).toBe(true);
        expect(
            items.every((item) =>
                Array.isArray(item.entries)
                    ? typeof item.headHtml === 'string' &&
                      typeof item.tailHtml === 'string' &&
                      item.entries.every(
                          (entry: any) => typeof entry.key === 'string' && typeof entry.html === 'string'
                      )
                    : typeof item.html === 'string'
            )
        ).toBe(true);
    });

    test('DOM 被外部重建后不会把新尾部追加到残留内容后面', () => {
        const messageId = 'm-stale-plan';
        const view = createView(messageId);
        const history = view.querySelector('#taskview-chat-history');
        view.handleAssistantReplace({
            task_status: 'running',
            message_id: messageId,
            parts: [{ type: 'text', rendered: '<p>旧内容</p>' }]
        });
        expect(view._assistantOutputPlanByMessage.has(messageId)).toBe(true);

        // 模拟别的路径整段重建了消息 DOM：计划里的锚点全部脱钩
        const messageContent = view.querySelector(`#message-content-${messageId}`);
        messageContent.innerHTML = '<div class="od-assistant-output-flow"><div class="od-stage-body">残留</div></div>';

        view._renderAssistantProgress(
            {
                task_status: 'running',
                message_id: messageId,
                last_part_index: 1,
                streaming: true,
                last_part: { type: 'text', rendered: '<p>新内容</p>' }
            },
            history
        );

        const flow = view.querySelector('.od-assistant-output-flow');
        expect(flow.textContent).not.toContain('残留');
        expect(flow.textContent).toContain('旧内容');
        expect(flow.textContent).toContain('新内容');
    });

    test('状态行排在首位时只重建状态行，后面的过程块保持原节点', () => {
        const messageId = 'm-status-first';
        notifySettingChanged({
            locale: 'zh-CN',
            gui_config: { output_mode: 'minimal', gui_reason_display: 'inline' }
        });
        const view = createView(messageId);
        const history = view.querySelector('#taskview-chat-history');
        // 极简模式展开执行详情：状态行排在过程块前面，成为首个 item
        view._assistantRunningDetails.set(messageId, true);
        view.handleAssistantReplace({
            task_status: 'running',
            message_id: messageId,
            parts: [{ type: 'reasoning', rendered: '第一段思考' }]
        });

        const flow = view.querySelector('.od-assistant-output-flow');
        const statusBefore = flow.querySelector('.od-running-status');
        const processBefore = flow.querySelector('.od-running-process-detail');
        expect(statusBefore).not.toBeNull();
        expect(processBefore).not.toBeNull();

        // 让「已思考 N 秒」跨过若干秒，状态行 HTML 必然变化；过程块内容不变
        view._reasoningStatusStartByMessage.set(messageId, Date.now() - 5000);

        const morphSpy = jest.spyOn(TaskViewClass, 'morphDomChildren');
        let morphCallCount = 0;
        try {
            view._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: messageId,
                    last_part_index: 0,
                    last_part: { type: 'reasoning', rendered: '第一段思考' }
                },
                history
            );
        } finally {
            // mockRestore 会清空调用记录，必须先取值再恢复
            morphCallCount = morphSpy.mock.calls.length;
            morphSpy.mockRestore();
        }

        // 首项（状态行）变化不再让整条消息退回全量 morph
        expect(morphCallCount).toBe(0);
        expect(flow.querySelector('.od-running-status')).not.toBe(statusBefore);
        expect(flow.querySelector('.od-running-process-detail')).toBe(processBefore);
    });

    test('中间 item 变化时只重建该项，前后节点保持原引用', () => {
        const messageId = 'm-middle-item';
        const view = createView(messageId);
        const history = view.querySelector('#taskview-chat-history');
        view.handleAssistantReplace({
            task_status: 'running',
            message_id: messageId,
            parts: [
                { type: 'text', rendered: '<p>第一段</p>' },
                { type: 'text', rendered: '<p>第二段</p>' },
                { type: 'text', rendered: '<p>第三段</p>' }
            ]
        });

        const flow = view.querySelector('.od-assistant-output-flow');
        const before = [...flow.children];
        expect(before).toHaveLength(3);

        const morphSpy = jest.spyOn(TaskViewClass, 'morphDomChildren');
        let morphCallCount = 0;
        try {
            view._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: messageId,
                    last_part_index: 1,
                    streaming: true,
                    last_part: { type: 'text', text: '第二段改', rendered: '<p>第二段改</p>' }
                },
                history
            );
        } finally {
            // mockRestore 会清空调用记录，必须先取值再恢复
            morphCallCount = morphSpy.mock.calls.length;
            morphSpy.mockRestore();
        }

        expect(morphCallCount).toBe(0);
        const after = [...flow.children];
        expect(after).toHaveLength(3);
        expect(after[0]).toBe(before[0]);
        expect(after[2]).toBe(before[2]);
        expect(after[1]).not.toBe(before[1]);
        expect(after[1].textContent).toContain('第二段改');
    });

    test('整条消息都变化时仍走全量 morph，保留节点身份', () => {
        const messageId = 'm-all-changed';
        const view = createView(messageId);
        const history = view.querySelector('#taskview-chat-history');
        view.handleAssistantReplace({
            task_status: 'running',
            message_id: messageId,
            parts: [{ type: 'text', rendered: '<p>旧正文</p>' }]
        });
        const bodyBefore = view.querySelector('.od-stage-body');

        const patchSpy = jest.spyOn(view, '_tryPatchAssistantOutputTail');
        const morphSpy = jest.spyOn(TaskViewClass, 'morphDomChildren');
        let morphCallCount = 0;
        let patchResult: unknown = 'not-called';
        try {
            view._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: messageId,
                    last_part_index: 0,
                    streaming: true,
                    last_part: { type: 'text', text: '新正文', rendered: '<p>新正文</p>' }
                },
                history
            );
        } finally {
            // mockRestore 会清空调用记录，必须先取值再恢复
            morphCallCount = morphSpy.mock.calls.length;
            patchResult = patchSpy.mock.results[0]?.value ?? 'not-called';
            morphSpy.mockRestore();
            patchSpy.mockRestore();
        }

        // 没有可复用的公共段落时，morph 比整段重建更能保住滚动位置与节点身份
        expect(patchResult).toBe(false);
        expect(morphCallCount).toBe(1);
        expect(view.querySelector('.od-stage-body')).toBe(bodyBefore);
        expect(bodyBefore.textContent).toContain('新正文');
    });

    test('状态行这一项变化时只替换状态行节点', () => {
        const messageId = 'm-status';
        notifySettingChanged({
            locale: 'zh-CN',
            gui_config: { output_mode: 'minimal', gui_reason_display: 'inline' }
        });
        const view = createView(messageId);
        const history = view.querySelector('#taskview-chat-history');
        const parts = [
            { type: 'reasoning', rendered: '先想一下' },
            { type: 'text', rendered: '<p>正文</p>' },
            { type: 'tool_call', toolcalls: [{ id: 'call-a', tool_name: 'bash', status: 'running' }] }
        ];
        view.handleAssistantReplace({ task_status: 'running', message_id: messageId, parts });

        const flow = view.querySelector('.od-assistant-output-flow');
        const statusBefore = flow.querySelector('.od-running-status');
        const bodyBefore = flow.querySelector('.od-stage-body');
        expect(statusBefore).not.toBeNull();
        expect(bodyBefore).not.toBeNull();

        const morphSpy = jest.spyOn(TaskViewClass, 'morphDomChildren');
        let morphCallCount = 0;
        try {
            view._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: messageId,
                    last_part_index: 2,
                    streaming: true,
                    last_part: {
                        type: 'tool_call',
                        toolcalls: [{ id: 'call-b', tool_name: 'readFile', status: 'running' }]
                    }
                },
                history
            );
        } finally {
            // mockRestore 会清空调用记录，必须先取值再恢复
            morphCallCount = morphSpy.mock.calls.length;
            morphSpy.mockRestore();
        }

        expect(morphCallCount).toBe(0);
        // 正文节点不参与重建
        expect(flow.querySelector('.od-stage-body')).toBe(bodyBefore);
        // 状态行被替换为新的工具状态
        const statusAfter = flow.querySelector('.od-running-status');
        expect(statusAfter).not.toBeNull();
        expect(statusAfter).not.toBe(statusBefore);
    });

    test('过程块内新增 entry 时只追加新节点，已有 entry 保持原引用', () => {
        const messageId = 'm-entry-append';
        const view = createView(messageId);
        const history = view.querySelector('#taskview-chat-history');
        view.handleAssistantReplace({
            task_status: 'running',
            message_id: messageId,
            parts: [{ type: 'reasoning', rendered: '第一段思考' }]
        });

        const flow = view.querySelector('.od-assistant-output-flow');
        const firstEntry = flow.querySelector('.od-process-entry');
        expect(firstEntry).not.toBeNull();

        const morphSpy = jest.spyOn(TaskViewClass, 'morphDomChildren');
        let morphCallCount = 0;
        try {
            view._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: messageId,
                    last_part_index: 1,
                    streaming: true,
                    last_part: { type: 'reasoning', streaming: true, rendered: '第二段思考' }
                },
                history
            );
        } finally {
            // mockRestore 会清空调用记录，必须先取值再恢复
            morphCallCount = morphSpy.mock.calls.length;
            morphSpy.mockRestore();
        }

        expect(morphCallCount).toBe(0);
        const entries = [...flow.querySelectorAll('.od-process-entry')];
        expect(entries).toHaveLength(2);
        // 已定型的第一个 entry 不参与重建
        expect(entries[0]).toBe(firstEntry);
        expect(entries[1].querySelector('.reasoning-block-od.reasoning-active')).not.toBeNull();
    });

    test('过程块内末尾 entry 定型时只重建该 entry，前面的 entry 保持原引用', () => {
        const messageId = 'm-entry-update';
        const view = createView(messageId);
        const history = view.querySelector('#taskview-chat-history');
        view.handleAssistantReplace({
            task_status: 'running',
            message_id: messageId,
            parts: [
                { type: 'reasoning', rendered: '第一段思考' },
                { type: 'reasoning', streaming: true, rendered: '第二段思考' }
            ]
        });

        const flow = view.querySelector('.od-assistant-output-flow');
        const entriesBefore = [...flow.querySelectorAll('.od-process-entry')];
        expect(entriesBefore).toHaveLength(2);

        const morphSpy = jest.spyOn(TaskViewClass, 'morphDomChildren');
        let morphCallCount = 0;
        try {
            view._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: messageId,
                    last_part_index: 1,
                    last_part: { type: 'reasoning', rendered: '第二段思考' }
                },
                history
            );
        } finally {
            // mockRestore 会清空调用记录，必须先取值再恢复
            morphCallCount = morphSpy.mock.calls.length;
            morphSpy.mockRestore();
        }

        expect(morphCallCount).toBe(0);
        const entriesAfter = [...flow.querySelectorAll('.od-process-entry')];
        expect(entriesAfter).toHaveLength(2);
        expect(entriesAfter[0]).toBe(entriesBefore[0]);
        // 只有末尾 entry 由流式切到完成态
        expect(entriesAfter[1]).not.toBe(entriesBefore[1]);
        expect(entriesAfter[1].querySelector('.reasoning-block-od.reasoning-completed')).not.toBeNull();

        // entry 级增量后的 DOM 必须与同一份 parts 的全量渲染完全一致
        const storedParts = view._assistantPartsByMessage.get(messageId);
        const fullHtml = view._renderAssistantOutputHtml(storedParts, {
            isRunning: true,
            messageId,
            stampItemKeys: true
        });
        const normalize = (html: string) => html.replace(/data-reasoning-start="\d+"/g, 'data-reasoning-start="0"');
        expect(normalize(flow.outerHTML)).toBe(normalize(fullHtml));
    });

    test('连续多帧 entry 增量后仍与全量渲染完全一致', () => {
        const messageId = 'm-entry-multi';
        const view = createView(messageId);
        const history = view.querySelector('#taskview-chat-history');
        view.handleAssistantReplace({
            task_status: 'running',
            message_id: messageId,
            parts: [{ type: 'reasoning', rendered: '思考一' }]
        });

        const frames = [
            {
                last_part_index: 1,
                streaming: true,
                last_part: { type: 'reasoning', streaming: true, rendered: '思考二' }
            },
            { last_part_index: 1, last_part: { type: 'reasoning', rendered: '思考二' } },
            {
                last_part_index: 2,
                streaming: true,
                last_part: { type: 'reasoning', streaming: true, rendered: '思考三' }
            },
            { last_part_index: 2, last_part: { type: 'reasoning', rendered: '思考三' } }
        ];
        for (const frame of frames) {
            view._renderAssistantProgress({ task_status: 'running', message_id: messageId, ...frame }, history);
        }

        const flow = view.querySelector('.od-assistant-output-flow');
        expect([...flow.querySelectorAll('.od-process-entry')]).toHaveLength(3);
        const storedParts = view._assistantPartsByMessage.get(messageId);
        const fullHtml = view._renderAssistantOutputHtml(storedParts, {
            isRunning: true,
            messageId,
            stampItemKeys: true
        });
        const normalize = (html: string) => html.replace(/data-reasoning-start="\d+"/g, 'data-reasoning-start="0"');
        expect(normalize(flow.outerHTML)).toBe(normalize(fullHtml));
    });

    test('长消息中间项变化只重建该项，其余节点全部保持原引用', () => {
        const messageId = 'm-long-middle';
        const view = createView(messageId);
        const history = view.querySelector('#taskview-chat-history');
        const parts = longParts();
        view.handleAssistantReplace({ task_status: 'running', message_id: messageId, parts });

        const flow = view.querySelector('.od-assistant-output-flow');
        const before = [...flow.children];
        expect(before.length).toBeGreaterThan(50);

        const morphSpy = jest.spyOn(TaskViewClass, 'morphDomChildren');
        let morphCallCount = 0;
        try {
            view._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: messageId,
                    last_part_index: 2,
                    streaming: true,
                    last_part: { type: 'text', rendered: '<p>改过的正文</p>' }
                },
                history
            );
        } finally {
            // mockRestore 会清空调用记录，必须先取值再恢复
            morphCallCount = morphSpy.mock.calls.length;
            morphSpy.mockRestore();
        }

        expect(morphCallCount).toBe(0);
        const after = [...flow.children];
        expect(after).toHaveLength(before.length);
        const replaced = after.filter((element, index) => element !== before[index]);
        expect(replaced).toHaveLength(1);
        expect(replaced[0].textContent).toContain('改过的正文');
    });

    test('含子任务卡的过程块按 entry 增量，归位分支切分后仍与全量渲染一致', () => {
        const messageId = 'm-entry-subtask';
        const view = createView(messageId);
        const history = view.querySelector('#taskview-chat-history');
        view.handleAssistantReplace({
            task_status: 'running',
            message_id: messageId,
            parts: [subtaskPart('call-a', 'running', '第一个子任务'), subtaskPart('call-b', 'running', '第二个子任务')]
        });

        const flow = view.querySelector('.od-assistant-output-flow');
        const entriesBefore = [...flow.querySelectorAll('.od-process-entry')];
        expect(entriesBefore).toHaveLength(2);
        // 归位分支给子任务卡打了稳定 key（说明确实走了 DOM 解析路径）
        expect(entriesBefore[0].querySelector('.subtask-tool')?.getAttribute('data-tool-details-key')).toContain(
            'call-a'
        );

        const morphSpy = jest.spyOn(TaskViewClass, 'morphDomChildren');
        let morphCallCount = 0;
        try {
            view._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: messageId,
                    last_part_index: 1,
                    streaming: true,
                    // 状态迁移到 success：跳过 patchToolCallCards 快路径，进入输出增量
                    last_part: subtaskPart('call-b', 'success', '第二个子任务已完成')
                },
                history
            );
        } finally {
            // mockRestore 会清空调用记录，必须先取值再恢复
            morphCallCount = morphSpy.mock.calls.length;
            morphSpy.mockRestore();
        }

        expect(morphCallCount).toBe(0);
        const entriesAfter = [...flow.querySelectorAll('.od-process-entry')];
        expect(entriesAfter).toHaveLength(2);
        expect(entriesAfter[0]).toBe(entriesBefore[0]);
        expect(entriesAfter[1].textContent).toContain('第二个子任务已完成');

        const storedParts = view._assistantPartsByMessage.get(messageId);
        const fullHtml = view._renderAssistantOutputHtml(storedParts, {
            isRunning: true,
            messageId,
            stampItemKeys: true
        });
        expect(flow.outerHTML).toBe(fullHtml);
    });

    test('过程块根节点即 detail 容器时（运行详情）也能按 entry 增量', () => {
        const view = createView('m-detail-root');
        const entryHtml = (key: string, text: string) =>
            `<div class="od-process-entry" data-od-entry-key="${key}">${text}</div>`;
        // 根节点本身就是 od-process-detail（极简模式展开执行详情时的结构），
        // 末尾带一段缩进空白，顺带验证插入点落在空白之前
        const container = document.createElement('div');
        container.className = 'od-process-detail od-running-process-detail';
        container.innerHTML = `${entryHtml('e0', 'first')}${entryHtml('e1', 'second')}\n`;

        const previousItem = {
            key: 'process-0',
            headHtml: 'HEAD',
            tailHtml: 'TAIL',
            entries: [
                { key: 'e0', html: entryHtml('e0', 'first') },
                { key: 'e1', html: entryHtml('e1', 'second') }
            ]
        };
        const nextItem = {
            ...previousItem,
            entries: [
                { key: 'e0', html: entryHtml('e0', 'first') },
                { key: 'e1', html: entryHtml('e1', 'second-updated') }
            ]
        };

        const before = [...container.querySelectorAll('.od-process-entry')];
        const applied = view._tryPatchProcessEntries(container, previousItem, nextItem);

        expect(applied).toBe(true);
        const after = [...container.querySelectorAll('.od-process-entry')];
        expect(after).toHaveLength(2);
        expect(after[0]).toBe(before[0]);
        expect(after[1]).not.toBe(before[1]);
        expect(after[1].textContent).toBe('second-updated');
    });

    test('长过程块末尾 entry 变化只重建该 entry', () => {
        const messageId = 'm-long-entries';
        const view = createView(messageId);
        const history = view.querySelector('#taskview-chat-history');
        const parts: any[] = [];
        for (let index = 0; index < 20; index += 1) {
            parts.push({ type: 'reasoning', rendered: `第 ${index} 段思考` });
        }
        parts.push({ type: 'reasoning', streaming: true, rendered: '最后一段思考' });
        view.handleAssistantReplace({ task_status: 'running', message_id: messageId, parts });

        const flow = view.querySelector('.od-assistant-output-flow');
        const entriesBefore = [...flow.querySelectorAll('.od-process-entry')];
        expect(entriesBefore).toHaveLength(21);

        const morphSpy = jest.spyOn(TaskViewClass, 'morphDomChildren');
        let morphCallCount = 0;
        try {
            view._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: messageId,
                    last_part_index: 20,
                    last_part: { type: 'reasoning', rendered: '最后一段思考' }
                },
                history
            );
        } finally {
            // mockRestore 会清空调用记录，必须先取值再恢复
            morphCallCount = morphSpy.mock.calls.length;
            morphSpy.mockRestore();
        }

        expect(morphCallCount).toBe(0);
        const entriesAfter = [...flow.querySelectorAll('.od-process-entry')];
        expect(entriesAfter).toHaveLength(21);
        const replaced = entriesAfter.filter((element, index) => element !== entriesBefore[index]);
        // 21 个 entry 的过程块里只有一个 entry 变化
        expect(replaced).toHaveLength(1);
    });
    test('过程块外壳变化（展开态）时回退整块重建，不做 entry 增量', () => {
        const messageId = 'm-shell-change';
        notifySettingChanged({
            locale: 'zh-CN',
            gui_config: { output_mode: 'minimal', gui_reason_display: 'inline' }
        });
        const view = createView(messageId);
        const history = view.querySelector('#taskview-chat-history');
        view.handleAssistantReplace({
            task_status: 'running',
            message_id: messageId,
            parts: [subtaskPart('call-a', 'running', '子任务 A'), { type: 'text', rendered: '<p>阶段正文</p>' }]
        });

        const flow = view.querySelector('.od-assistant-output-flow');
        const segmentBefore = flow.querySelector('.od-process-segment') as HTMLElement;
        expect(segmentBefore).not.toBeNull();
        expect(segmentBefore.classList.contains('is-expanded')).toBe(false);
        const entryBefore = flow.querySelector('.od-process-entry');

        // 模拟用户展开过程块：DOM 上的 aria-expanded 会被 _collectDisclosureState 捕获，
        // 下一帧的外壳（section class + detail class）随之变化
        segmentBefore.querySelector('[data-process-toggle]')?.setAttribute('aria-expanded', 'true');

        view._renderAssistantProgress(
            {
                task_status: 'running',
                message_id: messageId,
                last_part_index: 0,
                streaming: true,
                // 状态迁移到 success：跳过 patchToolCallCards 快路径，进入输出增量
                last_part: subtaskPart('call-a', 'success', '子任务 A 更新')
            },
            history
        );

        const segmentAfter = flow.querySelector('.od-process-segment') as HTMLElement;
        // 外壳变了，整个过程块重建（entry 容器身份不复用），但内容与展开态都正确
        expect(segmentAfter).not.toBe(segmentBefore);
        expect(segmentAfter.classList.contains('is-expanded')).toBe(true);
        expect(flow.querySelector('.od-process-entry')).not.toBe(entryBefore);
        expect(flow.textContent).toContain('子任务 A 更新');
    });
    test('多步流式序列每一步都与全量渲染完全一致', () => {
        const messageId = 'm-sequence';
        const view = createView(messageId);
        const history = view.querySelector('#taskview-chat-history');
        view.handleAssistantReplace({
            task_status: 'running',
            message_id: messageId,
            parts: [{ type: 'reasoning', rendered: '思考一' }]
        });

        const steps: Array<Record<string, any>> = [
            // entry 追加：新的一段流式思考
            {
                last_part_index: 1,
                streaming: true,
                last_part: { type: 'reasoning', streaming: true, rendered: '思考二' }
            },
            // entry 定型
            { last_part_index: 1, last_part: { type: 'reasoning', rendered: '思考二' } },
            // entry 追加：工具卡
            { last_part_index: 2, last_part: toolCallPart(99) },
            // item 追加：正文开始流式
            { last_part_index: 3, streaming: true, last_part: { type: 'text', text: '正文', rendered: '<p>正文</p>' } },
            // text 快路径继续流式
            {
                last_part_index: 3,
                streaming: true,
                last_part: { type: 'text', text: '正文续', rendered: '<p>正文续</p>' }
            },
            // 新 process item：第二段思考
            {
                last_part_index: 4,
                streaming: true,
                last_part: { type: 'reasoning', streaming: true, rendered: '思考三' }
            },
            { last_part_index: 4, last_part: { type: 'reasoning', rendered: '思考三' } },
            { last_part_index: 5, last_part: toolCallPart(100) }
        ];

        const normalize = (html: string) => html.replace(/data-reasoning-start="\d+"/g, 'data-reasoning-start="0"');
        const flow = view.querySelector('.od-assistant-output-flow');

        const morphSpy = jest.spyOn(TaskViewClass, 'morphDomChildren');
        let morphCallCount = 0;
        try {
            steps.forEach((step, stepIndex) => {
                view._renderAssistantProgress({ task_status: 'running', message_id: messageId, ...step }, history);
                // 流式光标是渲染后追加的瞬时装饰，不属于输出结构
                view.querySelectorAll('.stream-cursor').forEach((el: Element) => el.remove());
                const storedParts = view._assistantPartsByMessage.get(messageId);
                const fullHtml = view._renderAssistantOutputHtml(storedParts, {
                    isRunning: true,
                    messageId,
                    stampItemKeys: true
                });
                expect({ step: stepIndex, html: normalize(flow.outerHTML) }).toEqual({
                    step: stepIndex,
                    html: normalize(fullHtml)
                });
            });
        } finally {
            morphCallCount = morphSpy.mock.calls.length;
            morphSpy.mockRestore();
        }
        // 整个序列不应退化成整条消息的 morph
        expect(morphCallCount).toBe(0);
    });

    test('存在上下文压缩边界时禁用增量，并正确插入边界标记', () => {
        const messageId = 'm-compact';
        const view = createView(messageId);
        const history = view.querySelector('#taskview-chat-history');
        view._historyMessages = [
            {
                role: 'compact_separator',
                kept_anchor_message_id: messageId,
                kept_anchor_start_part_index: 1
            }
        ];

        view.handleAssistantReplace({
            task_status: 'running',
            message_id: messageId,
            parts: [
                { type: 'reasoning', rendered: '边界之前' },
                { type: 'reasoning', rendered: '边界之后' }
            ]
        });

        const flow = view.querySelector('.od-assistant-output-flow');
        // 边界标记插在对应 part 的 entry 容器之前
        const boundary = flow.querySelector('.od-compact-boundary');
        expect(boundary).not.toBeNull();
        const boundaryEntry = [...flow.querySelectorAll('.od-process-entry')].find(
            (el) => el.getAttribute('data-output-part-index') === '1'
        );
        expect(boundaryEntry).not.toBeNull();
        expect(boundaryEntry.previousElementSibling?.classList.contains('od-compact-boundary')).toBe(true);

        // 带边界的消息不做增量：计划不保留，后续快照走全量渲染
        expect(view._assistantOutputPlanByMessage.has(messageId)).toBe(false);

        const morphSpy = jest.spyOn(TaskViewClass, 'morphDomChildren');
        let morphCallCount = 0;
        try {
            view._renderAssistantProgress(
                {
                    task_status: 'running',
                    message_id: messageId,
                    last_part_index: 1,
                    streaming: true,
                    last_part: { type: 'reasoning', streaming: true, rendered: '边界之后更新' }
                },
                history
            );
        } finally {
            morphCallCount = morphSpy.mock.calls.length;
            morphSpy.mockRestore();
        }

        expect(morphCallCount).toBe(1);
        expect(flow.textContent).toContain('边界之后更新');
        expect(flow.querySelector('.od-compact-boundary')).not.toBeNull();
    });
});
