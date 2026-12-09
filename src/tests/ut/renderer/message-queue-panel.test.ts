import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { confirmModalMockShim } from '../../confirmModalMock.js';

type QueuePanel = HTMLElement & {
    setQueue: (
        queue: Array<{ id: string; message: string; attachedImages?: string[]; attachedFilePaths?: string[] }>,
        options?: Record<string, unknown>
    ) => void;
    setCallbacks: (send: jest.Mock, edit: jest.Mock, remove: jest.Mock, reorder: jest.Mock) => void;
};

function pointerEvent(type: string, pointerId: number, clientY: number, pointerType: string): Event {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, {
        pointerId: { value: pointerId },
        pointerType: { value: pointerType },
        isPrimary: { value: true },
        button: { value: 0 },
        clientY: { value: clientY }
    });
    return event;
}

describe('message queue reorder handle', () => {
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
            Node: window.Node
        });
        Object.defineProperty(globalThis, 'navigator', {
            value: { languages: ['zh-CN'], language: 'zh-CN' },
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
        await jest.unstable_mockModule('../../../platforms/bridges/renderer.ts', () => ({
            NativeBridgeProxy: class {}
        }));
        await jest.unstable_mockModule('../../../renderer/components/slash-command.ts', () => ({
            getSlashCommands: jest.fn(() => []),
            filterSlashCommands: jest.fn(() => []),
            executeSlashCommand: jest.fn(),
            refreshPluginSlashCommands: jest.fn()
        }));
        await import('../../../renderer/components/agentinput.js');
    });

    beforeEach(() => {
        document.body.innerHTML = '';
    });

    test('running queue exposes the jump-the-queue send action', () => {
        const panel = document.createElement('message-queue-panel') as QueuePanel;
        const send = jest.fn();
        panel.setCallbacks(send, jest.fn(), jest.fn(), jest.fn());
        const queue = [{ id: 'one', message: 'new constraint' }];
        panel.setQueue(queue, { running: true });
        // 运行中：send 按钮为"立即插队发送"，不再提供补充（引导）按钮
        const button = panel.querySelector('[data-action="send"]') as HTMLButtonElement;
        expect(button).not.toBeNull();
        expect(button.textContent).toContain('立即插队发送');
        expect(panel.querySelector('[data-action="steer"]')).toBeNull();
        button.click();
        expect(send).toHaveBeenCalledWith('one');

        panel.setQueue(queue, { running: false });
        expect(panel.querySelector('[data-action="send"]')?.textContent).toContain('立即发送');
    });

    test('Goal queue labels its existing non-interrupting action as a supplement', () => {
        const panel = document.createElement('message-queue-panel') as QueuePanel;
        panel.setQueue([{ id: 'goal', message: 'new constraint' }], { running: true, activeGoalRunning: true });
        expect(panel.querySelector('[data-action="steer"]')).toBeNull();
        expect(panel.querySelector('[data-action="send"]')?.textContent).toContain('补充');
        expect(panel.textContent).not.toContain('插队');
    });

    test('attachments and in-flight handoffs cannot be submitted again', () => {
        const panel = document.createElement('message-queue-panel') as QueuePanel;
        panel.setQueue([{ id: 'image', message: 'image', attachedImages: ['data:image/png;base64,AA=='] }], {
            running: true
        });
        // 附件消息不再提供补充（引导）操作
        expect(panel.querySelector('[data-action="steer"]')).toBeNull();
        panel.setQueue(
            [
                { id: 'one', message: 'pending' },
                { id: 'two', message: 'next' }
            ],
            { running: true, submittingIds: ['one'] }
        );
        for (const button of panel.querySelectorAll('button'))
            expect((button as HTMLButtonElement).disabled).toBe(true);
    });

    test('accepted supplements share the queue card and support send/edit/delete', () => {
        const panel = document.createElement('message-queue-panel') as QueuePanel;
        // 待引导条目：与排队条目同卡展示，带 pendingInputId 标记
        panel.setQueue([{ id: 'one', message: '<img src=x onerror=alert(1)>', pendingInputId: 'one' }], {
            running: true
        });
        expect(panel.querySelector('.message-queue-container')).not.toBeNull();
        expect(panel.querySelector('.message-queue-item-text')?.textContent).toContain('<img');
        expect(panel.querySelector('img')).toBeNull();
        // 标题与排队队列一致，第一条引导条目带"即将发送"标记
        expect(panel.querySelector('.message-queue-title')?.textContent).toContain('消息队列');
        expect(panel.textContent).toContain('即将发送');
        // 待引导条目可插队发送/编辑/删除，但不显示 steer 与拖拽排序
        expect(panel.querySelector('[data-action="steer"]')).toBeNull();
        expect(
            panel.querySelectorAll('[data-action="send"], [data-action="edit"], [data-action="delete"]')
        ).toHaveLength(3);
        expect(panel.querySelector('.message-queue-drag-handle')).toBeNull();

        // 普通排队条目只显示 send/edit/delete 三个操作（无补充按钮），第一条带"将在对话完成后发送"
        panel.setQueue([{ id: 'one', message: 'returned' }], { running: true });
        expect(panel.textContent).not.toContain('即将发送');
        expect(panel.textContent).toContain('将在对话完成后发送');
        expect(panel.querySelectorAll('[data-action]')).toHaveLength(3);
        panel.setQueue([], {});
        expect(panel.style.display).toBe('none');
    });

    test('delivery hint shows only on the first queue item', () => {
        const panel = document.createElement('message-queue-panel') as QueuePanel;
        // 排队消息：只有第一条显示"将在对话完成后发送"
        panel.setQueue(
            [
                { id: 'a', message: 'first' },
                { id: 'b', message: 'second' }
            ],
            { running: true }
        );
        const hints = panel.querySelectorAll('.message-queue-item .message-queue-title');
        expect(hints).toHaveLength(1);
        expect(hints[0].textContent).toContain('将在对话完成后发送');

        // 引导消息：只有第一条显示"即将发送"
        panel.setQueue(
            [
                { id: 'p1', message: 'steer one', pendingInputId: 'p1' },
                { id: 'p2', message: 'steer two', pendingInputId: 'p2' }
            ],
            { running: true }
        );
        const pendingHints = panel.querySelectorAll('.message-queue-item .message-queue-title');
        expect(pendingHints).toHaveLength(1);
        expect(pendingHints[0].textContent).toContain('即将发送');
    });

    test('attachment pills show counts on queued and pending items', () => {
        const panel = document.createElement('message-queue-panel') as QueuePanel;
        panel.setQueue(
            [
                {
                    id: 'p1',
                    message: 'steer with image',
                    attachedImages: ['data:image/png;base64,AA=='],
                    pendingInputId: 'p1'
                },
                {
                    id: 'q1',
                    message: 'queued with two images',
                    attachedImages: ['data:image/png;base64,AA==', 'data:image/png;base64,BB==']
                }
            ],
            { running: true }
        );
        const pills = panel.querySelectorAll('.message-queue-attachment-pill');
        expect(pills).toHaveLength(2);
        expect(pills[0].textContent).toContain('1');
        expect(pills[0].querySelector('i')).not.toBeNull();
        expect(pills[1].textContent).toContain('2');
        // 悬停提示走本地化文案
        expect(pills[0].getAttribute('title')).toContain('1 张图片');
    });

    test('file-only attachments render a file pill with a paperclip icon', () => {
        const panel = document.createElement('message-queue-panel') as QueuePanel;
        panel.setQueue(
            [
                {
                    id: 'q1',
                    message: 'queued with a file',
                    attachedFilePaths: ['/tmp/report.docx']
                },
                {
                    id: 'q2',
                    message: 'queued with two files',
                    attachedFilePaths: ['/tmp/a.pdf', '/tmp/b.txt']
                }
            ],
            { running: true }
        );
        const pills = panel.querySelectorAll('.message-queue-attachment-pill');
        expect(pills).toHaveLength(2);
        expect(pills[0].textContent).toContain('1');
        expect(pills[0].querySelector('i')?.className).toContain('fa-paperclip');
        expect(pills[0].getAttribute('title')).toContain('1 个文件');
        expect(pills[1].textContent).toContain('2');
        expect(pills[1].getAttribute('title')).toContain('2 个文件');
    });

    test('images and files are counted together in one pill', () => {
        const panel = document.createElement('message-queue-panel') as QueuePanel;
        panel.setQueue(
            [
                {
                    id: 'q1',
                    message: 'two images and one file',
                    attachedImages: ['data:image/png;base64,AA==', 'data:image/png;base64,BB=='],
                    attachedFilePaths: ['/tmp/report.docx']
                }
            ],
            { running: true }
        );
        const pill = panel.querySelector('.message-queue-attachment-pill') as HTMLElement;
        expect(pill).not.toBeNull();
        expect(pill.textContent).toContain('3');
        expect(pill.querySelector('i')?.className).toContain('fa-paperclip');
        const title = pill.getAttribute('title') ?? '';
        expect(title).toContain('2 张图片');
        expect(title).toContain('1 个文件');
        expect(title).toContain('3 项');
        // 胶囊模板必须单行输出：多行缩进会在 inline-flex 内产生纯空白文本节点
        expect(pill.textContent).toBe('3');
        const blankNodes = Array.from(pill.childNodes).filter(
            (node) => node.nodeType === 3 && (node.textContent ?? '').trim() === ''
        );
        expect(blankNodes).toHaveLength(0);
    });

    test('items without images render no attachment pill', () => {
        const panel = document.createElement('message-queue-panel') as QueuePanel;
        panel.setQueue([{ id: 'plain', message: 'text only' }], { running: true });
        expect(panel.querySelector('.message-queue-attachment-pill')).toBeNull();
    });

    test('pin-to-top button shows only for non-first group items and triggers the callback', () => {
        const panel = document.createElement('message-queue-panel') as QueuePanel;
        const pinTop = jest.fn();
        panel.setCallbacks(jest.fn(), jest.fn(), jest.fn(), jest.fn(), pinTop);
        panel.setQueue(
            [
                { id: 'a', message: 'first', groupIndex: 0 },
                { id: 'b', message: 'second', groupIndex: 1 }
            ],
            { running: false }
        );
        const items = panel.querySelectorAll('.message-queue-item');
        expect(items[0].querySelector('[data-action="pin-top"]')).toBeNull();
        const pinButton = items[1].querySelector('[data-action="pin-top"]') as HTMLButtonElement;
        expect(pinButton).not.toBeNull();
        expect(pinButton.textContent).toContain('置顶');
        pinButton.click();
        expect(pinTop).toHaveBeenCalledWith('b');

        // 混合列表按 taskview 构造顺序（pending 在前、queue 在后）展示：
        // pending 组首条与 queue 组首条都不显示置顶（组内置顶无意义）
        panel.setQueue(
            [
                { id: 'p1', message: 'steer one', pendingInputId: 'p1', groupIndex: 0 },
                { id: 'p2', message: 'steer two', pendingInputId: 'p2', groupIndex: 1 },
                { id: 'q', message: 'queued', groupIndex: 0 }
            ],
            { running: true }
        );
        const mixed = panel.querySelectorAll('.message-queue-item');
        expect(mixed[0].querySelector('[data-action="pin-top"]')).toBeNull();
        expect(mixed[1].querySelector('[data-action="pin-top"]')).not.toBeNull();
        expect(mixed[2].querySelector('[data-action="pin-top"]')).toBeNull();
    });

    test('keyboard reorder operates on queue-group indices and ignores pending mirrors', () => {
        const panel = document.createElement('message-queue-panel') as QueuePanel;
        const reorder = jest.fn();
        panel.setCallbacks(jest.fn(), jest.fn(), jest.fn(), reorder);
        panel.setQueue(
            [
                { id: 'p1', message: 'steer one', pendingInputId: 'p1', groupIndex: 0 },
                { id: 'q1', message: 'queued one', groupIndex: 0 },
                { id: 'q2', message: 'queued two', groupIndex: 1 }
            ],
            { running: true }
        );
        const handles = panel.querySelectorAll('.message-queue-drag-handle');
        expect(handles).toHaveLength(2);
        const keyEvent = (key: string) => {
            const event = new Event('keydown', { bubbles: true, cancelable: true });
            Object.defineProperty(event, 'key', { value: key });
            return event;
        };

        // q1 下移：按 queue 组内索引回调（目标组内位置 1），而非合并列表索引 2
        (handles[0] as HTMLElement).dispatchEvent(keyEvent('ArrowDown'));
        expect(reorder).toHaveBeenCalledWith('q1', 1);

        // q2 下移越界：queue 组内已是最后一条，不再触发
        reorder.mockClear();
        (handles[1] as HTMLElement).dispatchEvent(keyEvent('ArrowDown'));
        expect(reorder).not.toHaveBeenCalled();
    });

    test('drag drop index counts only queue items even with pending mirrors in the list', () => {
        const panel = document.createElement('message-queue-panel') as QueuePanel;
        const reorder = jest.fn();
        panel.setCallbacks(jest.fn(), jest.fn(), jest.fn(), reorder);
        panel.setQueue(
            [
                { id: 'p1', message: 'steer one', pendingInputId: 'p1', groupIndex: 0 },
                { id: 'q1', message: 'queued one', groupIndex: 0 },
                { id: 'q2', message: 'queued two', groupIndex: 1 },
                { id: 'q3', message: 'queued three', groupIndex: 2 }
            ],
            { running: true }
        );
        document.body.append(panel);
        panel.querySelectorAll('.message-queue-item').forEach((item) => {
            item.getBoundingClientRect = () => {
                const index = [...item.parentElement.children].indexOf(item);
                const offset = Number.parseFloat(item.style.getPropertyValue('--queue-offset')) || 0;
                const scale = Number.parseFloat(item.style.getPropertyValue('--queue-scale')) || 1;
                const height = 40 * scale;
                const top = index * 40 + offset + (40 - height) / 2;
                return { top, bottom: top + height, height } as DOMRect;
            };
        });
        const handle = panel.querySelector('[data-queue-id="q1"] .message-queue-drag-handle') as HTMLElement;

        // 把 q1 拖到列表末尾：回调应传 queue 组内索引 2，而不是含 pending 的合并列表索引 3
        handle.dispatchEvent(pointerEvent('pointerdown', 11, 60, 'mouse'));
        window.dispatchEvent(pointerEvent('pointermove', 11, 155, 'mouse'));
        window.dispatchEvent(pointerEvent('pointerup', 11, 155, 'mouse'));

        expect(reorder).toHaveBeenCalledWith('q1', 2);
    });

    function setup() {
        const panel = document.createElement('message-queue-panel') as QueuePanel;
        const reorder = jest.fn();
        panel.setCallbacks(jest.fn(), jest.fn(), jest.fn(), reorder);
        panel.setQueue([
            { id: 'a', message: 'first', groupIndex: 0 },
            { id: 'b', message: 'second', groupIndex: 1 },
            { id: 'c', message: 'third', groupIndex: 2 }
        ]);
        document.body.append(panel);
        panel.querySelectorAll('.message-queue-item').forEach((item) => {
            item.getBoundingClientRect = () => {
                const index = [...item.parentElement.children].indexOf(item);
                const offset = Number.parseFloat(item.style.getPropertyValue('--queue-offset')) || 0;
                const scale = Number.parseFloat(item.style.getPropertyValue('--queue-scale')) || 1;
                const height = 40 * scale;
                const top = index * 40 + offset + (40 - height) / 2;
                return { top, bottom: top + height, height } as DOMRect;
            };
        });
        return { panel, reorder };
    }

    test.each(['mouse', 'touch'])('%s drag moves an item to its insertion position', (pointerType) => {
        const { panel, reorder } = setup();
        expect(panel.querySelector('.message-queue-item-index')).toBeNull();
        const handle = panel.querySelectorAll('.message-queue-drag-handle')[0] as HTMLElement;
        expect(handle.querySelector('svg')).not.toBeNull();

        handle.dispatchEvent(pointerEvent('pointerdown', 7, 20, pointerType));
        window.dispatchEvent(pointerEvent('pointermove', 7, 115, pointerType));
        window.dispatchEvent(pointerEvent('pointerup', 7, 115, pointerType));

        expect(reorder).toHaveBeenCalledWith('a', 2);
    });

    test('reorders the visible list while the pointer is still moving', () => {
        const { panel, reorder } = setup();
        const list = panel.querySelector('.message-queue-list') as HTMLElement;
        const handle = panel.querySelectorAll('.message-queue-drag-handle')[0] as HTMLElement;

        handle.dispatchEvent(pointerEvent('pointerdown', 8, 20, 'mouse'));
        window.dispatchEvent(pointerEvent('pointermove', 8, 115, 'mouse'));

        expect([...list.children].map((item) => (item as HTMLElement).dataset.queueId)).toEqual(['b', 'c', 'a']);
        expect(panel.querySelector('[data-queue-id="a"]')?.classList.contains('message-queue-item-dragging')).toBe(
            true
        );
        expect(reorder).not.toHaveBeenCalled();

        window.dispatchEvent(pointerEvent('pointerup', 8, 115, 'mouse'));
    });

    test.each(['mouse', 'touch'])('%s drag responds before reaching the swap threshold', (pointerType) => {
        const { panel, reorder } = setup();
        const items = [...panel.querySelectorAll('.message-queue-item')] as HTMLElement[];
        const handle = items[0].querySelector('.message-queue-drag-handle') as HTMLElement;

        handle.dispatchEvent(pointerEvent('pointerdown', 9, 20, pointerType));
        window.dispatchEvent(pointerEvent('pointermove', 9, 40, pointerType));

        expect([...panel.querySelectorAll('.message-queue-item')].map((item) => item.dataset.queueId)).toEqual([
            'a',
            'b',
            'c'
        ]);
        expect(items[0].style.getPropertyValue('--queue-offset')).toBe('20px');
        expect(Number.parseFloat(items[1].style.getPropertyValue('--queue-offset'))).toBeGreaterThan(0);
        expect(Number.parseFloat(items[1].style.getPropertyValue('--queue-scale'))).toBeLessThan(1);
        expect(panel.querySelector('.message-queue-drop-before, .message-queue-drop-after')).toBeNull();
        expect(reorder).not.toHaveBeenCalled();

        window.dispatchEvent(pointerEvent('pointerup', 9, 40, pointerType));
        expect(items[0].style.getPropertyValue('--queue-offset') ?? '').toBe('');
        expect(items[1].style.getPropertyValue('--queue-offset') ?? '').toBe('');
    });

    test('dragging upward gently displaces the preceding message before swapping', () => {
        const { panel } = setup();
        const items = [...panel.querySelectorAll('.message-queue-item')] as HTMLElement[];
        const handle = items[2].querySelector('.message-queue-drag-handle') as HTMLElement;

        handle.dispatchEvent(pointerEvent('pointerdown', 10, 100, 'mouse'));
        window.dispatchEvent(pointerEvent('pointermove', 10, 82, 'mouse'));

        expect(items[2].style.getPropertyValue('--queue-offset')).toBe('-18px');
        expect(Number.parseFloat(items[1].style.getPropertyValue('--queue-offset'))).toBeLessThan(0);
        window.dispatchEvent(pointerEvent('pointercancel', 10, 82, 'mouse'));
    });

    test('the dragged message stays aligned with the pointer across a swap', () => {
        const { panel } = setup();
        const item = panel.querySelector('[data-queue-id="a"]') as HTMLElement;
        const handle = item.querySelector('.message-queue-drag-handle') as HTMLElement;

        handle.dispatchEvent(pointerEvent('pointerdown', 11, 20, 'mouse'));
        window.dispatchEvent(pointerEvent('pointermove', 11, 40, 'mouse'));
        window.dispatchEvent(pointerEvent('pointermove', 11, 65, 'mouse'));

        expect([...panel.querySelectorAll('.message-queue-item')].map((row) => row.dataset.queueId)).toEqual([
            'b',
            'a',
            'c'
        ]);
        expect(item.getBoundingClientRect().top + 20).toBe(65);
        window.dispatchEvent(pointerEvent('pointerup', 11, 65, 'mouse'));
    });

    test('stops at the bottom once the dragged message is last', () => {
        const { panel } = setup();
        const list = panel.querySelector('.message-queue-list') as HTMLElement;
        list.getBoundingClientRect = () => ({ top: 0, bottom: 80, height: 80 }) as DOMRect;
        Object.defineProperties(list, {
            clientHeight: { value: 80, configurable: true },
            scrollHeight: { value: 200, configurable: true }
        });
        const item = panel.querySelector('[data-queue-id="a"]') as HTMLElement;
        const handle = item.querySelector('.message-queue-drag-handle') as HTMLElement;
        const previousRequestAnimationFrame = window.requestAnimationFrame;
        window.requestAnimationFrame = jest.fn(() => 1);

        handle.dispatchEvent(pointerEvent('pointerdown', 12, 20, 'mouse'));
        window.dispatchEvent(pointerEvent('pointermove', 12, 115, 'mouse'));
        (window.requestAnimationFrame as jest.Mock).mockClear();
        window.dispatchEvent(pointerEvent('pointermove', 12, 260, 'mouse'));

        expect((window.requestAnimationFrame as jest.Mock).mock.calls).toHaveLength(0);
        expect(item.getBoundingClientRect().bottom).toBeLessThanOrEqual(80);
        window.dispatchEvent(pointerEvent('pointerup', 12, 260, 'mouse'));
        window.requestAnimationFrame = previousRequestAnimationFrame;
    });

    test('releasing without moving or cancelling a drag does not change order', () => {
        const { panel, reorder } = setup();
        const handle = panel.querySelectorAll('.message-queue-drag-handle')[0] as HTMLElement;

        handle.dispatchEvent(pointerEvent('pointerdown', 1, 20, 'mouse'));
        window.dispatchEvent(pointerEvent('pointerup', 1, 20, 'mouse'));
        handle.dispatchEvent(pointerEvent('pointerdown', 2, 20, 'touch'));
        window.dispatchEvent(pointerEvent('pointermove', 2, 115, 'touch'));
        window.dispatchEvent(pointerEvent('pointercancel', 2, 115, 'touch'));

        expect(reorder).not.toHaveBeenCalled();
        expect([...panel.querySelectorAll('.message-queue-item')].map((item) => item.dataset.queueId)).toEqual([
            'a',
            'b',
            'c'
        ]);
        expect(panel.querySelector('.message-queue-item-dragging')).toBeNull();
    });

    test('dragging upward places the last item first', () => {
        const { panel, reorder } = setup();
        const handle = panel.querySelectorAll('.message-queue-drag-handle')[2] as HTMLElement;

        handle.dispatchEvent(pointerEvent('pointerdown', 3, 100, 'mouse'));
        window.dispatchEvent(pointerEvent('pointermove', 3, 5, 'mouse'));
        window.dispatchEvent(pointerEvent('pointerup', 3, 5, 'mouse'));

        expect(reorder).toHaveBeenCalledWith('c', 0);
    });

    test('dragging near the edge scrolls a long queue until released', () => {
        const { panel } = setup();
        const list = panel.querySelector('.message-queue-list') as HTMLElement;
        list.getBoundingClientRect = () => ({ top: 0, bottom: 80 }) as DOMRect;
        list.scrollTop = 0;
        let frame: FrameRequestCallback | undefined;
        window.requestAnimationFrame = jest.fn((callback: FrameRequestCallback) => {
            frame = callback;
            return 1;
        });
        window.cancelAnimationFrame = jest.fn();
        const handle = panel.querySelectorAll('.message-queue-drag-handle')[0] as HTMLElement;

        handle.dispatchEvent(pointerEvent('pointerdown', 4, 20, 'touch'));
        window.dispatchEvent(pointerEvent('pointermove', 4, 75, 'touch'));
        expect(frame).toBeDefined();
        frame?.(0);
        expect(list.scrollTop).toBeGreaterThan(0);
        window.dispatchEvent(pointerEvent('pointercancel', 4, 75, 'touch'));
        expect(window.cancelAnimationFrame).toHaveBeenCalled();
    });

    test('arrow keys move a focused handle one position', () => {
        const { panel, reorder } = setup();
        const handle = panel.querySelectorAll('.message-queue-drag-handle')[1] as HTMLElement;
        const event = new Event('keydown', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'key', { value: 'ArrowUp' });

        handle.dispatchEvent(event);

        expect(event.defaultPrevented).toBe(true);
        expect(reorder).toHaveBeenCalledWith('b', 0);
    });
});
