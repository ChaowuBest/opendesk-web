import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { confirmModalMockShim } from '../../confirmModalMock.js';
import { loadTaskDraft, saveTaskDraft } from '../../../renderer/utils/task-draft-storage.js';

/**
 * 任务运行中把带附件的消息投递到队列后，输入框里的文件胶囊必须同步消失。
 * 回归 bug：队列分支只重渲染了图片预览，文件胶囊残留在 DOM 里。
 */

const showConfirmModal = jest.fn(async () => true);
const executeSlashCommand = jest.fn();
const speechKit = {
    available: jest.fn(async () => true),
    initialize: jest.fn(async () => {}),
    start: jest.fn(async () => {}),
    stop: jest.fn(async () => '语音文字'),
    release: jest.fn(async () => {})
};

function createKeydownEvent(key: string) {
    const ev = new Event('keydown', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'key', { value: key });
    Object.defineProperty(ev, 'ctrlKey', { value: false });
    Object.defineProperty(ev, 'shiftKey', { value: false });
    Object.defineProperty(ev, 'isComposing', { value: false });
    Object.defineProperty(ev, 'keyCode', { value: 13 });
    return ev;
}

function flush() {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('agent-input 队列投递后清理附件', () => {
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
            cancelAnimationFrame: () => undefined,
            ResizeObserver: class {
                observe() {}
                disconnect() {}
            }
        });
        Object.defineProperty(globalThis, 'navigator', {
            value: { languages: ['zh-CN'], language: 'zh-CN' },
            configurable: true
        });
        Object.defineProperty(window.HTMLTextAreaElement.prototype, 'setSelectionRange', {
            value: function () {},
            configurable: true
        });

        await jest.unstable_mockModule('../../../renderer/components/confirmModal.ts', () =>
            confirmModalMockShim({ showConfirmModal })
        );
        await jest.unstable_mockModule('../../../renderer/components/imageLightbox.js', () => ({
            showImageLightbox: jest.fn()
        }));
        await jest.unstable_mockModule('../../../platforms/bridges/renderer.ts', () => ({
            NativeBridgeProxy: class {
                async getSpeechKit() {
                    return speechKit;
                }
            }
        }));
        await jest.unstable_mockModule('../../../renderer/components/slash-command.ts', () => ({
            getSlashCommands: jest.fn(() => []),
            filterSlashCommands: jest.fn(() => []),
            executeSlashCommand,
            refreshPluginSlashCommands: jest.fn(async () => {})
        }));

        await import('../../../renderer/components/agentinput.js');
    });

    beforeEach(() => {
        showConfirmModal.mockClear();
        executeSlashCommand.mockReset();
        speechKit.start.mockClear();
        speechKit.release.mockClear();
        document.body.innerHTML = '';
        window.taskManagerAPI = {
            getAttachmentFileSupport: jest.fn(async () => ({
                supportedExtensions: ['txt', 'docx', 'pdf'],
                knownUnsupportedExtensions: ['ppt']
            }))
        };
    });

    function setupInput() {
        const input = document.createElement('agent-input') as HTMLElement & {
            render: () => void;
            isRunning: boolean;
            followUpBehavior: string;
            attachedFilePaths: string[];
            _parseSlashCommandInput: (msg: string) => unknown;
        };
        input.render();
        const textarea = input.querySelector('#agent-input-textarea') as HTMLTextAreaElement;
        textarea.focus = jest.fn();
        input.isRunning = true;
        input.followUpBehavior = 'queue';
        input._parseSlashCommandInput = jest.fn(() => null);
        return { input, textarea };
    }

    test('应用悬浮输入框从语音按钮录入文字并恢复占位提示', async () => {
        const input = document.createElement('application-agent-input');
        document.body.append(input);
        const button = input.querySelector<HTMLButtonElement>('#application-agent-speech-btn')!;
        const field = input.querySelector<HTMLInputElement>('#application-agent-input-textarea')!;
        field.setSelectionRange = jest.fn();
        const placeholder = field.placeholder;
        button.click();
        await flush();
        expect(speechKit.start).toHaveBeenCalledTimes(1);
        expect(button.classList.contains('speech-recording')).toBe(true);
        button.click();
        await flush();
        expect(field.value).toBe('语音文字');
        expect(field.placeholder).toBe(placeholder);
        expect(speechKit.release).toHaveBeenCalledTimes(1);
        input.remove();
    });

    test('另一个输入框等待上一次语音会话释放后才能开始录制', async () => {
        const createInput = () => {
            const input = document.createElement('application-agent-input');
            document.body.append(input);
            return { input, button: input.querySelector<HTMLButtonElement>('#application-agent-speech-btn')! };
        };
        const release = Promise.withResolvers<void>();
        speechKit.release.mockReturnValueOnce(release.promise);
        const first = createInput();
        const second = createInput();
        try {
            first.button.click();
            await flush();
            second.button.click();
            await flush();
            expect(speechKit.start).toHaveBeenCalledTimes(1);
            first.input.remove();
            second.button.click();
            await flush();
            expect(speechKit.start).toHaveBeenCalledTimes(1);
            release.resolve();
            await flush();
            second.button.click();
            await flush();
            expect(speechKit.start).toHaveBeenCalledTimes(2);
        } finally {
            release.resolve();
            first.input.remove();
            second.input.remove();
            await flush();
        }
    });

    test('运行中投递到队列后文件胶囊不再残留', async () => {
        const { input } = setupInput();
        await input.attachFilePaths(['/tmp/report.txt']);
        const textarea = input.querySelector('#agent-input-textarea') as HTMLTextAreaElement;
        expect(input.querySelectorAll('.agent-input-file-tag')).toHaveLength(1);

        const queued: any[] = [];
        input.addEventListener('queue', (event) => queued.push((event as CustomEvent).detail));

        textarea.value = '请阅读这个附件';
        textarea.dispatchEvent(createKeydownEvent('Enter'));
        await flush();

        // 附件已经随队列消息提交
        expect(queued).toHaveLength(1);
        expect(queued[0].attachedFilePaths).toEqual(['/tmp/report.txt']);

        // 输入框里不应再残留胶囊，内部状态也已清空
        expect(input.attachedFilePaths).toEqual([]);
        expect(input.querySelectorAll('.agent-input-file-tag')).toHaveLength(0);
        expect(input.querySelector('.agent-input-file-tag-name')).toBeNull();
        const tags = input.querySelector('#agent-input-file-tags') as HTMLElement;
        expect(tags.style.display).toBe('none');
        expect(textarea.value).toBe('');
    });

    test('连续两次入队都不会残留上一轮的文件胶囊', async () => {
        const { input } = setupInput();
        const queued: any[] = [];
        input.addEventListener('queue', (event) => queued.push((event as CustomEvent).detail));

        await input.attachFilePaths(['/tmp/first.txt']);
        let textarea = input.querySelector('#agent-input-textarea') as HTMLTextAreaElement;
        textarea.value = '第一条';
        textarea.dispatchEvent(createKeydownEvent('Enter'));
        await flush();

        await input.attachFilePaths(['/tmp/second.txt']);
        textarea = input.querySelector('#agent-input-textarea') as HTMLTextAreaElement;
        textarea.value = '第二条';
        textarea.dispatchEvent(createKeydownEvent('Enter'));
        await flush();

        expect(queued.map((item) => item.attachedFilePaths)).toEqual([['/tmp/first.txt'], ['/tmp/second.txt']]);
        expect(input.querySelectorAll('.agent-input-file-tag')).toHaveLength(0);
    });

    test('普通发送确认前保留文本和附件，失败后仍可再次提交', async () => {
        const { input } = setupInput();
        input.isRunning = false;
        await input.attachFilePaths(['/tmp/report.txt']);
        const textarea = input.querySelector('#agent-input-textarea') as HTMLTextAreaElement;
        textarea.value = '请阅读这个附件';
        let confirm!: (accepted: boolean) => void;
        const handleSubmit = jest.fn((event: Event) => {
            (event as Event & { respondWith(result: Promise<boolean>): void }).respondWith(
                new Promise((resolve) => (confirm = resolve))
            );
        });
        input.addEventListener('submit', handleSubmit);
        textarea.dispatchEvent(createKeydownEvent('Enter'));
        await flush();
        textarea.dispatchEvent(createKeydownEvent('Enter'));
        await flush();
        expect(handleSubmit).toHaveBeenCalledTimes(1);
        expect(textarea.value).toBe('请阅读这个附件');
        expect(input.attachedFilePaths).toEqual(['/tmp/report.txt']);

        confirm(false);
        await flush();
        expect(textarea.value).toBe('请阅读这个附件');
        expect(input.attachedFilePaths).toEqual(['/tmp/report.txt']);

        textarea.dispatchEvent(createKeydownEvent('Enter'));
        await flush();
        expect(handleSubmit).toHaveBeenCalledTimes(2);
        confirm(true);
        await flush();
        expect((input.querySelector('#agent-input-textarea') as HTMLTextAreaElement).value).toBe('');
        expect(input.attachedFilePaths).toEqual([]);
    });

    test('发送确认超时后保留输入，重试沿用同一个提交 ID', async () => {
        jest.useFakeTimers();
        try {
            const { input, textarea } = setupInput();
            textarea.value = 'pending message';
            const ids: string[] = [];
            const firstReply = Promise.withResolvers<boolean>();
            input.addEventListener('submit', (event) => {
                const submit = event as CustomEvent & { respondWith(result: Promise<boolean>): void };
                ids.push(submit.detail.submissionId);
                submit.respondWith(ids.length === 1 ? firstReply.promise : Promise.resolve(true));
            });

            const sending = input._submitAndClear({ message: textarea.value });
            await jest.advanceTimersByTimeAsync(35_000);
            await sending;
            expect(input._submitting).toBe(false);
            expect(textarea.value).toBe('pending message');
            await input._submitAndClear({ message: textarea.value });
            expect(ids).toEqual([expect.any(String), ids[0]]);
            expect(input.getCurrentText()).toBe('');
            firstReply.resolve(true);
        } finally {
            jest.useRealTimers();
        }
    });

    test('首页重建期间沿用仍在等待确认的提交，并在确认后清空恢复的草稿', async () => {
        const response = Promise.withResolvers<boolean>();
        const submit = jest.fn((event: Event) => {
            (event as Event & { respondWith(result: Promise<boolean>): void }).respondWith(response.promise);
        });
        const createHomeInput = () => {
            const input = document.createElement('agent-input');
            input.setAttribute('hide-goal', '');
            input.addEventListener('submit', submit);
            document.body.appendChild(input);
            return input;
        };

        const original = createHomeInput();
        original.setText('首页首条消息');
        const details = { message: original.getCurrentText() };
        const sending = original._submitAndClear(details);
        original.remove();
        const reopened = createHomeInput();
        expect(reopened.getCurrentText()).toBe(details.message);

        const retry = reopened._submitAndClear(details);
        response.resolve(true);
        await Promise.all([sending, retry]);
        await flush();

        expect(submit).toHaveBeenCalledTimes(1);
        expect(reopened.getCurrentText()).toBe('');
    });

    test('首页重建后重试未确认的草稿会沿用原提交 ID', async () => {
        const ids: string[] = [];
        const createHomeInput = () => {
            const input = document.createElement('agent-input');
            input.setAttribute('hide-goal', '');
            input.addEventListener('submit', (event) => {
                const submit = event as CustomEvent & { respondWith(result: boolean): void };
                ids.push(submit.detail.submissionId);
                submit.respondWith(ids.length === 2);
            });
            document.body.appendChild(input);
            return input;
        };
        const original = createHomeInput();
        original.setText('需要重试的消息');
        await original._submitAndClear({ message: original.getCurrentText() });
        original.remove();
        const reopened = createHomeInput();
        await reopened._submitAndClear({ message: reopened.getCurrentText() });
        expect(ids).toEqual([expect.any(String), ids[0]]);
        expect(reopened.getCurrentText()).toBe('');
    });

    test('旧输入框收到确认时保留重新打开后删掉图片的草稿', async () => {
        const { input, textarea } = setupInput();
        const draftEntries = new Map<string, string>();
        const originalStorage = window.localStorage;
        Object.defineProperty(window, 'localStorage', {
            configurable: true,
            value: {
                getItem: (key: string) => draftEntries.get(key) ?? null,
                setItem: (key: string, value: string) => draftEntries.set(key, value),
                removeItem: (key: string) => draftEntries.delete(key)
            }
        });
        try {
            input.taskId = 'reopened-task';
            textarea.value = '同一段文字';
            input.attachedImages.push({ dataUrl: 'data:image/png;base64,AAAA', name: 'image.png' });
            const confirmation = Promise.withResolvers<boolean>();
            input.addEventListener('submit', (event) => {
                (event as Event & { respondWith(result: Promise<boolean>): void }).respondWith(confirmation.promise);
            });
            const submitting = input._submitAndClear({ message: textarea.value });
            const editedDraft = { text: textarea.value, images: [], filePaths: [] };
            saveTaskDraft('reopened-task', editedDraft);
            confirmation.resolve(true);
            await submitting;
            expect(loadTaskDraft('reopened-task')).toEqual(editedDraft);
        } finally {
            Object.defineProperty(window, 'localStorage', { configurable: true, value: originalStorage });
        }
    });

    test('新添加的胶囊仍可通过移除按钮删除', async () => {
        const { input } = setupInput();
        await input.attachFilePaths(['/tmp/report.txt']);

        const removeBtn = input.querySelector('.agent-input-remove-file-btn') as HTMLElement;
        removeBtn.click();

        expect(input.attachedFilePaths).toEqual([]);
        expect(input.querySelectorAll('.agent-input-file-tag')).toHaveLength(0);
    });

    test('宿主把 attachedFilePaths 赋成非数组时局部刷新不抛错', async () => {
        const { input } = setupInput();
        const withRenderer = input as HTMLElement & { _renderFileTags: () => void; attachedFilePaths: unknown };

        withRenderer.attachedFilePaths = undefined;
        expect(() => withRenderer._renderFileTags()).not.toThrow();
        const tags = input.querySelector('#agent-input-file-tags') as HTMLElement;
        expect(tags.style.display).toBe('none');

        withRenderer.attachedFilePaths = null;
        expect(() => withRenderer._renderFileTags()).not.toThrow();
        expect(input.querySelectorAll('.agent-input-file-tag')).toHaveLength(0);
    });
});
