import { conversationOptions } from '../../../main/applications/todomgr/renderer/conversation.js';
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { confirmModalMockShim } from '../../confirmModalMock.js';

/**
 * 消息下方 hover 菜单里的"继续对话"语义：
 * - 用户消息："从这里继续对话"（回退到这条消息并重新执行）与"在任务尾部再次发送本消息"（末尾重发）
 *   必须是两个图标与文案都不同的动作，不能再共用"重新生成"的回环箭头；
 * - 助手消息：在"重新生成"之后追加"从这里继续对话"，点击后按 messageId 让主进程截断其后内容
 *   并注入一条用户不可见的内部用户消息，新回复接在这条回复后面。
 * - "重新生成"要跳过 internal 消息，回退到最近一条用户可见的用户消息。
 */
describe('task-view 消息菜单的继续对话动作', () => {
    // 本文件覆盖错误路径：产品代码在 catch 里 console.error（如 "Failed to continue conversation"），
    // 测试校验的是 UI 行为与通知内容，不需要这些日志污染输出。
    let consoleErrorSpy: jest.SpiedFunction<typeof console.error>;
    beforeEach(() => {
        consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => {
        consoleErrorSpy.mockRestore();
    });
    let TaskViewClass: any;
    let windowRef: any;
    let submitMock: jest.Mock;
    let continueMock: jest.Mock;
    let rewindMock: jest.Mock;
    let notifyMock: jest.Mock;
    let notifySettingChanged: (setting: unknown) => void;

    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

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
        const localeModule: any = await import('../../../renderer/locale.ts');
        notifySettingChanged = localeModule.notifyRendererSettingChanged;
    });

    beforeEach(() => {
        // 语言是模块级状态：每个用例开始时回到中文，避免英文用例的词条缓存串到后面的断言
        notifySettingChanged({ locale: 'zh-CN', resolved_locale: 'zh-CN' });
        submitMock = jest.fn(async () => ({ status: 'ok' }));
        continueMock = jest.fn(async () => ({ status: 'ok' }));
        rewindMock = jest.fn(async () => ({ removedCount: 0, resubmitted: true, userMessageText: '' }));
        notifyMock = jest.fn();
        (windowRef as any).taskManagerAPI = {
            submitMessage: submitMock,
            continueFromMessage: continueMock,
            rewindToUserMessage: rewindMock
        };
        (windowRef as any).notificationAPI = { sendNotification: notifyMock };
    });

    const createdViews: any[] = [];

    afterEach(() => {
        // 视图没挂到 document 上，不会走 disconnectedCallback，抑制计时器与确认卡片监听得手动清
        for (const view of createdViews.splice(0)) {
            clearTimeout(view._msgMenuSuppressTimer);
            view._removeLeavingMsgConfirmCard?.();
            view._dismissMsgConfirmCard?.(true);
        }
    });

    function createTaskView() {
        const taskView: any = new TaskViewClass();
        taskView.task_id = 'task-continue';
        createdViews.push(taskView);
        taskView.reload = jest.fn(async () => undefined);
        taskView.forceScrollToEnd = jest.fn();
        taskView.addEventListener('click', (event: Event) => taskView._handleMsgActionClick(event));
        return taskView;
    }

    /** 渲染一条带 hover 菜单的消息，返回其按钮的 data-action 序列。 */
    function mountMetaRow(taskView: any, role: string, messageId: string) {
        const holder = document.createElement('div');
        holder.innerHTML = TaskViewClass.buildMsgMetaRow(role, 1700000000000, messageId);
        taskView.appendChild(holder);
        return holder;
    }

    const actionSeq = (root: any) =>
        Array.from(root.querySelectorAll('[data-action]')).map((el: any) => el.dataset.action);

    test('自动化回复不提供分支对话', () => {
        const view = createTaskView();
        Object.assign(view, conversationOptions({ id: 'run', automationId: 'daily' }));
        const metadata = { execution: { finishAt: Date.now() } };
        const html = view.renderAssistantMessage({ message_id: 'a', metadata, content: [] });
        expect(html).toContain('data-action="copy"');
        expect(html).not.toContain('data-action="fork"');
    });

    test('助手消息在"重新生成"之后追加"从这里继续对话"', () => {
        const taskView = createTaskView();
        const holder = mountMetaRow(taskView, 'assistant', 'a1');

        expect(actionSeq(holder)).toEqual(['copy', 'regenerate', 'continue', 'fork']);

        const continueBtn = holder.querySelector('[data-action="continue"]') as HTMLElement;
        expect(continueBtn.querySelector('.od-msg-action-label')?.textContent).toBe('从这里继续对话');
        // 圆圈右箭头：既不是"重新生成"的回环箭头，也不是"再次发送"的纸飞机
        expect(continueBtn.querySelector('svg circle')?.getAttribute('r')).toBe('10');
        // 助手消息的"继续"会删掉后续内容，提示必须说清楚
        expect(continueBtn.getAttribute('title')).toBe('删除这条回复之后的内容，然后接着往下写');
    });

    test('用户消息的"从这里继续对话"与"在任务尾部再次发送本消息"文案与图标都不同', () => {
        const taskView = createTaskView();
        const holder = mountMetaRow(taskView, 'user', 'u1');

        expect(actionSeq(holder)).toEqual(['copy', 'edit', 'resubmit', 'resend']);

        const resubmitBtn = holder.querySelector('[data-action="resubmit"]') as HTMLElement;
        const resendBtn = holder.querySelector('[data-action="resend"]') as HTMLElement;
        expect(resubmitBtn.querySelector('.od-msg-action-label')?.textContent).toBe('从这里继续对话');
        expect(resendBtn.querySelector('.od-msg-action-label')?.textContent).toBe('在任务尾部再次发送本消息');
        // 继续对话用"圆圈右箭头"，再次发送仍是纸飞机
        expect(resubmitBtn.querySelector('svg circle')?.getAttribute('r')).toBe('10');
        expect(resendBtn.querySelector('svg path')?.getAttribute('d')).toBe('m22 2-7 20-4-9-9-4Z');
    });

    test('点击"从这里继续对话"带着被点击的消息 id 发起接续并刷新对话', async () => {
        const taskView = createTaskView();
        const holder = mountMetaRow(taskView, 'assistant', 'a2');

        (holder.querySelector('[data-action="continue"]') as HTMLElement).dispatchEvent(
            new windowRef.Event('click', { bubbles: true })
        );
        await flush();

        // 非链尾消息由主进程按 messageId 截断后续内容，渲染层不再自己拼提示文案
        expect(continueMock).toHaveBeenCalledWith('task-continue', 'a2');
        expect(submitMock).not.toHaveBeenCalled();
        expect(taskView.reload).toHaveBeenCalledTimes(1);
        expect(taskView.forceScrollToEnd).toHaveBeenCalledTimes(1);
        expect(notifyMock).not.toHaveBeenCalled();
    });

    test('接续失败时提示错误，不静默丢掉这次点击', async () => {
        // preload 在 status !== 'ok' 时直接抛错
        continueMock.mockRejectedValueOnce(new Error('message a1 not found'));
        const taskView = createTaskView();
        const holder = mountMetaRow(taskView, 'assistant', 'a1');

        (holder.querySelector('[data-action="continue"]') as HTMLElement).dispatchEvent(
            new windowRef.Event('click', { bubbles: true })
        );
        await flush();

        expect(notifyMock).toHaveBeenCalledTimes(1);
        expect(notifyMock.mock.calls[0][3]).toBe('message a1 not found');
        expect(taskView.reload).not.toHaveBeenCalled();
        // 失败后立刻恢复菜单，用户可以直接重试
        expect(taskView.classList.contains('od-msg-menu-suppressed')).toBe(false);
    });

    test('点击继续对话立刻收起菜单，reload 完成后立即恢复可展开', async () => {
        const taskView = createTaskView();
        const holder = mountMetaRow(taskView, 'assistant', 'a1');
        expect(taskView.classList.contains('od-msg-menu-suppressed')).toBe(false);

        (holder.querySelector('[data-action="continue"]') as HTMLElement).dispatchEvent(
            new windowRef.Event('click', { bubbles: true })
        );

        // 同步生效：此刻 continueFromMessage 还挂在 pending，菜单必须已经收起
        expect(taskView.classList.contains('od-msg-menu-suppressed')).toBe(true);

        await flush();

        // 不支持固定时长抑制：reload 一结束就恢复，慢回合不会让菜单过期提前展开
        expect(taskView.classList.contains('od-msg-menu-suppressed')).toBe(false);
    });

    test('兜底超时后菜单恢复可展开（reload 卡住时不会永久不可用）', () => {
        jest.useFakeTimers();
        try {
            const taskView = createTaskView();
            taskView._suppressMsgHoverMenus();
            expect(taskView.classList.contains('od-msg-menu-suppressed')).toBe(true);

            jest.advanceTimersByTime(4900);
            expect(taskView.classList.contains('od-msg-menu-suppressed')).toBe(true);

            jest.advanceTimersByTime(200);
            expect(taskView.classList.contains('od-msg-menu-suppressed')).toBe(false);
        } finally {
            jest.useRealTimers();
        }
    });

    /**
     * 回归："重新生成"必须回退到最近一条用户可见的用户消息。
     * "从这里继续对话"注入的 internal 提示对用户不可见，重跑它既没有入口可解释，
     * 也会让重跑看起来是从一条不存在的消息开始的。
     */
    test('重新生成跳过 internal 消息，回退到上一条可见用户消息', async () => {
        const taskView = createTaskView();
        taskView._historyMessages = [
            { role: 'user', message_id: 'u1', content: [{ type: 'text', text: '帮我看下报错' }] },
            { role: 'assistant', message_id: 'a1', content: [{ type: 'text', text: '第一段结论' }] },
            { role: 'user', message_id: 'u2', internal: true, content: [{ type: 'text', text: '继续对话' }] },
            { role: 'assistant', message_id: 'a2', content: [{ type: 'text', text: '补充结论' }] }
        ];

        await taskView._handleRegenerateMessage('a2');

        expect(rewindMock).toHaveBeenCalledWith('task-continue', 'u1', { resubmit: true });
    });

    test('前面没有可见用户消息时，重新生成不发起任何回退', async () => {
        const taskView = createTaskView();
        taskView._historyMessages = [
            { role: 'user', message_id: 'u2', internal: true, content: [{ type: 'text', text: '继续对话' }] },
            { role: 'assistant', message_id: 'a2', content: [{ type: 'text', text: '补充结论' }] }
        ];

        await taskView._handleRegenerateMessage('a2');

        expect(rewindMock).not.toHaveBeenCalled();
    });

    const clickElement = (el: Element) => {
        el.dispatchEvent(new windowRef.Event('click', { bubbles: true, cancelable: true }));
    };
    const mousedownOn = (el: Element) => {
        el.dispatchEvent(new windowRef.Event('mousedown', { bubbles: true, cancelable: true }));
    };
    const pressEscape = () => {
        const event = new windowRef.Event('keydown', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'key', { value: 'Escape' });
        document.dispatchEvent(event);
    };
    const finishCardLeave = (card: Element | null) => {
        card?.dispatchEvent(new windowRef.Event('animationend'));
    };

    test('点击"重新生成"先在按钮上方展开确认卡片，不立刻丢弃后续消息', () => {
        const taskView = createTaskView();
        const holder = mountMetaRow(taskView, 'assistant', 'a1');

        clickElement(holder.querySelector('[data-action="regenerate"]') as Element);

        const card = holder.querySelector('.od-msg-confirm-card') as HTMLElement | null;
        expect(card).not.toBeNull();
        expect(card?.parentElement?.classList.contains('od-msg-meta-row')).toBe(true);
        expect(card?.textContent).toContain('已有消息会被覆盖，是否继续？');
        expect(
            Array.from(card?.querySelectorAll('.od-msg-confirm-btn') || []).map((el: any) => el.textContent)
        ).toEqual(['取消', '继续']);
        expect(rewindMock).not.toHaveBeenCalled();
        expect(taskView.classList.contains('od-msg-menu-suppressed')).toBe(false);
    });

    test('用户消息"从这里继续对话"确认后才回退并重新执行', async () => {
        const taskView = createTaskView();
        const holder = mountMetaRow(taskView, 'user', 'u1');

        clickElement(holder.querySelector('[data-action="resubmit"]') as Element);
        expect(holder.querySelector('.od-msg-confirm-card')).not.toBeNull();
        expect(rewindMock).not.toHaveBeenCalled();

        const card = holder.querySelector('.od-msg-confirm-card');
        clickElement(card?.querySelector('[data-confirm-choice="continue"]') as Element);
        finishCardLeave(card);
        await flush();

        expect(rewindMock).toHaveBeenCalledWith('task-continue', 'u1', { resubmit: true });
        expect(taskView.reload).toHaveBeenCalledTimes(1);
        expect(holder.querySelector('.od-msg-confirm-card')).toBeNull();
    });

    test('确认"重新生成"后回退到上一条用户消息', async () => {
        const taskView = createTaskView();
        taskView._historyMessages = [
            { role: 'user', message_id: 'u1', content: [{ type: 'text', text: '帮我看下报错' }] },
            { role: 'assistant', message_id: 'a1', content: [{ type: 'text', text: '第一段结论' }] }
        ];
        const holder = mountMetaRow(taskView, 'assistant', 'a1');

        clickElement(holder.querySelector('[data-action="regenerate"]') as Element);
        const card = holder.querySelector('.od-msg-confirm-card');
        clickElement(card?.querySelector('[data-confirm-choice="continue"]') as Element);
        finishCardLeave(card);
        await flush();

        expect(rewindMock).toHaveBeenCalledWith('task-continue', 'u1', { resubmit: true });
        expect(taskView.reload).toHaveBeenCalledTimes(1);
    });

    test('点击确认卡片"取消"后播放退场动画再移除，不执行动作', () => {
        const taskView = createTaskView();
        const holder = mountMetaRow(taskView, 'assistant', 'a1');

        clickElement(holder.querySelector('[data-action="regenerate"]') as Element);
        const card = holder.querySelector('.od-msg-confirm-card') as HTMLElement | null;
        clickElement(card?.querySelector('[data-confirm-choice="cancel"]') as Element);

        expect(card?.classList.contains('od-msg-confirm-card--leaving')).toBe(true);
        expect(holder.querySelector('.od-msg-confirm-card')).not.toBeNull();
        finishCardLeave(card);
        expect(holder.querySelector('.od-msg-confirm-card')).toBeNull();
        expect(rewindMock).not.toHaveBeenCalled();
        expect(taskView.classList.contains('od-msg-menu-suppressed')).toBe(false);
    });

    test('点击卡片外部视为取消', () => {
        const taskView = createTaskView();
        const holder = mountMetaRow(taskView, 'assistant', 'a1');

        clickElement(holder.querySelector('[data-action="regenerate"]') as Element);
        const card = holder.querySelector('.od-msg-confirm-card');
        expect(card).not.toBeNull();

        mousedownOn(document.body);

        expect(card?.classList.contains('od-msg-confirm-card--leaving')).toBe(true);
        finishCardLeave(card);
        expect(holder.querySelector('.od-msg-confirm-card')).toBeNull();
        expect(rewindMock).not.toHaveBeenCalled();
    });

    test('按 Esc 视为取消', () => {
        const taskView = createTaskView();
        const holder = mountMetaRow(taskView, 'assistant', 'a1');

        clickElement(holder.querySelector('[data-action="regenerate"]') as Element);
        const card = holder.querySelector('.od-msg-confirm-card');
        expect(card).not.toBeNull();

        pressEscape();

        expect(card?.classList.contains('od-msg-confirm-card--leaving')).toBe(true);
        finishCardLeave(card);
        expect(holder.querySelector('.od-msg-confirm-card')).toBeNull();
        expect(rewindMock).not.toHaveBeenCalled();
    });

    test('非最后一条助手消息的"从这里继续对话"先确认再执行', async () => {
        const taskView = createTaskView();
        taskView._historyMessages = [
            { role: 'user', message_id: 'u1', content: [{ type: 'text', text: '问题' }] },
            { role: 'assistant', message_id: 'a1', content: [{ type: 'text', text: '回答' }] },
            { role: 'user', message_id: 'u2', content: [{ type: 'text', text: '追问' }] }
        ];
        const holder = mountMetaRow(taskView, 'assistant', 'a1');

        clickElement(holder.querySelector('[data-action="continue"]') as Element);
        const card = holder.querySelector('.od-msg-confirm-card');
        expect(card).not.toBeNull();
        expect(continueMock).not.toHaveBeenCalled();

        clickElement(card?.querySelector('[data-confirm-choice="continue"]') as Element);
        finishCardLeave(card);
        await flush();

        expect(continueMock).toHaveBeenCalledWith('task-continue', 'a1');
        expect(taskView.reload).toHaveBeenCalledTimes(1);
    });

    test('最后一条助手消息的"从这里继续对话"不弹确认直接执行', async () => {
        const taskView = createTaskView();
        taskView._historyMessages = [
            { role: 'user', message_id: 'u1', content: [{ type: 'text', text: '问题' }] },
            { role: 'assistant', message_id: 'a1', content: [{ type: 'text', text: '回答' }] }
        ];
        const holder = mountMetaRow(taskView, 'assistant', 'a1');

        clickElement(holder.querySelector('[data-action="continue"]') as Element);

        expect(holder.querySelector('.od-msg-confirm-card')).toBeNull();
        await flush();
        expect(continueMock).toHaveBeenCalledWith('task-continue', 'a1');
    });

    test('确认卡片打开期间触发它的工具栏常驻显示，取消后解除', () => {
        const taskView = createTaskView();
        const holder = mountMetaRow(taskView, 'assistant', 'a1');
        const menu = holder.querySelector('.od-msg-hover-menu') as Element;

        clickElement(holder.querySelector('[data-action="regenerate"]') as Element);
        expect(menu.classList.contains('od-msg-hover-menu--confirm-open')).toBe(true);

        const card = holder.querySelector('.od-msg-confirm-card');
        clickElement(card?.querySelector('[data-confirm-choice="cancel"]') as Element);
        expect(menu.classList.contains('od-msg-hover-menu--confirm-open')).toBe(false);
        finishCardLeave(card);
        expect(holder.querySelector('.od-msg-confirm-card')).toBeNull();
    });

    test('确认执行动作后也解除工具栏常驻显示', async () => {
        const taskView = createTaskView();
        const holder = mountMetaRow(taskView, 'assistant', 'a1');
        const menu = holder.querySelector('.od-msg-hover-menu') as Element;

        clickElement(holder.querySelector('[data-action="regenerate"]') as Element);
        const card = holder.querySelector('.od-msg-confirm-card');
        clickElement(card?.querySelector('[data-confirm-choice="continue"]') as Element);
        finishCardLeave(card);
        await flush();

        expect(menu.classList.contains('od-msg-hover-menu--confirm-open')).toBe(false);
    });

    test('找不到 meta row 锚点时退回直接执行动作，不吞掉点击', async () => {
        const taskView = createTaskView();
        const holder = document.createElement('div');
        holder.innerHTML =
            '<button class="od-msg-action-btn" type="button" data-action="continue" data-message-id="a1">继续</button>';
        taskView.appendChild(holder);

        clickElement(holder.querySelector('[data-action="continue"]') as Element);
        await flush();

        expect(holder.querySelector('.od-msg-confirm-card')).toBeNull();
        expect(continueMock).toHaveBeenCalledWith('task-continue', 'a1');
        expect(taskView.reload).toHaveBeenCalledTimes(1);
    });

    test('历史整窗重绘前关闭确认卡片并摘掉全局监听', () => {
        const taskView = createTaskView();
        const history = document.createElement('div');
        history.id = 'taskview-chat-history';
        taskView.appendChild(history);
        const holder = mountMetaRow(taskView, 'assistant', 'a1');

        clickElement(holder.querySelector('[data-action="regenerate"]') as Element);
        expect(taskView._msgConfirmCard).not.toBeNull();
        expect(taskView._msgConfirmKeydownHandler).not.toBeNull();

        taskView._renderInitialHistoryWindow([], {});

        expect(taskView._msgConfirmCard).toBeNull();
        expect(taskView._msgConfirmKeydownHandler).toBeNull();
        expect(taskView._msgConfirmOutsideHandler).toBeNull();
        expect(holder.querySelector('.od-msg-confirm-card')).toBeNull();
    });
});
