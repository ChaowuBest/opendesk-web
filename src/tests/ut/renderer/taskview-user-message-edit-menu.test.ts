import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { confirmModalMockShim } from '../../confirmModalMock.js';

/**
 * 编辑已存在的用户消息时，消息下方菜单不应再出现"复制/编辑"等动作，
 * 而应换成一个常驻高亮（不随鼠标移出折叠）的"发送并重新执行"按钮，
 * 其点击行为与编辑态下敲回车完全一致。
 */
describe('task-view user message edit menu', () => {
    // 本文件覆盖错误路径：产品代码在 catch 里 console.error（如 "Failed to continue conversation"），
    // 测试校验的是 UI 行为与通知内容，不需要这些日志污染输出。
    let consoleErrorSpy: jest.SpiedFunction<typeof console.error>;
    const taskViews: any[] = [];
    beforeEach(() => {
        consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => {
        for (const taskView of taskViews.splice(0)) taskView._activeUserMessageEdit?.close();
        consoleErrorSpy.mockRestore();
    });
    let TaskViewClass: any;
    let windowRef: any;
    let confirmMock: jest.Mock;
    let rewindMock: jest.Mock;
    let notifyMock: jest.Mock;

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
            // linkedom 未实现 CSS.escape，消息查询选择器依赖它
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
        // linkedom 的 textarea 没有选区 API，编辑态会调用它把光标放到末尾
        (window.HTMLTextAreaElement.prototype as any).setSelectionRange = () => undefined;

        confirmMock = jest.fn(async () => true);
        await jest.unstable_mockModule('../../../renderer/components/confirmModal.ts', () =>
            confirmModalMockShim({ showConfirmModal: confirmMock })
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

    beforeEach(() => {
        confirmMock.mockClear();
        notifyMock = jest.fn();
        rewindMock = jest.fn(async () => undefined);
        (windowRef as any).taskManagerAPI = { rewindToUserMessage: rewindMock };
        (windowRef as any).notificationAPI = { sendNotification: notifyMock };
    });

    /** 渲染一条带 meta row（含 hover 菜单）的用户消息，返回容器。 */
    function renderUserMessageInto(taskView: any, messageId = 'u1', text = '原始内容') {
        const holder = document.createElement('div');
        holder.innerHTML = taskView.renderUserMessage({
            role: 'user',
            message_id: messageId,
            timestamp: 1700000000000,
            rawText: text,
            content: [{ type: 'text', text, rendered: text }]
        });
        taskView.appendChild(holder);
        return holder.querySelector(`#user-msg-${messageId}`) as HTMLElement;
    }

    function createTaskView() {
        const taskView: any = new TaskViewClass();
        taskView.task_id = 'task-edit-menu';
        taskView.reload = jest.fn(async () => undefined);
        taskViews.push(taskView);
        return taskView;
    }

    /** 模拟用户输入：写值并触发 input，让"发送并重新执行"的 disabled 状态同步。 */
    function typeInto(textarea: HTMLTextAreaElement, value: string) {
        textarea.value = value;
        textarea.dispatchEvent(new windowRef.Event('input', { bubbles: true }));
    }

    test('编辑态菜单只保留常驻高亮的"发送并重新执行"，点击行为等同回车', async () => {
        const taskView = createTaskView();
        const container = renderUserMessageInto(taskView);

        const menu = container.querySelector('.od-msg-hover-menu') as HTMLElement;
        expect(menu.querySelector('[data-action="copy"]')).not.toBeNull();

        taskView._handleEditUserMessage('u1');

        expect(menu.classList.contains('od-msg-hover-menu--pinned')).toBe(true);
        // 未改动时只有"发送并重新执行"可见，"取消编辑"虽在 DOM 里但被 hidden 收起
        const visibleBtns = Array.from(menu.querySelectorAll('.od-msg-action-btn')).filter(
            (btn) => !(btn as HTMLButtonElement).hidden
        );
        expect(visibleBtns).toHaveLength(1);
        expect(visibleBtns[0].classList.contains('od-msg-action-btn--send-again')).toBe(true);
        expect(menu.querySelector('[data-action="copy"]')).toBeNull();
        expect(menu.querySelector('[data-action="edit"]')).toBeNull();

        const sendAgainBtn = menu.querySelector('.od-msg-action-btn--send-again') as HTMLElement;
        expect(sendAgainBtn).not.toBeNull();
        expect(sendAgainBtn.querySelector('.od-msg-action-label')?.textContent).toBe('发送并重新执行');
        // 图标与"发送并重新执行"一致（paper-plane 路径）
        expect(sendAgainBtn.querySelector('svg path')?.getAttribute('d')).toBe('m22 2-7 20-4-9-9-4Z');
        expect(container.querySelector('.od-user-msg')?.classList.contains('od-user-msg-editing')).toBe(true);

        await flush();

        const textarea = container.querySelector('.od-user-msg-editor') as HTMLTextAreaElement;
        typeInto(textarea, '改后的内容');
        expect((sendAgainBtn as HTMLButtonElement).disabled).toBe(false);

        // 真实交互：先 mousedown 再 click，mousedown 不能把编辑态提前撤掉
        sendAgainBtn.dispatchEvent(new windowRef.Event('mousedown', { bubbles: true }));
        expect(container.querySelector('.od-user-msg-editor')).not.toBeNull();

        sendAgainBtn.dispatchEvent(new windowRef.Event('click', { bubbles: true }));
        await flush();

        expect(confirmMock).toHaveBeenCalledTimes(1);
        expect(rewindMock).toHaveBeenCalledWith('task-edit-menu', 'u1', {
            resubmit: true,
            overrideMessageText: '改后的内容'
        });
        expect(taskView.reload).toHaveBeenCalledTimes(1);

        // 提交后退出编辑态，原菜单恢复
        expect(menu.classList.contains('od-msg-hover-menu--pinned')).toBe(false);
        expect(menu.querySelector('[data-action="copy"]')).not.toBeNull();
        expect(menu.querySelector('[data-action="edit"]')).not.toBeNull();
        expect(container.querySelector('.od-user-msg')?.classList.contains('od-user-msg-editing')).toBe(false);
    });

    test('正文未改动（含清空）时"发送并重新执行"禁用，改动后启用', async () => {
        const taskView = createTaskView();
        const container = renderUserMessageInto(taskView, 'u4');
        taskView._handleEditUserMessage('u4');
        await flush();

        const sendAgainBtn = container.querySelector('.od-msg-action-btn--send-again') as HTMLButtonElement;
        const textarea = container.querySelector('.od-user-msg-editor') as HTMLTextAreaElement;

        // 进入编辑态时内容与原文一致 → 禁用
        expect(sendAgainBtn.disabled).toBe(true);

        typeInto(textarea, '改了一点');
        expect(sendAgainBtn.disabled).toBe(false);

        // 改回原文 → 重新禁用
        typeInto(textarea, '原始内容');
        expect(sendAgainBtn.disabled).toBe(true);

        // 清空 → 仍然禁用（空内容不可提交）
        typeInto(textarea, '   ');
        expect(sendAgainBtn.disabled).toBe(true);
    });

    test('禁用态下点击不会发出请求，也不退出编辑态', async () => {
        const taskView = createTaskView();
        const container = renderUserMessageInto(taskView, 'u5');
        const menu = container.querySelector('.od-msg-hover-menu') as HTMLElement;
        taskView._handleEditUserMessage('u5');
        await flush();

        const sendAgainBtn = menu.querySelector('.od-msg-action-btn--send-again') as HTMLButtonElement;
        expect(sendAgainBtn.disabled).toBe(true);
        // linkedom 的 dispatchEvent 绕过 disabled 的点击抑制，这里验证"即使收到 click 也不提交"
        sendAgainBtn.dispatchEvent(new windowRef.Event('click', { bubbles: true }));
        await flush();

        expect(confirmMock).not.toHaveBeenCalled();
        expect(rewindMock).not.toHaveBeenCalled();
        expect(container.querySelector('.od-user-msg-editor')).not.toBeNull();
        expect(menu.classList.contains('od-msg-hover-menu--pinned')).toBe(true);
    });

    test('确认框取消后保持编辑态与"发送并重新执行"按钮', async () => {
        confirmMock.mockResolvedValueOnce(false);
        const taskView = createTaskView();
        const container = renderUserMessageInto(taskView, 'u3');
        const menu = container.querySelector('.od-msg-hover-menu') as HTMLElement;
        taskView._handleEditUserMessage('u3');
        await flush();

        const textarea = container.querySelector('.od-user-msg-editor') as HTMLTextAreaElement;
        typeInto(textarea, '取消的内容');
        (menu.querySelector('.od-msg-action-btn--send-again') as HTMLElement).dispatchEvent(
            new windowRef.Event('click', { bubbles: true })
        );
        await flush();

        expect(confirmMock).toHaveBeenCalledTimes(1);
        expect(rewindMock).not.toHaveBeenCalled();
        expect(menu.classList.contains('od-msg-hover-menu--pinned')).toBe(true);
        expect(container.querySelector('.od-user-msg-editor')).not.toBeNull();
        expect(textarea.value).toBe('取消的内容');
    });

    test('回车提交与"发送并重新执行"走同一条路径', async () => {
        const taskView = createTaskView();
        const container = renderUserMessageInto(taskView);
        taskView._handleEditUserMessage('u1');
        await flush();

        const textarea = container.querySelector('.od-user-msg-editor') as HTMLTextAreaElement;
        typeInto(textarea, '回车改的内容');
        const enterEvent: any = new windowRef.Event('keydown', { bubbles: true, cancelable: true });
        enterEvent.key = 'Enter';
        enterEvent.shiftKey = false;
        enterEvent.isComposing = false;
        textarea.dispatchEvent(enterEvent);
        await flush();

        expect(confirmMock).toHaveBeenCalledTimes(1);
        expect(rewindMock).toHaveBeenCalledWith('task-edit-menu', 'u1', {
            resubmit: true,
            overrideMessageText: '回车改的内容'
        });
    });

    test('Esc 与点击外部退出编辑态并恢复原菜单', async () => {
        const taskView = createTaskView();
        const container = renderUserMessageInto(taskView, 'u2');
        const menu = container.querySelector('.od-msg-hover-menu') as HTMLElement;
        taskView._handleEditUserMessage('u2');
        await flush();

        expect(menu.classList.contains('od-msg-hover-menu--pinned')).toBe(true);
        const escapeEvent: any = new windowRef.Event('keydown', { bubbles: true, cancelable: true });
        escapeEvent.key = 'Escape';
        (container.querySelector('.od-user-msg-editor') as HTMLTextAreaElement).dispatchEvent(escapeEvent);

        expect(menu.classList.contains('od-msg-hover-menu--pinned')).toBe(false);
        expect(menu.querySelector('.od-msg-action-btn--send-again')).toBeNull();
        expect(menu.querySelector('[data-action="copy"]')).not.toBeNull();
        expect(container.querySelector('.od-user-msg-editor')).toBeNull();

        // 再次进入编辑态后点击外部
        taskView._handleEditUserMessage('u2');
        await flush();
        expect(menu.classList.contains('od-msg-hover-menu--pinned')).toBe(true);

        document.dispatchEvent(new windowRef.Event('mousedown', { bubbles: true }));
        expect(menu.classList.contains('od-msg-hover-menu--pinned')).toBe(false);
        expect(container.querySelector('.od-user-msg-editor')).toBeNull();
        expect(confirmMock).not.toHaveBeenCalled();
    });

    test('编辑态右键不再叠加消息菜单，让编辑框自身的编辑菜单生效', async () => {
        const taskView = createTaskView();
        const container = renderUserMessageInto(taskView, 'u6');
        taskView.addEventListener('contextmenu', (e: any) => taskView._handleChatHistoryContextMenu(e));
        taskView._handleEditUserMessage('u6');
        await flush();

        const textarea = container.querySelector('.od-user-msg-editor') as HTMLTextAreaElement;
        const ev: any = new windowRef.Event('contextmenu', { bubbles: true, cancelable: true });
        textarea.dispatchEvent(ev);

        // 不 preventDefault、不弹消息菜单：事件继续交给注入脚本的编辑菜单
        expect(ev.defaultPrevented).toBe(false);
        expect(document.getElementById('od-user-msg-ctx')).toBeNull();
    });

    test('重复进入编辑态被忽略，退出后正文与菜单完好', async () => {
        const taskView = createTaskView();
        const container = renderUserMessageInto(taskView, 'u7');
        const menu = container.querySelector('.od-msg-hover-menu') as HTMLElement;
        taskView._handleEditUserMessage('u7');
        await flush();

        // 第二次进入（历史路径：右键菜单的"编辑"项）
        taskView._handleEditUserMessage('u7');
        await flush();

        document.dispatchEvent(new windowRef.Event('mousedown', { bubbles: true }));
        await flush();

        expect(container.querySelector('.od-user-msg-editor')).toBeNull();
        expect(container.querySelector('.od-user-msg')?.textContent).toContain('原始内容');
        expect(menu.classList.contains('od-msg-hover-menu--pinned')).toBe(false);
        expect(menu.querySelector('[data-action="edit"]')).not.toBeNull();
        expect(menu.querySelector('[data-action="resend"]')).not.toBeNull();
    });

    test('rewind 失败时提示错误并还原正文', async () => {
        rewindMock.mockRejectedValueOnce(new Error('boom'));
        const taskView = createTaskView();
        const container = renderUserMessageInto(taskView, 'u8');
        taskView._handleEditUserMessage('u8');
        await flush();

        const textarea = container.querySelector('.od-user-msg-editor') as HTMLTextAreaElement;
        typeInto(textarea, '会失败的改动');
        const ev: any = new windowRef.Event('keydown', { bubbles: true, cancelable: true });
        ev.key = 'Enter';
        ev.shiftKey = false;
        ev.isComposing = false;
        textarea.dispatchEvent(ev);
        await flush();

        expect(notifyMock).toHaveBeenCalledTimes(1);
        expect(notifyMock.mock.calls[0][0]).toBe('error');
        expect(taskView.reload).not.toHaveBeenCalled();
        expect(container.querySelector('.od-user-msg-editor')).toBeNull();
        expect(container.querySelector('.od-user-msg')?.textContent).toContain('原始内容');
        const pill = container.querySelector('.od-user-msg-draft-pill') as HTMLButtonElement;
        expect(pill).not.toBeNull();
        taskView._handleDraftPillClick({ target: pill, preventDefault() {}, stopPropagation() {} });
        expect(container.querySelector<HTMLTextAreaElement>('.od-user-msg-editor')?.value).toBe('会失败的改动');
    });

    test('hover 菜单里 resubmit 与 resend 是两条不同文案', () => {
        const taskView = createTaskView();
        const container = renderUserMessageInto(taskView);
        const menu = container.querySelector('.od-msg-hover-menu') as HTMLElement;
        const labelOf = (action: string) =>
            menu.querySelector(`[data-action="${action}"] .od-msg-action-label`)?.textContent;

        // 两者行为相反（截断重跑 / 末尾追加），文案不能撞车
        expect(labelOf('resubmit')).toBe('从这里继续对话');
        expect(labelOf('resend')).toBe('在任务尾部再次发送本消息');
    });

    test('原文带首尾空白时，进入编辑态仍判定为未改动', async () => {
        const taskView = createTaskView();
        const container = renderUserMessageInto(taskView, 'u9', ' 缩进开头的消息  ');
        taskView._handleEditUserMessage('u9');
        await flush();

        // 一字未改，按钮必须保持禁用，否则点一下就截断后续对话重跑
        const sendAgainBtn = container.querySelector('.od-msg-action-btn--send-again') as HTMLButtonElement;
        expect(sendAgainBtn.disabled).toBe(true);
    });

    /**
     * 编辑态因失焦退出时内容不能静默丢失：改动会暂存在视图实例上，
     * 并在消息下方（操作菜单那一行之上）挂出「这里有你的编辑草稿」胶囊，
     * 点击胶囊或菜单里的「编辑」都能恢复草稿。
     */
    describe('编辑草稿胶囊', () => {
        const clickOutside = () => document.dispatchEvent(new windowRef.Event('mousedown', { bubbles: true }));

        function bindTaskViewHandlers(taskView: any) {
            taskView.addEventListener('click', (e: any) => taskView._handleDraftPillClick(e));
            taskView.addEventListener('click', (e: any) => taskView._handleMsgActionClick(e));
        }

        /** 进入编辑、输入内容、点击消息外部退出，返回胶囊。 */
        async function editThenBlur(taskView: any, container: HTMLElement, value: string) {
            const messageId = container.dataset.messageId as string;
            taskView._handleEditUserMessage(messageId);
            await flush();
            typeInto(container.querySelector('.od-user-msg-editor') as HTMLTextAreaElement, value);
            clickOutside();
            await flush();
            return container.querySelector('.od-user-msg-draft-pill') as HTMLElement | null;
        }

        function createReloadableHistory(taskView: any, messageId: string) {
            const container = renderUserMessageInto(taskView, messageId);
            const history = container.parentElement!;
            history.id = 'taskview-chat-history';
            const message = {
                role: 'user',
                message_id: messageId,
                timestamp: 1700000000000,
                rawText: '原始内容',
                content: [{ type: 'text', text: '原始内容', rendered: '原始内容' }]
            };
            return { history, container, message };
        }

        test('点击消息外部后内容暂存为草稿，胶囊挂在操作菜单之上', async () => {
            const taskView = createTaskView();
            bindTaskViewHandlers(taskView);
            const container = renderUserMessageInto(taskView, 'd1');

            const pill = await editThenBlur(taskView, container, '未提交的改动');

            // 退出编辑态：正文还原、编辑框消失
            expect(container.querySelector('.od-user-msg-editor')).toBeNull();
            expect(container.querySelector('.od-user-msg .markdown-body')?.textContent).toBe('原始内容');

            expect(pill).not.toBeNull();
            expect(pill?.querySelector('.od-user-msg-draft-pill-label')?.textContent).toBe('这里有你的编辑草稿');
            // 位置：紧挨在 meta row（复制/编辑/… 那一行）之前
            const metaRow = container.querySelector('.od-msg-meta-row');
            expect(metaRow).not.toBeNull();
            expect(pill?.nextElementSibling).toBe(metaRow);
            expect(taskView._userMessageEditDrafts.get('d1')?.value).toBe('未提交的改动');
        });

        test('点击胶囊恢复草稿并删除胶囊，原文不进入编辑框', async () => {
            const taskView = createTaskView();
            bindTaskViewHandlers(taskView);
            const container = renderUserMessageInto(taskView, 'd2');
            await editThenBlur(taskView, container, '草稿内容');

            (container.querySelector('.od-user-msg-draft-pill') as HTMLElement).dispatchEvent(
                new windowRef.Event('click', { bubbles: true })
            );
            await flush();

            const textarea = container.querySelector('.od-user-msg-editor') as HTMLTextAreaElement;
            expect(textarea).not.toBeNull();
            expect(textarea.value).toBe('草稿内容');
            // 胶囊已被消费删除，草稿表也清空
            expect(container.querySelector('.od-user-msg-draft-pill')).toBeNull();
            expect(taskView._userMessageEditDrafts.has('d2')).toBe(false);
            // 草稿与原文不同，"发送并重新执行"应可点
            expect((container.querySelector('.od-msg-action-btn--send-again') as HTMLButtonElement).disabled).toBe(
                false
            );
        });

        test('点击菜单里的「编辑」同样恢复草稿并删除胶囊', async () => {
            const taskView = createTaskView();
            bindTaskViewHandlers(taskView);
            const container = renderUserMessageInto(taskView, 'd3');
            await editThenBlur(taskView, container, '编辑按钮恢复的草稿');

            (container.querySelector('[data-action="edit"]') as HTMLElement).dispatchEvent(
                new windowRef.Event('click', { bubbles: true })
            );
            await flush();

            expect((container.querySelector('.od-user-msg-editor') as HTMLTextAreaElement).value).toBe(
                '编辑按钮恢复的草稿'
            );
            expect(container.querySelector('.od-user-msg-draft-pill')).toBeNull();
        });

        test('再次失焦时按当前内容重新暂存，胶囊重新出现', async () => {
            const taskView = createTaskView();
            bindTaskViewHandlers(taskView);
            const container = renderUserMessageInto(taskView, 'd4');
            await editThenBlur(taskView, container, '第一版草稿');

            (container.querySelector('.od-user-msg-draft-pill') as HTMLElement).dispatchEvent(
                new windowRef.Event('click', { bubbles: true })
            );
            await flush();
            typeInto(container.querySelector('.od-user-msg-editor') as HTMLTextAreaElement, '第二版草稿');
            clickOutside();
            await flush();

            expect(container.querySelector('.od-user-msg-draft-pill')).not.toBeNull();
            expect(taskView._userMessageEditDrafts.get('d4')?.value).toBe('第二版草稿');
        });

        test('未改动或已清空时失焦不产生草稿胶囊', async () => {
            const taskView = createTaskView();
            bindTaskViewHandlers(taskView);
            const container = renderUserMessageInto(taskView, 'd5');

            // 一字未改
            expect(await editThenBlur(taskView, container, '原始内容')).toBeNull();
            expect(taskView._userMessageEditDrafts.has('d5')).toBe(false);

            // 清空（提交没有意义，不该留草稿）
            expect(await editThenBlur(taskView, container, '   ')).toBeNull();
            expect(taskView._userMessageEditDrafts.has('d5')).toBe(false);
        });

        test('焦点经过编辑按钮再移到消息外部时保存草稿', () => {
            const taskView = createTaskView();
            const container = renderUserMessageInto(taskView, 'keyboard');
            const outside = document.createElement('button');
            document.body.appendChild(outside);
            taskView._handleEditUserMessage('keyboard');
            const editor = container.querySelector<HTMLTextAreaElement>('.od-user-msg-editor')!;
            typeInto(editor, '用键盘输入的草稿');

            container
                .querySelector('.od-msg-action-btn--cancel-edit')!
                .dispatchEvent(new windowRef.Event('focusin', { bubbles: true }));
            expect(container.querySelector('.od-user-msg-editor')).toBe(editor);
            outside.dispatchEvent(new windowRef.Event('focusin', { bubbles: true }));
            outside.remove();

            expect(container.querySelector('.od-user-msg-editor')).toBeNull();
            expect(container.querySelector('.od-user-msg-draft-pill')).not.toBeNull();
        });

        test('确认期间重绘历史时保存草稿，并阻止旧编辑器提交', async () => {
            const taskView = createTaskView();
            const { history, container, message } = createReloadableHistory(taskView, 'reload');
            let confirm!: (confirmed: boolean) => void;
            confirmMock.mockImplementationOnce(
                () =>
                    new Promise<boolean>((resolve) => {
                        confirm = resolve;
                    })
            );
            taskView._handleEditUserMessage('reload');
            typeInto(container.querySelector<HTMLTextAreaElement>('.od-user-msg-editor')!, '重绘前的草稿');
            container.querySelector<HTMLButtonElement>('.od-msg-action-btn--send-again')!.click();

            taskView._renderInitialHistoryWindow([message]);
            confirm(true);
            await flush();

            expect(rewindMock).not.toHaveBeenCalled();
            expect(history.querySelector('.od-user-msg-editor')).toBeNull();
            expect(history.querySelector('.od-user-msg-draft-pill')).not.toBeNull();
            taskView._handleEditUserMessage('reload');
            expect(history.querySelector<HTMLTextAreaElement>('.od-user-msg-editor')?.value).toBe('重绘前的草稿');

            taskView._renderInitialHistoryWindow([
                {
                    ...message,
                    rawText: '已更新',
                    content: [{ type: 'text', text: '已更新', rendered: '已更新' }]
                }
            ]);
            expect(history.querySelector('.od-user-msg-draft-pill')).toBeNull();
            expect(taskView._userMessageEditDrafts.has('reload')).toBe(false);
        });

        test.each([true, false])('发送期间重绘时保留草稿直到请求结束（成功：%s）', async (succeeded) => {
            const taskView = createTaskView();
            const { history, container, message } = createReloadableHistory(taskView, 'pending');
            let finish!: () => void;
            rewindMock.mockImplementationOnce(
                () =>
                    new Promise<void>((resolve, reject) => {
                        finish = succeeded ? resolve : () => reject(new Error('boom'));
                    })
            );
            taskView._handleEditUserMessage('pending');
            typeInto(container.querySelector<HTMLTextAreaElement>('.od-user-msg-editor')!, '提交中的改动');
            container.querySelector<HTMLButtonElement>('.od-msg-action-btn--send-again')!.click();
            await flush();
            expect(rewindMock).toHaveBeenCalledTimes(1);

            taskView._renderInitialHistoryWindow([message]);
            expect(history.querySelector('.od-user-msg-draft-pill')).not.toBeNull();
            taskView._handleEditUserMessage('pending');
            expect(history.querySelector('.od-user-msg-editor')).toBeNull();
            finish();
            await flush();

            if (succeeded) {
                expect(history.querySelector('.od-user-msg-draft-pill')).toBeNull();
            } else {
                taskView._handleEditUserMessage('pending');
                expect(history.querySelector<HTMLTextAreaElement>('.od-user-msg-editor')?.value).toBe('提交中的改动');
            }
        });

        test('提交生效后不残留草稿：草稿在进入编辑态时即被消费', async () => {
            const taskView = createTaskView();
            bindTaskViewHandlers(taskView);
            const container = renderUserMessageInto(taskView, 'd6');
            await editThenBlur(taskView, container, '待提交的草稿');

            (container.querySelector('.od-user-msg-draft-pill') as HTMLElement).dispatchEvent(
                new windowRef.Event('click', { bubbles: true })
            );
            await flush();

            const enterEvent: any = new windowRef.Event('keydown', { bubbles: true, cancelable: true });
            enterEvent.key = 'Enter';
            enterEvent.shiftKey = false;
            enterEvent.isComposing = false;
            (container.querySelector('.od-user-msg-editor') as HTMLTextAreaElement).dispatchEvent(enterEvent);
            await flush();

            expect(rewindMock).toHaveBeenCalledWith('task-edit-menu', 'd6', {
                resubmit: true,
                overrideMessageText: '待提交的草稿'
            });
            expect(container.querySelector('.od-user-msg-draft-pill')).toBeNull();
            expect(taskView._userMessageEditDrafts.has('d6')).toBe(false);
        });

        test('历史 DOM 整体重建后草稿胶囊被补挂回消息下方', () => {
            const taskView = createTaskView();
            const container = renderUserMessageInto(taskView, 'd7');
            taskView._userMessageEditDrafts.set('d7', { value: '重建后仍在的草稿', rawText: '原始内容' });

            // 模拟 reload：容器内容整体重建，草稿表（挂在视图实例上）保留
            container.parentElement!.innerHTML = taskView.renderUserMessage({
                role: 'user',
                message_id: 'd7',
                timestamp: 1700000000000,
                rawText: '原始内容',
                content: [{ type: 'text', text: '原始内容', rendered: '原始内容' }]
            });
            expect(taskView.querySelector('.od-user-msg-draft-pill')).toBeNull();

            taskView._restoreUserMessageDraftPills();

            const rebuilt = taskView.querySelector('#user-msg-d7') as HTMLElement;
            const pill = rebuilt.querySelector('.od-user-msg-draft-pill') as HTMLElement;
            expect(pill).not.toBeNull();
            expect(pill.nextElementSibling).toBe(rebuilt.querySelector('.od-msg-meta-row'));
        });

        test('正文有改动就出现"取消编辑"（不需要先有草稿），改回原文又收回', async () => {
            const taskView = createTaskView();
            bindTaskViewHandlers(taskView);
            const container = renderUserMessageInto(taskView, 'd8');
            const menu = container.querySelector('.od-msg-hover-menu') as HTMLElement;

            taskView._handleEditUserMessage('d8');
            await flush();

            const cancelBtn = menu.querySelector('.od-msg-action-btn--cancel-edit') as HTMLButtonElement;
            const textarea = container.querySelector('.od-user-msg-editor') as HTMLTextAreaElement;
            // 全新进入编辑（无任何草稿）：一字未改，只禁用提交，也不显示取消
            expect(cancelBtn).not.toBeNull();
            expect(cancelBtn.hidden).toBe(true);

            // 改了内容 → 取消出现，并排在"发送并重新执行"左边
            typeInto(textarea, '改过的内容');
            expect(cancelBtn.hidden).toBe(false);
            const buttons = Array.from(menu.querySelectorAll('.od-msg-action-btn'));
            expect(buttons).toHaveLength(2);
            expect(buttons[0].classList.contains('od-msg-action-btn--cancel-edit')).toBe(true);
            expect(buttons[1].classList.contains('od-msg-action-btn--send-again')).toBe(true);
            expect(cancelBtn.querySelector('.od-msg-action-label')?.textContent).toBe('取消编辑');

            // 改回原文 → 取消收回
            typeInto(textarea, '原始内容');
            expect(cancelBtn.hidden).toBe(true);

            // 清空 → 同样没有可取消的改动
            typeInto(textarea, '   ');
            expect(cancelBtn.hidden).toBe(true);
        });

        test('点"取消编辑"直接丢弃草稿并退出编辑，不再留下胶囊', async () => {
            const taskView = createTaskView();
            bindTaskViewHandlers(taskView);
            const container = renderUserMessageInto(taskView, 'd9');
            const menu = container.querySelector('.od-msg-hover-menu') as HTMLElement;
            await editThenBlur(taskView, container, '要丢掉的草稿');

            (container.querySelector('.od-user-msg-draft-pill') as HTMLElement).dispatchEvent(
                new windowRef.Event('click', { bubbles: true })
            );
            await flush();
            expect(container.querySelector('.od-user-msg-editor')).not.toBeNull();

            const cancelBtn = menu.querySelector('.od-msg-action-btn--cancel-edit') as HTMLElement;
            // 先 mousedown 再 click：mousedown 落到外部监听里也不能提前撤销编辑态
            cancelBtn.dispatchEvent(new windowRef.Event('mousedown', { bubbles: true }));
            expect(container.querySelector('.od-user-msg-editor')).not.toBeNull();
            cancelBtn.dispatchEvent(new windowRef.Event('click', { bubbles: true }));
            await flush();

            expect(container.querySelector('.od-user-msg-editor')).toBeNull();
            expect(container.querySelector('.od-user-msg .markdown-body')?.textContent).toBe('原始内容');
            expect(container.querySelector('.od-user-msg-draft-pill')).toBeNull();
            expect(taskView._userMessageEditDrafts.has('d9')).toBe(false);
            // 菜单回到非编辑态：恢复复制/编辑等原按钮
            expect(menu.classList.contains('od-msg-hover-menu--pinned')).toBe(false);
            expect(menu.querySelector('[data-action="edit"]')).not.toBeNull();
            // 未提交任何请求
            expect(confirmMock).not.toHaveBeenCalled();
            expect(rewindMock).not.toHaveBeenCalled();
        });
    });
});
