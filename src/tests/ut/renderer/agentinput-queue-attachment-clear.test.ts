import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { confirmModalMockShim } from '../../confirmModalMock.js';

/**
 * 任务运行中把带附件的消息投递到队列后，输入框里的文件胶囊必须同步消失。
 * 回归 bug：队列分支只重渲染了图片预览，文件胶囊残留在 DOM 里。
 */

const showConfirmModal = jest.fn(async () => true);
const executeSlashCommand = jest.fn();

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
                    return { available: async () => false };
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

    test('运行中投递到队列后文件胶囊不再残留', async () => {
        const { input, textarea } = setupInput();
        await input.attachFilePaths(['/tmp/report.txt']);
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
        const { input, textarea } = setupInput();
        const queued: any[] = [];
        input.addEventListener('queue', (event) => queued.push((event as CustomEvent).detail));

        await input.attachFilePaths(['/tmp/first.txt']);
        textarea.value = '第一条';
        textarea.dispatchEvent(createKeydownEvent('Enter'));
        await flush();

        await input.attachFilePaths(['/tmp/second.txt']);
        textarea.value = '第二条';
        textarea.dispatchEvent(createKeydownEvent('Enter'));
        await flush();

        expect(queued.map((item) => item.attachedFilePaths)).toEqual([['/tmp/first.txt'], ['/tmp/second.txt']]);
        expect(input.querySelectorAll('.agent-input-file-tag')).toHaveLength(0);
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
