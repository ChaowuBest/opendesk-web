import { conversationOptions } from '../../../main/applications/todomgr/renderer/conversation.js';
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { confirmModalMockShim } from '../../confirmModalMock.js';

/**
 * 任务输入草稿持久化的集成回归：
 * - 输入停顿后防抖落盘（taskId 已设置时）
 * - 重新创建控件并设置 taskId 后草稿恢复，且不覆盖已有输入
 * - 控件断连（后台释放/销毁）时立即冲刷，不等待防抖
 * - _clearPersistedDraft 同步清除持久化记录（发送/入队路径调用）
 */

class FakeStorage {
    private map = new Map<string, string>();
    getItem(key: string): string | null {
        return this.map.has(key) ? this.map.get(key)! : null;
    }
    setItem(key: string, value: string): void {
        this.map.set(key, value);
    }
    removeItem(key: string): void {
        this.map.delete(key);
    }
}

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

describe('agent-input 草稿持久化', () => {
    let storage: FakeStorage;

    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            Event: window.Event,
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
        // linkedom 未实现 textarea.setSelectionRange，而 attachFilePaths → render 会调用它
        Object.defineProperty(window.HTMLTextAreaElement.prototype, 'setSelectionRange', {
            value: function () {},
            configurable: true
        });
        Object.defineProperty(globalThis, 'localStorage', {
            value: new FakeStorage(),
            writable: true,
            configurable: true
        });

        await jest.unstable_mockModule('../../../renderer/components/confirmModal.ts', () =>
            confirmModalMockShim({
                showConfirmModal: jest.fn()
            })
        );
        await jest.unstable_mockModule('../../../renderer/components/imageLightbox.js', () => ({
            showImageLightbox: jest.fn()
        }));
        await jest.unstable_mockModule('../../../renderer/components/slash-command.ts', () => ({
            getSlashCommands: jest.fn(() => []),
            filterSlashCommands: jest.fn(() => []),
            executeSlashCommand: jest.fn(),
            refreshPluginSlashCommands: jest.fn(async () => {})
        }));
        await jest.unstable_mockModule('../../../platforms/bridges/renderer.ts', () => ({
            NativeBridgeProxy: class {
                async getSpeechKit() {
                    return { available: async () => false };
                }
            }
        }));

        await import('../../../renderer/components/agentinput.js');
    });

    beforeEach(() => {
        storage = new FakeStorage();
        Object.defineProperty(globalThis, 'localStorage', {
            value: storage,
            writable: true,
            configurable: true
        });
        document.body.innerHTML = '';
        jest.useFakeTimers();
    });

    afterEach(() => {
        restoreRealTimerGlobals();
    });

    interface InputWithDraftApi extends HTMLElement {
        getCurrentText(): string;
        setText(text: string): void;
        _submitAndClear(details: { message: string }): Promise<void>;
        flushDraft(): void;
        render: () => void;
        taskId: string | null;
        addImage: (dataUrl: string, name?: string) => void;
        attachFilePaths: (paths: string[]) => Promise<boolean>;
        setTaskLoading: (loading: boolean) => void;
        setDisabled: (disabled: boolean) => void;
        attachedFilePaths: string[];
        _clearPersistedDraft: () => void;
    }

    function createInput(): { input: InputWithDraftApi; textarea: HTMLTextAreaElement } {
        const input = document.createElement('agent-input') as unknown as InputWithDraftApi;
        input.render();
        const textarea = input.querySelector('#agent-input-textarea') as HTMLTextAreaElement;
        return { input, textarea };
    }

    function configureInput(input: HTMLElement, id: string) {
        const { inputAttributes } = conversationOptions({ id, automationId: 'daily' });
        for (const [key, value] of Object.entries(inputAttributes)) input.setAttribute(key, value);
    }

    test('自动化手输 /fork 不执行，保留输入', async () => {
        const { input, textarea } = createInput();
        configureInput(input, 'run');
        textarea.value = '/fork';
        await (input as any)._executeSlashCommand('fork');
        expect(textarea.value).toBe('/fork');
    });

    test('自动化追问的发送按钮在空白和清空后禁用，有内容时可用', () => {
        const { input, textarea } = createInput();
        configureInput(input, 'run-1');
        const send = textarea.closest('agent-input')!.querySelector<HTMLButtonElement>('#agent-input-submit-btn')!;
        const change = (value: string) => {
            textarea.value = value;
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
        };
        change('  ');
        expect(send.disabled).toBe(true);
        change('为什么');
        expect(send.disabled).toBe(false);
        change('');
        expect(send.disabled).toBe(true);
    });

    function openRun(id: string, taskId = 'shared') {
        const { input } = createInput();
        configureInput(input, id);
        input.taskId = taskId;
        return input;
    }

    test('自动化按会话共享草稿，不同会话隔离', () => {
        const a = openRun('a');
        a.setText('first');
        a.flushDraft();
        expect(openRun('b').getCurrentText()).toBe('first');
        expect(openRun('a', 'other').getCurrentText()).toBe('');
        openRun('b')._clearPersistedDraft();
        expect(openRun('a').getCurrentText()).toBe('');
    });

    test.each(['成功', '失败', '同文重输', '新附件'])('重开后迟到的回执只清原稿：%s', async (mode) => {
        const response = Promise.withResolvers<boolean>();
        const first = openRun('a');
        first.setText('追问');
        if (mode === '失败') first.attachedFilePaths = ['report.txt'];
        first.addEventListener('submit', (event) => {
            (event as Event & { respondWith(result: Promise<boolean>): void }).respondWith(response.promise);
        });
        const sending = first._submitAndClear({ message: '追问' });
        const next = openRun('b');
        if (mode === '同文重输') next.querySelector('textarea')!.dispatchEvent(new Event('input'));
        if (mode === '失败') {
            next.flushDraft(); // 文件尚未校验完就再次离开
            expect(JSON.parse(storage.getItem('opendesk:task-draft:shared')!).filePaths).toEqual(['report.txt']);
        }
        if (mode === '新附件') next.addImage('data:image/png;base64,AAAA');
        response.resolve(mode !== '失败');
        await sending;
        next.flushDraft();
        expect(openRun('a').getCurrentText()).toBe(mode === '成功' ? '' : '追问');
    });

    test('输入停顿 500ms 后草稿落盘，新控件设置 taskId 后恢复', () => {
        const { input, textarea } = createInput();
        input.taskId = 'task-1';
        textarea.value = '帮我分析这段构建日志';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));

        // 防抖窗口内尚未落盘
        expect(storage.getItem('opendesk:task-draft:task-1')).toBeNull();
        jest.advanceTimersByTime(500);
        expect(storage.getItem('opendesk:task-draft:task-1')).not.toBeNull();
        expect(JSON.parse(storage.getItem('opendesk:task-draft:task-1')!).text).toBe('帮我分析这段构建日志');

        // 控件销毁重建（模拟后台释放后重新打开）：草稿恢复
        const restored = createInput();
        restored.input.taskId = 'task-1';
        expect(restored.textarea.value).toBe('帮我分析这段构建日志');
    });

    test('taskId 未设置（首页输入框）不落盘', () => {
        const { textarea } = createInput();
        textarea.value = 'home draft';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        jest.advanceTimersByTime(1000);
        expect(storage.getItem('opendesk:task-draft:task-1')).toBeNull();
    });

    test('首页输入框（无 taskId）：断连重建后文本与图片附件一并恢复', () => {
        const input = document.createElement('agent-input');
        input.setAttribute('hide-goal', '');
        input.render();
        const textarea = input.querySelector('#agent-input-textarea') as HTMLTextAreaElement;
        textarea.value = '看看这张图';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        (input as unknown as { addImage: (dataUrl: string, name?: string) => void }).addImage(
            'data:image/png;base64,BBBB',
            'home.png'
        );

        // 模拟切换到其他任务：首页组件被销毁
        document.body.appendChild(input as unknown as Node);
        document.body.removeChild(input as unknown as Node);

        // 模拟切回首页：重建组件，文本与图片都应恢复
        const restored = document.createElement('agent-input');
        restored.setAttribute('hide-goal', '');
        restored.render();
        const restoredTextarea = restored.querySelector('#agent-input-textarea') as HTMLTextAreaElement;
        expect(restoredTextarea.value).toBe('看看这张图');
        const restoredInput = restored as unknown as { attachedImages: Array<{ dataUrl: string; name: string }> };
        expect(restoredInput.attachedImages).toEqual([{ dataUrl: 'data:image/png;base64,BBBB', name: 'home.png' }]);
        // 预览区应渲染出缩略图
        const previews = restored.querySelector('#agent-input-image-previews');
        expect(previews?.querySelectorAll('.agent-input-image-thumb').length).toBe(1);
    });

    test('首页输入框（无 taskId）：断连重建后文件附件也恢复', async () => {
        const input = document.createElement('agent-input');
        input.setAttribute('hide-goal', '');
        input.render();
        await (input as unknown as { attachFilePaths: (paths: string[]) => Promise<boolean> }).attachFilePaths([
            'D:/proj/notes.txt'
        ]);
        expect((input as unknown as { attachedFilePaths: string[] }).attachedFilePaths).toEqual(['D:/proj/notes.txt']);

        // 模拟切换到其他任务：首页组件被销毁
        document.body.appendChild(input as unknown as Node);
        document.body.removeChild(input as unknown as Node);

        // 模拟切回首页：重建组件，文件附件应恢复
        const restored = document.createElement('agent-input');
        restored.setAttribute('hide-goal', '');
        restored.render();
        for (let i = 0; i < 5; i++) await Promise.resolve(); // 等待恢复路径上的异步校验完成
        const restoredInput = restored as unknown as { attachedFilePaths: string[] };
        expect(restoredInput.attachedFilePaths).toEqual(['D:/proj/notes.txt']);
        // 文件标签区应渲染出来
        expect(restored.querySelector('.agent-input-file-tags')).not.toBeNull();
    });

    test('首页输入框：文件附件恢复尚未完成即切走时，待恢复路径不被丢弃', async () => {
        interface HomeInputWithApi {
            render: () => void;
            attachFilePaths: (paths: string[]) => Promise<boolean>;
            attachedFilePaths: string[];
        }
        const createHomeInput = (): HomeInputWithApi => {
            const element = document.createElement('agent-input');
            element.setAttribute('hide-goal', '');
            (element as unknown as HomeInputWithApi).render();
            return element as unknown as HomeInputWithApi;
        };
        const switchAway = (input: unknown): void => {
            document.body.appendChild(input as Node);
            document.body.removeChild(input as Node);
        };

        // 阶段一：正常 attach 文件后切走，内存草稿记录文件路径
        const inputA = createHomeInput();
        await inputA.attachFilePaths(['D:/proj/notes.txt']);
        switchAway(inputA);

        // 阶段二：重建后让恢复路径上的扩展名校验挂起（模拟 IPC 未返回），随即切走
        let releaseSupport: ((value: unknown) => void) | undefined;
        const pendingSupport = new Promise((resolve) => {
            releaseSupport = resolve;
        });
        Object.defineProperty(globalThis.window, 'taskManagerAPI', {
            value: { getAttachmentFileSupport: () => pendingSupport },
            configurable: true,
            writable: true
        });
        const inputB = createHomeInput();
        switchAway(inputB);
        releaseSupport?.(undefined);
        delete (globalThis.window as unknown as { taskManagerAPI?: unknown }).taskManagerAPI;

        // 阶段三：重建并等待恢复完成，待恢复路径仍应回到输入框
        const inputC = createHomeInput();
        for (let i = 0; i < 8; i++) await Promise.resolve();
        expect(inputC.attachedFilePaths).toEqual(['D:/proj/notes.txt']);
    });

    test('首页输入框：发送后切走再切回，不恢复已发送的草稿内容', async () => {
        interface HomeInputWithApi {
            render: () => void;
            addImage: (dataUrl: string, name?: string) => void;
            attachFilePaths: (paths: string[]) => Promise<boolean>;
            clearAttachedFilePaths: () => void;
            attachedFilePaths: string[];
            attachedImages: Array<{ dataUrl: string; name: string }>;
        }
        const createHomeInput = (): HomeInputWithApi => {
            const element = document.createElement('agent-input');
            element.setAttribute('hide-goal', '');
            (element as unknown as HomeInputWithApi).render();
            return element as unknown as HomeInputWithApi;
        };

        const input = createHomeInput();
        const textarea = (input as unknown as HTMLElement).querySelector(
            '#agent-input-textarea'
        ) as HTMLTextAreaElement;
        textarea.value = '已发送的消息';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        input.addImage('data:image/png;base64,CCCC', 'sent.png');
        await input.attachFilePaths(['D:/proj/sent.txt']);
        // 模拟发送成功后的清理（handleSubmit 中 textarea 清空 + clearAttachedFilePaths）。
        // attachFilePaths 可能已触发 re-render 替换 textarea 节点，须重新取当前节点，与真实发送路径一致。
        const currentTextarea = (input as unknown as HTMLElement).querySelector(
            '#agent-input-textarea'
        ) as HTMLTextAreaElement;
        currentTextarea.value = '';
        currentTextarea.dispatchEvent(new Event('input', { bubbles: true }));
        input.clearAttachedFilePaths();

        // 切走再切回：不应恢复任何已发送内容
        document.body.appendChild(input as unknown as Node);
        document.body.removeChild(input as unknown as Node);
        const restored = createHomeInput();
        const restoredTextarea = (restored as unknown as HTMLElement).querySelector(
            '#agent-input-textarea'
        ) as HTMLTextAreaElement;
        expect(restoredTextarea.value).toBe('');
        expect(restored.attachedImages).toEqual([]);
        expect(restored.attachedFilePaths).toEqual([]);
    });

    test('恢复不覆盖已有输入', () => {
        storage.setItem('opendesk:task-draft:task-1', JSON.stringify({ text: 'persisted', images: [] }));
        const { input, textarea } = createInput();
        textarea.value = 'typed already';
        input.taskId = 'task-1';
        expect(textarea.value).toBe('typed already');
    });

    test('图片附件随草稿保存并恢复', () => {
        const { input, textarea } = createInput();
        input.taskId = 'task-1';
        textarea.value = '看这张图';
        input.addImage('data:image/png;base64,AAAA', 'shot.png');
        jest.advanceTimersByTime(500);

        const restored = createInput();
        restored.input.taskId = 'task-1';
        expect(restored.textarea.value).toBe('看这张图');
        const agentInput = restored.input as unknown as { attachedImages: Array<{ dataUrl: string; name: string }> };
        expect(agentInput.attachedImages).toEqual([{ dataUrl: 'data:image/png;base64,AAAA', name: 'shot.png' }]);
    });

    test('控件断连（后台释放）立即冲刷草稿，不等防抖', () => {
        const { input } = createInput();
        input.taskId = 'task-1';
        // 先挂载再取 textarea：connectedCallback 的异步加载完成后会重渲染替换节点
        document.body.appendChild(input as unknown as Node);
        const textarea = (input as unknown as HTMLElement).querySelector(
            '#agent-input-textarea'
        ) as HTMLTextAreaElement;
        textarea.value = 'flush on disconnect';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        expect(storage.getItem('opendesk:task-draft:task-1')).toBeNull();

        document.body.removeChild(input as unknown as Node);
        expect(storage.getItem('opendesk:task-draft:task-1')).not.toBeNull();
        expect(JSON.parse(storage.getItem('opendesk:task-draft:task-1')!).text).toBe('flush on disconnect');
    });

    test('_clearPersistedDraft 同步移除持久化记录（发送/入队路径）', () => {
        const { input, textarea } = createInput();
        input.taskId = 'task-1';
        textarea.value = 'pending';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        jest.advanceTimersByTime(500);
        expect(storage.getItem('opendesk:task-draft:task-1')).not.toBeNull();

        input._clearPersistedDraft();
        expect(storage.getItem('opendesk:task-draft:task-1')).toBeNull();

        // 清除后排队的防抖保存不会复活记录
        textarea.value = 'resurrected';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        input._clearPersistedDraft();
        jest.advanceTimersByTime(1000);
        expect(storage.getItem('opendesk:task-draft:task-1')).toBeNull();
    });

    test('文件路径随草稿保存并恢复', async () => {
        const { input, textarea } = createInput();
        input.taskId = 'task-1';
        textarea.value = '看下这个文件';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        await input.attachFilePaths(['D:/proj/notes.txt']);
        jest.advanceTimersByTime(500);
        expect(JSON.parse(storage.getItem('opendesk:task-draft:task-1')!).filePaths).toEqual(['D:/proj/notes.txt']);

        // 控件销毁重建后草稿的文本与文件路径一并恢复
        const restored = createInput();
        restored.input.taskId = 'task-1';
        for (let i = 0; i < 5; i++) await Promise.resolve(); // 等待恢复路径上的异步校验完成
        expect(restored.textarea.value).toBe('看下这个文件');
        expect(restored.input.attachedFilePaths).toEqual(['D:/proj/notes.txt']);
    });

    test('输入框已有内容时整个草稿（含图片与文件）都不恢复（统一前提）', async () => {
        storage.setItem(
            'opendesk:task-draft:task-1',
            JSON.stringify({
                text: '旧草稿文本',
                images: [{ dataUrl: 'data:image/png;base64,OLD', name: 'old.png' }],
                filePaths: ['D:/proj/old.txt']
            })
        );
        const { input, textarea } = createInput();
        textarea.value = '用户已开始输入的新内容';
        input.taskId = 'task-1';
        for (let i = 0; i < 5; i++) await Promise.resolve();
        expect(textarea.value).toBe('用户已开始输入的新内容');
        expect(input.attachedImages).toEqual([]);
        expect(input.attachedFilePaths).toEqual([]);
    });

    test('setTaskLoading 锁定期间输入框不可编辑，解锁后恢复', () => {
        const { input, textarea } = createInput();
        expect(textarea.disabled).toBe(false);
        input.setTaskLoading(true);
        expect(textarea.disabled).toBe(true);
        input.setTaskLoading(false);
        expect(textarea.disabled).toBe(false);
    });

    test('运行中任务（setDisabled(true)）解锁加载锁后占位恢复到正常输入提示', () => {
        const { input, textarea } = createInput();
        input.taskId = 'task-1';
        const normalPlaceholder = textarea.placeholder;
        // 模拟 taskview 对运行中任务的 setDisabled(true)：isDisabled=true，占位此前被冻结
        input.setDisabled(true);
        input.setTaskLoading(true);
        expect(textarea.placeholder).not.toBe(normalPlaceholder); // 锁定时占位已替换为加载文案
        input.setTaskLoading(false);
        // 回归：曾因 updatePlaceholder 的 isDisabled 守卫直接 return，加载文案残留
        expect(textarea.placeholder).toBe(normalPlaceholder);
        expect(textarea.disabled).toBe(false);
    });
});
